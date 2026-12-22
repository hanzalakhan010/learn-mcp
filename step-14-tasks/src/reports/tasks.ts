import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  ProtocolError,
  type CallToolResult,
  type McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../identity";
import { markCancelled, readReportRow, type ReportRow } from "./records";
import { reportStatusResult } from "./status";

// The MCP Tasks extension: https://modelcontextprotocol.io/extensions/tasks/overview
// The SDK has no Tasks runtime, so this file registers the three tasks/*
// methods itself. A task ID is a report ID, which is also the Workflow
// instance ID, so any copy of the stateless Worker can answer for it.
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

const POLL_INTERVAL_MS = 5_000;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const MISSING_CLIENT_CAPABILITY = -32021;

const taskParams = z.object({ taskId: z.string().min(1).max(100) });

type RequestContext = { mcpReq: { envelope?: object } };

/** Capabilities arrive with every request, so support is checked per request. */
export function clientSupportsTasks(ctx: RequestContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return capabilities?.extensions?.[TASKS_EXTENSION] !== undefined;
}

function taskBase(taskId: string, row: ReportRow) {
  return {
    taskId,
    createdAt: row.created_at.toISOString(),
    lastUpdatedAt: row.updated_at.toISOString(),
    // Reports are kept, so the task never expires.
    ttlMs: null,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
}

/**
 * Turns the normal "started" result into a task handle. The normal fields stay
 * because the SDK refuses a result without structuredContent from a tool that
 * has an outputSchema, and the TaskStatus widget reads the report ID from them.
 */
export function withTaskHandle(
  result: CallToolResult,
  taskId: string,
  row: ReportRow,
): CallToolResult {
  return {
    ...result,
    ...taskBase(taskId, row),
    resultType: "task",
    status: "working",
    statusMessage: "Building the report.",
  } as CallToolResult;
}

/** Maps a report's status to the task the client sees. */
export function reportTask(taskId: string, row: ReportRow) {
  const base = { ...taskBase(taskId, row), resultType: "complete" as const };
  switch (row.status) {
    case "running":
      return { ...base, status: "working", statusMessage: "Building the report." };
    case "awaiting_approval":
      // Not input_required: the admin who approves may not be the person whose
      // client holds this task, so approval stays in approve_report.
      return {
        ...base,
        status: "working",
        statusMessage: "Waiting for an admin to approve it with approve_report.",
      };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: "The report was cancelled." };
    case "errored": {
      const message = row.error ?? "The report could not be built.";
      return {
        ...base,
        status: "failed",
        statusMessage: message,
        error: { code: INTERNAL_ERROR, message },
      };
    }
    case "published":
    case "refused":
      // A refusal is an outcome of the tool, not a protocol error, so the task
      // completes and the result carries isError.
      return {
        ...base,
        status: "completed",
        result: {
          ...reportStatusResult(taskId, row),
          ...(row.status === "refused" ? { isError: true } : {}),
          // MCP's official Tasks client requires resultType here too.
          resultType: "complete",
        },
      };
  }
}

export function registerReportTasks(server: McpServer, identity: Identity): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  function requireTasksSupport(ctx: RequestContext): void {
    if (clientSupportsTasks(ctx)) return;
    throw new ProtocolError(
      MISSING_CLIENT_CAPABILITY,
      "This method needs the Tasks extension, which the client did not declare.",
      { requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } },
    );
  }

  /** A missing task and another company's task give the same answer. */
  async function requireReport(taskId: string): Promise<ReportRow> {
    const row = await readReportRow(identity, taskId);
    if (!row) throw new ProtocolError(INVALID_PARAMS, "No task with that ID was found.");
    return row;
  }

  server.server.setRequestHandler("tasks/get", { params: taskParams }, async ({ taskId }, ctx) => {
    requireTasksSupport(ctx);
    return reportTask(taskId, await requireReport(taskId));
  });

  // No report asks for input through its task, so there is never an answer to
  // apply. The spec says to acknowledge and ignore unknown ones.
  server.server.setRequestHandler("tasks/update", { params: taskParams }, async ({ taskId }, ctx) => {
    requireTasksSupport(ctx);
    await requireReport(taskId);
    return { resultType: "complete" as const };
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskParams }, async ({ taskId }, ctx) => {
    requireTasksSupport(ctx);
    const row = await requireReport(taskId);
    if (row.user_id !== identity.userId && identity.role !== "admin") {
      throw new ProtocolError(
        INVALID_PARAMS,
        "Only the person who started this report or a company admin can cancel it.",
      );
    }

    // The row changes first: publishing needs an open row, so a run that is
    // about to publish cannot do so once the cancellation is recorded.
    if (await markCancelled(identity, taskId)) {
      try {
        const instance = await env.SALES_REPORT.get(taskId);
        await instance.terminate();
      } catch (error) {
        // The run may have ended on its own. The report is cancelled either way.
        console.error(
          "Could not terminate a cancelled report's Workflow:",
          error instanceof Error ? error.message : "unknown error",
        );
      }
    }
    return { resultType: "complete" as const };
  });
}
