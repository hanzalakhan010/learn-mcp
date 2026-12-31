import type { Client } from "pg";
import { withTenantDatabase } from "../db/client";
import type { TenantContext } from "../tenant";
import { logError } from "./log";

export type AuditOutcome = "ok" | "refused" | "rate_limited" | "confirmation_required" | "error";

/** Fixed words and IDs only. There is no field for arguments or a result's text. */
export type AuditEntry = {
  /** A user ID, or service:<name> for work with no person behind it. */
  actor: string;
  action: string;
  outcome: AuditOutcome;
  requestId: string;
};

/** For work that already has a transaction open, so the act and its record commit together. */
export async function insertAudit(client: Client, orgId: string, entry: AuditEntry): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (org_id, audit_id, actor, action, outcome, request_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [orgId, crypto.randomUUID(), entry.actor, entry.action, entry.outcome, entry.requestId],
  );
}

/** Never throws: the action has already happened, so a lost record goes to the logs instead. */
export async function recordAudit(tenant: TenantContext, entry: AuditEntry): Promise<void> {
  try {
    await withTenantDatabase(tenant, (client) => insertAudit(client, tenant.orgId, entry));
  } catch (error) {
    logError("audit_write_failed", error);
    console.error(JSON.stringify({ message: "audit_fallback", orgId: tenant.orgId, ...entry }));
  }
}
