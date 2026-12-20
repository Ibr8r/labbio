// Shared by the server catalog search and the client pickers.

/** Arabic/English search normalisation: hamza forms, taa marbuta, alif maqsura, diacritics, tatweel, case, punctuation. */
export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // tashkeel + superscript alif + tatweel
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
