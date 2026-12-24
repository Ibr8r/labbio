import { useState } from "react";
import { toast } from "sonner";
import { Activity, CheckCircle2, CircleAlert, MessageCircleQuestion, Sparkles, ThumbsDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Num, Tag } from "@/components/app/ui";
import { errMsg, fmtDateTime } from "@/lib/format";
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
          <div className="flex items-center gap-3">{available ? <CheckCircle2 className="size-5 text-emerald-600" /> : <CircleAlert className="size-5 text-amber-600" />}<div><p className="font-semibold">{health.isLoading ? L("جارٍ الفحص…", "Checking…") : available ? L("مهيّأ", "Configured") : L("غير مهيّأ — الميزة متوقفة", "Not configured — feature off")}</p><p className="text-xs text-muted-foreground">{health.data ? ({ anthropic: L("Claude من Anthropic", "Claude by Anthropic"), custom: L("مزود مخصص", "Custom provider"), none: L("لا يوجد مزود. يضيف المالك مفتاح ANTHROPIC_API_KEY لتفعيله.", "No provider. The owner adds ANTHROPIC_API_KEY to turn it on.") } as Record<string, string>)[health.data.provider] ?? health.data.provider : "—"}</p></div></div>
          <dl className="mt-4 space-y-2 text-sm"><div className="flex justify-between gap-4"><dt className="text-muted-foreground">{L("النموذج", "Model")}</dt><dd className="font-mono text-xs">{health.data?.model ?? "—"}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted-foreground">{L("«اسأل لبيبد»", "Ask LabiBid")}</dt><dd className="text-xs">{health.data?.askLabiBid.enabled ? L("يعمل مع Claude", "Runs on Claude") : L("الإجابات المدمجة فقط", "Built-in answers only")}</dd></div><div className="flex justify-between gap-4"><dt className="text-muted-foreground">{L("آخر فحص", "Last check")}</dt><dd className="text-xs">{health.data?.checkedAt ? new Date(health.data.checkedAt).toLocaleString() : "—"}</dd></div></dl>
        </Section>
        <Section title={L("الأعلام", "Feature flags")}>
          <div className="space-y-3 text-sm">{[[L("قراءة الطلب الذكي بالذكاء الاصطناعي", "AI reading of smart requests"), state.data?.assistant], [L("مسودة العرض", "Quotation draft"), state.data?.quotationDraft], [L("إرشاد السعر", "Price guidance"), state.data?.priceGuidance]].map(([label, enabled]) => <div key={String(label)} className="flex items-center justify-between gap-3"><span>{label}</span><span className={enabled ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{enabled ? L("مفعل", "On") : L("متوقف", "Off")}</span></div>)}</div>
        </Section>
        <Section title={L("ضوابط الأمان", "Safety controls")}>
          <ul className="space-y-2 text-sm text-muted-foreground"><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("الاستدعاءات خادمية فقط", "Server-side calls only")}</li><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("لا ترسية أو إجراء مالي تلقائي", "No auto-award or financial action")}</li><li className="flex gap-2"><Activity className="mt-0.5 size-4 shrink-0 text-teal" />{L("عزل المحادثات حسب الصلاحية", "Permission-scoped conversations")}</li></ul>
        </Section>
      </div>
      <AskReview />
    </>
  );
}

/**
 * «اسأل لبيبد» review: the questions the assistant could not answer (asked once or many times) and the answers people marked unhelpful.
 * Staff write the answer once; it becomes a published help answer that the assistant and the help page use from then on.
 */
function AskReview() {
  const { L, locale } = useI18n();
  const [kind, setKind] = useState<"unanswered" | "down">("unanswered");
  const stats = trpc.ask.stats.useQuery();
  const list = trpc.ask.review.useQuery({ kind, showResolved: false });
  const [editing, setEditing] = useState<string | null>(null);
  const [f, setF] = useState({ questionAr: "", questionEn: "", answerAr: "", answerEn: "" });
  const utils = trpc.useUtils();
  const resolve = trpc.ask.resolve.useMutation({
    onSuccess: (r) => { toast.success(r.faqEntryId ? L("أُضيف الجواب، وصار المساعد يعرفه", "Answer added — the assistant knows it now") : L("عُلّم كمُراجَع", "Marked as reviewed")); setEditing(null); void utils.ask.invalidate(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const s = stats.data;
  const valid = f.questionAr.trim().length >= 3 && f.questionEn.trim().length >= 3 && f.answerAr.trim().length >= 3 && f.answerEn.trim().length >= 3;
  return (
    <Section title={L("«اسأل لبيبد» — التعلّم من الأسئلة", "«Ask LabiBid» — learning from questions")} className="mt-6">
      <p className="mb-4 text-sm text-muted-foreground">{L("المساعد يجيب من بيانات حساب السائل ومن إجابات المساعدة المنشورة، دون مفتاح ذكاء اصطناعي. ما لا يعرفه يظهر هنا؛ اكتب الجواب مرة واحدة فيعرفه المساعد لكل الناس بعدها، ويظهر في صفحة المساعدة.", "The assistant answers from the asker's account data and the published help answers, with no AI key. What it does not know appears here: write the answer once and the assistant knows it for everyone, and it shows on the help page.")}</p>
      {s && (
        <dl className="mb-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5" data-testid="ask-stats">
          {[[L("الأسئلة", "Questions"), s.questions], [L("بلا جواب بانتظار المراجعة", "Unanswered, to review"), s.open], [L("مفيد", "Helpful"), s.up], [L("غير مفيد", "Not helpful"), s.down], [L("إجابات تعلّمها", "Answers learned"), s.learned]].map(([k, v]) => (
            <div key={String(k)} className="rounded-lg border border-border p-3"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold"><Num>{Number(v)}</Num></dd></div>
          ))}
        </dl>
      )}
      <div className="mb-3 flex gap-2" role="tablist">
        <Button size="sm" variant={kind === "unanswered" ? "default" : "outline"} onClick={() => setKind("unanswered")} className="gap-1.5" role="tab" aria-selected={kind === "unanswered"}><MessageCircleQuestion className="size-4" aria-hidden />{L("أسئلة بلا جواب", "Unanswered questions")}</Button>
        <Button size="sm" variant={kind === "down" ? "default" : "outline"} onClick={() => setKind("down")} className="gap-1.5" role="tab" aria-selected={kind === "down"}><ThumbsDown className="size-4" aria-hidden />{L("إجابات غير مفيدة", "Unhelpful answers")}</Button>
      </div>
      {!list.data?.length ? (
        <EmptyState title={kind === "unanswered" ? L("لا توجد أسئلة بلا جواب", "No unanswered questions") : L("لا توجد إجابات غير مفيدة", "No unhelpful answers")} hint={L("ستظهر هنا عند وصولها.", "They will show here when they come in.")} />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border" data-testid="ask-review">
          {list.data.map((r) => (
            <li key={r.id} className="space-y-2 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 font-medium">{r.question || "—"}</p>
                {r.count > 1 && <Tag tone="amber">{L(`سُئل ${r.count} مرات`, `Asked ${r.count} times`)}</Tag>}
                <Tag>{r.side === "provider" ? L("مزوّد", "Provider") : L("مشترٍ", "Buyer")}</Tag>
                <span className="text-xs text-muted-foreground">{fmtDateTime(r.at, locale)}</span>
              </div>
              {r.given && <p className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">{L("جواب المساعد: ", "Assistant answered: ")}{locale === "ar" ? r.given.ar : r.given.en}</p>}
              {editing === r.id ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input value={f.questionAr} onChange={(e) => setF({ ...f, questionAr: e.target.value })} placeholder={L("السؤال بالعربية", "Question in Arabic")} dir="rtl" />
                  <Input value={f.questionEn} onChange={(e) => setF({ ...f, questionEn: e.target.value })} placeholder={L("السؤال بالإنجليزية", "Question in English")} dir="ltr" />
                  <Textarea value={f.answerAr} onChange={(e) => setF({ ...f, answerAr: e.target.value })} placeholder={L("الجواب بالعربية", "Answer in Arabic")} dir="rtl" rows={3} />
                  <Textarea value={f.answerEn} onChange={(e) => setF({ ...f, answerEn: e.target.value })} placeholder={L("الجواب بالإنجليزية", "Answer in English")} dir="ltr" rows={3} />
                  <div className="flex gap-2 sm:col-span-2">
                    <Button size="sm" disabled={!valid || resolve.isPending} onClick={() => resolve.mutate({ messageId: r.id, faq: f })}>{L("احفظ الجواب وانشره", "Save and publish the answer")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>{L("إلغاء", "Cancel")}</Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => { setEditing(r.id); setF({ questionAr: r.question, questionEn: "", answerAr: "", answerEn: "" }); }}>{L("اكتب الجواب", "Write the answer")}</Button>
                  <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ messageId: r.id })}>{L("عُلّم كمُراجَع", "Mark reviewed")}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
