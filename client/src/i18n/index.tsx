import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { dict } from "./dict";

export type Locale = "ar" | "en";

type Ctx = {
  locale: Locale;
  dir: "rtl" | "ltr";
  isRTL: boolean;
  setLocale: (l: Locale) => void;
  toggleLocale: () => void;
  /** translate a dictionary key; optional {vars} are appended as "k=v" fallback */
  t: (key: string) => string;
  /** one-off bilingual string */
  L: (ar: string | null | undefined, en: string | null | undefined) => string;
  /** pick the right field of a bilingual DB row (nameAr/nameEn, labelAr/labelEn or ar/en) */
  bi: (row: Bilingual | null | undefined) => string;
};

export type Bilingual = { nameAr?: string | null; nameEn?: string | null; labelAr?: string | null; labelEn?: string | null; ar?: string | null; en?: string | null };

const I18nContext = createContext<Ctx | null>(null);
const KEY = "labbio-locale";

function initialLocale(): Locale {
  try {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "en" || q === "ar") return q;
    const s = localStorage.getItem(KEY);
    if (s === "en" || s === "ar") return s;
    // Arabic first for everyone; English only when the person chooses it (the language button or ?lang=en)
    return "ar";
  } catch {
    return "ar";
  }
}

export function I18nProvider({ children, defaultLocale }: { children: ReactNode; defaultLocale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(() => defaultLocale ?? initialLocale());

  useEffect(() => {
    const html = document.documentElement;
    html.lang = locale;
    html.dir = locale === "ar" ? "rtl" : "ltr";
    document.title = locale === "ar" ? "labbio — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك" : "labbio — Tell us what you need. Let professionals compete for your business.";
  }, [locale]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* ignore */
    }
  }, []);

  const t = useCallback((key: string) => dict[locale].get(key) ?? dict.en.get(key) ?? key, [locale]);
  const L = useCallback((ar: string | null | undefined, en: string | null | undefined) => (locale === "ar" ? (ar ?? "") : (en ?? "")), [locale]);
  const bi = useCallback((row: Bilingual | null | undefined) => (row ? (locale === "ar" ? row.nameAr ?? row.labelAr ?? row.ar ?? row.nameEn ?? row.labelEn ?? row.en ?? "" : row.nameEn ?? row.labelEn ?? row.en ?? row.nameAr ?? row.labelAr ?? row.ar ?? "") : ""), [locale]);

  const value = useMemo<Ctx>(
    () => ({ locale, dir: locale === "ar" ? "rtl" : "ltr", isRTL: locale === "ar", setLocale, toggleLocale: () => setLocale(locale === "ar" ? "en" : "ar"), t, L, bi }),
    [locale, setLocale, t, L, bi],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): Ctx {
  const c = useContext(I18nContext);
  if (!c) throw new Error("useI18n must be used inside I18nProvider");
  return c;
}

/** Short helpers: const { L, t, bi, locale, dir } = useI18n() */
export function useL() {
  return useI18n().L;
}

export function statusLabel(t: (k: string) => string, kind: "request" | "quote" | "project" | "contract" | "invoice" | "payment" | "verif" | "dispute" | "ticket" | "auction", status: string): string {
  return t(`st.${kind}.${status}`);
}
