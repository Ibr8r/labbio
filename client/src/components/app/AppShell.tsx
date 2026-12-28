import type { CSSProperties } from "react";
import { clearInvite, pendingInvite } from "@/lib/invite";
import { signInMethodsText, useSignInMethods } from "@/lib/signInMethods";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { TermsGate } from "./TermsGate";
import { Link, useLocation, useSearch } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { syncRequestAccount } from "@/lib/requestAccount";
import {
  Building2,
  CreditCard,
  FileText,
  Gavel,
  Gauge,
  HelpCircle,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Package,
  PenLine,
  ScrollText,
  Search,
  ShieldCheck,
  Store,
  Sun,
  Users,
  Wallet,
  Workflow,
  Flag,
  Settings,
  Library,
  Ticket,
  Scale,
  ClipboardList,
  Network,
  Landmark,
  AlertOctagon,
  LogIn,
  Home,
  Languages,
  Sparkles,
  Warehouse,
  Truck,
  Undo2,
  BarChart3,
  type LucideIcon,
  BellRing, ChevronDown, FileSignature, UserPlus, Tags, UsersRound, KeyRound, ShieldAlert, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { MY_SETTINGS, SETTINGS, SectionTabs, SettingsFrame, accountHref, accountPageWs, hubOf, hubTabs, isSettingsPath, settingsPaths } from "./SettingsTabs";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, useNoIndex, useScrollTop, useUserPrefs, workspaceOf, type Workspace } from "@/lib/me";
import { useTheme } from "@/lib/theme";
import { Note, PageSkeleton, Wordmark } from "./ui";
import { AnnouncementBanner } from "./AnnouncementBanner";
import { ViewAsBanner } from "./ViewAsBanner";
import { CancelCreate } from "./CancelCreate";
import { AccountSwitcher, NotificationsMenu, UserMenu, useAccountKey, useCurrentAccount } from "./HeaderMenus";
import { WorkspaceTour } from "./Tour";
import { QuickSearch, type SearchPage } from "./QuickSearch";
import { AskLabiBid } from "./AskLabiBid";
import { TOURS } from "@/lib/tours";

/**
 * group: the sidebar section an item belongs to (WF-3). The first three items (dashboard, waiting for you, my transactions)
 * have no group; each functional section below is a heading that can be folded. Every page keeps its own address.
 */
type NavGroup = "buy" | "sell" | "ops" | "supply" | "money" | "team";
type NavItem = { to: string; labelKey: string; icon: LucideIcon; end?: boolean; badge?: "pending"; shortKey?: string; /** place in the mobile bottom bar (1–4); none = only in the menu */ mobile?: number; also?: string[]; group?: NavGroup; /** shown only when the server says the part is on for the account in use (the server still refuses every call) */ gate?: "market" };
const GROUP_LABEL: Record<NavGroup, [string, string]> = {
  buy: ["المشتريات والمنافسات", "Purchasing & competitions"], sell: ["المنافسات والعروض", "Competitions & offers"],
  ops: ["المشاريع والعمليات", "Projects & operations"], supply: ["التوريد والتسليم", "Supply & delivery"],
  money: ["العقود والمالية", "Contracts & finance"], team: ["الإدارة", "Administration"],
};
const NAV: Record<Workspace, NavItem[]> = {
  buyer: [
    { to: "/app", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort", mobile: 1 },
    { to: "/app/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort", mobile: 2 },
    { to: "/app/transactions", labelKey: "nav.transactions", icon: Workflow, shortKey: "nav.transactionsShort", mobile: 3 },
    { to: "/app/requests", labelKey: "nav.requests", icon: ClipboardList, mobile: 4, group: "buy" },
    { to: "/app/neighbourhood", labelKey: "nav.neighbourhood", icon: UsersRound, group: "buy" },
    { to: "/app/sites", labelKey: "nav.sites", icon: Home, group: "buy" },
    { to: "/app/market", labelKey: "nav.market", icon: BarChart3, group: "buy", gate: "market" },
    { to: "/app/projects", labelKey: "nav.projectsMine", icon: Package, group: "ops" },
    { to: "/app/warranties", labelKey: "nav.warranties", icon: ShieldCheck, group: "ops" },
    { to: "/app/contracts", labelKey: "nav.contracts", icon: ScrollText, group: "money" },
    { to: "/app/invoices", labelKey: "nav.finance", icon: Wallet, group: "money" },
  ],
  provider: [
    { to: "/provider", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort", mobile: 1 },
    { to: "/provider/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort", mobile: 2 },
    { to: "/provider/transactions", labelKey: "nav.transactions", icon: Workflow, shortKey: "nav.transactionsShort", mobile: 4 },
    { to: "/provider/opportunities", labelKey: "nav.oppsHub", icon: Search, shortKey: "nav.opportunitiesShort", mobile: 3, group: "sell" },
    { to: "/provider/quotes", labelKey: "nav.quotes", icon: PenLine, group: "sell" },
    { to: "/provider/packages", labelKey: "nav.packages", icon: Tags, group: "sell" },
    { to: "/provider/neighbourhood", labelKey: "nav.neighbourhood", icon: UsersRound, group: "sell" },
    { to: "/provider/market", labelKey: "nav.market", icon: BarChart3, group: "sell", gate: "market" },
    { to: "/provider/projects", labelKey: "nav.projects", icon: Package, group: "ops" },
    { to: "/provider/sourcing", labelKey: "nav.sourcing", icon: Truck, group: "ops" },
    { to: "/provider/warranties", labelKey: "nav.warrantiesGiven", icon: ShieldCheck, group: "ops" },
    { to: "/provider/contracts", labelKey: "nav.contracts", icon: ScrollText, group: "money" },
    { to: "/provider/invoices", labelKey: "nav.finance", icon: Wallet, group: "money" },
  ],
  company: [
    { to: "/company", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort", mobile: 1 },
    { to: "/company/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort", mobile: 2 },
    { to: "/company/transactions", labelKey: "nav.transactions", icon: Workflow, shortKey: "nav.transactionsShort", mobile: 3 },
    { to: "/company/requests", labelKey: "nav.purchasing", icon: ClipboardList, shortKey: "nav.requestsShortCo", mobile: 4, group: "buy" },
    { to: "/company/market", labelKey: "nav.market", icon: BarChart3, group: "buy", gate: "market" },
    { to: "/company/projects", labelKey: "nav.projects", icon: Package, group: "ops" },
    { to: "/company/warranties", labelKey: "nav.warrantiesCo", icon: ShieldCheck, group: "ops" },
    { to: "/company/contracts", labelKey: "nav.contractsLpo", icon: ScrollText, group: "money" },
    { to: "/company/invoices", labelKey: "nav.finance", icon: CreditCard, group: "money" },
    { to: "/company/approvals", labelKey: "nav.teamHub", icon: Users, shortKey: "nav.approvals", group: "team" },
  ],
  supplier: [
    { to: "/supplier", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort", mobile: 1 },
    { to: "/supplier/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort", mobile: 2 },
    { to: "/supplier/transactions", labelKey: "nav.transactions", icon: Workflow, shortKey: "nav.transactionsShort", mobile: 4 },
    { to: "/supplier/opportunities", labelKey: "nav.oppsHub", icon: Search, shortKey: "nav.opportunitiesShort", group: "sell" },
    { to: "/supplier/quotes", labelKey: "nav.quotes", icon: PenLine, group: "sell" },
    { to: "/supplier/catalog", labelKey: "nav.store", icon: Library, shortKey: "nav.catalogShort", group: "sell" },
    { to: "/supplier/market", labelKey: "nav.market", icon: BarChart3, group: "sell", gate: "market" },
    { to: "/supplier/orders", labelKey: "nav.ordersHub", icon: Truck, shortKey: "nav.ordersShort", mobile: 3, group: "supply" },
    { to: "/supplier/projects", labelKey: "nav.supplyProjects", icon: Package, group: "supply" },
    { to: "/supplier/warranties", labelKey: "nav.warrantiesGiven", icon: ShieldCheck, group: "supply" },
    { to: "/supplier/contracts", labelKey: "nav.contracts", icon: ScrollText, group: "money" },
    { to: "/supplier/invoices", labelKey: "nav.finance", icon: Wallet, group: "money" },
  ],
  admin: [
    { to: "/admin", labelKey: "nav.dashboard", icon: Gauge, end: true },
    { to: "/admin/requests", labelKey: "nav.adminRequests", icon: ClipboardList },
    { to: "/admin/organizations", labelKey: "nav.organizations", icon: Building2 },
    { to: "/admin/operations", labelKey: "nav.operations", icon: Workflow },
    { to: "/admin/market-index", labelKey: "nav.marketIndex", icon: BarChart3 },
    { to: "/admin/broadcast", labelKey: "nav.broadcast", icon: Megaphone },
    { to: "/admin/campaigns", labelKey: "nav.campaigns", icon: Sun },
    { to: "/admin/accounts", labelKey: "nav.newAccounts", icon: UserPlus },
    { to: "/admin/verification", labelKey: "nav.verification", icon: ShieldCheck },
    { to: "/admin/suspicious", labelKey: "nav.suspicious", icon: ShieldAlert },
    { to: "/admin/disputes", labelKey: "nav.disputes", icon: Scale },
    { to: "/admin/tickets", labelKey: "nav.tickets", icon: Ticket },
    { to: "/admin/moderation", labelKey: "nav.moderation", icon: Flag },
    { to: "/admin/users", labelKey: "nav.users", icon: Users },
    { to: "/admin/catalog", labelKey: "nav.catalog", icon: Library },
    { to: "/admin/cms", labelKey: "nav.cms", icon: FileText },
    { to: "/admin/audit", labelKey: "nav.audit", icon: Landmark },
    { to: "/admin/errors", labelKey: "nav.errors", icon: AlertOctagon },
    { to: "/admin/flags", labelKey: "nav.flags", icon: Gavel },
    { to: "/admin/settings", labelKey: "nav.settings", icon: Settings },
    { to: "/admin/email-templates", labelKey: "nav.emailTemplates", icon: Mail },
    { to: "/admin/security", labelKey: "nav.staffSecurity", icon: KeyRound },
    { to: "/admin/ai", labelKey: "nav.aiAdmin", icon: Sparkles },
  ],
};

/** The foot of every account's menu: messages, all settings in one place, and help (support and disputes). */
const FOOT: Record<Exclude<Workspace, "admin">, NavItem[]> = {
  buyer: [
    { to: "/app/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/account/phone", labelKey: "nav.settingsAll", icon: Settings, also: settingsPaths("buyer") },
    { to: "/app/support", labelKey: "nav.helpHub", icon: HelpCircle },
  ],
  provider: [
    { to: "/provider/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/provider/profile", labelKey: "nav.settingsAll", icon: Settings, also: settingsPaths("provider") },
    { to: "/provider/support", labelKey: "nav.helpHub", icon: HelpCircle },
  ],
  company: [
    { to: "/company/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/company/settings", labelKey: "nav.settingsAll", icon: Settings, also: settingsPaths("company") },
    { to: "/company/support", labelKey: "nav.helpHub", icon: HelpCircle },
  ],
  supplier: [
    { to: "/supplier/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/supplier/company", labelKey: "nav.settingsAll", icon: Settings, also: settingsPaths("supplier") },
    { to: "/supplier/support", labelKey: "nav.helpHub", icon: HelpCircle },
  ],
};
/** Each item also stands for the pages that share it (its tabs). */
for (const [ws, items] of Object.entries(NAV) as [Workspace, NavItem[]][]) {
  for (const item of items) { const more = hubOf(ws, item.to); if (more.length) item.also = [...(item.also ?? []), ...more]; }
}
for (const [ws, items] of Object.entries(FOOT) as [Workspace, NavItem[]][]) {
  for (const item of items) { const more = hubOf(ws, item.to); if (more.length) item.also = [...(item.also ?? []), ...more]; }
}

function isActive(loc: string, item: NavItem) {
  if (item.also?.some((p) => loc === p || loc.startsWith(p + "/"))) return true;
  if (item.end) return loc === item.to || loc === item.to + "/";
  return loc === item.to || loc.startsWith(item.to + "/");
}

function LocaleToggle({ className }: { className?: string }) {
  const { toggleLocale, locale } = useI18n();
  return (
    <Button variant="ghost" size="icon" className={className} onClick={toggleLocale} aria-label="language" title={locale === "ar" ? "English" : "العربية"}>
      <Languages className="size-5" />
    </Button>
  );
}

function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  return (
    <Button variant="ghost" size="icon" className={className} onClick={toggle} aria-label="theme">
      {theme === "dark" ? <Sun className="size-5" /> : <Moon className="size-5" />}
    </Button>
  );
}

/** Count of "waiting for you" items in the account in use (personal, a company, provider or a merchant). */
function usePendingCount(ws: Workspace, signedIn = true) {
  const cur = useCurrentAccount(ws);
  const q = trpc.pending.list.useQuery(undefined, { enabled: signedIn && ws !== "admin", refetchInterval: 60_000, staleTime: 30_000 });
  return cur && q.data ? q.data.byAccount[cur.key] ?? 0 : 0;
}

/** Nav items of a workspace. */
function useNavItems(ws: Workspace): NavItem[] {
  return useGatedNav(NAV[ws]);
}
/** Drops the items whose part is off for the account in use: «تحليلات السوق» stays hidden until it is enabled. */
function useGatedNav(items: NavItem[]): NavItem[] {
  const account = useAccountKey();
  const gated = items.some((i) => i.gate);
  const market = trpc.marketView.status.useQuery({ account: account ?? "buyer" }, { enabled: gated && Boolean(account), staleTime: 60_000, retry: false });
  const on = Boolean(market.data?.analytics);
  return useMemo(() => items.filter((i) => !i.gate || on), [items, on]);
}

/** Folded sidebar sections of a workspace, kept on this device (a section with the open page never folds). */
const foldKey = (ws: Workspace) => `labbio.navFolded.${ws}`;
function useFolded(ws: Workspace): [Set<string>, (g: string) => void] {
  const [folded, setFolded] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(foldKey(ws)) ?? "[]") as string[]); } catch { return new Set(); }
  });
  useEffect(() => {
    try { setFolded(new Set(JSON.parse(localStorage.getItem(foldKey(ws)) ?? "[]") as string[])); } catch { setFolded(new Set()); }
  }, [ws]);
  const toggle = (g: string) => setFolded((cur) => {
    const next = new Set(cur);
    if (next.has(g)) next.delete(g); else next.add(g);
    try { localStorage.setItem(foldKey(ws), JSON.stringify([...next])); } catch { /* storage off: folding lasts for this page only */ }
    return next;
  });
  return [folded, toggle];
}

function NavList({ ws, loc, onNavigate, dark = true }: { ws: Workspace; loc: string; onNavigate?: () => void; dark?: boolean }) {
  const { t, L } = useI18n();
  const pending = usePendingCount(ws);
  const items = useNavItems(ws);
  const [folded, toggle] = useFolded(ws);
  // the sections in menu order, each with its items; the items without a section come first
  const sections = useMemo(() => {
    const out: Array<{ group?: NavGroup; items: NavItem[] }> = [];
    for (const item of items) {
      const last = out[out.length - 1];
      if (last && last.group === item.group) last.items.push(item); else out.push({ group: item.group, items: [item] });
    }
    return out;
  }, [items]);
  const link = (item: NavItem) => {
    const active = isActive(loc, item);
    const I = item.icon;
    return (
      <Link
        key={item.to}
        href={item.to}
        data-nav={item.to}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
          dark ? (active ? "bg-sidebar-accent text-white" : "text-sidebar-foreground/85 hover:bg-sidebar-accent/60 hover:text-white") : active ? "relative bg-accent font-semibold text-accent-foreground before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-[var(--acc)]" : "text-foreground/80 hover:bg-muted",
        )}
      >
        <I className={cn("size-4.5 shrink-0", active && "text-teal")} aria-hidden />
        <span className="truncate">{t(item.labelKey)}</span>
        {item.badge && pending > 0 && <span className="num ms-auto rounded-full bg-amber-400 px-1.5 text-[11px] font-bold leading-5 text-slate-950" aria-label={`${pending}`}>{pending > 99 ? "99+" : pending}</span>}
      </Link>
    );
  };
  return (
    <nav className="flex flex-col gap-0.5" aria-label={t("nav.dashboard")} data-testid="side-nav">
      {sections.map((sec, i) => {
        if (!sec.group) return <Fragment key={`top-${i}`}>{sec.items.map(link)}</Fragment>;
        const g = sec.group;
        const [ar, en] = GROUP_LABEL[g];
        const holdsPage = sec.items.some((item) => isActive(loc, item));
        const open = holdsPage || !folded.has(g);
        const id = `nav-sec-${ws}-${g}`;
        return (
          <div key={g} className="mt-3" data-nav-group={g}>
            <button type="button" onClick={() => { if (!holdsPage) toggle(g); }} aria-expanded={open} aria-controls={id} aria-disabled={holdsPage || undefined}
              className={cn("flex w-full items-center gap-1 rounded-md px-3 pb-1 pt-0.5 text-start text-[11px] font-semibold uppercase tracking-wide", dark ? "text-sidebar-foreground/50" : "text-muted-foreground", !holdsPage && "hover:text-foreground")}>
              <span className="flex-1 truncate">{L(ar, en)}</span>
              <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", !open && "-rotate-90 rtl:rotate-90")} aria-hidden />
            </button>
            {open && <div id={id} className="flex flex-col gap-0.5">{sec.items.map(link)}</div>}
          </div>
        );
      })}
    </nav>
  );
}

/** Settings and help, at the foot of the menu; /account pages keep the account they were opened from. */
function FootList({ ws, loc, onNavigate }: { ws: Exclude<Workspace, "admin">; loc: string; onNavigate?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="mb-1 flex flex-col gap-0.5">
      {FOOT[ws].map((item) => {
        const active = isActive(loc, item);
        const I = item.icon;
        return (
          <Link key={item.to} href={item.to.startsWith("/account") ? accountHref(item.to, ws) : item.to} data-nav={item.to} onClick={onNavigate} aria-current={active ? "page" : undefined}
            className={cn("relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors", active ? "bg-accent font-semibold text-accent-foreground before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-[var(--acc)]" : "text-foreground/80 hover:bg-muted")}>
            <I className={cn("size-4.5 shrink-0", active && "text-teal")} aria-hidden />
            <span className="truncate">{t(item.labelKey)}</span>
          </Link>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ gates */

function SignInCard({ next }: { next: string }) {
  const { t, L } = useI18n();
  const methods = useSignInMethods();
  return (
    <div className="mx-auto max-w-md py-16">
      <div className="surface p-6 text-center sm:p-8">
        <div className="mb-4 flex justify-center">
          <Wordmark />
        </div>
        <h1 className="text-xl font-bold">{t("auth.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{methods.loading ? t("auth.subtitle") : signInMethodsText(L, methods)}</p>
        <Button className="mt-6 w-full" size="lg" asChild>
          <Link href={`/login?next=${encodeURIComponent(next)}`}><LogIn className="size-4" aria-hidden /> {t("nav.login")}</Link>
        </Button>
        <p className="mt-3 text-xs text-muted-foreground">{L("ستعود إلى هذه الصفحة بعد تسجيل الدخول.", "You will come back to this page after signing in.")}</p>
      </div>
    </div>
  );
}

/** Merchant pages where the merchant competes on requests: they need the merchant's own competition profile. */
const MERCHANT_BIDDING = /^\/supplier\/(opportunities|auctions|quote|quotes)(\/|$)/;

function WorkspaceGate({ ws, children, path }: { ws: Workspace; children: ReactNode; path: string }) {
  const me = useMe();
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const merchant = useCurrentAccount("supplier");
  const companyAcc = useCurrentAccount("company");
  const d = me.data;
  if (!d) return null;
  const companyOrg = d.memberships.find((m) => m.orgId === companyAcc?.orgId);
  // a merchant competes with its own profile: until it has one, its offer pages explain how to set it up
  const merchantProfile = merchant?.orgId ? (d.merchantProfiles ?? []).find((p) => p.orgId === merchant.orgId) : undefined;
  if (ws === "supplier" && MERCHANT_BIDDING.test(path) && merchant?.orgId && !merchantProfile)
    return (
      <div className="mx-auto max-w-xl py-12">
        <Note tone="info" title={L("أكمل ملف المنافسة لهذا التاجر", "Complete this merchant's competition profile")}>
          <p className="mb-4">{L("يقدّم كل تاجر عروضه باسمه ومن ملف منافسة خاص به، منفصل عن حساب مزوّد الخدمة. اختر ما يورّده التاجر ومناطق التوريد لتصلك الطلبات المطابقة.", "Each merchant makes offers in its own name from its own competition profile, separate from the service-provider account. Choose what this merchant supplies and where, to receive matching requests.")}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild><Link href={`/supplier/profile?org=${merchant.orgId}`}>{L("إعداد ملف المنافسة", "Set up the competition profile")}</Link></Button>
            <Button asChild variant="outline"><Link href={`/supplier?org=${merchant.orgId}`}>{L("لوحة التاجر", "Merchant dashboard")}</Link></Button>
          </div>
        </Note>
      </div>
    );
  if (ws === "provider") {
    if (path === "/provider/profile" || path.startsWith("/provider/profile/")) return <>{children}</>;
    if (!d.provider)
      return (
        <div className="mx-auto max-w-xl py-12">
          <Note tone="info" title={t("onb.providerTitle")}>
            <p className="mb-4">{t("pv.verifiedOnly")}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link href="/provider/profile">{t("onb.providerTitle")}</Link>
              </Button>
              <CancelCreate variant="ghost" label={L("ليس الآن، رجوع لحسابي", "Not now, back to my account")} />
            </div>
          </Note>
        </div>
      );
  }
  if (ws === "company" && !d.memberships.some((m) => m.type === "buyer_company")) {
    if (path === "/company/new") return <>{children}</>;
    return (
      <div className="mx-auto max-w-xl py-12">
        <Note tone="info" title={t("ws.company")}>
          <p className="mb-4">{t("onb.buyerTitle")}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href="/company/new">{t("ws.company")}</Link>
            </Button>
            <CancelCreate variant="ghost" label={L("ليس الآن، رجوع لحسابي", "Not now, back to my account")} />
          </div>
        </Note>
      </div>
    );
  }
  if (ws === "supplier" && !d.memberships.some((m) => m.type === "supplier")) {
    if (path === "/supplier/register") return <>{children}</>;
    return (
      <div className="mx-auto max-w-xl py-12">
        <Note tone="info" title={t("ws.supplier")}>
          <p className="mb-4">{L("لا تملك حساب تاجر أو مورّد بعد. أنشئه بنفس بريدك وانتقل بين حساباتك في أي وقت.", "You don't have a merchant or supplier account yet. Create one with the same sign-in and switch between your accounts any time.")}</p>
          <div className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href="/supplier/register">{L("إنشاء حساب تاجر / مورّد", "Create a merchant / supplier account")}</Link>
            </Button>
            <CancelCreate variant="ghost" label={L("ليس الآن، رجوع لحسابي", "Not now, back to my account")} />
          </div>
        </Note>
      </div>
    );
  }
  if (ws === "admin" && !d.staff) {
    return (
      <div className="mx-auto max-w-xl py-12">
        <Note tone="warn">{t("e.forbidden")}</Note>
      </div>
    );
  }
  // one account stopped never stops the others: say which one and what still works, and keep its records readable
  const cur = ws === "supplier" ? d.memberships.find((m) => m.orgId === merchant?.orgId) : ws === "company" ? companyOrg : undefined;
  const stopped =
    ws === "buyer" && (d.buyerProfile as { status?: string } | null)?.status === "suspended" ? "suspended"
    : ws === "provider" && d.provider && d.provider.status !== "active" ? "suspended"
    : cur && cur.status !== "active" ? "suspended"
    : cur && (cur as { pausedAt?: unknown }).pausedAt ? "paused"
    : null;
  if (stopped) return <>
    <Note tone="warn" className="mb-6" title={stopped === "paused" ? L("هذا الحساب موقوف مؤقتاً من المالك", "This account is paused by its owner") : L("هذا الحساب موقوف من إدارة لبيبد", "LabiBid staff suspended this account")}>
      {stopped === "paused"
        ? L("لا طلبات أو عروض أو ترسيات جديدة باسمه حتى يستأنفه المالك من الإعدادات. يمكنك الاطلاع على السجلات، وحساباتك الأخرى تعمل كالمعتاد.", "No new requests, offers or awards in its name until the owner resumes it from settings. You can still view its records, and your other accounts keep working as usual.")
        : L("لا طلبات أو عروض أو ترسيات جديدة فيه. يمكنك الاطلاع على السجلات، وحساباتك الأخرى تعمل كالمعتاد. لطلب مراجعة افتح تذكرة دعم.", "No new requests, offers or awards in it. You can still view its records, and your other accounts keep working as usual. Open a support ticket to ask for a review.")}
    </Note>
    {children}
  </>;
  return <>{children}</>;
}

/* ------------------------------------------------------------------- shell */

export function AppShell({ children }: { children: ReactNode }) {
  const [loc, nav] = useLocation();
  const path = typeof window === "undefined" ? loc : window.location.pathname;
  const me = useMe();
  const { t, L, dir } = useI18n();
  const search = useSearch();
  // /account pages (the person's own settings) stay inside the account they were opened from
  const ws: Workspace = path.startsWith("/account") ? accountPageWs(search) : workspaceOf(path);
  const curAccount = useCurrentAccount(ws);
  useClaimInvite(Boolean(me.data));
  // the pages quick search offers: the menu, settings and help of the account in use
  const navOfWs = useGatedNav(NAV[ws]);
  const searchPages = useMemo<SearchPage[]>(() => {
    if (ws === "admin") return [];
    const nav = [...navOfWs, ...FOOT[ws]].map((i) => ({ to: i.to.startsWith("/account") ? accountHref(i.to, ws) : i.to, label: t(i.labelKey), icon: i.icon }));
    const settings = [...SETTINGS[ws], ...MY_SETTINGS].map((s) => ({ to: s.to.startsWith("/account") ? accountHref(s.to, ws) : s.to, label: `${L("الإعدادات", "Settings")} · ${L(s.ar, s.en)}`, icon: s.icon ?? Settings }));
    const tabs = hubTabs(ws).map((h) => ({ to: h.to, label: L(h.ar, h.en), icon: FileText }));
    return [...nav, ...tabs, ...settings];
  }, [ws, t, L, navOfWs]);
  // provider and merchant pages act as their own account's competition profile (sent with every call)
  const accountKey = useAccountKey();
  syncRequestAccount(ws === "provider" ? "provider" : ws === "supplier" ? accountKey : undefined, useQueryClient());
  const [sheet, setSheet] = useState(false);
  const pending = usePendingCount(ws, Boolean(me.data));
  useNoIndex(true);
  useUserPrefs();
  useScrollTop();
  useEffect(() => setSheet(false), [path]);
  // the saved account follows the page in use (also when it was opened from a link or a notification),
  // so the site header and the next sign-in show the same account as this page
  const utils = trpc.useUtils();
  const syncWs = trpc.me.switchWorkspace.useMutation({ onSuccess: () => void utils.me.bootstrap.invalidate() });
  const savedWs = me.data?.settings?.activeWorkspace;
  const hasWs = me.data ? (ws === "buyer" || (ws === "provider" && !!me.data.provider) || (ws === "company" && me.data.memberships.some((m) => m.type === "buyer_company")) || (ws === "supplier" && me.data.memberships.some((m) => m.type === "supplier")) || (ws === "admin" && !!me.data.staff)) : false;
  useEffect(() => {
    if (hasWs && savedWs && savedWs !== ws && !syncWs.isPending) syncWs.mutate({ workspace: ws });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasWs, savedWs, ws]);
  useEffect(() => {
    if (path !== "/app" || !me.data) return;
    if (me.data.staff) nav("/admin");
    else if (me.data.provider && !me.data.memberships.length) nav("/provider");
  }, [path, me.data, nav]);

  if (me.isLoading) {
    return (
      <div className="min-h-screen bg-background p-6 lg:p-10">
        <PageSkeleton />
      </div>
    );
  }
  if (!me.data) {
    return (
      <div className="min-h-screen bg-background">
        <SignInCard next={search ? `${path}?${search}` : path} />
      </div>
    );
  }

  // each account's own main tabs; an account without marks (admin) keeps its first four
  const marked = navOfWs.filter((item) => item.mobile).sort((a, b) => a.mobile! - b.mobile!);
  const bottom = marked.length ? marked : navOfWs.slice(0, 4);
  const moreActive = !bottom.some((item) => isActive(path, item));

  return (
    <div className="min-h-screen bg-background" style={{ "--acc": `var(--acc-${ws})` } as CSSProperties}>
      <TermsGate />
      <a href="#main" className="skip-link">
        {L("تخطَّ إلى المحتوى", "Skip to content")}
      </a>

      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-64 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground lg:flex">
        <div className="flex h-16 items-center px-5">
          <Link href="/" aria-label="LabiBid">
            <Wordmark />
          </Link>
        </div>
        <div className="px-3 pb-2" data-tour="switcher">
          <AccountSwitcher ws={ws} variant="sidebar" />
        </div>
        <div className="scroll-x flex-1 overflow-y-auto px-3 pb-4">
          <NavList ws={ws} loc={path} dark={false} />
        </div>
        <div className="border-t border-sidebar-border p-3">
          {ws !== "admin" && <FootList ws={ws} loc={path} />}
          <Link href="/" className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-sidebar-foreground hover:bg-muted">
            <Home className="size-4.5" aria-hidden /> {t("nav.home")}
          </Link>
          <p className="px-3 pt-2 text-[11px] leading-snug text-muted-foreground">{t("flags.free")}</p>
        </div>
      </aside>

      {/* main column */}
      <div className="flex min-h-screen min-w-0 flex-col lg:ps-64">
        {/* the account's colour: a thin line above every page, so you always know which account you are in */}
        <div aria-hidden className="h-[3px] shrink-0 bg-[var(--acc)]" data-testid="account-line" />
        <ViewAsBanner />
        <AnnouncementBanner />
        <header data-site-chrome className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-background/90 px-3 backdrop-blur sm:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setSheet(true)} aria-label="menu">
            <Menu className="size-5" />
          </Button>
          {/* on phones the account in use sits in the top bar, one tap from any page */}
          <div className="min-w-0 flex-1 lg:hidden" data-tour="switcher"><AccountSwitcher ws={ws} className="w-full min-w-0" /></div>
          <div className="ms-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
            {ws !== "admin" && <QuickSearch ws={ws} pages={searchPages} />}
            <LocaleToggle className="hidden sm:inline-flex" />
            <ThemeToggle className="hidden sm:inline-flex" />
            <span data-tour="notifications" className="inline-flex"><NotificationsMenu ws={ws} /></span>
            <UserMenu name={me.data.user.name} email={me.data.user.email ?? me.data.user.phone} tour={Boolean(TOURS[ws])} ws={ws} />
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1400px] flex-1 px-4 pb-36 pt-6 sm:px-6 lg:px-8 lg:pb-24">
          <WorkspaceGate ws={ws} path={path}>
            {isSettingsPath(ws, path) ? (
              <SettingsFrame ws={ws} path={path} accountTitle={ws === "buyer" ? undefined : curAccount?.title}>{children}</SettingsFrame>
            ) : (
              <><SectionTabs ws={ws} path={path} />{children}</>
            )}
          </WorkspaceGate>
        </main>
      </div>

      {/* the first-visit tour waits until the terms are accepted, so the two never cover each other */}
      {(me.data.staff || !me.data.pendingTerms?.length) && <WorkspaceTour ws={ws} path={path} userId={me.data.user.id} seenOnAccount={(me.data.settings as { seenTours?: string[] | null } | null)?.seenTours} />}

      {/* «اسأل لبيبد»: the assistant of the account in use (not on staff pages) */}
      <AskLabiBid ws={ws} />

      {/* mobile bottom nav */}
      <nav data-site-chrome className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="mobile">
        {bottom.map((item) => {
          const I = item.icon;
          const active = isActive(path, item);
          return (
            <Link key={item.to} href={item.to} data-nav={item.to} className={cn("flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", active ? "text-teal" : "text-muted-foreground")} aria-current={active ? "page" : undefined}>
              <span className="relative"><I className="size-5" aria-hidden />{item.badge && pending > 0 && <span className="num absolute -end-2.5 -top-1.5 min-w-4 rounded-full bg-amber-400 px-1 text-center text-[10px] font-bold leading-4 text-slate-950">{pending > 99 ? "99+" : pending}</span>}</span>
              <span className="max-w-full truncate px-1">{t(item.shortKey ?? item.labelKey)}</span>
            </Link>
          );
        })}
        <button type="button" data-tour="more" className={cn("flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", moreActive ? "text-teal" : "text-muted-foreground")} aria-current={moreActive ? "page" : undefined} onClick={() => setSheet(true)}>
          <MoreHorizontal className="size-5" aria-hidden />
          <span>{t("nav.more")}</span>
        </button>
      </nav>

      {/* mobile drawer */}
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side={dir === "rtl" ? "right" : "left"} className="w-72 overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4 text-start">
            <SheetTitle className="flex items-center justify-between">
              <Wordmark />
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-4 p-4">
            <NavList ws={ws} loc={path} onNavigate={() => setSheet(false)} dark={false} />
            <div className="border-t border-border pt-3">
              {ws !== "admin" && <FootList ws={ws} loc={path} onNavigate={() => setSheet(false)} />}
              <div className="mb-1 flex items-center gap-1 sm:hidden">
                <LocaleToggle />
                <ThemeToggle />
              </div>
              <Button variant="ghost" className="w-full justify-start gap-3" asChild>
                <Link href="/" onClick={() => setSheet(false)}>
                  <Home className="size-4.5" aria-hidden /> {t("nav.home")}
                </Link>
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** After a first sign-in, count the invite link the visitor came from (the server checks it is a new account). */
function useClaimInvite(signedIn: boolean) {
  const claim = trpc.invite.claim.useMutation({ onSettled: () => clearInvite() });
  const { mutate } = claim;
  useEffect(() => {
    if (!signedIn) return;
    const code = pendingInvite();
    if (code) mutate({ code });
  }, [signedIn, mutate]);
}
