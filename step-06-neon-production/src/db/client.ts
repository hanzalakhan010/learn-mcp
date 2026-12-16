import { env } from "cloudflare:workers";
import { Client } from "pg";

export async function withDatabase<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE.connectionString });

  // node-postgres emits background connection failures as events. Without a
  // listener they become an unhandled error and can terminate the request.
  client.on("error", (error) => {
    // Never log query arguments or row data. Connection-level messages are
    // enough for operators without exposing company data.
    console.error("The Hyperdrive connection failed:", error.message);
  });

  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * The only entry point for tenant business data.
 *
 * set_config(..., true) makes the company transaction-local, so a pooled
 * Hyperdrive connection cannot retain one caller's tenant for the next caller.
 */
export async function forTenant<T>(
  orgId: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  return withDatabase(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}
