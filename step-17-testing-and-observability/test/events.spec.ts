import { env } from "cloudflare:workers";
import { applyD1Migrations, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withTenantDatabase } from "../src/db/client";
import { getCompanyEvents, MAX_SUBSCRIPTIONS_PER_USER } from "../src/events/company-events";
import { handleEvents, type EventMessageBody } from "../src/events/consumer";
import { recordOrderEvents } from "../src/events/outbox";
import { isAllowedWebhookUrl, isPublicAddress, sendWebhook } from "../src/events/webhook-sender";
import { handleOrderImports } from "../src/imports/consumer";
import { createSalesOrder } from "../src/sales/create-order";
import type { TenantContext } from "../src/tenant";
import { getAccessTokenForNewUser, workerFetch } from "./auth-helpers";
import { callConfirmed } from "./confirm-helper";
import { claim, connect, seedReportData } from "./report-helpers";

type D1Migration = Parameters<typeof applyD1Migrations>[1][number];
const TEST_MIGRATIONS = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
const PROTOCOL_VERSION = "2026-07-28";
const EVENTS = "io.modelcontextprotocol/events";
const HOOK = "https://hooks.example.com/mcp";
const SECRET = `whsec_${btoa("a-test-secret-of-32-bytes-long!!")}`;

type RpcResponse = {
  result?: Record<string, any>; // any: raw wire JSON, asserted field by field
  error?: { code: number; message: string; data?: Record<string, unknown> };
};
type Delivery = { url: string; headers: Headers; body: Record<string, any> };

let alice: string;
let bob: string;
let aliceTenant: TenantContext;
let bobTenant: TenantContext;

// A stand-in for the internet: answers DNS lookups and receives webhooks.
let deliveries: Delivery[] = [];
let dnsAnswer = "93.184.215.14";
let hookStatus = 200;
// Queue messages are collected, not delivered, so each test decides when they arrive.
let queued: Array<{ body: EventMessageBody; delaySeconds?: number }> = [];

async function fakeInternet(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  if (request.url.startsWith("https://cloudflare-dns.com/")) {
    const isA = new URL(request.url).searchParams.get("type") === "A";
    return Response.json({ Answer: isA ? [{ type: 1, data: dnsAnswer }] : [] });
  }
  const body = (await request.json()) as Record<string, any>;
  if (body.type === "verification") return Response.json({ challenge: body.challenge });
  deliveries.push({ url: request.url, headers: request.headers, body });
  return new Response(null, { status: hookStatus });
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
  const response = await workerFetch("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-17-event-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS]: {} } },
        },
      },
    }),
  });
  const text = await response.text();
  const data = text.startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data:"))?.slice(5);
  if (!data) throw new Error(`No JSON-RPC response: ${response.status} ${text}`);
  return JSON.parse(data) as RpcResponse;
}

function subscribe(token: string, name = "order.created", url = HOOK): Promise<RpcResponse> {
  return rpc(token, "events/subscribe", {
    name,
    arguments: {},
    cursor: null,
    delivery: { mode: "webhook", url, secret: SECRET },
  });
}

/** Hands messages to the real consumer and reports what it did with each. */
async function deliver(messages: Array<{ body: EventMessageBody }>) {
  const outcomes: string[] = [];
  await handleEvents({
    queue: "learn-mcp-step-17-events",
    messages: messages.map(({ body }, index) => ({
      id: String(index),
      body,
      attempts: 1,
      timestamp: new Date(),
      ack: () => outcomes.push("ack"),
      retry: () => outcomes.push("retry"),
    })),
  } as unknown as MessageBatch<EventMessageBody>);
  return outcomes;
}

function order(tenant: TenantContext, quantity = 1, saleDate = "2021-09-10", orderId?: string) {
  return createSalesOrder(
    tenant,
    { customerId: "CUST-REPORT", saleDate, items: [{ productId: "PROD-REPORT", quantity }] },
    orderId,
  );
}

function outbox(tenant: TenantContext) {
  return withTenantDatabase(tenant, async (client) =>
    (
      await client.query<{
        event_id: string;
        name: string;
        dedupe_key: string;
        payload: Record<string, unknown>;
        published_at: Date | null;
        delivered_at: Date | null;
      }>("SELECT * FROM event_outbox WHERE org_id = $1 ORDER BY created_at", [tenant.orgId])
    ).rows,
  );
}

function setThreshold(tenant: TenantContext, threshold: number) {
  return withTenantDatabase(tenant, (client) =>
    client.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
       VALUES ($1, 'USD', 1, $2, now())
       ON CONFLICT (org_id) DO UPDATE SET sales_threshold = EXCLUDED.sales_threshold`,
      [tenant.orgId, threshold],
    ),
  );
}

async function newCompany(name: string): Promise<{ token: string; tenant: TenantContext }> {
  const token = await getAccessTokenForNewUser(name);
  const tenant: TenantContext = {
    orgId: claim(token, "org"),
    userId: claim(token, "sub"),
    role: "admin",
    tier: "shared",
    databaseBinding: "shared",
  };
  await seedReportData(tenant.orgId);
  return { token, tenant };
}

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
});

beforeEach(async () => {
  // New companies every time, so no test depends on another's events.
  const [a, b] = await Promise.all([newCompany("Alice"), newCompany("Bob")]);
  ({ token: alice, tenant: aliceTenant } = a);
  ({ token: bob, tenant: bobTenant } = b);
  deliveries = [];
  queued = [];
  dnsAnswer = "93.184.215.14";
  hookStatus = 200;
  vi.spyOn(globalThis, "fetch").mockImplementation(fakeInternet);
  vi.spyOn(env.EVENTS, "sendBatch").mockImplementation(async (messages) => {
    for (const message of messages) queued.push({ body: message.body as EventMessageBody });
    return undefined as never;
  });
  vi.spyOn(env.EVENTS, "send").mockImplementation(async (body, options) => {
    queued.push({ body: body as EventMessageBody, delaySeconds: options?.delaySeconds });
    return undefined as never;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recording events", () => {
  it("records order.created with small facts and no contact details", async () => {
    const created = await order(aliceTenant, 3);
    const [event] = await outbox(aliceTenant);
    expect(event).toMatchObject({
      name: "order.created",
      payload: { orderId: created!.orderId, total: 60, customerName: "Report customer" },
    });
    expect(JSON.stringify(event!.payload)).not.toContain("@");
    expect(event!.published_at).not.toBeNull();
    expect(queued).toHaveLength(1);
  });

  it("sends nothing for a rolled-back order, and the sweep finds nothing", async () => {
    await expect(
      withTenantDatabase(aliceTenant, async (client) => {
        await recordOrderEvents(client, aliceTenant, "req-1", {
          orderId: "ORD-NEVER",
          saleDate: "2021-09-10",
          total: 1,
          announce: true,
        });
        throw new Error("the order failed");
      }),
    ).rejects.toThrow("the order failed");
    await runDurableObjectAlarm(getCompanyEvents(aliceTenant.orgId));
    expect(await outbox(aliceTenant)).toEqual([]);
    expect(queued).toEqual([]);
  });

  it("keeps the order when the queue is down, and the alarm publishes it later", async () => {
    vi.mocked(env.EVENTS.sendBatch).mockRejectedValueOnce(new Error("queue down"));
    expect(await order(aliceTenant)).not.toBeNull();
    expect((await outbox(aliceTenant))[0]!.published_at).toBeNull();
    expect(queued).toEqual([]);

    expect(await runDurableObjectAlarm(getCompanyEvents(aliceTenant.orgId))).toBe(true);
    const [event] = await outbox(aliceTenant);
    // The alarm may run in its own context, so the row is the proof it published.
    expect(event!.published_at).not.toBeNull();
  });

  it("does not record a second event when an order is retried with the same ID", async () => {
    await order(aliceTenant, 1, "2021-09-10", "ORD-SAME");
    await order(aliceTenant, 1, "2021-09-10", "ORD-SAME");
    expect(await outbox(aliceTenant)).toHaveLength(1);
  });

  it("an import sends no order.created but still reports the threshold", async () => {
    await setThreshold(aliceTenant, 100);
    await withTenantDatabase(aliceTenant, (client) =>
      client.query(
        `INSERT INTO imports (org_id, import_id, user_id, status, total_rows) VALUES ($1, 'IMP-1', $2, 'running', 1)`,
        [aliceTenant.orgId, aliceTenant.userId],
      ),
    );
    await handleOrderImports({
      messages: [{
        body: {
          orgId: aliceTenant.orgId,
          userId: aliceTenant.userId,
          requestId: "req-1",
          importId: "IMP-1",
          rows: [{ rowNumber: 1, customerId: "CUST-REPORT", saleDate: "2021-09-10", productId: "PROD-REPORT", quantity: 10 }],
        },
        ack: () => {},
        retry: () => {},
      }],
    } as unknown as Parameters<typeof handleOrderImports>[0]);
    expect((await outbox(aliceTenant)).map((event) => event.name)).toEqual(["sales.threshold_reached"]);
  });
});

describe("sales.threshold_reached", () => {
  const reached = async () =>
    (await outbox(aliceTenant)).filter((event) => event.name === "sales.threshold_reached");

  it("is off at zero, fires once at the threshold, and again only for a new threshold", async () => {
    await order(aliceTenant, 100);
    expect(await reached()).toEqual([]);

    await setThreshold(aliceTenant, 2_100);
    await order(aliceTenant, 4); // 2,080
    expect(await reached()).toEqual([]);
    await order(aliceTenant, 1); // exactly 2,100
    await order(aliceTenant, 1);
    expect((await reached()).map((event) => event.payload)).toEqual([
      { month: "2021-09", total: 2_100, threshold: 2_100 },
    ]);

    await setThreshold(aliceTenant, 2_200);
    await order(aliceTenant, 10);
    expect(await reached()).toHaveLength(2);
  });

  it("fires exactly once when simultaneous orders cross it together", async () => {
    await setThreshold(aliceTenant, 100);
    // Each order is 60, so only the two together reach 100. The first stays
    // uncommitted while the second is counted: without the lock, neither would
    // see the other and the crossing would be missed.
    let firstCounted!: () => void;
    const firstIsCounted = new Promise<void>((resolve) => {
      firstCounted = resolve;
    });
    const place = (orderId: string, holdOpen: boolean) =>
      withTenantDatabase(aliceTenant, async (client) => {
        await client.query(
          `INSERT INTO orders (org_id, order_id, customer_id, ordered_at)
           VALUES ($1, $2, 'CUST-REPORT', '2021-09-10')`,
          [aliceTenant.orgId, orderId],
        );
        await client.query(
          `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
           VALUES ($1, $2, 1, 'PROD-REPORT', 3, 20.00)`,
          [aliceTenant.orgId, orderId],
        );
        const events = await recordOrderEvents(client, aliceTenant, orderId, {
          orderId,
          saleDate: "2021-09-10",
          total: 60,
          announce: false,
        });
        if (holdOpen) {
          firstCounted();
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        return events;
      });
    const first = place("ORD-A", true);
    await firstIsCounted;
    const second = place("ORD-B", false);
    expect(await first).toEqual([]);
    expect(await second).toHaveLength(1);
    expect((await reached()).map((event) => event.payload.total)).toEqual([120]);
  });
});

describe("the Events extension", () => {
  it("is advertised where the spec puts it and where ChatGPT looks", async () => {
    const token = await getAccessTokenForNewUser("Events Discovery");
    const { result } = await rpc(token, "server/discover");
    expect(result?.capabilities.extensions).toHaveProperty([EVENTS]);
    expect(result?.capabilities).toHaveProperty("events");
  });

  it("is not advertised to an older client, which cannot use it", async () => {
    const token = await getAccessTokenForNewUser("Older Client");
    const send = async (method: string, params: object) => {
      const response = await workerFetch("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return response.text();
    };
    const hello = await send("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "older-client", version: "1.0.0" },
    });
    expect(hello).toContain('"tools"');
    expect(hello).not.toContain('"events"');
    expect(await send("events/list", {})).toContain("-32601");
  });

  it("lists both events as webhook only", async () => {
    const listed = await rpc(alice, "events/list");
    expect(
      listed.result?.events.map((event: { name: string; delivery: string[] }) => [event.name, event.delivery]),
      JSON.stringify(listed),
    ).toEqual([
      ["order.created", ["webhook"]],
      ["sales.threshold_reached", ["webhook"]],
    ]);
  });

  it("delivers a signed event to a verified subscriber", async () => {
    const subscribed = await subscribe(alice);
    expect(subscribed.result, JSON.stringify(subscribed)).toMatchObject({ resultType: "complete" });

    const created = await order(aliceTenant);
    expect(await deliver(queued)).toEqual(["ack"]);
    expect(deliveries).toHaveLength(1);
    const [delivery] = deliveries;
    expect(delivery!.body).toMatchObject({
      name: "order.created",
      data: { orderId: created!.orderId, total: 20 },
    });
    expect(delivery!.body.eventId).toBe((await outbox(aliceTenant))[0]!.event_id);
    expect(delivery!.headers.get("webhook-signature")).toMatch(/^v1,/);
    expect(delivery!.headers.get("x-mcp-subscription-id")).toBe(subscribed.result!.id);
    expect((await outbox(aliceTenant))[0]!.delivered_at).not.toBeNull();
  });

  it("ignores a duplicate queue message, one after another or at the same time", async () => {
    await subscribe(alice);
    await order(aliceTenant);
    await Promise.all([deliver(queued), deliver(queued)]);
    expect(await deliver(queued)).toEqual(["ack"]);
    expect(deliveries).toHaveLength(1);
  });

  it("queues a failed delivery and sends it again under the same webhook ID", async () => {
    await subscribe(alice);
    await order(aliceTenant);
    hookStatus = 503;
    await deliver(queued.splice(0));
    expect(queued).toHaveLength(1);
    expect(queued[0]!.body).toMatchObject({ kind: "redeliver", orgId: aliceTenant.orgId });
    expect(queued[0]!.delaySeconds).toBeGreaterThan(0);
    expect(JSON.stringify(queued)).not.toContain("whsec_");

    hookStatus = 200;
    expect(await deliver(queued.splice(0))).toEqual(["ack"]);
    expect(queued).toEqual([]);
    expect(deliveries.map((sent) => sent.headers.get("webhook-id"))).toEqual([
      deliveries[0]!.headers.get("webhook-id"),
      deliveries[0]!.headers.get("webhook-id"),
    ]);
  });

  it("retries the event when the subscriber list cannot be read", async () => {
    await subscribe(alice);
    await order(aliceTenant);
    const get = vi.spyOn(env.COMPANY_EVENTS, "get").mockImplementation(() => {
      throw new Error("unreachable");
    });
    expect(await deliver(queued)).toEqual(["retry"]);
    get.mockRestore();
    expect(await deliver(queued)).toEqual(["ack"]);
    expect(deliveries).toHaveLength(1);
  });

  it("stops after unsubscribe", async () => {
    await subscribe(alice);
    const ended = await rpc(alice, "events/unsubscribe", {
      name: "order.created",
      arguments: {},
      delivery: { url: HOOK },
    });
    expect(ended.error).toBeUndefined();
    await order(aliceTenant);
    await deliver(queued);
    expect(deliveries).toEqual([]);
  });

  it("limits how many subscriptions one person can hold", async () => {
    const company = getCompanyEvents(aliceTenant.orgId);
    const record = (index: number) => ({
      id: `sub-${index}`,
      principal: `org:${aliceTenant.orgId}:user:${aliceTenant.userId}`,
      name: "order.created",
      argumentsJson: "{}",
      url: HOOK,
      secret: SECRET,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    for (let index = 0; index < MAX_SUBSCRIPTIONS_PER_USER; index += 1) {
      expect(await company.putSubscription(record(index))).toBe(true);
    }
    expect(await company.putSubscription(record(99))).toBe(false);
    expect((await subscribe(alice)).error).toBeDefined();
  });
});

describe("tenant isolation", () => {
  it("never sends one company's event to another company's subscriber", async () => {
    await subscribe(alice);
    await subscribe(bob, "order.created", "https://bob.example.com/mcp");
    await order(aliceTenant);
    await deliver(queued);
    expect(deliveries.map((sent) => sent.url)).toEqual([HOOK]);
  });

  it("does not deliver when an envelope names a different company's event", async () => {
    await subscribe(bob, "order.created", "https://bob.example.com/mcp");
    await order(aliceTenant);
    const forged = { ...queued[0]!.body, orgId: bobTenant.orgId, userId: bobTenant.userId };
    expect(await deliver([{ body: forged }])).toEqual(["ack"]);
    expect(deliveries).toEqual([]);
  });

  it("does not redeliver to a subscription held by another company", async () => {
    await subscribe(alice);
    await order(aliceTenant);
    hookStatus = 503;
    await deliver(queued.splice(0));
    deliveries = [];
    hookStatus = 200;
    await deliver([{ body: { ...queued[0]!.body, orgId: bobTenant.orgId } }]);
    expect(deliveries).toEqual([]);
  });

  it("lists only the caller's company's events, filtered and paged", async () => {
    await setThreshold(aliceTenant, 10);
    await order(aliceTenant);
    await order(aliceTenant);
    await order(bobTenant);
    const read = async (token: string, args: Record<string, unknown> = {}) => {
      const client = await connect(token);
      try {
        const result = await client.callTool({ name: "list_recent_events", arguments: args });
        // claude.ai showed the model only this text, so it must carry the details too.
        const text = (result.content as Array<{ text: string }>)[0]!.text;
        for (const event of (result.structuredContent as { events: Array<{ eventId: string; data: unknown }> }).events) {
          expect(text).toContain(event.eventId);
          for (const value of Object.values(event.data as object)) expect(text).toContain(JSON.stringify(value));
        }
        return result.structuredContent as {
          events: Array<{ name: string; suggestedTool: string; data: { orderId?: string } }>;
          hasMore: boolean;
        };
      } finally {
        await client.close();
      }
    };
    const mine = await read(alice);
    expect(mine.events).toHaveLength(3);
    expect(mine.hasMore).toBe(false);
    expect(await read(alice, { limit: 1 })).toMatchObject({ hasMore: true });
    expect(await read(alice, { name: "sales.threshold_reached" })).toMatchObject({
      events: [{ suggestedTool: "start_sales_report" }],
    });
    const theirs = await read(bob);
    expect(theirs.events).toHaveLength(1);
    const mineIds = mine.events.map((event) => event.data.orderId);
    expect(mineIds).not.toContain(theirs.events[0]!.data.orderId);
  });

  it("puts the draft's contents in the text, for clients that show the model only text", async () => {
    const client = await connect(alice);
    const textOf = async (name: string, args: Record<string, unknown> = {}) =>
      ((await callConfirmed(client, { name, arguments: args })).content as Array<{ text: string }>)[0]!.text;
    try {
      const added = await textOf("add_to_draft", {
        customerId: "CUS-001",
        items: [{ productId: "PROD-001", quantity: 2 }],
      });
      const viewed = await textOf("view_draft");
      for (const text of [added, viewed]) {
        expect(text).toContain("CUS-001");
        expect(text).toContain("2 x PROD-001");
      }
      expect(await textOf("prepare_order", { customerId: "CUS-999", items: [] })).toContain("CUS-999");
    } finally {
      await textOf("clear_draft");
      await client.close();
    }
  });

  it("stops sending the moment a subscriber is removed, including waiting retries", async () => {
    await subscribe(alice);
    await order(aliceTenant);
    hookStatus = 503;
    await deliver(queued.splice(0));
    const retry = queued.splice(0);
    await order(aliceTenant);
    const next = queued.splice(0);
    deliveries = [];
    hookStatus = 200;

    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE userId = ? AND organizationId = ?')
      .bind(aliceTenant.userId, aliceTenant.orgId)
      .run();
    expect(await deliver([...retry, ...next])).toEqual(["ack", "ack"]);
    expect(deliveries).toEqual([]);
    expect(await getCompanyEvents(aliceTenant.orgId).listSubscriptions("order.created")).toEqual([]);
  });
});

describe("webhook addresses", () => {
  it("refuses URLs that are not a public https host", () => {
    for (const url of [
      "http://hooks.example.com/",
      "https://localhost/",
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://0x7f.1/",
      "https://[::1]/",
      "https://metadata.google.internal/",
      "https://printer.local/",
      "https://localhost./",
      "https://hooks.example.com:8443/",
      "https://user:pass@hooks.example.com/",
      "not a url",
    ]) {
      expect(isAllowedWebhookUrl(url), url).toBe(false);
    }
    expect(isAllowedWebhookUrl(HOOK)).toBe(true);
  });

  it("tells public addresses from private ones", () => {
    for (const address of [
      "10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1",
      "::1", "::", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2001:db8::1", "2002:a00:1::",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it("refuses a host that resolves to a private address, at subscribe and at send", async () => {
    dnsAnswer = "169.254.169.254";
    expect((await subscribe(alice)).error).toBeDefined();

    dnsAnswer = "93.184.215.14";
    await subscribe(alice);
    dnsAnswer = "10.0.0.1"; // the host changed its answer afterwards
    await order(aliceTenant);
    await deliver(queued);
    expect(deliveries).toEqual([]);
  });

  it("does not follow a redirect", async () => {
    const seen: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith("https://cloudflare-dns.com/")) return fakeInternet(input, init);
      seen.push(request.redirect);
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    });
    const outcome = await sendWebhook({
      url: HOOK, headers: {}, body: "{}", trusted: false, signal: new AbortController().signal,
    });
    expect(outcome).toMatchObject({ status: 302 });
    expect(seen).toEqual(["manual"]);
  });
});
