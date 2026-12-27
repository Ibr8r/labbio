/**
 * L1: texts the platform itself writes into ordinary fields (a deleted account's name, the first warehouse, the
 * account-deletion ticket) are stored once, in Arabic only or as "عربي · English" / "عربي / English". Stored rows
 * are history and stay as they are; this picks the reader's language when they are shown.
 */
const KNOWN: Record<string, { ar: string; en: string }> = {
  "حساب محذوف": { ar: "حساب محذوف", en: "Deleted account" },
};

const ARABIC = /[\u0600-\u06FF]/;

/** One line "عربي · English" or "عربي / English" (Arabic first, no Arabic after) → the reader's side; anything else as is. */
function pickLine(line: string, locale: string): string {
  const m = line.match(/^(.*?[\u0600-\u06FF].*?)\s(?:·|\/)\s([^\u0600-\u06FF]*[A-Za-z][^\u0600-\u06FF]*)$/);
  if (!m) return line;
  const [, ar, en] = m;
  return locale === "ar" ? ar.trim() : en.trim();
}

export function sysText(value: string | null | undefined, locale: string): string {
  if (!value) return value ?? "";
  const known = KNOWN[value.trim()];
  if (known) return locale === "ar" ? known.ar : known.en;
  if (!ARABIC.test(value)) return value;
  return value.split("\n").map((l) => pickLine(l, locale)).join("\n");
}
