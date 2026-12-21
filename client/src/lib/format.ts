import { TRPCClientError } from "@trpc/client";
import type { Locale } from "@/i18n";

const nfCache = new Map<string, Intl.NumberFormat>();
function nf(locale: string, opts: Intl.NumberFormatOptions) {
  const k = locale + JSON.stringify(opts);
  let f = nfCache.get(k);
  if (!f) {
    f = new Intl.NumberFormat(locale, opts);
    nfCache.set(k, f);
  }
  return f;
}

/** Numbers are always rendered with Latin digits so they read identically in both locales. */
export function fmtNum(v: number | string | null | undefined, digits?: number): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return "—";
  return nf("en-AE", digits === undefined ? { maximumFractionDigits: 4 } : { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
}

/** Money from a decimal string. Never uses floating point for display maths. */
export function fmtMoney(v: string | number | null | undefined, currency = "AED", digits = 2): string {
  if (v === null || v === undefined || v === "") return "—";
  const s = typeof v === "string" ? v : v.toFixed(digits);
  const n = Number(s);
  if (!Number.isFinite(n)) return "—";
  return `${currency} ${nf("en-AE", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)}`;
}

export function fmtPct(v: number | string | null | undefined, digits = 1): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return `${nf("en-AE", { maximumFractionDigits: digits }).format(n)}%`;
}

function intlLocale(locale: Locale) {
  // Gregorian calendar and Latin numerals in Arabic too: dates stay unambiguous.
  return locale === "ar" ? "ar-AE-u-ca-gregory-nu-latn" : "en-GB";
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(locale: string, opts: Intl.DateTimeFormatOptions) {
  const k = locale + JSON.stringify(opts);
  let f = dtfCache.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, opts);
    dtfCache.set(k, f);
  }
  return f;
}

export function fmtDate(d: Date | string | number | null | undefined, locale: Locale = "ar", withTime = false): string {
  if (!d) return "—";
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "—";
  return dtf(intlLocale(locale), { day: "2-digit", month: "short", year: "numeric", ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}) }).format(dt);
}

export function fmtDateTime(d: Date | string | number | null | undefined, locale: Locale = "ar") {
  return fmtDate(d, locale, true);
}

export function fmtRel(d: Date | string | number | null | undefined, locale: Locale = "ar", now = Date.now()): string {
  if (!d) return "—";
  const t = (d instanceof Date ? d : new Date(d)).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = Math.round((t - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale === "ar" ? "ar" : "en", { numeric: "auto" });
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day");
  if (abs < 86400 * 365) return rtf.format(Math.round(diff / (86400 * 30)), "month");
  return rtf.format(Math.round(diff / (86400 * 365)), "year");
}

/** Duration "2d 04:15:09" style, used by countdowns. Negative => "00:00:00". */
export function fmtDuration(ms: number): string {
  if (ms <= 0) return "00:00:00";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d > 0 ? `${d}d ` : ""}${p(h)}:${p(m)}:${p(sec)}`;
}

/** `datetime-local` input value from a Date (local time, no seconds). */
export function toLocalInput(d: Date | string | null | undefined): string {
  if (!d) return "";
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "";
  const off = dt.getTimezoneOffset() * 60000;
  return new Date(dt.getTime() - off).toISOString().slice(0, 16);
}

export function fromLocalInput(s: string): Date | undefined {
  if (!s) return undefined;
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? undefined : dt;
}

export function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))];
  return "\ufeff" + lines.join("\r\n");
}

export function downloadText(filename: string, text: string, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const ERR_MAP: Record<string, string> = {
  FORBIDDEN: "e.forbidden",
  UNAUTHORIZED: "e.loginRequired",
  TOO_MANY_REQUESTS: "e.tooMany",
  INTERNAL_SERVER_ERROR: "e.server",
};

/** Server messages a user can act on, shown in the interface language ({n} is the first captured value). */
const KNOWN_ERRORS: Array<[RegExp, string]> = [
  [/^Unverified companies can have up to (\d+) open requests/, "e.org.openLimit"],
  [/^The company's verification is (\w+)/, "e.org.renewFirst"],
  [/^This company is suspended/, "e.org.suspended"],
  [/^Your account must be verified before you can quote/, "e.verifyToQuote"],
  [/^Pick a service \(level 3\) or subcategory \(level 2\)/, "e.pickSubcategory"],
];

/** Human error message for any thrown value. trpc error codes map to dictionary keys. */
export function errMsg(e: unknown, t?: (k: string) => string): string {
  const tr = (k: string, fallback: string) => (t ? t(k) : fallback);
  if (e instanceof TRPCClientError) {
    const code = e.data?.code as string | undefined;
    for (const [re, key] of KNOWN_ERRORS) {
      const m = re.exec(e.message ?? "");
      if (m && t) return t(key).replace("{n}", m[1] ?? "");
    }
    if (code && ERR_MAP[code] && code !== "BAD_REQUEST") return tr(ERR_MAP[code], e.message);
    if (code === "NOT_FOUND") return e.message || tr("e.notFound", "Not found");
    return e.message || tr("e.generic", "Something went wrong");
  }
  if (e instanceof Error && e.message) return e.message;
  return tr("e.generic", "Something went wrong");
}

/** Truncate a ULID-ish id for display. */
export function shortId(id: string | null | undefined, n = 6) {
  return id ? id.slice(-n).toUpperCase() : "—";
}
