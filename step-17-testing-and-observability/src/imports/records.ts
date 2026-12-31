import { withTenantDatabase } from "../db/client";
import type { TenantContext } from "../tenant";

export type RowOutcome = {
  rowNumber: number;
  status: "done" | "failed";
  orderId: string | null;
  error: string | null;
};

/**
 * Inserts rows and refreshes the import's rows_done/rows_failed counters in
 * one tenant-scoped transaction, so a crash between rows never leaves the
 * totals out of step with `import_rows`. Counts are recomputed from
 * `import_rows` rather than incremented, so redelivering the same queue
 * message (at-least-once) can never double-count a row. This never changes
 * `imports.status`: callers decide that once they know why the rows ended.
 */
export async function writeRowOutcomes(
  tenant: TenantContext,
  importId: string,
  outcomes: RowOutcome[],
): Promise<void> {
  if (outcomes.length === 0) return;
  await withTenantDatabase(tenant, async (client) => {
    for (const outcome of outcomes) {
      await client.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, status, order_id, error)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [tenant.orgId, importId, outcome.rowNumber, outcome.status, outcome.orderId, outcome.error],
      );
    }
    await client.query(
      `UPDATE imports SET
         rows_done = (
           SELECT count(*) FROM import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'done'
         ),
         rows_failed = (
           SELECT count(*) FROM import_rows
           WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
         )
       WHERE org_id = $1 AND import_id = $2`,
      [tenant.orgId, importId],
    );
  });
}

/** Marks the import done once every row has been accounted for, but only while it is still running (never overwrites a refusal). */
export async function markDoneIfComplete(tenant: TenantContext, importId: string): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE imports SET status = 'done'
       WHERE org_id = $1 AND import_id = $2 AND status = 'running'
         AND rows_done + rows_failed >= total_rows`,
      [tenant.orgId, importId],
    ),
  );
}
