import { CheckCircle2, CircleAlert, CircleDashed, CircleX, RefreshCw } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Note, PageSkeleton } from "@/components/app/ui";
import { cn } from "@/lib/utils";

const NAMES: Record<string, { ar: string; en: string; dAr: string; dEn: string }> = {
  database: { ar: "الموقع والبيانات", en: "Site and data", dAr: "الطلبات والعروض والحسابات", dEn: "Requests, offers and accounts" },
  files: { ar: "الملفات والمرفقات", en: "Files and attachments", dAr: "رفع الصور والمستندات وتنزيلها", dEn: "Uploading and downloading photos and documents" },
  notifications: { ar: "الإشعارات والتذكيرات", en: "Notifications and reminders", dAr: "الإشعارات والبريد والتذكيرات المجدولة", dEn: "Notices, emails and scheduled reminders" },
  signin: { ar: "رموز الدخول", en: "Sign-in codes", dAr: "إرسال رمز الدخول بالبريد أو الرسائل", dEn: "Sending sign-in codes by email or text" },
  changes: { ar: "حفظ التغييرات", en: "Saving changes", dAr: "متوقف مؤقتاً أثناء الصيانة فقط", dEn: "Paused only during maintenance" },
};
const STATE = {
  operational: { ar: "يعمل", en: "Operational", icon: CheckCircle2, cls: "text-teal-700 dark:text-teal-300" },
  degraded: { ar: "يعمل ببطء أو جزئياً", en: "Degraded", icon: CircleAlert, cls: "text-amber-700 dark:text-amber-300" },
  down: { ar: "متوقف", en: "Down", icon: CircleX, cls: "text-rose-700 dark:text-rose-300" },
  not_configured: { ar: "غير مفعّل في هذه النسخة", en: "Not enabled in this build", icon: CircleDashed, cls: "text-muted-foreground" },
} as const;

/** /status: whether the parts of LabiBid people rely on work right now (live checks, refreshed every minute). */
export default function Status() {
  const { L, locale } = useI18n();
  const q = trpc.status.get.useQuery(undefined, { refetchInterval: 60_000 });
  if (q.isLoading) return <PageSkeleton />;
  const d = q.data;
  const overall = !d ? null : d.overall === "operational" ? L("كل الخدمات تعمل", "All services are operational") : d.overall === "degraded" ? L("بعض الخدمات تعمل ببطء أو جزئياً", "Some services are degraded") : L("هناك خدمات متوقفة", "Some services are down");
  return (
    <main className="container max-w-3xl py-12" data-testid="status-page">
      <h1 className="text-2xl font-bold">{L("حالة المنصة", "Platform status")}</h1>
      <p className="mt-2 text-muted-foreground">{L("فحص مباشر لخدمات لبيبد الأساسية، يتجدد كل دقيقة.", "A live check of LabiBid's main services, refreshed every minute.")}</p>
      {q.error || !d ? (
        <Note tone="warn" className="mt-6">{L("تعذّر الوصول إلى الخادم الآن، وقد يعني ذلك أن الموقع متوقف. حاول بعد قليل.", "Could not reach the server right now, which may mean the site is down. Please try again shortly.")}</Note>
      ) : (
        <>
          <div data-testid="status-overall" className={cn("mt-6 flex items-center gap-3 rounded-xl border p-4 text-lg font-semibold", d.overall === "operational" ? "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-200" : d.overall === "degraded" ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" : "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200")}>
            {(() => { const I = STATE[d.overall].icon; return <I className="size-6" aria-hidden />; })()}{overall}
          </div>
          {d.maintenance && <Note tone="warn" className="mt-4">{L(d.maintenance.messageAr, d.maintenance.messageEn)}</Note>}
          <ul className="mt-6 divide-y divide-border rounded-xl border border-border">
            {d.components.map((c) => {
              const st = STATE[c.state];
              const n = NAMES[c.key];
              const I = st.icon;
              return (
                <li key={c.key} className="flex items-center justify-between gap-3 p-4" data-testid={`status-${c.key}`}>
                  <div className="min-w-0"><p className="font-medium">{n ? L(n.ar, n.en) : c.key}</p>{n && <p className="text-xs text-muted-foreground">{L(n.dAr, n.dEn)}</p>}</div>
                  <span className={cn("flex shrink-0 items-center gap-1.5 text-sm", st.cls)}><I className="size-4" aria-hidden />{L(st.ar, st.en)}</span>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{L("آخر فحص:", "Last checked:")} {fmtDateTime(d.checkedAt, locale)}</span>
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("size-4", q.isFetching && "animate-spin")} aria-hidden />{L("تحديث", "Refresh")}</Button>
          </div>
        </>
      )}
    </main>
  );
}
