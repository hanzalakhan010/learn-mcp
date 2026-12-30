/**
 * The only way this server logs an error. A database or network message can
 * quote a customer's data or a host name, so only the error's type and its
 * short code (for example Postgres "23505") are written.
 */
export function logError(where: string, error: unknown): void {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  console.error(
    JSON.stringify({
      message: where,
      error: typeof name === "string" ? name : "unknown",
      ...(typeof code === "string" && /^[\w-]{1,40}$/.test(code) ? { code } : {}),
    }),
  );
}
