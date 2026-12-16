import { spawnSync } from "node:child_process";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testConnectorUrl = process.env.TEST_CONNECTOR_DATABASE_URL;
if (!testDatabaseUrl || !testConnectorUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL and TEST_CONNECTOR_DATABASE_URL for the dedicated step-06-test branch.",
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
run(["node_modules/vitest/vitest.mjs", "run"], {
  ...process.env,
  HYPERDRIVE_LOCAL_CONNECTION_STRING: testConnectorUrl,
});
