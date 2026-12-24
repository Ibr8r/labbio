import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Bell, CheckCheck, Settings2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { workspaceOf } from "@/lib/me";
import { fmtRel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState, PageHeader, SkeletonRows, Spinner } from "@/components/app/ui";
import { notificationPath, useCurrentAccount } from "@/components/app/HeaderMenus";

type Group = "all" | "offers" | "deals" | "messages";
const PAGE = 30;

/** Day heading of a notification: today, yesterday, this week, older. */
function dayBucket(d: Date | string, now = new Date()): "today" | "yesterday" | "week" | "older" {
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(new Date(d))) / 86_400_000);
  return diff <= 0 ? "today" : diff === 1 ? "yesterday" : diff < 7 ? "week" : "older";
}

/**
 * Every notification of the account in use, on one page: in tabs (offers and requests, contracts and payments,
 * messages), by day, with "unread only". The bell keeps the latest few; this page keeps all of them.
 */
export default function Notifications() {
  const { L, locale } = useI18n();
  const [path, nav] = useLocation();
  const ws = workspaceOf(path);
  const cur = useCurrentAccount(ws);
  const scopes = cur ? [cur.key] : undefined;
  const [group, setGroup] = useState<Group>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [pages, setPages] = useState(1);
  const q = trpc.notification.list.useQuery({ page: 1, pageSize: Math.min(100, PAGE * pages), scopes, unreadOnly, group: group === "all" ? undefined : group });
  const utils = trpc.useUtils();
  const refresh = () => Promise.all([utils.notification.list.invalidate(), utils.notification.unreadByAccount.invalidate()]);
  const markRead = trpc.notification.markRead.useMutation({ onSuccess: refresh });
  const markAll = trpc.notification.markAllRead.useMutation({ onSuccess: refresh });
  const items = q.data?.items ?? [];
  const heads: Record<ReturnType<typeof dayBucket>, string> = { today: L("اليوم", "Today"), yesterday: L("أمس", "Yesterday"), week: L("هذا الأسبوع", "This week"), older: L("أقدم", "Older") };

  return (
    <div className="space-y-4" data-testid="notifications-page">
      <PageHeader
        title={L("الإشعارات", "Notifications")}
        subtitle={cur?.title}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!q.data?.unread || markAll.isPending} onClick={() => markAll.mutate({ scopes })}>
              {markAll.isPending ? <Spinner /> : <CheckCheck className="size-4" aria-hidden />} {L("تعليم الكل كمقروء", "Mark all read")}
            </Button>
            <Button variant="ghost" size="sm" asChild><Link href="/account/notifications"><Settings2 className="size-4" aria-hidden />{L("إعدادات الإشعارات", "Notification settings")}</Link></Button>
          </div>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={group} onValueChange={(v) => { setGroup(v as Group); setPages(1); }}>
          <TabsList className="max-w-full overflow-x-auto">
            <TabsTrigger value="all">{L("الكل", "All")}</TabsTrigger>
            <TabsTrigger value="offers" data-testid="notif-tab-offers">{L("الطلبات والعروض", "Requests & offers")}</TabsTrigger>
            <TabsTrigger value="deals">{L("العقود والتنفيذ والدفعات", "Contracts, work & payments")}</TabsTrigger>
            <TabsTrigger value="messages">{L("الرسائل والدعم", "Messages & support")}</TabsTrigger>
          </TabsList>
        </Tabs>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--color-teal)]" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); setPages(1); }} data-testid="notif-unread-only" />
          {L("غير المقروءة فقط", "Unread only")}
        </label>
      </div>

      {q.isLoading ? (
        <SkeletonRows rows={6} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !items.length ? (
        <EmptyState icon={<Bell className="size-6" aria-hidden />} title={unreadOnly ? L("لا إشعارات غير مقروءة", "No unread notifications") : L("لا إشعارات هنا بعد", "No notifications here yet")} />
      ) : (
        <div className="surface overflow-hidden shadow-xs">
          {items.map((n, i) => {
            const b = dayBucket(n.createdAt);
            const showHead = i === 0 || dayBucket(items[i - 1].createdAt) !== b;
            const body = locale === "ar" ? n.bodyAr : n.bodyEn;
            return (
              <div key={n.id}>
                {showHead && <p className="border-b border-border bg-muted/40 px-4 py-1.5 text-xs font-semibold text-muted-foreground">{heads[b]}</p>}
                <button
                  type="button"
                  data-testid="notif-row"
                  className={cn("flex w-full items-start gap-3 border-b border-border px-4 py-3 text-start text-sm last:border-0 hover:bg-muted/50", !n.readAt && "bg-accent/40")}
                  onClick={() => {
                    if (!n.readAt) markRead.mutate({ ids: [n.id] });
                    if (n.link) nav(notificationPath(n.link, ws));
                  }}
                >
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-teal")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block", !n.readAt ? "font-semibold" : "font-medium")}>{locale === "ar" ? n.titleAr : n.titleEn}</span>
                    {body && <span className="mt-0.5 block text-xs text-muted-foreground">{body}</span>}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{fmtRel(n.createdAt, locale)}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
      {q.data && q.data.total > items.length && pages * PAGE < 100 && (
        <div className="text-center">
          <Button variant="outline" onClick={() => setPages((p) => p + 1)} disabled={q.isFetching}>{q.isFetching ? <Spinner /> : null}{L("عرض المزيد", "Show more")}</Button>
        </div>
      )}
    </div>
  );
}
