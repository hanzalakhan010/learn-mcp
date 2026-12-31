import { env } from "cloudflare:workers";
import { withTenantDatabase, type DatabaseClient } from "../db/client";
import { tenantEnvelope, type TenantContext, type TenantEnvelope } from "../tenant";
import { getCompanyEvents } from "./company-events";
import type { EventName } from "./definitions";
import { logError } from "../observability/log";
import { traced } from "../observability/trace";

/** Tells the consumer which outbox row to deliver. The payload stays in Neon. */
export type PublishMessage = TenantEnvelope & { kind: "publish"; eventId: string };

export type OutboxRow = {
  event_id: string;
  name: EventName;
  payload: Record<string, unknown>;
  created_at: Date;
};

type NewEvent = { name: EventName; dedupeKey: string; payload: Record<string, unknown> };

async function insertEvent(
  client: DatabaseClient,
  tenant: TenantContext,
  requestId: string,
  event: NewEvent,
): Promise<string | null> {
  const eventId = `evt_${crypto.randomUUID()}`;
  const inserted = await client.query(
    `INSERT INTO event_outbox (org_id, event_id, name, dedupe_key, payload, user_id, request_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
    [
      tenant.orgId,
      eventId,
      event.name,
      event.dedupeKey,
      JSON.stringify(event.payload),
      tenant.userId,
      requestId,
    ],
  );
  return inserted.rowCount === 1 ? eventId : null;
}

/**
 * Records sales.threshold_reached the first time a month's sales are at or over
 * the company's threshold. A threshold of 0 (the default) turns it off.
 */
async function recordThreshold(
  client: DatabaseClient,
  tenant: TenantContext,
  requestId: string,
  month: string,
): Promise<string | null> {
  const settings = await client.query<{ threshold: string }>(
    `SELECT sales_threshold::text AS threshold FROM company_settings
     WHERE org_id = $1 AND sales_threshold > 0`,
    [tenant.orgId],
  );
  const threshold = settings.rows[0]?.threshold;
  if (!threshold) return null;

  const dedupeKey = `sales.threshold_reached:${month}:${threshold}`;
  // Two orders at the same moment cannot see each other's uncommitted rows, so
  // without this lock both could miss the crossing. It is held until commit.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `${tenant.orgId}:${month}`,
  ]);
  const sales = await client.query<{ total: number }>(
    `SELECT sum(oi.quantity * oi.unit_price)::double precision AS total
     FROM orders o
     JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.ordered_at >= ($2 || '-01')::date
       AND o.ordered_at < ($2 || '-01')::date + interval '1 month'
       AND NOT EXISTS (
         SELECT 1 FROM event_outbox e WHERE e.org_id = $1 AND e.dedupe_key = $4
       )
     HAVING sum(oi.quantity * oi.unit_price) >= $3::numeric`,
    [tenant.orgId, month, threshold, dedupeKey],
  );
  const total = sales.rows[0]?.total;
  if (total === undefined) return null;
  return insertEvent(client, tenant, requestId, {
    name: "sales.threshold_reached",
    dedupeKey,
    payload: { month, total: Math.round(total * 100) / 100, threshold: Number(threshold) },
  });
}

/**
 * Writes the events an order causes, inside that order's own transaction, and
 * returns their IDs so the caller can publish them after the commit.
 */
export async function recordOrderEvents(
  client: DatabaseClient,
  tenant: TenantContext,
  requestId: string,
  order: { orderId: string; saleDate: string; total: number; announce: boolean },
): Promise<string[]> {
  const eventIds: string[] = [];
  if (order.announce) {
    const customer = await client.query<{ name: string }>(
      `SELECT c.name FROM orders o
       JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.order_id = $2`,
      [tenant.orgId, order.orderId],
    );
    const created = await insertEvent(client, tenant, requestId, {
      name: "order.created",
      dedupeKey: `order.created:${order.orderId}`,
      payload: {
        orderId: order.orderId,
        total: order.total,
        customerName: customer.rows[0]?.name ?? "",
      },
    });
    if (created) eventIds.push(created);
  }
  const reached = await recordThreshold(client, tenant, requestId, order.saleDate.slice(0, 7));
  if (reached) eventIds.push(reached);

  if (eventIds.length > 0) {
    // Armed before the commit: if this Worker stops before publishing, the
    // company's alarm finds the rows. After a rollback it simply finds none.
    try {
      await getCompanyEvents(tenant.orgId).armSweep(tenant.orgId);
    } catch (error) {
      // A missing safety net must not stop a customer's order.
      logError("Could not arm the event sweep", error);
    }
  }
  return eventIds;
}

/**
 * Queues committed events. A failure here never fails the order: the rows stay
 * unpublished and the company's alarm queues them again.
 */
export async function publishEvents(
  tenant: TenantContext,
  requestId: string,
  eventIds: string[],
): Promise<void> {
  if (eventIds.length === 0) return;
  try {
    await traced(
      "queue send",
      { queue: "events", orgId: tenant.orgId, requestId, messages: eventIds.length },
      () =>
        env.EVENTS.sendBatch(
          eventIds.map((eventId) => ({
            body: { ...tenantEnvelope(tenant, requestId), kind: "publish", eventId } satisfies PublishMessage,
          })),
        ),
    );
    await withTenantDatabase(tenant, (client) =>
      client.query(
        `UPDATE event_outbox SET published_at = now()
         WHERE org_id = $1 AND event_id = ANY($2::text[]) AND published_at IS NULL`,
        [tenant.orgId, eventIds],
      ),
    );
  } catch (error) {
    logError("Publishing events failed", error);
  }
}

/** Queues events whose first publish never happened. Returns how many it found. */
export async function publishUnpublished(tenant: TenantContext): Promise<number> {
  const rows = await withTenantDatabase(tenant, async (client) => {
    const result = await client.query<{ event_id: string; user_id: string; request_id: string }>(
      `SELECT event_id, user_id, request_id FROM event_outbox
       WHERE org_id = $1 AND published_at IS NULL
       ORDER BY created_at LIMIT 100`,
      [tenant.orgId],
    );
    return result.rows;
  });
  for (const row of rows) {
    await publishEvents({ ...tenant, userId: row.user_id }, row.request_id, [row.event_id]);
  }
  return rows.length;
}

export type Claim = { state: "claimed"; row: OutboxRow } | { state: "done" } | { state: "busy" };

/** Takes a two-minute lease on an event, so a duplicate message cannot send it too. */
export async function claimEvent(tenant: TenantContext, eventId: string): Promise<Claim> {
  return withTenantDatabase(tenant, async (client) => {
    const claimed = await client.query<OutboxRow>(
      `UPDATE event_outbox SET claimed_until = now() + interval '2 minutes'
       WHERE org_id = $1 AND event_id = $2 AND delivered_at IS NULL
         AND (claimed_until IS NULL OR claimed_until < now())
       RETURNING event_id, name, payload, created_at`,
      [tenant.orgId, eventId],
    );
    if (claimed.rows[0]) return { state: "claimed" as const, row: claimed.rows[0] };
    const waiting = await client.query(
      `SELECT 1 FROM event_outbox
       WHERE org_id = $1 AND event_id = $2 AND delivered_at IS NULL`,
      [tenant.orgId, eventId],
    );
    return { state: waiting.rowCount === 1 ? ("busy" as const) : ("done" as const) };
  });
}

/** Ends the lease: delivered for good, or released so a retry can claim it again. */
export async function finishClaim(
  tenant: TenantContext,
  eventId: string,
  delivered: boolean,
): Promise<void> {
  await withTenantDatabase(tenant, (client) =>
    client.query(
      `UPDATE event_outbox
       SET claimed_until = NULL, delivered_at = CASE WHEN $3 THEN now() END
       WHERE org_id = $1 AND event_id = $2 AND delivered_at IS NULL`,
      [tenant.orgId, eventId, delivered],
    ),
  );
}
