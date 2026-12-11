import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Prompts are the MCP primitive a person picks, usually from a slash menu.
 *
 * A prompt does not run code and cannot call tools itself. It returns messages
 * that the client puts into the conversation, so its text has to tell the model
 * which tools and resources to use. That is why the message below names
 * list_notes, get_note and the note://{id} resource template explicitly.
 */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize notes",
      description:
        "Prepare a short summary of the saved notes, optionally only the notes with one tag.",
      argsSchema: z.object({
        tag: z
          .string()
          .trim()
          .min(1, "Tag cannot be empty. Omit it to summarize all notes.")
          .max(24, "Tag must be 24 characters or fewer, matching the tags on notes.")
          .optional()
          .describe("Only summarize notes with this tag, for example 'follow-up'. Omit for all notes."),
      }),
    },
    ({ tag }) => {
      const scope = tag
        ? `only the notes tagged "${tag}"`
        : "all of the saved notes";

      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Summarize ${scope} for me.`,
                "",
                "Use this server's notes tools and resources:",
                "1. Call list_notes (limit 50) to see which notes exist. Use the IDs and tags in its results to tell notes with the same title apart."
                  + (tag ? ` Keep only notes whose tags include "${tag}".` : ""),
                "2. Read the notes you need in full with get_note. If this app has attached note resources, read them at note://{id} instead of guessing their contents.",
                "3. Write 3 to 5 short bullets covering the key facts and any next steps, naming the note titles you used. If no notes match, say so plainly. Do not invent notes.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
}