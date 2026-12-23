import { useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, Clock } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { formatWithin } from "@shared/responseTime";
import { ErrorState, Note, Num, Section, SimpleSelect } from "@/components/app/ui";
import { cn } from "@/lib/utils";

type Days = 7 | 30 | 90 | 0;
type Key = "signedUp" | "active" | "posted" | "gotOffer" | "awarded" | "completed";

/** Sign-ups → active, then requests → offer → award → completed, for a period; where people stop most; time to first offer. */
export function PlatformFunnel() {
  const { L } = useI18n();
  const [days, setDays] = useState<Days>(30);
  const q = trpc.admin.funnel.useQuery({ days });
  const label: Record<Key, { t: string; hint: string }> = {
    signedUp: { t: L("سجّلوا", "Signed up"), hint: L("حسابات جديدة (بدون موظفي المنصة)", "New accounts (staff excluded)") },
    active: { t: L("استخدموا المنصة", "Used LabiBid"), hint: L("من المسجّلين: نشروا طلباً أو قدّموا عرضاً", "Of those: posted a request or sent an offer") },
    posted: { t: L("طلبات منشورة", "Requests posted"), hint: L("نُشرت خلال الفترة", "Published in the period") },
    gotOffer: { t: L("وصلها عرض", "Got an offer"), hint: L("من الطلبات المنشورة", "Of the posted requests") },
    awarded: { t: L("تمت الترسية", "Awarded"), hint: L("من الطلبات التي وصلها عرض", "Of those with an offer") },
    completed: { t: L("مشروع مكتمل", "Project completed"), hint: L("من الطلبات المرسّاة", "Of the awarded ones") },
  };
  const periodText = days ? L(`آخر ${days} يوماً`, `the last ${days} days`) : L("منذ الإطلاق", "since launch");
  const d = q.data;
  const max = (keys: Key[]) => Math.max(1, ...keys.map((k) => d?.stages.find((s) => s.key === k)?.count ?? 0));
  const row = (keys: Key[]) => (
    <ol className="space-y-2">
      {keys.map((k) => {
        const s = d!.stages.find((x) => x.key === k)!;
        const w = Math.round((s.count / max(keys)) * 100);
        const weak = d!.biggestDrop?.key === k;
        return (
          <li key={k} data-testid={`funnel-${k}`} data-count={s.count} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[12rem_1fr_6rem]">
            <span className="min-w-0"><span className="block truncate font-medium text-foreground">{label[k].t}</span><span className="block text-xs leading-5 text-muted-foreground">{label[k].hint}</span></span>
            <span className="h-6 overflow-hidden rounded-md bg-muted" aria-hidden><span className={cn("block h-full rounded-md", weak ? "bg-amber-400" : "bg-teal")} style={{ width: `${Math.max(w, s.count ? 2 : 0)}%` }} /></span>
            <span className="text-end"><Num className="font-semibold">{s.count}</Num>{s.pct != null && <span className={cn("ms-1.5 text-xs", weak ? "font-semibold text-amber-700 dark:text-amber-300" : "text-muted-foreground")}><Num>{s.pct}</Num>٪</span>}</span>
          </li>
        );
      })}
    </ol>
  );
  return (
    <Section
      id="funnel"
      title={L("قمع التحويل", "Conversion funnel")}
      description={L("كل نسبة محسوبة من المرحلة التي قبلها لنفس المجموعة: الأشخاص الذين سجّلوا خلال الفترة، والطلبات التي نُشرت خلالها.", "Each rate is of the stage before, for the same group: people who signed up in the period, and requests posted in it.")}
      actions={<div className="w-44"><SimpleSelect value={String(days)} onChange={(v) => setDays(Number(v) as Days)} ariaLabel={L("الفترة", "Period")} options={[{ value: "7", label: L("آخر 7 أيام", "Last 7 days") }, { value: "30", label: L("آخر 30 يوماً", "Last 30 days") }, { value: "90", label: L("آخر 90 يوماً", "Last 90 days") }, { value: "0", label: L("منذ الإطلاق", "Since launch") }]} /></div>}
    >
      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <div className="h-48 animate-pulse rounded-md bg-muted" /> : (
        <div className="space-y-5" data-testid="platform-funnel">
          {d.biggestDrop ? (
            <Note tone="warn" title={L("أكبر نقطة توقف", "Where most stop")}>
              <p data-testid="funnel-drop">
                <AlertTriangle className="me-1 inline size-4" aria-hidden />
                {L(`${d.biggestDrop.lost} من «${label[d.biggestDrop.from].t}» لم يصلوا بعد إلى «${label[d.biggestDrop.key].t}» (${100 - d.biggestDrop.pct}٪) خلال ${periodText}.`,
                  `${d.biggestDrop.lost} of “${label[d.biggestDrop.from].t}” have not reached “${label[d.biggestDrop.key].t}” (${100 - d.biggestDrop.pct}%) in ${periodText}.`)}
                {" "}
                {d.biggestDrop.key === "gotOffer" && <Link href="/admin/operations#gaps" className="text-teal underline underline-offset-4">{L("راجع فجوات العرض والطلب أدناه", "See the supply gaps below")}</Link>}
                {d.biggestDrop.key === "active" && <Link href="/admin/accounts" className="text-teal underline underline-offset-4">{L("افتح لوحة الحسابات الجديدة", "Open the new accounts board")}</Link>}
                {d.biggestDrop.key === "awarded" && <Link href="/admin/requests" className="text-teal underline underline-offset-4">{L("افتح الطلبات", "Open requests")}</Link>}
              </p>
            </Note>
          ) : <p className="text-sm text-muted-foreground">{L("لا بيانات كافية لتحديد نقطة التوقف بعد (تلزم 3 على الأقل في المرحلة).", "Not enough data to tell where people stop yet (3 per stage at least).")}</p>}
          <div className="grid gap-6 lg:grid-cols-2">
            <div><h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{L("الأشخاص", "People")}</h3>{row(["signedUp", "active"])}
              <p className="mt-2 text-xs text-muted-foreground">{L(`نشر طلباً: ${d.people.buyers} · قدّم عرضاً: ${d.people.sellers}`, `Posted a request: ${d.people.buyers} · Sent an offer: ${d.people.sellers}`)}</p></div>
            <div><h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{L("الطلبات", "Requests")}</h3>{row(["posted", "gotOffer", "awarded", "completed"])}
              {d.endedNoOffer > 0 && <p className="mt-2 text-xs text-muted-foreground">{L(`طلبات انتهت بلا أي عرض: ${d.endedNoOffer}`, `${d.endedNoOffer} requests ended with no offer.`)}</p>}</div>
          </div>
          <p className="flex items-center gap-2 text-sm" data-testid="funnel-first-offer">
            <Clock className="size-4 text-muted-foreground" aria-hidden />
            {d.firstOffer.medianHours == null
              ? L("لم يصل أي عرض لطلبات هذه الفترة بعد.", "No offers yet on this period's requests.")
              : L(`يصل أول عرض عادة ${formatWithin(d.firstOffer.medianHours, "ar")} من النشر (الوسيط من ${d.firstOffer.samples} طلباً).`,
                `The first offer usually arrives ${formatWithin(d.firstOffer.medianHours, "en")} of posting (median of ${d.firstOffer.samples} requests).`)}
          </p>
        </div>
      )}
    </Section>
  );
}
