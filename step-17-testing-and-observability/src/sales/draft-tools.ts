import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { canRead, canWrite } from "../security/scopes";
import type { Identity } from "../identity";
import {
  consumeWriteOrError,
  getUserState,
  rateLimitErrorSchema,
} from "../user-state";
import {
  createOrderOutput,
  createSalesOrder,
} from "./create-order";
import { isoDateSchema, recordIdSchema } from "../validation";
import { logError } from "../observability/log";
import { confirmAction, confirmationRequiredSchema, confirmationTokenInput } from "../security/confirm";
import { refused } from "../security/results";

const draftItemSchema = z.object({
  productId: recordIdSchema,
  quantity: z.number().int().min(1).max(10_000),
}).strict();

const draftSchema = z.object({
  customerId: z.string().optional(),
  saleDate: isoDateSchema.optional(),
  items: z.array(draftItemSchema).max(25),
  updatedAt: z.number().int(),
  pendingOrderId: z.string().optional(),
});

const addToDraftInput = z
  .object({
    customerId: recordIdSchema.optional(),
    saleDate: isoDateSchema.optional(),
    items: z.array(draftItemSchema).max(25).optional(),
  })
  .strict()
  .refine(
    ({ customerId, saleDate, items }) =>
      customerId !== undefined || saleDate !== undefined || (items?.length ?? 0) > 0,
    { message: "Provide a customer, sale date, or at least one item." },
  )
  .refine(
    ({ items }) =>
      !items || new Set(items.map((item) => item.productId)).size === items.length,
    { message: "Each product may appear only once.", path: ["items"] },
  );

// The items are listed in the text because some clients show the model only that,
// and it must see what is already in a draft before it submits one.
function draftSummary(draft: z.infer<typeof draftSchema>): string {
  const { customerId, saleDate, items } = draft;
  const count = `${items.length} product${items.length === 1 ? "" : "s"}`;
  const lines = items.map((item) => `- ${item.quantity} x ${item.productId}`);
  return [`${count}. Customer: ${customerId ?? "not set"}. Date: ${saleDate ?? "not set"}.`, ...lines].join("\n");
}

export function registerDraftTools(server: McpServer, identity: Identity, requestId: string): void {
  server.registerTool(
    "add_to_draft",
    {
      scopeChallenge: canWrite,
      title: "Add to my draft order",
      description:
        "Add established customer, date, or product details to the signed-in user's draft order. Repeated products increase their quantities. Never accepts company or user IDs.",
      inputSchema: addToDraftInput,
      outputSchema: z.union([
        z.object({ draft: draftSchema }),
        rateLimitErrorSchema,
      ]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;
      const result = await getUserState(identity).addToDraft(input);
      if (!result.ok) {
        const message = result.code === "submit_pending"
          ? "This draft is already being submitted. Retry submit_draft or clear the draft before changing it."
          : "The draft may contain at most 25 products, with quantity at most 10,000 for each product.";
        return { content: [{ type: "text", text: message }], isError: true };
      }
      return {
        content: [{
          type: "text",
          text: `Saved a draft with ${draftSummary(result.draft)}`,
        }],
        structuredContent: { draft: result.draft },
      };
    },
  );

  server.registerTool(
    "view_draft",
    {
      scopeChallenge: canRead,
      title: "View my draft order",
      description:
        "View the signed-in user's current draft order for this company. Returns no other user's draft.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ draft: draftSchema.nullable() }),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const draft = await getUserState(identity).viewDraft();
      return {
        content: [{
          type: "text",
          text: draft
            ? `The draft contains ${draftSummary(draft)}`
            : "There is no draft order.",
        }],
        structuredContent: { draft },
      };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      scopeChallenge: canWrite,
      title: "Clear my draft order",
      description:
        "Discard the signed-in user's draft order for this company, after they confirm it. This does not delete submitted orders.",
      inputSchema: z.object({ confirmationToken: confirmationTokenInput }).strict(),
      outputSchema: z.union([
        z.object({ cleared: z.boolean() }),
        rateLimitErrorSchema,
        confirmationRequiredSchema,
      ]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, request) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;
      const state = getUserState(identity);
      const draft = await state.viewDraft();
      if (draft) {
        const gate = await confirmAction(request, identity, {
          tool: "clear_draft",
          args,
          action: `This discards your draft order with ${draftSummary(draft)}`,
          type: "clear",
          version: String(draft.updatedAt),
        });
        if (!gate.confirmed) return gate.result;
      }
      const cleared = await state.clearDraft();
      return {
        content: [{
          type: "text",
          text: cleared ? "The draft was cleared." : "There was no draft to clear.",
        }],
        structuredContent: { cleared },
      };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      scopeChallenge: canWrite,
      title: "Submit my draft order",
      description:
        "Submit the signed-in user's complete draft to Stockroom, after they confirm it. No tool can undo an order. Retries reuse the same order ID so they cannot create a duplicate.",
      inputSchema: z.object({ confirmationToken: confirmationTokenInput }).strict(),
      outputSchema: z.union([createOrderOutput, rateLimitErrorSchema, confirmationRequiredSchema]),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args, request) => {
      const rateLimitError = await consumeWriteOrError(identity);
      if (rateLimitError) return rateLimitError;
      const state = getUserState(identity);
      const draft = await state.viewDraft();
      // An incomplete or missing draft is explained below, without asking first.
      if (draft?.customerId && draft.items.length > 0) {
        const gate = await confirmAction(request, identity, {
          tool: "submit_draft",
          args,
          action: `This creates a real order that no tool can cancel, with ${draftSummary(draft)}`,
          type: "submit",
          version: String(draft.updatedAt),
        });
        if (!gate.confirmed) return gate.result;
      }
      const reservation = await state.reserveSubmit(`ORD-${crypto.randomUUID()}`);
      if (!reservation.ok) {
        const text = reservation.code === "draft_missing"
          ? "There is no draft to submit. Build one with add_to_draft first."
          : "The draft needs a customer and at least one product before it can be submitted.";
        return { content: [{ type: "text", text }], isError: true };
      }
      if (reservation.draft.updatedAt !== draft?.updatedAt) {
        await state.releaseSubmit(reservation.orderId);
        return refused("The draft changed after it was confirmed. No order was created; check it and submit again.");
      }

      try {
        const created = await createSalesOrder(
          identity,
          {
            customerId: reservation.draft.customerId!,
            saleDate: reservation.draft.saleDate,
            items: reservation.draft.items,
          },
          reservation.orderId,
          { requestId },
        );
        if (!created) {
          await state.releaseSubmit(reservation.orderId);
          return {
            content: [{
              type: "text",
              text: "The customer or product was not found. The draft was kept so it can be corrected.",
            }],
            isError: true,
          };
        }

        await state.completeSubmit(reservation.orderId);
        return {
          content: [{
            type: "text",
            text: `Submitted order ${created.orderId} with ${created.lineCount} line${created.lineCount === 1 ? "" : "s"} for a total of ${created.total.toFixed(2)}.`,
          }],
          structuredContent: created,
        };
      } catch (error) {
        logError("submit_draft failed", error);
        return {
          content: [{
            type: "text",
            text: "The order could not be submitted. The draft and its order ID were kept; retry submit_draft later.",
          }],
          isError: true,
        };
      }
    },
  );
}
