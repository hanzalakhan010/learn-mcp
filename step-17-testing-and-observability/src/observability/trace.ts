import { tracing } from "cloudflare:workers";
import type { TenantEnvelope } from "../tenant";
import { errorType, logEvent, withLogContext, type LogFields } from "./log";

/**
 * Runs work inside a named span, so it shows up in the request's trace. The
 * same rule as for logs applies to attributes: fixed words, IDs and numbers.
 */
export function traced<T>(
  name: string,
  attributes: LogFields,
  work: (setAttribute: (key: string, value: string | number | boolean) => void) => Promise<T>,
): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work((key, value) => span.setAttribute(key, value));
    } catch (error) {
      // Not recordException: that would store the message, which can hold customer data.
      span.setAttribute("error.type", errorType(error).error);
      throw error;
    }
  });
}

export type JobOutcome = "ok" | "refused" | "retry" | "dropped" | "error";

/**
 * One piece of background work: a span and one log line. It has its own trace,
 * so the request ID in the envelope is what links it to the call that started it.
 */
export function runJob(
  job: string,
  envelope: TenantEnvelope,
  work: () => Promise<JobOutcome>,
): Promise<void> {
  return withLogContext(envelope, () => runLogged(job, envelope, work));
}

async function runLogged(
  job: string,
  { orgId, userId, requestId }: TenantEnvelope,
  work: () => Promise<JobOutcome>,
): Promise<void> {
  const started = Date.now();
  let outcome: JobOutcome = "error";
  try {
    await traced(`job ${job}`, { orgId, requestId }, async (setAttribute) => {
      outcome = await work();
      setAttribute("outcome", outcome);
    });
  } finally {
    logEvent("job", { job, orgId, userId, requestId, outcome, durationMs: Date.now() - started });
  }
}
