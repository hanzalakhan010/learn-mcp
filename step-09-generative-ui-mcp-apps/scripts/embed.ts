import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  assertEmbeddingDimensions,
  vectorLiteral,
} from "../src/embedding-contract";
import {
  enterpriseCompanyPolicies,
  type PolicyDocument,
  sharedCompanyPolicies,
} from "./policy-fixtures";

const workersAiResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    data: z.array(z.array(z.number())),
  }),
});
const workersAiCliResponseSchema = z.object({
  data: z.array(z.array(z.number())),
});
const execFileAsync = promisify(execFile);

const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
const apiToken = process.env.WORKERS_AI_API_TOKEN;

async function embedBatch(texts: string[]): Promise<number[][]> {
  if (!accountId || !apiToken) {
    // An authenticated cf profile is a safe local fallback. CI and unattended
    // runs use the narrowly scoped token path above.
    const { stdout } = await execFileAsync(
      "npx",
      [
        "cf",
        "ai",
        "run",
        EMBEDDING_MODEL,
        "--body",
        JSON.stringify({ text: texts }),
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );
    const parsed = workersAiCliResponseSchema.parse(JSON.parse(stdout));
    return assertEmbeddingDimensions(parsed.data);
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!response.ok) {
    throw new Error(`Workers AI embedding request failed with HTTP ${response.status}.`);
  }
  const parsed = workersAiResponseSchema.parse(await response.json());
  if (parsed.result.data.length !== texts.length) {
    throw new Error(
      `Workers AI returned ${parsed.result.data.length} embeddings for ${texts.length} texts.`,
    );
  }
  return assertEmbeddingDimensions(parsed.result.data);
}

async function loadPolicies(
  connectionString: string,
  orgId: string,
  documents: PolicyDocument[],
): Promise<void> {
  const client = new Client({ connectionString });
  client.on("error", (error) => {
    console.error("The policy embedding database connection failed:", error.message);
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    for (const document of documents) {
      const embeddings = await embedBatch(document.rules);
      await client.query(
        `INSERT INTO policy_documents (org_id, document_id, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (org_id, document_id) DO UPDATE
         SET name = EXCLUDED.name, updated_at = now()`,
        [orgId, document.id, document.name],
      );
      await client.query(
        "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2",
        [orgId, document.id],
      );
      for (const [index, rule] of document.rules.entries()) {
        await client.query(
          `INSERT INTO policy_passages (
             org_id, document_id, line, content, embedding
           ) VALUES ($1, $2, $3, $4, $5::vector)`,
          [orgId, document.id, index + 1, rule, vectorLiteral(embeddings[index]!)],
        );
      }
    }

    const products = await client.query<{
      product_id: string;
      description: string;
    }>(
      `SELECT product_id, description
       FROM products
       WHERE org_id = $1
       ORDER BY product_id`,
      [orgId],
    );
    const productEmbeddings = await embedBatch(
      products.rows.map((product) => product.description),
    );
    for (const [index, product] of products.rows.entries()) {
      await client.query(
        `UPDATE products
         SET description_embedding = $1::vector
         WHERE org_id = $2 AND product_id = $3`,
        [vectorLiteral(productEmbeddings[index]!), orgId, product.product_id],
      );
    }

    await client.query("COMMIT");
    console.log(
      `Embedded ${documents.reduce((sum, document) => sum + document.rules.length, 0)} policy passages and ${products.rowCount ?? 0} products for ${orgId}.`,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

const targets = [
  {
    name: "shared",
    connectionString: process.env.SHARED_MIGRATION_DATABASE_URL,
    orgId: process.env.SHARED_POLICY_ORG_ID ?? process.env.SEED_ORG_ID,
    documents: sharedCompanyPolicies,
  },
  {
    name: "enterprise",
    connectionString: process.env.ENTERPRISE_MIGRATION_DATABASE_URL,
    orgId: process.env.ENTERPRISE_POLICY_ORG_ID,
    documents: enterpriseCompanyPolicies,
  },
];

for (const target of targets) {
  if (!target.connectionString || !target.orgId) {
    throw new Error(
      `Set the ${target.name} database URL and policy organization ID in .dev.vars.`,
    );
  }
  await loadPolicies(target.connectionString, target.orgId, target.documents);
}

console.log(`All vectors have ${EMBEDDING_DIMENSIONS} dimensions from ${EMBEDDING_MODEL}.`);
