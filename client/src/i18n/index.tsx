import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { dict } from "./dict";
import { EXTRA_LANGS, type ExtraLang } from "./extraLangs";
import { sysText } from "@shared/systemText";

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
  /** L1: a text the platform stored for itself (deleted account, first warehouse, deletion ticket) in the reader's language */
  sys: (value: string | null | undefined) => string;
  /** Urdu or Hindi shown over the English interface (provider pages are translated; the rest stays in English). */
  extra: ExtraLang | null;
  setExtra: (l: ExtraLang | null) => void;
};

export type Bilingual = { nameAr?: string | null; nameEn?: string | null; labelAr?: string | null; labelEn?: string | null; ar?: string | null; en?: string | null };

const I18nContext = createContext<Ctx | null>(null);
const KEY = "labbio-locale";
const EXTRA_KEY = "labbio-extra-lang";

function initialExtra(): ExtraLang | null {
  try {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "ur" || q === "hi") return q;
    if (q === "ar" || q === "en") return null;
    const s = localStorage.getItem(EXTRA_KEY);
    return s === "ur" || s === "hi" ? s : null;
  } catch {
    return null;
  }
}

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
  const [extra, setExtraState] = useState<ExtraLang | null>(() => (defaultLocale ? null : initialExtra()));
  // Urdu and Hindi sit on top of the English interface (dates, numbers and anything untranslated stay in English)
  const [localeChosen, setLocaleState] = useState<Locale>(() => defaultLocale ?? initialLocale());
  const locale: Locale = extra ? "en" : localeChosen;
  const dir: "rtl" | "ltr" = extra ? EXTRA_LANGS[extra].dir : locale === "ar" ? "rtl" : "ltr";

  useEffect(() => {
    const html = document.documentElement;
    html.lang = extra ?? locale;
    html.dir = dir;
    document.title = locale === "ar" ? "لبيبد — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك" : "LabiBid — Tell us what you need. Let professionals compete for your business.";
  }, [locale, extra, dir]);

  const setExtra = useCallback((l: ExtraLang | null) => {
    setExtraState(l);
    try {
      if (l) localStorage.setItem(EXTRA_KEY, l);
      else localStorage.removeItem(EXTRA_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const setLocale = useCallback((l: Locale) => {
    setExtra(null);
    setLocaleState(l);
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* ignore */
    }
  }, [setExtra]);

  // the Urdu/Hindi table loads only when one of them is chosen; until it arrives the page reads in English (E2E-P1)
  const [inExtra, setInExtra] = useState<((l: ExtraLang, en: string) => string) | null>(null);
  useEffect(() => {
    if (!extra || inExtra) return;
    let live = true;
    void import("./extra").then((m) => { if (live) setInExtra(() => m.inExtra); });
    return () => { live = false; };
  }, [extra, inExtra]);
  const t = useCallback((key: string) => { const v = dict[locale].get(key) ?? dict.en.get(key) ?? key; return extra && inExtra ? inExtra(extra, v) : v; }, [locale, extra, inExtra]);
  const L = useCallback((ar: string | null | undefined, en: string | null | undefined) => (locale === "ar" ? (ar ?? "") : extra && inExtra ? inExtra(extra, en ?? "") : (en ?? "")), [locale, extra, inExtra]);
  const bi = useCallback((row: Bilingual | null | undefined) => (row ? (locale === "ar" ? row.nameAr ?? row.labelAr ?? row.ar ?? row.nameEn ?? row.labelEn ?? row.en ?? "" : row.nameEn ?? row.labelEn ?? row.en ?? row.nameAr ?? row.labelAr ?? row.ar ?? "") : ""), [locale]);

  const sys = useCallback((value: string | null | undefined) => sysText(value, locale), [locale]);
  const value = useMemo<Ctx>(
    () => ({ locale, dir, isRTL: dir === "rtl", setLocale, toggleLocale: () => setLocale(locale === "ar" ? "en" : "ar"), t, L, bi, sys, extra, setExtra }),
    [locale, dir, setLocale, t, L, bi, sys, extra, setExtra],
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
