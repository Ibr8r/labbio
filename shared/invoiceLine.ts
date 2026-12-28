/**
 * The line an invoice is issued with is stored once, in English ("Invoice for LAB-PRJ-…"). Stored rows are the
 * document's history and stay as they are; this shows the reader the same line in Arabic. Any other text is as is.
 */
const RULES: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^Invoice for accepted work on (\S+)$/, (m) => `فاتورة الأعمال المقبولة في المشروع ${m[1]}`],
  [/^Payment claim for accepted work on (\S+)$/, (m) => `مطالبة دفع عن الأعمال المقبولة في المشروع ${m[1]}`],
  [/^Invoice for (LAB-\S+)$/, (m) => `فاتورة المشروع ${m[1]}`],
  [/^Payment claim for (LAB-\S+)$/, (m) => `مطالبة دفع للمشروع ${m[1]}`],
  [/^Payment stage (\d+) of (\d+): (.*) \((LAB-[^)]+)\)$/, (m) => `الدفعة ${m[1]} من ${m[2]}: ${m[3]} (${m[4]})`],
  [/^Maintenance period (\d+) \((\S+) – (\S+)\) for (\S+)$/, (m) => `فترة الصيانة ${m[1]} (${m[2]} – ${m[3]}) للمشروع ${m[4]}`],
];

export function invoiceLineText(description: string, locale: string): string {
  if (locale !== "ar") return description;
  for (const [re, ar] of RULES) { const m = description.match(re); if (m) return ar(m); }
  return description;
}
