import { env } from "cloudflare:workers";
import { applyD1Migrations, introspectWorkflowInstance } from "cloudflare:test";
import { Client as PostgresClient } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import type { TenantContext } from "../src/tenant";
import { getAccessTokenForNewUser } from "./auth-helpers";
import { REPORT_YEAR, claim, connect, seedReportData } from "./report-helpers";
import { callConfirmed } from "./confirm-helper";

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

      const approved = await callConfirmed(client, {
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

      const crossApprove = await callConfirmed(otherClient, { name: "approve_report", arguments: { reportId } });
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

      const approve = await callConfirmed(client, { name: "approve_report", arguments: { reportId } });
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

  it("refuses when the approver is demoted between a failed publish and its retry", async () => {
    const token = await getAccessTokenForNewUser("Demoted Before Retry");
    const retryOrgId = claim(token, "org");
    const retryUserId = claim(token, "sub");
    await seedReportData(retryOrgId);

    // Makes publishing fail in the database, for this company only. The
    // sequence counts attempts, because a rollback does not undo nextval.
    const ownerUrl = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;
    const owner = new PostgresClient({ connectionString: ownerUrl });
    owner.on("error", () => {});
    await owner.connect();
    const name = `block_publish_${crypto.randomUUID().replaceAll("-", "")}`;
    const client = await connect(token);
    try {
      await owner.query(`
        CREATE SEQUENCE ${name};
        CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN
          PERFORM nextval('public.${name}');
          RAISE EXCEPTION 'publishing is blocked by a test';
        END $$;
        CREATE TRIGGER ${name} BEFORE UPDATE ON reports FOR EACH ROW
          WHEN (NEW.status = 'published' AND NEW.org_id::text = '${retryOrgId}')
          EXECUTE FUNCTION ${name}();`);

      const started = await client.callTool({
        name: "start_sales_report",
        arguments: { year: REPORT_YEAR + 4 },
      });
      const { reportId } = started.structuredContent as { reportId: string };
      await using instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      await instance.waitForStepResult({ name: "save-report" });
      const approved = await callConfirmed(client, { name: "approve_report", arguments: { reportId } });
      expect(approved.isError).toBeFalsy();

      // The first attempt passed the authority check, then failed to publish.
      await vi.waitFor(
        async () => {
          const attempts = await owner.query(`SELECT is_called FROM ${name}`);
          expect(attempts.rows[0]!.is_called).toBe(true);
        },
        { timeout: 8_000, interval: 100 },
      );
      await env.AUTH_DB.prepare(`UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?`)
        .bind("member", retryUserId, retryOrgId)
        .run();
      await owner.query(`DROP TRIGGER ${name} ON reports`);

      await instance.waitForStatus("complete");
      const status = await client.callTool({ name: "get_report_status", arguments: { reportId } });
      expect(status.structuredContent).toMatchObject({
        status: "refused",
        refusedReason: expect.stringMatching(/no longer an admin/),
      });
    } finally {
      await client.close();
      await owner.query(
        `DROP TRIGGER IF EXISTS ${name} ON reports; DROP FUNCTION IF EXISTS ${name}(); DROP SEQUENCE IF EXISTS ${name};`,
      );
      await owner.end();
    }
  }, 45_000);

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
