import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const DEFAULT_TIMEZONE = "UTC";

/**
 * Registers this server's tools on the server built for the current request.
 *
 * Tool names, descriptions and schemas are prompts for the model: they decide
 * which tool it picks and how it fills the arguments.
 */
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person's name. Use this when the user asks you to greet, welcome or say hello to someone.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(80)
          .describe("The name of the person to greet, for example 'Ayesha'"),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text to show the user"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;

      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time for an IANA time zone such as 'Asia/Karachi'. Use this for questions like 'what time is it in Lahore?'. Defaults to UTC when no time zone is given.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA time zone name, for example 'Asia/Karachi' or 'Europe/London'. Defaults to UTC.",
          ),
      }),
      outputSchema: z.object({
        iso: z.string().describe("The current time as an ISO 8601 timestamp"),
        timezone: z.string().describe("The time zone the time is formatted for"),
        formatted: z.string().describe("A human-readable local date and time"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const zone = timezone?.trim() || DEFAULT_TIMEZONE;
      const now = new Date();

      try {
        // Intl throws a RangeError for an unknown IANA zone, which we turn into
        // a recoverable tool error instead of a failed request.
        const formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        return {
          content: [{ type: "text", text: `${formatted} (${zone})` }],
          structuredContent: { iso: now.toISOString(), timezone: zone, formatted },
        };
      } catch {
        return {
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
