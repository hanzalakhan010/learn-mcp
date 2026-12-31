import { Client } from "pg";

/** Gives the server's own database role its password. Run as the database's owner. */
export async function setConnectorPassword(ownerUrl: string, password: string): Promise<void> {
  const client = new Client({ connectionString: ownerUrl });
  client.on("error", (error) => {
    console.error("The connector setup connection failed:", error.message);
  });
  await client.connect();
  try {
    // ALTER ROLE takes no bind parameters. Keep the secret in a session setting
    // and quote it with format(); it is gone when this connection closes.
    await client.query("SELECT set_config('stockroom.connector_password', $1, false)", [password]);
    await client.query(`
      DO $$
      BEGIN
        EXECUTE format(
          'ALTER ROLE stockroom_step17_connector PASSWORD %L',
          current_setting('stockroom.connector_password')
        );
      END
      $$
    `);
  } finally {
    await client.end();
  }
}
