import { env, exports } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MCP_URL, ORIGIN, getAccessTokenForNewUser, workerFetch } from "./auth-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;

type Note = {
  id: string;
  title: string;
  body: string;
  category: string;
  tags: string[];
  createdAt: string;
};

type NoteSummary = Pick<Note, "id" | "title" | "category" | "tags" | "createdAt">;

let aliceToken: string;
let bobToken: string;

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  aliceToken = await getAccessTokenForNewUser("Alice");
  bobToken = await getAccessTokenForNewUser("Bob");
});

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    // Send the client's requests through the real Worker entry point. The
    // handler validates the Host header, and a Request built in a test does not
    // get one from the runtime, so add it here.
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("Host", new URL(request.url).host);
      request.headers.set("Authorization", `Bearer ${token}`);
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

async function userIdFromToken(token: string): Promise<string> {
  const payload = token.split(".")[1];
  const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
  return (JSON.parse(json) as { sub: string }).sub;
}

describe("learn-mcp-step-04", () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  it("lists the notes tools and the admin members tool", async () => {
    client = await connect(aliceToken);

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);
  });

  it("publishes the safety hints for each tool", async () => {
    client = await connect(aliceToken);

    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

    expect(byName.list_notes.annotations?.readOnlyHint).toBe(true);
    expect(byName.get_note.annotations?.readOnlyHint).toBe(true);
    expect(byName.delete_note.annotations?.destructiveHint).toBe(true);
    expect(byName.delete_note.annotations?.readOnlyHint).toBe(false);
    expect(byName.create_note.annotations?.destructiveHint).toBe(false);
    expect(byName.list_company_members.annotations?.readOnlyHint).toBe(true);
  });

  it("offers summarize_notes with an optional tag argument", async () => {
    client = await connect(aliceToken);

    const { prompts } = await client.listPrompts();
    const prompt = prompts.find((item) => item.name === "summarize_notes");

    expect(prompt).toBeDefined();
    expect(prompt?.arguments).toEqual([
      expect.objectContaining({ name: "tag", required: false }),
    ]);
  });

  it("directs the model to the notes tools and resources, with the tag when given", async () => {
    client = await connect(aliceToken);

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
    client = await connect(aliceToken);

    const result = await client.getPrompt({ name: "summarize_notes" });
    const text = result.messages
      .map((message) => (message.content.type === "text" ? message.content.text : ""))
      .join("\n");

    expect(text).toContain("all of the saved notes");
    expect(text).not.toContain("undefined");
  });

  it("lists a note as a resource and reads its text by URI", async () => {
    client = await connect(aliceToken);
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
    client = await connect(aliceToken);

    await expect(
      client.readResource({ uri: `note://${crypto.randomUUID()}` }),
    ).rejects.toThrow(/No note has ID/);
  });

  it("creates a note and reads it back in full", async () => {
    client = await connect(aliceToken);
    const title = `Call with Karachi Foods ${crypto.randomUUID()}`;

    const created = await createNote(client, title);
    const result = await client.callTool({ name: "get_note", arguments: { id: created.id } });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ id: created.id, title });
    expect(textOf(result)).toContain("price list");
  });

  it("lists a created note as a summary without its body", async () => {
    client = await connect(aliceToken);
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
    client = await connect(aliceToken);

    const result = await client.callTool({
      name: "get_note",
      arguments: { id: crypto.randomUUID() },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("list_notes");
  });

  it("rejects an empty title before writing anything", async () => {
    client = await connect(aliceToken);

    const result = await client.callTool({
      name: "create_note",
      arguments: { title: "", body: "no title" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Title is required");
  });

  it("explains a malformed note ID and what to do next", async () => {
    client = await connect(aliceToken);

    const result = await client.callTool({
      name: "get_note",
      arguments: { id: "not-a-uuid" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("UUID");
    expect(textOf(result)).toContain("list_notes");
  });

  it("keeps 20 concurrent creates apart", async () => {
    client = await connect(aliceToken);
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
    client = await connect(aliceToken);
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

  it("scopes notes per user: Bob cannot read or list Alice's note", async () => {
    const alice = await connect(aliceToken);
    const created = await createNote(alice, `Alice private ${crypto.randomUUID()}`);
    await alice.close();

    const bob = await connect(bobToken);
    const read = await bob.callTool({ name: "get_note", arguments: { id: created.id } });
    expect(read.isError).toBe(true);
    expect(textOf(read)).toContain("No note has ID");

    const deleteAttempt = await bob.callTool({ name: "delete_note", arguments: { id: created.id } });
    expect(deleteAttempt.isError).toBe(true);

    const listed = await bob.callTool({ name: "list_notes", arguments: { limit: 50 } });
    const summaries = (listed.structuredContent as { notes: NoteSummary[] }).notes;
    expect(summaries.some((note) => note.id === created.id)).toBe(false);
    await bob.close();
  });

  it("allows a company admin (owner) to list company members", async () => {
    client = await connect(aliceToken);

    const result = await client.callTool({ name: "list_company_members", arguments: {} });

    expect(result.isError).not.toBe(true);
    const data = result.structuredContent as {
      members: { userId: string; name: string; email: string; role: string }[];
      count: number;
    };
    expect(data.count).toBeGreaterThanOrEqual(1);
    const aliceId = await userIdFromToken(aliceToken);
    expect(data.members.some((member) => member.userId === aliceId && member.name === "Alice")).toBe(true);
  });

  it("refuses list_company_members for a member and re-checks the role on every call", async () => {
    const token = await getAccessTokenForNewUser("Carol");
    const userId = await userIdFromToken(token);

    // Carol is the owner of her personal company. Demote her in D1 to a plain
    // member; the next request must see the new role, not the one at sign-in.
    await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE userId = ?').bind("member", userId).run();

    const carol = await connect(token);
    const result = await carol.callTool({ name: "list_company_members", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Only company admins");
    await carol.close();
  });

  it("rejects /mcp without a token and returns a Bearer challenge", async () => {
    const response = await workerFetch("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("publishes protected-resource metadata pointing at the authorization server", async () => {
    const response = await workerFetch("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported?: string[];
    };
    expect(metadata.resource).toBe(MCP_URL);
    expect(metadata.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);
    expect(metadata.scopes_supported).toContain("mcp:tools");
  });

  it("publishes authorization-server metadata advertising Client ID Metadata Documents", async () => {
    const response = await workerFetch("/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as {
      issuer: string;
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(metadata.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    // CIMD is the preferred path; dynamic registration stays off by default.
    expect(metadata.registration_endpoint).toBeUndefined();
  });

  it("serves the sign-in and consent pages", async () => {
    const signIn = await workerFetch("/sign-in");
    expect(signIn.status).toBe(200);
    expect(signIn.headers.get("content-type")).toContain("text/html");
    expect(await signIn.text()).toContain("Sign in to Stockroom Notes");

    const consent = await workerFetch("/consent");
    expect(consent.status).toBe(200);
    expect(consent.headers.get("content-type")).toContain("text/html");
    expect(await consent.text()).toContain("Authorize access to Stockroom Notes");
  });

  it("rejects a bogus bearer token", async () => {
    const response = await workerFetch("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not-a-real-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(401);
  });
});
