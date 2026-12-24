import { useState } from "react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { ErrorState, Note, Num, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";

const KIND: Record<string, { ar: string; en: string }> = { buyer: { ar: "أفراد", en: "Individuals" }, company: { ar: "شركات", en: "Companies" }, provider: { ar: "مزودو خدمات", en: "Providers" }, supplier: { ar: "تجار", en: "Merchants" } };

/** «رضا المستخدمين»: answers to «would you recommend LabiBid» (0–10), NPS, by account type and month, latest comments. */
export function Satisfaction() {
  const { L, locale } = useI18n();
  const [days, setDays] = useState("90");
  const q = trpc.satisfaction.board.useQuery({ days: Number(days) });
  const npsText = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v}`);
  return (
    <Section title={L("رضا المستخدمين", "User satisfaction")} description={L("إجابات سؤال «ما مدى احتمال أن تنصح بلبيبد؟» من 0 إلى 10. صافي نقاط الترويج = نسبة من أجابوا 9–10 ناقص نسبة من أجابوا 0–6.", "Answers to «How likely are you to recommend LabiBid?» from 0 to 10. Net promoter score = share answering 9–10 minus share answering 0–6.")}
      actions={<SimpleSelect value={days} onChange={setDays} ariaLabel={L("الفترة", "Period")} options={[{ value: "30", label: L("30 يوماً", "30 days") }, { value: "90", label: L("90 يوماً", "90 days") }, { value: "365", label: L("سنة", "1 year") }]} />}>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? null : (
        <div className="space-y-5" data-testid="satisfaction-board">
          <div className="grid gap-3 sm:grid-cols-4">
            <StatCard label={L("صافي نقاط الترويج", "Net promoter score")} value={npsText(q.data.overall.nps)} hint={L(`من ${q.data.overall.answers} إجابة`, `From ${q.data.overall.answers} answers`)} />
            <StatCard label={L("مروّجون (9–10)", "Promoters (9–10)")} value={<Num>{q.data.overall.promoters}</Num>} />
            <StatCard label={L("محايدون (7–8)", "Passives (7–8)")} value={<Num>{q.data.overall.passives}</Num>} />
            <StatCard label={L("منتقدون (0–6)", "Detractors (0–6)")} value={<Num>{q.data.overall.detractors}</Num>} hint={L(`«لاحقاً»: ${q.data.laterCount}`, `“Later”: ${q.data.laterCount}`)} />
          </div>
          {q.data.overall.answers === 0 && <Note tone="info">{L("لا توجد إجابات في هذه الفترة بعد. يظهر السؤال لمن استخدم المنصة، مرة كل 90 يوماً.", "No answers in this period yet. The question shows to people who have used the platform, once every 90 days.")}</Note>}
          {q.data.overall.answers > 0 && (
            <>
              <div>
                <p className="mb-2 text-sm font-medium">{L("توزيع الإجابات", "Answer distribution")}</p>
                <div className="flex h-28 items-end gap-1" dir="ltr" role="img" aria-label={L("توزيع الإجابات من 0 إلى 10", "Answers from 0 to 10")}>
                  {q.data.distribution.map((n, i) => {
                    const max = Math.max(...q.data!.distribution, 1);
                    return <div key={i} className="flex flex-1 flex-col items-center gap-1"><span className="text-[10px] text-muted-foreground">{n || ""}</span><div className={i >= 9 ? "w-full rounded-t bg-teal-500" : i >= 7 ? "w-full rounded-t bg-slate-400" : "w-full rounded-t bg-rose-400"} style={{ height: `${(n / max) * 80}px` }} /><span className="text-xs">{i}</span></div>;
                  })}
                </div>
              </div>
              <div className="grid gap-5 lg:grid-cols-2">
                <div>
                  <p className="mb-2 text-sm font-medium">{L("حسب نوع الحساب", "By account type")}</p>
                  <table className="w-full text-sm"><tbody>
                    {q.data.byKind.map((k) => <tr key={k.kind} className="border-b border-border last:border-0"><td className="py-1.5">{L(KIND[k.kind].ar, KIND[k.kind].en)}</td><td className="py-1.5 text-end font-medium">{npsText(k.nps)}</td><td className="py-1.5 text-end text-muted-foreground">{k.answers}</td></tr>)}
                  </tbody></table>
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium">{L("حسب الشهر", "By month")}</p>
                  <table className="w-full text-sm"><tbody>
                    {q.data.byMonth.map((m) => <tr key={m.month} className="border-b border-border last:border-0"><td className="py-1.5" dir="ltr">{m.month}</td><td className="py-1.5 text-end font-medium">{npsText(m.nps)}</td><td className="py-1.5 text-end text-muted-foreground">{m.answers}</td></tr>)}
                  </tbody></table>
                </div>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium">{L("آخر التعليقات (دون أسماء)", "Latest comments (no names)")}</p>
                <ul className="space-y-2">
                  {q.data.comments.length === 0 && <li className="text-sm text-muted-foreground">{L("لا تعليقات.", "No comments.")}</li>}
                  {q.data.comments.map((c, i) => <li key={i} className="rounded-lg border border-border p-3 text-sm"><div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Tag tone={c.score >= 9 ? "green" : c.score >= 7 ? "neutral" : "red"}>{c.score}</Tag>{L(KIND[c.accountKind]?.ar ?? c.accountKind, KIND[c.accountKind]?.en ?? c.accountKind)} · {fmtDate(c.createdAt, locale)}</div><p className="whitespace-pre-wrap">{c.comment}</p></li>)}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </Section>
  );
}
