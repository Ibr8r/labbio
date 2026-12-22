import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, Field, Note, Num, SimpleSelect, Spinner } from "@/components/app/ui";
import { JsonBlock, formatJson, type AdminOutputs } from "./_shared";

export type SettingsRow = AdminOutputs["admin"]["settings"][number];
type SettingsValue = Record<string, unknown>;
const BRAND_FIELDS = ["brandName", "arabicMarketingName", "taglineAr", "taglineEn", "supportEmail", "defaultCurrency", "defaultCountry", "defaultLocale"];
const PLATFORM_FIELDS = ["anonymousAliasStyle", "auctionDefaultAntiSnipeWindowSec", "commissionMandatory", "countriesActive", "dataRetentionDays", "defaultLocale", "platformFeePercent", "quotationValidityDays", "requestMinQuoteWindowHours", "supportedLocales", "timezone", "unverifiedOrgOpenRequests", "maxBuyerCompanies", "maxMerchants"];

function stringValue(value: unknown): string { return typeof value === "string" ? value : value == null ? "" : String(value); }
function integerValue(value: unknown): string { return Number.isInteger(value) ? String(value) : ""; }
function validInteger(value: string, min: number, max: number): boolean { const n = Number(value); return value.trim() !== "" && Number.isInteger(n) && n >= min && n <= max; }
function timezoneValid(value: string): boolean { try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return Boolean(value.trim()); } catch { return false; } }

export function SettingsForm({ row, allowed }: { row: SettingsRow; allowed: boolean }) {
  const { t, L } = useI18n();
  const id = useId();
  const utils = trpc.useUtils();
  const initial = row.value as SettingsValue;
  const [value, setValue] = useState<SettingsValue>(() => ({ ...initial }));
  const baseline = useRef(JSON.stringify(initial));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const mutation = trpc.admin.saveSettings.useMutation({
    onSuccess: (_data, variables) => { baseline.current = JSON.stringify(variables.value); toast.success(t("a.saved")); setConfirmOpen(false); void utils.admin.settings.invalidate(); void utils.catalog.publicInfo.invalidate(); void utils.me.bootstrap.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  function update(key: string, next: unknown) { setValue((current) => ({ ...current, [key]: next })); }
  const str = (key: string) => stringValue(value[key]);
  const extras = Object.keys(value).filter((key) => !(row.key === "brand" ? BRAND_FIELDS : PLATFORM_FIELDS).includes(key));
  const errors: Record<string, string> = {};
  if (row.key === "brand") {
    if (str("brandName").trim().length < 2) errors.brandName = L("أدخل حرفين على الأقل.", "Enter at least two characters.");
    if (str("arabicMarketingName").trim().length < 2) errors.arabicMarketingName = L("أدخل حرفين على الأقل.", "Enter at least two characters.");
    if (!/^[A-Z]{3}$/.test(str("defaultCurrency"))) errors.defaultCurrency = L("أدخل رمز عملة من ثلاثة أحرف كبيرة.", "Enter a three-letter uppercase currency code.");
    if (!/^[A-Z]{2}$/.test(str("defaultCountry"))) errors.defaultCountry = L("أدخل رمز بلد من حرفين كبيرين.", "Enter a two-letter uppercase country code.");
    if (!["ar", "en"].includes(str("defaultLocale"))) errors.defaultLocale = L("اختر العربية أو الإنجليزية.", "Choose Arabic or English.");
    if (str("supportEmail") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str("supportEmail"))) errors.supportEmail = L("أدخل بريداً إلكترونياً صحيحاً أو اتركه فارغاً.", "Enter a valid email address or leave it empty.");
  } else {
    if (!validInteger(str("quotationValidityDays"), 1, 365)) errors.quotationValidityDays = L("أدخل يوماً من 1 إلى 365.", "Enter 1–365 days.");
    if (str("maxBuyerCompanies") !== "" && !validInteger(str("maxBuyerCompanies"), 0, 50)) errors.maxBuyerCompanies = L("أدخل رقماً من 0 إلى 50.", "Enter 0–50.");
    if (str("maxMerchants") !== "" && !validInteger(str("maxMerchants"), 0, 50)) errors.maxMerchants = L("أدخل رقماً من 0 إلى 50.", "Enter 0–50.");
    if (str("unverifiedOrgOpenRequests") !== "" && !validInteger(str("unverifiedOrgOpenRequests"), 0, 100)) errors.unverifiedOrgOpenRequests = L("أدخل رقماً من 0 إلى 100.", "Enter 0–100.");
    if (!validInteger(str("requestMinQuoteWindowHours"), 1, 168)) errors.requestMinQuoteWindowHours = L("أدخل ساعات من 1 إلى 168.", "Enter 1–168 hours.");
    if (!validInteger(str("auctionDefaultAntiSnipeWindowSec"), 0, 3600)) errors.auctionAntiSnipe = L("أدخل ثواني من 0 إلى 3600.", "Enter 0–3600 seconds.");
    if (!validInteger(str("dataRetentionDays"), 1, 3650)) errors.dataRetentionDays = L("أدخل أياماً من 1 إلى 3650.", "Enter 1–3650 days.");
    if (!["ar", "en"].includes(str("defaultLocale"))) errors.platformLocale = L("اختر العربية أو الإنجليزية.", "Choose Arabic or English.");
    if (!timezoneValid(str("timezone"))) errors.timezone = L("أدخل منطقة زمنية IANA صحيحة، مثل Asia/Dubai.", "Enter a valid IANA time zone, such as Asia/Dubai.");
    if (str("anonymousAliasStyle").trim().length < 1) errors.alias = L("أدخل نمط الاسم المستعار المسجل.", "Enter the recorded alias style.");
    if (!Array.isArray(value.supportedLocales) || !value.supportedLocales.length || value.supportedLocales.some((locale) => !["ar", "en"].includes(String(locale)))) errors.locales = L("اختر العربية أو الإنجليزية على الأقل.", "Choose at least one of Arabic or English.");
    if (!Array.isArray(value.countriesActive) || !value.countriesActive.length || value.countriesActive.some((country) => !/^[A-Z]{2}$/.test(String(country)))) errors.countries = L("أدخل رموز بلد مفعّلة من حرفين كبيرين مفصولة بفواصل.", "Enter active country codes as two uppercase letters, separated by commas.");
    if (value.commissionMandatory !== false || Number(value.platformFeePercent) !== 0) errors.launchPolicy = L("يبقى الإطلاق مجانياً: لا عمولة إجبارية ونسبة المنصة صفر.", "Launch remains free: no mandatory commission and a zero platform fee.");
  }
  const errorCount = Object.keys(errors).length;
  const jsonSize = JSON.stringify(value).length;
  const sizeInvalid = jsonSize > 8000;
  const changedKeys = [...new Set([...Object.keys(JSON.parse(baseline.current)), ...Object.keys(value)])].filter((key) => JSON.stringify((JSON.parse(baseline.current) as SettingsValue)[key]) !== JSON.stringify(value[key]));
  const brandFields = [
    { key: "brandName", label: L("اسم العلامة اللاتيني", "Latin brand name"), max: 120, dir: "ltr" },
    { key: "arabicMarketingName", label: L("اسم العلامة بالعربية", "Arabic brand name"), max: 120, dir: "rtl" },
    { key: "taglineAr", label: L("الشعار بالعربية", "Arabic tagline"), max: 240, dir: "rtl" },
    { key: "taglineEn", label: L("الشعار بالإنجليزية", "English tagline"), max: 240, dir: "ltr" },
    { key: "supportEmail", label: L("بريد الدعم الرسمي", "Official support email"), max: 254, dir: "ltr", type: "email" },
    { key: "defaultCurrency", label: L("العملة الافتراضية", "Default currency"), max: 3, dir: "ltr" },
    { key: "defaultCountry", label: L("البلد الافتراضي", "Default country"), max: 2, dir: "ltr" },
  ];
  const numericFields = [
    { key: "quotationValidityDays", label: L("صلاحية العروض بالأيام", "Offer validity in days"), min: 1, max: 365 },
    { key: "requestMinQuoteWindowHours", label: L("أدنى نافذة عروض بالطلب بالساعات", "Minimum request quote window in hours"), min: 1, max: 168 },
    { key: "auctionDefaultAntiSnipeWindowSec", label: L("نافذة منع القنص الافتراضية بالثواني", "Default anti-snipe window in seconds"), min: 0, max: 3600 },
    { key: "dataRetentionDays", label: L("مدة الاحتفاظ بالبيانات بالأيام", "Data retention in days"), min: 1, max: 3650 },
    { key: "unverifiedOrgOpenRequests", label: L("الطلبات المفتوحة المسموحة للمنشأة غير الموثّقة (الافتراضي 5)", "Open requests allowed for an unverified company (default 5)"), min: 0, max: 100 },
    { key: "maxBuyerCompanies", label: L("عدد الشركات المشترية المسموح لكل عميل (الافتراضي 2)", "Buyer companies allowed per customer (default 2)"), min: 0, max: 50 },
    { key: "maxMerchants", label: L("عدد حسابات التاجر المسموح لكل عميل (الافتراضي 1)", "Merchant accounts allowed per customer (default 1)"), min: 0, max: 50 },
  ];
  const languages = Array.isArray(value.supportedLocales) ? value.supportedLocales.map(String) : [];
  return <div className="space-y-5">
    <Note tone="warn">{L("هذه إعدادات حقيقية. الحفظ يحدّث الكائن كله ويسجّل قيم قبل وبعد. تبقى الحقول الإضافية غير المعروضة محفوظة. لا تضع مفاتيح API أو كلمات مرور في إعدادات المنصة؛ للاستخدام محرر JSON الكامل.","These are real settings. Saving replaces the entire object and records before/after values. Extra fields not displayed are preserved. Do not put API keys or passwords in platform settings; use the full JSON editor for supported configuration.")}</Note>
    {row.key === "brand" ? <div className="grid gap-4 sm:grid-cols-2">{brandFields.map((field) => <Field key={field.key} label={field.label} required={["brandName", "arabicMarketingName", "defaultCurrency", "defaultCountry", "defaultLocale"].includes(field.key)} htmlFor={`${id}-${field.key}`} error={errors[field.key] ? errors[field.key] : null}><Input id={`${id}-${field.key}`} type={field.type ?? "text"} dir={field.dir} maxLength={field.max} value={str(field.key)} disabled={!allowed || mutation.isPending} onChange={(event) => update(field.key, event.target.value)} /></Field>)}<Field label={L("اللغة الافتراضية", "Default locale")} htmlFor={`${id}-brand-locale`} error={errors.defaultLocale ? errors.defaultLocale : null}><SimpleSelect id={`${id}-brand-locale`} value={str("defaultLocale")} onChange={(next) => update("defaultLocale", next)} options={[{ value: "ar", label: L("العربية", "Arabic") }, { value: "en", label: L("الإنجليزية", "English") }]} disabled={!allowed || mutation.isPending} /></Field></div> : <>
      <div className="grid gap-4 sm:grid-cols-2">{numericFields.map((field) => <Field key={field.key} label={field.label} required htmlFor={`${id}-${field.key}`} error={errors[field.key === "auctionDefaultAntiSnipeWindowSec" ? "auctionAntiSnipe" : field.key] ? errors[field.key === "auctionDefaultAntiSnipeWindowSec" ? "auctionAntiSnipe" : field.key] : null}><Input id={`${id}-${field.key}`} type="number" step={1} min={field.min} max={field.max} value={integerValue(value[field.key])} onChange={(event) => update(field.key, Number(event.target.value))} disabled={!allowed || mutation.isPending} /></Field>)}
        <Field label={L("اللغة الافتراضية", "Default locale")} htmlFor={`${id}-platform-locale`} error={errors.platformLocale ? errors.platformLocale : null}><SimpleSelect id={`${id}-platform-locale`} value={str("defaultLocale")} onChange={(next) => update("defaultLocale", next)} options={[{ value: "ar", label: L("العربية", "Arabic") }, { value: "en", label: L("الإنجليزية", "English") }]} disabled={!allowed || mutation.isPending} /></Field>
        <Field label={L("المنطقة الزمنية IANA", "IANA time zone")} required htmlFor={`${id}-timezone`} error={errors.timezone ? errors.timezone : null}><Input id={`${id}-timezone`} value={str("timezone")} dir="ltr" maxLength={60} onChange={(event) => update("timezone", event.target.value)} disabled={!allowed || mutation.isPending} /></Field>
        <Field label={L("نمط الاسم المستعار", "Alias style")} required htmlFor={`${id}-alias`} error={errors.alias ? errors.alias : null} hint={L("القيمة المسجلة للخادم؛ لا تختر نمطاً غير معتمد.","The recorded server value; do not invent an unapproved style.")}><Input id={`${id}-alias`} value={str("anonymousAliasStyle")} dir="ltr" maxLength={10} onChange={(event) => update("anonymousAliasStyle", event.target.value)} disabled={!allowed || mutation.isPending} /></Field>
        <Field label={L("البلدان المفعّلة", "Active countries")} required htmlFor={`${id}-countries`} error={errors.countries ? errors.countries : null} hint={L("رموز ISO مفصولة بفواصل، مثل AE. توسع البلدان يحتاج مراجعة قانونية.","Comma-separated ISO codes, such as AE. Country expansion needs legal review.")}><Input id={`${id}-countries`} value={Array.isArray(value.countriesActive) ? value.countriesActive.map(String).join(", ") : ""} dir="ltr" maxLength={200} onChange={(event) => update("countriesActive", [...new Set(event.target.value.split(/[,;\s]+/).map((country) => country.trim().toUpperCase()).filter(Boolean))])} disabled={!allowed || mutation.isPending} /></Field></div>
      <Field label={L("اللغات المدعومة", "Supported locales")} error={errors.locales ? errors.locales : null}><div className="flex flex-wrap gap-4">{["ar", "en"].map((locale) => <label key={locale} className="flex items-center gap-2 text-sm"><Checkbox checked={languages.includes(locale)} disabled={!allowed || mutation.isPending} onCheckedChange={(checked) => { const next = checked === true ? [...new Set([...languages, locale])] : languages.filter((item) => item !== locale); update("supportedLocales", next); }} />{locale === "ar" ? L("العربية", "Arabic") : L("الإنجليزية", "English")}</label>)}</div></Field>
      <div className="grid gap-4 sm:grid-cols-2"><Field label={L("نسبة المنصة — صفر عند الإطلاق", "Platform fee — zero at launch")} htmlFor={`${id}-fee`} hint={L("قيمة قراءة فقط لحماية سياسة إطلاق مجاني.","Read-only to protect the free-launch policy.")}><Input id={`${id}-fee`} value={str("platformFeePercent")} readOnly disabled dir="ltr" /></Field><label className="flex items-center gap-2 text-sm"><Checkbox checked={value.commissionMandatory === true} disabled />{L("عمولة إجبارية — معطلة عند الإطلاق", "Mandatory commission — off at launch")}</label></div>
    </>}
    {row.key === "brand" && !str("supportEmail") && <Note tone="warn">{L("لم يُضبط بريد دعم رسمي. هذا الحقل فارغ فعلياً؛ أضف عنواناً حقيقياً قبل الإطلاق، ولا تخمّنه.","No official support email is configured. This field is actually empty; add a real address before launch rather than guessing one.")}</Note>}
    {row.key === "platform" && <Note tone="warn">{L("لإطلاق مجاني لا تُفعّل اشتراكات أو نمو ولا تُفرض عمولة. تمنع هذه النموذج القيمة الإجبارية والرسوم غير الصفرية، لكن saveSettings لا يفرض ذلك على الخادم. تحقق من الأعلام في صفحة الأعلام.","For a free launch, do not enable subscriptions/growth or impose a commission. These forms block mandatory commission and non-zero fees, but saveSettings does not enforce that on the server. Check flags on the flags page.")}</Note>}
    {extras.length > 0 && <Field label={L("حقول إضافية محفوظة", "Preserved extra fields")} htmlFor={`${id}-extras`} hint={L("استخدم محرر JSON الكامل لتعديل هذه الحقول.", "Use the full JSON editor to change these fields.")}><Input id={`${id}-extras`} value={extras.join(", ")} dir="ltr" readOnly disabled /></Field>}
    <p className="text-xs text-muted-foreground">{L("حجم JSON:","JSON length:")} <Num>{jsonSize}</Num> / <Num>8000</Num>. {L("الحد يطبّقه الخادم على النص المسلسل للإعدادات.", "The server enforces this limit on the serialized settings value.")}</p>
    {errorCount > 0 && <p className="text-sm text-destructive" role="alert">{L("صحّح الحقول المشار إليها قبل الحفظ.","Correct the indicated fields before saving.")}</p>}
    {sizeInvalid && <p className="text-sm text-destructive" role="alert">{L("الإعدادات أكبر من الحد المسموح.","Settings exceed the allowed size.")}</p>}
    <div className="flex flex-wrap items-center gap-3"><Button disabled={!allowed || mutation.isPending || errorCount > 0 || sizeInvalid || changedKeys.length === 0} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.") : errorCount || sizeInvalid ? L("صحّح أخطاء النموذج أولاً.", "Fix form errors first.") : changedKeys.length === 0 ? L("لا توجد تغييرات للحفظ.", "No changes to save.") : undefined} onClick={() => { if (allowed && !errorCount && !sizeInvalid && changedKeys.length) setConfirmOpen(true); }}>{L("حفظ الإعدادات", "Save settings")}</Button>{changedKeys.length === 0 && <span className="text-xs text-muted-foreground">{L("لم تتغير القيم بعد.", "Values have not changed yet.")}</span>}</div>
    <ConfirmDialog open={confirmOpen} onOpenChange={(open) => { if (!mutation.isPending) setConfirmOpen(open); }} title={row.key === "brand" ? L("تأكيد حفظ إعدادات العلامة", "Confirm saving brand settings") : L("تأكيد حفظ إعدادات المنصة", "Confirm saving platform settings")} description={<Num>{row.key}</Num>} destructive pending={mutation.isPending} onConfirm={() => { if (allowed && !mutation.isPending && !errorCount && !sizeInvalid) mutation.mutate({ key: row.key as "brand" | "platform", value }); }}><div className="space-y-2"><p className="text-sm">{L("سيُستبدل الكائن المحفوظ، وتُسجّل القيم قبل وبعد في سجل التدقيق.","The stored object will be replaced, and before/after values will be recorded in audit.")}</p><JsonBlock value={value} /><Note tone="info">{L("saveSettings لا يقبل سبباً؛ لذلك لا تُرسل خانة سبب غير مدعومة. تُحفظ القيم قبل وبعد فعلياً.","saveSettings accepts no reason; no unsupported reason field is sent. Actual before/after values are saved.")}</Note></div></ConfirmDialog>
  </div>;
}

export function SettingsJsonEditor({ row, onClose, allowed }: { row: SettingsRow; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const id = useId();
  const utils = trpc.useUtils();
  const [text, setText] = useState(formatJson(row.value));
  const [confirmOpen, setConfirmOpen] = useState(false);
  let parsed: unknown;
  let parseError: string | null = null;
  try { parsed = JSON.parse(text); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parseError = L("أدخل كائن JSON واحداً، وليس مصفوفة أو قيمة بسيطة.", "Enter one JSON object, not an array or scalar value."); } catch { parseError = L("JSON غير صالح؛ صحّح الصياغة والفواصل وعلامات الاقتباس.", "Invalid JSON; correct the syntax, commas, and quotes."); }
  const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as SettingsValue : {};
  const sizeInvalid = JSON.stringify(obj).length > 8000;
  const launchInvalid = row.key === "platform" && (obj.commissionMandatory === true || (obj.platformFeePercent != null && Number(obj.platformFeePercent) !== 0));
  const invalid = Boolean(parseError) || sizeInvalid || launchInvalid;
  const mutation = trpc.admin.saveSettings.useMutation({ onSuccess: () => { toast.success(t("a.saved")); void utils.admin.settings.invalidate(); void utils.catalog.publicInfo.invalidate(); void utils.me.bootstrap.invalidate(); void utils.admin.audit.invalidate(); onClose(); }, onError: (error) => toast.error(errMsg(error, t)) });
  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}><DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>{L("محرر JSON الكامل", "Full JSON editor")}</DialogTitle><DialogDescription><Num>{row.key}</Num> · {L("هذا الكائن كله يُستبدل عند الحفظ.","The entire object is replaced on save.")}</DialogDescription></DialogHeader><Note tone="warn">{L("احتفظ بالمفاتيح الإضافية التي تريدها. لا تضع مفاتيح API أو أسراراً في قاعدة الإعدادات. الحجم الأقصى 8000 حرف من JSON المسلسل، وفق الخادم.","Preserve any extra keys you need. Do not put API keys or secrets in settings storage. The maximum is 8,000 characters of serialized JSON, as enforced by the server.")}</Note><Field label={L("كائن الإعدادات", "Settings object")} htmlFor={`${id}-json`} error={parseError} hint={L("الأرقام والحروف والنصوص داخل JSON بيانات، لا تُستبدل.", "Numbers, booleans, and strings in JSON are data and must remain valid JSON.")}><Textarea id={`${id}-json`} value={text} onChange={(event) => setText(event.target.value)} dir="ltr" className="min-h-96 font-mono text-xs" disabled={!allowed || mutation.isPending} aria-invalid={Boolean(parseError)} /></Field><p className="text-xs text-muted-foreground">{L("حجم الكائن:","Object length:")} <Num>{JSON.stringify(obj).length}</Num> / <Num>8000</Num></p>{sizeInvalid && <p role="alert" className="text-sm text-destructive">{L("تجاوزت الحد المسموح.", "The size limit is exceeded.")}</p>}{launchInvalid && <Note tone="warn">{L("سياسة الإطلاق مجاني تمنع العمولة الإجبارية والرسوم غير الصفرية. هذه حماية واجهة فقط؛ الخادم لا يفرضها.","The free-launch policy blocks mandatory commission and non-zero fees. This is UI protection only; the server does not enforce it.")}</Note>}<DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{t("a.cancel")}</Button><Button disabled={!allowed || invalid || mutation.isPending} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.") : invalid ? L("صحّح JSON أو القيد قبل الحفظ.", "Fix the JSON or restriction before saving.") : undefined} onClick={() => { if (allowed && !invalid) setConfirmOpen(true); }}>{t("a.save")}</Button></DialogFooter><ConfirmDialog open={confirmOpen} onOpenChange={(open) => { if (!mutation.isPending) setConfirmOpen(open); }} title={L("تأكيد استبدال إعدادات JSON", "Confirm replacing JSON settings")} pending={mutation.isPending} destructive onConfirm={() => { if (allowed && !invalid && !mutation.isPending) mutation.mutate({ key: row.key as "brand" | "platform", value: obj }); }}><Note tone="warn">{L("يستبدل الحفظ الكائن كله، وليس الحقول التي عُدّلت فقط. راجع الكائن بعناية. لا يقبل saveSettings سبباً.","Saving replaces the whole object, not only edited fields. Review it carefully. saveSettings accepts no reason.")}</Note><JsonBlock value={obj} /></ConfirmDialog></DialogContent></Dialog>;
}
