import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { workerFetch } from "./auth-helpers";

const { TEST_MIGRATIONS } = env as unknown as {
  TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1][number][];
};

/**
 * Found on the live server: Better Auth starts setting itself up when it is
 * created, and workerd drops that work if the request that started it ends
 * first. Every later request on the instance then failed with a 500. Each test
 * uses an address no other test has used, so it gets a brand new auth instance.
 */
describe("the first request to a new instance", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
  });

  it.each([
    ["the sign-in page", "/sign-in", "GET"],
    ["a page that does not exist", "/nothing-here", "GET"],
    ["a call with no token", "/mcp", "POST"],
  ])("may be %s without breaking the ones after it", async (_name, path, method) => {
    const origin = `https://cold-${crypto.randomUUID()}.test`;
    await (await workerFetch(`${origin}${path}`, { method })).text();
    const companies = await workerFetch(`${origin}/companies`);
    expect(companies.status).toBe(401);
    const mcp = await workerFetch(`${origin}/mcp`, { method: "POST" });
    expect(mcp.status).toBe(401);
  });

  it("may be several at once", async () => {
    const origin = `https://cold-${crypto.randomUUID()}.test`;
    const paths = ["/sign-in", "/companies", "/nothing-here", "/companies", "/sign-in", "/companies"];
    const statuses = await Promise.all(
      paths.map(async (path) => (await workerFetch(`${origin}${path}`)).status),
    );
    expect(statuses).toEqual([200, 401, 404, 401, 200, 401]);
  });
});
