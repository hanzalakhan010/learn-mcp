import { exports } from "cloudflare:workers";

// Any localhost host is accepted by the handler's local DNS-rebinding check.
export const ORIGIN = "http://localhost:8787";
export const MCP_URL = `${ORIGIN}/mcp`;

/** Sends a request through the real Worker entry point with a valid Host header. */
export async function workerFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = path.startsWith("http") ? path : `${ORIGIN}${path}`;
  const request = new Request(url, init);
  request.headers.set("Host", new URL(request.url).host);
  if (!request.headers.has("Origin")) request.headers.set("Origin", ORIGIN);
  return exports.default!.fetch(request);
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makePkce(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64url(bytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

async function cookieFrom(response: Response): Promise<string> {
  const cookies = response.headers.getSetCookie().map((value) => value.split(";")[0]).filter(Boolean);
  if (cookies.length === 0) throw new Error("sign-up returned no session cookie");
  return cookies.join("; ");
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await workerFetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "test-password-1234", name }),
  });
  if (!response.ok) {
    throw new Error(`sign-up failed: ${response.status} ${await response.text()}`);
  }
  return cookieFrom(response);
}

async function createTestClient(cookie: string): Promise<string> {
  const response = await workerFetch("/api/auth/oauth2/create-client", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [`${ORIGIN}/callback`],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`create-client failed: ${response.status} ${text}`);
  const body = JSON.parse(text) as { client_id?: string };
  if (!body.client_id) throw new Error(`create-client returned no client_id: ${text}`);
  return body.client_id;
}

/**
 * Creates a user, signs in, and completes the real OAuth authorization-code
 * flow (PKCE + consent) to return an access token for /mcp.
 */
export async function getAccessTokenForNewUser(
  name: string,
  scope = "openid profile email offline_access mcp:read mcp:write mcp:admin",
  /** The scopes left ticked on the consent page. Everything asked for, if not given. */
  consentScope?: string,
): Promise<string> {
  const email = `${crypto.randomUUID()}@example.com`;
  const cookie = await signUp(email, name);
  const clientId = await createTestClient(cookie);
  const redirectUri = `${ORIGIN}/callback`;
  const resource = MCP_URL;
  const pkce = await makePkce();

  const authorize = await workerFetch(
    "/api/auth/oauth2/authorize?" +
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope,
        state: crypto.randomUUID(),
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        resource,
      }).toString(),
    { headers: { cookie }, redirect: "manual" },
  );

  const location = authorize.headers.get("location");
  if (!location) {
    throw new Error(`authorize returned no redirect: ${authorize.status} ${await authorize.text()}`);
  }
  let next = new URL(location, ORIGIN);

  if (next.pathname === "/select-company") {
    const companiesResponse = await workerFetch("/companies", {
      headers: { cookie },
    });
    const companiesBody = (await companiesResponse.json()) as {
      companies?: Array<{ id: string }>;
    };
    const organizationId = companiesBody.companies?.[0]?.id;
    if (!companiesResponse.ok || !organizationId) {
      throw new Error("company picker returned no selectable company");
    }
    const selected = await workerFetch("/select-company", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId }),
    });
    if (!selected.ok) {
      throw new Error(`company selection failed: ${selected.status} ${await selected.text()}`);
    }
    const continued = await workerFetch("/api/auth/oauth2/continue", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        postLogin: true,
        oauth_query: next.search.slice(1),
      }),
    });
    const continuedBody = (await continued.json()) as {
      url?: string;
      error_description?: string;
    };
    if (!continued.ok || !continuedBody.url) {
      throw new Error(
        `company continuation failed: ${continued.status} ${JSON.stringify(continuedBody)}`,
      );
    }
    next = new URL(continuedBody.url, ORIGIN);
  }

  if (next.pathname === "/consent") {
    const consent = await workerFetch("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ accept: true, scope: consentScope, oauth_query: next.search.slice(1) }),
    });
    const body = (await consent.json()) as { url?: string; error_description?: string };
    if (!consent.ok || !body.url) {
      throw new Error(`consent failed: ${consent.status} ${JSON.stringify(body)}`);
    }
    next = new URL(body.url, ORIGIN);
  }

  const code = next.searchParams.get("code");
  if (!code) throw new Error(`no authorization code in redirect: ${next.toString()}`);

  const token = await workerFetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.verifier,
      resource,
    }).toString(),
  });
  const tokenText = await token.text();
  if (!token.ok) throw new Error(`token request failed: ${token.status} ${tokenText}`);
  const body = JSON.parse(tokenText) as { access_token?: string };
  if (!body.access_token) throw new Error(`token response had no access_token: ${tokenText}`);
  return body.access_token;
}
