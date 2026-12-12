import { env } from "cloudflare:workers";
import { z } from "zod";

// One place owns the KV key layout and the note shape, so tools and resources
// can never disagree about how a note is stored.
export const KEY_PREFIX = "note:";

export const categorySchema = z.enum(
  ["client", "supplier", "order", "other"],
  "Category must be one of: client, supplier, order or other.",
);

export const noteSchema = z.object({
  id: z.string().describe("The note's unique ID"),
  title: z.string().describe("Short title of the note"),
  body: z.string().describe("The full note text"),
  category: categorySchema.describe("What the note is about"),
  tags: z.array(z.string()).describe("Free-form labels for the note"),
  createdAt: z.string().describe("When the note was created, as an ISO 8601 timestamp"),
});

export const noteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  category: categorySchema,
  tags: z.array(z.string()),
  createdAt: z.string(),
});

export type Note = z.infer<typeof noteSchema>;

export function noteKey(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

export async function readNote(id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(noteKey(id));
  return raw ? (JSON.parse(raw) as Note) : null;
}

/** Every note, newest first. Used by resources/list, which has no paging arguments. */
export async function listAllNotes(): Promise<Note[]> {
  const notes: Note[] = [];
  let cursor: string | undefined;

  do {
    const page = await env.NOTES.list({ prefix: KEY_PREFIX, limit: 1000, cursor });
    const rawNotes = await Promise.all(page.keys.map((key) => env.NOTES.get(key.name)));

    notes.push(
      ...rawNotes
        .filter((raw): raw is string => raw !== null)
        .map((raw) => JSON.parse(raw) as Note),
    );

    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}