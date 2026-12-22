import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";

const allTargets = [
  ["shared-production", process.env.SHARED_MIGRATION_DATABASE_URL],
  ["shared-test", process.env.SHARED_TEST_DATABASE_URL],
  ["enterprise-production", process.env.ENTERPRISE_MIGRATION_DATABASE_URL],
  ["enterprise-test", process.env.ENTERPRISE_TEST_DATABASE_URL],
] as const;
const targets =
  process.env.MIGRATION_SCOPE === "test"
    ? allTargets.filter(([name]) => name.endsWith("-test"))
    : allTargets;
const missing = targets.filter(([, url]) => !url).map(([name]) => name);
if (missing.length) {
  throw new Error(`Set owner connection strings for: ${missing.join(", ")}.`);
}

const migrationsDirectory = resolve("db/migrations");
const files = (await readdir(migrationsDirectory))
  .filter((name) => /^\d+_.+\.sql$/.test(name))
  .sort();

if (files.length === 0) {
  throw new Error(`No numbered SQL files found in ${migrationsDirectory}.`);
}

for (const [target, databaseUrl] of targets) {
  const client = new Client({ connectionString: databaseUrl });
  client.on("error", (error) => {
    console.error(`The ${target} migration connection failed:`, error.message);
  });
  await client.connect();
  try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  for (const filename of files) {
    const sql = await readFile(resolve(migrationsDirectory, filename), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const previous = await client.query<{ checksum: string }>(
      "SELECT checksum FROM schema_migrations WHERE filename = $1",
      [filename],
    );

    if (previous.rowCount === 1) {
      if (previous.rows[0]?.checksum !== checksum) {
        throw new Error(
          `${filename} changed after it was applied. Add a new migration instead of editing history.`,
        );
      }
      console.log(`${target}: skip  ${filename}`);
      continue;
    }

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)",
        [filename, checksum],
      );
      await client.query("COMMIT");
      console.log(`${target}: apply ${filename}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  } finally {
    await client.end();
  }
}
