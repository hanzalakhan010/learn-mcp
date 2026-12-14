import {
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { listAllNotes, readNote } from "./notes";
import type { Identity } from "./identity";

const noteIdSchema = z.uuid();

/**
 * Notes as resources: the app or the user decides to attach them.
 *
 * The model does not read these on its own; it uses get_note for that. The
 * resource template gives every note a stable note://{id} address, and its
 * list callback lets a host browse the notes a person can attach — only the
 * signed-in caller's own notes.
 */
export function registerResources(server: McpServer, identity: Identity): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const notes = await listAllNotes(identity);

        return {
          resources: notes.map((note) => ({
            uri: `note://${note.id}`,
            name: note.title,
            description: `${note.category} note created ${note.createdAt}${note.tags.length > 0 ? ` — tags: ${note.tags.join(", ")}` : ""}`,
            mimeType: "text/plain",
          })),
        };
      },
    }),
    {
      title: "Stockroom note",
      description: "One saved note in full, addressed as note://{id}.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const id = typeof variables.id === "string" ? variables.id : "";

      if (!noteIdSchema.safeParse(id).success) {
        throw new ResourceNotFoundError(
          uri.href,
          "A note ID must be a UUID. Use list_notes to find the ID of the note to attach.",
        );
      }

      const note = await readNote(identity, id);

      if (!note) {
        throw new ResourceNotFoundError(
          uri.href,
          `No note has ID "${id}". Use list_notes to find a note that still exists.`,
        );
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: [
              `Title: ${note.title}`,
              `Category: ${note.category}`,
              `Tags: ${note.tags.length > 0 ? note.tags.join(", ") : "none"}`,
              `Created: ${note.createdAt}`,
              "",
              note.body,
            ].join("\n"),
          },
        ],
      };
    },
  );
}
