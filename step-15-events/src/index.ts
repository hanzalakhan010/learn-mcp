import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { env as workerEnv } from "cloudflare:workers";
import { getAuth } from "./auth";
import { resolveIdentity, type Identity } from "./identity";
import {
  acceptInvitationPage,
  consentPage,
  selectCompanyPage,
  signInPage,
} from "./pages";
import { createServer } from "./server";
import { listUserCompanies } from "./tenant";
import {
  handleOrderImports,
  handleOrderImportsDeadLetter,
  type ImportMessageBody,
} from "./imports/consumer";
import { handleEvents, handleEventsDeadLetter, type EventMessageBody } from "./events/consumer";

export { UserState } from "./user-state";
export { CompanyEvents } from "./events/company-events";
export { GenerateSalesReport } from "./reports/workflow";

// Created once per isolate. It holds no request data: every request gets a new
// server from createServer() with the verified caller's identity.
const handler = createMcpHandler((ctx) => {
  const identity = ctx.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) {
    // The auth boundary refuses requests without an identity before they reach
    // the MCP handler, so this should never happen.
    throw new Error("MCP request reached the server without a verified identity");
  }
  return createServer(identity, ctx.era);
});

// One protected /mcp handler per origin: OAuth issuer and resource identifier
// come from the origin the request arrived on (localhost in dev, workers.dev
// in production).
const protectedMcpByOrigin = new Map<string, (request: Request) => Promise<Response>>();

async function getProtectedMcpHandler(origin: string): Promise<(request: Request) => Promise<Response>> {
  const cached = protectedMcpByOrigin.get(origin);
  if (cached) return cached;

  const auth = await getAuth(origin);
  const resource = `${origin}/mcp`;

  const protectedHandler = requireMcpAuth(
    auth,
    async (request, claims) => {
      const identity = await resolveIdentity(workerEnv.AUTH_DB, claims);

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

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = url.origin;
    const auth = await getAuth(origin);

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

    if (url.pathname === "/select-company" && request.method === "GET") {
      return html(selectCompanyPage());
    }

    if (url.pathname === "/companies" && request.method === "GET") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return json({ error: "Sign in before selecting a company." }, 401);
      return json({ companies: await listUserCompanies(env.AUTH_DB, session.user.id) });
    }

    if (url.pathname === "/select-company" && request.method === "POST") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return json({ error: "Sign in before selecting a company." }, 401);
      const body = await request.json().catch(() => null) as
        | { organizationId?: unknown }
        | null;
      if (!body || typeof body.organizationId !== "string") {
        return json({ error: "A company selection is required." }, 400);
      }
      const membership = await env.AUTH_DB.prepare(
        'SELECT 1 AS present FROM "member" WHERE userId = ? AND organizationId = ?',
      )
        .bind(session.user.id, body.organizationId)
        .first<{ present: number }>();
      if (!membership) return json({ error: "You are not a member of that company." }, 403);
      await auth.api.setActiveOrganization({
        headers: request.headers,
        body: { organizationId: body.organizationId },
      });
      return json({ selected: true });
    }

    if (url.pathname === "/accept-invitation" && request.method === "GET") {
      return html(acceptInvitationPage());
    }

    if (url.pathname === "/accept-invitation" && request.method === "POST") {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) return json({ error: "Sign in before accepting an invitation." }, 401);
      if (!session.user.emailVerified) {
        return json({ error: "Verify your email address before accepting an invitation." }, 403);
      }
      const body = await request.json().catch(() => null) as
        | { invitationId?: unknown }
        | null;
      if (!body || typeof body.invitationId !== "string") {
        return json({ error: "An invitation ID is required." }, 400);
      }
      const invitation = await env.AUTH_DB.prepare(
        `SELECT id, organizationId, email, role
         FROM "invitation"
         WHERE id = ? AND status = 'pending' AND expiresAt > ?`,
      )
        .bind(body.invitationId, new Date().toISOString())
        .first<{ id: string; organizationId: string; email: string; role: string | null }>();
      if (!invitation) return json({ error: "Invitation is missing or expired." }, 404);
      if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) {
        return json({ error: "The signed-in verified email does not match this invitation." }, 403);
      }
      const role = invitation.role === "admin" ? "admin" : "member";
      const memberId = crypto.randomUUID();
      await env.AUTH_DB.batch([
        env.AUTH_DB.prepare(
          `INSERT INTO "member" (id, organizationId, userId, role, createdAt)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        ).bind(
          memberId,
          invitation.organizationId,
          session.user.id,
          role,
          new Date().toISOString(),
        ),
        env.AUTH_DB.prepare(
          `UPDATE "invitation" SET status = 'accepted'
           WHERE id = ? AND status = 'pending'`,
        ).bind(invitation.id),
      ]);
      return json({
        message:
          "Invitation accepted. Disconnect and reconnect the MCP server to select this company.",
      });
    }

    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      return (await getProtectedMcpHandler(origin))(request);
    }

    return new Response("Not found", { status: 404 });
  },

  async queue(batch: MessageBatch<unknown>): Promise<void> {
    if (batch.queue.includes("-events")) {
      const events = batch as MessageBatch<EventMessageBody>;
      if (batch.queue.endsWith("-dlq")) await handleEventsDeadLetter(events);
      else await handleEvents(events);
      return;
    }
    // Both import triggers share this one handler; cf's ExportedHandler type can't
    // express a per-queue body type, so the body is cast to the one shape
    // every producer in this Worker sends.
    const typed = batch as MessageBatch<ImportMessageBody>;
    if (batch.queue.endsWith("-dlq")) {
      await handleOrderImportsDeadLetter(typed);
    } else {
      await handleOrderImports(typed);
    }
  },
} satisfies ExportedHandler<Env>;
