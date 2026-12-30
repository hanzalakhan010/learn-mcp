import { env } from "cloudflare:workers";
import { resolveCompanyRouting, type TenantContext } from "../tenant";
import { orderCreatedPayload, thresholdReachedPayload } from "./definitions";
import { createEvents, type RedeliverMessage } from "./extension";
import { claimEvent, finishClaim, type OutboxRow, type PublishMessage } from "./outbox";
import { logError, logProblem } from "../observability/log";
import { runJob, type JobOutcome } from "../observability/trace";

export type EventMessageBody = PublishMessage | RedeliverMessage;

const BUSY_RETRY_SECONDS = 130; // just past the two-minute lease

async function emit(message: PublishMessage, row: OutboxRow): Promise<void> {
  const events = createEvents(message, message.requestId);
  // The event ID is the outbox row's, so a receiver that sees it twice can drop the copy.
  const base = { eventId: row.event_id, timestamp: row.created_at.toISOString() };
  if (row.name === "order.created") {
    await events.orderCreated.emit({ ...base, data: orderCreatedPayload.parse(row.payload) });
  } else {
    await events.thresholdReached.emit({ ...base, data: thresholdReachedPayload.parse(row.payload) });
  }
  // Wait for every send to be answered or handed to the retry queue.
  await events.extension.settled({ signal: AbortSignal.timeout(90_000) });
  if (events.subscriberListFailed()) throw new Error("The subscriber list could not be read.");
}

/**
 * Delivers events. The company in the envelope is looked up again before any
 * data is read, and each subscriber's membership is checked just before a send
 * (see companyStore). Whoever caused the event does not matter here: the order
 * is already a fact, and nothing is done in their name.
 */
export async function handleEvents(batch: MessageBatch<EventMessageBody>): Promise<void> {
  for (const message of batch.messages) {
    await runJob(`event_${message.body.kind}`, message.body, () => handleEvent(message));
  }
}

async function handleEvent(message: Message<EventMessageBody>): Promise<JobOutcome> {
  const body = message.body;
  try {
    const routing = await resolveCompanyRouting(env.AUTH_DB, body.orgId);
    if (!routing) {
      // Its company is gone, so there is nobody left to tell.
      message.ack();
      return "dropped";
    }

    if (body.kind === "redeliver") {
      const { extension } = createEvents(body, body.requestId);
      await extension.redeliver(body.redelivery);
      message.ack();
      return "ok";
    }

    const tenant: TenantContext = { orgId: body.orgId, userId: body.userId, role: "member", ...routing };
    const claim = await claimEvent(tenant, body.eventId);
    if (claim.state === "done") {
      message.ack();
      return "ok";
    }
    if (claim.state === "busy") {
      message.retry({ delaySeconds: BUSY_RETRY_SECONDS });
      return "retry";
    }
    try {
      await emit(body, claim.row);
    } catch (error) {
      await finishClaim(tenant, body.eventId, false);
      throw error;
    }
    await finishClaim(tenant, body.eventId, true);
    message.ack();
    return "ok";
  } catch (error) {
    logError("event_failed", error);
    message.retry();
    return "retry";
  }
}

/** Out of retries. The event is still in the outbox, so list_recent_events shows it. */
export async function handleEventsDeadLetter(batch: MessageBatch<EventMessageBody>): Promise<void> {
  for (const message of batch.messages) {
    const { kind, orgId, requestId } = message.body;
    logProblem("event_undelivered", { kind, orgId, requestId });
    message.ack();
  }
}
