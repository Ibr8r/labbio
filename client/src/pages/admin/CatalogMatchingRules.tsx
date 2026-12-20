import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ErrorState, Field, Note, Section, SkeletonRows, Spinner } from "@/components/app/ui";

type Rules = { requireVerified: boolean; keywordWeight: number; primaryWeight: number; capacityPenalty: number };

/** Smart-matching rules: who receives a request and how matching providers are ranked. */
export function MatchingRules() {
  const { L, t } = useI18n();
  const q = trpc.admin.matchingRules.useQuery();
  const utils = trpc.useUtils();
  const [v, setV] = useState<Rules | null>(null);
  useEffect(() => { if (q.data && !v) setV(q.data as Rules); }, [q.data, v]);
  const save = trpc.admin.saveMatchingRules.useMutation({
    onSuccess: () => { toast.success(L("حُفظت قواعد المطابقة وتُطبّق على الطلبات الجديدة فوراً.", "Matching rules saved; they apply to new matching right away.")); void utils.admin.matchingRules.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const num = (k: keyof Omit<Rules, "requireVerified">, label: string, hint: string) => (
    <Field label={label} htmlFor={`mr-${k}`} hint={hint}>
      <Input id={`mr-${k}`} type="number" inputMode="numeric" min={0} max={50} value={v?.[k] ?? 0} onChange={(e) => v && setV({ ...v, [k]: Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0))) })} disabled={save.isPending} />
    </Field>
  );
  return (
    <Section title={L("قواعد المطابقة الذكية", "Smart matching rules")} description={L("تحدد من يستلم الطلب وكيف يُرتَّب المزودون المطابقون. التخصص والإمارة ونوع العرض (بيع/تأجير/خدمة) والحد الأدنى للطلب شروط ثابتة دائماً.", "Who receives a request and how matching providers are ranked. Specialty, emirate, offer type (sale/rental/service) and minimum order always apply.")}>
      {q.isLoading || !v ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(v); }}>
          <label className="flex items-start gap-3 rounded-lg border border-border p-3">
            <Switch checked={v.requireVerified} onCheckedChange={(c) => setV({ ...v, requireVerified: c })} disabled={save.isPending} aria-label={L("الموثّقون فقط", "Verified only")} />
            <span><span className="block text-sm font-medium">{L("إرسال الطلبات للموثّقين فقط", "Send requests to verified accounts only")}</span><span className="block text-xs text-muted-foreground">{L("عند الإيقاف تصل الطلبات لغير الموثّقين أيضاً، لكن تقديم العروض يبقى للموثّقين.", "When off, unverified accounts also see requests, but only verified ones can quote.")}</span></span>
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            {num("primaryWeight", L("وزن النشاط الرئيسي", "Main activity weight"), L("نقاط إضافية لمن جعل التخصص نشاطه الرئيسي (0–50).", "Extra points when the specialty is the provider's main activity (0–50)."))}
            {num("keywordWeight", L("وزن الكلمات المفتاحية", "Keyword weight"), L("نقاط عند تطابق كلمات المزود مع نص الطلب (0–50).", "Points when the provider's keywords appear in the request (0–50)."))}
            {num("capacityPenalty", L("خصم ضعف الطاقة", "Low-capacity penalty"), L("نقاط تُخصم إذا كانت طاقة المزود أقل من الكمية (0–50).", "Points removed when capacity is below the quantity (0–50)."))}
          </div>
          <Note tone="info">{L("التغيير يُسجَّل في سجل التدقيق، ولا يعيد إرسال الطلبات المنشورة سابقاً.", "Changes are audited and do not re-send requests that were already published.")}</Note>
          <div className="flex justify-end"><Button type="submit" disabled={save.isPending}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{t("a.save")}</Button></div>
        </form>
      )}
    </Section>
  );
}
