import { spawnSync } from "node:child_process";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to the dedicated step-05-test Neon branch before running tests.",
  );
}

function run(args: string[], env = process.env): void {
  const result = spawnSync(process.execPath, args, {
    env,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run(
  ["--import", "tsx", "scripts/migrate.ts"],
  { ...process.env, MIGRATION_DATABASE_URL: testDatabaseUrl },
);
run(["node_modules/vitest/vitest.mjs", "run"]);
