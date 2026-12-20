import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Building2,
  CheckCheck,
  ChevronDown,
  CreditCard,
  FileText,
  Gavel,
  Gauge,
  HelpCircle,
  Inbox,
  LayoutDashboard,
  LogOut,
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
  Tags,
  Sun,
  Users,
  Wallet,
  Workflow,
  XCircle,
  Flag,
  Settings,
  Library,
  Ticket,
  Scale,
  ClipboardList,
  Network,
  Landmark,
  LogIn,
  Home,
  Languages,
  Sparkles,
  Warehouse,
  Truck,
  Undo2,
  BarChart3,
  UserPlus,
  type LucideIcon,
  BellRing, FileSignature } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { settingsPaths } from "./SettingsTabs";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, useNoIndex, useScrollTop, useUserPrefs, workspaceOf, type Workspace } from "@/lib/me";
import { useTheme } from "@/lib/theme";
import { fmtRel } from "@/lib/format";
import { Note, PageSkeleton, Spinner, Wordmark } from "./ui";
import { AnnouncementBanner } from "./AnnouncementBanner";

type NavItem = { to: string; labelKey: string; icon: LucideIcon; end?: boolean; badge?: "pending"; shortKey?: string; also?: string[]; feature?: "ai" };

const NAV: Record<Workspace, NavItem[]> = {
  buyer: [
    { to: "/app", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort" },
    { to: "/app/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort" },
    { to: "/app/requests", labelKey: "nav.requests", icon: ClipboardList },
    { to: "/app/projects", labelKey: "nav.projects", icon: Package },
    { to: "/app/contracts", labelKey: "nav.contracts", icon: ScrollText },
    { to: "/app/invoices", labelKey: "nav.invoices", icon: FileText },
    { to: "/app/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/app/ai", labelKey: "nav.ai", icon: Sparkles, feature: "ai" },
    { to: "/app/disputes", labelKey: "nav.disputes", icon: Scale },
    { to: "/app/support", labelKey: "nav.support", icon: HelpCircle },
  ],
  provider: [
    { to: "/provider", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort" },
    { to: "/provider/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort" },
    { to: "/provider/opportunities", labelKey: "nav.opportunities", icon: Search, shortKey: "nav.opportunitiesShort" },
    { to: "/provider/auctions", labelKey: "nav.auctions", icon: Gavel },
    { to: "/provider/quotes", labelKey: "nav.quotes", icon: PenLine },
    { to: "/provider/projects", labelKey: "nav.projects", icon: Package },
    { to: "/provider/sourcing", labelKey: "nav.sourcing", icon: Truck },
    { to: "/provider/contracts", labelKey: "nav.contracts", icon: ScrollText },
    { to: "/provider/invoices", labelKey: "nav.invoices", icon: Wallet },
    { to: "/provider/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/provider/ai", labelKey: "nav.ai", icon: Sparkles, feature: "ai" },
    { to: "/provider/profile", labelKey: "nav.accountSettings", icon: Store, also: settingsPaths("provider") },
  ],
  company: [
    { to: "/company", labelKey: "nav.organization", icon: Building2, end: true },
    { to: "/company/requests", labelKey: "nav.requests", icon: ClipboardList },
    { to: "/company/ai", labelKey: "nav.ai", icon: Sparkles, feature: "ai" },
    { to: "/company/members", labelKey: "nav.members", icon: Users },
    { to: "/company/approvals", labelKey: "nav.approvals", icon: Workflow },
    { to: "/company/branches", labelKey: "nav.branches", icon: Network },
    { to: "/company/contracts", labelKey: "nav.contractsLpo", icon: FileSignature },
    { to: "/company/invoices", labelKey: "nav.invoices", icon: CreditCard },
    { to: "/company/settings", labelKey: "nav.accountSettings", icon: Settings, also: settingsPaths("company") },
  ],
  supplier: [
    { to: "/supplier", labelKey: "nav.dashboard", icon: LayoutDashboard, end: true, shortKey: "nav.dashboardShort" },
    { to: "/supplier/pending", labelKey: "nav.pending", icon: BellRing, badge: "pending", shortKey: "nav.pendingShort" },
    { to: "/supplier/opportunities", labelKey: "nav.opportunities", icon: Search, shortKey: "nav.opportunitiesShort" },
    { to: "/supplier/auctions", labelKey: "nav.auctions", icon: Gavel },
    { to: "/supplier/quotes", labelKey: "nav.quotes", icon: PenLine },
    { to: "/supplier/catalog", labelKey: "nav.supplierCatalog", icon: Library },
    { to: "/supplier/inventory", labelKey: "nav.inventory", icon: Warehouse },
    { to: "/supplier/orders", labelKey: "nav.orders", icon: Truck },
    { to: "/supplier/invoices", labelKey: "nav.invoices", icon: Wallet },
    { to: "/supplier/returns", labelKey: "nav.returns", icon: Undo2 },
    { to: "/supplier/reports", labelKey: "nav.reports", icon: BarChart3 },
    { to: "/supplier/staff", labelKey: "nav.staff", icon: Users },
    { to: "/supplier/branches", labelKey: "nav.branches", icon: Network },
    { to: "/supplier/messages", labelKey: "nav.messages", icon: MessageSquare },
    { to: "/supplier/company", labelKey: "nav.accountSettings", icon: Building2, also: settingsPaths("supplier") },
  ],
  admin: [
    { to: "/admin", labelKey: "nav.dashboard", icon: Gauge, end: true },
    { to: "/admin/requests", labelKey: "nav.adminRequests", icon: ClipboardList },
    { to: "/admin/organizations", labelKey: "nav.organizations", icon: Building2 },
    { to: "/admin/operations", labelKey: "nav.operations", icon: Workflow },
    { to: "/admin/broadcast", labelKey: "nav.broadcast", icon: Megaphone },
    { to: "/admin/verification", labelKey: "nav.verification", icon: ShieldCheck },
    { to: "/admin/disputes", labelKey: "nav.disputes", icon: Scale },
    { to: "/admin/tickets", labelKey: "nav.tickets", icon: Ticket },
    { to: "/admin/moderation", labelKey: "nav.moderation", icon: Flag },
    { to: "/admin/users", labelKey: "nav.users", icon: Users },
    { to: "/admin/catalog", labelKey: "nav.catalog", icon: Library },
    { to: "/admin/cms", labelKey: "nav.cms", icon: FileText },
    { to: "/admin/audit", labelKey: "nav.audit", icon: Landmark },
    { to: "/admin/flags", labelKey: "nav.flags", icon: Gavel },
    { to: "/admin/settings", labelKey: "nav.settings", icon: Settings },
    { to: "/admin/ai", labelKey: "nav.ai", icon: Sparkles },
  ],
};

const WS_ICON: Record<Workspace, LucideIcon> = { buyer: Inbox, provider: Store, company: Building2, supplier: Store, admin: ShieldCheck };
const WS_HOME: Record<Workspace, string> = { buyer: "/app", provider: "/provider", company: "/company", supplier: "/supplier", admin: "/admin" };

function isActive(loc: string, item: NavItem) {
  if (item.also?.some((p) => loc === p || loc.startsWith(p + "/"))) return true;
  if (item.end) return loc === item.to || loc === item.to + "/";
  return loc === item.to || loc.startsWith(item.to + "/");
}

function initials(name: string | null | undefined) {
  const parts = (name ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!parts.length) return "?";
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
}

/* ------------------------------------------------------------ workspace switch */

function useWorkspaces() {
  const me = useMe();
  const { t } = useI18n();
  return useMemo(() => {
    const d = me.data;
    if (!d) return [] as Array<{ id: Workspace; label: string }>;
    const out: Array<{ id: Workspace; label: string }> = [{ id: "buyer", label: t("ws.buyer") }];
    if (d.provider) out.push({ id: "provider", label: t("ws.provider") });
    if (d.memberships.some((m) => m.type !== "supplier")) out.push({ id: "company", label: t("ws.company") });
    if (d.memberships.some((m) => m.type === "supplier")) out.push({ id: "supplier", label: t("ws.supplier") });
    if (d.staff) out.push({ id: "admin", label: t("ws.admin") });
    return out;
  }, [me.data, t]);
}

function WorkspaceSwitcher({ ws, compact }: { ws: Workspace; compact?: boolean }) {
  const list = useWorkspaces();
  const { t } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const sw = trpc.me.switchWorkspace.useMutation({ onSuccess: async (_data, vars) => { await utils.me.bootstrap.invalidate(); nav(WS_HOME[vars.workspace]); } });
  const cur = list.find((w) => w.id === ws);
  const Icon = WS_ICON[ws];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-start text-sm transition-colors",
            compact ? "text-foreground hover:bg-muted" : "bg-white/5 text-sidebar-foreground ring-1 ring-sidebar-border hover:bg-sidebar-accent",
          )}
          aria-label={`${t("nav.workspaces")}: ${cur?.label ?? ws}`}
        >
          <Icon className="size-4 shrink-0 text-teal" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-semibold">{cur?.label ?? ws}</span>
          <ChevronDown className="size-4 opacity-70" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">{t("nav.workspaces")}</DropdownMenuLabel>
        {list.map((w) => {
          const I = WS_ICON[w.id];
          return (
            <DropdownMenuItem
              key={w.id}
              className={cn("gap-2", w.id === ws && "bg-accent font-semibold")}
              onClick={() => {
                if (w.id === ws) return;
                sw.mutate({ workspace: w.id });
              }}
              disabled={sw.isPending}
            >
              <I className="size-4" aria-hidden /> {w.label}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="gap-2 text-teal">
          <Link href="/account/types"><UserPlus className="size-4" aria-hidden /> {t("nav.addAccount")}</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* -------------------------------------------------------------- notifications */

function NotificationsMenu() {
  const { t, L, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [, nav] = useLocation();
  const [currentPath] = useLocation();
  const utils = trpc.useUtils();
  const q = trpc.notification.list.useQuery({ page: 1, pageSize: 8 }, { refetchInterval: 30_000, enabled: open || true });
  const markRead = trpc.notification.markRead.useMutation({ onSuccess: () => utils.notification.list.invalidate() });
  const markAll = trpc.notification.markAllRead.useMutation({ onSuccess: () => utils.notification.list.invalidate() });
  const unread = q.data?.unread ?? 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" >
          <Bell className="size-5" aria-hidden />
          <span className="sr-only">{t("nav.notifications")}</span>
          {unread > 0 && <span className="num absolute -top-0.5 end-0.5 grid min-w-4.5 place-items-center rounded-full bg-teal px-1 text-[10px] font-bold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] max-w-[calc(100vw-2rem)] p-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <p className="font-semibold">{t("nav.notifications")}</p>
          <Button variant="ghost" size="sm" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
            {markAll.isPending ? <Spinner /> : <CheckCheck className="size-4" />} <span className="text-xs">{L("تعليم الكل كمقروء", "Mark all read")}</span>
          </Button>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {q.isLoading ? (
            <div className="p-4">
              <Spinner />
            </div>
          ) : !q.data?.items.length ? (
            <p className="p-6 text-center text-sm text-muted-foreground">{t("a.noData")}</p>
          ) : (
            <ul>
              {q.data.items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={cn("flex w-full flex-col gap-0.5 border-b border-border px-4 py-3 text-start text-sm last:border-0 hover:bg-muted/50", !n.readAt && "bg-accent/40")}
                    onClick={() => {
                      if (!n.readAt) markRead.mutate({ ids: [n.id] });
                      setOpen(false);
                      if (n.link) nav(notificationPath(n.link, workspaceOf(currentPath)));
                    }}
                  >
                    <span className={cn("font-medium", !n.readAt && "font-semibold")}>{locale === "ar" ? n.titleAr : n.titleEn}</span>
                    {(locale === "ar" ? n.bodyAr : n.bodyEn) && <span className="line-clamp-2 text-xs text-muted-foreground">{locale === "ar" ? n.bodyAr : n.bodyEn}</span>}
                    <span className="text-[11px] text-muted-foreground">{fmtRel(n.createdAt, locale)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-t border-border px-4 py-2 text-end">
          <Button variant="ghost" size="sm" onClick={() => { setOpen(false); nav("/account/notifications"); }}>
            <Settings className="size-4" aria-hidden /> <span className="text-xs">{L("إعدادات البريد", "Email settings")}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function notificationPath(link: string, workspace: Workspace): string {
  // The merchant workspace hosts the provider pages under /supplier.
  if (workspace === "supplier") {
    const r: string = notificationPath(link, "provider");
    return r.startsWith("/provider") ? `/supplier${r.slice("/provider".length)}` : r;
  }
  const ws = workspace;
  const id = link.match(/\/([^/?#]+)(?:[?#]|$)/)?.[1];
  if (link.startsWith("/provider/quotes/")) return `/provider/quotes?quote=${encodeURIComponent(id ?? "")}`;
  if (link.startsWith("/provider/dashboard")) return "/provider";
  if (link.startsWith("/app/invoices/") && ws === "provider") return `/provider/invoices?invoice=${encodeURIComponent(id ?? "")}`;
  if (link.startsWith("/provider/requests/") || link.startsWith("/requests/")) return ws === "provider" ? "/provider/opportunities" : `/app/requests/${encodeURIComponent(id ?? "")}`;
  if (link.startsWith("/projects/")) return ws === "provider" ? "/provider/projects" : `/app/projects/${encodeURIComponent(id ?? "")}`;
  if (link.startsWith("/support/")) return ws === "admin" ? "/admin/tickets" : ws === "provider" ? "/provider/messages" : "/app/support";
  return link;
}

/* ------------------------------------------------------------------- menus */

function UserMenu({ name, email }: { name: string | null; email: string | null }) {
  const { t, L } = useI18n();
  const { logout, pending } = useAuthLogout();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex items-center gap-2 rounded-full p-0.5 ring-2 ring-transparent hover:ring-border" >
          <span className="sr-only">{t("nav.myAccount")}</span>
          <Avatar className="size-8">
            <AvatarFallback className="bg-navy text-xs font-bold text-white dark:bg-white dark:text-navy">{initials(name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <p className="truncate text-sm font-semibold">{name ?? "—"}</p>
          <p className="truncate text-xs text-muted-foreground" dir="ltr">
            {email}
          </p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/app">{t("ws.buyer")}</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/provider/profile">{t("nav.profile")}</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/account/notifications">{L("إشعارات البريد", "Email notifications")}</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/account/types">{t("nav.addAccount")}</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/account/phone">{L("رقم الموبايل", "Mobile number")}</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={pending} onClick={() => void logout()}>
          <LogOut className="size-4 rtl:rotate-180" aria-hidden /> {t("nav.logout")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function useAuthLogout() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const m = trpc.auth.logout.useMutation();
  return {
    pending,
    logout: async () => {
      if (pending) return;
      setPending(true);
      try {
        await queryClient.cancelQueries();
        await m.mutateAsync().catch(() => undefined);
      } finally {
        try {
          sessionStorage.removeItem("manus-cookie");
          localStorage.removeItem("manus-runtime-user-info");
        } catch {
          /* ignore */
        }
        queryClient.clear();
        window.location.replace("/");
      }
    },
  };
}

function LocaleToggle() {
  const { toggleLocale, locale } = useI18n();
  return (
    <Button variant="ghost" size="icon" onClick={toggleLocale} aria-label="language" title={locale === "ar" ? "English" : "العربية"}>
      <Languages className="size-5" />
    </Button>
  );
}

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label="theme">
      {theme === "dark" ? <Sun className="size-5" /> : <Moon className="size-5" />}
    </Button>
  );
}

/** Count of "waiting for you" items for the workspace's side (buyer or provider). */
function usePendingCount(ws: Workspace, signedIn = true) {
  const side = ws === "buyer" ? "buyer" : ws === "provider" || ws === "supplier" ? "provider" : null;
  const q = trpc.pending.list.useQuery(undefined, { enabled: signedIn && side !== null, refetchInterval: 60_000, staleTime: 30_000 });
  return side && q.data ? q.data.counts[side] : 0;
}

/** Nav items of a workspace without features that are switched off (no link to a page that would only refuse). */
function useNavItems(ws: Workspace): NavItem[] {
  const me = useMe();
  const ai = trpc.ai.status.useQuery(undefined, { enabled: Boolean(me.data), staleTime: 5 * 60_000, retry: false });
  const aiOn = ai.data?.assistant === true;
  return NAV[ws].filter((item) => item.feature !== "ai" || aiOn);
}

function NavList({ ws, loc, onNavigate, dark = true }: { ws: Workspace; loc: string; onNavigate?: () => void; dark?: boolean }) {
  const { t } = useI18n();
  const pending = usePendingCount(ws);
  const items = useNavItems(ws);
  return (
    <nav className="flex flex-col gap-0.5" aria-label={t("nav.dashboard")}>
      {items.map((item) => {
        const active = isActive(loc, item);
        const I = item.icon;
        return (
          <Link
            key={item.to}
            href={item.to}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              dark ? (active ? "bg-sidebar-accent text-white" : "text-sidebar-foreground/85 hover:bg-sidebar-accent/60 hover:text-white") : active ? "bg-accent text-accent-foreground" : "text-foreground/80 hover:bg-muted",
            )}
          >
            <I className={cn("size-4.5 shrink-0", active && "text-teal")} aria-hidden />
            <span className="truncate">{t(item.labelKey)}</span>
            {item.badge && pending > 0 && <span className="num ms-auto rounded-full bg-amber-400 px-1.5 text-[11px] font-bold leading-5 text-slate-950" aria-label={`${pending}`}>{pending > 99 ? "99+" : pending}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/* ------------------------------------------------------------------ gates */

function SignInCard({ next }: { next: string }) {
  const { t, L } = useI18n();
  return (
    <div className="mx-auto max-w-md py-16">
      <div className="surface p-6 text-center sm:p-8">
        <div className="mb-4 flex justify-center">
          <Wordmark />
        </div>
        <h1 className="text-xl font-bold">{t("auth.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("auth.subtitle")}</p>
        <Button className="mt-6 w-full" size="lg" asChild>
          <Link href={`/login?next=${encodeURIComponent(next)}`}><LogIn className="size-4" aria-hidden /> {t("nav.login")}</Link>
        </Button>
        <p className="mt-3 text-xs text-muted-foreground">{L("ستعود إلى هذه الصفحة بعد تسجيل الدخول.", "You will come back to this page after signing in.")}</p>
      </div>
    </div>
  );
}

function WorkspaceGate({ ws, children, path }: { ws: Workspace; children: ReactNode; path: string }) {
  const me = useMe();
  const { t, L } = useI18n();
  const d = me.data;
  if (!d) return null;
  if (ws === "provider") {
    if (path === "/provider/profile" || path.startsWith("/provider/profile/")) return <>{children}</>;
    if (!d.provider)
      return (
        <div className="mx-auto max-w-xl py-12">
          <Note tone="info" title={t("onb.providerTitle")}>
            <p className="mb-4">{t("pv.verifiedOnly")}</p>
            <Button asChild>
              <Link href="/provider/profile">{t("onb.providerTitle")}</Link>
            </Button>
          </Note>
        </div>
      );
    if (d.provider.status !== "active")
      return (
        <Note tone="warn" className="mb-6">
          {t("st.verif.suspended")}
        </Note>
      );
  }
  if (ws === "company" && !d.memberships.some((m) => m.type !== "supplier")) {
    if (path === "/company/new") return <>{children}</>;
    return (
      <div className="mx-auto max-w-xl py-12">
        <Note tone="info" title={t("ws.company")}>
          <p className="mb-4">{t("onb.buyerTitle")}</p>
          <Button asChild>
            <Link href="/company/new">{t("ws.company")}</Link>
          </Button>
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
          <Button asChild>
            <Link href="/supplier/register">{L("إنشاء حساب تاجر / مورّد", "Create a merchant / supplier account")}</Link>
          </Button>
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
  return <>{children}</>;
}

/* ------------------------------------------------------------------- shell */

export function AppShell({ children }: { children: ReactNode }) {
  const [loc, nav] = useLocation();
  const path = typeof window === "undefined" ? loc : window.location.pathname;
  const me = useMe();
  const { t, L, dir } = useI18n();
  const ws = workspaceOf(path);
  const [sheet, setSheet] = useState(false);
  const pending = usePendingCount(ws, Boolean(me.data));
  useNoIndex(true);
  useUserPrefs();
  useScrollTop();
  useEffect(() => setSheet(false), [path]);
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
        <SignInCard next={path} />
      </div>
    );
  }

  const bottom = NAV[ws].filter((item) => !item.feature).slice(0, 4);

  return (
    <div className="min-h-screen bg-background">
      <a href="#main" className="skip-link">
        {L("تخطَّ إلى المحتوى", "Skip to content")}
      </a>

      {/* desktop sidebar */}
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-64 flex-col bg-sidebar text-sidebar-foreground lg:flex">
        <div className="flex h-16 items-center px-5">
          <Link href="/" aria-label="labbio">
            <Wordmark inverted />
          </Link>
        </div>
        <div className="px-3 pb-2">
          <WorkspaceSwitcher ws={ws} />
        </div>
        <div className="scroll-x flex-1 overflow-y-auto px-3 pb-4">
          <NavList ws={ws} loc={path} />
        </div>
        <div className="border-t border-sidebar-border p-3">
          <Link href="/" className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-white">
            <Home className="size-4.5" aria-hidden /> {t("nav.home")}
          </Link>
          <p className="px-3 pt-2 text-[11px] leading-snug text-sidebar-foreground/70">{t("flags.free")}</p>
        </div>
      </aside>

      {/* main column */}
      <div className="flex min-h-screen min-w-0 flex-col lg:ps-64">
        <AnnouncementBanner />
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-background/90 px-3 backdrop-blur sm:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setSheet(true)} aria-label="menu">
            <Menu className="size-5" />
          </Button>
          <div className="lg:hidden">
            <Wordmark />
          </div>
          <div className="ms-auto flex items-center gap-0.5 sm:gap-1">
            <LocaleToggle />
            <ThemeToggle />
            <NotificationsMenu />
            <UserMenu name={me.data.user.name} email={me.data.user.email ?? me.data.user.phone} />
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1400px] flex-1 px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pb-10">
          <WorkspaceGate ws={ws} path={path}>
            {children}
          </WorkspaceGate>
        </main>
      </div>

      {/* mobile bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="mobile">
        {bottom.map((item) => {
          const I = item.icon;
          const active = isActive(path, item);
          return (
            <Link key={item.to} href={item.to} className={cn("flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", active ? "text-teal" : "text-muted-foreground")} aria-current={active ? "page" : undefined}>
              <span className="relative"><I className="size-5" aria-hidden />{item.badge && pending > 0 && <span className="num absolute -end-2.5 -top-1.5 min-w-4 rounded-full bg-amber-400 px-1 text-center text-[10px] font-bold leading-4 text-slate-950">{pending > 99 ? "99+" : pending}</span>}</span>
              <span className="max-w-full truncate px-1">{t(item.shortKey ?? item.labelKey)}</span>
            </Link>
          );
        })}
        <button type="button" className="flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted-foreground" onClick={() => setSheet(true)}>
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
              <button type="button" onClick={() => setSheet(false)} aria-label={t("a.close")}>
                <XCircle className="size-5 text-muted-foreground" />
              </button>
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-4 p-4">
            <WorkspaceSwitcher ws={ws} compact />
            <NavList ws={ws} loc={path} onNavigate={() => setSheet(false)} dark={false} />
            <div className="border-t border-border pt-3">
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
