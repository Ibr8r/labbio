import { useState } from "react";
import { Calculator, Settings as SettingsIcon } from "lucide-react";
import { Link } from "wouter";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, Tag } from "@/components/app/ui";
import { BooleanTag, CapGate, JsonBlock, compactTime, type AdminOutputs } from "./_shared";
import { SettingsForm, SettingsJsonEditor, type SettingsRow } from "./SettingsForms";

type TaxRow = AdminOutputs["catalog"]["taxRules"][number];

function SettingsContent() {
  const { t, L } = useI18n();
  const query = trpc.admin.settings.useQuery();
  const taxes = trpc.catalog.taxRules.useQuery();
  const [jsonRow, setJsonRow] = useState<SettingsRow | null>(null);
  const editable = query.data?.filter((row) => row.key === "brand" || row.key === "platform") ?? [];
  const readOnly = query.data?.filter((row) => row.key !== "brand" && row.key !== "platform") ?? [];
  const taxColumns : Column<TaxRow>[] = [
    { key: "country", header: L("البلد", "Country"), cell: (r: TaxRow) => <span dir="ltr">{r.countryCode}</span>, csv: (r: TaxRow) => r.countryCode, sortValue: (r: TaxRow) => r.countryCode },
    { key: "nameAr", header: L("الاسم بالعربية", "Arabic name"), cell: (r: TaxRow) => r.nameAr, searchValue: (r: TaxRow) => r.nameAr, csv: (r: TaxRow) => r.nameAr, sortValue: (r: TaxRow) => r.nameAr },
    { key: "nameEn", header: L("الاسم بالإنجليزية", "English name"), cell: (r: TaxRow) => r.nameEn, searchValue: (r: TaxRow) => r.nameEn, csv: (r: TaxRow) => r.nameEn, sortValue: (r: TaxRow) => r.nameEn },
    { key: "rate", header: L("النسبة", "Rate"), cell: (r: TaxRow) => <span><Num>{r.rate}</Num>%</span>, csv: (r: TaxRow) => r.rate, sortValue: (r: TaxRow) => Number(r.rate) },
    { key: "inclusive", header: L("شامل الضريبة", "Tax inclusive"), cell: (r: TaxRow) => <BooleanTag value={r.isInclusive} />, searchValue: (r: TaxRow) => r.isInclusive ? "inclusive" : "exclusive", csv: (r: TaxRow) => r.isInclusive },
  ];
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <div className="space-y-6">
    <PageHeader title={t("nav.settings")} subtitle={L("إعدادات المنصة والعلامة الحقيقية وقواعد الضريبة المرجعية. لا تحتفظ لبيبد بالأموال ولا تصدر فواتير ضريبية.","Real platform and brand settings and reference tax data. LabiBid holds no funds and issues no tax invoices.")} badge={<SettingsIcon className="size-5 text-teal" />} actions={<Button variant="outline" disabled={query.isFetching || Boolean(jsonRow)} onClick={() => void query.refetch()}>{t("a.retry")}</Button>} />
    <Note tone="warn" title={L("إعدادات حقيقية لا نماذج تجريبية", "Real settings, not sample forms")}><p>{L("القيم تعكس صفوف قاعدة البيانات. واجهة saveSettings تقبل كائن brand أو platform فقط، وتستبدل الكائن المحفوظ وتوثّق قبل/بعد. الصفوف الأخرى للقراءة فقط.","Values reflect database rows. saveSettings accepts only a brand or platform object, replaces the stored object, and records before/after values. Other rows are read-only.")}</p></Note>
    {editable.length === 0 && <Note tone="warn">{L("لا يوجد صف إعدادات قابل للتحرير في البيانات الحالية. يمكن للخادم إنشاء brand أو platform عبر الحفظ، لكن لا تُنشئ واجهة إعدادات وهمية.","No editable settings row exists in the current data. The server can create brand or platform through saving, but no fake settings form is invented.")}</Note>}
    {editable.map((row) => <Section key={row.key} title={row.key === "brand" ? L("إعدادات العلامة", "Brand settings") : L("إعدادات المنصة", "Platform settings")} description={<span><Num>{row.key}</Num> · {L("آخر حفظ:","Last saved:")} {compactTime(row.updatedAt)} · {L("المستخدم:","User:")} <Num>{row.updatedByUserId ?? "—"}</Num></span>} actions={<Button variant="outline" size="sm" onClick={() => setJsonRow(row)}>{L("محرر JSON الكامل", "Full JSON editor")}</Button>}><SettingsForm key={`${row.key}-${new Date(row.updatedAt).getTime()}`} row={row} allowed /></Section>)}
    <Section title={L("إعدادات أخرى — للقراءة فقط", "Other settings — read-only")}><div className="space-y-4">{readOnly.length === 0 ? <p className="text-sm text-muted-foreground">{L("لا توجد صفوف إعدادات أخرى.","No other settings rows.")}</p> : readOnly.map((row) => <div key={row.key} className="space-y-3 rounded-xl border border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold"><Num>{row.key}</Num></h3><p className="text-xs text-muted-foreground">{compactTime(row.updatedAt)} · {L("المستخدم:","User:")} <Num>{row.updatedByUserId ?? "—"}</Num></p></div><Tag>{L("للقراءة فقط","Read only")}</Tag></div><JsonBlock value={row.value} /><p className="text-xs text-muted-foreground">{L("لا تقبل saveSettings هذا المفتاح. للمحتوى القانوني استخدم صفحة المحتوى، وللأعلام استخدم صفحة الأعلام. لا تُحفظ هذه القيم عبر واجهة غير مدعومة.","saveSettings does not accept this key. Use CMS for legal content and the flags page for feature flags. These values are not saved through an unsupported route.")}</p></div>)}</div></Section>
    <Section title={L("خطط الاشتراكات والإطلاق المجاني", "Subscription plans and free launch")}><div className="space-y-3 text-sm"><Tag tone="teal">{L("مجاني عند الإطلاق","Free at launch")}</Tag><p>{L("لا رسوم اشتراك أو عمولة إجبارية عند الإطلاق. هذا إعداد بيانات وليس آلية دفع. لا تضع مفاتيح مزودي الدفع أو الأسرار في إعدادات المنصة.","No subscription fee or mandatory commission at launch. This is configuration data, not a payment mechanism. Do not put payment-provider keys or secrets in platform settings.")}</p><Link href="/admin/flags" className="inline-block text-teal hover:underline">{L("مراجعة أعلام الإيرادات والنمو","Review revenue and growth flags")}</Link></div></Section>
    <Section title={<span className="flex items-center gap-2"><Calculator className="size-5 text-teal" />{L("قواعد ضريبة القيمة المضافة — مرجع للقراءة", "VAT rules — reference only")}</span>} description={L("القيمة الرقمية تمثل نسبة مئوية، وليست مبلغاً نقدياً. المصدر هو catalog.taxRules العامة النشطة.","The numeric value represents a percentage, not money. The source is the public catalog.taxRules procedure for active rules.")}><DataTable data={taxes.data} columns={taxColumns} rowKey={(row) => row.countryCode} isLoading={taxes.isLoading} error={taxes.error} onRetry={() => void taxes.refetch()} exportName="tax-rules-reference" initialPageSize={10} empty={L("لا توجد قواعد ضريبة نشطة مسجلة.","No active tax rules are recorded.")} /><Note tone="legal" className="mt-4"><p>{L("ضريبة القيمة المضافة بيانات وليست منطقاً ثابتاً في الشيفرة. قاعدة الإمارات المبدئية 5% ضمن بيانات الإطلاق، والقيم الفعلية معروضة أعلاه. راجع مختصاً قانونياً قبل تغيير الضريبة أو التوسع لبلد جديد. لا توفر الواجهة تعديل قواعد الضريبة.","VAT is data, not hard-coded business logic. The seeded UAE baseline is 5%, and actual values appear above. Obtain legal advice before changing tax rates or expanding to a new country. This UI offers no tax-rule mutation API.")}</p></Note></Section>
    {jsonRow && <SettingsJsonEditor key={`${jsonRow.key}-json`} row={jsonRow} allowed onClose={() => setJsonRow(null)} />}
  </div>;
}

export default function Settings() {
  return <CapGate cap="settings.manage"><SettingsContent /></CapGate>;
}
