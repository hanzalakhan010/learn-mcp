import { spawnSync } from "node:child_process";

const sharedOwnerUrl = process.env.SHARED_TEST_DATABASE_URL;
const enterpriseOwnerUrl = process.env.ENTERPRISE_TEST_DATABASE_URL;
const sharedConnectorUrl = process.env.SHARED_TEST_CONNECTOR_DATABASE_URL;
const enterpriseConnectorUrl = process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL;
if (!sharedOwnerUrl || !enterpriseOwnerUrl || !sharedConnectorUrl || !enterpriseConnectorUrl) {
  throw new Error(
    "Set both shared and enterprise test owner and connector URLs.",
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
  { ...process.env, MIGRATION_SCOPE: "test" },
);
run(["node_modules/vitest/vitest.mjs", "run"], {
  ...process.env,
  SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING: sharedConnectorUrl,
  ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING: enterpriseConnectorUrl,
});
