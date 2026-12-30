import { env } from "cloudflare:workers";
import { withTenantDatabase } from "../db/client";
import { createSalesOrder } from "../sales/create-order";
import { resolveCompanyRouting, resolveTenant } from "../tenant";
import type { TenantContext, TenantEnvelope } from "../tenant";
import type { ImportRow } from "./csv";
import { markDoneIfComplete, writeRowOutcomes, type RowOutcome } from "./records";
import { logError, logProblem } from "../observability/log";
import { runJob, type JobOutcome } from "../observability/trace";
import { recordAudit } from "../security/audit";

export type ImportMessageBody = TenantEnvelope & {
  importId: string;
  rows: ImportRow[];
};

/**
 * A stand-in tenant context for writes to the business database's org-scoped
 * tables when there is no verified user behind the write (authority was
 * lost, or a batch ran out of retries). Role is irrelevant here: only orgId
 * and the correct database binding matter, since row-level security, not
 * this context, is what keeps the write inside its company.
 */
async function writeOnlyTenant(orgId: string): Promise<TenantContext | null> {
  const routing = await resolveCompanyRouting(env.AUTH_DB, orgId);
  if (!routing) return null;
  return { orgId, userId: "service:imports", role: "member", ...routing };
}

/** Marks every given row failed and ends the import as refused, without attempting an insert. */
async function refuseImport(
  orgId: string,
  importId: string,
  rows: ImportRow[],
  requestId: string,
  reason: string,
): Promise<void> {
  const tenant = await writeOnlyTenant(orgId);
  if (!tenant) {
    // The company itself no longer has a routing entry. There is nowhere
    // left to record the refusal; log it so an operator can investigate.
    logProblem("import_company_missing", { importId, orgId, requestId });
    return;
  }
  const outcomes: RowOutcome[] = rows.map((row) => ({
    rowNumber: row.rowNumber,
    status: "failed",
    orderId: null,
    error: reason,
  }));
  await writeRowOutcomes(tenant, importId, outcomes);
  await recordAudit(tenant, { actor: "service:imports", action: "import", outcome: "refused", requestId });
  // Refused is terminal regardless of whether every row is now accounted
  // for: the rest of the import was never attempted, which is the point.
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE imports SET status = 'refused', refused_reason = $3
       WHERE org_id = $1 AND import_id = $2 AND status = 'running'`,
      [orgId, importId, reason],
    ),
  );
}

/**
 * Consumes a batch of order-import messages. Every message carries the
 * tenant envelope from the tool call that queued it, but background work can
 * run long after that call, so this re-checks the user's membership in D1
 * before writing anything, never trusting the envelope alone.
 */
export async function handleOrderImports(batch: MessageBatch<ImportMessageBody>): Promise<void> {
  for (const message of batch.messages) {
    await runJob("import_batch", message.body, () => importBatch(message));
  }
}

async function importBatch(message: Message<ImportMessageBody>): Promise<JobOutcome> {
  const { orgId, userId, requestId, importId, rows } = message.body;
  try {
    const tenant = await resolveTenant(env.AUTH_DB, { sub: userId, org: orgId });
    if (!tenant) {
      await refuseImport(
        orgId,
        importId,
        rows,
        requestId,
        "The importing user is no longer a member of this company.",
      );
      message.ack();
      return "refused";
    }

    const outcomes: RowOutcome[] = [];
    let refused = false;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      // Re-check membership right before each write. A user removed mid-batch
      // must not cause already-written rows to be undone; only remaining rows
      // are refused, and their DO-NOTHING conflict clause keeps existing
      // "done" outcomes intact.
      const currentMembership = await resolveTenant(env.AUTH_DB, { sub: userId, org: orgId });
      if (!currentMembership) {
        if (outcomes.length > 0) {
          await writeRowOutcomes(tenant, importId, outcomes);
        }
        await refuseImport(
          orgId,
          importId,
          rows.slice(i),
          requestId,
          "The importing user is no longer a member of this company.",
        );
        refused = true;
        break;
      }
      // A deterministic order ID keyed by import and row number makes a
      // redelivered message safe: createSalesOrder treats a duplicate ID
      // as already-created and returns the existing order.
      const orderId = `${importId}-R${row.rowNumber}`;
      const created = await createSalesOrder(
        currentMembership,
        {
          customerId: row.customerId,
          saleDate: row.saleDate,
          items: [{ productId: row.productId, quantity: row.quantity }],
        },
        orderId,
        { announce: false, requestId },
      );
      outcomes.push(
        created
          ? { rowNumber: row.rowNumber, status: "done", orderId: created.orderId, error: null }
          : {
              rowNumber: row.rowNumber,
              status: "failed",
              orderId: null,
              error: "Unknown customer_id or product_id.",
            },
      );
    }
    if (!refused) {
      await writeRowOutcomes(tenant, importId, outcomes);
      await markDoneIfComplete(tenant, importId);
    }
    message.ack();
    return refused ? "refused" : "ok";
  } catch (error) {
    logError("import_batch_failed", error);
    // Infrastructure and database errors are worth retrying; bad data is
    // already handled above as a per-row failure, not an exception.
    message.retry();
    return "retry";
  }
}

/**
 * Finishes an import whose batch ran out of retries. The main consumer
 * already tried and failed repeatedly, so this only records the rows as
 * failed and closes the import out, rather than attempting another insert.
 * A dead-letter queue with no consumer keeps messages for four days and then
 * deletes them, so without this the import would wait forever.
 */
export async function handleOrderImportsDeadLetter(
  batch: MessageBatch<ImportMessageBody>,
): Promise<void> {
  for (const message of batch.messages) {
    const { orgId, requestId, importId, rows } = message.body;
    try {
      const tenant = await writeOnlyTenant(orgId);
      if (!tenant) {
        logProblem("import_company_missing", { importId, orgId, requestId });
        message.ack();
        continue;
      }
      const outcomes: RowOutcome[] = rows.map((row) => ({
        rowNumber: row.rowNumber,
        status: "failed",
        orderId: null,
        error: "This row's batch ran out of retries.",
      }));
      await writeRowOutcomes(tenant, importId, outcomes);
      await markDoneIfComplete(tenant, importId);
      await recordAudit(tenant, { actor: "service:imports", action: "import", outcome: "error", requestId });
      message.ack();
    } catch (error) {
      logError("import_dead_letter_failed", error);
      message.retry();
    }
  }
}
