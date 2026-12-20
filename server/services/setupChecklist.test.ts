import { describe, expect, it } from "vitest";
import { summarize, verificationAlerts } from "./setupChecklist";

const NOW = Date.parse("2026-06-01T00:00:00Z");
const day = 86400_000;

describe("verificationAlerts", () => {
  it("warns when verification ends within 30 days", () => {
    const a = verificationAlerts({ status: "verified", expiresAt: new Date(NOW + 10 * day), note: null }, [], "/v", NOW);
    expect(a.map((x) => x.kind)).toEqual(["expiring"]);
  });
  it("says nothing when verification is far from expiry", () => {
    expect(verificationAlerts({ status: "verified", expiresAt: new Date(NOW + 90 * day), note: null }, [], "/v", NOW)).toEqual([]);
  });
  it("treats a passed expiry as expired, and does not repeat it for documents", () => {
    const a = verificationAlerts({ status: "verified", expiresAt: new Date(NOW - day), note: null }, [{ type: "trade_license", status: "approved", expiresAt: new Date(NOW - day) }], "/v", NOW);
    expect(a.map((x) => x.kind)).toEqual(["expired"]);
  });
  it("passes on the reviewer's note when information is needed", () => {
    const a = verificationAlerts({ status: "needs_information", expiresAt: null, note: "Licence unreadable" }, [], "/v", NOW);
    expect(a).toEqual([{ kind: "needs_information", note: "Licence unreadable", href: "/v" }]);
  });
  it("warns about the earliest document that expires soon, ignoring rejected ones", () => {
    const a = verificationAlerts({ status: "verified", expiresAt: null, note: null }, [
      { type: "insurance", status: "rejected", expiresAt: new Date(NOW + 2 * day) },
      { type: "trade_license", status: "approved", expiresAt: new Date(NOW + 20 * day) },
    ], "/v", NOW);
    expect(a.map((x) => x.kind)).toEqual(["doc_expiring"]);
  });
});

describe("summarize", () => {
  it("counts required items only", () => {
    const c = summarize([
      { key: "a", done: true, href: "/" },
      { key: "b", done: false, href: "/" },
      { key: "c", done: false, href: "/", optional: true },
    ], [], true);
    expect([c.done, c.total, c.percent]).toEqual([1, 2, 50]);
  });
});
