/**
 * The extra interface languages and their direction. Small on purpose: the translations themselves (extra.ts)
 * load only when one of these languages is chosen (E2E-P1).
 */
export type ExtraLang = "ur" | "hi";
export const EXTRA_LANGS: Record<ExtraLang, { name: string; dir: "rtl" | "ltr" }> = {
  ur: { name: "اردو", dir: "rtl" },
  hi: { name: "हिन्दी", dir: "ltr" },
};
