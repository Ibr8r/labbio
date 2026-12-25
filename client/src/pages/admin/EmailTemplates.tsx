import { useEffect, useMemo, useState } from "react";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, Field, Note, PageHeader, PageSkeleton, Section, SimpleSelect, Tag } from "@/components/app/ui";
import { CapGate } from "./_shared";

type Form = { subjectAr: string; subjectEn: string; introAr: string; introEn: string; buttonAr: string; buttonEn: string; footerAr: string; footerEn: string; isActive: boolean };
const EMPTY: Form = { subjectAr: "", subjectEn: "", introAr: "", introEn: "", buttonAr: "", buttonEn: "", footerAr: "", footerEn: "", isActive: true };

function typeLabel(type: string, L: (a: string, e: string) => string) {
  const map: Record<string, [string, string]> = {
    "*": ["كل الرسائل (افتراضي)", "All emails (default)"],
    "request.matched": ["فرصة جديدة مطابقة", "New matching opportunity"],
    "request.matched_reminder": ["تذكير بفرصة", "Opportunity reminder"],
    "request.invited": ["دعوة لتقديم عرض", "Invitation to offer"],
    "request.deadline": ["اقتراب موعد الطلب", "Request deadline near"],
    "request.extended": ["تمديد موعد الطلب", "Request deadline extended"],
    "request.recategorized": ["نقل الطلب لتصنيف آخر", "Request moved to another category"],
    "quote.received": ["وصول عرض", "Offer received"],
    "quote.shortlisted": ["إدراج العرض في القائمة المختصرة", "Offer shortlisted"],
    "quote.awarded": ["ترسية العرض", "Offer awarded"],
    "quote.rejected": ["عدم اختيار العرض", "Offer not chosen"],
    "award.created": ["ترسية جديدة", "New award"],
    "message.new": ["رسالة جديدة", "New message"],
    "verification.reminder": ["تذكير بالتوثيق", "Verification reminder"],
    "verification.approved": ["قبول التوثيق", "Verification approved"],
    "verification.rejected": ["رفض التوثيق", "Verification rejected"],
    "support.reply": ["رد على تذكرة دعم", "Support ticket reply"],
    "dispute.opened": ["فتح نزاع", "Dispute opened"],
    "invoice.due": ["استحقاق فاتورة", "Invoice due"],
    "admin.broadcast": ["رسالة جماعية من الإدارة", "Staff broadcast"],
    "auth.new_device": ["دخول من جهاز جديد", "Sign-in from a new device"],
  };
  const v = map[type];
  return v ? L(v[0], v[1]) : type;
}

function EmailTemplatesContent() {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.adminTools.emailTemplates.useQuery();
  const [type, setType] = useState("*");
  const [form, setForm] = useState<Form>(EMPTY);
  const [lang, setLang] = useState<"ar" | "en">(locale);
  const saved = q.data?.saved.find((x) => x.type === type);
  useEffect(() => {
    setForm(saved ? { subjectAr: saved.subjectAr ?? "", subjectEn: saved.subjectEn ?? "", introAr: saved.introAr ?? "", introEn: saved.introEn ?? "", buttonAr: saved.buttonAr ?? "", buttonEn: saved.buttonEn ?? "", footerAr: saved.footerAr ?? "", footerEn: saved.footerEn ?? "", isActive: saved.isActive } : EMPTY);
  }, [type, saved?.id, saved?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const [debounced, setDebounced] = useState(form);
  useEffect(() => { const h = setTimeout(() => setDebounced(form), 400); return () => clearTimeout(h); }, [form]);
  const preview = trpc.adminTools.previewEmail.useQuery({ type, locale: lang, ...debounced }, { placeholderData: (p) => p });
  const save = trpc.adminTools.saveEmailTemplate.useMutation({
    onSuccess: async () => { toast.success(L("حُفظت صياغة البريد. تُستخدم في الرسائل التالية خلال دقيقة.", "Email wording saved. Used for new emails within a minute.")); await utils.adminTools.emailTemplates.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const types = useMemo(() => q.data?.types ?? ["*"], [q.data]);
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-6">
      <PageHeader title={L("قوالب البريد", "Email templates")} subtitle={L("صياغة رسائل البريد التي تصل للمستخدمين لكل نوع إشعار، بالعربية والإنجليزية. الحقل الفارغ يبقي الصياغة الأصلية.", "The wording of notification emails per type, in Arabic and English. An empty field keeps the built-in wording.")} badge={<Mail className="size-5 text-teal" />} />
      <DigestSetting />
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title={L("الصياغة", "Wording")} description={L("يمكن استخدام {title} لعنوان الإشعار و{body} لنصه و{brand} لاسم المنصة.", "Use {title} for the notification title, {body} for its text and {brand} for the platform name.")}>
          <div className="space-y-3" data-testid="email-template-form">
            <Field label={L("نوع الرسالة", "Email type")}>
              <SimpleSelect value={type} onChange={setType} ariaLabel={L("نوع الرسالة", "Email type")} options={types.map((x) => ({ value: x, label: `${typeLabel(x, L)}${q.data?.saved.some((s) => s.type === x && s.isActive) ? " ✓" : ""}` }))} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("الموضوع بالعربية", "Subject (Arabic)")}><Input value={form.subjectAr} maxLength={200} onChange={set("subjectAr")} placeholder="{title} · {brand}" /></Field>
              <Field label={L("الموضوع بالإنجليزية", "Subject (English)")}><Input dir="ltr" value={form.subjectEn} maxLength={200} onChange={set("subjectEn")} placeholder="{title} · {brand}" /></Field>
              <Field label={L("مقدمة بالعربية", "Opening line (Arabic)")}><Textarea rows={2} value={form.introAr} maxLength={1000} onChange={set("introAr")} /></Field>
              <Field label={L("مقدمة بالإنجليزية", "Opening line (English)")}><Textarea dir="ltr" rows={2} value={form.introEn} maxLength={1000} onChange={set("introEn")} /></Field>
              <Field label={L("نص الزر بالعربية", "Button (Arabic)")}><Input value={form.buttonAr} maxLength={60} onChange={set("buttonAr")} /></Field>
              <Field label={L("نص الزر بالإنجليزية", "Button (English)")}><Input dir="ltr" value={form.buttonEn} maxLength={60} onChange={set("buttonEn")} /></Field>
              <Field label={L("سطر الختام بالعربية", "Closing line (Arabic)")}><Input value={form.footerAr} maxLength={400} onChange={set("footerAr")} /></Field>
              <Field label={L("سطر الختام بالإنجليزية", "Closing line (English)")}><Input dir="ltr" value={form.footerEn} maxLength={400} onChange={set("footerEn")} /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={form.isActive} onCheckedChange={(v) => setForm((f) => ({ ...f, isActive: Boolean(v) }))} />{L("مفعّل (إن أوقفته تعود الصياغة الأصلية)", "Active (off brings back the built-in wording)")}</label>
            <div className="flex justify-end"><Button disabled={save.isPending} onClick={() => save.mutate({ type, ...form })} data-testid="email-template-save">{L("حفظ", "Save")}</Button></div>
          </div>
        </Section>
        <Section title={L("معاينة", "Preview")} actions={<div className="w-36"><SimpleSelect value={lang} onChange={(v) => setLang(v as "ar" | "en")} ariaLabel={L("اللغة", "Language")} options={[{ value: "ar", label: "العربية" }, { value: "en", label: "English" }]} /></div>}>
          {preview.error ? <ErrorState error={preview.error} onRetry={() => void preview.refetch()} /> : (
            <div className="space-y-2">
              <p className="text-sm"><span className="text-muted-foreground">{L("الموضوع:", "Subject:")}</span> <strong data-testid="email-preview-subject">{preview.data?.subject ?? "…"}</strong></p>
              {/* rendered by the server with every value escaped; sandboxed with no scripts */}
              <iframe title={L("معاينة البريد", "Email preview")} sandbox="" srcDoc={preview.data?.html ?? ""} className="h-[32rem] w-full rounded-md border bg-white" data-testid="email-preview" />
              <p className="text-xs text-muted-foreground">{L("مثال بنص تجريبي. لا تُرسل أي رسالة من هذه الصفحة.", "A sample with test text. No email is sent from this page.")}</p>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}

/** Daily or weekly summary email to supervisors (off by default). */
function DigestSetting() {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.adminTools.digestSettings.useQuery();
  const m = trpc.adminTools.setDigest.useMutation({ onSuccess: async () => { toast.success(L("حُفظ الإعداد.", "Setting saved.")); await utils.adminTools.digestSettings.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <Section title={L("ملخص الإدارة بالبريد", "Staff summary email")} description={L("يصل للمشرفين ومديري المنصة: أرقام الفترة وما ينتظر الإدارة الآن. اليومي بعد السابعة صباحاً بتوقيت الإمارات، والأسبوعي يوم الأحد.", "Sent to supervisors and platform admins: the period's figures and what is waiting for staff now. Daily after 7am UAE time; weekly on Sundays.")}
      actions={<div className="w-40"><SimpleSelect value={d?.mode ?? "off"} onChange={(v) => m.mutate({ mode: v as "off" | "daily" | "weekly" })} ariaLabel={L("الملخص", "Summary")} options={[{ value: "off", label: L("متوقف", "Off") }, { value: "daily", label: L("يومي", "Daily") }, { value: "weekly", label: L("أسبوعي", "Weekly") }]} /></div>}>
      {d && <div className="space-y-2" data-testid="digest-setting">
        {!d.emailConfigured && <Note tone="warn">{L("إرسال البريد غير مُعدّ في هذه البيئة؛ تذهب الرسائل إلى صندوق التجربة فقط.", "Email sending is not set up here; messages go to the test mailbox only.")}</Note>}
        <p className="text-sm font-medium">{d.preview.title} {d.mode !== "off" && <Tag tone="teal">{d.mode === "daily" ? L("يومي", "Daily") : L("أسبوعي", "Weekly")}</Tag>}</p>
        <p className="whitespace-pre-line text-sm text-muted-foreground">{d.preview.body}</p>
      </div>}
    </Section>
  );
}

export default function EmailTemplates() {
  return <CapGate cap="settings.manage"><EmailTemplatesContent /></CapGate>;
}
