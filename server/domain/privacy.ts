/**
 * Privacy utilities.
 * - `maskQuoteForBuyer` / `maskRequestForProvider` shape records for the API *before* they leave the server.
 * - `filterContactInfo` blocks external contact details in messages before the award (and flags them).
 * These are pure functions so they can be unit-tested exhaustively.
 */

export type RevealState = { identityRevealed: boolean };

/**
 * Sealed bids open only at the official close: the request's offers deadline on the server clock.
 * The request status is deliberately NOT used — a buyer must not be able to reveal sealed prices
 * by closing early, cancelling, or changing the competition mode.
 */
export function sealedBidsOpen(r: { competitionMode: string; quotesDeadline: Date | string }, serverNow: Date = new Date()): boolean {
  if (r.competitionMode !== "sealed") return true;
  return new Date(r.quotesDeadline).getTime() <= serverNow.getTime();
}

export function aliasLabel(alias: string, locale: "ar" | "en" = "en"): string {
  return locale === "ar" ? `مقدم خدمة ${alias}` : `Provider ${alias}`;
}

/** ASCII, Arabic-Indic (٠-٩) and Eastern Arabic-Indic / Persian (۰-۹) digits: JS `\d` matches ASCII only. */
const DIGIT = "0-9\u0660-\u0669\u06F0-\u06F9";
/** Map Arabic-Indic and Persian digits to ASCII so numbers written either way compare equal. */
export function normalizeDigits(text: string): string {
  return String(text ?? "").replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String((c.charCodeAt(0) & 0xf) % 10));
}
const PHONE_RE = new RegExp(`(?:\\+?[${DIGIT}][${DIGIT}\\s\\-().]{6,}[${DIGIT}])`, "g");
const NON_DIGIT_RE = new RegExp(`[^${DIGIT}]`, "g");
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g;
const URL_RE = /(?:https?:\/\/|www\.)[^\s]+/gi;
const SOCIAL_RE = /(?:whats\s?app|telegram|instagram|snapchat|tiktok|wa\.me|t\.me|@[a-z0-9_.]{3,})/gi;
/** Arabic words for phone/contact terms used to flag requests like "اتصل 050..." */
const AR_CONTACT_RE = new RegExp(`(?:اتصل|اتصال|جوال|واتس|تلجرام|انستغرام|تيك توك|سناب)[^\\n]{0,20}[${DIGIT}]{3,}`, "g");

export type ContactFilterResult = { clean: string; blocked: boolean; reasons: string[] };

/** Mask email/phone/URL/social handles. Numbers below 7 digits (prices, quantities) are untouched. */
export function filterContactInfo(text: string): ContactFilterResult {
  const reasons = new Set<string>();
  let clean = String(text ?? "");
  const sub = (re: RegExp, tag: string, repl: string) => {
    clean = clean.replace(re, () => {
      reasons.add(tag);
      return repl;
    });
  };
  sub(EMAIL_RE, "email", "[email removed]");
  sub(URL_RE, "link", "[link removed]");
  sub(SOCIAL_RE, "social", "[contact removed]");
  // phone-like: require >= 8 digits total in the match to avoid masking quantities/years
  clean = clean.replace(PHONE_RE, (m) => {
    const digits = m.replace(NON_DIGIT_RE, "");
    if (digits.length >= 8) {
      reasons.add("phone");
      return "[number removed]";
    }
    return m;
  });
  clean = clean.replace(AR_CONTACT_RE, () => {
    reasons.add("contact_request");
    return "[contact request removed]";
  });
  return { clean, blocked: reasons.size > 0, reasons: [...reasons] };
}

/** Generic PII scrub used before sending text to an LLM. */
export function scrubPii(text: string): string {
  return filterContactInfo(text).clean;
}

const NAME_LIKE = /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}$/;

/** Check uploaded/typed strings for provider identity leakage (pre-award). */
export function containsIdentityLeak(text: string, identity: { displayName?: string | null; legalName?: string | null; email?: string | null; phone?: string | null }): boolean {
  const t = String(text ?? "").toLowerCase();
  for (const v of [identity.displayName, identity.legalName]) {
    if (!v) continue;
    const s = v.trim().toLowerCase();
    if (s.length >= 4 && t.includes(s)) return true;
  }
  if (identity.email && t.includes(identity.email.toLowerCase())) return true;
  if (identity.phone) {
    const d = normalizeDigits(identity.phone).replace(/\D/g, "");
    const textDigits = normalizeDigits(t).replace(/\D/g, "");
    if (d.length >= 8 && (textDigits.includes(d) || textDigits.includes(d.slice(-9)))) return true;
  }
  return false;
}

export { NAME_LIKE };
