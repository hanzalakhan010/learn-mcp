import { Client } from "pg";

const password = process.env.CONNECTOR_DATABASE_PASSWORD;
const urls = [
  ["shared-production", process.env.SHARED_MIGRATION_DATABASE_URL],
  ["shared-test", process.env.SHARED_TEST_DATABASE_URL],
  ["enterprise-production", process.env.ENTERPRISE_MIGRATION_DATABASE_URL],
  ["enterprise-test", process.env.ENTERPRISE_TEST_DATABASE_URL],
].filter((target): target is [string, string] => Boolean(target[1]));

if (!password || password === "replace-with-a-random-password") {
  throw new Error("Set CONNECTOR_DATABASE_PASSWORD before configuring the connector role.");
}
if (urls.length !== 4) {
  throw new Error(
    "Set all shared and enterprise production/test owner connection strings before configuring the connector role.",
  );
}

for (const [target, connectionString] of urls) {
  const client = new Client({ connectionString });
  client.on("error", (error) => {
    console.error("The connector setup connection failed:", error.message);
  });
  await client.connect();
  try {
    // Utility statements do not accept password bind parameters. Keep the
    // secret in a session setting, quote it with PostgreSQL format(), and
    // discard the setting when this short-lived connection closes.
    await client.query(
      "SELECT set_config('stockroom.connector_password', $1, false)",
      [password],
    );
    await client.query(`
      DO $$
      BEGIN
        EXECUTE format(
          'ALTER ROLE stockroom_step13_connector PASSWORD %L',
          current_setting('stockroom.connector_password')
        );
      END
      $$
    `);
  } finally {
    await client.end();
  }
  console.log(`Configured connector role for ${target}.`);
}

console.log("Configured the Step 13 connector role on every business database.");
