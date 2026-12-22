import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, introspectWorkflowInstance } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as PostgresClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import type { TenantContext } from "../src/tenant";
import { MCP_URL, getAccessTokenForNewUser } from "./auth-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const REPORT_YEAR = 2021; // a year no other test's seed data uses, so counts are exact; must stay <= the year cap in start_sales_report's input schema (currentYear)

let adminToken: string;
let orgId: string;
let adminUserId: string;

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

/** Seeds one category, product, customer and two orders in REPORT_YEAR for the given org. */
async function seedReportData(orgId: string): Promise<void> {
  const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;
  const database = new PostgresClient({ connectionString: ownerUrl });
  database.on("error", () => {});
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      `INSERT INTO categories (org_id, category_id, name) VALUES ($1, 'CAT-REPORT', 'Report category')
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO products (org_id, product_id, category_id, name, current_price, description)
       VALUES ($1, 'PROD-REPORT', 'CAT-REPORT', 'Report product', 20.00, 'A product used only by the report tests.')
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );
    await database.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUST-REPORT', 'Report customer', $2, 'Report City')
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, `report-${orgId}@example.invalid`],
    );
    for (const [orderId, date, quantity] of [
      ["RPT-ORDER-1", `${REPORT_YEAR}-02-10`, 3],
      ["RPT-ORDER-2", `${REPORT_YEAR}-05-20`, 2],
    ] as const) {
      await database.query(
        `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
         VALUES ($1, $2, 'CUST-REPORT', $3::date)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, orderId, date],
      );
      await database.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, $2, 1, 'PROD-REPORT', $3, 20.00)
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [orgId, orderId, quantity],
      );
    }
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK");
    throw error;
  } finally {
    await database.end();
  }
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "step-13-report-test", version: "1.0.0" });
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
  adminToken = await getAccessTokenForNewUser("Report Admin");
  orgId = claim(adminToken, "org");
  adminUserId = claim(adminToken, "sub");
  await seedReportData(orgId);
});

describe("sales reports", () => {
  it("builds, approves, and publishes a report, with the correct totals", async () => {
    const client = await connect(adminToken);
    try {
      const started = await client.callTool({
        name: "start_sales_report",
        arguments: { year: REPORT_YEAR },
      });
      expect(started.isError).toBeFalsy();
      const { reportId } = started.structuredContent as { reportId: string };

      await using instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      await instance.waitForStepResult({ name: "save-report" });

      const beforeApproval = await client.callTool({
        name: "get_report_status",
        arguments: { reportId },
      });
      const beforeStructured = beforeApproval.structuredContent as { status: string };
      expect(beforeStructured.status).toBe("awaiting_approval");

      const approved = await client.callTool({
        name: "approve_report",
        arguments: { reportId },
      });
      expect(approved.isError).toBeFalsy();

      await instance.waitForStatus("complete");

      const after = await client.callTool({ name: "get_report_status", arguments: { reportId } });
      const result = after.structuredContent as {
        status: string;
        finished: boolean;
        summary: { year: number; totalOrders: number; totalRevenue: number } | null;
      };
      expect(result.status).toBe("published");
      expect(result.finished).toBe(true);
      expect(result.summary).not.toBeNull();
      expect(result.summary!.year).toBe(REPORT_YEAR);
      expect(result.summary!.totalOrders).toBe(2);
      expect(result.summary!.totalRevenue).toBeCloseTo(3 * 20 + 2 * 20, 2);
    } finally {
      await client.close();
    }
  });

  it("refuses a report ID from another company, for status and for approval", async () => {
    const otherToken = await getAccessTokenForNewUser("Other Company Admin");
    const otherOrgId = claim(otherToken, "org");
    await seedReportData(otherOrgId);
    const otherClient = await connect(otherToken);
    const ownClient = await connect(adminToken);
    try {
      const started = await ownClient.callTool({
        name: "start_sales_report",
        arguments: { year: REPORT_YEAR + 1 },
      });
      const { reportId } = started.structuredContent as { reportId: string };

      const crossStatus = await otherClient.callTool({ name: "get_report_status", arguments: { reportId } });
      expect(crossStatus.isError).toBe(true);

      const crossApprove = await otherClient.callTool({ name: "approve_report", arguments: { reportId } });
      expect(crossApprove.isError).toBe(true);
    } finally {
      await otherClient.close();
      await ownClient.close();
    }
  });

  it("refuses approval from a non-admin member", async () => {
    const memberToken = await getAccessTokenForNewUser("Report Member");
    // This user's own organization makes them its admin by default, so
    // instead check that they cannot approve a report in someone else's
    // company at all (get_report_status/approve_report already enforce that
    // above); here we additionally confirm a demoted admin in their OWN
    // company is refused, which exercises the same role check approve_report
    // applies before sending the event.
    const memberOrgId = claim(memberToken, "org");
    const memberUserId = claim(memberToken, "sub");
    await seedReportData(memberOrgId);
    await env.AUTH_DB.prepare(`UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?`)
      .bind("member", memberUserId, memberOrgId)
      .run();

    const client = await connect(memberToken);
    try {
      const started = await client.callTool({
        name: "start_sales_report",
        arguments: { year: REPORT_YEAR + 2 },
      });
      const { reportId } = started.structuredContent as { reportId: string };
      await using instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      await instance.waitForStepResult({ name: "save-report" });

      const approve = await client.callTool({ name: "approve_report", arguments: { reportId } });
      expect(approve.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("refuses to publish when the approver is demoted between approval and publish", async () => {
    const adminToken2 = await getAccessTokenForNewUser("Demoted Admin");
    const orgId2 = claim(adminToken2, "org");
    const userId2 = claim(adminToken2, "sub");
    await seedReportData(orgId2);

    const client = await connect(adminToken2);
    try {
      const started = await client.callTool({
        name: "start_sales_report",
        arguments: { year: REPORT_YEAR + 3 },
      });
      const { reportId } = started.structuredContent as { reportId: string };
      await using instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      await instance.waitForStepResult({ name: "save-report" });

      // Demote the approver before sending the approval event: the
      // recheck-authority step runs after the event arrives, so it must see
      // this demotion and refuse to publish.
      await env.AUTH_DB.prepare(`UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?`)
        .bind("member", userId2, orgId2)
        .run();

      // Deliver the approval event directly, as if approve_report had accepted
      // it just before the demotion: the tool itself now refuses this user.
      const run = await env.SALES_REPORT.get(reportId);
      await run.sendEvent({ type: "approval", payload: { approverId: userId2 } });

      await instance.waitForStatus("complete");

      const status = await client.callTool({ name: "get_report_status", arguments: { reportId } });
      const result = status.structuredContent as { status: string; refusedReason: string | null };
      expect(result.status).toBe("refused");
      expect(result.refusedReason).toMatch(/no longer an admin/);
    } finally {
      await client.close();
    }
  });

  it("a retried save-report upsert never creates a duplicate report row", async () => {
    const { saveReport } = await import("../src/reports/workflow");
    const tenant: TenantContext = { orgId, userId: adminUserId, role: "admin", tier: "shared", databaseBinding: "shared" };
    const instanceId = `retry-test-${crypto.randomUUID()}`;
    const summary = {
      year: REPORT_YEAR,
      totalOrders: 1,
      totalRevenue: 20,
      byMonth: [],
      byProduct: [],
      byCustomer: [],
    };

    await saveReport(tenant, instanceId, adminUserId, summary);
    await saveReport(tenant, instanceId, adminUserId, summary);

    const rows = await withTenantDatabase(tenant, (c) =>
      c.query(`SELECT count(*)::int AS n FROM reports WHERE org_id = $1 AND id = $2`, [orgId, instanceId]),
    );
    expect(rows.rows[0]!.n).toBe(1);
  });
});
