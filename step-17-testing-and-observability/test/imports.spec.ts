import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as PostgresClient } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import type { TenantContext } from "../src/tenant";
import { MCP_URL, getAccessTokenForNewUser } from "./auth-helpers";
import { batchRows, parseOrdersCsv } from "../src/imports/csv";
import {
  handleOrderImports,
  handleOrderImportsDeadLetter,
  type ImportMessageBody,
} from "../src/imports/consumer";
import { callConfirmed } from "./confirm-helper";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

// Lets one test act right after an order is written, in the middle of a batch.
const hooks = vi.hoisted(() => ({
  afterOrder: null as null | ((orderId: string | undefined) => Promise<void>),
}));
vi.mock("../src/sales/create-order", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/sales/create-order")>();
  return {
    ...original,
    createSalesOrder: async (...args: Parameters<typeof original.createSalesOrder>) => {
      const created = await original.createSalesOrder(...args);
      await hooks.afterOrder?.(args[2]);
      return created;
    },
  };
});

let userToken: string;
let orgId: string;
let userId: string;

function claim(token: string, name: string): string {
  const encoded = token.split(".")[1];
  if (!encoded) throw new Error("Access token has no payload.");
  const payload = JSON.parse(
    atob(encoded.replace(/-/g, "+").replace(/_/g, "/")),
  ) as Record<string, unknown>;
  const value = payload[name];
  if (typeof value !== "string") throw new Error(`Access token has no ${name} claim.`);
  return value;
}

/** Seeds one category, product and customer so imported rows can resolve. */
async function seedCatalog(orgId: string): Promise<void> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      `INSERT INTO categories (org_id, category_id, name)
       VALUES ($1, 'CAT-IMPORT', 'Import test category')
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price, description)
       VALUES ($1, 'PROD-IMPORT', 'CAT-IMPORT', 'Import test product', 10.00, 'A product used only by the import tests.')
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUST-IMPORT', 'Import test customer', $2, 'Import City')
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, `import-${orgId}@example.invalid`],
    );
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK");
    throw error;
  } finally {
    await database.end();
  }
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "step-17-import-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("Host", new URL(request.url).host);
      request.headers.set("Authorization", `Bearer ${token}`);
      return exports.default!.fetch(request);
    },
  });
  await client.connect(transport);
  return client;
}

/** A minimal fake MessageBatch: enough to drive the consumer directly, without waiting on real queue delivery. */
function fakeBatch(
  queueName: string,
  bodies: ImportMessageBody[],
): { batch: MessageBatch<ImportMessageBody>; acked: number[]; retried: number[] } {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = bodies.map((body, index) => ({
    id: `msg-${index}`,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: () => acked.push(index),
    retry: () => retried.push(index),
  })) as unknown as Message<ImportMessageBody>[];
  const batch = {
    queue: queueName,
    messages,
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as MessageBatch<ImportMessageBody>;
  return { batch, acked, retried };
}

async function tenantFor(orgId: string): Promise<TenantContext> {
  return { orgId, userId, role: "member", tier: "shared", databaseBinding: "shared" };
}

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  userToken = await getAccessTokenForNewUser("Importer");
  orgId = claim(userToken, "org");
  userId = claim(userToken, "sub");
  await seedCatalog(orgId);
});

describe("CSV parsing", () => {
  it("parses a valid file and rejects a bad header or an oversized file", () => {
    const good = parseOrdersCsv(
      "customer_id,sale_date,product_id,quantity\nCUST-IMPORT,2026-01-15,PROD-IMPORT,2\n",
    );
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.rows).toEqual([
      {
        rowNumber: 1,
        ok: true,
        row: { rowNumber: 1, customerId: "CUST-IMPORT", saleDate: "2026-01-15", productId: "PROD-IMPORT", quantity: 2 },
      },
    ]);

    const badHeader = parseOrdersCsv("a,b,c,d\n1,2,3,4\n");
    expect(badHeader.ok).toBe(false);

    const tooManyRows = parseOrdersCsv(
      "customer_id,sale_date,product_id,quantity\n" +
        Array.from({ length: 501 }, () => "CUST-IMPORT,2026-01-15,PROD-IMPORT,1").join("\n"),
    );
    expect(tooManyRows.ok).toBe(false);
  });

  it("marks a malformed row failed without rejecting the rest of the file", () => {
    const parsed = parseOrdersCsv(
      "customer_id,sale_date,product_id,quantity\n" +
        "CUST-IMPORT,2026-01-15,PROD-IMPORT,2\n" +
        "CUST-IMPORT,not-a-date,PROD-IMPORT,1\n" +
        "CUST-IMPORT,2026-01-16,PROD-IMPORT,0\n",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows.map((row) => row.ok)).toEqual([true, false, false]);
  });

  it("splits rows into fixed-size batches", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      rowNumber: i + 1,
      customerId: "CUST-IMPORT",
      saleDate: "2026-01-15",
      productId: "PROD-IMPORT",
      quantity: 1,
    }));
    expect(batchRows(rows, 2).map((batch) => batch.length)).toEqual([2, 2, 1]);
  });
});

describe("bulk order imports", () => {
  it("queues a CSV through the tool and the consumer finishes it", async () => {
    const client = await connect(userToken);
    let importId: string;
    try {
      const csv =
        "customer_id,sale_date,product_id,quantity\n" +
        "CUST-IMPORT,2026-01-15,PROD-IMPORT,2\n" +
        "CUST-IMPORT,2026-01-16,UNKNOWN-PRODUCT,1\n";
      const started = await callConfirmed(client, { name: "bulk_import_orders", arguments: { csv } });
      expect(started.isError).toBeFalsy();
      const structured = started.structuredContent as { importId: string; totalRows: number };
      importId = structured.importId;
      expect(structured.totalRows).toBe(2);

      // The tool call enqueues real messages; drive the consumer directly
      // with the same shape rather than waiting on queue delivery timing.
      const { batch } = fakeBatch("learn-mcp-step-17-order-imports", [
        {
          orgId,
          userId,
          requestId: "test-request",
          importId,
          rows: [
            { rowNumber: 1, customerId: "CUST-IMPORT", saleDate: "2026-01-15", productId: "PROD-IMPORT", quantity: 2 },
            { rowNumber: 2, customerId: "CUST-IMPORT", saleDate: "2026-01-16", productId: "UNKNOWN-PRODUCT", quantity: 1 },
          ],
        },
      ]);
      await handleOrderImports(batch);

      const status = await client.callTool({ name: "get_import_status", arguments: { importId } });
      const result = status.structuredContent as {
        status: string;
        rowsDone: number;
        rowsFailed: number;
        finished: boolean;
        failures: Array<{ rowNumber: number; error: string }>;
      };
      expect(result.status).toBe("done");
      expect(result.rowsDone).toBe(1);
      expect(result.rowsFailed).toBe(1);
      expect(result.finished).toBe(true);
      expect(result.failures).toEqual([{ rowNumber: 2, error: "Unknown customer_id or product_id." }]);
    } finally {
      await client.close();
    }
  });

  it("is idempotent: redelivering the same message never creates a duplicate order or double-counts", async () => {
    const tenant = await tenantFor(orgId);
    const importId = `IMP-${crypto.randomUUID()}`;
    await withTenantDatabase(tenant, (c) =>
      c.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1,$2,$3,'running',1)`,
        [orgId, importId, userId],
      ),
    );
    const body: ImportMessageBody = {
      orgId,
      userId,
      requestId: "redelivery-test",
      importId,
      rows: [{ rowNumber: 1, customerId: "CUST-IMPORT", saleDate: "2026-01-17", productId: "PROD-IMPORT", quantity: 3 }],
    };

    const first = fakeBatch("learn-mcp-step-17-order-imports", [body]);
    await handleOrderImports(first.batch);
    const second = fakeBatch("learn-mcp-step-17-order-imports", [body]);
    await handleOrderImports(second.batch);

    const orders = await withTenantDatabase(tenant, (c) =>
      c.query(`SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2`, [
        orgId,
        `${importId}-R1`,
      ]),
    );
    expect(orders.rows[0]!.n).toBe(1);

    const importRow = await withTenantDatabase(tenant, (c) =>
      c.query<{ rows_done: number }>(`SELECT rows_done FROM imports WHERE org_id = $1 AND import_id = $2`, [
        orgId,
        importId,
      ]),
    );
    expect(importRow.rows[0]!.rows_done).toBe(1);
  }, 90_000); // many sequential round trips to Neon

  it("refuses the remaining batches when the importing user is no longer a member", async () => {
    const otherToken = await getAccessTokenForNewUser("Leaving");
    const otherOrgId = claim(otherToken, "org");
    const otherUserId = claim(otherToken, "sub");
    await seedCatalog(otherOrgId);

    const tenant: TenantContext = { orgId: otherOrgId, userId: otherUserId, role: "member", tier: "shared", databaseBinding: "shared" };
    const importId = `IMP-${crypto.randomUUID()}`;
    await withTenantDatabase(tenant, (c) =>
      c.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1,$2,$3,'running',1)`,
        [otherOrgId, importId, otherUserId],
      ),
    );

    // Simulate the user being removed from the company between the tool
    // call that queued the import and the batch being consumed.
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE userId = ? AND organizationId = ?`)
      .bind(otherUserId, otherOrgId)
      .run();

    const { batch } = fakeBatch("learn-mcp-step-17-order-imports", [
      {
        orgId: otherOrgId,
        userId: otherUserId,
        requestId: "removed-user-test",
        importId,
        rows: [{ rowNumber: 1, customerId: "CUST-IMPORT", saleDate: "2026-01-18", productId: "PROD-IMPORT", quantity: 1 }],
      },
    ]);
    await handleOrderImports(batch);

    const importRow = await withTenantDatabase(tenant, (c) =>
      c.query<{ status: string; refused_reason: string | null }>(
        `SELECT status, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2`,
        [otherOrgId, importId],
      ),
    );
    expect(importRow.rows[0]!.status).toBe("refused");
    expect(importRow.rows[0]!.refused_reason).toMatch(/no longer a member/);

    const orders = await withTenantDatabase(tenant, (c) =>
      c.query(`SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2`, [
        otherOrgId,
        `${importId}-R1`,
      ]),
    );
    expect(orders.rows[0]!.n).toBe(0);
  });

  it("stops at the next row when the user is removed in the middle of a batch", async () => {
    const token = await getAccessTokenForNewUser("Removed Mid-Batch");
    const midOrgId = claim(token, "org");
    const midUserId = claim(token, "sub");
    await seedCatalog(midOrgId);
    const tenant: TenantContext = { orgId: midOrgId, userId: midUserId, role: "member", tier: "shared", databaseBinding: "shared" };
    const importId = `IMP-${crypto.randomUUID()}`;
    await withTenantDatabase(tenant, (c) =>
      c.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1,$2,$3,'running',3)`,
        [midOrgId, importId, midUserId],
      ),
    );

    // Still a member when the batch starts; removed once row 1 is written.
    hooks.afterOrder = async (orderId) => {
      if (orderId !== `${importId}-R1`) return;
      await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE userId = ? AND organizationId = ?`)
        .bind(midUserId, midOrgId)
        .run();
    };
    try {
      const { batch, acked } = fakeBatch("learn-mcp-step-17-order-imports", [
        {
          orgId: midOrgId,
          userId: midUserId,
          requestId: "mid-batch-removal-test",
          importId,
          rows: [1, 2, 3].map((rowNumber) => ({
            rowNumber,
            customerId: "CUST-IMPORT",
            saleDate: "2026-02-04",
            productId: "PROD-IMPORT",
            quantity: 1,
          })),
        },
      ]);
      await handleOrderImports(batch);
      expect(acked).toEqual([0]);
    } finally {
      hooks.afterOrder = null;
    }

    const state = await withTenantDatabase(tenant, async (c) => ({
      orders: (await c.query(`SELECT order_id FROM orders WHERE org_id = $1`, [midOrgId])).rows,
      rows: (
        await c.query(
          `SELECT row_number, status FROM import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_number`,
          [midOrgId, importId],
        )
      ).rows,
      status: (
        await c.query(`SELECT status FROM imports WHERE org_id = $1 AND import_id = $2`, [midOrgId, importId])
      ).rows[0]?.status,
    }));
    expect(state.orders).toEqual([{ order_id: `${importId}-R1` }]);
    expect(state.rows).toEqual([
      { row_number: 1, status: "done" },
      { row_number: 2, status: "failed" },
      { row_number: 3, status: "failed" },
    ]);
    expect(state.status).toBe("refused");
  });

  it("the dead-letter consumer finishes an import whose batch ran out of retries", async () => {
    const tenant = await tenantFor(orgId);
    const importId = `IMP-${crypto.randomUUID()}`;
    await withTenantDatabase(tenant, (c) =>
      c.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1,$2,$3,'running',1)`,
        [orgId, importId, userId],
      ),
    );

    const { batch } = fakeBatch("learn-mcp-step-17-order-imports-dlq", [
      {
        orgId,
        userId,
        requestId: "dlq-test",
        importId,
        rows: [{ rowNumber: 1, customerId: "CUST-IMPORT", saleDate: "2026-01-19", productId: "PROD-IMPORT", quantity: 1 }],
      },
    ]);
    await handleOrderImportsDeadLetter(batch);

    const importRow = await withTenantDatabase(tenant, (c) =>
      c.query<{ status: string; rows_failed: number }>(
        `SELECT status, rows_failed FROM imports WHERE org_id = $1 AND import_id = $2`,
        [orgId, importId],
      ),
    );
    expect(importRow.rows[0]!.status).toBe("done");
    expect(importRow.rows[0]!.rows_failed).toBe(1);
  });

  it("get_import_status only shows the caller's own company's imports", async () => {
    const otherToken = await getAccessTokenForNewUser("Outsider");
    const client = await connect(otherToken);
    try {
      const tenant = await tenantFor(orgId);
      const importId = `IMP-${crypto.randomUUID()}`;
      await withTenantDatabase(tenant, (c) =>
        c.query(
          `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1,$2,$3,'running',1)`,
          [orgId, importId, userId],
        ),
      );
      const status = await client.callTool({ name: "get_import_status", arguments: { importId } });
      expect(status.isError).toBe(true);
    } finally {
      await client.close();
    }
  });
});
