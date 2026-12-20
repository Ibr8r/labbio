/** Signed-in header menus shared by the app shell and the public header: workspaces, notifications, account. */
import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Building2, CheckCheck, ChevronDown, Inbox, LogOut, Settings, ShieldCheck, Store, UserPlus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, workspaceOf, type Workspace } from "@/lib/me";
import { fmtRel } from "@/lib/format";
import { Spinner } from "./ui";

export const WS_ICON: Record<Workspace, LucideIcon> = { buyer: Inbox, provider: Store, company: Building2, supplier: Store, admin: ShieldCheck };
export const WS_HOME: Record<Workspace, string> = { buyer: "/app", provider: "/provider", company: "/company", supplier: "/supplier", admin: "/admin" };

function initials(name: string | null | undefined) {
  const parts = (name ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!parts.length) return "?";
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
}

/* ------------------------------------------------------------ workspace switch */

export function useWorkspaces() {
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

export function WorkspaceSwitcher({ ws, compact }: { ws: Workspace; compact?: boolean }) {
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

export function NotificationsMenu() {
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

export function UserMenu({ name, email }: { name: string | null; email: string | null }) {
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

