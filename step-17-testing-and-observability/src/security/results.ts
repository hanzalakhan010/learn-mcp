import type { CallToolResult } from "@modelcontextprotocol/server";

/** Marks a refusal, so the audit log can tell "not allowed" from "it broke". */
export const REFUSED_META = "stockroom/refused";

export const UNEXPECTED_ERROR =
  "Something went wrong on Stockroom's side. Try again in a minute; if it continues, tell the administrator.";

export function refused(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true, _meta: { [REFUSED_META]: true } };
}
