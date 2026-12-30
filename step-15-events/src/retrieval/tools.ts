import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withTenantDatabase } from "../db/client";
import { embedTexts } from "../embeddings";
import { vectorLiteral } from "../embedding-contract";
import type { Identity } from "../identity";
import {
  consumeWriteOrError,
  rateLimitErrorSchema,
} from "../user-state";
import {
  POLICY_SIMILARITY_THRESHOLD,
  PRODUCT_SIMILARITY_THRESHOLD,
  searchPolicyPassages,
  searchProducts,
} from "./search";

const questionInput = z
  .object({
    question: z.string().trim().min(3).max(500),
  })
  .strict();

const policyPassageSchema = z.object({
  document: z.string(),
  line: z.number().int().positive(),
  content: z.string(),
  similarity: z.number().min(-1).max(1),
});

const policySearchOutput = z.object({
  abstained: z.boolean(),
  message: z.string(),
  passages: z.array(policyPassageSchema).max(3),
});

const productSchema = z.object({
  productId: z.string(),
  name: z.string(),
  description: z.string(),
  price: z.number().nonnegative(),
  similarity: z.number().min(-1).max(1),
});

const productSearchOutput = z.object({
  abstained: z.boolean(),
  message: z.string(),
  products: z.array(productSchema).max(10),
});

const addDocumentInput = z
  .object({
    documentId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    documentName: z.string().trim().min(1).max(160),
    content: z.string().min(1).max(20_000),
  })
  .strict();

const addDocumentOutput = z.object({
  documentId: z.string(),
  documentName: z.string(),
  passageCount: z.number().int().positive(),
  status: z.literal("replaced"),
});

function splitRules(content: string): Array<{ line: number; content: string }> {
  return content
    .split(/\r?\n/)
    .map((rule, index) => ({
      line: index + 1,
      content: rule.replace(/^\s*(?:\d+[.)]|[-*])\s*/, "").trim(),
    }))
    .filter((rule) => rule.content.length > 0);
}

function retrievalError(tool: string, error: unknown) {
  console.error(`${tool} failed:`, error instanceof Error ? error.message : "unknown error");
  return {
    content: [
      {
        type: "text" as const,
        text: "Search is temporarily unavailable. Try again; if it continues, ask an administrator to check Workers AI and Neon.",
      },
    ],
    isError: true,
  };
}

export function registerRetrievalTools(server: McpServer, identity: Identity): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search sales policies",
      description:
        "Search the signed-in company's sales policies by meaning. Cite the document and line for every rule used. If abstained is true, say plainly that the company's policies do not cover the question; do not guess from memory. Never accepts a company ID.",
      inputSchema: questionInput,
      outputSchema: policySearchOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      try {
        const [embedding] = await embedTexts([question]);
        const nearest = await withTenantDatabase(identity, (client) =>
          searchPolicyPassages(client, embedding!, 3),
        );
        const passages = nearest.filter(
          (passage) => passage.similarity >= POLICY_SIMILARITY_THRESHOLD,
        );
        if (passages.length === 0) {
          const output = {
            abstained: true,
            message:
              "No company policy passage is close enough. Say that the policies do not cover this question and do not guess.",
            passages: [],
          };
          return {
            content: [{ type: "text", text: output.message }],
            structuredContent: output,
          };
        }
        const output = {
          abstained: false,
          message: `Found ${passages.length} citable policy passage${passages.length === 1 ? "" : "s"}.`,
          passages,
        };
        return {
          content: [
            {
              type: "text",
              text: `${output.message}\n${passages
                .map(
                  (passage) =>
                    `- ${passage.document} line ${passage.line} (${passage.similarity.toFixed(3)}): ${passage.content}`,
                )
                .join("\n")}`,
            },
          ],
          structuredContent: output,
        };
      } catch (error) {
        return retrievalError("search_sales_policy", error);
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find products in the signed-in company's catalog from a natural-language need. Returns compact descriptions and relevance. Never accepts a company ID.",
      inputSchema: z
        .object({
          query: z.string().trim().min(2).max(300),
          limit: z.number().int().min(1).max(10).default(5),
        })
        .strict(),
      outputSchema: productSearchOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, limit }) => {
      try {
        const [embedding] = await embedTexts([query]);
        const nearest = await withTenantDatabase(identity, (client) =>
          searchProducts(client, embedding!, query, limit),
        );
        const products = nearest.filter(
          (product) => product.similarity >= PRODUCT_SIMILARITY_THRESHOLD,
        );
        const abstained = products.length === 0;
        const message = abstained
          ? "No product description is close enough to this need."
          : `Found ${products.length} matching product${products.length === 1 ? "" : "s"}.`;
        return {
          content: [
            {
              type: "text",
              text: abstained
                ? message
                : `${message}\n${products
                    .map(
                      (product) =>
                        `- ${product.productId}: ${product.name} (${product.similarity.toFixed(3)}) — ${product.description}`,
                    )
                    .join("\n")}`,
            },
          ],
          structuredContent: { abstained, message, products },
        };
      } catch (error) {
        return retrievalError("find_products", error);
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Admin-only. Replace one company policy document atomically. Put one numbered rule on each non-empty line so search results can cite the original line.",
      inputSchema: addDocumentInput,
      outputSchema: z.union([addDocumentOutput, rateLimitErrorSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ documentId, documentName, content }) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;
      if (identity.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Only a company administrator can add or replace policy documents.",
            },
          ],
          isError: true,
        };
      }

      const passages = splitRules(content);
      if (passages.length === 0 || passages.length > 100) {
        return {
          content: [
            {
              type: "text",
              text: "Provide between 1 and 100 non-empty rules, one rule per line.",
            },
          ],
          isError: true,
        };
      }
      if (passages.some((passage) => passage.content.length > 4_000)) {
        return {
          content: [
            {
              type: "text",
              text: "Each rule must be 4,000 characters or fewer.",
            },
          ],
          isError: true,
        };
      }

      try {
        const embeddings = await embedTexts(passages.map((passage) => passage.content));
        const output = await withTenantDatabase(identity, async (client) => {
          await client.query(
            `INSERT INTO policy_documents (org_id, document_id, name)
             VALUES ($1, $2, $3)
             ON CONFLICT (org_id, document_id) DO UPDATE
             SET name = EXCLUDED.name, updated_at = now()`,
            [identity.orgId, documentId, documentName],
          );
          await client.query(
            "DELETE FROM policy_passages WHERE document_id = $1",
            [documentId],
          );
          for (const [index, passage] of passages.entries()) {
            await client.query(
              `INSERT INTO policy_passages (
                 org_id, document_id, line, content, embedding
               ) VALUES ($1, $2, $3, $4, $5::vector)`,
              [
                identity.orgId,
                documentId,
                passage.line,
                passage.content,
                vectorLiteral(embeddings[index]!),
              ],
            );
          }
          return {
            documentId,
            documentName,
            passageCount: passages.length,
            status: "replaced" as const,
          };
        });
        return {
          content: [
            {
              type: "text",
              text: `Replaced ${documentName} with ${passages.length} citable passages.`,
            },
          ],
          structuredContent: output,
        };
      } catch (error) {
        return retrievalError("add_policy_document", error);
      }
    },
  );
}
