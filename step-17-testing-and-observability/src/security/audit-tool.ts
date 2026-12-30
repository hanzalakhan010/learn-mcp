import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withTenantDatabase } from "../db/client";
import type { Identity } from "../identity";
import { logError } from "../observability/log";
import { refused } from "./results";
import { canAdmin } from "./scopes";

const entrySchema = z.object({
  at: z.string(),
  actor: z.string(),
  action: z.string(),
  outcome: z.string(),
  requestId: z.string(),
});

export function registerAuditTool(server: McpServer, identity: Identity): void {
  server.registerTool(
    "list_audit_log",
    {
      scopeChallenge: canAdmin,
      title: "Show who did what",
      description:
        "Admin only. The signed-in company's newest tool calls: when, which user ID or background service, which tool, and how it ended (ok, refused, rate_limited, confirmation_required or error). It never holds arguments or results.",
      inputSchema: z
        .object({
          outcome: z.enum(["ok", "refused", "rate_limited", "confirmation_required", "error"]).optional(),
          limit: z.number().int().min(1).max(50).default(20),
        })
        .strict(),
      outputSchema: z.object({ entries: z.array(entrySchema) }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ outcome, limit }) => {
      if (identity.role !== "admin") return refused("Forbidden: only a company admin may read the audit log.");
      try {
        const entries = await withTenantDatabase(identity, async (client) => {
          const result = await client.query<{
            created_at: Date;
            actor: string;
            action: string;
            outcome: string;
            request_id: string;
          }>(
            `SELECT created_at, actor, action, outcome, request_id FROM audit_log
             WHERE org_id = $1 AND ($2::text IS NULL OR outcome = $2)
             ORDER BY created_at DESC, audit_id DESC LIMIT $3`,
            [identity.orgId, outcome ?? null, limit],
          );
          return result.rows.map((row) => ({
            at: row.created_at.toISOString(),
            actor: row.actor,
            action: row.action,
            outcome: row.outcome,
            requestId: row.request_id,
          }));
        });
        return {
          content: [{
            type: "text",
            text: entries.length === 0
              ? "No matching entries."
              : entries.map((entry) => `- ${entry.at} ${entry.actor} ${entry.action}: ${entry.outcome}`).join("\n"),
          }],
          structuredContent: { entries },
        };
      } catch (error) {
        logError("list_audit_log failed", error);
        return {
          content: [{ type: "text", text: "The audit log could not be read. Try again in a moment." }],
          isError: true,
        };
      }
    },
  );
}
