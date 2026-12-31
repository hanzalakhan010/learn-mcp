import { env } from "cloudflare:workers";
import {
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { DraftOrder, UserState } from "../src/user-state";

function stateFor(name: string): DurableObjectStub<UserState> {
  return env.USER_STATE.get(
    env.USER_STATE.idFromName(name),
  ) as DurableObjectStub<UserState>;
}

describe("UserState", () => {
  it("allows exactly 20 simultaneous writes in one minute", async () => {
    const state = stateFor("org:test:user:parallel-rate-limit");
    await runInDurableObject(state, async (_instance, durableState) => {
      await durableState.storage.deleteAll();
    });

    const now = 1_800_000_000_000;
    const results = await Promise.all(
      Array.from({ length: 25 }, () => state.consumeWrite(now)),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(20);
    expect(results.filter((result) => !result.allowed)).toHaveLength(5);
    expect(new Set(results.map((result) => result.retryAt))).toHaveLength(1);
  });

  it("reserves one order ID and clears only after that order completes", async () => {
    const state = stateFor("org:test:user:submit-reservation");
    await state.clearDraft();
    await state.addToDraft({
      customerId: "CUST-1",
      items: [{ productId: "PROD-1", quantity: 2 }],
    });

    const first = await state.reserveSubmit("ORD-FIRST");
    const retry = await state.reserveSubmit("ORD-SECOND");
    expect(first).toMatchObject({ ok: true, orderId: "ORD-FIRST" });
    expect(retry).toMatchObject({ ok: true, orderId: "ORD-FIRST" });

    await expect(state.completeSubmit("ORD-SECOND")).resolves.toBe(false);
    await expect(state.viewDraft()).resolves.not.toBeNull();
    await expect(state.completeSubmit("ORD-FIRST")).resolves.toBe(true);
    await expect(state.viewDraft()).resolves.toBeNull();
  });

  it("removes a stale draft when its alarm runs", async () => {
    const state = stateFor("org:test:user:stale-draft");
    const staleDraft: DraftOrder = {
      customerId: "CUST-STALE",
      items: [{ productId: "PROD-STALE", quantity: 1 }],
      updatedAt: Date.now() - 25 * 60 * 60 * 1_000,
    };
    await runInDurableObject(state, async (_instance, durableState) => {
      await durableState.storage.deleteAll();
      await durableState.storage.put("draft", staleDraft);
      await durableState.storage.setAlarm(Date.now() + 60_000);
    });

    await expect(runDurableObjectAlarm(state)).resolves.toBe(true);
    await expect(state.viewDraft()).resolves.toBeNull();
  });
});
