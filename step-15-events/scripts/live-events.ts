import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { generateWebhookSecret, EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { connectAs, mustCall, seedCompany, signUpTestUser } from "./live-client";

/**
 * Proves event delivery over the real internet. Two companies subscribe with a
 * webhook on this computer, reached through a temporary Cloudflare tunnel (run
 * in Docker), and the deployed server sends to them.
 */
type Receiver = { events: EventsClientExtension; handler?: (request: Request) => Promise<Response> };
const receivers = new Map<string, Receiver>();
const posts: Array<{ path: string; type: string; status: number }> = [];

const server = createServer(async (incoming, outgoing) => {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const path = incoming.url ?? "/";
  const handler = receivers.get(path)?.handler;
  if (!handler) {
    outgoing.writeHead(404).end();
    return;
  }
  // The SDK's handler checks the signature and answers the verification challenge.
  const response = await handler(
    new Request(`https://receiver.invalid${path}`, {
      method: incoming.method,
      headers: incoming.headers as Record<string, string>,
      body: incoming.method === "GET" ? undefined : body,
    }),
  );
  const parsed = JSON.parse(body.toString() || "{}") as { type?: string; name?: string };
  posts.push({ path, type: parsed.type ?? parsed.name ?? "unknown", status: response.status });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
const { port } = server.address() as { port: number };

// Ask for the temporary address here: cloudflared gives up after 15 seconds,
// which is too short on a slow connection.
const quick = (await (
  await fetch("https://api.trycloudflare.com/tunnel", { method: "POST", signal: AbortSignal.timeout(90_000) })
).json()) as { result: { id: string; hostname: string; account_tag: string; secret: string } };
const publicUrl = `https://${quick.result.hostname}`;

const container = `step15-live-events-${process.pid}`;
const tunnel = spawn(
  "docker",
  [
    "run", "--rm", "--name", container, "-e", "TUNNEL_CRED_CONTENTS", "cloudflare/cloudflared:latest",
    "tunnel", "--no-autoupdate", "--url", `http://host.docker.internal:${port}`, "run", quick.result.id,
  ],
  {
    env: {
      ...process.env,
      TUNNEL_CRED_CONTENTS: JSON.stringify({
        AccountTag: quick.result.account_tag,
        TunnelID: quick.result.id,
        TunnelSecret: quick.result.secret,
      }),
    },
  },
);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Posts: ${JSON.stringify(posts)}`);
    await wait(250);
  }
}

try {
  let log = "";
  tunnel.stderr.on("data", (chunk: Buffer) => (log += chunk.toString()));
  await until("the tunnel", () => log.includes("Registered tunnel connection"), 60_000);
  // The server looks the name up over DNS-over-HTTPS, so wait for that same answer.
  await until("public DNS", async () => {
    const answer = await fetch(
      `https://cloudflare-dns.com/dns-query?type=A&name=${new URL(publicUrl).hostname}`,
      { headers: { accept: "application/dns-json" } },
    );
    return ((await answer.json()) as { Answer?: unknown[] }).Answer !== undefined;
  }, 90_000);

  async function company(name: string) {
    const user = await signUpTestUser();
    seedCompany(user.orgId);
    const path = `/${name}`;
    const events = new EventsClientExtension({
      webhook: { url: `${publicUrl}${path}`, secretProvider: generateWebhookSecret },
    });
    receivers.set(path, { events, handler: events.createWebhookHandler() });
    const client = await connectAs(user, `step-15-live-events-${name}`, [events]);
    const received: Array<{ name: string; data: Record<string, unknown>; at: number }> = [];
    const subscriptions = [];
    for (const eventName of ["order.created", "sales.threshold_reached"]) {
      const subscription = await events.subscribe({ name: eventName });
      if (subscription.deliveryMode !== "webhook") throw new Error("Expected webhook delivery.");
      subscriptions.push(subscription);
      void (async () => {
        for await (const event of subscription) {
          received.push({ name: eventName, data: event.data, at: Date.now() });
        }
      })().catch(() => {});
    }
    return { client, received, subscriptions };
  }

  const alice = await company("alice");
  const bob = await company("bob");
  console.log("PASS both companies subscribed, and each URL answered the verification challenge");

  const settings = { currency: "USD", fiscalYearStart: 1, salesThreshold: 1_000 };
  const crossing = { customerId: "CUS-001", items: [{ productId: "PROD-001", quantity: 100 }] };
  await mustCall(alice.client, "update_company_settings", settings);
  const started = Date.now();
  const order = await mustCall(alice.client, "create_order", crossing);
  const answered = Date.now();
  await until("Alice's two events", () => alice.received.length >= 2);
  const names = alice.received.map((event) => event.name).sort().join(",");
  if (names !== "order.created,sales.threshold_reached") throw new Error(`Unexpected events: ${names}`);
  const announced = alice.received.find((event) => event.name === "order.created")!;
  if (announced.data.orderId !== order.orderId) throw new Error("order.created names another order.");
  console.log(
    `PASS order.created and sales.threshold_reached arrived, signed: create_order answered in ${answered - started} ms, last event ${Math.max(...alice.received.map((event) => event.at)) - answered} ms later`,
  );

  // Bob's own event arriving shows his webhook works, so silence before it means isolation.
  await mustCall(bob.client, "create_order", { ...crossing, items: [{ productId: "PROD-001", quantity: 1 }] });
  await until("Bob's own event", () => bob.received.length >= 1);
  if (bob.received.length !== 1 || bob.received[0]!.data.orderId === order.orderId || alice.received.length !== 2) {
    throw new Error("An event crossed companies.");
  }
  console.log("PASS each company received only its own events");

  for (const subscription of alice.subscriptions) await subscription.cancel();
  const before = posts.filter((post) => post.path === "/alice").length;
  await mustCall(alice.client, "create_order", { ...crossing, items: [{ productId: "PROD-001", quantity: 1 }] });
  await mustCall(bob.client, "create_order", { ...crossing, items: [{ productId: "PROD-001", quantity: 1 }] });
  await until("Bob's second event", () => bob.received.length >= 2);
  await wait(5_000);
  if (posts.filter((post) => post.path === "/alice").length !== before) {
    throw new Error("Alice still received a webhook after unsubscribing.");
  }
  console.log("PASS nothing was sent to Alice after she unsubscribed");

  for (const subscription of bob.subscriptions) await subscription.cancel();
  await Promise.all([alice.client.close(), bob.client.close()]);
} finally {
  spawn("docker", ["stop", "-t", "1", container], { stdio: "ignore" });
  server.close();
  server.closeAllConnections();
}
