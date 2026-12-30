import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-transport";
import { TOOL_SCOPES } from "./security/scopes";

// /mcp itself needs mcp:read. Each tool names the scope it needs on top of that.
export const MCP_SCOPES = ["openid", "profile", "email", "offline_access", ...TOOL_SCOPES] as const;

export type AuthInstance = ReturnType<typeof createAuth>;

// One auth instance per origin. The Worker can serve localhost in dev and the
// workers.dev URL in production, and the OAuth issuer and resource identifier
// are derived from the origin the request arrived on.
const authByOrigin = new Map<string, AuthInstance>();

/**
 * An instance is kept only once it is ready. Better Auth sets itself up in the
 * background, and Workers drops that work if the request that started it ends
 * first: every later request would then wait for setup that never finishes.
 * Two first requests at the same time each build their own, which is harmless.
 */
export async function getAuth(origin: string): Promise<AuthInstance> {
  const cached = authByOrigin.get(origin);
  if (cached) return cached;

  const auth = createAuth(origin);
  await auth.$context;
  authByOrigin.set(origin, auth);
  return auth;
}

function createAuth(origin: string) {
  const resource = `${origin}/mcp`;

  return betterAuth({
    database: env.AUTH_DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: origin,
    trustedOrigins: [origin],
    // The only address header a caller cannot set: Cloudflare writes it.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    emailAndPassword: { enabled: true },
    // Session JWTs share the OAuth access tokens' signing key, so turn off the
    // JWT plugin's own /token route and set-auth-jwt header (OAuth Provider mode).
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization({
        organizationHooks: {
          afterCreateOrganization: async ({ organization: created }) => {
            const now = new Date().toISOString();
            await env.AUTH_DB.prepare(
              `INSERT INTO "tenantRegistry"
                 ("orgId", "tier", "databaseBinding", "createdAt", "updatedAt")
               VALUES (?, 'shared', 'shared', ?, ?)
               ON CONFLICT ("orgId") DO NOTHING`,
            )
              .bind(created.id, now, now)
              .run();
          },
        },
      }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, user, isContinuation }) => {
            const active =
              typeof session.activeOrganizationId === "string"
                ? session.activeOrganizationId
                : null;
            if (!isContinuation) return true;
            if (!active) return true;
            const membership = await env.AUTH_DB.prepare(
              'SELECT 1 AS present FROM "member" WHERE userId = ? AND organizationId = ?',
            )
              .bind(user.id, active)
              .first<{ present: number }>();
            // A continuation without a valid selection must return to the
            // picker instead of trusting the client's `postLogin: true`.
            return !membership;
          },
          consentReferenceId: async ({ session, user }) => {
            const active =
              typeof session.activeOrganizationId === "string"
                ? session.activeOrganizationId
                : null;
            if (!active) return undefined;
            const membership = await env.AUTH_DB.prepare(
              'SELECT 1 AS present FROM "member" WHERE userId = ? AND organizationId = ?',
            )
              .bind(user.id, active)
              .first<{ present: number }>();
            return membership ? active : undefined;
          },
        },
        resource,
        scopes: [...MCP_SCOPES],
        extensions: [
          {
            claims: {
              // Put the user's company in the access token so tools can read it
              // from the verified token rather than from a tool argument.
              accessToken: async ({ user, referenceId }) => {
                if (!user || !referenceId) return {};
                const membership = await env.AUTH_DB.prepare(
                  'SELECT 1 AS present FROM "member" WHERE userId = ? AND organizationId = ?',
                )
                  .bind(user.id, referenceId)
                  .first<{ present: number }>();
                return membership ? { org: referenceId } : {};
              },
            },
          },
        ],
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Every user belongs to a company from their first sign-in. Create
            // a personal one; they join other companies later through the
            // organization plugin. The cache already holds this instance by
            // the time a user is created.
            await (await getAuth(origin)).api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },
  });
}
