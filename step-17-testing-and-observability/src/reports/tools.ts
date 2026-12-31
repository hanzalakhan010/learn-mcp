import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { canAdmin, canRead, canWrite } from "../security/scopes";
import type { Identity } from "../identity";
import { tenantEnvelope } from "../tenant";
import { consumeWriteOrError, rateLimitErrorSchema } from "../user-state";
import { TASK_STATUS_URI } from "../widget-resources";
import { insertRunningReport, markErrored, readReportRow } from "./records";
import { reportStatusOutput, reportStatusResult } from "./status";
import { clientSupportsTasks, withTaskHandle } from "./tasks";
import { logError } from "../observability/log";
import { confirmAction, confirmationRequiredSchema, confirmationTokenInput } from "../security/confirm";
import { refused } from "../security/results";
import { recordIdSchema } from "../validation";
import { traced } from "../observability/trace";

const startReportInput = z
  .object({
    // Read the clock inside the check: a Worker's clock reads 1970 while the module loads.
    year: z.number().int().min(2000)
      .refine((year) => year <= new Date().getUTCFullYear(), "The year cannot be in the future.")
      .describe("The calendar year to report on."),
  })
  .strict();

const startReportOutput = z.object({
  reportId: z.string(),
});

const reportIdInput = z
  .object({
    reportId: recordIdSchema,
  })
  .strict();

const approveReportOutput = z.object({
  reportId: z.string(),
  sent: z.boolean(),
});

export function registerReportTools(server: McpServer, identity: Identity, requestId: string): void {
  registerAppTool(
    server,
    "start_sales_report",
    {
      scopeChallenge: canWrite,
      title: "Start a yearly sales report",
      description:
        "Starts building a sales report for one calendar year in the background and returns a report ID right away. Check progress with get_report_status, and approve it with approve_report once it is ready. Never accepts a company or user ID.",
      inputSchema: startReportInput,
      // A task's final result is this tool's result, so the finished report is
      // one of its shapes too.
      outputSchema: z.union([startReportOutput, reportStatusOutput, rateLimitErrorSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ year }, ctx) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;

      const reportId = crypto.randomUUID();
      const row = await insertRunningReport(identity, reportId, year);
      try {
        await traced("workflow create", { workflow: "sales-report", orgId: identity.orgId, requestId, reportId }, () =>
          env.SALES_REPORT.create({ id: reportId, params: { ...tenantEnvelope(identity, requestId), year } }),
        );
      } catch (error) {
        logError("Could not start a report's Workflow", error);
        await markErrored(identity, reportId, "The report could not be started. Try again.");
        return {
          content: [{ type: "text", text: "The report could not be started. Try again." }],
          isError: true,
        };
      }

      const started = {
        content: [{
          type: "text" as const,
          text: `Started report ${reportId} for ${year}. Check get_report_status for progress.`,
        }],
        structuredContent: { reportId },
      };
      return clientSupportsTasks(ctx) ? withTaskHandle(started, reportId, row) : started;
    },
  );

  registerAppTool(
    server,
    "get_report_status",
    {
      scopeChallenge: canRead,
      title: "Check a sales report's status",
      description:
        "Reports a sales report's current status and, once it is ready, its summary. Refuses a report ID from another company.",
      inputSchema: reportIdInput,
      outputSchema: reportStatusOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ reportId }) => {
      const row = await readReportRow(identity, reportId);
      if (!row) {
        return {
          content: [{ type: "text", text: "No report with that ID was found for your company." }],
          isError: true,
        };
      }

      return reportStatusResult(reportId, row);
    },
  );

  server.registerTool(
    "approve_report",
    {
      scopeChallenge: canAdmin,
      title: "Approve a sales report for publishing",
      description:
        "Approves a sales report that is waiting for approval, so it publishes, after the user confirms it. Only an admin of the signed-in company may approve a report.",
      inputSchema: reportIdInput.extend({ confirmationToken: confirmationTokenInput }),
      outputSchema: z.union([approveReportOutput, rateLimitErrorSchema, confirmationRequiredSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, request) => {
      const { reportId } = args;
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;

      if (identity.role !== "admin") {
        return refused("Forbidden: only a company admin may approve a report.");
      }

      const row = await readReportRow(identity, reportId);
      if (!row) {
        return {
          content: [{ type: "text", text: "No report with that ID was found for your company." }],
          isError: true,
        };
      }
      if (row.status !== "awaiting_approval") {
        return {
          content: [{ type: "text", text: `Report ${reportId} is ${row.status} and cannot be approved now.` }],
          isError: true,
        };
      }

      const summary = row.summary as { year: number; totalOrders: number; totalRevenue: number } | null;
      const gate = await confirmAction(request, identity, {
        tool: "approve_report",
        args,
        action: `This publishes the ${summary?.year ?? ""} sales report to the whole company: ${summary?.totalOrders ?? 0} orders, ${(summary?.totalRevenue ?? 0).toFixed(2)} total revenue. It cannot be unpublished.`,
        type: "publish",
        version: row.updated_at.toISOString(),
      });
      if (!gate.confirmed) return gate.result;

      const instance = await env.SALES_REPORT.get(reportId);
      await traced("workflow event", { workflow: "sales-report", orgId: identity.orgId, requestId, reportId }, () =>
        instance.sendEvent({ type: "approval", payload: { approverId: identity.userId } }),
      );

      return {
        content: [{ type: "text", text: `Sent approval for report ${reportId}.` }],
        structuredContent: { reportId, sent: true },
      };
    },
  );
}
