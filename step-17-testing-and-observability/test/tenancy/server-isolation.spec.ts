import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as PostgresClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenantDatabase } from "../../src/db/client";
import type { TenantContext } from "../../src/tenant";
import { MCP_URL, getAccessTokenForNewUser } from "../auth-helpers";
import { workerFetch } from "../auth-helpers";
import { tenantKey } from "../../src/tenant";
import { deterministicEmbedding } from "../../src/embeddings";
import { vectorLiteral } from "../../src/embedding-contract";
import {
  ORDER_FORM_URI,
  ORDERS_TABLE_URI,
  SALES_CHART_URI,
  TASK_STATUS_URI,
} from "../../src/widget-resources";
import { callConfirmed } from "../confirm-helper";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const DEMO_ORG_ID = "00000000-0000-4000-8000-000000000005";

let aliceToken: string;
let bobToken: string;
let aliceOrgId: string;
let bobOrgId: string;

function sharedTenant(orgId: string): TenantContext {
  return {
    orgId,
    userId: "test-user",
    role: "admin",
    tier: "shared",
    databaseBinding: "shared",
  };
}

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

async function seedOrganization(orgId: string, ownerUrl?: string): Promise<void> {
  ownerUrl ??= (env as unknown as { TEST_OWNER_DATABASE_URL: string })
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
        `INSERT INTO products (
           org_id, product_id, category_id, name, current_price, description
         )
         SELECT $1, product_id, category_id, name, current_price, description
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

async function seedBobOnlyMarker(orgId: string, ownerUrl?: string): Promise<void> {
  ownerUrl ??= (env as unknown as { TEST_OWNER_DATABASE_URL: string })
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
      `INSERT INTO products (
         org_id, product_id, category_id, name, current_price, description
       )
       VALUES (
         $1, 'BOB-PROD', 'BOB-CAT', 'Bob-only product', 999.99,
         'A product visible only to Bob company users.'
       )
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

async function seedPolicy(
  orgId: string,
  rule: string,
  ownerUrl?: string,
): Promise<void> {
  ownerUrl ??= (env as unknown as { TEST_OWNER_DATABASE_URL: string })
    .TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      `INSERT INTO policy_documents (org_id, document_id, name)
       VALUES ($1, 'discounts', 'discounts.md')
       ON CONFLICT (org_id, document_id) DO UPDATE SET name = EXCLUDED.name`,
      [orgId],
    );
    await database.query(
      `INSERT INTO policy_passages (
         org_id, document_id, line, content, embedding
       ) VALUES ($1, 'discounts', 1, $2, $3::vector)
       ON CONFLICT (org_id, document_id, line) DO UPDATE
       SET content = EXCLUDED.content, embedding = EXCLUDED.embedding`,
      [orgId, rule, vectorLiteral(deterministicEmbedding(rule))],
    );
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK");
    throw error;
  } finally {
    await database.end();
  }
}

async function seedProductEmbeddings(
  orgId: string,
  ownerUrl?: string,
): Promise<void> {
  ownerUrl ??= (env as unknown as { TEST_OWNER_DATABASE_URL: string })
    .TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    const products = await database.query<{
      product_id: string;
      description: string;
    }>(
      "SELECT product_id, description FROM products WHERE org_id = $1",
      [orgId],
    );
    for (const product of products.rows) {
      await database.query(
        `UPDATE products SET description_embedding = $1::vector
         WHERE org_id = $2 AND product_id = $3`,
        [
          vectorLiteral(deterministicEmbedding(product.description)),
          orgId,
          product.product_id,
        ],
      );
    }
  } finally {
    await database.end();
  }
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "step-17-test", version: "1.0.0" });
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
  await env.AUTH_DB.prepare(
    `UPDATE "tenantRegistry"
     SET tier = 'enterprise', databaseBinding = 'enterprise', updatedAt = ?
     WHERE orgId = ?`,
  )
    .bind(new Date().toISOString(), bobOrgId)
    .run();
  const enterpriseOwnerUrl = (
    env as unknown as { ENTERPRISE_TEST_OWNER_DATABASE_URL: string }
  ).ENTERPRISE_TEST_OWNER_DATABASE_URL;
  await seedOrganization(aliceOrgId);
  await seedOrganization(bobOrgId, enterpriseOwnerUrl);
  await seedBobOnlyMarker(bobOrgId, enterpriseOwnerUrl);
  await seedPolicy(
    aliceOrgId,
    "Alice confidential discount maximum is ten percent.",
  );
  await seedPolicy(
    bobOrgId,
    "Bob confidential discount maximum is five percent.",
    enterpriseOwnerUrl,
  );
  await seedProductEmbeddings(aliceOrgId);
  await seedProductEmbeddings(bobOrgId, enterpriseOwnerUrl);
});

describe("learn-mcp-step-17", () => {
  it("exposes the inherited, production, retrieval and playbook tools", async () => {
    const client = await connect(aliceToken);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "add_policy_document",
        "add_to_draft",
        "answer_business_question",
        "approve_report",
        "bulk_import_orders",
        "clear_draft",
        "compare_designs",
        "create_order",
        "describe_schema",
        "find_products",
        "get_company_settings",
        "get_import_status",
        "get_report_status",
        "get_sales_summary",
        "invite_member",
        "list_audit_log",
        "list_customers",
        "list_my_companies",
        "list_orders",
        "list_products",
        "list_recent_events",
        "prepare_order",
        "remove_member",
        "search_sales_policy",
        "start_sales_report",
        "submit_draft",
        "update_company_playbook",
        "update_company_settings",
        "view_draft",
      ]);
      expect(
        listed.tools.find((tool) => tool.name === "create_order")?.annotations
          ?.readOnlyHint,
      ).toBe(false);
      expect(listed.tools.find((tool) => tool.name === "list_orders")?._meta).toMatchObject({
        ui: { resourceUri: ORDERS_TABLE_URI },
      });
      expect(listed.tools.find((tool) => tool.name === "get_sales_summary")?._meta).toMatchObject({
        ui: { resourceUri: SALES_CHART_URI },
      });
      expect(listed.tools.find((tool) => tool.name === "prepare_order")?._meta).toMatchObject({
        ui: { resourceUri: ORDER_FORM_URI },
      });
      // The evals showed that the model needs this one to find a customer's ID.
      expect(listed.tools.find((tool) => tool.name === "list_customers")?._meta).toMatchObject({
        ui: { visibility: ["model", "app"] },
      });
      for (const name of ["list_products", "create_order"]) {
        expect(listed.tools.find((tool) => tool.name === name)?._meta).toMatchObject({
          ui: { visibility: ["app"] },
        });
      }
      for (const tool of listed.tools) {
        const schema = JSON.stringify(tool.inputSchema);
        expect(schema, tool.name).not.toMatch(
          /org_?id|organization_?id|user_?id/i,
        );
      }
    } finally {
      await client.close();
    }
  });

  it("serves three self-contained MCP App resources", async () => {
    const client = await connect(aliceToken);
    try {
      const listed = await client.listResources();
      expect(listed.resources.map((resource) => resource.uri).sort()).toEqual(
        [ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI].sort(),
      );
      for (const uri of [ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI]) {
        const resource = await client.readResource({ uri });
        const content = resource.contents[0];
        expect(content?.mimeType).toBe("text/html;profile=mcp-app");
        expect(content && "text" in content ? content.text : "").toContain("<div id=\"root\"></div>");
        expect(content && "text" in content ? content.text : "").not.toMatch(
          /<script[^>]+src=/i,
        );
      }
    } finally {
      await client.close();
    }
  });

  it("exposes only static widget resources and no prompts as tenant paths", async () => {
    const client = await connect(aliceToken);
    try {
      const resources = await client.listResources();
      expect(resources.resources.map((resource) => resource.uri).sort()).toEqual(
        [ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, TASK_STATUS_URI].sort(),
      );
      await expect(client.listPrompts()).resolves.toMatchObject({ prompts: [] });
    } finally {
      await client.close();
    }
  });

  it("returns only each signed-in company's policy passage", async () => {
    const alice = await connect(aliceToken);
    const bob = await connect(bobToken);
    try {
      const question = "confidential discount maximum";
      const aliceResult = await alice.callTool({
        name: "search_sales_policy",
        arguments: { question },
      });
      const bobResult = await bob.callTool({
        name: "search_sales_policy",
        arguments: { question },
      });
      expect(JSON.stringify(aliceResult)).toContain("Alice confidential");
      expect(JSON.stringify(aliceResult)).not.toContain("Bob confidential");
      expect(JSON.stringify(bobResult)).toContain("Bob confidential");
      expect(JSON.stringify(bobResult)).not.toContain("Alice confidential");
    } finally {
      await alice.close();
      await bob.close();
    }
  });

  it("uses lexical search beside vectors for exact product codes", async () => {
    const client = await connect(aliceToken);
    try {
      const result = await client.callTool({
        name: "find_products",
        arguments: { query: "PROD-003", limit: 1 },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).toContain("PROD-003");
      expect(JSON.stringify(result)).toContain("Label Printer");
    } finally {
      await client.close();
    }
  });

  it("uses live roles so a demoted admin is refused immediately", async () => {
    await env.AUTH_DB.prepare(
      'UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?',
    )
      .bind("member", claim(aliceToken, "sub"), aliceOrgId)
      .run();
    const client = await connect(aliceToken);
    try {
      const result = await client.callTool({
        name: "update_company_settings",
        arguments: { currency: "USD", fiscalYearStart: 1, salesThreshold: 100 },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain("Forbidden");
      const policyResult = await callConfirmed(client, {
        name: "add_policy_document",
        arguments: {
          documentId: "member-test",
          documentName: "member-test.md",
          content: "1. Members must not replace this document.",
        },
      });
      expect(policyResult.isError).toBe(true);
      expect(JSON.stringify(policyResult)).toContain("Only a company administrator");
    } finally {
      await client.close();
      await env.AUTH_DB.prepare(
        'UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?',
      )
        .bind("owner", claim(aliceToken, "sub"), aliceOrgId)
        .run();
    }
  });

  it("refuses a removed member's still-valid token on the next request", async () => {
    const userId = claim(aliceToken, "sub");
    const membership = await env.AUTH_DB.prepare(
      'SELECT id, role, createdAt FROM "member" WHERE userId = ? AND organizationId = ?',
    )
      .bind(userId, aliceOrgId)
      .first<{ id: string; role: string; createdAt: string }>();
    expect(membership).not.toBeNull();
    await env.AUTH_DB.prepare(
      'DELETE FROM "member" WHERE userId = ? AND organizationId = ?',
    )
      .bind(userId, aliceOrgId)
      .run();
    try {
      const response = await workerFetch("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(403);
    } finally {
      if (membership) {
        await env.AUTH_DB.prepare(
          `INSERT INTO "member" (id, organizationId, userId, role, createdAt)
           VALUES (?, ?, ?, ?, ?)`,
        )
          .bind(membership.id, aliceOrgId, userId, membership.role, membership.createdAt)
          .run();
      }
    }
  });

  it("keeps settings cache entries isolated by company", async () => {
    const aliceKey = tenantKey(sharedTenant(aliceOrgId), "settings");
    const bobKey = tenantKey(sharedTenant(bobOrgId), "settings");
    await env.SETTINGS.put(aliceKey, JSON.stringify({ company: "alice" }));
    await env.SETTINGS.put(bobKey, JSON.stringify({ company: "bob" }));
    expect(await env.SETTINGS.get(aliceKey)).toContain("alice");
    expect(await env.SETTINGS.get(aliceKey)).not.toContain("bob");
  });

  it("updates settings and scopes invitations and removals to the token company", async () => {
    const client = await connect(aliceToken);
    const invitedEmail = `${crypto.randomUUID()}@example.com`;
    const bobUserId = claim(bobToken, "sub");
    const membershipId = crypto.randomUUID();
    try {
      const updated = await client.callTool({
        name: "update_company_settings",
        arguments: {
          currency: "PKR",
          fiscalYearStart: 7,
          salesThreshold: 2500,
        },
      });
      expect(updated.isError, JSON.stringify(updated)).not.toBe(true);
      const settings = await client.callTool({
        name: "get_company_settings",
        arguments: {},
      });
      expect(settings.structuredContent).toEqual({
        currency: "PKR",
        fiscalYearStart: 7,
        salesThreshold: 2500,
      });

      const invitation = await callConfirmed(client, {
        name: "invite_member",
        arguments: { email: invitedEmail, role: "member" },
      });
      expect(invitation.isError, JSON.stringify(invitation)).not.toBe(true);
      const invitationId = (invitation.structuredContent as { id: string }).id;
      const storedInvitation = await env.AUTH_DB.prepare(
        'SELECT organizationId FROM "invitation" WHERE id = ?',
      )
        .bind(invitationId)
        .first<{ organizationId: string }>();
      expect(storedInvitation?.organizationId).toBe(aliceOrgId);

      await env.AUTH_DB.prepare(
        `INSERT INTO "member" (id, organizationId, userId, role, createdAt)
         VALUES (?, ?, ?, 'member', ?)`,
      )
        .bind(membershipId, aliceOrgId, bobUserId, new Date().toISOString())
        .run();
      const removed = await callConfirmed(client, {
        name: "remove_member",
        arguments: { membershipId },
      });
      expect(removed.structuredContent).toEqual({
        status: "removed",
        id: membershipId,
      });
      const remaining = await env.AUTH_DB.prepare(
        'SELECT id FROM "member" WHERE id = ?',
      )
        .bind(membershipId)
        .first();
      expect(remaining).toBeNull();
    } finally {
      await client.close();
      await env.AUTH_DB.prepare('DELETE FROM "member" WHERE id = ?')
        .bind(membershipId)
        .run();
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

  it("prepares a named order draft without writing", async () => {
    const countOrders = () =>
      withTenantDatabase(sharedTenant(aliceOrgId), async (database) => {
        const result = await database.query<{ count: number }>(
          "SELECT count(*)::integer AS count FROM orders WHERE org_id = $1",
          [aliceOrgId],
        );
        return result.rows[0]?.count;
      });
    const before = await countOrders();
    const client = await connect(aliceToken);
    try {
      const prepared = await client.callTool({
        name: "prepare_order",
        arguments: {
          customerId: "CUS-001",
          saleDate: "2026-12-17",
          items: [
            { productId: "PROD-001", quantity: 2 },
            { productId: "MISSING-PRODUCT", quantity: 1 },
          ],
        },
      });
      expect(prepared.isError, JSON.stringify(prepared)).not.toBe(true);
      expect(prepared.structuredContent).toMatchObject({
        saleDate: "2026-12-17",
        customer: { customerId: "CUS-001" },
        items: [{ productId: "PROD-001", quantity: 2 }],
        missingCustomerId: null,
        missingProductIds: ["MISSING-PRODUCT"],
      });
      expect(await countOrders()).toBe(before);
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

      const created = await callConfirmed(client, {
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

      const snapshottedPrice = await withTenantDatabase(sharedTenant(aliceOrgId), async (database) => {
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
      const failed = await callConfirmed(client, {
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
  }, 45_000);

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
        {
          name: "list_customers",
          arguments: { query: "", pageSize: 25 },
          ownMarker: "CUS-",
        },
        {
          name: "list_products",
          arguments: { query: "", pageSize: 25 },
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
        arguments: { orderId: "BOB-ORDER", pageSize: 10 },
      });
      expect(
        (crossTenantRead.structuredContent as { orders: unknown[] }).orders,
      ).toEqual([]);

      const crossTenantCustomer = await client.callTool({
        name: "list_customers",
        arguments: { query: "BOB-CUS", pageSize: 10 },
      });
      expect(
        (crossTenantCustomer.structuredContent as { customers: unknown[] }).customers,
      ).toEqual([]);

      const crossTenantWrite = await callConfirmed(client, {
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
  }, 60_000);
});

type ScalarRow = Record<string, string | number | boolean | null>;
