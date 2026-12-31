import type { Identity } from "../identity";
import { getUserState } from "../user-state";
import { getSignInAttempts } from "./sign-in-attempts";

/** The largest valid request is a 256 KB CSV import inside JSON. */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Serves one of our own HTML pages. The nonce lets only the page's own script
 * run, and frame-ancestors stops another site from showing the consent page
 * under a disguise and collecting the click.
 */
export function htmlPage(body: string): Response {
  const nonce = crypto.randomUUID();
  return new Response(body.replaceAll("<script>", `<script nonce="${nonce}">`), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

export function jsonResponse(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers },
  });
}

/** Reads the body up to the limit, whatever Content-Length claims. Null means it was too big. */
export async function limitBody(request: Request): Promise<Request | null> {
  if (!request.body) return request;
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: await new Blob(chunks as Uint8Array<ArrayBuffer>[]).arrayBuffer(),
    redirect: "manual",
  });
}

/** Our own form posts carry a session cookie, so they must come from our own pages. */
export function isSameOrigin(request: Request, origin: string): boolean {
  return request.headers.get("origin") === origin;
}

const SIGN_IN_PATHS = ["/api/auth/sign-in/", "/api/auth/sign-up/"];

/** Slows password guessing. Cloudflare sets cf-connecting-ip itself, so a caller cannot fake it. */
export async function signInLimited(request: Request, pathname: string): Promise<boolean> {
  if (request.method !== "POST" || !SIGN_IN_PATHS.some((path) => pathname.startsWith(path))) return false;
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return false; // Only in local development and tests: Cloudflare always sends it.
  return !(await getSignInAttempts(ip).allow());
}

/** One budget per user and company for everything on /mcp, so reads are limited too. */
export async function requestLimitResponse(identity: Identity): Promise<Response | null> {
  const result = await getUserState(identity).consumeRequest();
  if (result.allowed) return null;
  const seconds = Math.max(1, Math.ceil((Date.parse(result.retryAt) - Date.now()) / 1_000));
  return jsonResponse(
    { error: "rate_limited", error_description: `At most ${result.limit} requests a minute. Try again at ${result.retryAt}.` },
    429,
    { "retry-after": String(seconds) },
  );
}
