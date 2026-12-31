import { env } from "cloudflare:workers";
import {
  applyD1Migrations,
  introspectWorkflow,
  introspectWorkflowInstance,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import type { TenantContext } from "../src/tenant";
import { getAccessTokenForNewUser, workerFetch } from "./auth-helpers";
import { REPORT_YEAR, claim, connect, seedReportData } from "./report-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const PROTOCOL_VERSION = "2026-07-28";
const TASKS = "io.modelcontextprotocol/tasks";

type RpcResponse = {
  result?: Record<string, any>; // any: raw wire JSON, asserted field by field
  error?: { code: number; message: string; data?: unknown };
};

/** One raw request, so the tests see exactly what goes over the wire. */
async function rpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  supportsTasks = true,
): Promise<RpcResponse> {
  const name = params.taskId ?? params.name;
  const response = await workerFetch("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof name === "string" ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-17-task-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": supportsTasks
            ? { extensions: { [TASKS]: {} } }
            : {},
        },
      },
    }),
  });
  const text = await response.text();
  const data = text.startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data:"))?.slice(5);
  if (!data) throw new Error(`No JSON-RPC response: ${response.status} ${text}`);
  return JSON.parse(data) as RpcResponse;
}

async function startTask(token: string): Promise<string> {
  const started = await rpc(token, "tools/call", {
    name: "start_sales_report",
    arguments: { year: REPORT_YEAR },
  });
  expect(started.result, JSON.stringify(started)).toMatchObject({
    resultType: "task",
    status: "working",
  });
  const taskId = started.result!.taskId as string;
  expect(started.result!.structuredContent).toEqual({ reportId: taskId });
  return taskId;
}

let token: string;
let tenant: TenantContext;

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  token = await getAccessTokenForNewUser("Task Admin");
  tenant = {
    orgId: claim(token, "org"),
    userId: claim(token, "sub"),
    role: "admin",
    tier: "shared",
    databaseBinding: "shared",
  };
  await seedReportData(tenant.orgId);
});

// Each test makes several Neon connections, which together can pass 30 seconds.
describe("sales reports as MCP tasks", { timeout: 90_000 }, () => {
  it("advertises Tasks beside the Skills extension", async () => {
    const { result } = await rpc(token, "server/discover");
    expect(Object.keys(result!.capabilities.extensions)).toEqual(
      expect.arrayContaining([TASKS, "io.modelcontextprotocol/skills"]),
    );
  });

  it("runs from a task handle to the published report", async () => {
    const taskId = await startTask(token);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, taskId);

    // Found immediately: the row is written before the handle is returned.
    const first = await rpc(token, "tasks/get", { taskId });
    expect(first.result).toMatchObject({ resultType: "complete", taskId, status: "working", ttlMs: null });

    await instance.waitForStepResult({ name: "save-report" });
    const waiting = await rpc(token, "tasks/get", { taskId });
    expect(waiting.result).toMatchObject({ status: "working" });
    expect(waiting.result!.statusMessage).toMatch(/approve/);

    const asked = await rpc(token, "tools/call", {
      name: "approve_report",
      arguments: { reportId: taskId },
    });
    const { confirmationToken } = asked.result!.structuredContent as { confirmationToken: string };
    const approved = await rpc(token, "tools/call", {
      name: "approve_report",
      arguments: { reportId: taskId, confirmationToken },
    });
    expect(approved.result!.isError).toBeFalsy();
    await instance.waitForStatus("complete");

    const done = await rpc(token, "tasks/get", { taskId });
    expect(done.result).toMatchObject({
      status: "completed",
      result: {
        resultType: "complete",
        structuredContent: { reportId: taskId, status: "published", summary: { totalOrders: 2, totalRevenue: 100 } },
      },
    });

    // A finished task does not change.
    expect((await rpc(token, "tasks/cancel", { taskId })).error).toBeUndefined();
    expect((await rpc(token, "tasks/get", { taskId })).result!.status).toBe("completed");
  });

  it("gives clients without Tasks the plain result, whose status is readable at once", async () => {
    const started = await rpc(
      token,
      "tools/call",
      { name: "start_sales_report", arguments: { year: REPORT_YEAR } },
      false,
    );
    expect(started.result!.resultType).not.toBe("task");
    const { reportId } = started.result!.structuredContent;

    const client = await connect(token);
    try {
      const status = await client.callTool({ name: "get_report_status", arguments: { reportId } });
      expect(status.isError).toBeFalsy();
      expect((status.structuredContent as { finished: boolean }).finished).toBe(false);
    } finally {
      await client.close();
    }

    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const refused = await rpc(token, method, { taskId: reportId }, false);
      expect(refused.error?.code, method).toBe(-32021);
    }
  });

  it("refuses another company's task exactly like a missing one", async () => {
    const otherToken = await getAccessTokenForNewUser("Other Task Admin");
    const taskId = await startTask(token);
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const foreign = await rpc(otherToken, method, { taskId });
      const missing = await rpc(otherToken, method, { taskId: crypto.randomUUID() });
      expect(foreign.error?.code, method).toBe(-32602);
      expect(foreign.error, method).toEqual(missing.error);
    }
    expect((await rpc(token, "tasks/get", { taskId })).result!.status).toBe("working");
  });

  it("cancelling terminates the Workflow run and blocks approval", async () => {
    const taskId = await startTask(token);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, taskId);
    await instance.waitForStepResult({ name: "save-report" });

    const cancelled = await rpc(token, "tasks/cancel", { taskId });
    expect(cancelled.result).toMatchObject({ resultType: "complete" });
    await instance.waitForStatus("terminated");

    expect((await rpc(token, "tasks/get", { taskId })).result!.status).toBe("cancelled");
    const approve = await rpc(token, "tools/call", {
      name: "approve_report",
      arguments: { reportId: taskId },
    });
    expect(approve.result!.isError).toBe(true);
  });

  it("lets only the starter or an admin cancel", async () => {
    const memberToken = await getAccessTokenForNewUser("Task Member");
    const orgId = claim(memberToken, "org");
    const userId = claim(memberToken, "sub");
    await seedReportData(orgId);
    const taskId = await startTask(memberToken);
    await env.AUTH_DB.prepare(`UPDATE "member" SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind(userId, orgId)
      .run();

    const setStarter = (starter: string) =>
      withTenantDatabase({ ...tenant, orgId, userId }, (client) =>
        client.query(`UPDATE reports SET user_id = $3 WHERE org_id = $1 AND id = $2`, [orgId, taskId, starter]),
      );
    await setStarter("a-colleague");
    expect((await rpc(memberToken, "tasks/cancel", { taskId })).error?.code).toBe(-32602);
    expect((await rpc(memberToken, "tasks/get", { taskId })).result!.status).toBe("working");

    await setStarter(userId);
    expect((await rpc(memberToken, "tasks/cancel", { taskId })).error).toBeUndefined();
    expect((await rpc(memberToken, "tasks/get", { taskId })).result!.status).toBe("cancelled");
  });

  it("records a failed build, for the task and for the status tool", async () => {
    await using introspector = await introspectWorkflow(env.SALES_REPORT);
    await introspector.modifyAll(async (modifier) => {
      await modifier.disableRetryDelays();
      await modifier.mockStepError({ name: "compute-summary" }, new Error("internal detail"));
    });
    const taskId = await startTask(token);
    const [instance] = await introspector.get();
    await instance!.waitForStatus("errored");

    const failed = await rpc(token, "tasks/get", { taskId });
    expect(failed.result).toMatchObject({ status: "failed", error: { code: -32603 } });
    expect(JSON.stringify(failed)).not.toContain("internal detail");

    const status = await rpc(token, "tools/call", {
      name: "get_report_status",
      arguments: { reportId: taskId },
    });
    expect(status.result!.structuredContent).toMatchObject({ status: "errored", finished: true });
  });

  it("a late save cannot reopen a cancelled report", async () => {
    const { saveReport } = await import("../src/reports/workflow");
    const taskId = await startTask(token);
    await rpc(token, "tasks/cancel", { taskId });
    await saveReport(tenant, taskId, tenant.userId, {
      year: REPORT_YEAR, totalOrders: 0, totalRevenue: 0, byMonth: [], byProduct: [], byCustomer: [],
    });
    expect((await rpc(token, "tasks/get", { taskId })).result!.status).toBe("cancelled");
  });
});
