import { spawnSync } from "node:child_process";
import { Client as Database } from "pg";
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from "@modelcontextprotocol/client";

/** Shared by the live checks: signs up a throwaway user and connects to the deployed server. */
export const origin =
  process.env.SMOKE_ORIGIN ?? "https://learn-mcp-step-17.pythondeveloper360.workers.dev";
export const mcpUrl = `${origin}/mcp`;

export type TestUser = { token: string; orgId: string };

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("origin")) headers.set("origin", origin);
  return fetch(path.startsWith("http") ? path : `${origin}${path}`, { ...init, headers });
}

/** The same OAuth flow a real client runs: sign up, register, choose a company, consent, get a token. */
export async function signUpTestUser(
  name = "Step 17 smoke test",
  /** The scopes left ticked at consent. Everything, if not given. */
  consentScope?: string,
): Promise<TestUser> {
  const email = `step-17-smoke-${crypto.randomUUID()}@example.com`;
  const signUp = await request("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: `Smoke-${crypto.randomUUID()}`,
      name,
    }),
  });
  if (!signUp.ok) throw new Error(`Production sign-up failed with ${signUp.status}.`);
  const cookie = signUp.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  if (!cookie) throw new Error("Production sign-up returned no session cookie.");

  const redirectUri = "http://localhost/step-17-smoke-callback";
  const createClient = await request("/api/auth/oauth2/create-client", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      client_name: "Step 17 production smoke test",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  if (!createClient.ok) throw new Error(`Client registration failed with ${createClient.status}.`);
  const { client_id: clientId } = (await createClient.json()) as { client_id?: string };
  if (!clientId) throw new Error("Client registration returned no client ID.");

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(digest));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email offline_access mcp:read mcp:write mcp:admin",
    state: crypto.randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: mcpUrl,
  });
  const authorize = await request(`/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
  });
  let authorizeLocation = authorize.headers.get("location");
  if (!authorizeLocation) {
    const body = (await authorize.json()) as { url?: string };
    authorizeLocation = body.url ?? null;
  }
  if (!authorizeLocation) throw new Error(`Authorization returned no redirect (${authorize.status}).`);
  let next = new URL(authorizeLocation, origin);

  if (next.pathname === "/select-company") {
    const companies = await request("/companies", { headers: { cookie } });
    const companiesBody = (await companies.json()) as {
      companies?: Array<{ id: string }>;
    };
    const organizationId = companiesBody.companies?.[0]?.id;
    if (!companies.ok || !organizationId) {
      throw new Error("Production company picker returned no selectable company.");
    }
    const selected = await request("/select-company", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId }),
    });
    if (!selected.ok) throw new Error("Production company selection failed.");
    const continued = await request("/api/auth/oauth2/continue", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        postLogin: true,
        oauth_query: next.search.slice(1),
      }),
    });
    const continuedBody = (await continued.json()) as { url?: string };
    if (!continued.ok || !continuedBody.url) {
      throw new Error("Production company selection could not continue OAuth.");
    }
    next = new URL(continuedBody.url, origin);
  }

  if (next.pathname === "/consent") {
    const consent = await request("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ accept: true, scope: consentScope, oauth_query: next.search.slice(1) }),
    });
    const body = (await consent.json()) as { url?: string };
    if (!consent.ok || !body.url) throw new Error("OAuth consent failed.");
    next = new URL(body.url, origin);
  }

  const code = next.searchParams.get("code");
  if (!code) throw new Error("Authorization returned no code.");
  const tokenResponse = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: mcpUrl,
    }),
  });
  if (!tokenResponse.ok) throw new Error(`Token exchange failed with ${tokenResponse.status}.`);
  const { access_token: token } = (await tokenResponse.json()) as { access_token?: string };
  if (!token) throw new Error("Token exchange returned no access token.");

  const encodedPayload = token.split(".")[1];
  if (!encodedPayload) throw new Error("Access token has no payload.");
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as {
    org?: unknown;
  };
  if (typeof payload.org !== "string") throw new Error("Access token has no organization claim.");
  return { token, orgId: payload.org };
}

/** Copies the demo catalog and orders into the test user's own company. */
export function seedCompany(orgId: string): void {
  const seeded = spawnSync(process.execPath, ["--import", "tsx", "scripts/seed-demo.ts"], {
    env: { ...process.env, SEED_ORG_ID: orgId },
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (seeded.status !== 0) throw new Error("Seeding the test company failed.");
}

/** Renames a test company's customers, as if an outsider had typed the text into a sign-up form. */
export async function renameCustomers(orgId: string, name: string, customerId?: string): Promise<void> {
  const database = new Database({
    connectionString: process.env.SEED_DATABASE_URL ?? process.env.SHARED_MIGRATION_DATABASE_URL,
  });
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await database.query(
      "UPDATE customers SET name = $2 WHERE org_id = $1 AND ($3::text IS NULL OR customer_id = $3)",
      [orgId, name, customerId ?? null],
    );
    await database.query("COMMIT");
  } finally {
    await database.end();
  }
}

export async function connectAs(
  user: TestUser,
  name: string,
  extensions?: ClientOptions["extensions"],
): Promise<Client> {
  const client = new Client(
    { name, version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, ...(extensions ? { extensions } : {}) },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcpUrl), {
      fetch: (input, init) => {
        const outgoing = new Request(input, init);
        outgoing.headers.set("authorization", `Bearer ${user.token}`);
        return fetch(outgoing);
      },
    }),
  );
  return client;
}

/** Calls a tool and fails loudly, so a check never continues past a refused call. */
export async function mustCall(client: Client, name: string, args: Record<string, unknown> = {}) {
  let result = await client.callTool({ name, arguments: args });
  // These scripts act as the user, so they answer a confirmation with yes.
  const asked = result.structuredContent as { status?: string; confirmationToken?: string } | undefined;
  if (asked?.status === "confirmation_required") {
    result = await client.callTool({ name, arguments: { ...args, confirmationToken: asked.confirmationToken } });
  }
  if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.content)}`);
  return result.structuredContent as Record<string, any>; // any: each check reads its own fields
}
