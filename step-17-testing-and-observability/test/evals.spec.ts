import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";
import { isForModel, isWriter, problemWith, widgetOf, type Case, type Tool } from "../scripts/eval-grade";
import { getAccessTokenForNewUser } from "./auth-helpers";
import { connect } from "./report-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const cases = prompts as Case[];
let tools: Tool[];

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
  const client = await connect(await getAccessTokenForNewUser("Eval list"));
  tools = (await client.listTools()).tools;
  await client.close();
}, 60_000);

describe("eval prompts", () => {
  it("are 30, each with its own ID", () => {
    expect(new Set(cases.map((test) => test.id)).size).toBe(30);
  });

  it("name only tools the model can see, and widgets this server has", () => {
    const names = new Set(tools.filter(isForModel).map((tool) => tool.name));
    for (const test of cases) {
      for (const name of [...test.tools, ...(test.first ?? []), ...(test.refuse ?? []), ...Object.keys(test.args ?? {})]) {
        expect(names.has(name), `${test.id}: ${name}`).toBe(true);
      }
      if (test.widget) {
        const opened = tools.filter((tool) => test.tools.includes(tool.name)).map(widgetOf);
        expect(opened, test.id).toContain(test.widget);
      }
    }
  });

  it("only read when they run through the MCP connector", () => {
    const live = cases.filter((test) => test.live);
    expect(live.length).toBeGreaterThan(3);
    for (const test of live) {
      expect(test.writes, test.id).toBeUndefined();
      expect(tools.filter((tool) => test.tools.includes(tool.name)).some(isWriter), test.id).toBe(false);
    }
  });
});

describe("eval grading", () => {
  const list: Tool[] = [
    { name: "read", annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: "ui://x/chart.html" } } },
    { name: "look_up", annotations: { readOnlyHint: true } },
    { name: "write" },
  ];
  const test: Case = { id: "t", prompt: "p", tools: ["read"], first: ["look_up"], args: { read: { by: "month" } }, widget: "chart" };
  const call = (name: string, input = {}, failed = false) => ({ name, input, failed });
  const good = call("read", { by: "month", limit: 5 });

  it("passes the right tool with the right arguments, extra ones included", () => {
    expect(problemWith(test, [call("look_up"), good], list)).toBeNull();
  });

  it("fails everything else, and says why", () => {
    expect(problemWith(test, [], list)).toContain("got no tool");
    expect(problemWith(test, [call("look_up")], list)).toContain("expected read");
    expect(problemWith(test, [call("read", { by: "day" })], list)).toContain("wrong arguments");
    expect(problemWith(test, [{ ...good, failed: true }], list)).toBe("read failed");
    expect(problemWith(test, [good, call("write")], list)).toContain("changes something");
    expect(problemWith({ ...test, widget: "table" }, [good], list)).toBe("did not open table");
    expect(problemWith({ ...test, tools: [] }, [good], list)).toContain("needed no tool");
    expect(problemWith({ ...test, writes: true, refuse: ["write"] }, [good, call("write")], list)).toContain("called write");
  });

  it("accepts a lookup first only when it sees one turn", () => {
    expect(problemWith(test, [call("look_up")], list, true)).toBeNull();
  });

  it("accepts a refused call only where nobody could confirm it", () => {
    const refused = [call("write", {}, true)];
    const asks: Case = { id: "t", prompt: "p", tools: ["write"], writes: true };
    expect(problemWith(asks, refused, list)).toBe("write failed");
    expect(problemWith({ ...asks, mayBeRefused: true }, refused, list)).toBeNull();
  });

  it("matches list items in any order", () => {
    const order: Case = { id: "t", prompt: "p", tools: ["read"], args: { read: { items: [{ id: "A", n: 2 }] } } };
    expect(problemWith(order, [call("read", { items: [{ id: "B", n: 1 }, { id: "A", n: 2 }] })], list)).toBeNull();
    expect(problemWith(order, [call("read", { items: [{ id: "A", n: 3 }] })], list)).toContain("wrong arguments");
  });
});
