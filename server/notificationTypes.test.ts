/** R5 (A6): the registry lists each type once, in the domain.name form the filters and email categories read. */
import { describe, expect, it } from "vitest";
import { isNotificationType, NOTIFICATION_TYPES, notificationDomain } from "../shared/notificationTypes";
import { categoryOf } from "./services/email/categories";

describe("notification type registry", () => {
  it("has no duplicates and every type is domain.name", () => {
    expect(new Set(NOTIFICATION_TYPES).size).toBe(NOTIFICATION_TYPES.length);
    for (const t of NOTIFICATION_TYPES) expect(t).toMatch(/^[a-z_]+\.[A-Za-z_.]+$/);
  });
  it("knows its own types and refuses others", () => {
    expect(isNotificationType("invoice.overdue")).toBe(true);
    expect(isNotificationType("invoice.overdu")).toBe(false);
    expect(notificationDomain("tender.bond.accepted")).toBe("tender");
  });
  it("every type has an email decision (a category, or in-app only)", () => {
    for (const t of NOTIFICATION_TYPES) expect(["opportunities", "offers", "auctions", "messages", "deals", "account", null]).toContain(categoryOf(t));
    expect(categoryOf("admin.broadcast")).toBeNull();
  });
});
