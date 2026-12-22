import { withTenantDatabase } from "../db/client";
import type { TenantContext } from "../tenant";

export const REPORT_STATUSES = [
  "running",
  "awaiting_approval",
  "published",
  "refused",
  "errored",
  "cancelled",
] as const;

export type ReportStatus = (typeof REPORT_STATUSES)[number];

export type ReportRow = {
  user_id: string;
  status: ReportStatus;
  refused_reason: string | null;
  error: string | null;
  summary: unknown;
  created_at: Date;
  updated_at: Date;
};

/** Reads one report of the caller's company. Another company's ID reads as missing. */
export async function readReportRow(
  tenant: TenantContext,
  reportId: string,
): Promise<ReportRow | null> {
  return withTenantDatabase(tenant, async (client) => {
    const result = await client.query<ReportRow>(
      `SELECT user_id, status, refused_reason, error, summary, created_at, updated_at
       FROM reports WHERE org_id = $1 AND id = $2`,
      [tenant.orgId, reportId],
    );
    return result.rows[0] ?? null;
  });
}

/**
 * Saves the report before its Workflow starts, so a status check made right
 * after starting it always finds it.
 */
export async function insertRunningReport(
  tenant: TenantContext,
  reportId: string,
  year: number,
): Promise<ReportRow> {
  return withTenantDatabase(tenant, async (client) => {
    const result = await client.query<ReportRow>(
      `INSERT INTO reports (org_id, id, user_id, year, status)
       VALUES ($1, $2, $3, $4, 'running')
       RETURNING user_id, status, refused_reason, error, summary, created_at, updated_at`,
      [tenant.orgId, reportId, tenant.userId, year],
    );
    return result.rows[0]!;
  });
}

/**
 * The transitions below only move a report that is still open, so a late or
 * retried step can never overwrite a finished or cancelled one.
 */
export async function markErrored(
  tenant: TenantContext,
  reportId: string,
  message: string,
): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE reports SET status = 'errored', error = $3, updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status IN ('running', 'awaiting_approval')`,
      [tenant.orgId, reportId, message],
    ),
  );
}

export async function markRefused(
  tenant: TenantContext,
  reportId: string,
  reason: string,
): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE reports SET status = 'refused', refused_reason = $3, updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status IN ('running', 'awaiting_approval')`,
      [tenant.orgId, reportId, reason],
    ),
  );
}

/** Returns false when the report had already finished. */
export async function markCancelled(tenant: TenantContext, reportId: string): Promise<boolean> {
  return withTenantDatabase(tenant, async (client) => {
    const result = await client.query(
      `UPDATE reports SET status = 'cancelled', updated_at = now()
       WHERE org_id = $1 AND id = $2 AND status IN ('running', 'awaiting_approval')`,
      [tenant.orgId, reportId],
    );
    return result.rowCount === 1;
  });
}
