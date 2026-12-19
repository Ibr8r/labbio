import { describe, expect, it } from "vitest";
import { categoryOf, emailAllowed, emailDedupeKey, prefKey } from "./categories";
import { unsubscribeToken, unsubscribeUrl, verifyUnsubscribe } from "./links";
import { readEmailPrefs } from "./prefs";
import { appUrl, escapeHtml, renderNotificationEmail, type NotificationForEmail } from "./template";

const hash = (s: string) => `h${s.length}`;
const n = (over: Partial<NotificationForEmail> = {}): NotificationForEmail => ({
  type: "quote.new",
  titleAr: "عرض جديد",
  titleEn: "New offer",
  bodyAr: "وصل عرض من مقدم خدمة A على LAB-REQ-1.",
  bodyEn: "Provider A sent an offer on LAB-REQ-1.",
  link: "/app/requests/01ABC",
  ...over,
});

describe("email categories and preferences", () => {
  it("maps notification types to categories", () => {
    expect(categoryOf("request.matched")).toBe("opportunities");
    expect(categoryOf("request.deadline")).toBe("offers");
    expect(categoryOf("quote.revised")).toBe("offers");
    expect(categoryOf("auction.rank_changed")).toBe("auctions");
    expect(categoryOf("message.new")).toBe("messages");
    expect(categoryOf("invoice.issued")).toBe("deals");
    expect(categoryOf("verification.reviewed")).toBe("account");
    expect(categoryOf("request.moderated")).toBe("account");
    expect(categoryOf("admin.broadcast")).toBeNull();
    expect(categoryOf("something.new")).toBe("deals");
    expect(categoryOf("something.new", "security")).toBe("account");
  });

  it("respects opt-outs except for account and security emails", () => {
    const prefs = { [prefKey("offers")]: false, [prefKey("account")]: false };
    expect(emailAllowed("quote.new", "normal", prefs)).toBe(false);
    expect(emailAllowed("auction.bid", "normal", prefs)).toBe(true);
    expect(emailAllowed("verification.reviewed", "normal", prefs)).toBe(true);
    expect(emailAllowed("quote.new", "security", prefs)).toBe(true);
    expect(emailAllowed("admin.broadcast", "normal", {})).toBe(false);
    expect(emailAllowed("quote.new", "normal", null)).toBe(true);
  });

  it("reads stored preferences with defaults ON and account locked", () => {
    const rows = readEmailPrefs({ [prefKey("messages")]: false, [prefKey("account")]: false, unrelated: true });
    expect(rows.find((r) => r.category === "messages")).toMatchObject({ enabled: false, mandatory: false });
    expect(rows.find((r) => r.category === "deals")).toMatchObject({ enabled: true });
    expect(rows.find((r) => r.category === "account")).toMatchObject({ enabled: true, mandatory: true });
  });

  it("collapses bursty types into one key per window and thread", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 19, 10, min));
    const k = (type: string, link: string, id: string, min: number) => emailDedupeKey({ userId: 7, type, link, notificationId: id, now: at(min) }, hash);
    expect(k("message.new", "/app/messages/C1", "n1", 1)).toBe(k("message.new", "/app/messages/C1", "n2", 14));
    expect(k("message.new", "/app/messages/C1", "n1", 1)).not.toBe(k("message.new", "/app/messages/C1", "n3", 16));
    expect(k("message.new", "/app/messages/C1", "n1", 1)).not.toBe(k("message.new", "/app/messages/C22", "n4", 1));
    expect(k("quote.new", "/x", "n5", 1)).toBe("email:n:n5");
    expect(k("quote.new", "/x", "n5", 1)).not.toBe(k("quote.new", "/x", "n6", 1));
    expect(k("message.new", "/".repeat(500), "n7", 1).length).toBeLessThanOrEqual(120);
  });
});

describe("email template", () => {
  const base = { brand: "labbio", baseUrl: "https://labbio.app", category: "offers" as const, unsubscribeUrl: "https://labbio.app/api/email/unsubscribe?u=1&c=offers&t=x", settingsPath: "/account/notifications" };

  it("renders Arabic right-to-left by default content and English left-to-right", () => {
    const ar = renderNotificationEmail({ ...base, locale: "ar", notification: n() });
    expect(ar.subject).toBe("عرض جديد · labbio");
    expect(ar.html).toContain('dir="rtl"');
    expect(ar.html).toContain('lang="ar"');
    expect(ar.html).toContain("فتح في المنصة");
    expect(ar.text).toContain("https://labbio.app/app/requests/01ABC");
    const en = renderNotificationEmail({ ...base, locale: "en", notification: n() });
    expect(en.subject).toBe("New offer · labbio");
    expect(en.html).toContain('dir="ltr"');
    expect(en.html).toContain("Provider A sent an offer");
    expect(en.html).toContain("Stop this type of email");
  });

  it("escapes data and never copies message text into email", () => {
    const evil = renderNotificationEmail({ ...base, locale: "en", notification: n({ titleEn: '<img src=x onerror="alert(1)">', bodyEn: "<script>alert(2)</script>" }) });
    expect(evil.html).not.toContain("<script>");
    expect(evil.html).not.toContain("<img src=x");
    expect(evil.html).toContain("&lt;script&gt;");
    const msg = renderNotificationEmail({ ...base, locale: "ar", notification: n({ type: "message.new", bodyAr: "سر داخل المحادثة", bodyEn: "secret inside the chat" }) });
    expect(msg.html).not.toContain("سر داخل المحادثة");
    expect(msg.text).not.toContain("secret inside the chat");
    expect(msg.text).toContain("رسالة جديدة");
  });

  it("only builds links from the base URL and a relative path", () => {
    expect(appUrl("https://labbio.app/", "/provider/quotes?quote=1")).toBe("https://labbio.app/provider/quotes?quote=1");
    expect(appUrl("https://labbio.app", "https://evil.example/phish")).toBe("https://labbio.app/");
    expect(appUrl("https://labbio.app", "//evil.example")).toBe("https://labbio.app/");
    expect(appUrl("https://labbio.app", "/a\\b")).toBe("https://labbio.app/");
    expect(appUrl("https://labbio.app", null)).toBe("https://labbio.app/");
    expect(escapeHtml(`"'&<>`)).toBe("&quot;&#39;&amp;&lt;&gt;");
  });

  it("omits the unsubscribe link for mandatory emails", () => {
    const m = renderNotificationEmail({ ...base, locale: "en", category: "account", unsubscribeUrl: null, notification: n({ type: "verification.reviewed" }) });
    expect(m.html).not.toContain("Stop this type of email");
    expect(m.html).toContain("Manage email notifications");
  });
});

describe("unsubscribe links", () => {
  const secret = "unit-test-secret";
  it("verifies its own tokens and rejects tampering", () => {
    const t = unsubscribeToken(secret, 42, "messages");
    expect(verifyUnsubscribe(secret, "42", "messages", t)).toEqual({ userId: 42, category: "messages" });
    expect(verifyUnsubscribe(secret, "43", "messages", t)).toBeNull();
    expect(verifyUnsubscribe(secret, "42", "deals", t)).toBeNull();
    expect(verifyUnsubscribe("other-secret", "42", "messages", t)).toBeNull();
    expect(verifyUnsubscribe(secret, "42", "messages", `${t.slice(0, -1)}x`)).toBeNull();
    expect(verifyUnsubscribe(secret, "42", "nonsense", t)).toBeNull();
    expect(verifyUnsubscribe("", "42", "messages", t)).toBeNull();
    expect(verifyUnsubscribe(secret, "-1", "messages", t)).toBeNull();
  });
  it("builds an absolute URL", () => {
    const u = new URL(unsubscribeUrl("https://labbio.app", secret, 42, "offers"));
    expect(u.origin + u.pathname).toBe("https://labbio.app/api/email/unsubscribe");
    expect(verifyUnsubscribe(secret, u.searchParams.get("u"), u.searchParams.get("c"), u.searchParams.get("t"))).not.toBeNull();
  });
});
