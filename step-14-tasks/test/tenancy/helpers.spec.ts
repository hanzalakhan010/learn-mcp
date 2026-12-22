import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../../src/tenant";
import type { UserState } from "../../src/user-state";

const tenant: TenantContext = {
  orgId: "company-a",
  userId: "user-1",
  role: "member",
  tier: "shared",
  databaseBinding: "shared",
};

describe("tenant-scoped helpers", () => {
  it("scopes keys and object names to the verified context", () => {
    expect(tenantKey(tenant, "settings")).toBe("org:company-a:settings");
    expect(tenantObjectName(tenant)).toBe("org:company-a:user:user-1");
    expect(() => tenantKey(tenant, "unsafe:part")).toThrow();
  });

  it("creates the background-work envelope without role or tier snapshots", () => {
    expect(tenantEnvelope(tenant, "request-1")).toEqual({
      orgId: "company-a",
      userId: "user-1",
      requestId: "request-1",
    });
  });

  it("keeps the same user ID in different companies in separate objects", async () => {
    const companyA = env.USER_STATE.get(
      env.USER_STATE.idFromName("org:company-a:user:shared-user"),
    ) as DurableObjectStub<UserState>;
    const companyB = env.USER_STATE.get(
      env.USER_STATE.idFromName("org:company-b:user:shared-user"),
    ) as DurableObjectStub<UserState>;
    await Promise.all([companyA.clearDraft(), companyB.clearDraft()]);

    await companyA.addToDraft(
      { customerId: "CUST-A", items: [{ productId: "PROD-A", quantity: 1 }] },
      Date.now(),
    );

    await expect(companyA.viewDraft()).resolves.toMatchObject({
      customerId: "CUST-A",
    });
    await expect(companyB.viewDraft()).resolves.toBeNull();
  });
});
