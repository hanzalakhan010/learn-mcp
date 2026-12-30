import { env } from "cloudflare:workers";
import {
  EventsError,
  EventsExtension,
  type WebhookRedelivery,
  type WebhookSubscriptionRecord,
  type WebhookSubscriptionStore,
} from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { resolveTenant, tenantEnvelope, tenantKey, tenantObjectName, type TenantEnvelope } from "../tenant";
import { getCompanyEvents, MAX_SUBSCRIPTIONS_PER_USER, type StoredSubscription } from "./company-events";
import { EVENT_DESCRIPTIONS, orderCreatedPayload, thresholdReachedPayload } from "./definitions";
import { sendWebhook } from "./webhook-sender";
import { logError } from "../observability/log";
import { traced } from "../observability/trace";

const SUBSCRIPTION_TTL_MS = 24 * 60 * 60 * 1_000;

/** One failed webhook, waiting in the queue for its next attempt. */
export type RedeliverMessage = TenantEnvelope & {
  kind: "redeliver";
  redelivery: WebhookRedelivery;
};

/**
 * The SDK's subscription store, bound to one company. It can only reach that
 * company's Durable Object, and it never returns a subscription whose owner has
 * left: membership is read again on every send, not remembered from sign-up.
 */
function companyStore(orgId: string, onListFailure: () => void): WebhookSubscriptionStore {
  const company = getCompanyEvents(orgId);

  function toRecord({ argumentsJson, ...rest }: StoredSubscription): WebhookSubscriptionRecord {
    return { ...rest, arguments: JSON.parse(argumentsJson) as Record<string, unknown> };
  }

  async function onlyIfMember(record: StoredSubscription): Promise<boolean> {
    const prefix = `${tenantKey({ orgId }, "user")}:`;
    const userId = record.principal.startsWith(prefix) ? record.principal.slice(prefix.length) : "";
    if (userId && (await resolveTenant(env.AUTH_DB, { sub: userId, org: orgId }))) return true;
    await company.deleteSubscription(record.id);
    return false;
  }

  return {
    async get(id) {
      const record = await company.getSubscription(id);
      return record && (await onlyIfMember(record)) ? toRecord(record) : undefined;
    },
    async put({ arguments: args, ...rest }) {
      if (!(await company.putSubscription({ ...rest, argumentsJson: JSON.stringify(args) }))) {
        throw new EventsError(
          "resourceExhausted",
          `At most ${MAX_SUBSCRIPTIONS_PER_USER} subscriptions are allowed. Unsubscribe from one first.`,
          { limit: "principalSubscriptions" },
        );
      }
    },
    async delete(id) {
      return company.deleteSubscription(id);
    },
    async *listByName(name) {
      try {
        for (const record of await company.listSubscriptions(name)) {
          if (await onlyIfMember(record)) yield toRecord(record);
        }
      } catch (error) {
        onListFailure();
        throw error;
      }
    },
  };
}

/**
 * Builds the MCP Events extension for one company and one request. Nothing is
 * shared between requests: subscriptions live in the company's Durable Object
 * and waiting retries live in the queue.
 *
 * Only webhook delivery is on. Poll and push keep their place in memory, which
 * a stateless Worker cannot do; list_recent_events covers those clients.
 */
export function createEvents(caller: { orgId: string; userId: string }, requestId: string) {
  let listFailed = false;
  const extension = new EventsExtension({
    webhookTtlMs: SUBSCRIPTION_TTL_MS,
    webhookSender: sendWebhook,
    webhookStore: companyStore(caller.orgId, () => {
      listFailed = true;
    }),
    getPrincipal: () => tenantObjectName(caller),
    webhookRetryQueue: async (redelivery) => {
      await traced("queue send", { queue: "events", orgId: caller.orgId, requestId }, () =>
        env.EVENTS.send(
          { ...tenantEnvelope(caller, requestId), kind: "redeliver", redelivery } satisfies RedeliverMessage,
          { delaySeconds: Math.ceil(redelivery.delayMs / 1_000) },
        ),
      );
    },
    // The SDK's message can name a subscriber's URL, so log only the error type.
    onerror: (error) => logError("event_delivery_problem", error),
  });

  const shared = {
    emitOnly: true as const,
    replay: false,
    inputSchema: z.object({}).strict(),
    delivery: { poll: false as const, push: false as const },
  };
  const orderCreated = extension.registerEvent("order.created", {
    ...shared,
    description: EVENT_DESCRIPTIONS["order.created"],
    payloadSchema: orderCreatedPayload,
  });
  const thresholdReached = extension.registerEvent("sales.threshold_reached", {
    ...shared,
    description: EVENT_DESCRIPTIONS["sales.threshold_reached"],
    payloadSchema: thresholdReachedPayload,
  });

  return {
    extension,
    orderCreated,
    thresholdReached,
    /** The SDK reports a store failure without rejecting, so the consumer has to ask. */
    subscriberListFailed: () => listFailed,
  };
}
