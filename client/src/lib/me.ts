import { useEffect, useMemo } from "react";
import { orgName } from "@/lib/orgName";
import { useLocation } from "wouter";
import { settleScroll } from "@/lib/listContext";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { useTheme, type Theme } from "@/lib/theme";

/** Signed-in actor bootstrap (roles, provider profile, memberships, settings). Cached across pages. */
export function useMe() {
  // Public pages call useMe() to show "Sign in" instead of "Post a request". auth.me is public and returns null for guests;
  // me.bootstrap is a protected procedure, so it is only queried once a session exists (no "Please login" errors for guests).
  const auth = trpc.auth.me.useQuery(undefined, { retry: false, refetchOnWindowFocus: false, staleTime: 60_000 });
  const boot = trpc.me.bootstrap.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    enabled: Boolean(auth.data),
  });
  const { locale } = useI18n();
  // company names follow the interface language everywhere the user's own companies are listed
  const data = useMemo(
    () => (boot.data ? { ...boot.data, memberships: boot.data.memberships.map((m) => ({ ...m, name: orgName(m, locale) })) } : boot.data),
    [boot.data, locale],
  );
  if (auth.isLoading) {
    return { ...boot, data: undefined, isLoading: true };
  }
  if (!auth.data) {
    return { ...boot, data: undefined, isLoading: false };
  }
  return { ...boot, data };
}

export type Workspace = "buyer" | "provider" | "company" | "supplier" | "admin";

/** Provider pages are shared with the merchant workspace: links stay under /supplier when opened there. */
export function providerBase(): "/provider" | "/supplier" {
  return typeof window !== "undefined" && window.location.pathname.startsWith("/supplier") ? "/supplier" : "/provider";
}

export function workspaceOf(path: string): Workspace {
  if (path.startsWith("/provider")) return "provider";
  if (path.startsWith("/company")) return "company";
  if (path.startsWith("/supplier")) return "supplier";
  if (path.startsWith("/admin")) return "admin";
  return "buyer";
}

/** Apply the user's stored locale + theme once bootstrap arrives (local choice still wins afterwards). */
export function useUserPrefs() {
  const me = useMe();
  const { locale, setLocale, extra } = useI18n();
  const { theme, setTheme } = useTheme();
  const s = me.data?.settings;
  const serverLocale = s?.locale as "ar" | "en" | undefined;
  const serverTheme = s?.theme as Theme | undefined;
  useEffect(() => {
    // Urdu or Hindi chosen on this device (picker or ?lang=) wins over the account's stored Arabic/English
    if (!serverLocale || serverLocale === locale || extra) return;
    let local: string | null = null;
    try {
      local = localStorage.getItem("labbio-locale");
    } catch {
      /* ignore */
    }
    if (!local) setLocale(serverLocale);
  }, [serverLocale, locale, setLocale, extra]);
  useEffect(() => {
    if (!serverTheme || serverTheme === theme) return;
    let local: string | null = null;
    try {
      local = localStorage.getItem("labbio-theme");
    } catch {
      /* ignore */
    }
    if (!local) setTheme(serverTheme);
  }, [serverTheme, theme, setTheme]);
}

/** Scroll to top on route change. */
/** Top of the page on a new page; the saved place when going back (WF-3, lib/listContext). */
export function useScrollTop() {
  const [loc] = useLocation();
  useEffect(() => {
    settleScroll();
  }, [loc]);
}

export function useNoIndex(on = true) {
  useEffect(() => {
    if (!on) return;
    let meta = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    const prev = meta?.content;
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "robots";
      document.head.appendChild(meta);
    }
    meta.content = "noindex, nofollow";
    return () => {
      if (meta) meta.content = prev ?? "";
    };
  }, [on]);
}
