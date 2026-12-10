import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * A deliberately bad tool, kept only for the comparison in
 * tool-design-comparison.md.
 *
 * It is NOT registered by registerTools(), so it never reaches a client. A live
 * copy would compete with the real notes tools and invite wrong calls.
 */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "notes",
    {
      // No title, no description, no annotations: the model has to guess what
      // this does and when to use it.
      inputSchema: z.object({
        // A loose schema accepts anything, so bad arguments fail late and
        // opaquely instead of being caught before the call.
        data: z.any(),
      }),
    },
    async ({ data }) => ({
      content: [{ type: "text", text: JSON.stringify(data) ?? "null" }],
    }),
  );
}
