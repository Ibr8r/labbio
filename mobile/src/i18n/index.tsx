import { reloadAppAsync } from "expo";
import { getLocales } from "expo-localization";
import { createContext, use, useMemo, type ReactNode } from "react";
import { I18nManager, Platform } from "react-native";
import { dict } from "@labbio/dict";
import { prefs } from "@/native/storage";

export type Locale = "ar" | "en";

/**
 * The layout direction is native and is read once at start, so changing language restarts the app's JS.
 * Returns true when a restart was started and nothing should be drawn yet.
 */
export async function applyDirection(locale: Locale): Promise<boolean> {
  const rtl = locale === "ar";
  if (Platform.OS === "web") {
    document.documentElement.dir = rtl ? "rtl" : "ltr";
    document.documentElement.lang = locale;
    return false;
  }
  I18nManager.allowRTL(rtl);
  I18nManager.forceRTL(rtl);
  if (I18nManager.isRTL === rtl) {
    await prefs.set("rtlTried", "");
    return false;
  }
  // one restart per change: a host that ignores the setting (Expo Go can) must not restart for ever
  if ((await prefs.get("rtlTried")) === locale) return false;
  await prefs.set("rtlTried", locale);
  await reloadAppAsync("language direction");
  return true;
}

/** The saved choice, else the phone's language, else Arabic. */
export async function initialLocale(): Promise<Locale> {
  const saved = await prefs.get("locale");
  if (saved === "ar" || saved === "en") return saved;
  return getLocales()[0]?.languageCode === "en" ? "en" : "ar";
}

type I18n = { locale: Locale; t: (key: string) => string; L: (ar: string, en: string) => string; setLocale: (l: Locale) => Promise<void> };
const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ locale, onChange, children }: { locale: Locale; onChange: (l: Locale) => void; children: ReactNode }) {
  const value = useMemo<I18n>(
    () => ({
      locale,
      t: (key) => dict[locale].get(key) ?? dict.en.get(key) ?? key,
      L: (ar, en) => (locale === "ar" ? ar : en),
      setLocale: async (l) => {
        await prefs.set("locale", l);
        await prefs.set("rtlTried", "");
        if (!(await applyDirection(l))) onChange(l);
      },
    }),
    [locale, onChange],
  );
  return <Ctx value={value}>{children}</Ctx>;
}

export function useI18n() {
  const v = use(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}
