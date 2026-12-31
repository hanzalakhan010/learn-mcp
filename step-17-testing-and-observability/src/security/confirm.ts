import { env } from "cloudflare:workers";
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../identity";
import { getUserState } from "../user-state";
import { refused } from "./results";

export const CONFIRMATION_TTL_SECONDS = 300;

/** Added to the input of each tool that asks first. Used only by clients without forms. */
export const confirmationTokenInput = z
  .string()
  .max(1_024)
  .optional()
  .describe("Only the value this tool returned, and only after the user agreed. Never invent one.");

export const confirmationRequiredSchema = z.object({
  status: z.literal("confirmation_required"),
  action: z.string(),
  confirmationToken: z.string(),
  expiresInSeconds: z.number().int(),
});

const typedSchema = z.object({ typed: z.string().max(320) });

type Confirmation = {
  tool: string;
  /** The tool's arguments. Changing any of them voids the confirmation. */
  args: Record<string, unknown>;
  /** One sentence saying exactly what will happen. Quote other people's text in it. */
  action: string;
  /** What the user types into the form. */
  type: string;
  /** The state of the thing being changed. If it changes meanwhile, ask again. */
  version?: string;
  /** False for a tool only a widget calls: the click there is the user's answer. */
  form?: boolean;
};

type Gate =
  | { confirmed: true }
  | { confirmed: false; result: CallToolResult | InputRequiredResult };

/** Capabilities arrive with every request. An empty `elicitation` object means forms. */
function supportsForms(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const elicitation = (
    envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: Record<string, unknown> } | undefined
  )?.elicitation;
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

async function digest(args: Record<string, unknown>): Promise<string> {
  const { confirmationToken: _token, ...rest } = args;
  // Sorted keys at every level, so the same arguments always give the same digest.
  const text = JSON.stringify(rest, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Asks the user before an action that destroys something or cannot be undone.
 * Call it after the role check, and act only when `confirmed` is true.
 *
 * The server keeps nothing between the two calls. It hands the client a sealed
 * state and checks it when it comes back. The SDK's codec signs it, checks its
 * age and compares in constant time, but it only ties the state to what `bind`
 * returns, so everything that must not change is in `binding`.
 */
export async function confirmAction(
  ctx: ServerContext,
  identity: Identity,
  { tool, args, action, type, version = "", form = true }: Confirmation,
): Promise<Gate> {
  const useForm = form && supportsForms(ctx);
  const binding = JSON.stringify([
    // Without this, a state from the form path could skip the typing step.
    useForm ? "form" : "token",
    identity.orgId,
    identity.userId,
    tool,
    await digest(args),
    version,
  ]);
  const codec = createRequestStateCodec<{ id: string }>({
    key: env.CONFIRMATION_SECRET,
    ttlSeconds: CONFIRMATION_TTL_SECONDS,
    bind: () => binding,
  });

  async function ask(): Promise<Gate> {
    const sealed = await codec.mint({ id: crypto.randomUUID() }, ctx);
    if (useForm) {
      return {
        confirmed: false,
        result: inputRequired({
          requestState: sealed,
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `${action}\n\nTo confirm, type: ${type}`,
              requestedSchema: {
                type: "object",
                properties: { typed: { type: "string", title: `Type ${type} to confirm`, maxLength: 320 } },
                required: ["typed"],
              },
            }),
          },
        }),
      };
    }
    return {
      confirmed: false,
      result: {
        content: [{
          type: "text",
          text: `Nothing has been done yet. ${action}\nTell the user exactly this and ask if they agree. Only if they say yes, call ${tool} again with the same arguments plus this confirmationToken (works once, for ${CONFIRMATION_TTL_SECONDS / 60} minutes): ${sealed}`,
        }],
        structuredContent: {
          status: "confirmation_required",
          action,
          confirmationToken: sealed,
          expiresInSeconds: CONFIRMATION_TTL_SECONDS,
        },
      },
    };
  }

  const sealed = useForm ? ctx.mcpReq.requestState<string>() : args.confirmationToken;
  if (typeof sealed !== "string") return ask();

  let id: string;
  try {
    ({ id } = await codec.verify(sealed, ctx));
  } catch {
    return {
      confirmed: false,
      result: refused(
        `Not confirmed, and nothing was changed: this confirmation was altered, has expired, or belongs to a different request or person. Call ${tool} again without it to start over.`,
      ),
    };
  }

  if (useForm) {
    if (!ctx.mcpReq.inputResponses?.confirm) return ask();
    const answer = acceptedContent(ctx.mcpReq.inputResponses, "confirm", typedSchema);
    if (answer?.typed.trim().toLowerCase() !== type.toLowerCase()) {
      return {
        confirmed: false,
        result: refused("The user did not confirm, so nothing was changed. Do not retry unless they ask."),
      };
    }
  }

  // The codec cannot tell a first use from a second, so the user's own object remembers.
  if (!(await getUserState(identity).useConfirmation(id))) {
    return {
      confirmed: false,
      result: refused("This confirmation was already used. Nothing more was changed."),
    };
  }
  return { confirmed: true };
}
