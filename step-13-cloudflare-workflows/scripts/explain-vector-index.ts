import { Client } from "pg";
import { deterministicEmbedding } from "../src/embedding-contract";
import { vectorLiteral } from "../src/embedding-contract";

const connectionString = process.env.SHARED_MIGRATION_DATABASE_URL;
const orgId = process.env.SHARED_POLICY_ORG_ID ?? process.env.SEED_ORG_ID;
if (!connectionString || !orgId) {
  throw new Error("Set SHARED_MIGRATION_DATABASE_URL and SHARED_POLICY_ORG_ID.");
}

const client = new Client({ connectionString });
client.on("error", () => {});
await client.connect();

function nodeTypes(plan: unknown): string[] {
  if (!plan || typeof plan !== "object") return [];
  const record = plan as Record<string, unknown>;
  const current =
    typeof record["Node Type"] === "string"
      ? [
          `${record["Node Type"]}${
            typeof record["Index Name"] === "string"
              ? ` (${record["Index Name"]})`
              : ""
          }`,
        ]
      : [];
  const children = Array.isArray(record.Plans)
    ? record.Plans.flatMap(nodeTypes)
    : [];
  return [...current, ...children];
}

async function explain(): Promise<string[]> {
  const vector = vectorLiteral(deterministicEmbedding("discount policy"));
  const result = await client.query<{ "QUERY PLAN": unknown }>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
     SELECT document_id, line
     FROM policy_passages
     WHERE org_id = $2
     ORDER BY embedding <=> $1::vector
     LIMIT 3`,
    [vector, orgId],
  );
  const wrapper = result.rows[0]?.["QUERY PLAN"];
  const root = Array.isArray(wrapper)
    ? (wrapper[0] as Record<string, unknown> | undefined)?.Plan
    : undefined;
  return nodeTypes(root);
}

try {
  const count = await client.query<{
    passages: string;
    avg_vector_bytes: string;
  }>(
    `SELECT count(*)::text AS passages,
            coalesce(avg(pg_column_size(embedding)), 0)::text AS avg_vector_bytes
     FROM policy_passages
     WHERE org_id = $1`,
    [orgId],
  );
  console.log("rows:", count.rows[0]?.passages ?? "0");
  console.log("average vector bytes:", Number(count.rows[0]?.avg_vector_bytes ?? 0).toFixed(0));
  console.log("without HNSW:", (await explain()).join(" -> "));

  await client.query("BEGIN");
  try {
    await client.query(
      `CREATE INDEX step13_hnsw_experiment
       ON policy_passages USING hnsw (embedding vector_cosine_ops)`,
    );
    console.log("with HNSW:", (await explain()).join(" -> "));
  } finally {
    // The tiny table should stay exact and index-free. This experiment proves
    // what the planner chooses without leaving an unused index behind.
    await client.query("ROLLBACK");
  }
} finally {
  await client.end();
}

console.log("HNSW was experimental only; add it permanently when EXPLAIN uses it at scale.");
console.log("Storage estimate: vector(1024) is about 4 KB, or roughly 4 MB per 1,000 passages before indexes.");
console.log("Workers AI bge-m3: $0.0118 per million input tokens, with 10,000 free Neurons daily (pricing checked 2026-12-17).");
