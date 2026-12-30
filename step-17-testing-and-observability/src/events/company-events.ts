import { DurableObject, env } from "cloudflare:workers";
import type { WebhookSubscriptionRecord } from "@modelcontextprotocol/server/ext/events";
import { resolveCompanyRouting, tenantKey } from "../tenant";
import { publishUnpublished } from "./outbox";

const SUBSCRIPTION_PREFIX = "subscription:";
const ORG_KEY = "orgId";
const LAST_ARMED_KEY = "lastArmedAt";
/** Arguments are kept as JSON text, because Durable Object calls need plain, fully typed values. */
export type StoredSubscription = Omit<WebhookSubscriptionRecord, "arguments"> & {
  argumentsJson: string;
};

export const SWEEP_DELAY_MS = 60_000;
export const MAX_SUBSCRIPTIONS_PER_USER = 20;

/**
 * One object per company. It holds every member's webhook subscriptions, so the
 * list an event is sent to can only ever contain that company, and an alarm
 * that publishes events whose first publish was lost.
 */
export class CompanyEvents extends DurableObject<Env> {
  async getSubscription(id: string): Promise<StoredSubscription | undefined> {
    return this.ctx.storage.get<StoredSubscription>(SUBSCRIPTION_PREFIX + id);
  }

  /** Returns false when this person already holds the most subscriptions allowed. */
  async putSubscription(record: StoredSubscription): Promise<boolean> {
    return this.ctx.storage.transaction(async (storage) => {
      const key = SUBSCRIPTION_PREFIX + record.id;
      if (!(await storage.get(key))) {
        const all = await storage.list<StoredSubscription>({ prefix: SUBSCRIPTION_PREFIX });
        const now = Date.now();
        let held = 0;
        for (const [otherKey, other] of all) {
          // Expired subscriptions are cleared here, so they cannot pile up.
          if (other.expiresAt <= now) await storage.delete(otherKey);
          else if (other.principal === record.principal) held += 1;
        }
        if (held >= MAX_SUBSCRIPTIONS_PER_USER) return false;
      }
      await storage.put(key, record);
      return true;
    });
  }

  async deleteSubscription(id: string): Promise<boolean> {
    return this.ctx.storage.delete(SUBSCRIPTION_PREFIX + id);
  }

  async listSubscriptions(name: string): Promise<StoredSubscription[]> {
    const all = await this.ctx.storage.list<StoredSubscription>({ prefix: SUBSCRIPTION_PREFIX });
    return [...all.values()].filter((record) => record.name === name);
  }

  async armSweep(orgId: string, now = Date.now()): Promise<void> {
    await this.ctx.storage.put({ [ORG_KEY]: orgId, [LAST_ARMED_KEY]: now });
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(now + SWEEP_DELAY_MS);
    }
  }

  async alarm(): Promise<void> {
    const orgId = await this.ctx.storage.get<string>(ORG_KEY);
    if (!orgId) return;
    const routing = await resolveCompanyRouting(this.env.AUTH_DB, orgId);
    if (!routing) return;
    // No person is behind this work: it only re-queues rows already committed.
    const found = await publishUnpublished({ orgId, userId: "service:events", role: "member", ...routing });

    // Look again if an order armed this while it was waiting (its transaction
    // may still be open), or if there was work left to do.
    const lastArmed = (await this.ctx.storage.get<number>(LAST_ARMED_KEY)) ?? 0;
    if (found > 0 || lastArmed + SWEEP_DELAY_MS > Date.now()) {
      await this.ctx.storage.setAlarm(Date.now() + SWEEP_DELAY_MS);
    }
  }
}

/** The company comes from the verified token or a re-checked envelope, never from tool input. */
export function getCompanyEvents(orgId: string): DurableObjectStub<CompanyEvents> {
  const id = env.COMPANY_EVENTS.idFromName(tenantKey({ orgId }, "events"));
  return env.COMPANY_EVENTS.get(id) as DurableObjectStub<CompanyEvents>;
}
