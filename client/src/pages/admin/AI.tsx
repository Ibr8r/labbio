import { Activity, CheckCircle2, CircleAlert, Sparkles } from "lucide-react";
import { Note, PageHeader, Section } from "@/components/app/ui";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

export default function AdminAI() {
  const { L } = useI18n();
  const health = trpc.admin.aiStatus.useQuery();
  const state = trpc.ai.status.useQuery();
  const available = health.data?.available;
  return (
    <>
      <PageHeader title={L("الذكاء الاصطناعي", "AI features")} subtitle={L("حالة المزود والأعلام التشغيلية. لا يتم تفعيل أي ميزة من هذه الصفحة.", "Provider health and feature state. This page never enables a feature automatically.")} badge={<span className="inline-flex items-center gap-1.5 rounded-full bg-teal/10 px-3 py-1 text-xs font-semibold text-teal-600"><Sparkles className="size-3.5" aria-hidden />AI</span>} />
      <Note tone="info" className="mb-5">{L("التفعيل والإيقاف يتمان من أعلام الميزات وفق سياسة النشر. يجب اختبار النموذج والصلاحيات قبل أي تفعيل إنتاجي.", "Enablement is controlled by feature flags and release policy. Test the model and permissions before any production enablement.")}</Note>
      <div className="grid gap-4 md:grid-cols-3">
        <Section title={L("حالة المزود", "Provider health")}>
          <div className="flex items-center gap-3">{available ? <CheckCircle2 className="size-5 text-emerald-600" /> : <CircleAlert className="size-5 text-amber-600" />}<div><p className="font-semibold">{health.isLoading ? L("جارٍ الفحص…", "Checking…") : available ? L("متاح", "Available") : L("غير متاح", "Unavailable")}</p><p className="text-xs text-muted-foreground">{health.data?.provider ?? "—"}</p></div></div>
          <dl className="mt-4 space-y-2 text-sm"><div className="flex justify-between gap-4"><dt className="text-muted-foreground">{L("النموذج", "Model")}</dt><dd className="font-mono text-xs">{health.data?.model ?? "—"}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted-foreground">{L("آخر فحص", "Last check")}</dt><dd className="text-xs">{health.data?.checkedAt ? new Date(health.data.checkedAt).toLocaleString() : "—"}</dd></div></dl>
        </Section>
        <Section title={L("الأعلام", "Feature flags")}>
          <div className="space-y-3 text-sm">{[[L("قراءة الطلب الذكي بالذكاء الاصطناعي", "AI reading of smart requests"), state.data?.assistant], [L("مسودة العرض", "Quotation draft"), state.data?.quotationDraft], [L("إرشاد السعر", "Price guidance"), state.data?.priceGuidance]].map(([label, enabled]) => <div key={String(label)} className="flex items-center justify-between gap-3"><span>{label}</span><span className={enabled ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{enabled ? L("مفعل", "On") : L("متوقف", "Off")}</span></div>)}</div>
        </Section>
        <Section title={L("ضوابط الأمان", "Safety controls")}>
          <ul className="space-y-2 text-sm text-muted-foreground"><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("الاستدعاءات خادمية فقط", "Server-side calls only")}</li><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("لا ترسية أو إجراء مالي تلقائي", "No auto-award or financial action")}</li><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("عزل المحادثات حسب الصلاحية", "Permission-scoped conversations")}</li></ul>
        </Section>
      </div>
    </>
  );
}
