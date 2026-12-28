import { useState } from "react";
import { Flag as FlagIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Note, Num, PageHeader, Section, Tag } from "@/components/app/ui";
import { CapGate, ReasonDialog, compactTime, usePlatformAdmin, type FlagRow } from "./_shared";

function flagLabel(key: string, L: (ar: string, en: string) => string): string {
  const labels: Record<string, [string, string]> = {
    "ai.assistant": ["قراءة الطلب الذكي بالذكاء الاصطناعي واقتراح التصنيف", "AI reading of smart requests and category suggestions"],
    "ai.price_guidance": ["إرشادات التسعير بالذكاء الاصطناعي", "AI price guidance"],
    "ai.quotation_draft": ["مسودة عرض السعر بالذكاء الاصطناعي", "AI quotation draft"],
    "payments.online": ["المدفوعات الإلكترونية", "Online payments"],
    "payments.online_provider": ["مزود المدفوعات الإلكترونية", "Online payments provider"],
    "assistant.ask": ["«اسأل لبيبد» — المساعد في لوحات الحسابات", "Ask LabiBid — the assistant in dashboards"],
    "auth.phone_otp": ["الدخول برمز يصل إلى الهاتف", "Sign-in with a code sent to the phone"],
    "security.two_factor": ["التحقق الثنائي للحسابات", "Two-step verification for accounts"],
    "payments.escrow": ["حفظ الأموال", "Escrow"],
    "notifications.email_provider": ["مزود البريد", "Email provider"],
    "notifications.push_provider": ["مزود إشعارات المتصفح والهاتف", "Push notifications provider"],
    "notifications.sms_whatsapp": ["SMS / WhatsApp", "SMS / WhatsApp"],
    "identity.two_factor": ["التحقق الثنائي", "Two-factor authentication"],
  };
  if (labels[key]) return L(...labels[key]);
  if (key.startsWith("billing.")) return L("اشتراكات وإيرادات — معطلة عند الإطلاق", "Subscriptions and revenue — off at launch");
  if (key.startsWith("growth.")) return L("توسع — لا يُفعّل عند الإطلاق", "Expansion — not enabled at launch");
  return key;
}

function launchProtected(key: string): boolean {
  return key.startsWith("billing.") || key.startsWith("growth.");
}

function FlagsContent() {
  const { t, L } = useI18n();
  const platformAdmin = usePlatformAdmin();
  const utils = trpc.useUtils();
  const query = trpc.admin.flags.useQuery();
  const [selected, setSelected] = useState<FlagRow | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [reason, setReason] = useState("");
  const mutation = trpc.admin.setFlag.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setSelected(null); setReason(""); void utils.admin.flags.invalidate(); void utils.catalog.publicInfo.invalidate(); void utils.admin.dashboard.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const columns : Column<FlagRow>[] = [
    { key: "key", header: L("المفتاح", "Flag key"), cell: (r: FlagRow) => <div className="min-w-60 space-y-1"><p className="font-medium">{flagLabel(r.key, L)}</p><code dir="ltr" className="block text-xs text-muted-foreground">{r.key}</code></div>, searchValue: (r: FlagRow) => r.key, csv: (r: FlagRow) => r.key, sortValue: (r: FlagRow) => r.key },
    { key: "description", header: t("a.description"), cell: (r: FlagRow) => <span className="block min-w-64 whitespace-pre-wrap">{L(r.descriptionAr, r.descriptionEn)}</span>, searchValue: (r: FlagRow) => `${r.descriptionAr} ${r.descriptionEn}`, csv: (r: FlagRow) => L(r.descriptionAr, r.descriptionEn) },
    { key: "status", header: t("a.status"), cell: (r: FlagRow) => <Tag tone={r.enabled ? "teal" : "neutral"}>{r.enabled ? t("flags.on") : t("flags.off")}</Tag>, searchValue: (r: FlagRow) => r.enabled ? "on" : "off", csv: (r: FlagRow) => r.enabled ? "on" : "off", sortValue: (r: FlagRow) => r.enabled ? 1 : 0 },
    { key: "requirement", header: L("المتطلب الخارجي", "External requirement"), cell: (r: FlagRow) => <span className="block min-w-64 whitespace-pre-wrap text-xs">{r.externalRequirement ? L(r.externalRequirement.ar ?? "", r.externalRequirement.en ?? "") : "—"}</span>, searchValue: (r: FlagRow) => r.externalRequirement ? `${r.externalRequirement.ar} ${r.externalRequirement.en}` : "", csv: (r: FlagRow) => r.externalRequirement ? L(r.externalRequirement.ar ?? "", r.externalRequirement.en ?? "") : "" },
    { key: "updated", header: L("آخر تحديث", "Last updated"), cell: (r: FlagRow) => <div><p>{compactTime(r.updatedAt)}</p><p className="text-xs text-muted-foreground">{L("المستخدم:","User:")} <Num>{r.updatedByUserId ?? "—"}</Num></p></div>, csv: (r: FlagRow) => `${new Date(r.updatedAt).toISOString()} ${r.updatedByUserId ?? ""}`, sortValue: (r: FlagRow) => new Date(r.updatedAt).getTime() },
    { key: "action", header: t("a.actions"), cell: (r: FlagRow) => {
      const protectedEnable = launchProtected(r.key) && !r.enabled;
      const escrow = r.key === "payments.escrow" && !r.enabled;
      const disabled = !platformAdmin || mutation.isPending || protectedEnable || escrow;
      const explanation = !platformAdmin ? L("دور موظفك لا يسمح بتغيير الأعلام؛ مدير المنصة فقط.", "Your staff role cannot change flags; only a platform admin can.") : escrow ? L("المزاد الأمني للحفظ غير متاح: لبيبد لا تحتفظ بالأموال.", "Escrow is unavailable: LabiBid does not hold funds.") : protectedEnable ? L("تبقى الإيرادات والاشتراكات والتوسع معطلة عند الإطلاق.", "Revenue, subscriptions, and expansion remain off at launch.") : undefined;
      return <div className="space-y-1"><Button size="sm" variant={r.enabled ? "destructive" : "outline"} disabled={disabled} title={explanation} onClick={() => { if (!disabled) { setSelected(r); setEnabled(!r.enabled); setReason(""); } }}>{r.enabled ? L("إيقاف", "Turn off") : L("تفعيل", "Enable")}</Button>{explanation && <p className="max-w-xs text-xs text-muted-foreground">{explanation}</p>}</div>;
    } },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.flags")} subtitle={L("إدارة أعلام الميزات دون الادعاء بأن أي مزود خارجي جاهز. تغيير الأعلام متاح لمدير المنصة فقط.","Manage feature flags without claiming that an external provider is ready. Only platform admins can change flags.")} badge={<FlagIcon className="size-5 text-teal" />} actions={<Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("a.retry")}</Button>} />
    <Note tone="warn" title={t("ad.externalReq")}><p>{L("المدفوعات الإلكترونية تحتاج مزود دفع مرخص ومفاتيح اختبار ثم إنتاج وروابط الإشعارات موثقة. قراءة الطلب الذكي بالذكاء الاصطناعي تحتاج نموذجاً لغوياً مهيأً ويبقى خلف علم. البريد وإشعارات الهاتف والمتصفح والرسائل النصية وواتساب تحتاج مزودي تكامل، والتحقق الثنائي يحتاج مزود هوية. الحالات أدناه أعلام فعلية، وليست اختبارات صحة تكامل أو تأكيد إعداد المفاتيح.","Online payments need a licensed PSP, sandbox and production keys, and verified webhooks. AI reading of smart requests needs a configured language model and remains flag-gated. Email, push, and SMS/WhatsApp need integration providers; two-factor authentication needs an identity provider. The statuses below are real flags, not integration health checks or proof that keys are configured.")}</p></Note>
    <Note tone="warn" title={L("الإطلاق مجاني", "Free at launch")}><p>{L("لا تفعّل خطط الاشتراك أو الرسوم الإجبارية أو أعلام النمو عند الإطلاق. تمنع هذه الصفحة تفعيل أعلام billing وgrowth؛ الخادم الحالي لا يفرض هذا القيد، لذلك لا تستخدم الواجهة وحدها كضمان للإطلاق.","Do not enable subscription plans, mandatory fees, or growth flags at launch. This page blocks enabling billing and growth flags, but the current server does not enforce that launch restriction; the UI alone is not a launch guarantee.")}</p></Note>
    <Section title={L("تفاصيل القيود الفعلية", "Actual restrictions")}><p className="text-sm text-muted-foreground">{L("لا يمكن تفعيل «حفظ الأموال لدى المنصة» لأن المنصة لا تحتفظ بالأموال. بقية الميزات يستطيع مدير المنصة تفعيلها دون فحص جاهزية الخدمة المرتبطة بها. وصف المتطلب في الجدول للتوضيح فقط، وليس تأكيداً أن الخدمة متوفرة.","The platform escrow feature cannot be turned on because the platform holds no funds. Platform admins can turn on the other features without a readiness check of the related service. The requirement text in the table is a description only, not proof the service is available.")}</p></Section>
    <DataTable data={query.data} columns={columns} rowKey={(row) => row.key} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} exportName="feature-flags" initialPageSize={20} empty={L("لا توجد أعلام ميزات مسجلة.","No feature flags are recorded.")} />
    {query.data?.some((row) => row.enabled && launchProtected(row.key)) && <Note tone="warn">{L("هناك علم إيرادات أو نمو مفعّل مخالفاً سياسة إطلاق مجاني. أوقفه قبل الإطلاق؛ هذه حالة بيانات فعلية وليست قيمة افتراضية.","A revenue or growth flag is enabled in conflict with the free-launch policy. Turn it off before launch; this is actual database state, not a default.")}</Note>}
    <ReasonDialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !mutation.isPending) setSelected(null); }} title={enabled ? L("تأكيد تفعيل العلم", "Confirm enabling flag") : L("تأكيد إيقاف العلم", "Confirm disabling flag")} description={selected && <>{flagLabel(selected.key, L)} · <code dir="ltr">{selected.key}</code></>} reason={reason} setReason={setReason} pending={mutation.isPending} min={3} max={400} destructive={!enabled} disabledReason={!platformAdmin ? L("دور موظفك لا يسمح بتغيير الأعلام؛ مدير المنصة فقط.", "Your staff role cannot change flags; only a platform admin can.") : enabled && selected?.key === "payments.escrow" ? L("حفظ الأموال في المنصة غير متاح: لا تحتفظ لبيبد بالأموال.", "Escrow is unavailable: LabiBid does not hold funds.") : enabled && selected && launchProtected(selected.key) ? L("تبقى الإيرادات والاشتراكات والتوسع معطلة عند الإطلاق.", "Revenue, subscriptions, and expansion remain off at launch.") : undefined} onConfirm={() => { if (!selected || !platformAdmin || mutation.isPending || reason.trim().length < 3 || (enabled && (selected.key === "payments.escrow" || launchProtected(selected.key)))) return; mutation.mutate({ key: selected.key, enabled, reason: reason.trim() }); }}>
      {enabled && <Note tone="warn"><p>{L("تفعيل علم لا يثبت تهيئة المفاتيح أو نجاح Webhooks أو تسجيل مزود الإرسال. اختبر التكامل في بيئة الاختبار أولاً، ثم راجع سجلات الفشل.","Enabling a flag does not prove keys, webhooks, or provider registration are configured. Test in a sandbox first and review failed-event logs.")}</p></Note>}
    </ReasonDialog>
  </div>;
}

export default function Flags() {
  return <CapGate cap="flags.manage"><FlagsContent /></CapGate>;
}
