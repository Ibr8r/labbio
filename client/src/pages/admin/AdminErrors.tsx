import { useEffect, useState } from "react";
import { useSearch } from "wouter";
import { toast } from "sonner";
import { AlertOctagon, CheckCircle2, EyeOff, RotateCcw } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Note, Num, PageHeader, Section, SimpleSelect, SkeletonRows, Tag } from "@/components/app/ui";
import { CapGate, ServerPager, compactTime } from "./_shared";

type Status = "open" | "resolved" | "ignored" | "all";
type Source = "server" | "client" | "all";

function ErrorsContent() {
  const { t, L } = useI18n();
  const search = useSearch();
  const focusId = new URLSearchParams(search).get("id");
  const [status, setStatus] = useState<Status>(focusId ? "all" : "open");
  const [source, setSource] = useState<Source>("all");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(focusId);
  const pageSize = 25;
  const list = trpc.monitor.list.useQuery({ status, source, page, pageSize });
  const detail = trpc.monitor.get.useQuery({ id: openId ?? "" }, { enabled: Boolean(openId) });
  const utils = trpc.useUtils();
  const setSt = trpc.monitor.setStatus.useMutation({
    onSuccess: () => { void utils.monitor.invalidate(); toast.success(L("تم التحديث", "Updated")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const many = trpc.monitor.setStatusMany.useMutation({
    onSuccess: (r) => { setPicked(new Set()); void utils.monitor.invalidate(); toast.success(L(`تم إغلاق ${r.changed}`, `${r.changed} closed`)); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  useEffect(() => { setPage(1); setPicked(new Set()); }, [status, source]);

  const kindLabel = (k: string) => ({ trpc: L("طلب للخادم", "API call"), route: L("ملف أو تقرير", "File or report"), process: L("عملية الخادم", "Server process"), render: L("تعطل صفحة", "Page crash"), script: L("خطأ برمجي", "Script error"), promise: L("عملية لم تكتمل", "Unfinished action"), chunk: L("جزء من الصفحة لم يُحمَّل", "Page part did not load") } as Record<string, string>)[k] ?? k;
  const statusTag = (s: string) => s === "open" ? <Tag tone="red">{L("مفتوح", "Open")}</Tag> : s === "resolved" ? <Tag tone="green">{L("تم حله", "Resolved")}</Tag> : <Tag tone="neutral">{L("متجاهَل", "Ignored")}</Tag>;

  return <div className="space-y-6">
    <PageHeader title={t("nav.errors")} subtitle={L("الأخطاء التي واجهها المستخدمون في المتصفح أو على الخادم، مجمّعة حسب نوعها. يصلك تنبيه عند ظهور خطأ جديد أو عودة خطأ تم حله.", "Errors users ran into in the browser or on the server, grouped by kind. You get an alert when a new error appears or a resolved one comes back.")} badge={<AlertOctagon className="size-5 text-teal" />} />
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-44"><SimpleSelect ariaLabel={L("الحالة", "Status")} value={status} onChange={(v) => setStatus(v as Status)} options={[{ value: "open", label: L("المفتوحة", "Open") }, { value: "resolved", label: L("تم حلها", "Resolved") }, { value: "ignored", label: L("المتجاهَلة", "Ignored") }, { value: "all", label: L("الكل", "All") }]} /></div>
      <div className="w-44"><SimpleSelect ariaLabel={L("المصدر", "Source")} value={source} onChange={(v) => setSource(v as Source)} options={[{ value: "all", label: L("كل المصادر", "All sources") }, { value: "server", label: L("الخادم", "Server") }, { value: "client", label: L("المتصفح", "Browser") }]} /></div>
      {list.data && <p className="text-sm text-muted-foreground" data-testid="errors-open-count">{L("المفتوحة الآن:", "Open now:")} <Num>{list.data.open}</Num></p>}
    </div>
    {!!list.data?.staleOpen && <Note tone="info" title={L("أخطاء «نسخة قديمة بعد تحديث الموقع»", "«Old version after a site update» errors")}><p>{L(`${list.data.staleOpen} خطأ مفتوح سببه متصفح كان يعرض النسخة السابقة من الموقع بعد نشر جديد. الصفحة تعيد التحميل تلقائياً فلا يتأثر المستخدم.`, `${list.data.staleOpen} open errors come from a browser showing the previous version after a new deploy. The page reloads itself, so users are not affected.`)}</p><Button size="sm" className="mt-2" disabled={many.isPending} onClick={() => many.mutate({ staleVersion: true, status: "resolved" })} data-testid="errors-close-stale">{L("إغلاقها كلها", "Close them all")}</Button></Note>}
    {picked.size > 0 && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2 text-sm" data-testid="errors-bulk"><span><Num>{picked.size}</Num> {L("محدد", "selected")}</span><Button size="sm" disabled={many.isPending} onClick={() => many.mutate({ ids: [...picked], status: "resolved" })}>{L("تم الحل للمحدد", "Resolve selected")}</Button><Button size="sm" variant="ghost" disabled={many.isPending} onClick={() => many.mutate({ ids: [...picked], status: "ignored" })}>{L("تجاهل المحدد", "Ignore selected")}</Button><Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>{L("إلغاء التحديد", "Clear")}</Button></div>}
    {list.isLoading ? <SkeletonRows rows={4} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.items.length ? <EmptyState icon={<CheckCircle2 className="size-6" />} title={status === "open" ? L("لا توجد أخطاء مفتوحة", "No open errors") : L("لا توجد أخطاء هنا", "No errors here")} hint={L("تُسجَّل الأخطاء غير المتوقعة تلقائياً عند حدوثها.", "Unexpected errors are recorded automatically when they happen.")} /> : (
      <ul className="space-y-3" data-testid="errors-list">
        {list.data.items.map((r) => <li key={r.id} className={`surface p-4 ${openId === r.id ? "ring-2 ring-teal" : ""}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs"><input type="checkbox" aria-label={L("تحديد", "Select")} checked={picked.has(r.id)} onChange={(e) => setPicked((cur) => { const n = new Set(cur); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />{statusTag(r.status)}{r.staleVersion && <Tag tone="neutral">{L("نسخة قديمة بعد تحديث الموقع", "Old version after an update")}</Tag>}<Tag tone={r.source === "server" ? "blue" : "amber"}>{r.source === "server" ? L("الخادم", "Server") : L("المتصفح", "Browser")}</Tag><span className="text-muted-foreground">{kindLabel(r.kind)}</span></div>
              <p className="break-words text-start font-medium" dir="ltr">{r.message}</p>
              <p className="text-xs text-muted-foreground">
                {r.procedure ? <code dir="ltr">{r.procedure}</code> : r.path ? <code dir="ltr">{r.path}</code> : null}
                {(r.procedure || r.path) && " · "}
                {L("تكرر", "Seen")} <Num>{r.count}</Num> {L("مرة", "times")} · {L("آخر مرة", "last")} {compactTime(r.lastSeenAt)} · {L("أول مرة", "first")} {compactTime(r.firstSeenAt)}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button size="sm" variant="outline" aria-expanded={openId === r.id} onClick={() => setOpenId((c) => (c === r.id ? null : r.id))}>{openId === r.id ? L("إخفاء", "Hide") : t("a.details")}</Button>
              {r.status !== "resolved" && <Button size="sm" disabled={setSt.isPending} onClick={() => setSt.mutate({ id: r.id, status: "resolved" })} data-testid="error-resolve"><CheckCircle2 className="size-4" />{L("تم الحل", "Resolved")}</Button>}
              {r.status === "open" && <Button size="sm" variant="ghost" disabled={setSt.isPending} onClick={() => setSt.mutate({ id: r.id, status: "ignored" })}><EyeOff className="size-4" />{L("تجاهل", "Ignore")}</Button>}
              {r.status !== "open" && <Button size="sm" variant="ghost" disabled={setSt.isPending} onClick={() => setSt.mutate({ id: r.id, status: "open" })}><RotateCcw className="size-4" />{L("إعادة فتح", "Reopen")}</Button>}
            </div>
          </div>
          {openId === r.id && <div className="mt-3 space-y-2">
            {detail.isLoading ? <SkeletonRows rows={2} /> : detail.data ? <>
              <dl className="grid gap-1 text-xs sm:grid-cols-2">
                {detail.data.code && <div><dt className="inline text-muted-foreground">{L("الرمز", "Code")}: </dt><dd className="inline" dir="ltr">{detail.data.code}</dd></div>}
                {detail.data.lastUserId != null && <div><dt className="inline text-muted-foreground">{L("آخر مستخدم", "Last user")}: </dt><dd className="inline"><Num>{detail.data.lastUserId}</Num></dd></div>}
                {detail.data.release && <div><dt className="inline text-muted-foreground">{L("الإصدار", "Release")}: </dt><dd className="inline" dir="ltr">{detail.data.release}</dd></div>}
                {detail.data.userAgent && <div className="sm:col-span-2"><dt className="inline text-muted-foreground">{L("المتصفح", "Browser")}: </dt><dd className="inline break-all" dir="ltr">{detail.data.userAgent}</dd></div>}
              </dl>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/50 p-3 text-xs leading-relaxed" dir="ltr">{detail.data.stack || L("لا يوجد تتبع للخطأ.", "No stack trace.")}</pre>
            </> : null}
          </div>}
        </li>)}
      </ul>
    )}
    {list.data && list.data.total > pageSize && <ServerPager total={list.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={list.isFetching} />}
    <Section title={L("ما الذي يُسجَّل", "What is recorded")}>
      <Note tone="info"><p>{L("يُسجَّل فقط ما لم يكن متوقعاً: تعطل صفحة، خطأ برمجي في المتصفح، أو فشل غير متوقع في الخادم. الأخطاء العادية مثل نقص حقل أو عدم وجود صلاحية لا تُسجَّل. تُحذف عناوين البريد والأرقام الطويلة من النص قبل حفظه.", "Only the unexpected is recorded: a page crash, a script error in the browser, or an unexpected server failure. Ordinary errors such as a missing field or no permission are not. Emails and long numbers are removed from the text before it is saved.")}</p></Note>
    </Section>
  </div>;
}

export default function AdminErrors() {
  return <CapGate cap="audit.view"><ErrorsContent /></CapGate>;
}
