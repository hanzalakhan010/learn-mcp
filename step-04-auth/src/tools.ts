import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  categorySchema,
  noteKey,
  notePrefix,
  noteSchema,
  noteSummarySchema,
  readNote,
  type Note,
} from "./notes";
import type { Identity } from "./identity";

/**
 * Registers the notes tools for Stockroom's sales reps.
 *
 * Tool names, descriptions and schemas are prompts for the model: they decide
 * which tool it picks and how it fills the arguments, so each one says what it
 * does, when to use it and when not to.
 *
 * Every tool acts only on the verified caller's notes (company + user from
 * `identity`) and the admin tool checks the caller's current role in its
 * handler, on every call.
 */
export function registerTools(
  server: McpServer,
  identity: Identity,
  onNotesChanged: () => void = () => {},
): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved notes as short summaries (id, title, category, tags, date), newest first, without the full text. Use this first when the user asks what notes exist, wants to browse, or needs an ID for get_note or delete_note. Do not use it to read one note's text: use get_note for that. Results are paged: pass nextCursor back as cursor to see more.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1, "Limit must be at least 1.")
          .max(50, "Limit must be 50 or fewer. Page through the rest with nextCursor.")
          .default(20)
          .describe("How many notes to return, 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .min(1, "Cursor cannot be empty. Omit it to get the first page.")
          .max(2048, "Cursor is too long. Pass back nextCursor exactly as list_notes returned it.")
          .optional()
          .describe("The nextCursor value from a previous list_notes call, to fetch the next page."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummarySchema),
        count: z.number().int().describe("How many notes are in this page"),
        nextCursor: z
          .string()
          .nullable()
          .describe("Pass this as cursor to get the next page, or null when there are no more notes"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ limit, cursor }) => {
      const listed = await env.NOTES.list({ prefix: notePrefix(identity), limit, cursor });
      const rawNotes = await Promise.all(listed.keys.map((key) => env.NOTES.get(key.name)));

      const notes = rawNotes
        .filter((raw): raw is string => raw !== null)
        .map((raw) => JSON.parse(raw) as Note)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ id, title, category, tags, createdAt }) => ({ id, title, category, tags, createdAt }));

      const nextCursor = listed.list_complete ? null : (listed.cursor ?? null);
      // Include the ID and tags in the text too, not just in structuredContent:
      // a model may read only the text, and titles alone can be ambiguous.
      const text =
        notes.length === 0
          ? "No notes yet. Use create_note to add the first one."
          : `${notes.length} note${notes.length === 1 ? "" : "s"}:\n${notes
              .map(
                (note) =>
                  `- ${note.title} (id ${note.id}, ${note.category}, tags: ${note.tags.length > 0 ? note.tags.join(", ") : "none"})`,
              )
              .join("\n")}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: { notes, count: notes.length, nextCursor },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description:
        "Return one note in full: its title, body, category, tags and creation date. Use this when the user asks to read, show or open a specific note and you have its ID. Do not use it to find a note you cannot identify: use list_notes first to get the ID.",
      inputSchema: z.object({
        id: z
          .uuid("Must be a UUID returned by list_notes or create_note. Call list_notes first to find the right ID.")
          .describe("The note's ID, as returned by list_notes or create_note"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const note = await readNote(identity, id);

      if (!note) {
        return {
          content: [
            {
              type: "text",
              text: `No note has ID "${id}". Call list_notes to get a valid ID, then try get_note again.`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: `${note.title}\n\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note for the sales team, for example after a call with a customer. Use this when the user asks to record, save or remember something. Do not use it to change an existing note: this server has no update tool, so create a new note or delete the old one instead. Returns the new note with the ID the user needs to open or delete it later.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1, "Title is required. Ask the user for a short title, such as 'Call with Karachi Foods'.")
          .max(120, "Title must be 120 characters or fewer. Shorten it and try again.")
          .describe("Short summary of the note, for example 'Call with Karachi Foods'"),
        body: z
          .string()
          .min(1, "Body is required. Include what was said or what to do next.")
          .max(10_000, "Body must be 10,000 characters or fewer. Summarize it or split it into two notes.")
          .describe("The full note text, including any next steps"),
        category: categorySchema
          .default("other")
          .describe("What the note is about: a client, a supplier, an order, or other"),
        tags: z
          .array(
            z
              .string()
              .trim()
              .min(1, "Each tag needs at least one character.")
              .max(24, "Each tag must be 24 characters or fewer."),
          )
          .max(5, "Use at most 5 tags. Keep the most useful labels.")
          .default([])
          .describe("Up to 5 short labels, for example ['price list', 'follow-up']"),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ title, body, category, tags }) => {
      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        category,
        tags,
        createdAt: new Date().toISOString(),
      };

      await env.NOTES.put(noteKey(identity, note.id), JSON.stringify(note));
      onNotesChanged();

      return {
        content: [{ type: "text", text: `Created note "${note.title}" (ID ${note.id}).` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by ID. Use this only when the user clearly asks to delete or remove a specific note and you know its ID. Do not use it to clean up or 'tidy' notes on your own, and do not guess an ID: call list_notes or get_note first and confirm with the user. This cannot be undone.",
      inputSchema: z.object({
        id: z
          .uuid("Must be a UUID returned by list_notes. Call list_notes first so you delete the intended note.")
          .describe("The ID of the note to delete, as returned by list_notes"),
      }),
      outputSchema: z.object({
        id: z.string(),
        title: z.string(),
        deleted: z.boolean().describe("True when the note was deleted"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ id }) => {
      const note = await readNote(identity, id);

      if (!note) {
        return {
          content: [
            {
              type: "text",
              text: `No note has ID "${id}", so nothing was deleted. Call list_notes to find the right ID before trying again.`,
            },
          ],
          isError: true,
        };
      }

      await env.NOTES.delete(noteKey(identity, id));
      onNotesChanged();

      return {
        content: [{ type: "text", text: `Deleted note "${note.title}".` }],
        structuredContent: { id: note.id, title: note.title, deleted: true },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company and their roles. Use this when a company admin asks who is in their company. Admin only: callers with the member role get a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.string(),
          }),
        ),
        count: z.number().int().describe("How many members the company has"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      // Check the role read from D1 on this request. Hiding or describing the
      // tool does not enforce anything; the handler must check.
      if (identity.role !== "admin") {
        return {
          content: [
            {
              type: "text",
              text: "Only company admins can list company members. Ask a company admin to run this.",
            },
          ],
          isError: true,
        };
      }

      const result = await env.AUTH_DB.prepare(
        'SELECT m.userId AS userId, m.role AS role, u.name AS name, u.email AS email FROM "member" m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.createdAt ASC',
      )
        .bind(identity.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();

      const members = result.results ?? [];
      const text =
        members.length === 0
          ? "No members found for this company."
          : `${members.length} member${members.length === 1 ? "" : "s"}:\n${members
              .map((member) => `- ${member.name} (${member.email}, ${member.role})`)
              .join("\n")}`;

      return {
        content: [{ type: "text", text }],
        structuredContent: { members, count: members.length },
      };
    },
  );
}
