import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as PostgresClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/client";
import { MCP_URL, getAccessTokenForNewUser } from "./auth-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000005";

let aliceToken: string;
let bobToken: string;
let aliceOrgId: string;
let bobOrgId: string;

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

async function seedOrganization(orgId: string): Promise<void> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string })
    .TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    try {
      await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await database.query(
        `INSERT INTO staging.flat_sales (
           org_id, order_id, order_date, customer_id, customer_name,
           customer_email, customer_city, product_ids, product_names,
           category_names, unit_prices, quantities
         )
         SELECT $1, order_id, order_date, customer_id, customer_name,
           customer_email, customer_city, product_ids, product_names,
           category_names, unit_prices, quantities
         FROM staging.flat_sales WHERE org_id = $2
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         SELECT $1, customer_id, name, email, city
         FROM customers WHERE org_id = $2
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query(
        `INSERT INTO categories (org_id, category_id, name)
         SELECT $1, category_id, name
         FROM categories WHERE org_id = $2
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query(
        `INSERT INTO products (org_id, product_id, category_id, name, current_price)
         SELECT $1, product_id, category_id, name, current_price
         FROM products WHERE org_id = $2
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query(
        `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
         SELECT $1, order_id, customer_id, ordered_at
         FROM orders WHERE org_id = $2
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query(
        `INSERT INTO order_items (
           org_id, order_id, line_no, product_id, quantity, unit_price
         )
         SELECT $1, order_id, line_no, product_id, quantity, unit_price
         FROM order_items WHERE org_id = $2
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [orgId, DEMO_ORG_ID],
      );
      await database.query("COMMIT");
    } catch (error) {
      await database.query("ROLLBACK");
      throw error;
    }
  } finally {
    await database.end();
  }
}

async function seedBobOnlyMarker(orgId: string): Promise<void> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string })
    .TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'BOB-CUS', 'Bob-only customer', $2, 'Private City')
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, `bob-${orgId}@example.invalid`],
    );
    await database.query(
      `INSERT INTO categories (org_id, category_id, name)
       VALUES ($1, 'BOB-CAT', 'Bob-only category')
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price)
       VALUES ($1, 'BOB-PROD', 'BOB-CAT', 'Bob-only product', 999.99)
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
       VALUES ($1, 'BOB-ORDER', 'BOB-CUS', DATE '2026-12-16')
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO order_items (
         org_id, order_id, line_no, product_id, quantity, unit_price
       ) VALUES ($1, 'BOB-ORDER', 1, 'BOB-PROD', 1, 999.99)
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [orgId],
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
  const client = new Client({ name: "step-06-test", version: "1.0.0" });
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

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  aliceToken = await getAccessTokenForNewUser("Alice");
  bobToken = await getAccessTokenForNewUser("Bob");
  aliceOrgId = claim(aliceToken, "org");
  bobOrgId = claim(bobToken, "org");
  await seedOrganization(aliceOrgId);
  await seedOrganization(bobOrgId);
  await seedBobOnlyMarker(bobOrgId);
});

describe("learn-mcp-step-06", () => {
  it("exposes the inherited tools and three production tools", async () => {
    const client = await connect(aliceToken);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "answer_business_question",
        "compare_designs",
        "create_order",
        "describe_schema",
        "get_sales_summary",
        "list_orders",
      ]);
      expect(
        listed.tools.find((tool) => tool.name === "create_order")?.annotations
          ?.readOnlyHint,
      ).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("describes five tables and composite tenant keys", async () => {
    const client = await connect(aliceToken);
    try {
      const result = await client.callTool({ name: "describe_schema", arguments: {} });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      const text = result.content
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");
      expect(text).toContain("customers\n  Columns: org_id");
      expect(text).toContain("FOREIGN KEY");
      expect(text).toContain("-> customers(org_id, customer_id)");
      const output = result.structuredContent as {
        tables: Array<{
          name: string;
          keys: Array<{ type: string; columns: string[] }>;
        }>;
      };
      expect(output.tables).toHaveLength(5);
      expect(output.tables.map((table) => table.name).sort()).toEqual([
        "categories",
        "customers",
        "order_items",
        "orders",
        "products",
      ]);
      for (const table of output.tables) {
        const primary = table.keys.find((key) => key.type === "PRIMARY KEY");
        expect(primary?.columns[0]).toBe("org_id");
      }
    } finally {
      await client.close();
    }
  });

  it("answers fixed SQL questions only for the token's company", async () => {
    const alice = await connect(aliceToken);
    const bob = await connect(bobToken);
    try {
      const aliceResult = await alice.callTool({
        name: "answer_business_question",
        arguments: { question: "monthly_revenue" },
      });
      const aliceOutput = aliceResult.structuredContent as { rows: ScalarRow[] };
      expect(aliceOutput.rows).toHaveLength(12);
      const aliceText = aliceResult.content
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");
      expect(aliceText).toContain("month: 2026-01");
      expect(aliceText).toMatch(/revenue: \d/);

      const bobResult = await bob.callTool({
        name: "answer_business_question",
        arguments: { question: "monthly_revenue" },
      });
      const bobOutput = bobResult.structuredContent as { rows: ScalarRow[] };
      expect(bobOutput.rows).toHaveLength(12);
    } finally {
      await alice.close();
      await bob.close();
    }
  });

  it("shows the planted city anomaly and its normalized result", async () => {
    const client = await connect(aliceToken);
    try {
      const result = await client.callTool({
        name: "compare_designs",
        arguments: { question: "customer_cities" },
      });
      const output = result.structuredContent as {
        flatRows: ScalarRow[];
        normalizedRows: ScalarRow[];
        finding: string;
      };
      expect(output.flatRows.some((row) => row.customer_id === "CUS-001" && row.city_count === 2)).toBe(true);
      expect(output.normalizedRows.every((row) => row.city_count === 1)).toBe(true);
      expect(output.finding).toContain("conflicting cities");
      const text = result.content
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");
      expect(text).toContain("Flat spreadsheet:");
      expect(text).toContain("Normalized tables:");
      expect(text).toContain("customer_id: CUS-001");
    } finally {
      await client.close();
    }
  });

  it("pages orders with a stable opaque cursor", async () => {
    const client = await connect(aliceToken);
    try {
      const first = await client.callTool({
        name: "list_orders",
        arguments: { pageSize: 2 },
      });
      expect(first.isError, JSON.stringify(first)).not.toBe(true);
      const firstOutput = first.structuredContent as {
        orders: Array<{ order_id: string }>;
        nextCursor: string | null;
      };
      expect(firstOutput.orders).toHaveLength(2);
      expect(firstOutput.nextCursor).toEqual(expect.any(String));
      expect(JSON.stringify(first.content)).toContain(firstOutput.nextCursor);

      const second = await client.callTool({
        name: "list_orders",
        arguments: { pageSize: 2, cursor: firstOutput.nextCursor },
      });
      const secondOutput = second.structuredContent as {
        orders: Array<{ order_id: string }>;
      };
      expect(secondOutput.orders).toHaveLength(2);
      expect(secondOutput.orders.map((order) => order.order_id)).not.toContain(
        firstOutput.orders[0]?.order_id,
      );
    } finally {
      await client.close();
    }
  });

  it("returns bounded summaries and creates an atomic price-snapshotted order", async () => {
    const client = await connect(aliceToken);
    try {
      const summary = await client.callTool({
        name: "get_sales_summary",
        arguments: { dimension: "product", limit: 2 },
      });
      expect(summary.isError, JSON.stringify(summary)).not.toBe(true);
      const summaryOutput = summary.structuredContent as { rows: ScalarRow[] };
      expect(summaryOutput.rows).toHaveLength(2);

      const created = await client.callTool({
        name: "create_order",
        arguments: {
          customerId: "CUS-001",
          saleDate: "2026-12-16",
          items: [{ productId: "PROD-001", quantity: 2 }],
        },
      });
      expect(created.isError, JSON.stringify(created)).not.toBe(true);
      const createdOutput = created.structuredContent as {
        orderId: string;
        total: number;
        lineCount: number;
      };
      expect(createdOutput.orderId).toMatch(/^ORD-/);
      expect(createdOutput.lineCount).toBe(1);
      expect(createdOutput.total).toBeGreaterThan(0);

      const listed = await client.callTool({
        name: "list_orders",
        arguments: { startDate: "2026-12-16", pageSize: 10 },
      });
      const listedOutput = listed.structuredContent as {
        orders: Array<{ order_id: string; total: number }>;
      };
      expect(listedOutput.orders).toContainEqual(
        expect.objectContaining({
          order_id: createdOutput.orderId,
          total: createdOutput.total,
        }),
      );

      const snapshottedPrice = await forTenant(aliceOrgId, async (database) => {
        const result = await database.query<{ unit_price: number }>(
          `SELECT unit_price::double precision AS unit_price
           FROM order_items
           WHERE org_id = $1 AND order_id = $2 AND line_no = 1`,
          [aliceOrgId, createdOutput.orderId],
        );
        return result.rows[0]?.unit_price;
      });
      expect(snapshottedPrice).toBe(createdOutput.total / 2);

      const failedDate = "2026-12-17";
      const failed = await client.callTool({
        name: "create_order",
        arguments: {
          customerId: "CUS-001",
          saleDate: failedDate,
          items: [{ productId: "MISSING-PRODUCT", quantity: 1 }],
        },
      });
      expect(failed.isError).toBe(true);
      const afterFailure = await client.callTool({
        name: "list_orders",
        arguments: { startDate: failedDate, endDate: failedDate, pageSize: 10 },
      });
      const afterFailureOutput = afterFailure.structuredContent as {
        orders: Array<{ order_id: string }>;
      };
      expect(afterFailureOutput.orders).toEqual([]);
    } finally {
      await client.close();
    }
  }, 20_000);

  it("keeps Bob-only rows out of every tool when Alice calls it", async () => {
    const client = await connect(aliceToken);
    try {
      const calls = [
        { name: "describe_schema", arguments: {}, ownMarker: "customers" },
        {
          name: "answer_business_question",
          arguments: { question: "top_products" },
          ownMarker: "PROD-",
        },
        {
          name: "compare_designs",
          arguments: { question: "customer_cities" },
          ownMarker: "CUS-001",
        },
        {
          name: "list_orders",
          arguments: { pageSize: 10 },
          ownMarker: "ORD-",
        },
        {
          name: "get_sales_summary",
          arguments: { dimension: "product", limit: 50 },
          ownMarker: "PROD-",
        },
      ];

      for (const call of calls) {
        const result = await client.callTool(call);
        const serialized = JSON.stringify(result);
        expect(result.isError, call.name).not.toBe(true);
        expect(serialized, call.name).toContain(call.ownMarker);
        expect(serialized).not.toContain("Bob-only");
        expect(serialized).not.toContain("BOB-ORDER");
      }

      const crossTenantRead = await client.callTool({
        name: "list_orders",
        arguments: { productId: "BOB-PROD", pageSize: 10 },
      });
      expect(
        (crossTenantRead.structuredContent as { orders: unknown[] }).orders,
      ).toEqual([]);

      const crossTenantWrite = await client.callTool({
        name: "create_order",
        arguments: {
          customerId: "BOB-CUS",
          items: [{ productId: "BOB-PROD", quantity: 1 }],
        },
      });
      expect(crossTenantWrite.isError).toBe(true);
      expect(JSON.stringify(crossTenantWrite)).not.toContain("Bob-only");
    } finally {
      await client.close();
    }
  }, 20_000);
});

type ScalarRow = Record<string, string | number | boolean | null>;
