import type { WebhookSender } from "@modelcontextprotocol/server/ext/events";

const TIMEOUT_MS = 5_000;
const MAX_ANSWER_BYTES = 64 * 1024;
const DNS_URL = "https://cloudflare-dns.com/dns-query";
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".test", ".onion"];

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local and cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/**
 * Only ordinary global unicast (2000::/3) passes. Ranges inside it that wrap
 * an IPv4 address or are set aside for documentation are refused as well.
 */
function isPublicIpv6(address: string): boolean {
  const groups = address.toLowerCase().split(":");
  const first = Number.parseInt(groups[0] || "0", 16);
  const second = Number.parseInt(groups[1] || "0", 16);
  if (!(first >= 0x2000 && first <= 0x3fff)) return false;
  if (first === 0x2002) return false; // 6to4
  if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false; // Teredo, documentation
  if (first === 0x3fff) return false; // documentation
  return true;
}

export function isPublicAddress(address: string): boolean {
  return address.includes(":") ? isPublicIpv6(address) : isPublicIpv4(address);
}

/** True for an https URL on the normal port whose host is a public-looking name. */
export function isAllowedWebhookUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // An IP address, however it is written, or a one-word name is never a real receiver.
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || !host.includes(".")) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

async function resolveHost(host: string, signal: AbortSignal): Promise<string[]> {
  const answers = await Promise.all(
    [["A", 1], ["AAAA", 28]].map(async ([type, code]) => {
      const response = await fetch(`${DNS_URL}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal,
      });
      if (!response.ok) throw new Error("DNS lookup failed.");
      const body = (await response.json()) as { Answer?: Array<{ type: number; data: string }> };
      return (body.Answer ?? []).filter((answer) => answer.type === code).map((answer) => answer.data);
    }),
  );
  return answers.flat();
}

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      return text;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * Sends one webhook. The URL came from a client, so it is checked on every send
 * rather than trusted: https only, a host that resolves only to public
 * addresses, and no redirects followed.
 *
 * What this cannot do: fetch() looks the name up again, so a host could change
 * its answer between our check and the request.
 */
export const sendWebhook: WebhookSender = async ({ url, headers, body, signal }) => {
  if (!isAllowedWebhookUrl(url)) return { error: "connection_refused" };
  const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    const addresses = await resolveHost(new URL(url).hostname, limit);
    if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
      return { error: "connection_refused" };
    }
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers },
      body,
      redirect: "manual",
      signal: limit,
    });
    return { status: response.status, body: await readLimited(response) };
  } catch {
    return { error: limit.aborted ? "timeout" : "connection_refused" };
  }
};
