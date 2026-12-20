import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveOrg, pickOrg, setActiveOrg } from "./activeOrg";

const orgs = [{ orgId: "A" }, { orgId: "B" }, { orgId: "C" }];

describe("active company", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("prefers the company in the link, then the remembered one, then the first", () => {
    expect(pickOrg(orgs, "C", "B")?.orgId).toBe("C");
    expect(pickOrg(orgs, null, "B")?.orgId).toBe("B");
    expect(pickOrg(orgs, null, null)?.orgId).toBe("A");
  });

  it("never picks a company the user is not a member of", () => {
    expect(pickOrg(orgs, "X", "Y")?.orgId).toBe("A");
    expect(pickOrg([], "A", "A")).toBeUndefined();
  });

  it("remembers the choice per user and per area", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    setActiveOrg(1, "company", "B");
    setActiveOrg(1, "supplier", "C");
    expect(getActiveOrg(1, "company")).toBe("B");
    expect(getActiveOrg(1, "supplier")).toBe("C");
    expect(getActiveOrg(2, "company")).toBeNull(); // another person on the same device
    expect(getActiveOrg(undefined, "company")).toBeNull();
  });
});
