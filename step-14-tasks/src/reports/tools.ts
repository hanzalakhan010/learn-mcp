import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { withTenantDatabase } from "../db/client";
import type { Identity } from "../identity";
import { tenantEnvelope } from "../tenant";
import { consumeWriteOrError, rateLimitErrorSchema } from "../user-state";
import { TASK_STATUS_URI } from "../widget-resources";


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
    reportId: z.string().min(1).max(100),
  })
  .strict();

const reportSummarySchema = z.object({
  year: z.number().int(),
  totalOrders: z.number().int(),
  totalRevenue: z.number(),
  byMonth: z.array(z.object({ month: z.string(), orders: z.number().int(), revenue: z.number() })),
  byProduct: z.array(z.object({ productId: z.string(), name: z.string(), quantity: z.number().int(), revenue: z.number() })),
  byCustomer: z.array(z.object({ customerId: z.string(), name: z.string(), orders: z.number().int(), revenue: z.number() })),
});

const reportStatusOutput = z.object({
  reportId: z.string(),
  status: z.enum(["running", "awaiting_approval", "published", "refused", "errored"]),
  finished: z.boolean(),
  refusedReason: z.string().nullable(),
  summary: reportSummarySchema.nullable(),
});

const approveReportOutput = z.object({
  reportId: z.string(),
  sent: z.boolean(),
});

async function readReportRow(identity: Identity, reportId: string) {
  return withTenantDatabase(identity, (client) =>
    client.query<{
      status: "running" | "awaiting_approval" | "published" | "refused" | "errored";
      refused_reason: string | null;
      summary: unknown;
    }>(
      `SELECT status, refused_reason, summary FROM reports WHERE org_id = $1 AND id = $2`,
      [identity.orgId, reportId],
    ),
  ).then((result) => result.rows[0] ?? null);
}

export function registerReportTools(server: McpServer, identity: Identity): void {
  registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Starts building a sales report for one calendar year in the background and returns a report ID right away. Check progress with get_report_status, and approve it with approve_report once it is ready. Never accepts a company or user ID.",
      inputSchema: startReportInput,
      outputSchema: z.union([startReportOutput, rateLimitErrorSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
    },
    async ({ year }) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;

      const requestId = crypto.randomUUID();
      const instance = await env.SALES_REPORT.create({
        params: { ...tenantEnvelope(identity, requestId), year },
      });

      return {
        content: [{
          type: "text",
          text: `Started report ${instance.id} for ${year}. Check get_report_status for progress.`,
        }],
        structuredContent: { reportId: instance.id },
      };
    },
  );

  registerAppTool(
    server,
    "get_report_status",
    {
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

      const finished = row.status === "published" || row.status === "refused" || row.status === "errored";
      const summary = row.status === "published" ? (row.summary as z.infer<typeof reportSummarySchema> | null) : null;
      const summaryLine = summary
        ? ` ${summary.totalOrders} orders, ${summary.totalRevenue.toFixed(2)} total revenue.`
        : "";
      const text = row.status === "awaiting_approval"
        ? `Report ${reportId} is built and waiting for an admin to approve it with approve_report.`
        : `Report ${reportId} is ${row.status}.${summaryLine}` +
          (row.refused_reason ? ` ${row.refused_reason}` : "");
      // Some clients show the model only the text, so the breakdowns go here too.
      const breakdown = summary
        ? [
            "By month:",
            ...summary.byMonth.map((m) => `${m.month}: ${m.orders} orders, ${m.revenue.toFixed(2)}`),
            "By product (first 10):",
            ...summary.byProduct.slice(0, 10).map((p) => `${p.name}: ${p.quantity} units, ${p.revenue.toFixed(2)}`),
            "By customer (first 10):",
            ...summary.byCustomer.slice(0, 10).map((c) => `${c.name}: ${c.orders} orders, ${c.revenue.toFixed(2)}`),
          ].join("\n")
        : "";

      return {
        content: [{ type: "text", text: breakdown ? `${text}\n${breakdown}` : text }],
        structuredContent: {
          reportId,
          status: row.status,
          finished,
          refusedReason: row.refused_reason,
          summary,
        },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report for publishing",
      description:
        "Approves a sales report that is waiting for approval, so it publishes. Only an admin of the signed-in company may approve a report.",
      inputSchema: reportIdInput,
      outputSchema: z.union([approveReportOutput, rateLimitErrorSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ reportId }) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;

      if (identity.role !== "admin") {
        return {
          content: [{ type: "text", text: "Forbidden: only a company admin may approve a report." }],
          isError: true,
        };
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

      const instance = await env.SALES_REPORT.get(reportId);
      await instance.sendEvent({ type: "approval", payload: { approverId: identity.userId } });

      return {
        content: [{ type: "text", text: `Sent approval for report ${reportId}.` }],
        structuredContent: { reportId, sent: true },
      };
    },
  );
}
