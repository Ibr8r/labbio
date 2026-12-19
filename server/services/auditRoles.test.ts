import { describe, expect, it } from "vitest";
import { fitRoles } from "./core";

describe("fitRoles (audit_logs.actorRole is varchar(40))", () => {
  it("keeps short labels and drops whole roles with a +N marker when too long", () => {
    expect(fitRoles(null)).toBeNull();
    expect(fitRoles("buyer_individual")).toBe("buyer_individual");
    expect(fitRoles("buyer_individual,company_employee,supplier")).toBe("buyer_individual,company_employee,+1");
    expect(fitRoles("buyer_individual,company_employee,supplier,provider_independent")).toBe("buyer_individual,company_employee,+2");
    expect(fitRoles("x".repeat(80))!.length).toBeLessThanOrEqual(40);
  });
});
