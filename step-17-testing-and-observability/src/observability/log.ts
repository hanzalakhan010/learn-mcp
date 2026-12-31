import { AsyncLocalStorage } from "node:async_hooks";

/** Fixed words, IDs and numbers. Never pass a name, an address, an argument or a message here. */
export type LogFields = Record<string, string | number | boolean | undefined>;

const SHORT_CODE = /^[\w-]{1,40}$/;

type LogContext = { requestId: string; orgId: string; failure?: ReturnType<typeof errorType> };

/**
 * Follows one request or job through every function it calls, so a line written
 * deep in the database code still says which request it belongs to.
 */
const context = new AsyncLocalStorage<LogContext>();

export function withLogContext<T>(ids: { requestId: string; orgId: string }, work: () => T): T {
  return context.run({ requestId: ids.requestId, orgId: ids.orgId }, work);
}

/** The last error logged in this request. Tools turn errors into polite text, so the result alone cannot say. */
export function lastFailure(): ReturnType<typeof errorType> | undefined {
  return context.getStore()?.failure;
}

/** One line of JSON, so Workers Logs can filter and count by field. */
export function logEvent(message: string, fields: LogFields): void {
  console.log(JSON.stringify({ message, ...fields }));
}

/** For events that need a person to look: the same line, at error level. */
export function logProblem(message: string, fields: LogFields = {}): void {
  const { requestId, orgId } = context.getStore() ?? {};
  console.error(JSON.stringify({ message, requestId, orgId, ...fields }));
}

/**
 * A database or network message can quote a customer's data or a host name, so
 * only an error's type and its short code (for example Postgres "23505") leave here.
 */
export function errorType(error: unknown): { error: string; code?: string } {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return {
    error: typeof name === "string" && SHORT_CODE.test(name) ? name : "unknown",
    ...(typeof code === "string" && SHORT_CODE.test(code) ? { code } : {}),
  };
}

export function logError(where: string, error: unknown): void {
  const failure = errorType(error);
  const store = context.getStore();
  if (store) store.failure = failure;
  logProblem(where, failure);
}
