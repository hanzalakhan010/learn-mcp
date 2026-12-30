import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantContext } from "../tenant";
import { logError } from "../observability/log";
import { traced } from "../observability/trace";

/** The type other modules use, so only this file imports the driver. */
export type DatabaseClient = Client;

type TestDatabaseBindings = {
  TEST_SHARED_CONNECTOR_DATABASE_URL?: string;
  TEST_ENTERPRISE_CONNECTOR_DATABASE_URL?: string;
};

function connectionStringFor(binding: Hyperdrive, testFallback?: string): string {
  try {
    const parsed = new URL(binding.connectionString);
    if (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") {
      return binding.connectionString;
    }
  } catch {
    // The local runtime gives unconfigured Hyperdrive bindings a designator,
    // not a URL. Tests provide an explicit connector fallback below.
  }
  if (testFallback) return testFallback;
  throw new Error("The selected Hyperdrive binding has no valid connection string.");
}

async function withConnection<T>(
  connectionString: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  let closing = false;

  // node-postgres emits background connection failures as events. Without a
  // listener they become an unhandled error and can terminate the request.
  client.on("error", (error) => {
    // On Workers the driver also reports its own socket closing after end().
    if (closing) return;
    // Never log query arguments or row data. Connection-level messages are
    // enough for operators without exposing company data.
    logError("The Hyperdrive connection failed", error);
  });

  await traced("db connect", {}, () => client.connect());
  try {
    return await work(client);
  } finally {
    closing = true;
    await client.end();
  }
}

/**
 * The only application entry point for tenant business data.
 *
 * set_config(..., true) makes the company transaction-local, so a pooled
 * Hyperdrive connection cannot retain one caller's tenant for the next caller.
 */
export async function withTenantDatabase<T>(
  ctx: TenantContext,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const testBindings = env as unknown as TestDatabaseBindings;
  const database =
    ctx.databaseBinding === "enterprise"
      ? env.ENTERPRISE_DATABASE
      : env.SHARED_DATABASE;
  const testFallback =
    ctx.databaseBinding === "enterprise"
      ? testBindings.TEST_ENTERPRISE_CONNECTOR_DATABASE_URL
      : testBindings.TEST_SHARED_CONNECTOR_DATABASE_URL;

  return traced("db transaction", { orgId: ctx.orgId, tier: ctx.tier }, () =>
    withConnection(connectionStringFor(database, testFallback), async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
        const result = await work(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }),
  );
}

/**
 * Security tests only: proves the shared connector fails closed when no tenant
 * transaction is established. Application services must not import this.
 */
export async function unsafeRawSharedConnectionForSecurityTest<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const testBindings = env as unknown as TestDatabaseBindings;
  return withConnection(
    connectionStringFor(
      env.SHARED_DATABASE,
      testBindings.TEST_SHARED_CONNECTOR_DATABASE_URL,
    ),
    work,
  );
}
