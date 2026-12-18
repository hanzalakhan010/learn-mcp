import { describe, expect, it } from "vitest";
import {
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../../src/tenant";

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
});
