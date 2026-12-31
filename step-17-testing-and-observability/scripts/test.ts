import { spawnSync } from "node:child_process";
import { setConnectorPassword } from "./connector-role";

const sharedOwnerUrl = process.env.SHARED_TEST_DATABASE_URL;
const enterpriseOwnerUrl = process.env.ENTERPRISE_TEST_DATABASE_URL;
const sharedConnectorUrl = process.env.SHARED_TEST_CONNECTOR_DATABASE_URL;
const enterpriseConnectorUrl = process.env.ENTERPRISE_TEST_CONNECTOR_DATABASE_URL;
if (!sharedOwnerUrl || !enterpriseOwnerUrl || !sharedConnectorUrl || !enterpriseConnectorUrl) {
  throw new Error(
    "Set both shared and enterprise test owner and connector URLs.",
  );
}

// The tests create and delete companies, so refuse anything but a local database.
for (const url of [sharedOwnerUrl, enterpriseOwnerUrl, sharedConnectorUrl, enterpriseConnectorUrl]) {
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
    throw new Error("Test databases must run on this computer. Check the *_TEST_* URLs.");
  }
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
// A new database has the role but no password, so take it from the URL the tests use.
await Promise.all([
  setConnectorPassword(sharedOwnerUrl, decodeURIComponent(new URL(sharedConnectorUrl).password)),
  setConnectorPassword(enterpriseOwnerUrl, decodeURIComponent(new URL(enterpriseConnectorUrl).password)),
]);
run(["node_modules/vitest/vitest.mjs", "run", ...process.argv.slice(2)], {
  ...process.env,
  SHARED_HYPERDRIVE_LOCAL_CONNECTION_STRING: sharedConnectorUrl,
  ENTERPRISE_HYPERDRIVE_LOCAL_CONNECTION_STRING: enterpriseConnectorUrl,
});
