import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { REPORT_STATUSES, type ReportRow } from "./records";
import { quoteUntrusted, UNTRUSTED_NOTE } from "../security/untrusted";

const reportSummarySchema = z.object({
  year: z.number().int(),
  totalOrders: z.number().int(),
  totalRevenue: z.number(),
  byMonth: z.array(z.object({ month: z.string(), orders: z.number().int(), revenue: z.number() })),
  byProduct: z.array(z.object({ productId: z.string(), name: z.string(), quantity: z.number().int(), revenue: z.number() })),
  byCustomer: z.array(z.object({ customerId: z.string(), name: z.string(), orders: z.number().int(), revenue: z.number() })),
});

export const reportStatusOutput = z.object({
  reportId: z.string(),
  status: z.enum(REPORT_STATUSES),
  finished: z.boolean(),
  refusedReason: z.string().nullable(),
  summary: reportSummarySchema.nullable(),
});

/** The answer to "how is this report doing?", shared by get_report_status and tasks/get. */
export function reportStatusResult(reportId: string, row: ReportRow): CallToolResult {
  const finished = row.status !== "running" && row.status !== "awaiting_approval";
  const summary = row.status === "published" ? (row.summary as z.infer<typeof reportSummarySchema> | null) : null;
  const summaryLine = summary
    ? ` ${summary.totalOrders} orders, ${summary.totalRevenue.toFixed(2)} total revenue.`
    : "";
  const text = row.status === "awaiting_approval"
    ? `Report ${reportId} is built and waiting for an admin to approve it with approve_report.`
    : `Report ${reportId} is ${row.status}.${summaryLine}` +
      (row.refused_reason ? ` ${row.refused_reason}` : "") +
      (row.status === "errored" && row.error ? ` ${row.error}` : "");
  // Some clients show the model only the text, so the breakdowns go here too.
  const breakdown = summary
    ? [
        UNTRUSTED_NOTE,
        "By month:",
        ...summary.byMonth.map((m) => `${m.month}: ${m.orders} orders, ${m.revenue.toFixed(2)}`),
        "By product (first 10):",
        ...summary.byProduct.slice(0, 10).map((p) => `${quoteUntrusted(p.name)}: ${p.quantity} units, ${p.revenue.toFixed(2)}`),
        "By customer (first 10):",
        ...summary.byCustomer.slice(0, 10).map((c) => `${quoteUntrusted(c.name)}: ${c.orders} orders, ${c.revenue.toFixed(2)}`),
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
}
