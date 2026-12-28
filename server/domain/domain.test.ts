import { describe, expect, it } from "vitest";
import { computeQuote, formatMoney, round2, sumMoney } from "./money";
import { aliasFor, tokenHash, safeEqual } from "./ids";
import { checkBid, effectiveStatus, rankBids, type AuctionState } from "./auction";
import { filterContactInfo, scrubPii, containsIdentityLeak, normalizeDigits, sealedBidsOpen } from "./privacy";
import { assertTransition, canTransition, QUOTE_SM, REQUEST_SM, PROJECT_SM, TransitionError } from "./statemachine";
import { evaluateProvider, rankProviders } from "./matching";
import { orgCan, staffCan } from "./permissions";

describe("money", () => {
  it("rounds half up at 2dp and computes discounts and VAT", () => {
    const r = computeQuote({ items: [{ description: "AC", quantity: "3", unitPrice: "1299.995", discountPct: "10", taxRatePct: "5" }] });
    // gross 3899.985 -> afterDiscount 3509.9865 -> lineNet 3509.99 ; tax 175.50
    expect(r.items[0].lineNet).toBe("3509.99");
    expect(r.items[0].taxAmount).toBe("175.50");
    expect(r.items[0].lineTotal).toBe("3685.49");
    expect(r.grandTotal).toBe("3685.49");
    expect(r.subtotal).toBe("3509.99");
  });
  it("adds transport and installation (taxed at their own rate)", () => {
    const r = computeQuote({
      items: [{ description: "Scaffold", quantity: "100", unitPrice: "12.5", taxRatePct: "5" }],
      transportFee: "350",
      installationFee: "1200.333",
      transportTaxRatePct: "5",
      installationTaxRatePct: "5",
    });
    expect(r.subtotal).toBe("1250.00");
    expect(r.installationFee).toBe("1200.33");
    // tax = 62.50 + 17.50 + 60.02
    expect(r.taxTotal).toBe("140.02");
    expect(r.grandTotal).toBe("2940.35");
  });
  it("handles tax-inclusive pricing without float error", () => {
    const r = computeQuote({ items: [{ description: "x", quantity: "1", unitPrice: "105", taxRatePct: "5" }], taxInclusive: true });
    expect(r.items[0].lineTotal).toBe("105.00");
    expect(r.items[0].lineNet).toBe("100.00");
    expect(r.items[0].taxAmount).toBe("5.00");
  });
  it("rejects invalid input", () => {
    expect(() => computeQuote({ items: [{ description: "x", quantity: "0", unitPrice: "1" }] })).toThrow();
    expect(() => computeQuote({ items: [{ description: "x", quantity: "1", unitPrice: "1", discountPct: "120" }] })).toThrow();
    expect(() => computeQuote({ items: [{ description: "x", quantity: "1", unitPrice: "-1" }] })).toThrow();
  });
  it("0.1+0.2 style float errors do not appear", () => {
    expect(sumMoney(["0.1", "0.2"])).toBe("0.30");
    expect(round2("1.005")).toBe("1.01");
    expect(round2("2.675")).toBe("2.68");
  });
  it("formats money in both locales", () => {
    expect(formatMoney("1234.5", "AED", "en-AE")).toContain("1,234.50");
    expect(formatMoney("1234.5", "AED", "ar-AE")).toContain("AED");
  });
});

describe("ids", () => {
  it("aliases are A..Z, AA..", () => {
    expect(aliasFor(0)).toBe("A");
    expect(aliasFor(25)).toBe("Z");
    expect(aliasFor(26)).toBe("AA");
  });
  it("tokens hash and compare safely", () => {
    const h = tokenHash("abc");
    expect(h).toHaveLength(64);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
  });
});

const base: AuctionState = {
  status: "running",
  startAt: new Date("2026-01-01T10:00:00Z"),
  endAt: new Date("2026-01-01T12:00:00Z"),
  decrementType: "amount",
  decrementValue: "100",
  minBid: null,
  maxBid: null,
  antiSnipeEnabled: true,
  antiSnipeWindowSec: 120,
  antiSnipeExtendSec: 120,
  maxExtensions: 2,
  extensionsUsed: 0,
};

describe("reverse auction rules", () => {
  const t = (s: string) => new Date(`2026-01-01T${s}Z`);
  it("derives status from server time", () => {
    expect(effectiveStatus({ ...base, status: "scheduled" }, t("09:00:00"))).toBe("scheduled");
    expect(effectiveStatus({ ...base, status: "scheduled" }, t("11:00:00"))).toBe("running");
    expect(effectiveStatus(base, t("12:00:00"))).toBe("closed");
  });
  it("rejects bids before start and after end", () => {
    expect(checkBid({ ...base, status: "scheduled" }, null, "1000", t("09:00:00")).ok).toBe(false);
    const r = checkBid(base, null, "1000", t("12:00:01"));
    expect(r.ok).toBe(false);
  });
  it("requires the minimum decrement", () => {
    const prev = { providerUserId: 1, amount: "5000" };
    expect(checkBid(base, prev, "4950", t("10:30:00"))).toMatchObject({ ok: false, code: "BELOW_MIN_DECREMENT" });
    expect(checkBid(base, prev, "4900", t("10:30:00"))).toMatchObject({ ok: true });
  });
  it("supports percent decrement", () => {
    const prev = { providerUserId: 1, amount: "1000" };
    const pct = { ...base, decrementType: "percent" as const, decrementValue: "2" };
    expect(checkBid(pct, prev, "985", t("10:30:00")).ok).toBe(false); // 1.5%
    expect(checkBid(pct, prev, "980", t("10:30:00")).ok).toBe(true);
  });
  it("never lets a confirmed bid be raised", () => {
    const prev = { providerUserId: 1, amount: "5000" };
    expect(checkBid(base, prev, "5100", t("10:30:00"))).toMatchObject({ ok: false, code: "SAME_PROVIDER_HIGHER" });
    // the same amount again gets its own message, not "cannot be raised"
    expect(checkBid(base, prev, "5000", t("10:30:00"))).toMatchObject({ ok: false, code: "SAME_AS_CURRENT" });
  });
  it("enforces min/max bid on first bid", () => {
    expect(checkBid({ ...base, maxBid: "4000" }, null, "4500", t("10:30:00"))).toMatchObject({ ok: false, code: "ABOVE_MAX_BID" });
    expect(checkBid({ ...base, minBid: "100" }, null, "50", t("10:30:00"))).toMatchObject({ ok: false, code: "BELOW_MIN_BID" });
  });
  it("anti-snipe extension within the cap", () => {
    const r = checkBid(base, null, "1000", t("11:59:30"));
    expect(r.ok).toBe(true);
    expect(r.ok && r.extension?.newEndAt.toISOString()).toBe("2026-01-01T12:02:00.000Z");
    const capped = checkBid({ ...base, extensionsUsed: 2 }, null, "1000", t("11:59:30"));
    expect(capped.ok && !capped.extension).toBe(true);
    const early = checkBid(base, null, "1000", t("11:50:00"));
    expect(early.ok && !early.extension).toBe(true);
  });
  it("ranks bids by amount then submission order", () => {
    const ranked = rankBids([
      { providerUserId: 1, amount: "5000", createdAt: new Date(), seq: 1 },
      { providerUserId: 2, amount: "4900", createdAt: new Date(), seq: 3 },
      { providerUserId: 3, amount: "4900", createdAt: new Date(), seq: 2 },
    ]);
    expect(ranked.map((r) => r.providerUserId)).toEqual([3, 2, 1]);
  });
});

describe("privacy / contact filter", () => {
  it("blocks phones, emails, links and social handles", () => {
    expect(filterContactInfo("call me +971 50 123 4567").blocked).toBe(true);
    expect(filterContactInfo("mail a.b@example.com").blocked).toBe(true);
    expect(filterContactInfo("see https://spam.example/x").blocked).toBe(true);
    expect(filterContactInfo("whatsapp me").blocked).toBe(true);
    expect(filterContactInfo("my handle is @provider_1").blocked).toBe(true);
  });
  it("does not block prices, quantities and years", () => {
    const r = filterContactInfo("Total 12,500 AED for 2026, 30 units, visit on 15/12");
    expect(r.blocked).toBe(false);
  });
  it("scrubs PII for LLM input", () => {
    expect(scrubPii("contact 0501234567")).not.toMatch(/0501234567/);
  });
  it("detects identity leaks", () => {
    const id = { displayName: "Al Noor Technical LLC", legalName: null, email: "ops@alnoor.ae", phone: "+971 50 111 2222" };
    expect(containsIdentityLeak("We are Al Noor Technical LLC", id)).toBe(true);
    expect(containsIdentityLeak("ops@alnoor.ae", id)).toBe(true);
    expect(containsIdentityLeak("50 111 2222", id)).toBe(true);
    expect(containsIdentityLeak("Provider A offers installation", id)).toBe(false);
  });
});

describe("contact filter: Arabic-Indic and Persian digits", () => {
  it("masks phone numbers written with Arabic-Indic or Persian digits", () => {
    expect(filterContactInfo("اتصل على ٠٥٠١٢٣٤٥٦٧").clean).toBe("اتصل على [number removed]");
    expect(filterContactInfo("رقمي ۰۵۰ ۱۲۳ ۴۵۶۷").reasons).toContain("phone");
    expect(filterContactInfo("+٩٧١ ٥٠ ١٢٣ ٤٥٦٧").blocked).toBe(true);
  });
  it("flags Arabic contact requests followed by Arabic-Indic digits", () => {
    expect(filterContactInfo("واتس ٠٥٠١٢٣").reasons).toContain("contact_request");
  });
  it("keeps quantities and prices in Arabic digits", () => {
    expect(filterContactInfo("الكمية ١٢ وحدة بسعر ٣٥٠٠ درهم").blocked).toBe(false);
  });
  it("normalizes digits for identity checks", () => {
    expect(normalizeDigits("٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789 0123456789");
    expect(containsIdentityLeak("رقمنا ٠٥٠١٢٣٤٥٦٧", { phone: "+971 50 123 4567" })).toBe(true);
  });
});

describe("sealed bids open only at the official deadline", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  it("stays sealed before the deadline whatever the request status", () => {
    expect(sealedBidsOpen({ competitionMode: "sealed", quotesDeadline: new Date("2026-12-19T10:00:01Z") }, now)).toBe(false);
  });
  it("opens at and after the deadline", () => {
    expect(sealedBidsOpen({ competitionMode: "sealed", quotesDeadline: now }, now)).toBe(true);
    expect(sealedBidsOpen({ competitionMode: "sealed", quotesDeadline: "2026-12-18T00:00:00Z" }, now)).toBe(true);
  });
  it("does not apply to RFQ or auctions", () => {
    expect(sealedBidsOpen({ competitionMode: "rfq", quotesDeadline: new Date("2030-01-01") }, now)).toBe(true);
    expect(sealedBidsOpen({ competitionMode: "auction", quotesDeadline: new Date("2030-01-01") }, now)).toBe(true);
  });
});

describe("state machines", () => {
  it("allows valid request transitions and blocks invalid", () => {
    expect(canTransition(REQUEST_SM, "draft", "published", "buyer")).toBe(true);
    expect(canTransition(REQUEST_SM, "draft", "awarded", "buyer")).toBe(false);
    expect(canTransition(REQUEST_SM, "partially_awarded", "awarded", "buyer")).toBe(true);
    expect(canTransition(REQUEST_SM, "partially_awarded", "partially_awarded", "buyer")).toBe(true);
    expect(canTransition(REQUEST_SM, "completed", "draft", "buyer")).toBe(false);
    expect(canTransition(REQUEST_SM, "cancelled", "published", "buyer")).toBe(false);
    expect(() => assertTransition(REQUEST_SM, "published", "draft", "buyer")).toThrow(TransitionError);
  });
  it("quotes cannot be un-accepted or submitted from draft by buyer", () => {
    expect(canTransition(QUOTE_SM, "draft", "submitted", "buyer")).toBe(false);
    expect(canTransition(QUOTE_SM, "accepted", "submitted", "provider")).toBe(false);
    expect(canTransition(QUOTE_SM, "submitted", "accepted", "buyer")).toBe(true);
  });
  it("projects: acceptance only by buyer, dispute by either party", () => {
    expect(canTransition(PROJECT_SM, "awaiting_acceptance", "completed", "provider")).toBe(false);
    expect(canTransition(PROJECT_SM, "awaiting_acceptance", "completed", "buyer")).toBe(true);
    expect(canTransition(PROJECT_SM, "completed", "disputed", "provider")).toBe(true);
  });
});

describe("matching", () => {
  const req = { categoryId: "ac-install", categoryAncestors: ["mep", "ac", "ac-install"], emirateCode: "AUH", executionMode: "onsite" as const };
  const ok = {
    userId: 1,
    verificationStatus: "verified",
    status: "active",
    categoryIds: ["ac-install"],
    emirates: ["AUH", "DXB"],
    rating: 4.5,
    reviewCount: 10,
    completedCount: 8,
    responseMinutes: 30,
  };
  it("requires verified, matching category and service area", () => {
    expect(evaluateProvider(req, ok).eligible).toBe(true);
    expect(evaluateProvider(req, { ...ok, verificationStatus: "pending" })).toMatchObject({ eligible: false, reasons: ["not_verified"] });
    expect(evaluateProvider(req, { ...ok, categoryIds: ["plumbing"] })).toMatchObject({ eligible: false, reasons: ["category_not_offered"] });
    expect(evaluateProvider(req, { ...ok, emirates: ["DXB"] })).toMatchObject({ eligible: false, reasons: ["outside_service_area"] });
    expect(evaluateProvider(req, { ...ok, status: "suspended" }).eligible).toBe(false);
  });
  it("parent category matches and remote skips area", () => {
    expect(evaluateProvider(req, { ...ok, categoryIds: ["mep"] }).eligible).toBe(true);
    expect(evaluateProvider({ ...req, executionMode: "remote", emirateCode: null }, { ...ok, emirates: [] }).eligible).toBe(true);
  });
  it("invitation scope restricts providers", () => {
    expect(evaluateProvider({ ...req, invitedUserIds: [9] }, ok).eligible).toBe(false);
    expect(evaluateProvider({ ...req, invitedUserIds: [1] }, ok).eligible).toBe(true);
  });
  it("new providers get no fake rating", () => {
    const r = evaluateProvider(req, { ...ok, rating: null, reviewCount: 0 });
    expect(r.reasons).toContain("new_provider_no_reviews");
    expect(rankProviders(req, [ok, { ...ok, userId: 2, rating: null, reviewCount: 0 }])).toHaveLength(2);
  });
});

describe("permissions", () => {
  it("finance cannot create requests; approver cannot decide quotes", () => {
    expect(orgCan("finance", "invoice.create")).toBe(true);
    expect(orgCan("finance", "request.create")).toBe(false);
    expect(orgCan("approver", "quote.decide")).toBe(false);
    expect(orgCan("owner", "org.billing")).toBe(true);
    expect(orgCan(null, "org.manage")).toBe(false);
  });
  it("support staff has no catalog or users management", () => {
    expect(staffCan(["support"], "users.manage")).toBe(false);
    expect(staffCan(["support"], "support.manage")).toBe(true);
    expect(staffCan(["supervisor"], "flags.manage")).toBe(false);
    expect(staffCan(["super_admin"], "flags.manage")).toBe(true);
  });
});
