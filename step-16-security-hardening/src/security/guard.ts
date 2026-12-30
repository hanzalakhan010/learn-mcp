import { waitUntil } from "cloudflare:workers";
import { ProtocolError, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import type { Identity } from "../identity";
import { recordAudit, type AuditOutcome } from "./audit";
import { logError } from "./log";
import { REFUSED_META, UNEXPECTED_ERROR } from "./results";
import { assertWriteScope } from "./scopes";

function outcomeOf(result: Record<string, unknown>): AuditOutcome {
  const structured = result.structuredContent as { status?: unknown; error?: unknown } | undefined;
  if (result.resultType === "input_required" || structured?.status === "confirmation_required") {
    return "confirmation_required";
  }
  if (structured?.error === "rate_limited") return "rate_limited";
  if (!result.isError) return "ok";
  return (result._meta as Record<string, unknown> | undefined)?.[REFUSED_META] ? "refused" : "error";
}

/**
 * Wraps every tool call, and the two other methods that change something, in
 * one place, so a new tool cannot be added without being audited.
 */
export function guardServer(server: McpServer, identity: Identity, requestId: string): void {
  // McpServer keeps its registered tools private, so remember the names here:
  // a caller can send any text as a tool name, and that must not reach the log.
  const known = new Set<string>();
  const register = server.registerTool.bind(server) as (name: string, ...rest: unknown[]) => unknown;
  server.registerTool = ((name: string, config: unknown, handler: (...args: unknown[]) => unknown) => {
    known.add(name);
    return register(name, config, async (...args: unknown[]) => {
      try {
        return await handler(...args);
      } catch (error) {
        // The SDK's own errors are written for the client. Any other message goes
        // to the logs as a type and code, because the SDK would send it to the model.
        if (error instanceof ProtocolError) throw error;
        logError("tool_threw", error);
        return { content: [{ type: "text", text: UNEXPECTED_ERROR }], isError: true };
      }
    });
  }) as typeof server.registerTool;

  function audited(method: string, action: (params: unknown) => string, check?: (ctx: ServerContext) => void) {
    server.server.use(method, async (request, ctx, next) => {
      let outcome: AuditOutcome = "error";
      try {
        try {
          check?.(ctx);
        } catch (error) {
          outcome = "refused";
          throw error;
        }
        const result = await next(request, ctx);
        outcome = outcomeOf(result as Record<string, unknown>);
        return result;
      } finally {
        // Not awaited, so a slow log never slows a read. waitUntil keeps the
        // Worker alive until the row is written.
        waitUntil(
          recordAudit(identity, { actor: identity.userId, action: action(request.params), outcome, requestId }),
        );
      }
    });
  }

  audited("tools/call", (params) => {
    const name = (params as { name?: unknown } | undefined)?.name;
    return typeof name === "string" && known.has(name) ? name : "unknown_tool";
  });
  audited("tasks/cancel", () => "tasks/cancel", assertWriteScope);
  // A subscription sends company data to an outside address, so reading is not enough.
  audited("events/subscribe", () => "events/subscribe", assertWriteScope);
}
