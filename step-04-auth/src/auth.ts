import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-transport";
import { findUserCompany } from "./identity";

// Scopes this MCP server asks for. `mcp:tools` is the scope /mcp requires.
export const MCP_SCOPES = ["openid", "profile", "email", "offline_access", "mcp:tools"] as const;

export type AuthInstance = ReturnType<typeof createAuth>;

// One auth instance per origin. The Worker can serve localhost in dev and the
// workers.dev URL in production, and the OAuth issuer and resource identifier
// are derived from the origin the request arrived on.
const authByOrigin = new Map<string, AuthInstance>();

export function getAuth(origin: string): AuthInstance {
  const cached = authByOrigin.get(origin);
  if (cached) return cached;

  const auth = createAuth(origin);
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
    emailAndPassword: { enabled: true },
    // Session JWTs share the OAuth access tokens' signing key, so turn off the
    // JWT plugin's own /token route and set-auth-jwt header (OAuth Provider mode).
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource,
        scopes: [...MCP_SCOPES],
        extensions: [
          {
            claims: {
              // Put the user's company in the access token so tools can read it
              // from the verified token rather than from a tool argument.
              accessToken: async ({ user }) => {
                if (!user) return {};
                const orgId = await findUserCompany(env.AUTH_DB, user.id);
                return orgId ? { org: orgId } : {};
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
            await getAuth(origin).api.createOrganization({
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
