export type TenantTier = "shared" | "enterprise";
export type DatabaseBinding = "shared" | "enterprise";
export type TenantRole = "admin" | "member";

export type TenantContext = {
  orgId: string;
  userId: string;
  role: TenantRole;
  tier: TenantTier;
  databaseBinding: DatabaseBinding;
};

export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};

type TokenClaims = { sub?: unknown; org?: unknown };

const DATABASE_BINDINGS = new Set<DatabaseBinding>(["shared", "enterprise"]);

/**
 * Resolves the token's fixed company against live membership and registry rows.
 * A removed member, demoted admin, or deleted tenant therefore changes the
 * result on the very next request.
 */
export async function resolveTenant(
  db: D1Database,
  claims: TokenClaims,
): Promise<TenantContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims.org === "string" ? claims.org : null;
  if (!userId || !orgId) return null;

  const row = await db
    .prepare(
      `SELECT m.role, t.tier, t.databaseBinding
       FROM "member" m
       JOIN "tenantRegistry" t ON t.orgId = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: string; databaseBinding: string }>();

  if (
    !row ||
    (row.tier !== "shared" && row.tier !== "enterprise") ||
    !DATABASE_BINDINGS.has(row.databaseBinding as DatabaseBinding)
  ) {
    return null;
  }

  return {
    orgId,
    userId,
    role: row.role === "owner" || row.role === "admin" ? "admin" : "member",
    tier: row.tier,
    databaseBinding: row.databaseBinding as DatabaseBinding,
  };
}

export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.some((part) => part.length === 0 || part.includes(":"))) {
    throw new Error("Tenant key parts must be non-empty and cannot contain ':'.");
  }
  return [`org:${ctx.orgId}`, ...parts].join(":");
}

export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
): string {
  return tenantKey(ctx, "user", ctx.userId);
}

export function tenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  requestId: string,
): TenantEnvelope {
  if (!requestId) throw new Error("A requestId is required.");
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

/**
 * Looks up a company's database routing alone, with no membership check.
 * Background work needs this to write a refusal to the right database even
 * after the user who started it has been removed, since the organization
 * itself (and its tier) still exists in the registry.
 */
export async function resolveCompanyRouting(
  db: D1Database,
  orgId: string,
): Promise<Pick<TenantContext, "tier" | "databaseBinding"> | null> {
  const row = await db
    .prepare(`SELECT tier, databaseBinding FROM "tenantRegistry" WHERE orgId = ? LIMIT 1`)
    .bind(orgId)
    .first<{ tier: string; databaseBinding: string }>();
  if (
    !row ||
    (row.tier !== "shared" && row.tier !== "enterprise") ||
    !DATABASE_BINDINGS.has(row.databaseBinding as DatabaseBinding)
  ) {
    return null;
  }
  return { tier: row.tier, databaseBinding: row.databaseBinding as DatabaseBinding };
}

export async function listUserCompanies(db: D1Database, userId: string) {
  const result = await db
    .prepare(
      `SELECT o.id, o.name, m.role, t.tier
       FROM "member" m
       JOIN "organization" o ON o.id = m.organizationId
       JOIN "tenantRegistry" t ON t.orgId = o.id
       WHERE m.userId = ?
       ORDER BY o.name, o.id`,
    )
    .bind(userId)
    .all<{ id: string; name: string; role: string; tier: TenantTier }>();
  return result.results;
}
