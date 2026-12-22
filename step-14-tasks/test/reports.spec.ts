import { env } from "cloudflare:workers";
import { applyD1Migrations, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import type { TenantContext } from "../src/tenant";
import { getAccessTokenForNewUser } from "./auth-helpers";
import { REPORT_YEAR, claim, connect, seedReportData } from "./report-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

let adminToken: string;
let orgId: string;
let adminUserId: string;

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
