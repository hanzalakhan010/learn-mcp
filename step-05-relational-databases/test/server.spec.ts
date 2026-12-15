import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { beforeAll, describe, expect, it } from "vitest";
import { withDatabase } from "../src/db/client";
import { MCP_URL, getAccessTokenForNewUser } from "./auth-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000005";

let aliceToken: string;
let bobToken: string;
let aliceOrgId: string;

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
  await withDatabase(async (database) => {
    await database.query("BEGIN");
    try {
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
  });
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "step-05-test", version: "1.0.0" });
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
  await seedOrganization(aliceOrgId);
});

describe("learn-mcp-step-05", () => {
  it("exposes only the three read-only sales tools", async () => {
    const client = await connect(aliceToken);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "answer_business_question",
        "compare_designs",
        "describe_schema",
      ]);
      expect(listed.tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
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
      expect(bobOutput.rows).toEqual([]);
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
});

type ScalarRow = Record<string, string | number | boolean | null>;
