import { exports } from "cloudflare:workers";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

// Any localhost host is accepted by the handler's local DNS-rebinding check.
const MCP_URL = "http://localhost:8787/mcp";

type Note = {
  id: string;
  title: string;
  body: string;
  category: string;
  tags: string[];
  createdAt: string;
};

type NoteSummary = Pick<Note, "id" | "title" | "category" | "tags" | "createdAt">;

async function connect(): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    // Send the client's requests through the real Worker entry point. The
    // handler validates the Host header, and a Request built in a test does not
    // get one from the runtime, so add it here.
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("Host", new URL(request.url).host);
      return exports.default!.fetch(request);
    },
  });

  await client.connect(transport);
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

async function createNote(client: Client, title: string, body = "Next step: send the price list on Friday."): Promise<Note> {
  const result = await client.callTool({
    name: "create_note",
    arguments: { title, body, category: "client", tags: ["test"] },
  });

  expect(result.isError).not.toBe(true);
  return result.structuredContent as Note;
}

describe("learn-mcp-step-04", () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  it("lists the four notes tools", async () => {
    client = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);
  });

  it("publishes the safety hints for each tool", async () => {
    client = await connect();

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

    expect(byName.list_notes.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note.annotations?.readOnlyHint).toBe(true);
    expect(byName.delete_note.annotations?.destructiveHint).toBe(true);
    expect(byName.delete_note.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_note.annotations?.destructiveHint).toBe(false);
  });

  it("offers summarize_notes with an optional tag argument", async () => {
    client = await connect();

    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((item) => item.name === "summarize_notes");

    expect(prompt).toBeDefined();
    expect(prompt?.arguments).toEqual([
      expect.objectContaining({ name: "tag", required: false }),
    ]);
  });

  it("directs the model to the notes tools and resources, with the tag when given", async () => {
    client = await connect();

    const result = await client.getPrompt({
      name: "summarize_notes",
      arguments: { tag: "follow-up" },
    });
    const text = result.messages
      .map((message) => (message.content.type === "text" ? message.content.text : ""))
      .join("\n");

    expect(text).toContain('tagged "follow-up"');
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
  });

  it("summarizes all notes when the tag is omitted", async () => {
    client = await connect();

    const result = await client.getPrompt({ name: "summarize_notes" });
    const text = result.messages
      .map((message) => (message.content.type === "text" ? message.content.text : ""))
      .join("\n");

    expect(text).toContain("all of the saved notes");
    expect(text).not.toContain("undefined");
  });

  it("lists a note as a resource and reads its text by URI", async () => {
    client = await connect();
    const title = `Resource check ${crypto.randomUUID()}`;
    const created = await createNote(client, title);
    const uri = `note://${created.id}`;

    const { resources } = await client.listResources();
    const resource = resources.find((item) => item.uri === uri);

    expect(resource).toMatchObject({ name: title, mimeType: "text/plain" });

    const result = await client.readResource({ uri });
    const text = result.contents
      .map((item) => ("text" in item ? item.text : ""))
      .join("\n");

    expect(text).toContain(title);
    expect(text).toContain("price list");
  });

  it("reports a missing note resource", async () => {
    client = await connect();

    await expect(
      client.readResource({ uri: `note://${crypto.randomUUID()}` }),
    ).rejects.toThrow(/No note has ID/);
  });

  it("creates a note and reads it back in full", async () => {
    client = await connect();
    const title = `Call with Karachi Foods ${crypto.randomUUID()}`;

    const created = await createNote(client, title);
    const result = await client.callTool({ name: "get_note", arguments: { id: created.id } });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ id: created.id, title });
    expect(textOf(result)).toContain("price list");
  });

  it("lists a created note as a summary without its body", async () => {
    client = await connect();
    const title = `Summary check ${crypto.randomUUID()}`;
    const created = await createNote(client, title);

    const result = await client.callTool({ name: "list_notes", arguments: { limit: 50 } });

    expect(result.isError).not.toBe(true);
    const listed = result.structuredContent as { notes: NoteSummary[]; count: number };
    const match = listed.notes.find((note) => note.id === created.id);

    expect(match).toMatchObject({ title, category: "client" });
    expect(match).not.toHaveProperty("body");
    expect(textOf(result)).toContain(created.id);
    expect(textOf(result)).toContain("tags: test");
  });

  it("reports an unknown note ID as a recoverable error", async () => {
    client = await connect();

    const result = await client.callTool({
      name: "get_note",
      arguments: { id: crypto.randomUUID() },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("list_notes");
  });

  it("rejects an empty title before writing anything", async () => {
    client = await connect();

    const result = await client.callTool({
      name: "create_note",
      arguments: { title: "", body: "no title" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Title is required");
  });

  it("explains a malformed note ID and what to do next", async () => {
    client = await connect();

    const result = await client.callTool({
      name: "get_note",
      arguments: { id: "not-a-uuid" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("UUID");
    expect(textOf(result)).toContain("list_notes");
  });

  it("keeps 20 concurrent creates apart", async () => {
    client = await connect();
    const titles = Array.from({ length: 20 }, (_, index) => `Concurrent note ${index} ${crypto.randomUUID()}`);

    const created = await Promise.all(titles.map((title) => createNote(client!, title)));

    created.forEach((note, index) => {
      expect(note.title).toBe(titles[index]);
    });

    const readBack = await Promise.all(
      created.map((note) => client!.callTool({ name: "get_note", arguments: { id: note.id } })),
    );

    readBack.forEach((result, index) => {
      expect(result.isError).not.toBe(true);
      expect((result.structuredContent as Note).title).toBe(titles[index]);
    });
  });

  it("deletes a note and makes it unreachable", async () => {
    client = await connect();
    const created = await createNote(client, `Delete me ${crypto.randomUUID()}`);

    const deleted = await client.callTool({ name: "delete_note", arguments: { id: created.id } });
    expect(deleted.isError).not.toBe(true);
    expect(deleted.structuredContent).toMatchObject({ id: created.id, deleted: true });

    const after = await client.callTool({ name: "get_note", arguments: { id: created.id } });
    expect(after.isError).toBe(true);

    const again = await client.callTool({ name: "delete_note", arguments: { id: created.id } });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("nothing was deleted");
  });
});
