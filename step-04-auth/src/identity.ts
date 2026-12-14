import { env } from "cloudflare:workers";

/** The verified caller, resolved from the OAuth access token on every request. */
export type Identity = {
  userId: string;
  orgId: string;
  role: "admin" | "member";
};

/** The user's company in D1: their personal company, or the first they joined. */
export async function findUserCompany(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT organizationId FROM "member" WHERE userId = ? ORDER BY createdAt ASC LIMIT 1')
    .bind(userId)
    .first<{ organizationId: string | null }>();

  return row?.organizationId ?? null;
}

/**
 * Turns verified access-token claims into the identity tools use.
 *
 * The company comes from the token's `org` claim. The role is read from the
 * membership row on every request, so a removed or demoted member loses access
 * on their next call rather than keeping the role they had at sign-in.
 * `owner` counts as an admin for company administration.
 */
export async function resolveIdentity(
  db: D1Database,
  claims: { sub?: unknown; org?: unknown },
): Promise<Identity | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims.org === "string" ? claims.org : null;
  if (!userId || !orgId) return null;

  const row = await db
    .prepare('SELECT role FROM "member" WHERE userId = ? AND organizationId = ? LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();

  if (!row) return null;

  const role: Identity["role"] = row.role === "admin" || row.role === "owner" ? "admin" : "member";
  return { userId, orgId, role };
}

export function identityFromEnv(): D1Database {
  return env.AUTH_DB;
}
