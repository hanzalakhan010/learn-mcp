import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { env as workerEnv, waitUntil } from "cloudflare:workers";
import { getAuth } from "./auth";
import { recordAudit } from "./security/audit";
import {
  htmlPage as html,
  isSameOrigin,
  jsonResponse as json,
  limitBody,
  requestLimitResponse,
  signInLimited,
} from "./security/http";
import { READ_SCOPE, TOOL_SCOPES } from "./security/scopes";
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
export { SignInAttempts } from "./security/sign-in-attempts";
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
        return json(
          { error: "forbidden", error_description: "Your account is not a member of this company." },
          403,
        );
      }
      const limited = await requestLimitResponse(identity);
      if (limited) return limited;

      const response = await handler.fetch(request, {
        authInfo: {
          // The token's work is done once it is verified. Tools never get it, so
          // none can log it, return it or pass it on to another service.
          token: "",
          resource: new URL(resource),
          clientId: typeof claims.azp === "string" ? claims.azp : "",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
          extra: { identity },
        },
      });
      if (response.status === 403) {
        // The SDK refused a missing scope before the tool ran, so the tool's own
        // audit never saw the call.
        waitUntil(
          recordAudit(identity, {
            actor: identity.userId,
            action: "scope_check",
            outcome: "refused",
            requestId: crypto.randomUUID(),
          }),
        );
      }
      return response;
    },
    // Reading is the least a connection needs. The 401 names every scope, so a
    // client can ask for all of them and the user can untick some at consent.
    { resource, requiredScopes: [READ_SCOPE], challengeScopes: [...TOOL_SCOPES] },
  );

  protectedMcpByOrigin.set(origin, protectedHandler);
  return protectedHandler;
}

export default {
  async fetch(incoming: Request, env: Env): Promise<Response> {
    const url = new URL(incoming.url);
    const origin = url.origin;
    if (await signInLimited(incoming, url.pathname)) {
      return json({ message: "Too many attempts. Wait a minute and try again." }, 429, { "retry-after": "60" });
    }
    const request = await limitBody(incoming);
    if (!request) return json({ error: "The request is larger than 1 MB." }, 413);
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
      if (!isSameOrigin(request, origin)) return json({ error: "Open this page from Stockroom." }, 403);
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
      if (!isSameOrigin(request, origin)) return json({ error: "Open this page from Stockroom." }, 403);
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
