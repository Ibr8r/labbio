import { useState } from "react";
import { Link } from "wouter";
import { MapPinned } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useProviderCatalog } from "../provider/_shared";
import { ErrorState, Note, Num, Section, SimpleSelect, Tag } from "@/components/app/ui";

type Days = 30 | 90 | 0;

/**
 * Where requests lack providers: per category × emirate, requests posted, how many got an offer, time to the first
 * offer, and how many verified providers could receive them (plus those waiting for verification). Gaps first.
 */
export function SupplyDemand() {
  const { L } = useI18n();
  const catalog = useProviderCatalog();
  const [days, setDays] = useState<Days>(90);
  const [only, setOnly] = useState<"all" | "problems">("problems");
  const q = trpc.admin.supplyDemand.useQuery({ days });
  const d = q.data;
  const rows = (d?.cells ?? []).filter((c) => only === "all" || c.level !== "ok");
  const levelTag = (l: string) => l === "gap" ? <Tag tone="red">{L("فجوة", "Gap")}</Tag> : l === "thin" ? <Tag tone="amber">{L("ضعيف", "Thin")}</Tag> : <Tag tone="green">{L("جيد", "Fine")}</Tag>;
  const hours = (h: number | null) => h === null ? "—" : h < 1 ? L("أقل من ساعة", "under 1 h") : h < 48 ? L(`${Math.round(h)} ساعة`, `${Math.round(h)} h`) : L(`${Math.round(h / 24)} يوم`, `${Math.round(h / 24)} d`);

  return (
    <Section id="supply-demand" className="mt-6"
      title={L("خريطة العرض والطلب", "Supply and demand map")}
      description={L("لكل تصنيف وإمارة نُشرت فيها طلبات: كم طلباً، كم وصله عرض، متى وصل أول عرض، وكم مزوّداً موثّقاً يمكن أن يستلمها (بنفس قاعدة المطابقة). الفجوات أولاً لتعرف أين تستقطب مزوّدين أو تسرّع التوثيق.", "For each category and emirate with requests: how many, how many got an offer, time to the first offer, and how many verified providers could receive them (same rule as matching). Gaps first, so you know where to recruit providers or speed up verification.")}
      actions={<div className="flex gap-2">
        <div className="w-40"><SimpleSelect value={only} onChange={(v) => setOnly(v as "all" | "problems")} ariaLabel={L("العرض", "Show")} options={[{ value: "problems", label: L("المشاكل فقط", "Problems only") }, { value: "all", label: L("الكل", "All") }]} /></div>
        <div className="w-40"><SimpleSelect value={String(days)} onChange={(v) => setDays(Number(v) as Days)} ariaLabel={L("الفترة", "Period")} options={[{ value: "30", label: L("آخر 30 يوماً", "Last 30 days") }, { value: "90", label: L("آخر 90 يوماً", "Last 90 days") }, { value: "0", label: L("منذ الإطلاق", "Since launch") }]} /></div>
      </div>}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <div className="h-40 animate-pulse rounded-md bg-muted" /> : (
        <div className="space-y-4" data-testid="supply-demand">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">{L("طلبات في الفترة", "Requests in the period")}</p><Num className="text-xl font-semibold">{d.totalRequests}</Num></div>
            <div className="rounded-lg border border-[var(--st-bad-dot)]/40 bg-[var(--st-bad-bg)] p-3 text-[var(--st-bad-fg)]"><p className="text-xs">{L("فجوات", "Gaps")}</p><span data-testid="sd-gaps"><Num className="text-xl font-semibold">{d.gaps}</Num></span></div>
            <div className="rounded-lg border border-[var(--st-warn-dot)]/40 bg-[var(--st-warn-bg)] p-3 text-[var(--st-warn-fg)]"><p className="text-xs">{L("تغطية ضعيفة", "Thin coverage")}</p><Num className="text-xl font-semibold">{d.thin}</Num></div>
          </div>

          {rows.length ? (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">{L("التصنيف · الإمارة", "Category · emirate")}</th>
                    <th className="px-3 py-2 text-start font-medium">{L("الحالة", "State")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("طلبات", "Requests")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("وصلها عرض", "Got an offer")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("انتهت بلا عرض", "Ended, no offer")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("أول عرض (وسيط)", "First offer (median)")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("مزوّدون موثّقون", "Verified providers")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((c) => (
                    <tr key={`${c.categoryId}-${c.emirateCode}`} data-testid="sd-row" data-level={c.level}>
                      <td className="px-3 py-2"><span className="font-medium">{catalog.categoryName(c.categoryId)}</span><span className="block text-xs text-muted-foreground">{catalog.regionName(c.emirateCode)}</span></td>
                      <td className="px-3 py-2">{levelTag(c.level)}</td>
                      <td className="px-3 py-2 text-end"><Num>{c.requests}</Num></td>
                      <td className="px-3 py-2 text-end"><Num>{c.withOffer}</Num></td>
                      <td className="px-3 py-2 text-end"><Num>{c.endedNoOffer}</Num></td>
                      <td className="px-3 py-2 text-end">{hours(c.medianFirstOfferHours)}</td>
                      <td className="px-3 py-2 text-end"><Num className={c.verifiedProviders === 0 ? "font-semibold text-[var(--st-bad-fg)]" : ""}>{c.verifiedProviders}</Num>
                        {c.pendingProviders > 0 && <Link href="/admin/verification" className="block text-xs text-teal hover:underline">{L(`${c.pendingProviders} بانتظار التوثيق`, `${c.pendingProviders} awaiting verification`)}</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Note tone="success">{d.totalRequests ? L("لا فجوات في هذه الفترة: كل التصنيفات والإمارات التي نُشرت فيها طلبات مغطاة.", "No gaps in this period: every category and emirate with requests is covered.") : L("لا طلبات منشورة في هذه الفترة بعد.", "No requests posted in this period yet.")}</Note>}

          {d.emirates.length > 0 && (
            <div>
              <p className="mb-2 flex items-center gap-1.5 text-sm font-medium"><MapPinned className="size-4 text-muted-foreground" aria-hidden />{L("حسب الإمارة", "By emirate")}</p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="sd-emirates">
                {d.emirates.map((e) => (
                  <div key={e.emirateCode} className="rounded-lg border border-border p-3 text-sm">
                    <p className="font-medium">{catalog.regionName(e.emirateCode)}</p>
                    <p className="text-xs text-muted-foreground"><Num>{e.requests}</Num> {L("طلب", "requests")} · <Num>{e.withOffer}</Num> {L("وصلها عرض", "with an offer")} · <Num>{e.verifiedProviders}</Num> {L("مزوّد موثّق", "verified providers")}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{L("«فجوة»: لا مزوّد موثّق يغطيها، أو نصف الطلبات المنتهية على الأقل انتهت بلا عرض. «ضعيف»: أقل من 3 مزوّدين، أو 3 طلبات أو أكثر لكل مزوّد، أو أول عرض بعد أكثر من يوم، أو أقل من نصف الطلبات وصلها عرض. الطلبات المرسلة لمزوّدين مدعوّين فقط لا تُحسب.", "“Gap”: no verified provider covers it, or at least half the ended requests ended with no offer. “Thin”: under 3 providers, 3+ requests per provider, first offer after more than a day, or under half the requests got an offer. Invite-only requests are not counted.")}</p>
        </div>
      )}
    </Section>
  );
}
