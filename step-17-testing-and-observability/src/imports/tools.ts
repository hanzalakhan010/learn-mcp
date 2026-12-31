import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { canRead, canWrite } from "../security/scopes";
import { withTenantDatabase } from "../db/client";
import type { Identity } from "../identity";
import { tenantEnvelope } from "../tenant";
import { consumeWriteOrError, rateLimitErrorSchema } from "../user-state";
import { batchRows, MAX_CSV_BYTES, parseOrdersCsv } from "./csv";
import { markDoneIfComplete, writeRowOutcomes } from "./records";
import type { ImportMessageBody } from "./consumer";
import { confirmAction, confirmationRequiredSchema, confirmationTokenInput } from "../security/confirm";
import { recordIdSchema } from "../validation";
import { traced } from "../observability/trace";

const MAX_FAILURE_SUMMARY = 20;

const bulkImportInput = z
  .object({
    csv: z
      .string()
      .min(1)
      .max(MAX_CSV_BYTES)
      .describe(
        "CSV text with the header customer_id,sale_date,product_id,quantity. One row per single-product order.",
      ),
    confirmationToken: confirmationTokenInput,
  })
  .strict();

const bulkImportOutput = z.object({
  importId: z.string(),
  totalRows: z.number().int(),
  queuedRows: z.number().int(),
  rejectedRows: z.number().int(),
});

const importStatusInput = z
  .object({
    importId: recordIdSchema,
  })
  .strict();

const importFailureSchema = z.object({
  rowNumber: z.number().int(),
  error: z.string(),
});

const importStatusOutput = z.object({
  importId: z.string(),
  status: z.enum(["running", "done", "refused"]),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  finished: z.boolean(),
  refusedReason: z.string().nullable(),
  failures: z.array(importFailureSchema),
  moreFailures: z.boolean(),
});

export function registerImportTools(server: McpServer, identity: Identity, requestId: string): void {
  server.registerTool(
    "bulk_import_orders",
    {
      scopeChallenge: canWrite,
      title: "Bulk import orders from CSV",
      description:
        "Import many historical orders at once from CSV text, after the user confirms it. No tool can undo an import. The header must be exactly customer_id,sale_date,product_id,quantity, one row per single-product order, at most 500 rows. A row with a malformed date or quantity is recorded as failed right away; a row with a well-formed but unknown customer or product is checked against the database in the background and recorded as failed once that finishes. Returns an import ID right away; check progress with get_import_status. Never accepts a company or user ID.",
      inputSchema: bulkImportInput,
      outputSchema: z.union([bulkImportOutput, rateLimitErrorSchema, confirmationRequiredSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args, request) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;

      const parsed = parseOrdersCsv(args.csv);
      if (!parsed.ok) {
        return { content: [{ type: "text", text: parsed.error }], isError: true };
      }

      const importId = `IMP-${crypto.randomUUID()}`;
      const validRows = parsed.rows.flatMap((row) => (row.ok ? [row.row] : []));
      const rejectedRows = parsed.rows.flatMap((row) => (row.ok ? [] : [row]));

      if (validRows.length > 0) {
        const gate = await confirmAction(request, identity, {
          tool: "bulk_import_orders",
          args,
          action: `This creates ${validRows.length} real order${validRows.length === 1 ? "" : "s"} that no tool can cancel${rejectedRows.length > 0 ? `, and skips ${rejectedRows.length} invalid row${rejectedRows.length === 1 ? "" : "s"}` : ""}.`,
          type: "import",
        });
        if (!gate.confirmed) return gate.result;
      }

      await withTenantDatabase(identity, (client) =>
        client.query(
          `INSERT INTO imports (org_id, import_id, user_id, status, total_rows)
           VALUES ($1, $2, $3, 'running', $4)`,
          [identity.orgId, importId, identity.userId, parsed.rows.length],
        ),
      );

      // Rows that are malformed on their face (bad date, out-of-range
      // quantity) are recorded as failed immediately: no database lookup can
      // make them valid, so there is nothing to gain by queuing them.
      if (rejectedRows.length > 0) {
        await writeRowOutcomes(
          identity,
          importId,
          rejectedRows.map((row) => ({
            rowNumber: row.rowNumber,
            status: "failed",
            orderId: null,
            error: row.error,
          })),
        );
      }

      if (validRows.length > 0) {
        const batches = batchRows(validRows);
        const messages = batches.map((rows) => ({
          body: {
            ...tenantEnvelope(identity, requestId),
            importId,
            rows,
          } satisfies ImportMessageBody,
        }));
        // All batches fit in one sendBatch call: Queues accepts up to 100
        // messages per call, and this step caps an import at 10 batches.
        await traced(
          "queue send",
          { queue: "order-imports", orgId: identity.orgId, requestId, messages: messages.length },
          () => env.ORDER_IMPORTS.sendBatch(messages),
        );
      } else {
        // Every row was rejected before queuing; nothing is left to process.
        await markDoneIfComplete(identity, importId);
      }

      return {
        content: [{
          type: "text",
          text: `Queued ${validRows.length} row${validRows.length === 1 ? "" : "s"} for import ${importId}` +
            (rejectedRows.length > 0 ? `; ${rejectedRows.length} row${rejectedRows.length === 1 ? "" : "s"} failed validation and were not queued.` : ".") +
            " Check get_import_status for progress.",
        }],
        structuredContent: {
          importId,
          totalRows: parsed.rows.length,
          queuedRows: validRows.length,
          rejectedRows: rejectedRows.length,
        },
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      scopeChallenge: canRead,
      title: "Check an order import's status",
      description:
        "Reports how many rows of a bulk order import have finished, failed, and why, for the signed-in company's imports only.",
      inputSchema: importStatusInput,
      outputSchema: importStatusOutput,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      const importRow = await withTenantDatabase(identity, (client) =>
        client.query<{
          status: "running" | "done" | "refused";
          total_rows: number;
          rows_done: number;
          rows_failed: number;
          refused_reason: string | null;
        }>(
          `SELECT status, total_rows, rows_done, rows_failed, refused_reason
           FROM imports
           WHERE org_id = $1 AND import_id = $2`,
          [identity.orgId, importId],
        ),
      ).then((result) => result.rows[0]);

      if (!importRow) {
        return {
          content: [{ type: "text", text: "No import with that ID was found for your company." }],
          isError: true,
        };
      }

      const failureRows = await withTenantDatabase(identity, (client) =>
        client.query<{ row_number: number; error: string }>(
          `SELECT row_number, error FROM import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
           ORDER BY row_number
           LIMIT $3`,
          [identity.orgId, importId, MAX_FAILURE_SUMMARY + 1],
        ),
      ).then((result) => result.rows);

      const finished = importRow.status !== "running";
      const failures = failureRows.slice(0, MAX_FAILURE_SUMMARY).map((row) => ({
        rowNumber: row.row_number,
        error: row.error,
      }));
      const moreFailures = failureRows.length > MAX_FAILURE_SUMMARY;

      const summary = finished
        ? `Import ${importId} ${importRow.status}: ${importRow.rows_done} done, ${importRow.rows_failed} failed of ${importRow.total_rows}.`
        : `Import ${importId} is still running: ${importRow.rows_done + importRow.rows_failed} of ${importRow.total_rows} rows processed so far.`;

      return {
        // Some clients show the model only the text, so the reasons go here too.
        content: [{
          type: "text",
          text: [
            summary,
            ...failures.map((failure) => `Row ${failure.rowNumber}: ${failure.error}`),
            ...(moreFailures ? ["More rows failed; only the first are listed."] : []),
          ].join("\n"),
        }],
        structuredContent: {
          importId,
          status: importRow.status,
          totalRows: importRow.total_rows,
          rowsDone: importRow.rows_done,
          rowsFailed: importRow.rows_failed,
          finished,
          refusedReason: importRow.refused_reason,
          failures,
          moreFailures,
        },
      };
    },
  );
}
