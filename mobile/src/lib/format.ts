/** Dates and money as the site shows them: UAE time, Latin digits. */
const DUBAI_MS = 4 * 3600_000;
const AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Written out rather than left to Intl, which differs between iOS and Android engines. */
export function formatDate(d: Date, locale: "ar" | "en"): string {
  const v = new Date(d.getTime() + DUBAI_MS); // the UAE has no daylight saving
  const two = (n: number) => String(n).padStart(2, "0");
  return `${v.getUTCDate()} ${(locale === "ar" ? AR : EN)[v.getUTCMonth()]} ${v.getUTCFullYear()}${locale === "ar" ? "،" : ","} ${two(v.getUTCHours())}:${two(v.getUTCMinutes())}`;
}

/** Works on the decimal string, never on a float. */
export function groupDigits(amount: string): string {
  const [i, f] = amount.split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f && /[1-9]/.test(f) ? `.${f}` : "");
}

export function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
