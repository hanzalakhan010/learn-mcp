import type { Client } from "@modelcontextprotocol/client";

type Call = { name: string; arguments: Record<string, unknown> };

/** What a client without forms does once its user says yes: sends the token back. */
export async function callConfirmed(client: Client, call: Call) {
  const first = await client.callTool(call);
  const asked = first.structuredContent as { status?: string; confirmationToken?: string } | undefined;
  if (asked?.status !== "confirmation_required") return first;
  return client.callTool({
    ...call,
    arguments: { ...call.arguments, confirmationToken: asked.confirmationToken },
  });
}
