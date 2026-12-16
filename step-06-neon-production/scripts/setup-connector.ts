import { Client } from "pg";

const password = process.env.CONNECTOR_DATABASE_PASSWORD;
const urls = [
  process.env.MIGRATION_DATABASE_URL,
  process.env.DEV_DATABASE_URL,
  process.env.TEST_DATABASE_URL,
].filter((value): value is string => Boolean(value));

if (!password || password === "replace-with-a-random-password") {
  throw new Error("Set CONNECTOR_DATABASE_PASSWORD before configuring the connector role.");
}
if (urls.length !== 3) {
  throw new Error(
    "Set MIGRATION_DATABASE_URL, DEV_DATABASE_URL and TEST_DATABASE_URL before configuring the connector role.",
  );
}

for (const connectionString of urls) {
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
          'ALTER ROLE stockroom_step06_connector PASSWORD %L',
          current_setting('stockroom.connector_password')
        );
      END
      $$
    `);
  } finally {
    await client.end();
  }
}

console.log("Configured the Step 6 connector role in production, development and test.");
