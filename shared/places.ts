/** The seven emirates with the short address used in public service pages (/categories/<service>/<emirate>). */
export const EMIRATE_PLACES = [
  { code: "AUH", slug: "abu-dhabi", ar: "أبوظبي", en: "Abu Dhabi" },
  { code: "DXB", slug: "dubai", ar: "دبي", en: "Dubai" },
  { code: "SHJ", slug: "sharjah", ar: "الشارقة", en: "Sharjah" },
  { code: "AJM", slug: "ajman", ar: "عجمان", en: "Ajman" },
  { code: "UAQ", slug: "umm-al-quwain", ar: "أم القيوين", en: "Umm Al Quwain" },
  { code: "RAK", slug: "ras-al-khaimah", ar: "رأس الخيمة", en: "Ras Al Khaimah" },
  { code: "FUJ", slug: "fujairah", ar: "الفجيرة", en: "Fujairah" },
] as const;

export type EmiratePlace = (typeof EMIRATE_PLACES)[number];

/** By address slug ("dubai") or code ("DXB"), any letter case. */
export function findPlace(key: string | null | undefined): EmiratePlace | null {
  if (!key) return null;
  const k = key.trim().toLowerCase();
  return EMIRATE_PLACES.find((p) => p.slug === k || p.code.toLowerCase() === k) ?? null;
}

/** "/categories/<slug>" or "/categories/<slug>/<emirate>". */
export function servicePagePath(categorySlug: string, emirate?: string | null): string {
  const p = findPlace(emirate);
  return p ? `/categories/${categorySlug}/${p.slug}` : `/categories/${categorySlug}`;
}
