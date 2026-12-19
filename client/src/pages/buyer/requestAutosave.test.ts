import { describe, expect, it } from "vitest";
import {
  autosaveForm,
  emptyForm,
  requestAutosaveKey,
  requestFlowFromLocation,
  restoreAutosave,
} from "./_shared";

describe("dual request flow autosave", () => {
  it("keeps the request defaults required by the quick path", () => {
    const form = emptyForm();
    expect(form.requestType).toBe("service");
    expect(form.competitionMode).toBe("rfq");
    expect(form.currency).toBe("AED");
    expect(form.items).toHaveLength(1);
    expect(form.items[0].quantity).toBe("1");
    expect(form.budgetVisible).toBe(false);
    expect(form.visibility).toBe("public");
  });

  it("does not serialize private contact, address or file identifiers", () => {
    const form = emptyForm();
    form.privateLine1 = "private address";
    form.privateNotes = "gate code";
    form.contact = { name: "Private", phone: "+971500000000", email: "private@example.com" };
    form.attachmentIds = ["attachment-secret"];
    const safe = autosaveForm(form) as Record<string, unknown>;
    expect(safe).not.toHaveProperty("privateLine1");
    expect(safe).not.toHaveProperty("privateNotes");
    expect(safe).not.toHaveProperty("contact");
    expect(safe).not.toHaveProperty("attachmentIds");
  });

  it("validates and restores a versioned autosave payload", () => {
    const payload = JSON.stringify({ version: 1, flow: "professional", current: 4, form: { title: "A saved request" }, savedAt: new Date().toISOString() });
    expect(restoreAutosave(payload)?.flow).toBe("professional");
    expect(restoreAutosave(JSON.stringify({ version: 2 })) ).toBeNull();
    expect(requestAutosaveKey(42, "cat-1", "org-1")).toContain("42.cat-1.org-1");
  });

  it("reacts to Wouter location changes when selecting a request flow", () => {
    expect(requestFlowFromLocation("/app/requests/new")).toBeNull();
    expect(requestFlowFromLocation("/app/requests/new?flow=quick")).toBe("quick");
    expect(requestFlowFromLocation("/app/requests/new?cat=cleaning&flow=professional#top")).toBe("professional");
    expect(requestFlowFromLocation("/app/requests/new?flow=unknown")).toBeNull();
  });
});
