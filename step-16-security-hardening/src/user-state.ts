import { DurableObject, env } from "cloudflare:workers";
import { z } from "zod";
import type { Identity } from "./identity";
import { tenantObjectName } from "./tenant";

const DRAFT_KEY = "draft";
const WRITES_KEY = "writes";
const DRAFT_TTL_MS = 24 * 60 * 60 * 1_000;
const REQUESTS_KEY = "requests";
const CONFIRMATIONS_KEY = "usedConfirmations";
const WINDOW_MS = 60_000;
// Longer than a confirmation lives, so a used one is remembered until it is dead.
const CONFIRMATION_MEMORY_MS = 10 * 60_000;
export const WRITE_LIMIT = 20;
/** Every request to /mcp counts here, reads included. */
export const REQUEST_LIMIT = 120;

export const rateLimitErrorSchema = z.object({
  error: z.literal("rate_limited"),
  limit: z.number().int(),
  retryAt: z.string(),
});

export type DraftItem = {
  productId: string;
  quantity: number;
};

export type DraftOrder = {
  customerId?: string;
  saleDate?: string;
  items: DraftItem[];
  updatedAt: number;
  pendingOrderId?: string;
};

export type DraftUpdate = {
  customerId?: string;
  saleDate?: string;
  items?: DraftItem[];
};

type WriteWindow = {
  windowStart: number;
  count: number;
};

export type WriteLimitResult = {
  allowed: boolean;
  count: number;
  limit: number;
  retryAt: string;
};

export type DraftMutationResult =
  | { ok: true; draft: DraftOrder }
  | {
      ok: false;
      code: "draft_limit" | "submit_pending";
      draft: DraftOrder;
    };

export type SubmitReservation =
  | { ok: true; draft: DraftOrder; orderId: string }
  | { ok: false; code: "draft_incomplete" | "draft_missing" };

export class UserState extends DurableObject<Env> {
  async viewDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  async addToDraft(update: DraftUpdate, now = Date.now()): Promise<DraftMutationResult> {
    const result = await this.ctx.storage.transaction(async (storage) => {
      const current = (await storage.get<DraftOrder>(DRAFT_KEY)) ?? {
        items: [],
        updatedAt: now,
      };
      if (current.pendingOrderId) {
        return { ok: false as const, code: "submit_pending" as const, draft: current };
      }

      const items = new Map(current.items.map((item) => [item.productId, item.quantity]));
      for (const item of update.items ?? []) {
        items.set(item.productId, (items.get(item.productId) ?? 0) + item.quantity);
      }
      if (items.size > 25 || [...items.values()].some((quantity) => quantity > 10_000)) {
        return { ok: false as const, code: "draft_limit" as const, draft: current };
      }

      const draft: DraftOrder = {
        ...(update.customerId !== undefined
          ? { customerId: update.customerId }
          : current.customerId !== undefined
            ? { customerId: current.customerId }
            : {}),
        ...(update.saleDate !== undefined
          ? { saleDate: update.saleDate }
          : current.saleDate !== undefined
            ? { saleDate: current.saleDate }
            : {}),
        items: [...items].map(([productId, quantity]) => ({ productId, quantity })),
        updatedAt: now,
      };
      await storage.put(DRAFT_KEY, draft);
      return { ok: true as const, draft };
    });

    if (result.ok) await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return result;
  }

  async clearDraft(): Promise<boolean> {
    const existed = (await this.ctx.storage.get(DRAFT_KEY)) !== undefined;
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return existed;
  }

  async reserveSubmit(orderId: string): Promise<SubmitReservation> {
    return this.ctx.storage.transaction(async (storage) => {
      const draft = await storage.get<DraftOrder>(DRAFT_KEY);
      if (!draft) return { ok: false as const, code: "draft_missing" as const };
      if (!draft.customerId || draft.items.length === 0) {
        return { ok: false as const, code: "draft_incomplete" as const };
      }
      if (draft.pendingOrderId) {
        return { ok: true as const, draft, orderId: draft.pendingOrderId };
      }

      const reserved = { ...draft, pendingOrderId: orderId };
      await storage.put(DRAFT_KEY, reserved);
      return { ok: true as const, draft: reserved, orderId };
    });
  }

  async completeSubmit(orderId: string): Promise<boolean> {
    const cleared = await this.ctx.storage.transaction(async (storage) => {
      const draft = await storage.get<DraftOrder>(DRAFT_KEY);
      if (!draft || draft.pendingOrderId !== orderId) return false;
      await storage.delete(DRAFT_KEY);
      return true;
    });
    if (cleared) await this.ctx.storage.deleteAlarm();
    return cleared;
  }

  async releaseSubmit(orderId: string): Promise<boolean> {
    return this.ctx.storage.transaction(async (storage) => {
      const draft = await storage.get<DraftOrder>(DRAFT_KEY);
      if (!draft || draft.pendingOrderId !== orderId) return false;
      const { pendingOrderId: _pendingOrderId, ...released } = draft;
      await storage.put(DRAFT_KEY, released);
      return true;
    });
  }

  async consumeWrite(now = Date.now()): Promise<WriteLimitResult> {
    return this.consume(WRITES_KEY, WRITE_LIMIT, now);
  }

  async consumeRequest(now = Date.now()): Promise<WriteLimitResult> {
    return this.consume(REQUESTS_KEY, REQUEST_LIMIT, now);
  }

  private consume(key: string, limit: number, now: number): Promise<WriteLimitResult> {
    return this.ctx.storage.transaction(async (storage) => {
      const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;
      const current = await storage.get<WriteWindow>(key);
      const count = current?.windowStart === windowStart ? current.count : 0;
      const allowed = count < limit;
      const nextCount = allowed ? count + 1 : count;
      await storage.put(key, { windowStart, count: nextCount });
      return {
        allowed,
        count: nextCount,
        limit,
        retryAt: new Date(windowStart + WINDOW_MS).toISOString(),
      };
    });
  }

  /** True the first time an ID is seen, false after that. */
  async useConfirmation(id: string, now = Date.now()): Promise<boolean> {
    return this.ctx.storage.transaction(async (storage) => {
      const used = (await storage.get<Record<string, number>>(CONFIRMATIONS_KEY)) ?? {};
      if (used[id] !== undefined) return false;
      const recent = Object.entries(used).filter(([, at]) => at > now - CONFIRMATION_MEMORY_MS);
      await storage.put(CONFIRMATIONS_KEY, { ...Object.fromEntries(recent), [id]: now });
      return true;
    });
  }

  async alarm(): Promise<void> {
    const draft = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
    if (!draft) return;

    const expiresAt = draft.updatedAt + DRAFT_TTL_MS;
    if (expiresAt > Date.now()) {
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }
    await this.ctx.storage.delete(DRAFT_KEY);
  }
}

export function getUserState(identity: Identity): DurableObjectStub<UserState> {
  const id = env.USER_STATE.idFromName(tenantObjectName(identity));
  return env.USER_STATE.get(id) as DurableObjectStub<UserState>;
}

export async function consumeWriteOrError(identity: Identity) {
  const result = await getUserState(identity).consumeWrite();
  if (result.allowed) return null;
  return {
    content: [{
      type: "text" as const,
      text: `The write limit of ${result.limit} calls per minute has been reached. Try again at ${result.retryAt}; retrying sooner will not work.`,
    }],
    structuredContent: {
      error: "rate_limited" as const,
      limit: result.limit,
      retryAt: result.retryAt,
    },
    isError: true,
  };
}
