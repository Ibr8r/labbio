/**
 * Unit normalisation for the market index: free-text units on request and offer lines (Arabic or English, with or
 * without abbreviations) map to one standard unit and a factor. A price "per unit" is divided by the factor, so
 * "100 AED per 10 m" becomes "10 AED per m". An unknown unit returns null and the line is left out of unit-based cells
 * (it is never guessed).
 */
export type StdUnit = "m2" | "m" | "m3" | "kg" | "ton" | "l" | "piece" | "hour" | "day" | "week" | "month" | "visit" | "trip" | "set";

const ALIASES: Array<[StdUnit, number, string[]]> = [
  ["m2", 1, ["m2", "m²", "sqm", "sq m", "sq.m", "square meter", "square metre", "square meters", "square metres", "م2", "م²", "متر مربع", "مترمربع", "متر٢"]],
  ["m", 1, ["m", "meter", "metre", "meters", "metres", "lm", "linear meter", "م", "متر", "متر طولي", "م.ط"]],
  ["m3", 1, ["m3", "m³", "cbm", "cubic meter", "cubic metre", "م3", "م³", "متر مكعب"]],
  ["kg", 1, ["kg", "kgs", "kilo", "kilogram", "kilograms", "كجم", "كغ", "كيلو", "كيلوغرام", "كيلوجرام"]],
  ["kg", 1000, ["ton", "tons", "tonne", "tonnes", "t", "طن"]],
  ["l", 1, ["l", "ltr", "litre", "liter", "litres", "liters", "لتر"]],
  ["piece", 1, ["piece", "pieces", "pc", "pcs", "unit", "units", "ea", "each", "no", "nos", "item", "items", "قطعة", "قطع", "حبة", "حبه", "وحدة", "عدد"]],
  ["piece", 12, ["dozen", "dz", "دزينة", "درزن"]],
  ["hour", 1, ["hour", "hours", "hr", "hrs", "h", "ساعة", "ساعه", "ساعات"]],
  ["day", 1, ["day", "days", "d", "يوم", "أيام", "ايام", "يومي"]],
  ["week", 1, ["week", "weeks", "wk", "أسبوع", "اسبوع", "أسابيع"]],
  ["month", 1, ["month", "months", "mo", "شهر", "أشهر", "اشهر", "شهري"]],
  ["visit", 1, ["visit", "visits", "زيارة", "زيارات"]],
  ["trip", 1, ["trip", "trips", "load", "loads", "رحلة", "نقلة", "حمولة"]],
  ["set", 1, ["set", "sets", "lot", "lump", "ls", "job", "طقم", "مجموعة", "مقطوعية", "مقطوع"]],
];

const MAP = new Map<string, { unit: StdUnit; factor: number }>();
for (const [unit, factor, names] of ALIASES) for (const n of names) MAP.set(n, { unit: unit === "ton" ? "kg" : unit, factor });

const clean = (s: string) => s.toLowerCase().replace(/[()\[\]]/g, " ").replace(/\s+/g, " ").replace(/^(per|لكل|كل|\/)\s*/, "").replace(/\.$/, "").trim();

/** "متر مربع" → {unit:"m2", factor:1}; "10 m" → {unit:"m", factor:10}; unknown → null. */
export function normalizeUnit(raw: string | null | undefined): { unit: StdUnit; factor: number } | null {
  if (!raw) return null;
  let s = clean(String(raw));
  if (!s) return null;
  let mult = 1;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(.+)$/);
  if (m) { mult = Number(m[1]); s = m[2].trim(); }
  if (!(mult > 0)) return null;
  const hit = MAP.get(s);
  return hit ? { unit: hit.unit, factor: hit.factor * mult } : null;
}

/** Rental period unit → one standard period ("day" | "week" | "month"), or null. */
export function normalizePeriod(raw: string | null | undefined): "day" | "week" | "month" | null {
  const u = normalizeUnit(raw);
  return u && (u.unit === "day" || u.unit === "week" || u.unit === "month") && u.factor === 1 ? u.unit : null;
}
