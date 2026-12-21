import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Client } from "pg";
import { z } from "zod";
import {
  assertEmbeddingDimensions,
  deterministicEmbedding,
  EMBEDDING_MODEL,
  vectorLiteral,
} from "../src/embedding-contract";
import { POLICY_SIMILARITY_THRESHOLD } from "../src/retrieval/search";
import {
  enterpriseCompanyPolicies,
  type PolicyDocument,
  sharedCompanyPolicies,
} from "./policy-fixtures";

const execFileAsync = promisify(execFile);
const targetSchema = z.enum(["shared", "enterprise"]);
const expectedSourceSchema = z.object({
  document: z.string(),
  line: z.number().int().positive(),
});
const questionSetSchema = z.array(
  z.object({
    tenant: targetSchema,
    question: z.string(),
    expect: z.union([z.literal("abstain"), expectedSourceSchema]),
  }),
);
const cliResponseSchema = z.object({
  data: z.array(z.array(z.number())),
});

type Target = z.infer<typeof targetSchema>;

const deterministic = process.env.RETRIEVAL_EVAL_PROVIDER === "deterministic";
// The fake bag-of-words vectors have a different score distribution. This
// threshold is a CI fixture baseline, not a production retrieval decision.
const evalThreshold = deterministic ? 0.4 : POLICY_SIMILARITY_THRESHOLD;
const orgIds: Record<Target, string | undefined> = {
  shared: process.env.SHARED_POLICY_ORG_ID ?? process.env.SEED_ORG_ID,
  enterprise: process.env.ENTERPRISE_POLICY_ORG_ID,
};
const connectorUrls: Record<Target, string | undefined> = deterministic
  ? {
      shared: process.env.SHARED_TEST_CONNECTOR_DATABASE_URL,
      enterprise: process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL,
    }
  : {
      shared: process.env.SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING,
      enterprise: process.env.ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING,
    };
const ownerUrls: Record<Target, string | undefined> = {
  shared: deterministic
    ? process.env.SHARED_TEST_DATABASE_URL
    : process.env.SHARED_MIGRATION_DATABASE_URL,
  enterprise: deterministic
    ? process.env.ENTERPRISE_TEST_DATABASE_URL
    : process.env.ENTERPRISE_MIGRATION_DATABASE_URL,
};

async function cloudEmbed(texts: string[]): Promise<number[][]> {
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
  return assertEmbeddingDimensions(
    cliResponseSchema.parse(JSON.parse(stdout)).data,
  );
}

async function embeddings(texts: string[]): Promise<number[][]> {
  return deterministic
    ? texts.map(deterministicEmbedding)
    : cloudEmbed(texts);
}

async function seedDeterministic(
  target: Target,
  documents: PolicyDocument[],
): Promise<void> {
  const connectionString = ownerUrls[target];
  const orgId = orgIds[target];
  if (!connectionString || !orgId) throw new Error(`Missing ${target} eval settings.`);
  const client = new Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const document of documents) {
      await client.query(
        `INSERT INTO policy_documents (org_id, document_id, name)
         VALUES ($1, $2, $3)
         ON CONFLICT (org_id, document_id) DO UPDATE SET name = EXCLUDED.name`,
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
          [
            orgId,
            document.id,
            index + 1,
            rule,
            vectorLiteral(deterministicEmbedding(rule)),
          ],
        );
      }
    }
    const products = await client.query<{
      product_id: string;
      description: string;
    }>(
      "SELECT product_id, description FROM products WHERE org_id = $1",
      [orgId],
    );
    for (const product of products.rows) {
      await client.query(
        `UPDATE products SET description_embedding = $1::vector
         WHERE org_id = $2 AND product_id = $3`,
        [
          vectorLiteral(deterministicEmbedding(product.description)),
          orgId,
          product.product_id,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

async function withTarget<T>(
  target: Target,
  work: (client: Client, orgId: string) => Promise<T>,
): Promise<T> {
  const connectionString = connectorUrls[target];
  const orgId = orgIds[target];
  if (!connectionString || !orgId) throw new Error(`Missing ${target} eval settings.`);
  const client = new Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(client, orgId);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

if (deterministic) {
  await seedDeterministic("shared", sharedCompanyPolicies);
  await seedDeterministic("enterprise", enterpriseCompanyPolicies);
}

const questions = questionSetSchema.parse(
  JSON.parse(await readFile("evals/retrieval.json", "utf8")),
);
const questionVectors = await embeddings(questions.map((item) => item.question));
let answeredTotal = 0;
let answeredFound = 0;
let abstainTotal = 0;
let abstainCorrect = 0;

for (const [index, item] of questions.entries()) {
  const rows = await withTarget(item.tenant, async (client) => {
    const result = await client.query<{
      document: string;
      line: number;
      similarity: number;
    }>(
      `SELECT d.name AS document, p.line,
              1 - (p.embedding <=> $1::vector) AS similarity
       FROM policy_passages p
       JOIN policy_documents d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
       ORDER BY p.embedding <=> $1::vector
       LIMIT 3`,
      [vectorLiteral(questionVectors[index]!)],
    );
    return result.rows.map((row) => ({
      ...row,
      line: Number(row.line),
      similarity: Number(row.similarity),
    }));
  });
  const accepted = rows.filter(
    (row) => row.similarity >= evalThreshold,
  );
  if (item.expect === "abstain") {
    abstainTotal += 1;
    const correct = accepted.length === 0;
    if (correct) abstainCorrect += 1;
    console.log(
      `${correct ? "PASS" : "FAIL"} ${item.tenant} abstain best=${(rows[0]?.similarity ?? 0).toFixed(3)} — ${item.question}`,
    );
  } else {
    answeredTotal += 1;
    const expected = item.expect;
    const found = accepted.some(
      (row) =>
        row.document === expected.document && row.line === expected.line,
    );
    if (found) answeredFound += 1;
    console.log(
      `${found ? "PASS" : "FAIL"} ${item.tenant} expected=${expected.document}:${expected.line} best=${(rows[0]?.similarity ?? 0).toFixed(3)} — ${item.question}`,
    );
  }
}

const foundRate = answeredFound / answeredTotal;
const abstainRate = abstainCorrect / abstainTotal;
console.log(`found-in-top-three: ${answeredFound}/${answeredTotal} (${foundRate * 100}%)`);
console.log(`correct-abstentions: ${abstainCorrect}/${abstainTotal} (${abstainRate * 100}%)`);
console.log(`threshold: ${evalThreshold}${deterministic ? " (deterministic CI)" : ""}`);

// Exact product codes are a measured lexical gap in vector-only retrieval.
const codeQuestions = ["PROD-001", "PROD-003", "PROD-005"];
let lexicalWins = 0;
for (const code of codeQuestions) {
  const [embedding] = await embeddings([code]);
  const result = await withTarget("shared", async (client) => {
    const semantic = await client.query<{ product_id: string }>(
      `SELECT product_id FROM products
       WHERE description_embedding IS NOT NULL
       ORDER BY description_embedding <=> $1::vector
       LIMIT 1`,
      [vectorLiteral(embedding!)],
    );
    const lexical = await client.query<{ product_id: string }>(
      "SELECT product_id FROM products WHERE product_id = $1 LIMIT 1",
      [code],
    );
    return {
      semantic: semantic.rows[0]?.product_id,
      lexical: lexical.rows[0]?.product_id,
    };
  });
  if (result.semantic !== code && result.lexical === code) lexicalWins += 1;
  console.log(
    `product-code ${code}: semantic=${result.semantic ?? "none"} lexical=${result.lexical ?? "none"}`,
  );
}
console.log(`lexical code-search wins: ${lexicalWins}/${codeQuestions.length}`);

if (foundRate < 1 || abstainRate < 1) {
  throw new Error("Retrieval eval regressed below the 100% step-10 baseline.");
}
