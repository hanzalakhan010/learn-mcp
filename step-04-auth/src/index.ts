import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { getAuth } from "./auth";
import { identityFromEnv, resolveIdentity, type Identity } from "./identity";
import { consentPage, signInPage } from "./pages";
import { createServer } from "./server";

// Created once per isolate. It holds no request data: every request gets a new
// server from createServer() with the verified caller's identity.
const handler = createMcpHandler((ctx) => {
  const identity = ctx.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) {
    // The auth boundary refuses requests without an identity before they reach
    // the MCP handler, so this should never happen.
    throw new Error("MCP request reached the server without a verified identity");
  }
  return createServer(identity, notifyNotesChanged);
});

// A stateless Worker has no long-lived server to call. The handler's notifier
// publishes to clients that currently hold a subscriptions/listen stream on
// this isolate; with none open, the call is a no-op. Clients still see the new
// resource the next time they call resources/list.
function notifyNotesChanged(): void {
  handler.notify.resourcesChanged();
}

// One protected /mcp handler per origin: OAuth issuer and resource identifier
// come from the origin the request arrived on (localhost in dev, workers.dev
// in production).
const protectedMcpByOrigin = new Map<string, (request: Request) => Promise<Response>>();

function getProtectedMcpHandler(origin: string): (request: Request) => Promise<Response> {
  const cached = protectedMcpByOrigin.get(origin);
  if (cached) return cached;

  const auth = getAuth(origin);
  const resource = `${origin}/mcp`;

  const protectedHandler = requireMcpAuth(
    auth,
    async (request, claims) => {
      const identity = await resolveIdentity(identityFromEnv(), claims);

      if (!identity) {
        return new Response(
          JSON.stringify({
            error: "forbidden",
            error_description: "Your account is not a member of this company.",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }

      const authorization = request.headers.get("authorization") ?? "";
      const token = authorization.replace(/^Bearer\s+/i, "");

      return handler.fetch(request, {
        authInfo: {
          token,
          clientId: typeof claims.azp === "string" ? claims.azp : "",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
          extra: { identity },
        },
      });
    },
    { resource, requiredScopes: ["mcp:tools"] },
  );

  protectedMcpByOrigin.set(origin, protectedHandler);
  return protectedHandler;
}

function html(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;
    const auth = getAuth(origin);

    // Better Auth's own endpoints (sign-in, OAuth 2.1 under /oauth2/*) and the
    // discovery and protected-resource metadata documents.
    if (url.pathname.startsWith("/api/auth") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    if (url.pathname === "/sign-in" && request.method === "GET") {
      return html(signInPage());
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      return html(consentPage());
    }

    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      return getProtectedMcpHandler(origin)(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
