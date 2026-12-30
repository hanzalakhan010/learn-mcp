import type { DatabaseClient } from "../db/client";
import { vectorLiteral } from "../embedding-contract";

export const POLICY_SIMILARITY_THRESHOLD = 0.55;
export const PRODUCT_SIMILARITY_THRESHOLD = 0.45;

export type PolicySearchRow = {
  document: string;
  line: number;
  content: string;
  similarity: number;
};

export type ProductSearchRow = {
  productId: string;
  name: string;
  description: string;
  price: number;
  similarity: number;
};

export async function searchPolicyPassages(
  client: DatabaseClient,
  embedding: number[],
  limit = 3,
): Promise<PolicySearchRow[]> {
  const result = await client.query<{
    document: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `SELECT d.name AS document, p.line, p.content,
            1 - (p.embedding <=> $1::vector) AS similarity
     FROM policy_passages p
     JOIN policy_documents d
       ON d.org_id = p.org_id AND d.document_id = p.document_id
     ORDER BY p.embedding <=> $1::vector
     LIMIT $2`,
    [vectorLiteral(embedding), limit],
  );
  return result.rows.map((row) => ({
    ...row,
    line: Number(row.line),
    similarity: Number(row.similarity),
  }));
}

export async function searchProducts(
  client: DatabaseClient,
  embedding: number[],
  query: string,
  limit: number,
): Promise<ProductSearchRow[]> {
  const result = await client.query<{
    product_id: string;
    name: string;
    description: string;
    price: string;
    similarity: number;
  }>(
    `SELECT product_id, name, description,
            current_price::text AS price,
            GREATEST(
              1 - (description_embedding <=> $1::vector),
              CASE
                WHEN to_tsvector(
                  'simple',
                  product_id || ' ' || name || ' ' || description
                ) @@ plainto_tsquery('simple', $2)
                THEN 1
                ELSE 0
              END
            ) AS similarity
     FROM products
     WHERE description_embedding IS NOT NULL
     ORDER BY
       CASE
         WHEN to_tsvector(
           'simple',
           product_id || ' ' || name || ' ' || description
         ) @@ plainto_tsquery('simple', $2)
         THEN 0
         ELSE 1
       END,
       description_embedding <=> $1::vector
     LIMIT $3`,
    [vectorLiteral(embedding), query, limit],
  );
  return result.rows.map((row) => ({
    productId: row.product_id,
    name: row.name,
    description: row.description,
    price: Number(row.price),
    similarity: Number(row.similarity),
  }));
}
