/** Signed-in header menus shared by the app shell and the public header: workspaces, notifications, account. */
import { useEffect, useMemo, useRef, useState } from "react";
import { announceSignOut } from "@/lib/authSync";
import { Link, useLocation, useSearchParams } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Building2, Check, CheckCheck, ChevronsUpDown, Inbox, LogOut, Settings, ShieldCheck, Truck, UserPlus, Wrench, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { getActiveOrg, pickOrg, setActiveOrg } from "@/lib/activeOrg";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase, useMe, workspaceOf, type Workspace } from "@/lib/me";
import { fmtRel } from "@/lib/format";
import { Spinner } from "./ui";
import { startTour } from "./Tour";
import { accountHref, settingsHome } from "./SettingsTabs";

export const WS_ICON: Record<Workspace, LucideIcon> = { buyer: Inbox, provider: Wrench, company: Building2, supplier: Truck, admin: ShieldCheck };
export const WS_HOME: Record<Workspace, string> = { buyer: "/app", provider: "/provider", company: "/company", supplier: "/supplier", admin: "/admin" };

function initials(name: string | null | undefined) {
  const parts = (name ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!parts.length) return "?";
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
}

/* ------------------------------------------------------------ account switch */

/** Each workspace has its own colour, so the current account is recognisable at a glance. */
/** Each account type's own colour (index.css --acc-*), as a light tile with the colour on the icon. */
const WS_TONE: Record<Workspace, string> = {
  buyer: "bg-[var(--acc-buyer)]/12 text-[var(--acc-buyer)]",
  company: "bg-[var(--acc-company)]/12 text-[var(--acc-company)]",
  provider: "bg-[var(--acc-provider)]/12 text-[var(--acc-provider)]",
  supplier: "bg-[var(--acc-supplier)]/12 text-[var(--acc-supplier)]",
  admin: "bg-[var(--acc-admin)]/12 text-[var(--acc-admin)]",
};

const ROLE_AR: Record<string, [string, string]> = {
  owner: ["المالك", "Owner"], manager: ["مدير", "Manager"], procurement: ["المشتريات", "Procurement"], project_manager: ["مدير مشاريع", "Project manager"],
  finance: ["المالية", "Finance"], approver: ["معتمد", "Approver"], employee: ["موظف", "Employee"], reader: ["قراءة فقط", "Read only"],
};

/** One account the user can act as: their personal (buyer) account, their provider profile, each company, each merchant business, or platform admin. */
export type Account = { key: string; ws: Workspace; orgId?: string; title: string; kind: string };

export function useAccounts(): Account[] {
  const me = useMe();
  const { t, L } = useI18n();
  return useMemo(() => {
    const d = me.data;
    if (!d) return [];
    const role = (r: string) => (ROLE_AR[r] ? L(ROLE_AR[r][0], ROLE_AR[r][1]) : r);
    // a stopped account stays in the list (its records are still readable) and says so
    const STOP = L(" · موقوف", " · suspended"), PAUSE = L(" · متوقف مؤقتاً", " · paused");
    // each business shows its name in the interface language (Arabic or English), falling back to the other one
    const orgName = (m: { name: string; nameAr?: string | null; nameEn?: string | null }) => L(m.nameAr || m.nameEn || m.name, m.nameEn || m.nameAr || m.name);
    const orgFlag = (m: { status: string; pausedAt?: unknown }) => (m.status !== "active" ? STOP : m.pausedAt ? PAUSE : "");
    const out: Account[] = [{ key: "buyer", ws: "buyer", title: L("حسابي الشخصي", "My personal account"), kind: `${t("ws.buyer")}${(d.buyerProfile as { status?: string } | null)?.status === "suspended" ? STOP : ""}` }];
    const seen = new Set<string>();
    for (const m of d.memberships) {
      // only buyer companies are company accounts; a provider company is the provider account itself
      if (m.type !== "buyer_company" || seen.has(m.orgId)) continue;
      seen.add(m.orgId);
      out.push({ key: `company:${m.orgId}`, ws: "company", orgId: m.orgId, title: orgName(m), kind: `${t("ws.company")} · ${role(m.role)}${orgFlag(m)}` });
    }
    // the service-provider account (each merchant competes with its own profile inside its merchant account)
    if (d.provider) out.push({ key: "provider", ws: "provider", title: (d.provider as { displayName?: string }).displayName || t("ws.provider"), kind: `${t("ws.provider")}${d.provider.status !== "active" ? STOP : ""}` });
    for (const m of d.memberships) {
      if (m.type !== "supplier" || seen.has(m.orgId)) continue;
      seen.add(m.orgId);
      out.push({ key: `supplier:${m.orgId}`, ws: "supplier", orgId: m.orgId, title: orgName(m), kind: `${t("ws.supplier")} · ${role(m.role)}${orgFlag(m)}` });
    }
    if (d.staff) out.push({ key: "admin", ws: "admin", title: L("إدارة المنصة", "Platform admin"), kind: t("ws.admin") });
    return out;
  }, [me.data, t, L]);
}

/** The account in use: the workspace of the page, and for companies and merchants the company in the link or the one chosen last. */
export function useCurrentAccount(ws: Workspace): Account | undefined {
  const accounts = useAccounts();
  const me = useMe();
  const [search] = useSearchParams();
  if (ws !== "company" && ws !== "supplier") return accounts.find((a) => a.ws === ws);
  const own = accounts.filter((a) => a.ws === ws).map((a) => ({ ...a, orgId: a.orgId! }));
  return pickOrg(own, search.get("org"), getActiveOrg(me.data?.user.id, ws));
}

/**
 * The account the current page belongs to, as the server's list filters take it ("buyer", "company:<id>", "provider", "supplier:<id>").
 * Lists wait for it (enabled: Boolean(key)) so a page never shows another account's records, even for a moment.
 */
export function useAccountKey(): string | undefined {
  const [path] = useLocation();
  const acc = useCurrentAccount(workspaceOf(path));
  return acc && acc.key !== "admin" ? acc.key : undefined;
}

/** Unread notifications waiting in each account (keyed like Account.key). */
export function useUnreadByAccount() {
  const me = useMe();
  return trpc.notification.unreadByAccount.useQuery(undefined, { enabled: Boolean(me.data), refetchInterval: 30_000, staleTime: 15_000 }).data ?? {};
}

function CountPill({ n, className }: { n: number; className?: string }) {
  if (n <= 0) return null;
  return <span className={cn("num grid min-w-5 place-items-center rounded-full bg-teal px-1.5 text-[11px] font-bold leading-5 text-white", className)} aria-label={`${n}`}>{n > 99 ? "99+" : n}</span>;
}

/** Switch account: remember the company, tell the server, drop every cached list so nothing from the previous account is shown, and say where you are. */
export function useSwitchAccount() {
  const me = useMe();
  const { L } = useI18n();
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const sw = trpc.me.switchWorkspace.useMutation();
  const [pending, setPending] = useState(false);
  async function go(a: Account, from: Workspace, page?: string) {
    if (pending) return;
    setPending(true);
    try {
      if (a.orgId && (a.ws === "company" || a.ws === "supplier")) setActiveOrg(me.data?.user.id, a.ws, a.orgId);
      if (a.ws !== from) await sw.mutateAsync({ workspace: a.ws });
      const target = page ?? WS_HOME[a.ws];
      nav(a.orgId ? `${target}?org=${encodeURIComponent(a.orgId)}` : target);
      // keep the sign-in itself; everything else is fetched again for the new account
      await qc.resetQueries({ predicate: (q) => { const k = JSON.stringify(q.queryKey); return !k.includes('"auth","me"'); } });
      toast.success(L(`أنت الآن في: ${a.title}`, `You're now in: ${a.title}`), { description: a.kind, duration: 2500 });
    } catch {
      toast.error(L("تعذر التبديل إلى هذا الحساب. حاول مرة أخرى.", "Couldn't switch to this account. Try again."));
    } finally {
      setPending(false);
    }
  }
  return { go, pending };
}

function AccountTile({ ws, className }: { ws: Workspace; className?: string }) {
  const Icon = WS_ICON[ws];
  return <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", WS_TONE[ws], className)}><Icon className="size-4" aria-hidden /></span>;
}

/**
 * The account switcher: shows the account in use (name and type) and lists every account the user has,
 * each company by its own name. "sidebar" sits in the dark app sidebar, "bar" in a white top bar.
 */
export function AccountSwitcher({ ws, variant = "bar", className }: { ws: Workspace; variant?: "sidebar" | "bar"; className?: string }) {
  const accounts = useAccounts();
  const cur = useCurrentAccount(ws);
  const { t, L } = useI18n();
  const { go, pending } = useSwitchAccount();
  const unread = useUnreadByAccount();
  const elsewhere = accounts.filter((a) => a.key !== cur?.key).reduce((n, a) => n + (unread[a.key] ?? 0), 0);
  if (!accounts.length) return null;
  // an area you have no account in yet (its sign-up form or gate): say so, never look like an account you have
  const label = cur?.title ?? L("حساب جديد", "New account");
  const kind = cur?.kind ?? `${t(`ws.${ws}`)} · ${L("لم يُنشأ بعد", "not created yet")}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-xl text-start transition-colors",
            variant === "sidebar" ? "w-full border-s-[3px] border-s-[var(--acc)] bg-card px-2.5 py-2.5 text-foreground shadow-sm ring-1 ring-sidebar-border hover:bg-muted" : "max-w-[13rem] border border-border bg-card px-1.5 py-1 hover:bg-muted sm:max-w-[16rem]",
            className,
          )}
          aria-label={L(`الحساب الحالي: ${label}. تبديل الحساب${elsewhere ? ` (${elsewhere} إشعار جديد في حسابات أخرى)` : ""}`, `Current account: ${label}. Switch account${elsewhere ? ` (${elsewhere} new in other accounts)` : ""}`)}
        >
          {pending ? <span className="grid size-8 place-items-center"><Spinner /></span> : <AccountTile ws={ws} className={variant === "bar" ? "size-7" : undefined} />}
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-sm font-semibold">{label}</span>
            <span className={cn("block truncate text-[11px]", "text-muted-foreground")}>{kind}</span>
          </span>
          {elsewhere > 0 && <span className="size-2 shrink-0 rounded-full bg-teal ring-2 ring-card" title={L(`${elsewhere} إشعار جديد في حساباتك الأخرى`, `${elsewhere} new in your other accounts`)} />}
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[min(20rem,calc(100vw-1.5rem))] p-1.5">
        <DropdownMenuLabel className="px-2 text-xs font-medium text-muted-foreground">{L("حساباتك", "Your accounts")}</DropdownMenuLabel>
        {accounts.map((a) => {
          const active = a.key === cur?.key;
          return (
            <DropdownMenuItem
              key={a.key}
              className={cn("gap-2.5 rounded-lg px-2 py-2", active && "bg-accent")}
              disabled={pending}
              onSelect={() => { if (!active) void go(a, ws); }}
              aria-current={active ? "true" : undefined}
            >
              <AccountTile ws={a.ws} />
              <span className="min-w-0 flex-1 leading-tight">
                <span className={cn("block truncate text-sm", active ? "font-semibold" : "font-medium")}>{a.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{a.kind}</span>
              </span>
              {!active && <CountPill n={unread[a.key] ?? 0} />}
              {active && <Check className="size-4 shrink-0 text-teal" aria-label={L("الحالي", "Current")} />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="gap-2.5 rounded-lg px-2 py-2 text-teal">
          <Link href="/account/types"><span className="grid size-8 place-items-center rounded-lg border border-dashed border-teal/40"><UserPlus className="size-4" aria-hidden /></span>{t("nav.addAccount")}</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* -------------------------------------------------------------- notifications */

/**
 * Notifications of the account in use only (plus account and security notices, which belong to every account).
 * Other accounts' unread items are listed underneath by account, one tap switches there.
 */
export function NotificationsMenu({ ws }: { ws: Workspace }) {
  const { t, L, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [, nav] = useLocation();
  const [currentPath] = useLocation();
  const utils = trpc.useUtils();
  const accounts = useAccounts();
  const cur = useCurrentAccount(ws);
  const scopes = cur ? [cur.key] : undefined;
  const q = trpc.notification.list.useQuery({ page: 1, pageSize: 8, scopes }, { refetchInterval: 30_000 });
  const refresh = () => Promise.all([utils.notification.list.invalidate(), utils.notification.unreadByAccount.invalidate()]);
  const markRead = trpc.notification.markRead.useMutation({ onSuccess: refresh });
  const markAll = trpc.notification.markAllRead.useMutation({ onSuccess: refresh });
  const unread = q.data?.unread ?? 0;
  // a new notification means the other side acted: the open page and "waiting for you" are read again, so the bell
  // never announces something the page still denies (RC-3)
  const newest = q.data?.items[0]?.id;
  const seen = useRef<string | undefined>(undefined);
  const refreshPage = () => Promise.all([utils.pending.invalidate(), utils.quote.compare.invalidate(), utils.quote.mine.invalidate(), utils.request.get.invalidate(), utils.award.invalidate(), utils.contract.invalidate(), utils.project.invalidate(), utils.billing.invalidate(), utils.transaction.invalidate()]);
  useEffect(() => {
    if (!newest) return;
    if (seen.current && seen.current !== newest) void refreshPage();
    seen.current = newest;
  }, [newest]); // eslint-disable-line react-hooks/exhaustive-deps
  const byAccount = useUnreadByAccount();
  const others = accounts.filter((a) => a.key !== cur?.key && (byAccount[a.key] ?? 0) > 0);
  const { go } = useSwitchAccount();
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
          <div className="min-w-0">
            <p className="font-semibold">{t("nav.notifications")}</p>
            {cur && <p className="truncate text-xs text-muted-foreground">{cur.title}</p>}
          </div>
          <Button variant="ghost" size="sm" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate({ scopes })}>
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
                      void refreshPage();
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
        {ws !== "admin" && <Link href={`${ws === "buyer" ? "/app" : `/${ws}`}/notifications`} onClick={() => setOpen(false)} className="block border-t border-border px-4 py-2.5 text-center text-sm font-medium text-primary hover:bg-muted/50" data-testid="notif-see-all">{L("عرض كل الإشعارات", "See all notifications")}</Link>}
        {others.length > 0 && (
          <div className="border-t border-border bg-muted/30 px-2 py-2">
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">{L("جديد في حساباتك الأخرى", "New in your other accounts")}</p>
            <ul>
              {others.map((a) => (
                <li key={a.key}>
                  <button type="button" className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-muted" onClick={() => { setOpen(false); void go(a, ws); }}>
                    <AccountTile ws={a.ws} className="size-7" />
                    <span className="min-w-0 flex-1 truncate">{a.title}</span>
                    <CountPill n={byAccount[a.key] ?? 0} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="border-t border-border px-4 py-2 text-end">
          <Button variant="ghost" size="sm" onClick={() => { setOpen(false); nav("/account/notifications"); }}>
            <Settings className="size-4" aria-hidden /> <span className="text-xs">{L("إعدادات البريد", "Email settings")}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function notificationPath(link: string, workspace: Workspace): string {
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

/**
 * The image of the account in use, never borrowed from another account: the personal photo in the personal account,
 * the company logo in a company or merchant account (and for a provider company), the provider's own logo for an
 * independent provider. With no image, the letters of that account's name.
 */
function useAccountImage(ws?: Workspace): { src: string | null; name: string | null } {
  const me = useMe();
  const acc = useCurrentAccount(ws ?? "buyer");
  const d = me.data;
  if (!d || !ws || ws === "buyer" || ws === "admin") return { src: d?.user.hasAvatar ? "/api/users/me/avatar" : null, name: null };
  if (ws === "provider") {
    const p = d.provider as { id: string; orgId: string | null; displayName?: string | null; logoKey?: string | null } | null;
    if (!p) return { src: null, name: null };
    const m = p.orgId ? d.memberships.find((x) => x.orgId === p.orgId) : undefined;
    return { src: p.orgId ? (m?.hasLogo ? `/api/orgs/${p.orgId}/logo` : null) : p.logoKey ? `/api/providers/${p.id}/image` : null, name: p.displayName ?? null };
  }
  const m = acc?.orgId ? d.memberships.find((x) => x.orgId === acc.orgId) : undefined;
  return { src: m?.hasLogo ? `/api/orgs/${m.orgId}/logo` : null, name: acc?.title ?? null };
}

export function UserMenu({ name, email, tour = false, ws }: { name: string | null; email: string | null; tour?: boolean; ws?: Workspace }) {
  const { t, L } = useI18n();
  const { logout, pending } = useAuthLogout();
  const me = useMe();
  const img = useAccountImage(ws);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex items-center gap-2 rounded-full p-0.5 ring-2 ring-transparent hover:ring-border" data-testid="user-menu" >
          <span className="sr-only">{t("nav.myAccount")}</span>
          <Avatar className="size-8">
            {img.src && <AvatarImage src={img.src} alt="" className="object-cover" data-testid="user-menu-image" />}
            <AvatarFallback className="bg-navy text-xs font-bold text-white dark:bg-white dark:text-navy">{initials(img.name ?? name)}</AvatarFallback>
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
        {/* every setting lives on one settings page; the menu only points there */}
        <DropdownMenuItem asChild>
          <Link href={ws ? (settingsHome(ws).startsWith("/account") ? accountHref(settingsHome(ws), ws) : settingsHome(ws)) : "/account/phone"} data-testid="menu-settings">
            <Settings className="size-4" aria-hidden /> {L("الإعدادات", "Settings")}
          </Link>
        </DropdownMenuItem>
        {tour && <DropdownMenuItem onClick={() => startTour()} data-testid="start-tour">{L("جولة سريعة في هذا الحساب", "Quick tour of this account")}</DropdownMenuItem>}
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
        queryClient.clear();
        announceSignOut();
        window.location.replace("/");
      }
    },
  };
}


/**
 * The competition profile acting in the open account: in a merchant account that merchant's own profile, elsewhere the
 * service-provider profile. Each competes in its own name; the server picks the same one from the account header.
 */
export function useActingProvider() {
  const me = useMe();
  const merchant = useCurrentAccount("supplier");
  const d = me.data;
  if (!d) return null;
  if (providerBase() === "/supplier") return (d.merchantProfiles ?? []).find((p) => p.orgId === merchant?.orgId) ?? null;
  return d.provider ?? null;
}
