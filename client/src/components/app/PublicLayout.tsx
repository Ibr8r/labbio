import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, ChevronDown, LayoutDashboard, LogIn, Menu, Moon, Plus, Sun, Languages, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, useScrollTop, useUserPrefs, type Workspace } from "@/lib/me";
import { useTheme } from "@/lib/theme";
import { CatIcon } from "./CatIcon";
import { Wordmark } from "./ui";
import { AnnouncementBanner } from "./AnnouncementBanner";
import { AccountSwitcher, NotificationsMenu, UserMenu } from "./HeaderMenus";

type TreeNode = { id: string; slug: string; nameAr: string; nameEn: string; icon: string | null; children: TreeNode[] };

function useTree() {
  return trpc.catalog.tree.useQuery(undefined, { staleTime: 5 * 60_000 });
}

function MegaMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { t, bi } = useI18n();
  const { data } = useTree();
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState<string | null>(null);
  const tree = (data ?? []) as TreeNode[];
  const active = tree.find((c) => c.id === cur) ?? tree[0];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-2 text-sm font-medium text-foreground/85 hover:bg-muted hover:text-foreground xl:px-3">
          {t("nav.categories")} <ChevronDown className="size-3.5 opacity-70" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(56rem,calc(100vw-2rem))] p-0" sideOffset={8}>
        <div className="grid max-h-[70vh] grid-cols-[16rem_1fr] overflow-hidden">
          <ul className="scroll-x max-h-[70vh] overflow-y-auto border-e border-border bg-muted/40 py-2">
            {tree.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/categories/${c.slug}`}
                  onClick={() => {
                    setOpen(false);
                    onNavigate?.();
                  }}
                  onMouseEnter={() => setCur(c.id)}
                  onFocus={() => setCur(c.id)}
                  className={cn("flex items-center gap-2.5 px-4 py-2 text-sm hover:bg-card", active?.id === c.id && "bg-card font-semibold text-navy dark:text-white")}
                >
                  <CatIcon name={c.icon} className="size-4 text-teal" />
                  <span className="truncate">{bi(c)}</span>
                </Link>
              </li>
            ))}
          </ul>
          {active && (
            <div className="scroll-x max-h-[70vh] overflow-y-auto p-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-base font-bold">{bi(active)}</h3>
                <Link
                  href={`/categories/${active.slug}`}
                  className="text-sm font-medium text-teal hover:underline"
                  onClick={() => {
                    setOpen(false);
                    onNavigate?.();
                  }}
                >
                  {t("a.view")}
                </Link>
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                {active.children.map((sub) => (
                  <div key={sub.id} className="min-w-0">
                    <Link
                      href={`/categories/${sub.slug}`}
                      className="text-sm font-semibold text-foreground hover:text-teal"
                      onClick={() => {
                        setOpen(false);
                        onNavigate?.();
                      }}
                    >
                      {bi(sub)}
                    </Link>
                    <ul className="mt-1 space-y-0.5">
                      {sub.children.slice(0, 6).map((svc) => (
                        <li key={svc.id}>
                          <Link
                            href={`/categories/${svc.slug}`}
                            className="block truncate text-[13px] text-muted-foreground hover:text-foreground"
                            onClick={() => {
                              setOpen(false);
                              onNavigate?.();
                            }}
                          >
                            {bi(svc)}
                          </Link>
                        </li>
                      ))}
                      {sub.children.length > 6 && <li className="text-xs text-muted-foreground/80">+{sub.children.length - 6}</li>}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Footer() {
  const { t, L, locale, setLocale } = useI18n();
  const { data } = useTree();
  const pages = trpc.cms.pages.useQuery(undefined, { staleTime: 10 * 60_000 });
  const tree = ((data ?? []) as TreeNode[]).slice(0, 8);
  const legal = (pages.data ?? []).filter((p) => p.kind === "legal" || p.kind === "policy");
  const help = (pages.data ?? []).filter((p) => p.kind === "help");
  return (
    <footer data-site-chrome className="mt-20 border-t border-border bg-navy text-slate-200 dark:bg-navy-900">
      <div className="container grid gap-10 py-12 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-3">
          <Wordmark inverted />
          <p className="text-sm leading-relaxed text-slate-300">{t("app.tagline")}</p>
          <p className="text-xs leading-relaxed text-slate-400">{t("f.disclaimer")}</p>
        </div>
        <div>
          <p className="kicker mb-3 text-slate-400">{t("nav.categories")}</p>
          <ul className="space-y-2 text-sm">
            {tree.map((c) => (
              <li key={c.id}>
                <Link href={`/categories/${c.slug}`} className="hover:text-white">
                  {locale === "ar" ? c.nameAr : c.nameEn}
                </Link>
              </li>
            ))}
            <li>
              <Link href="/categories" className="font-medium text-teal-300 hover:text-white">
                {t("a.all")}
              </Link>
            </li>
          </ul>
        </div>
        <div>
          <p className="kicker mb-3 text-slate-400">{L("المنصة", "Platform")}</p>
          <ul className="space-y-2 text-sm">
            <li>
              <Link href="/how-it-works" className="hover:text-white">
                {t("nav.howItWorks")}
              </Link>
            </li>
            <li>
              <Link href="/business" className="hover:text-white">
                {t("nav.forBusiness")}
              </Link>
            </li>
            <li>
              <Link href="/packages" className="hover:text-white">
                {t("nav.packagesBrowse")}
              </Link>
            </li>
            <li>
              <Link href="/providers/join" className="hover:text-white">
                {t("nav.forProviders")}
              </Link>
            </li>
            <li>
              <Link href="/suppliers/join" className="hover:text-white">
                {t("nav.forSuppliers")}
              </Link>
            </li>
            <li>
              <Link href="/help" className="hover:text-white">
                {t("nav.help")}
              </Link>
            </li>
            {help.map((p) => (
              <li key={p.slug}>
                <Link href={`/page/${p.slug}`} className="hover:text-white">
                  {locale === "ar" ? p.titleAr : p.titleEn}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="kicker mb-3 text-slate-400">{t("f.legal")}</p>
          <ul className="space-y-2 text-sm">
            {legal.map((p) => (
              <li key={p.slug}>
                <Link href={`/page/${p.slug}`} className="hover:text-white">
                  {locale === "ar" ? p.titleAr : p.titleEn}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10">
        <div className="container flex flex-col items-start justify-between gap-3 py-5 text-xs text-slate-400 sm:flex-row sm:items-center">
          <p>
            © <span className="num">{new Date().getFullYear()}</span> {L("لبيبد", "LabiBid")}. {t("f.rights")}. {t("flags.free")}
          </p>
          <Link href="/status" className="hover:text-white" data-testid="footer-status">{L("حالة المنصة", "Platform status")}</Link>
          <div className="flex items-center gap-2" role="group" aria-label={t("f.langs")}>
            <button type="button" onClick={() => setLocale("ar")} className={cn("rounded px-2 py-1 hover:text-white", locale === "ar" && "bg-white/10 text-white")} lang="ar">
              العربية
            </button>
            <button type="button" onClick={() => setLocale("en")} className={cn("rounded px-2 py-1 hover:text-white", locale === "en" && "bg-white/10 text-white")} lang="en">
              English
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}

export function PublicLayout({ children }: { children: ReactNode }) {
  const { t, dir } = useI18n();
  const [sheet, setSheet] = useState(false);
  const me = trpc.auth.me.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const { data: tree } = useTree();
  const { toggleLocale, locale } = useI18n();
  const { theme, toggle } = useTheme();
  useUserPrefs();
  useScrollTop();
  const [loc] = useLocation();
  const boot = useMe();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const links = useMemo(
    () => [
      { to: "/how-it-works", label: t("nav.howItWorks") },
      { to: "/business", label: t("nav.forBusiness") },
      { to: "/providers/join", label: t("nav.forProviders") },
      { to: "/suppliers/join", label: t("nav.forSuppliers") },
      { to: "/help", label: t("nav.help") },
    ],
    [t],
  );
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <a href="#main" className="skip-link">
        {locale === "ar" ? "تخطَّ إلى المحتوى" : "Skip to content"}
      </a>
      <AnnouncementBanner />
      <header data-site-chrome className={cn("sticky top-0 z-40 border-b bg-white/95 backdrop-blur transition-shadow dark:bg-card/95", scrolled ? "border-border shadow-[0_6px_24px_-16px_rgba(11,30,53,0.35)]" : "border-transparent")}>
        <div className="container flex h-16 items-center gap-2 sm:gap-3">
          <Button variant="ghost" size="icon" className="xl:hidden" onClick={() => setSheet(true)} aria-label={locale === "ar" ? "القائمة" : "Menu"}>
            <Menu className="size-5" />
          </Button>
          <Link href="/" aria-label="LabiBid">
            <Wordmark />
          </Link>
          <nav className="ms-4 hidden items-center gap-1 xl:flex" aria-label={locale === "ar" ? "الرئيسية" : "Main"}>
            <MegaMenu />
            {links.map((l) => (
              <Link key={l.to} href={l.to} className={cn("whitespace-nowrap rounded-md px-2.5 py-2 text-sm font-medium hover:bg-muted", loc === l.to ? "text-teal" : "text-foreground/85")}>
                {l.label}
              </Link>
            ))}
          </nav>
          <div className="ms-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
            <Button variant="ghost" size="icon" onClick={toggleLocale} aria-label={locale === "ar" ? "English" : "العربية"}>
              <Languages className="size-5" />
            </Button>
            <Button variant="ghost" size="icon" className="hidden sm:inline-flex" onClick={toggle} aria-label={theme === "dark" ? (locale === "ar" ? "الوضع الفاتح" : "Light mode") : (locale === "ar" ? "الوضع الداكن" : "Dark mode")}>
              {theme === "dark" ? <Sun className="size-5" /> : <Moon className="size-5" />}
            </Button>
            {me.data ? (
              <>
                <NotificationsMenu ws={(boot.data?.settings?.activeWorkspace as Workspace) ?? "buyer"} />
                {boot.data && <AccountSwitcher ws={(boot.data.settings?.activeWorkspace as Workspace) ?? "buyer"} className="hidden md:flex" />}
                <Button asChild variant="ghost" size="icon" className="md:hidden max-[359px]:hidden" aria-label={t("nav.dashboard")}><Link href="/app"><LayoutDashboard className="size-5" aria-hidden /></Link></Button>
                <UserMenu name={boot.data?.user.name ?? me.data.name ?? null} email={boot.data?.user.email ?? null} />
              </>
            ) : (
              <Button asChild variant="ghost" size="sm" className="hidden px-2.5 sm:inline-flex">
                <Link href="/login">
                  <LogIn className="size-4 rtl:rotate-180" aria-hidden /> {t("nav.login")}
                </Link>
              </Button>
            )}
            {loc !== "/request" && (
              <Button asChild size="sm" className={cn("ms-1 h-9 shrink-0 rounded-lg bg-teal text-white hover:bg-teal-600 sm:px-4", me.data ? "w-9 px-0 sm:w-auto" : "px-3")}>
                <Link href="/request" aria-label={locale === "ar" ? "اطلب خدمة" : "Request a service"}>
                  {me.data && <Plus className="size-5 sm:hidden" aria-hidden />}
                  <span className={cn(me.data && "hidden sm:inline")}>{locale === "ar" ? "اطلب خدمة" : <><span className="sm:hidden">Request</span><span className="hidden sm:inline">Request a service</span></>}</span>
                  <ArrowUpRight className="hidden size-4 rtl:-scale-x-100 sm:block" aria-hidden />
                </Link>
              </Button>
            )}
          </div>
        </div>
      </header>

      <main id="main" className="min-h-[calc(100svh-4rem)] flex-1">
        {children}
      </main>
      <Footer />

      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side={dir === "rtl" ? "right" : "left"} className="w-80 overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="flex items-center justify-between text-start">
              <Wordmark />
              <button type="button" aria-label="close" onClick={() => setSheet(false)}>
                <X className="size-5" />
              </button>
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-4 px-4">
            {!me.data && (
              <Link href="/login" className="flex items-center gap-2 text-base font-semibold text-teal" onClick={() => setSheet(false)}>
                <LogIn className="size-4 rtl:rotate-180" aria-hidden /> {t("nav.login")}
              </Link>
            )}
            <button type="button" className="flex items-center gap-2 text-base font-medium sm:hidden" onClick={toggle}>
              {theme === "dark" ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />} {theme === "dark" ? (locale === "ar" ? "الوضع الفاتح" : "Light mode") : (locale === "ar" ? "الوضع الداكن" : "Dark mode")}
            </button>
            {links.map((l) => (
              <Link key={l.to} href={l.to} className="block text-base font-medium" onClick={() => setSheet(false)}>
                {l.label}
              </Link>
            ))}
            <p className="kicker">{t("nav.categories")}</p>
            <ul className="space-y-1.5">
              {((tree ?? []) as TreeNode[]).map((c) => (
                <li key={c.id}>
                  <Link href={`/categories/${c.slug}`} className="flex items-center gap-2 text-sm" onClick={() => setSheet(false)}>
                    <CatIcon name={c.icon} className="size-4 text-teal" /> {locale === "ar" ? c.nameAr : c.nameEn}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
