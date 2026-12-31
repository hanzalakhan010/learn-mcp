import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import { handleOrderImports, type ImportMessageBody } from "../src/imports/consumer";
import type { TenantContext } from "../src/tenant";
import { getAccessTokenForNewUser } from "./auth-helpers";
import { callConfirmed } from "./confirm-helper";
import { claim, connect, REPORT_YEAR, seedReportData } from "./report-helpers";

/**
 * One row per tool. The first test fails when a tool has no row, so a new tool
 * cannot be added without being run beside another company's data.
 */
type Case = {
  /** Makes the call as Alice. A function, because some need an ID made earlier. */
  args: () => Record<string, unknown>;
  /** Asks for something that belongs to Bob, or breaks a rule. It must be refused or find nothing. */
  wrong: () => Record<string, unknown>;
};

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

let alice: Client;
let bob: Client;
let aliceTenant: TenantContext;
let bobTenant: TenantContext;
let aliceToken: string;
let importId: string;
let reportId: string;
let bobReportId: string;
let bobMemberId: string;
let aliceMemberId: string;
const logged: Array<Record<string, unknown>> = [];
const queued: ImportMessageBody[] = [];

const item = { productId: "PROD-REPORT", quantity: 1 };
const bobItem = { productId: "PROD-BOB", quantity: 1 };
const none = () => ({});
const extra = () => ({ surprise: true });

const cases: Record<string, Case> = {
  describe_schema: { args: none, wrong: extra },
  answer_business_question: { args: () => ({ question: "top_products" }), wrong: () => ({ question: "DROP TABLE orders" }) },
  compare_designs: { args: () => ({ question: "customer_cities" }), wrong: () => ({ question: "x" }) },
  list_orders: { args: none, wrong: () => ({ pageSize: 51 }) },
  get_sales_summary: { args: () => ({ dimension: "product" }), wrong: () => ({ dimension: "company" }) },
  list_customers: { args: none, wrong: () => ({ pageSize: 0 }) },
  list_products: { args: none, wrong: () => ({ pageSize: 26 }) },
  find_products: { args: () => ({ query: "report product" }), wrong: () => ({ query: "" }) },
  prepare_order: {
    args: () => ({ customerId: "CUST-REPORT", items: [item] }),
    wrong: () => ({ customerId: "CUST-BOB", items: [bobItem] }),
  },
  create_order: {
    args: () => ({ customerId: "CUST-REPORT", items: [item] }),
    wrong: () => ({ customerId: "CUST-BOB", items: [bobItem] }),
  },
  add_to_draft: { args: () => ({ customerId: "CUST-REPORT", items: [item] }), wrong: () => ({ items: [{ ...item, quantity: 0 }] }) },
  view_draft: { args: none, wrong: extra },
  submit_draft: { args: none, wrong: () => ({ confirmationToken: "invented" }) },
  clear_draft: { args: none, wrong: () => ({ confirmationToken: "invented" }) },
  bulk_import_orders: {
    args: () => ({ csv: `customer_id,sale_date,product_id,quantity\nCUST-REPORT,${REPORT_YEAR}-03-01,PROD-REPORT,1` }),
    wrong: () => ({ csv: "company,secret\n1,2" }),
  },
  get_import_status: { args: () => ({ importId }), wrong: () => ({ importId: "IMP-BOB" }) },
  start_sales_report: { args: () => ({ year: REPORT_YEAR }), wrong: () => ({ year: 1800 }) },
  get_report_status: { args: () => ({ reportId }), wrong: () => ({ reportId: bobReportId }) },
  approve_report: { args: () => ({ reportId: aliceReadyReport }), wrong: () => ({ reportId: bobReportId }) },
  list_recent_events: { args: none, wrong: () => ({ limit: 51 }) },
  search_sales_policy: { args: () => ({ question: "What is the returns rule?" }), wrong: () => ({ question: "a" }) },
  add_policy_document: {
    args: () => ({ documentId: "returns", documentName: "returns.md", content: "Returns are accepted for 14 days." }),
    wrong: () => ({ documentId: "../escape", documentName: "x", content: "x" }),
  },
  list_my_companies: { args: none, wrong: extra },
  get_company_settings: { args: none, wrong: extra },
  update_company_settings: {
    args: () => ({ currency: "USD", fiscalYearStart: 1, salesThreshold: 0 }),
    wrong: () => ({ currency: "USD", fiscalYearStart: 13, salesThreshold: 0 }),
  },
  invite_member: { args: () => ({ email: `${crypto.randomUUID()}@example.com` }), wrong: () => ({ email: "not an email" }) },
  remove_member: { args: () => ({ membershipId: aliceMemberId }), wrong: () => ({ membershipId: bobMemberId }) },
  update_company_playbook: {
    args: () => ({ salesTargets: "Sell 10.", productTerms: "None.", signOffSteps: "Ask an admin." }),
    wrong: () => ({ salesTargets: "x".repeat(10_000), productTerms: "x", signOffSteps: "x" }),
  },
  list_audit_log: { args: none, wrong: () => ({ limit: 51 }) },
};

// Set before the cases run.
let aliceReadyReport: string;

async function tenantOf(token: string): Promise<TenantContext> {
  return { orgId: claim(token, "org"), userId: claim(token, "sub"), role: "admin", tier: "shared", databaseBinding: "shared" };
}

async function addReadyReport(tenant: TenantContext, id: string): Promise<string> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `INSERT INTO reports (org_id, id, user_id, year, status, summary)
       VALUES ($1, $2, $3, $4, 'awaiting_approval', $5::jsonb)`,
      [tenant.orgId, id, tenant.userId, REPORT_YEAR, JSON.stringify({
        year: REPORT_YEAR, totalOrders: 0, totalRevenue: 0, byMonth: [], byProduct: [], byCustomer: [],
      })],
    ),
  );
  return id;
}

/** Everything in Bob's company carries this word, so one search finds any leak. */
const MARK = "BOBSECRET";

async function fillBobsCompany(tenant: TenantContext): Promise<void> {
  await withTenantDatabase(tenant, async (client) => {
    const org = tenant.orgId;
    await client.query(`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'CAT-BOB', '${MARK} category')`, [org]);
    await client.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price, description)
       VALUES ($1, 'PROD-BOB', 'CAT-BOB', '${MARK} report product', 9999, '${MARK} description')`, [org]);
    await client.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUST-BOB', '${MARK} customer', 'bob@example.invalid', '${MARK} city')`, [org]);
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, ordered_at) VALUES ($1, '${MARK}-ORDER', 'CUST-BOB', '${REPORT_YEAR}-03-03')`, [org]);
    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, '${MARK}-ORDER', 1, 'PROD-BOB', 1, 9999)`, [org]);
    await client.query(
      `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1, 'IMP-BOB', '${MARK}', 'done', 1)`, [org]);
  });
}

async function membership(token: string): Promise<string> {
  const row = await env.AUTH_DB.prepare('SELECT id FROM "member" WHERE userId = ? AND organizationId = ?')
    .bind(claim(token, "sub"), claim(token, "org")).first<{ id: string }>();
  return row!.id;
}

/** A user with an unused allowance: Alice has spent her 20 writes a minute by now. */
async function newcomer(): Promise<{ client: Client; tenant: TenantContext }> {
  const token = await getAccessTokenForNewUser("Carol Everytool");
  const tenant = await tenantOf(token);
  await seedReportData(tenant.orgId);
  return { client: await connect(token), tenant };
}

const toolCalls = (tool: string) => logged.filter((line) => line.message === "tool_call" && line.tool === tool);

beforeAll(async () => {
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      logged.push(typeof line === "string" && line.startsWith("{") ? JSON.parse(line) : { message: String(line) });
    });
  }
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    queued.push(...[...messages].map((message) => message.body));
    return undefined as never;
  });
  // reports.spec.ts runs real Workflows. Here only the tools are under test.
  vi.spyOn(env.SALES_REPORT, "create").mockResolvedValue({} as WorkflowInstance);
  vi.spyOn(env.SALES_REPORT, "get").mockResolvedValue({ sendEvent: async () => {} } as unknown as WorkflowInstance);
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  const [first, bobToken] = await Promise.all([
    getAccessTokenForNewUser("Alice Everytool"),
    getAccessTokenForNewUser(`${MARK} Bob`),
  ]);
  aliceToken = first;
  [aliceTenant, bobTenant] = await Promise.all([tenantOf(aliceToken), tenantOf(bobToken)]);
  await Promise.all([seedReportData(aliceTenant.orgId), fillBobsCompany(bobTenant)]);
  [aliceReadyReport, bobReportId, aliceMemberId, bobMemberId] = await Promise.all([
    addReadyReport(aliceTenant, crypto.randomUUID()),
    addReadyReport(bobTenant, crypto.randomUUID()),
    membership(aliceToken),
    membership(bobToken),
  ]);
  alice = await connect(aliceToken);
  bob = await connect(bobToken);
  await bob.callTool({
    name: "add_policy_document",
    arguments: { documentId: "returns", documentName: `${MARK}.md`, content: `${MARK} returns rule: never.` },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([alice.close(), bob.close()]);
  vi.restoreAllMocks();
});

describe("every tool", () => {
  it("has a row in this file", async () => {
    const { tools } = await alice.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(cases).sort());
  });

  it("answers its own company, without another company's data", async () => {
    // In order: later tools use what earlier ones made.
    for (const [name, { args }] of Object.entries(cases)) {
      const result = await callConfirmed(alice, { name, arguments: args() });
      const text = JSON.stringify(result);
      // Alice is the only admin, so removing her is refused. Every other call works.
      expect(result.isError ?? false, `${name}: ${text}`).toBe(name === "remove_member");
      expect(text, name).not.toContain(MARK);
      expect(text, name).not.toContain(bobTenant.orgId);
      const made = result.structuredContent as { importId?: string; reportId?: string } | undefined;
      if (name === "bulk_import_orders") importId = made!.importId!;
      if (name === "start_sales_report") reportId = made!.reportId!;
    }
  }, 60_000);

  it("refuses wrong input and another company's IDs, and says nothing about them", async () => {
    for (const [name, { wrong }] of Object.entries(cases)) {
      const result = await callConfirmed(alice, { name, arguments: wrong() });
      const text = JSON.stringify(result);
      // prepare_order opens a form that lists what it could not find.
      if (name === "prepare_order") expect(text).toContain("0 resolved products");
      else expect(result.isError, `${name}: ${text}`).toBe(true);
      expect(text, name).not.toContain(MARK);
    }
  }, 60_000);

  it("never accepts a company or user ID", async () => {
    for (const [name, { args }] of Object.entries(cases)) {
      // Bob asks, so Alice stays under the limit of 120 requests a minute.
      for (const field of ["orgId", "userId"] as const) {
        const result = await bob.callTool({ name, arguments: { ...args(), [field]: aliceTenant[field] } });
        expect(result.isError, `${name} accepted ${field}`).toBe(true);
      }
    }
  }, 60_000);
});

describe("list_customers", () => {
  it("puts IDs and names in the text, where every chat app's model can read them, but no email", async () => {
    const result = await alice.callTool({ name: "list_customers", arguments: { query: "Report" } });
    const [part] = result.content as Array<{ text: string }>;
    expect(part!.text).toContain("CUST-REPORT");
    expect(part!.text).toContain("Report customer");
    expect(JSON.stringify(result)).not.toContain("@");
  });
});

describe("logs", () => {
  it("write one line per tool call, with these fields and no others", async () => {
    const before = toolCalls("list_customers").length;
    await alice.callTool({ name: "list_customers", arguments: { query: "Report customer" } });
    const lines = toolCalls("list_customers").slice(before);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      message: "tool_call",
      tool: "list_customers",
      orgId: aliceTenant.orgId,
      userId: aliceTenant.userId,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      outcome: "ok",
      durationMs: expect.any(Number),
    });
  });

  it("say what kind of error it was, never what the user typed", async () => {
    await alice.callTool({ name: "list_customers", arguments: { query: "private words", pageSize: 0 } });
    expect(toolCalls("list_customers").at(-1)).toMatchObject({ outcome: "error", error: "invalid_request" });
    expect(JSON.stringify(logged)).not.toContain("private words");
  });

  it("give the model a plain sentence when a tool breaks, and keep the real message out of both", async () => {
    vi.mocked(env.ORDER_IMPORTS.sendBatch).mockRejectedValueOnce(
      Object.assign(new Error("connect to db-secret-host.internal failed"), { code: "ECONNREFUSED" }),
    );
    const { client } = await newcomer();
    const result = await callConfirmed(client, { name: "bulk_import_orders", arguments: cases.bulk_import_orders!.args() });
    await client.close();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("Something went wrong on Stockroom's side");
    expect(JSON.stringify([result, logged])).not.toContain("db-secret-host");
    expect(toolCalls("bulk_import_orders").at(-1)).toMatchObject({ outcome: "error", error: "Error", code: "ECONNREFUSED" });
  });

  it("carry the tool call's request ID into the background job it started", async () => {
    const { client, tenant } = await newcomer();
    await callConfirmed(client, { name: "bulk_import_orders", arguments: cases.bulk_import_orders!.args() });
    await client.close();
    const call = toolCalls("bulk_import_orders").at(-1)!;
    const body = queued.at(-1)!;
    const ack = vi.fn();
    await handleOrderImports({
      queue: "test",
      messages: [{ id: "1", timestamp: new Date(), attempts: 1, body, ack, retry: vi.fn() }],
    } as unknown as MessageBatch<ImportMessageBody>);
    expect(ack).toHaveBeenCalledOnce();
    expect(logged.filter((line) => line.message === "job").at(-1)).toEqual({
      message: "job",
      job: "import_batch",
      orgId: tenant.orgId,
      userId: tenant.userId,
      requestId: call.requestId,
      outcome: "ok",
      durationMs: expect.any(Number),
    });
  });

  it("never hold a token, an email address or a customer's name", () => {
    const all = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThan(50);
    for (const secret of [aliceToken, "@example", "Report customer", MARK, "returns rule"]) {
      expect(all.includes(secret), secret).toBe(false);
    }
  });
});
