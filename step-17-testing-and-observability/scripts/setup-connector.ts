import { setConnectorPassword } from "./connector-role";

// Only the deployed databases. scripts/test.ts looks after the local test ones.
const password = process.env.CONNECTOR_DATABASE_PASSWORD;
const shared = process.env.SHARED_MIGRATION_DATABASE_URL;
const enterprise = process.env.ENTERPRISE_MIGRATION_DATABASE_URL;

if (!password || password === "replace-with-a-random-password") {
  throw new Error("Set CONNECTOR_DATABASE_PASSWORD before configuring the connector role.");
}
if (!shared || !enterprise) {
  throw new Error("Set SHARED_MIGRATION_DATABASE_URL and ENTERPRISE_MIGRATION_DATABASE_URL first.");
}

await Promise.all([setConnectorPassword(shared, password), setConnectorPassword(enterprise, password)]);
console.log("Configured the Step 17 connector role on both deployed databases.");
