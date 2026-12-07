import { exports } from "cloudflare:workers";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

// Any localhost host is accepted by the handler's local DNS-rebinding check.
const MCP_URL = "http://localhost:8787/mcp";

async function connect(): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    // Send the client's requests through the real Worker entry point. The
    // handler validates the Host header, and a Request built in a test does not
    // get one from the runtime, so add it here.
    fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("Host", new URL(request.url).host);
      return exports.default.fetch(request);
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

describe("learn-mcp-step-01", () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  it("lists the greet and get_time tools", async () => {
    client = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(["get_time", "greet"]);
  });

  it("greets a person by name", async () => {
    client = await connect();

    const result = await client.callTool({
      name: "greet",
      arguments: { name: "Ayesha" },
    });

    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain("Ayesha");
    expect(result.structuredContent).toEqual({
      greeting: expect.stringContaining("Ayesha"),
    });
  });

  it("keeps concurrent calls apart", async () => {
    client = await connect();
    const names = Array.from({ length: 20 }, (_, index) => `user-${index}`);

    const results = await Promise.all(
      names.map((name) =>
        client!.callTool({ name: "greet", arguments: { name } }),
      ),
    );

    results.forEach((result, index) => {
      expect(result.isError).not.toBe(true);
      expect(textOf(result)).toContain(names[index]);
    });
  });

  it("defaults get_time to UTC", async () => {
    client = await connect();

    const result = await client.callTool({ name: "get_time", arguments: {} });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ timezone: "UTC" });
  });

  it("reports an unknown time zone as a tool error", async () => {
    client = await connect();

    const result = await client.callTool({
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Mars/Olympus");
  });
});
