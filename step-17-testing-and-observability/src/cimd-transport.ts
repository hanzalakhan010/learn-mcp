import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Redirect statuses a CIMD transport must refuse. Better Auth revalidates a
// cached metadata document with If-None-Match, and the server answers 304 Not
// Modified, so 304 is allowed through while every real redirect is refused.
const REFUSED_REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Builds the metadata-resource fetch transport Better Auth's CIMD plugin needs
 * on Cloudflare Workers.
 *
 * Cloudflare's runtime does not expose DNS resolution or peer addresses, so
 * this cannot pin the resolved address the way the Node transport does. It
 * enforces the parts a Worker can check: HTTPS only, no redirects followed,
 * and the caller's method, headers and abort signal are honored.
 *
 * `fetchImpl` is injectable so tests can exercise the redirect rules without
 * real network calls.
 */
export function createClientMetadataTransport(
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (input, init) =>
    globalThis.fetch(input, init),
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const target = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);

    if (target.protocol !== "https:") {
      throw new Error(`CIMD transport only fetches HTTPS metadata URLs, got ${target.protocol}`);
    }

    const response = await fetchImpl(input, { ...init, redirect: "manual" });
    const status = response.status;

    if (REFUSED_REDIRECTS.has(status) || (status >= 300 && status < 400 && status !== 304)) {
      // Release the body before throwing so the Worker does not hold a stream.
      await response.body?.cancel().catch(() => {});
      throw new Error(`CIMD transport refused a redirect (HTTP ${status}) from ${target.origin}`);
    }

    return response;
  };
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = createClientMetadataTransport();
