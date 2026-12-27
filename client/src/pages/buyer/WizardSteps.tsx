import { cn } from "@/lib/utils";
import { CategoryBrowser } from "@/components/app/CategoryBrowser";
import { useEffect, useRef, useState } from "react";
import { CHOOSABLE_REQUEST_TYPES, REQUEST_TYPE_INFO, isChoosableRequestType } from "@shared/requestTypes";
import { normalizeSearch } from "@shared/search";
import {
  ArrowDown,
  ArrowUp,
  Check,
  FileSpreadsheet,
  LockKeyhole,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import {
  errMsg,
  fmtDate,
  fmtDateTime,
  fmtNum,
  fromLocalInput,
} from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Countdown,
  EmptyState,
  Field,
  FileUploader,
  Money,
  Note,
  Num,
  PrivacyNote,
  Section,
  SimpleSelect,
  Spinner,
  Tag,
} from "@/components/app/ui";
import type { UploadedFile } from "@/lib/upload";
import { PaymentPlanEditor, PaymentPlanView } from "@/components/app/PaymentPlan";
import {
  AuctionRules,
  CategoryCrumb,
  DECIMAL_RE,
  EVALUATION_KEYS,
  PERIOD_UNITS,
  REQUEST_TYPES,
  SelectionCard,
  aliasText,
  canDecide,
  evaluationLabel,
  formFromRequest,
  newItem,
  periodUnitLabel,
  useDebounced,
  RequestItemsTable,
  type Approval,
  type BuyerMembership,
  type CatalogRow,
  type CategoryField,
  type CategoryFull,
  type Country,
  type FormState,
  type Region,
  type RequestFull,
} from "./_shared";

export type WizardProps = {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  errors: Record<string, string>;
  categories?: CatalogRow[];
  category?: CategoryFull | null;
  regions?: Region[];
  countries?: Country[];
  fieldFiles: Record<string, UploadedFile[]>;
  setFieldFiles: React.Dispatch<
    React.SetStateAction<Record<string, UploadedFile[]>>
  >;
  savedAttachments: RequestFull["attachments"];
  newFiles: UploadedFile[];
  setNewFiles: React.Dispatch<React.SetStateAction<UploadedFile[]>>;
  memberships: BuyerMembership[];
  policyHint?: string;
  matchingLoading: boolean;
  matchingError?: unknown;
  matchingCount?: number;
  busy: boolean;
  flow?: "quick" | "professional";
};
type StepProps = WizardProps;
type Patch = Partial<FormState>;
const uploadHint = (L: (ar: string, en: string) => string) =>
  L(
    "PDF، صور، DOCX، XLSX، CSV · الحد الأقصى 10 ميغابايت لكل ملف",
    "PDF, images, DOCX, XLSX, CSV · 10 MB maximum per file"
  );

export function fieldVisible(
  field: CategoryField,
  values: Record<string, unknown>
) {
  const conditions = (field.conditional ?? []) as Array<{
    field?: string;
    equals?: unknown;
    value?: unknown;
  }>;
  if (!conditions.length) return true;
  return conditions.every(c => {
    if (!c.field) return true;
    const value = values[c.field];
    const expected = "equals" in c ? c.equals : c.value;
    if (expected === undefined) return true;
    return Array.isArray(value)
      ? value.some(v => String(v) === String(expected))
      : String(value ?? "") === String(expected);
  });
}
export function fieldEmpty(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && !value.length)
  );
}
export function validateDynamicFields(
  fields: CategoryField[],
  values: Record<string, unknown>,
  L: (ar: string, en: string) => string
) {
  const errors: Record<string, string> = {};
  for (const f of fields.filter(f => f.isActive && fieldVisible(f, values))) {
    const value = values[f.id];
    const key = `field.${f.id}`;
    const label = L(f.labelAr, f.labelEn);
    if (f.required && fieldEmpty(value)) {
      errors[key] = L(`أدخل ${label}`, `${label} is required`);
      continue;
    }
    if (fieldEmpty(value)) continue;
    if (f.type === "number") {
      const n = Number(value);
      const v = (f.validation ?? {}) as {
        min?: number;
        max?: number;
        integer?: boolean;
      };
      if (!Number.isFinite(n) || !DECIMAL_RE.test(String(value)))
        errors[key] = L(
          "أدخل رقماً صحيحاً بالخانات اللاتينية",
          "Enter a valid number using Latin digits"
        );
      else if (v.integer && !Number.isInteger(n))
        errors[key] = L(
          "يجب أن يكون العدد صحيحاً",
          "The value must be a whole number"
        );
      else if (v.min != null && n < v.min)
        errors[key] = L(
          `القيمة الدنيا ${fmtNum(v.min)}`,
          `Minimum: ${fmtNum(v.min)}`
        );
      else if (v.max != null && n > v.max)
        errors[key] = L(
          `القيمة القصوى ${fmtNum(v.max)}`,
          `Maximum: ${fmtNum(v.max)}`
        );
    }
    if (f.type === "text" && String(value).length > 500)
      errors[key] = L("النص يتجاوز 500 حرف", "The text exceeds 500 characters");
    if (f.type === "date" && Number.isNaN(new Date(String(value)).getTime()))
      errors[key] = L("أدخل تاريخاً صالحاً", "Enter a valid date");
  }
  return errors;
}

export function DynamicFields({
  fields,
  form,
  setForm,
  errors,
  fieldFiles,
  setFieldFiles,
}: {
  fields: CategoryField[];
  form: FormState;
  setForm: WizardProps["setForm"];
  errors: Record<string, string>;
  fieldFiles: WizardProps["fieldFiles"];
  setFieldFiles: WizardProps["setFieldFiles"];
}) {
  const { t, L, bi } = useI18n();
  function setValue(id: string, value: unknown) {
    setForm(f => ({ ...f, fieldValues: { ...f.fieldValues, [id]: value } }));
  }
  if (!fields.length)
    return (
      <Note>
        {L(
          "لا توجد حقول إضافية لهذه الفئة. يمكنك إضافة التفاصيل في وصف الطلب وبنوده.",
          "This category has no additional fields. Add details to your description and items."
        )}
      </Note>
    );
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {fields
        .filter(f => fieldVisible(f, form.fieldValues))
        .map(f => {
          const id = `dynamic-${f.id}`;
          const value = form.fieldValues[f.id];
          const label = bi(f);
          const options = (f.options ?? []) as Array<{
            ar: string;
            en: string;
          }>;
          const rules = (f.validation ?? {}) as { min?: number; max?: number };
          return (
            <Field
              key={f.id}
              label={label}
              required={f.required}
              htmlFor={id}
              error={errors[`field.${f.id}`]}
              hint={
                f.type === "number" && (rules.min != null || rules.max != null)
                  ? L(
                      `النطاق: ${fmtNum(rules.min)} – ${fmtNum(rules.max)}`,
                      `Range: ${fmtNum(rules.min)} – ${fmtNum(rules.max)}`
                    )
                  : undefined
              }
            >
              {f.type === "boolean" ? (
                <label className="flex min-h-9 items-center gap-2 text-sm">
                  <Switch
                    id={id}
                    checked={Boolean(value)}
                    onCheckedChange={v => setValue(f.id, v)}
                  />
                  {value ? t("a.yes") : t("a.no")}
                </label>
              ) : f.type === "select" ? (
                <SimpleSelect
                  id={id}
                  value={typeof value === "string" ? value : ""}
                  onChange={v => setValue(f.id, v)}
                  options={[
                    { value: "", label: L("اختر…", "Select…") },
                    ...options.map(o => ({ value: o.en, label: bi(o) })),
                  ]}
                />
              ) : f.type === "multiselect" ? (
                <div
                  className="space-y-2 rounded-lg border border-border p-3"
                  id={id}
                >
                  {options.map(o => (
                    <label
                      key={o.en}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={Array.isArray(value) && value.includes(o.en)}
                        onCheckedChange={checked =>
                          setValue(
                            f.id,
                            checked
                              ? [...(Array.isArray(value) ? value : []), o.en]
                              : (Array.isArray(value) ? value : []).filter(
                                  v => v !== o.en
                                )
                          )
                        }
                      />
                      {bi(o)}
                    </label>
                  ))}
                </div>
              ) : f.type === "file" ? (
                <div className="space-y-2">
                  {!form.id ? (
                    <Note>
                      {L(
                        "احفظ المسودة أولاً لرفع هذا الملف. يمكنك حفظها من زر الحفظ أدناه ثم العودة لإكمال الحقل.",
                        "Save a draft first to attach this file. Use Save draft below, then return to complete the field."
                      )}
                    </Note>
                  ) : (
                    <>
                      <FileUploader
                        context="request"
                        requestId={form.id}
                        value={fieldFiles[f.id] ?? []}
                        onChange={files => {
                          setFieldFiles(s => ({ ...s, [f.id]: files }));
                          setValue(
                            f.id,
                            files.map(x => x.id)
                          );
                          setForm(current => ({
                            ...current,
                            attachmentIds: [
                              ...new Set([
                                ...current.attachmentIds,
                                ...files.map(x => x.id),
                              ]),
                            ],
                          }));
                        }}
                        hint={uploadHint(L)}
                        label={L("رفع ملفات الحقل", "Upload field files")}
                      />
                      <p className="text-xs text-muted-foreground">
                        {L(
                          "إزالة ملف من الاختيار لا تحذفه من التخزين الخاص.",
                          "Removing a file from the selection does not delete its private stored copy."
                        )}
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <Input
                  id={id}
                  type={
                    f.type === "date"
                      ? "date"
                      : f.type === "number"
                        ? "text"
                        : "text"
                  }
                  inputMode={f.type === "number" ? "decimal" : undefined}
                  dir={f.type === "number" ? "ltr" : undefined}
                  value={
                    typeof value === "string"
                      ? value
                      : value != null
                        ? String(value)
                        : ""
                  }
                  maxLength={
                    f.type === "text" ||
                    f.type === "unit" ||
                    f.type === "location"
                      ? 500
                      : undefined
                  }
                  onChange={e => setValue(f.id, e.target.value)}
                />
              )}
            </Field>
          );
        })}
    </div>
  );
}

/**
 * "Describe what you need" — rule-based classification (no AI, nothing stored): suggests the category,
 * request type, quantity, rental period and emirate from one sentence. Nothing is applied until the buyer clicks.
 */
function DescribeNeed({
  form,
  setForm,
  busy,
  eligibleIds,
  simple,
  text,
}: {
  form: FormState;
  setForm: React.Dispatch<React.SetStateAction<FormState>>;
  busy?: boolean;
  eligibleIds: Set<string>;
  simple: boolean;
  /** what the buyer typed in the one category box: a word or a whole sentence */
  text: string;
}) {
  const { t, L, bi } = useI18n();
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const v = text.trim();
    const id = setTimeout(() => setAsked(v.length >= 3 ? v : ""), 400);
    return () => clearTimeout(id);
  }, [text]);
  const q = trpc.catalog.classify.useQuery(
    { text: asked },
    { enabled: asked.length >= 3, staleTime: 300_000 }
  );
  const r = q.data;
  const cats = (r?.categories ?? []).filter(c => eligibleIds.has(c.id)).slice(0, 4);
  // the classifier returns normalised unit codes; buyers read and keep them in their own language
  const unitLabel = (u: string) => ({ m3: L("م³", "m³"), m2: L("م²", "m²"), m: L("م", "m"), pcs: L("قطعة", "pcs"), t: L("طن", "t"), kg: L("كغ", "kg") } as Record<string, string>)[u] ?? u;
  const emirateName = (code: string | null) =>
    code ? EMIRATE_NAMES[code]?.[L("ar", "en") as "ar" | "en"] ?? code : null;
  function apply(categoryId: string) {
    if (!r) return;
    setForm(f => {
      const items = [...f.items];
      if (items[0] && (r.quantity || (r.requestType === "rental" && r.duration))) {
        items[0] = {
          ...items[0],
          description: items[0].description || asked.slice(0, 300),
          ...(r.quantity ? { quantity: String(r.quantity.qty), unit: unitLabel(r.quantity.unit) } : {}),
          ...(r.requestType === "rental" && r.duration
            ? { rentalPeriodValue: String(r.duration.value), rentalPeriodUnit: r.duration.unit }
            : r.requestType === "rental"
              ? { rentalPeriodUnit: items[0].rentalPeriodUnit || "day" }
              : {}),
        };
      }
      return {
        ...f,
        categoryId,
        title: f.title || asked.slice(0, 200),
        description: f.description || asked,
        ...(simple ? {} : { requestType: r.requestType }),
        ...(r.emirateCode && !f.emirateCode ? { emirateCode: r.emirateCode } : {}),
        items,
      };
    });
    toast.success(L("طُبّقت الاقتراحات — راجعها في الخطوات التالية.", "Suggestions applied — review them in the next steps."));
  }
  if (!asked || !r || !cats.length) return null;
  return (
    <div className="rounded-lg border border-gold/40 bg-gold/5 p-3" data-testid="category-suggestions">
      <p className="mb-2 inline-flex items-center gap-2 text-sm font-semibold">
        <Sparkles className="size-4 text-gold" aria-hidden />
        {L("مقترح من وصفك", "Suggested from your description")}
      </p>
      {(
        <div className="space-y-3" aria-live="polite">
          <div className="flex flex-wrap gap-2 text-xs">
            {!simple && <Tag tone="blue">{t(`type.${r.requestType}`)}</Tag>}
            {r.quantity && (
              <Tag tone="neutral">
                <Num>{r.quantity.qty.toLocaleString("en")}</Num> {unitLabel(r.quantity.unit)}
              </Tag>
            )}
            {r.duration && (
              <Tag tone="neutral">
                <Num>{r.duration.value}</Num> {periodUnitLabel(r.duration.unit, L)}
              </Tag>
            )}
            {r.emirateCode && <Tag tone="teal">{emirateName(r.emirateCode)}</Tag>}
          </div>
          {(
            <ul className="grid gap-2 sm:grid-cols-2">
              {cats.map((c, i) => (
                <li key={c.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => apply(c.id)}
                    aria-pressed={form.categoryId === c.id}
                    className={`flex w-full items-start gap-2 rounded-lg border p-3 text-start transition-colors ${form.categoryId === c.id ? "border-teal bg-teal/5" : "border-border hover:bg-muted/50"}`}
                  >
                    {form.categoryId === c.id ? (
                      <Check className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />
                    ) : (
                      <span className="mt-0.5 size-4 shrink-0 text-center text-xs font-bold text-muted-foreground">{i + 1}</span>
                    )}
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{bi(c.breadcrumb[c.breadcrumb.length - 1] ?? c)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {c.breadcrumb.slice(0, -1).map(b => bi(b)).join(" / ")}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const EMIRATE_NAMES: Record<string, { ar: string; en: string }> = {
  AUH: { ar: "أبوظبي", en: "Abu Dhabi" },
  DXB: { ar: "دبي", en: "Dubai" },
  SHJ: { ar: "الشارقة", en: "Sharjah" },
  AJM: { ar: "عجمان", en: "Ajman" },
  UAQ: { ar: "أم القيوين", en: "Umm Al Quwain" },
  RAK: { ar: "رأس الخيمة", en: "Ras Al Khaimah" },
  FUJ: { ar: "الفجيرة", en: "Fujairah" },
};

export function CategoryStep({
  form,
  setForm,
  errors,
  categories,
  category,
  busy,
  simple = false,
  ...rest
}: StepProps & { simple?: boolean }) {
  const { t, L, bi } = useI18n();
  const [search, setSearch] = useState("");
  const byId = new Map((categories ?? []).map(c => [c.id, c]));
  function chain(id: string | null) {
    const out: CatalogRow[] = [];
    let c = id ? byId.get(id) : undefined;
    while (c) {
      out.unshift(c);
      c = c.parentId ? byId.get(c.parentId) : undefined;
    }
    return out;
  }
  const terms = normalizeSearch(search).split(" ").filter(Boolean);
  // services and subcategories in active, non-regulated sections; a service listed under two parents
  // (catalog link) appears once, with the other place shown as "also under"
  const orderable = (categories ?? []).filter(
    c => c.isActive && (c.level === 2 || c.level === 3)
  );
  const regulatedCount = orderable.filter(
    c => !c.canonicalId && chain(c.id).some(p => p.isRegulated)
  ).length;
  const eligible = orderable.filter(
    c => !c.canonicalId && !chain(c.id).some(p => p.isRegulated)
  );
  const linksOf = new Map<string, CatalogRow[]>();
  for (const c of orderable)
    if (c.canonicalId)
      linksOf.set(c.canonicalId, [...(linksOf.get(c.canonicalId) ?? []), c]);
  const haystack = (c: CatalogRow) =>
    normalizeSearch(
      [c, ...(linksOf.get(c.id) ?? [])]
        .map(x => `${x.nameAr} ${x.nameEn} ${x.slug} ${chain(x.id).map(p => `${p.nameAr} ${p.nameEn}`).join(" ")}`)
        .join(" ")
    );
  const filtered = eligible.filter(
    c => !terms.length || terms.every(tk => haystack(c).includes(tk))
  );
  const selected = byId.get(form.categoryId);
  const eligibleIds = new Set(eligible.map(c => c.id));
  return (
    <div className="space-y-6">
      <Section
        title={L("ما الذي تحتاجه؟", "What do you need?")}
        description={L(
          "ابحث باسم الخدمة، أو صف حاجتك بجملة مثل «أحتاج سقالات في أبوظبي لمدة 3 أشهر» فنقترح الفئة ونوع الطلب والكمية والإمارة، وأنت تؤكد.",
          "Search by service name, or describe your need in a sentence like “I need scaffolding in Abu Dhabi for 3 months” — we suggest the category, request type, quantity and emirate, and you confirm."
        )}
      >
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={L(
                  "ابحث عن خدمة أو صف ما تحتاجه…",
                  "Search a service or describe your need…"
                )}
                className="ps-9"
                aria-label={L("البحث عن فئة أو وصف الطلب", "Search categories or describe your need")}
                maxLength={300}
              />
            </div>
            <DescribeNeed
              form={form}
              setForm={setForm}
              busy={busy}
              eligibleIds={eligibleIds}
              simple={simple}
              // a sentence, or a word the list can't match, goes to the suggestions; a matching word just filters
              text={terms.length >= 3 || (terms.length && !filtered.length) ? search : ""}
            />
            <p className="text-xs text-muted-foreground">
              <Num>{filtered.length}</Num>{" "}
              {L(
                "نتيجة ضمن الخدمات والأقسام الفرعية المتاحة للطلب",
                "services and subcategories you can request"
              )}
              {regulatedCount > 0 && !terms.length && (
                <>
                  {" · "}
                  <Num>{regulatedCount}</Num>{" "}
                  {L(
                    "خدمة أخرى في أقسام منظَّمة (قانونية، مالية وتأمين، موارد بشرية، صحية، حراسة) تحتاج مراجعة ترخيص قبل فتح الطلبات عليها، لذلك لا تظهر هنا.",
                    "more are in regulated sections (legal, finance and insurance, HR, healthcare, guarding) that need a licensing review before requests open, so they are not listed here."
                  )}
                </>
              )}
            </p>
            {!terms.length ? (
              <CategoryBrowser hideSearch excludeRegulated selected={new Set(form.categoryId ? [form.categoryId] : [])} onPick={c => { if (!busy) setForm(f => ({ ...f, categoryId: c.id })); }} />
            ) : (
            <div className="scroll-x max-h-72 space-y-1 overflow-y-auto pe-1">
              {filtered.map(c => (
                <button
                  type="button"
                  key={c.id}
                  disabled={busy}
                  aria-pressed={form.categoryId === c.id}
                  onClick={() => setForm(f => ({ ...f, categoryId: c.id }))}
                  className={`flex w-full items-center gap-3 rounded-lg border p-3 text-start ${form.categoryId === c.id ? "border-teal bg-teal/5" : "border-transparent hover:border-border hover:bg-muted/50"}`}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    {form.categoryId === c.id ? (
                      <Check className="size-4 text-teal" aria-hidden />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{bi(c)}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {chain(c.id).slice(0, -1).map(bi).join(" / ")}
                    </span>
                    {(linksOf.get(c.id) ?? []).map(l => (
                      <span key={l.id} className="mt-0.5 block text-xs text-muted-foreground">
                        {L("مدرجة أيضاً ضمن: ", "Also listed under: ")}
                        {chain(l.id).slice(0, -1).map(bi).join(" / ")}
                      </span>
                    ))}
                  </span>
                </button>
              ))}
            </div>
            )}
            {!filtered.length && (
              <p className="py-6 text-center text-sm text-muted-foreground" data-testid="no-category-match">
                {L(
                  "لا توجد خدمة بهذا الاسم. اختر من الاقتراحات أعلاه إن ظهرت، أو جرّب كلمة أخرى.",
                  "No service by that name. Pick from the suggestions above if any, or try another word."
                )}
              </p>
            )}
          </div>
          {!simple && (
            <Field
              label={L("نوع الطلب", "Request type")}
              required
              hint={L("طريقة استقبال العروض (عروض أسعار، مغلقة، مزاد) تختارها في خطوة لاحقة.", "How offers are received (quotations, sealed, auction) is chosen in a later step.")}
            >
              <div id="request-type" role="radiogroup" aria-label={L("نوع الطلب", "Request type")} className="grid gap-2 sm:grid-cols-2" data-testid="request-type-picker">
                {[...CHOOSABLE_REQUEST_TYPES, ...(isChoosableRequestType(form.requestType) ? [] : [form.requestType])].map(v => {
                  const info = isChoosableRequestType(v) ? REQUEST_TYPE_INFO[v] : null;
                  const on = form.requestType === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-testid={`request-type-${v}`}
                      onClick={() => {
                        const requestType = v as FormState["requestType"];
                        setForm(f => ({
                          ...f,
                          requestType,
                          items: f.items.map(i =>
                            requestType === "rental"
                              ? { ...i, rentalPeriodUnit: i.rentalPeriodUnit || "day" }
                              : i
                          ),
                        }));
                      }}
                      className={cn(
                        "rounded-xl border p-3 text-start transition-colors",
                        on ? "border-teal bg-accent" : "border-border hover:border-teal/50"
                      )}
                    >
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                        {on && <Check className="size-4 text-teal" aria-hidden />}
                        {t(`type.${v}`)}
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {info
                          ? L(info.hintAr, info.hintEn)
                          : L("نوع قديم محفوظ على هذا الطلب. يُعامل كطلب خدمة؛ اختر نوعاً من الأنواع أعلاه إن أردت.", "An older type kept on this request. It works as a service request; pick one of the types above if you like.")}
                      </span>
                      {info && (
                        <span className="mt-1.5 block text-[11px] font-medium text-teal">
                          {L(`عند الترسية: ${info.contractAr}`, `On award: ${info.contractEn}`)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}
        </div>
        <div className="mt-5 border-t border-border pt-5">
          <CategoryCrumb categoryId={form.categoryId} categories={categories} />
        </div>
        {!selected && errors.categoryId && (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {errors.categoryId}
          </p>
        )}
        <Note className="mt-4" tone="warn">
          {L(
            "الفئات الخاضعة لتنظيم أو الترخيص غير متاحة للتعاقد حتى تتم مراجعتها. لا تدرج بيانات صحية أو مالية حساسة في الوصف.",
            "Regulated or licensing-dependent categories are not available for contracting until reviewed. Do not put sensitive medical or financial data in the description."
          )}
        </Note>
      </Section>
      {form.categoryId && (
        <Section
          title={L("تفاصيل خاصة بالفئة", "Category-specific details")}
          description={selected ? bi(selected) : undefined}
        >
          {category ? (
            <DynamicFields
              form={form}
              setForm={setForm}
              errors={errors}
              fields={category.fields}
              fieldFiles={rest.fieldFiles}
              setFieldFiles={rest.setFieldFiles}
            />
          ) : category === null ? (
            <Note>
              {L(
                "لم نتمكن من تحميل حقول هذه الفئة.",
                "We could not load this category's fields."
              )}
            </Note>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {t("a.loading")}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

export function QuickServiceStep({
  form,
  setForm,
  errors,
  categories,
  category,
  busy,
  ...rest
}: StepProps) {
  const { L } = useI18n();
  return (
    <div className="space-y-6">
      <CategoryStep
        {...({
          form,
          setForm,
          errors,
          categories,
          category,
          busy,
          ...rest,
        } as StepProps)}
        simple
      />
      <Section
        title={L("صف المشكلة أو الخدمة", "Describe the problem or service")}
        description={L(
          "اكتب بلغة بسيطة ما تحتاجه. سيُنشأ عنوان الطلب تلقائياً من الوصف ويمكنك تعديله.",
          "Describe what you need in simple language. A title is generated from the description and can be edited."
        )}
      >
        <Field
          label={L("العنوان", "Title")}
          required
          htmlFor="quick-title"
          error={errors.title}
        >
          <Input
            id="quick-title"
            value={form.title}
            onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
            maxLength={300}
          />
        </Field>
        <Field
          className="mt-4"
          label={L("الوصف", "Description")}
          required
          htmlFor="quick-description"
          error={errors.description}
        >
          <Textarea
            id="quick-description"
            value={form.description}
            onChange={e =>
              setForm(f => ({ ...f, description: e.target.value }))
            }
            maxLength={8000}
            rows={7}
          />
        </Field>
      </Section>
    </div>
  );
}

export function TermsStep({
  form,
  setForm,
  errors,
  memberships,
  busy,
}: StepProps) {
  const { L } = useI18n();
  return (
    <div className="space-y-6">
      <Section
        title={L("الشروط والجهة الطالبة", "Terms and requesting organization")}
        description={L(
          "تطبق الموافقات الداخلية نفسها على الطلب السريع والاحترافي، ولا يمكن تجاوزها بتغيير المسار.",
          "The same internal approval policies apply to both paths and cannot be bypassed by changing the path."
        )}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label={L("الضمان (شهر)", "Warranty (months)")}
            htmlFor="terms-warranty"
            error={errors.warrantyMonths}
          >
            <Input
              id="terms-warranty"
              type="number"
              min={0}
              max={120}
              step={1}
              dir="ltr"
              value={form.warrantyMonths}
              onChange={e =>
                setForm(f => ({ ...f, warrantyMonths: e.target.value }))
              }
            />
          </Field>
          <Field
            label={L("شروط الدفع", "Payment terms")}
            htmlFor="terms-payment"
          >
            <Textarea
              id="terms-payment"
              value={form.paymentTerms}
              onChange={e =>
                setForm(f => ({ ...f, paymentTerms: e.target.value }))
              }
              maxLength={400}
              rows={3}
            />
          </Field>
          <Field
            label={L("خطة الدفعات", "Payment schedule")}
            className="sm:col-span-2"
          >
            <PaymentPlanEditor
              idPrefix="request-plan-quick"
              mode="request"
              value={form.paymentPlan ?? null}
              onChange={paymentPlan => setForm(f => ({ ...f, paymentPlan }))}
              currency={form.currency}
              allowMilestones={form.competitionMode !== "auction"}
              items={[{ itemNo: 1, description: form.title || L("الخدمة", "The service") }]}
            />
          </Field>
          {memberships.length > 0 && (
            <Field
              label={L("شركة الطلب", "Request organization")}
              htmlFor="terms-org"
              className="sm:col-span-2"
            >
              <SimpleSelect
                id="terms-org"
                value={form.buyerOrgId}
                onChange={v => setForm(f => ({ ...f, buyerOrgId: v }))}
                disabled={busy}
                options={[
                  {
                    value: "",
                    label: L(
                      "طلب فردي بدون شركة",
                      "Individual request — no organization"
                    ),
                  },
                  ...memberships.map(m => ({ value: m.orgId, label: m.name })),
                ]}
              />
            </Field>
          )}
        </div>
      </Section>
    </div>
  );
}

async function fileBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
type BoqPreview = {
  items: Array<{
    description: string;
    specs?: string;
    quantity: string;
    unit?: string;
  }>;
  errors: Array<{ row: number; message: string }>;
  headers?: string[];
};

export function DetailsStep({ form, setForm, errors, busy }: StepProps) {
  const { t, L, locale } = useI18n();
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<BoqPreview | null>(null);
  const [parsingFile, setParsingFile] = useState("");
  const parse = trpc.request.parseBoq.useMutation({
    onSuccess: r => setPreview(r as BoqPreview),
    onError: e => toast.error(errMsg(e, t)),
  });
  function patchItem(key: string, patch: Partial<FormState["items"][number]>) {
    setForm(f => ({
      ...f,
      items: f.items.map(i => (i.key === key ? { ...i, ...patch } : i)),
    }));
  }
  function move(index: number, delta: number) {
    setForm(f => {
      const items = [...f.items];
      const [row] = items.splice(index, 1);
      items.splice(index + delta, 0, row);
      return { ...f, items };
    });
  }
  async function importFile(file: File | undefined) {
    if (!file) return;
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
      toast.error(
        L("الملفات المدعومة: CSV أو Excel ‏(.xlsx). احفظ ملفات .xls القديمة بصيغة .xlsx أولاً.", "Supported files: CSV or Excel (.xlsx). Save older .xls files as .xlsx first.")
      );
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      toast.error(
        L(
          "حجم ملف بنود الكميات يجب ألا يتجاوز 4 ميغابايت",
          "The BOQ file must not exceed 4 MB"
        )
      );
      return;
    }
    setPreview(null);
    setParsingFile(file.name);
    try {
      parse.mutate({ filename: file.name, base64: await fileBase64(file) });
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      if (fileInput.current) fileInput.current.value = "";
      setParsingFile("");
    }
  }
  function applyRows() {
    if (!preview || preview.errors.length || !preview.items.length) return;
    setForm(f => ({
      ...f,
      items: preview.items.map(i => ({
        ...newItem(),
        description: i.description,
        specs: i.specs ?? "",
        quantity: i.quantity,
        unit: i.unit ?? "",
      })),
    }));
    toast.success(
      L(
        "أُضيفت بنود المعاينة إلى النموذج. تُحسب المبالغ بعد حفظ الطلب.",
        "Preview rows added to the form. The platform calculates amounts when the request is saved."
      )
    );
  }
  function boqError(message: string) {
    if (/Description is required/i.test(message))
      return L("وصف البند مطلوب", "Item description is required");
    if (/Quantity must be a positive number/i.test(message))
      return L(
        "الكمية يجب أن تكون رقماً موجباً",
        "Quantity must be a positive number"
      );
    if (/first 500/i.test(message))
      return L(
        "قُرئت أول 500 صف فقط. قسّم الملف إلى ملفات أصغر.",
        "Only the first 500 rows were read. Split the file into smaller files."
      );
    if (/No rows found/i.test(message))
      return L("لا توجد صفوف في الملف", "No rows found");
    return L(
      "هناك خطأ في هذا الصف. راجع الملف.",
      "This row has an error. Check the file."
    );
  }
  return (
    <div className="space-y-6">
      <Section
        title={L("صف احتياجك بوضوح", "Describe your requirement")}
        description={L(
          "تفاصيل أوضح تساعد المزودين على تقديم عروض قابلة للمقارنة.",
          "Clear details help providers submit comparable offers."
        )}
      >
        <div className="space-y-5">
          <Field
            label={L("عنوان الطلب", "Request title")}
            required
            htmlFor="request-title"
            error={errors.title}
            hint={L("من 5 إلى 300 حرف", "Between 5 and 300 characters")}
          >
            <Input
              id="request-title"
              value={form.title}
              onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
              maxLength={300}
            />
          </Field>
          <Field
            label={t("d.description")}
            required
            htmlFor="request-description"
            error={errors.description}
            hint={L(
              "من 20 إلى 8000 حرف. صف النطاق والتسليم والمتطلبات، دون وسائل اتصال خارجية.",
              "Between 20 and 8,000 characters. Describe scope, delivery and requirements without external contact details."
            )}
          >
            <Textarea
              id="request-description"
              value={form.description}
              onChange={e =>
                setForm(f => ({ ...f, description: e.target.value }))
              }
              maxLength={8000}
              rows={6}
            />
          </Field>
          <p className="num text-end text-xs text-muted-foreground" dir="ltr">
            {form.description.length} / 8000
          </p>
        </div>
      </Section>
      <Section
        title={L("بنود الكميات والمواصفات", "Items and specifications")}
        description={L(
          "أضف بنداً لكل خدمة أو منتج أو مرحلة. الكميات هي أرقام عشرية موجبة.",
          "Add one item per service, product or phase. Quantities are positive decimal values."
        )}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || form.items.length >= 200}
            onClick={() =>
              setForm(f => ({ ...f, items: [...f.items, newItem()] }))
            }
            title={
              form.items.length >= 200
                ? L("الحد الأقصى 200 بند", "Maximum 200 items")
                : undefined
            }
          >
            <Plus className="size-4" aria-hidden />
            {L("إضافة بند", "Add item")}
          </Button>
        }
      >
        <div className="scroll-x">
          <Table className="min-w-[1100px]">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead className="min-w-64">{t("d.description")}</TableHead>
                <TableHead className="min-w-56">
                  {L("المواصفات", "Specifications")}
                </TableHead>
                <TableHead className="w-24">
                  {L("الكمية", "Quantity")}
                </TableHead>
                <TableHead className="w-28">{L("الوحدة", "Unit")}</TableHead>
                <TableHead className="w-40">
                  {L("التسليم", "Delivery")}
                </TableHead>
                <TableHead className="w-40">
                  {L("فترة الإيجار", "Rental period")}
                </TableHead>
                <TableHead>{L("الخيارات", "Options")}</TableHead>
                <TableHead className="w-20">{t("a.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {form.items.map((item, index) => {
                const showPeriod =
                  form.requestType === "rental" ||
                  item.rentalPeriodValue !== "" ||
                  Boolean(item.rentalPeriodUnit);
                return (
                  <TableRow key={item.key}>
                    <TableCell>
                      <Num>{index + 1}</Num>
                    </TableCell>
                    <TableCell>
                      <label
                        htmlFor={`item-description-${item.key}`}
                        className="sr-only"
                      >
                        {L("وصف البند", "Item description")}
                      </label>
                      <Textarea
                        id={`item-description-${item.key}`}
                        value={item.description}
                        onChange={e =>
                          patchItem(item.key, { description: e.target.value })
                        }
                        maxLength={1000}
                        rows={2}
                      />
                      <p className="mt-1 text-xs text-destructive">
                        {errors[`item.${item.key}.description`]}
                      </p>
                    </TableCell>
                    <TableCell>
                      <label
                        htmlFor={`item-specs-${item.key}`}
                        className="sr-only"
                      >
                        {L("مواصفات البند", "Item specifications")}
                      </label>
                      <Textarea
                        id={`item-specs-${item.key}`}
                        value={item.specs}
                        onChange={e =>
                          patchItem(item.key, { specs: e.target.value })
                        }
                        maxLength={4000}
                        rows={2}
                      />
                    </TableCell>
                    <TableCell>
                      <label
                        htmlFor={`item-qty-${item.key}`}
                        className="sr-only"
                      >
                        {L("الكمية", "Quantity")}
                      </label>
                      <Input
                        id={`item-qty-${item.key}`}
                        inputMode="decimal"
                        dir="ltr"
                        value={item.quantity}
                        onChange={e =>
                          patchItem(item.key, { quantity: e.target.value })
                        }
                      />
                      <p className="mt-1 text-xs text-destructive">
                        {errors[`item.${item.key}.quantity`]}
                      </p>
                    </TableCell>
                    <TableCell>
                      <label
                        htmlFor={`item-unit-${item.key}`}
                        className="sr-only"
                      >
                        {L("الوحدة", "Unit")}
                      </label>
                      <Input
                        id={`item-unit-${item.key}`}
                        value={item.unit}
                        onChange={e =>
                          patchItem(item.key, { unit: e.target.value })
                        }
                        maxLength={40}
                      />
                    </TableCell>
                    <TableCell>
                      <label
                        htmlFor={`item-delivery-${item.key}`}
                        className="sr-only"
                      >
                        {L("تاريخ التسليم", "Delivery date")}
                      </label>
                      <Input
                        id={`item-delivery-${item.key}`}
                        type="date"
                        value={item.deliveryDate}
                        onChange={e =>
                          patchItem(item.key, { deliveryDate: e.target.value })
                        }
                      />
                    </TableCell>
                    <TableCell>
                      {showPeriod ? (
                        <div className="flex gap-1">
                          <Input
                            aria-label={L("مدة الإيجار", "Rental period value")}
                            inputMode="numeric"
                            dir="ltr"
                            className="w-16"
                            value={item.rentalPeriodValue}
                            onChange={e =>
                              patchItem(item.key, {
                                rentalPeriodValue: e.target.value,
                              })
                            }
                          />
                          <SimpleSelect
                            value={item.rentalPeriodUnit || "day"}
                            onChange={v =>
                              patchItem(item.key, { rentalPeriodUnit: v })
                            }
                            options={PERIOD_UNITS.map(u => ({
                              value: u,
                              label: periodUnitLabel(u, L),
                            }))}
                            ariaLabel={L(
                              "وحدة فترة الإيجار",
                              "Rental period unit"
                            )}
                            className="w-24"
                          />
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {L("غير منطبق", "Not applicable")}
                        </span>
                      )}
                      <p className="mt-1 text-xs text-destructive">
                        {errors[`item.${item.key}.rentalPeriodValue`]}
                      </p>
                    </TableCell>
                    <TableCell>
                      <div className="space-y-2">
                        <label className="flex items-center gap-2 text-xs">
                          <Checkbox
                            checked={item.alternativesAllowed}
                            onCheckedChange={v =>
                              patchItem(item.key, {
                                alternativesAllowed: v === true,
                              })
                            }
                          />
                          {L("بدائل مسموحة", "Alternatives allowed")}
                        </label>
                        <label className="flex items-center gap-2 text-xs">
                          <Checkbox
                            checked={item.isMandatory}
                            onCheckedChange={v =>
                              patchItem(item.key, { isMandatory: v === true })
                            }
                          />
                          {L("بند إلزامي", "Mandatory item")}
                        </label>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-0.5">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7"
                          disabled={busy || index === 0}
                          onClick={() => move(index, -1)}
                          aria-label={L("نقل البند لأعلى", "Move item up")}
                        >
                          <ArrowUp className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7"
                          disabled={busy || index === form.items.length - 1}
                          onClick={() => move(index, 1)}
                          aria-label={L("نقل البند لأسفل", "Move item down")}
                        >
                          <ArrowDown className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-7 text-destructive"
                          disabled={busy || form.items.length === 1}
                          onClick={() =>
                            setForm(f => ({
                              ...f,
                              items: f.items.filter(i => i.key !== item.key),
                            }))
                          }
                          aria-label={L("إزالة البند", "Remove item")}
                          title={
                            form.items.length === 1
                              ? L(
                                  "يجب أن يبقى بند واحد على الأقل",
                                  "At least one item is required"
                                )
                              : undefined
                          }
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {errors.items && (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {errors.items}
          </p>
        )}
      </Section>
      <Section
        title={L(
          "استيراد جدول بنود الكميات (BOQ)",
          "Import a bill of quantities (BOQ)"
        )}
        description={L(
          "ارفع CSV أو Excel. أعمدة الوصف والكمية مطلوبة، والمواصفات والوحدة اختيارية. لا تحل المعاينة محل مراجعتك للبنود.",
          "Upload CSV or Excel. Description and quantity are required; specifications and unit are optional. Always review the preview before applying it."
        )}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.xlsx"
              className="sr-only"
              aria-label={L("ملف استيراد بنود الكميات", "BOQ import file")}
              onChange={e => void importFile(e.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              disabled={busy || parse.isPending}
              onClick={() => fileInput.current?.click()}
            >
              {parse.isPending ? (
                <Spinner />
              ) : (
                <Upload className="size-4" aria-hidden />
              )}
              {L("اختيار ملف ومعاينته", "Choose and preview file")}
            </Button>
            {parsingFile && (
              <span className="max-w-xs truncate text-xs text-muted-foreground">
                {parsingFile}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {L(
              "الحد الأقصى 4 ميغابايت و500 صف. لا يُستبدل جدولك قبل الضغط على «تطبيق الصفوف».",
              "Maximum 4 MB and 500 rows. Your current items are not replaced until you choose Apply rows."
            )}
          </p>
          {parse.error && (
            <p role="alert" className="text-sm text-destructive">
              {errMsg(parse.error, t)}
            </p>
          )}
          {preview && (
            <div className="space-y-4">
              {preview.errors.length > 0 && (
                <Note
                  tone="warn"
                  title={L(
                    "راجع أخطاء الملف قبل الاستيراد",
                    "Fix file errors before importing"
                  )}
                >
                  <ul className="list-disc space-y-1 ps-4">
                    {preview.errors.map((e, i) => (
                      <li key={i}>
                        {e.row > 0 ? (
                          <>
                            {L("الصف", "Row")} <Num>{e.row}</Num>:{" "}
                          </>
                        ) : null}
                        {boqError(e.message)}
                      </li>
                    ))}
                  </ul>
                </Note>
              )}
              <div className="scroll-x max-h-72 overflow-y-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>#</TableHead>
                      <TableHead>{t("d.description")}</TableHead>
                      <TableHead>{L("المواصفات", "Specifications")}</TableHead>
                      <TableHead>{L("الكمية", "Quantity")}</TableHead>
                      <TableHead>{L("الوحدة", "Unit")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.items.map((i, index) => (
                      <TableRow key={index}>
                        <TableCell>
                          <Num>{index + 1}</Num>
                        </TableCell>
                        <TableCell>{i.description}</TableCell>
                        <TableCell>{i.specs ?? "—"}</TableCell>
                        <TableCell>
                          <Num>{i.quantity}</Num>
                        </TableCell>
                        <TableCell>{i.unit ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  disabled={
                    busy || !!preview.errors.length || !preview.items.length
                  }
                  onClick={applyRows}
                  title={
                    preview.errors.length
                      ? L("أصلح أخطاء الصفوف أولاً", "Fix the row errors first")
                      : undefined
                  }
                >
                  <Check className="size-4" aria-hidden />
                  {L("تطبيق الصفوف", "Apply rows")}
                </Button>
                <span className="text-xs text-muted-foreground">
                  <Num>{preview.items.length}</Num>{" "}
                  {L("بند صالح للمعاينة", "valid preview rows")}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setPreview(null)}
                >
                  {t("a.close")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}

export function LocationStep({
  form,
  setForm,
  errors,
  regions,
  busy,
}: StepProps) {
  const { t, L, bi } = useI18n();
  const emirates = (regions ?? []).filter(r => r.kind === "emirate");
  const selected = emirates.find(r => r.code === form.emirateCode);
  const cities = (regions ?? []).filter(
    r => r.kind === "city" && (!selected || r.parentId === selected.id)
  );
  const deadline = fromLocalInput(form.quotesDeadline);
  return (
    <div className="space-y-6">
      <Section
        title={L("الموقع والتنفيذ", "Location and execution")}
        description={L(
          "الموقع العام يساعد على مطابقة المزودين. العنوان الخاص يظهر لك فقط هنا، ولا يُشارك قبل الترسية.",
          "Your public location helps match providers. The private address is shown only here and is not shared before award."
        )}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label={L("الإمارة", "Emirate")} htmlFor="request-emirate">
            <SimpleSelect
              id="request-emirate"
              value={form.emirateCode}
              onChange={v => setForm(f => ({ ...f, emirateCode: v }))}
              options={[
                {
                  value: "",
                  label: L("غير محدد / تنفيذ عن بعد", "Not specified / remote"),
                },
                ...emirates.map(r => ({ value: r.code, label: bi(r) })),
              ]}
            />
          </Field>
          <Field label={L("المدينة", "City")} htmlFor="request-city">
            <Input
              id="request-city"
              list="buyer-city-options"
              value={form.city}
              onChange={e => setForm(f => ({ ...f, city: e.target.value }))}
              maxLength={120}
            />
            <datalist id="buyer-city-options">
              {cities.map(c => (
                <option key={c.id} value={bi(c)} />
              ))}
            </datalist>
          </Field>
          <Field
            label={L("المنطقة العامة", "Public area")}
            htmlFor="request-area"
            hint={L(
              "لا تكتب رقم مبنى أو بيانات اتصال هنا",
              "Do not enter a building number or contact details here"
            )}
          >
            <Input
              id="request-area"
              value={form.area}
              onChange={e => setForm(f => ({ ...f, area: e.target.value }))}
              maxLength={200}
            />
          </Field>
          <Field
            label={L("طريقة التنفيذ", "Execution mode")}
            htmlFor="request-execution"
          >
            <SimpleSelect
              id="request-execution"
              value={form.executionMode}
              onChange={v =>
                setForm(f => ({
                  ...f,
                  executionMode: v as FormState["executionMode"],
                }))
              }
              options={["onsite", "remote", "hybrid"].map(v => ({
                value: v,
                label: t(`exec.${v}`),
              }))}
            />
          </Field>
        </div>
        <div className="mt-5 rounded-xl border border-dashed border-border bg-muted/30 p-4">
          <PrivacyNote className="mb-4">
            {L(
              "العنوان الدقيق خاص. يظهر للمزودين بعد الترسية فقط وفق صلاحيات الطرف المعني؛ لا تضف وسائل اتصال خارجية إلى العنوان أو الملاحظات.",
              "The exact address is private. It is revealed only after award under the relevant party's permissions; do not add external contact details."
            )}
          </PrivacyNote>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={L(
                "العنوان الخاص — مخفي عن المزودين حتى الترسية",
                "Private address — hidden from providers until award"
              )}
              htmlFor="request-private-line"
            >
              <Input
                id="request-private-line"
                value={form.privateLine1}
                onChange={e =>
                  setForm(f => ({ ...f, privateLine1: e.target.value }))
                }
                maxLength={300}
              />
            </Field>
            <Field
              label={L("ملاحظات الدخول", "Access notes")}
              htmlFor="request-private-notes"
            >
              <Textarea
                id="request-private-notes"
                value={form.privateNotes}
                onChange={e =>
                  setForm(f => ({ ...f, privateNotes: e.target.value }))
                }
                maxLength={500}
                rows={2}
              />
            </Field>
          </div>
        </div>
      </Section>
      <Section title={L("المواعيد وشروط العمل", "Schedule and working terms")}>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label={L("تاريخ بدء التنفيذ", "Execution start date")}
            htmlFor="request-start"
          >
            <Input
              id="request-start"
              type="date"
              value={form.startDate}
              onChange={e =>
                setForm(f => ({ ...f, startDate: e.target.value }))
              }
            />
          </Field>
          <Field
            label={L("الموعد النهائي للعروض", "Offers deadline")}
            required
            htmlFor="request-deadline"
            error={errors.quotesDeadline}
            hint={L(
              "يجب أن يكون بعد الوقت الحالي. الوقت يتحقق منه المنصة.",
              "Must be in the future. The platform validates the time."
            )}
          >
            <Input
              id="request-deadline"
              type="datetime-local"
              value={form.quotesDeadline}
              onChange={e =>
                setForm(f => ({
                  ...f,
                  quotesDeadline: e.target.value,
                  ...(f.competitionMode === "auction" && e.target.value
                    ? { auction: { ...f.auction, endAt: e.target.value } }
                    : {}),
                }))
              }
            />
            {deadline && deadline.getTime() > Date.now() && (
              <p className="text-xs text-muted-foreground">
                {L("الوقت المتبقي:", "Time remaining:")}{" "}
                <Countdown to={deadline.toISOString()} />
              </p>
            )}
          </Field>
          <Field label={L("الاستعجال", "Urgency")} htmlFor="request-urgency">
            <SimpleSelect
              id="request-urgency"
              value={form.urgency}
              onChange={v =>
                setForm(f => ({ ...f, urgency: v as FormState["urgency"] }))
              }
              options={["low", "normal", "high"].map(v => ({
                value: v,
                label: t(`urg.${v}`),
              }))}
            />
          </Field>
          <Field
            label={L("الضمان (شهر)", "Warranty (months)")}
            htmlFor="request-warranty"
            error={errors.warrantyMonths}
          >
            <Input
              id="request-warranty"
              type="number"
              min={0}
              max={120}
              step={1}
              dir="ltr"
              value={form.warrantyMonths}
              onChange={e =>
                setForm(f => ({ ...f, warrantyMonths: e.target.value }))
              }
            />
          </Field>
          <Field
            label={L("شروط الدفع", "Payment terms")}
            htmlFor="request-payment"
            className="sm:col-span-2"
          >
            <Textarea
              id="request-payment"
              value={form.paymentTerms}
              onChange={e =>
                setForm(f => ({ ...f, paymentTerms: e.target.value }))
              }
              rows={3}
              maxLength={400}
            />
          </Field>
          <Field
            label={L("خطة الدفعات", "Payment schedule")}
            className="sm:col-span-2"
          >
            <PaymentPlanEditor
              idPrefix="request-plan"
              mode="request"
              value={form.paymentPlan ?? null}
              onChange={paymentPlan => setForm(f => ({ ...f, paymentPlan }))}
              currency={form.currency}
              allowMilestones={form.competitionMode !== "auction"}
              items={form.items.map((it, i) => ({ itemNo: i + 1, description: it.description || `${L("بند", "Item")} ${i + 1}` }))}
            />
          </Field>
        </div>
        <div className="mt-5 space-y-4 border-t border-border pt-5">
          <label
            className="flex min-h-9 items-center gap-3 text-sm"
            htmlFor="request-visit"
          >
            <Switch
              id="request-visit"
              checked={form.siteVisitRequired}
              onCheckedChange={v =>
                setForm(f => ({ ...f, siteVisitRequired: v }))
              }
            />
            {L(
              "مطلوب زيارة موقع قبل تقديم العرض",
              "A site visit is required before quoting"
            )}
          </label>
          {form.siteVisitRequired && (
            <Field
              label={L("نافذة الزيارة المقترحة", "Suggested visit window")}
              htmlFor="request-visit-window"
            >
              <Input
                id="request-visit-window"
                value={form.visitWindow}
                onChange={e =>
                  setForm(f => ({ ...f, visitWindow: e.target.value }))
                }
                maxLength={200}
              />
            </Field>
          )}
        </div>
      </Section>
    </div>
  );
}

export function CompetitionStep(props: StepProps) {
  const {
    form,
    setForm,
    errors,
    busy,
    memberships,
    matchingLoading,
    matchingError,
    matchingCount,
    policyHint,
  } = props;
  const { t, L, bi } = useI18n();
  const favorites = trpc.favorites.list.useQuery(undefined, { retry: 1, staleTime: 60_000 });
  const total = EVALUATION_KEYS.reduce(
    (sum, key) => sum + Number(form.evaluationCriteria[key] || 0),
    0
  );
  function auctionPatch(patch: Partial<FormState["auction"]>) {
    setForm(f => ({ ...f, auction: { ...f.auction, ...patch } }));
  }
  return (
    <div className="space-y-6">
      <Section
        title={L(
          "كيف تريد مقارنة العروض؟",
          "How would you like offers to compete?"
        )}
      >
        <div className="grid gap-3 lg:grid-cols-3">
          <SelectionCard
            active={form.competitionMode === "rfq"}
            disabled={busy}
            title={t("mode.rfq")}
            description={L(
              "تستلم عروض الأسعار مباشرة، وتقارن البنود والضمان والشروط. يمكنك طلب تعديل عرض دون كشف المزودين.",
              "Receive price quotes directly and compare items, warranty and terms. You can request revisions without revealing providers."
            )}
            onClick={() => setForm(f => ({ ...f, competitionMode: "rfq" }))}
          />
          <SelectionCard
            active={form.competitionMode === "auction"}
            disabled={busy}
            title={t("mode.auction")}
            description={L(
              "يتنافس المزودون لتخفيض السعر ضمن قواعد معلنة. تحدد الحد الأدنى للتحسين ووقت البدء والنهاية. انتهاء المزاد لا يرسّي تلقائياً.",
              "Providers compete to reduce the price under published rules. Set the minimum decrement and start/end times. Expiry does not award automatically."
            )}
            onClick={() => setForm(f => ({ ...f, competitionMode: "auction" }))}
          />
          <SelectionCard
            active={form.competitionMode === "sealed"}
            disabled={busy}
            title={t("mode.sealed")}
            description={L(
              "تظهر للمشتري أسماء مستعارة وعدد العروض فقط، وتُكشف الأسعار بعد الإغلاق الرسمي. المزودون لا يرون عروض بعضهم.",
              "The buyer sees only aliases and the offer count. Prices are revealed at official close, and providers cannot see competitors' offers."
            )}
            onClick={() => setForm(f => ({ ...f, competitionMode: "sealed" }))}
          />
        </div>
      </Section>
      <Section title={L("من يمكنه المنافسة؟", "Who can compete?")}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <SelectionCard
            active={form.visibility === "public"}
            disabled={busy}
            title={t("vis.public")}
            description={L(
              "مزودون موثقون مطابقون للتخصص والمنطقة، دون نشر بيانات العميل.",
              "Matched verified providers, without publishing buyer details."
            )}
            onClick={() => setForm(f => ({ ...f, visibility: "public" }))}
          />
          <SelectionCard
            active={form.visibility === "approved_suppliers"}
            disabled={busy}
            title={t("vis.approved_suppliers")}
            description={L(
              "منافسة للمزودين المؤهلين الموثقين. إدارة قائمة موردين معتمدين خاصة بالشركة غير متاحة في هذه النسخة.",
              "Competition for eligible verified providers. A company-specific approved supplier directory is not available in this build."
            )}
            onClick={() =>
              setForm(f => ({ ...f, visibility: "approved_suppliers" }))
            }
          />
          <SelectionCard
            active={form.visibility === "invited"}
            disabled={busy || (!favorites.isLoading && !favorites.data?.length && form.visibility !== "invited")}
            title={t("vis.invited")}
            description={L(
              "ادعُ مزودين تعاملت معهم سابقاً بعقد وأضفتهم للمفضلة. لا يوجد دليل مزودين عام حفاظاً على الخصوصية.",
              "Invite providers you have had a contract with and saved as favourites. There is no public provider directory, to protect anonymity."
            )}
            note={!favorites.isLoading && !favorites.data?.length ? L(
              "أضف مزوداً للمفضلة من صفحة أي عقد لتفعيل هذا الخيار.",
              "Add a provider to favourites from any contract page to enable this option."
            ) : undefined}
            onClick={() => setForm(f => ({ ...f, visibility: "invited" }))}
          />
        </div>
        {form.visibility === "invited" && (
          <div className="mt-4 rounded-lg border border-border p-3" data-testid="invite-favorites">
            <p className="mb-2 text-sm font-semibold">{L("المزودون المدعوون", "Invited providers")}</p>
            {favorites.isLoading ? <p className="text-sm text-muted-foreground">{t("a.loading")}</p> : !favorites.data?.length ? <p className="text-sm text-muted-foreground">{L("لا يوجد مزودون في المفضلة.", "No favourite providers.")}</p> :
              <div className="grid gap-2 sm:grid-cols-2">{favorites.data.map(fav => {
                const checked = form.invitedUserIds.includes(fav.providerUserId);
                return <label key={fav.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2 text-sm">
                  <Checkbox checked={checked} disabled={busy} onCheckedChange={v => setForm(f => ({ ...f, invitedUserIds: v ? [...new Set([...f.invitedUserIds, fav.providerUserId])] : f.invitedUserIds.filter(x => x !== fav.providerUserId) }))} />
                  <span className="min-w-0 flex-1 truncate">{fav.name ?? L("مزود خدمة", "Service provider")}</span>
                  {fav.verified && <span className="text-xs text-teal">{L("موثّق", "Verified")}</span>}
                </label>;
              })}</div>}
            {errors.invitedUserIds && <p role="alert" className="mt-2 text-sm text-destructive">{errors.invitedUserIds}</p>}
            <p className="mt-2 text-xs text-muted-foreground">{L("يرى الطلب المدعوون فقط، ويبقى التنافس مجهول الهوية حتى الترسية.", "Only invited providers see the request; competition stays anonymous until award.")}</p>
          </div>
        )}
        <div className="mt-4">
          {form.visibility === "invited" ? (
            <p className="text-sm text-muted-foreground">
              <Num>{form.invitedUserIds.length}</Num>{" "}
              {L("مزود مدعو. لا تُعرض المطابقة العامة لطلب بالدعوة.", "invited providers. Public matching does not apply to an invite-only request.")}
            </p>
          ) : form.categoryId && form.emirateCode ? (
            matchingLoading ? (
              <p className="text-sm text-muted-foreground">
                {L("جارٍ احتساب المطابقات…", "Calculating matches…")}
              </p>
            ) : matchingError ? (
              <p role="alert" className="text-sm text-destructive">
                {errMsg(matchingError, t)}
              </p>
            ) : (
              matchingCount === 0 ? (
                <Note tone="warn">
                  {L(
                    "لا يوجد حالياً مزود موثق مطابق لهذه الفئة والإمارة. لن يظهر الطلب في فرص المزودين حتى يضاف مزود مؤهل أو تعدّل الفئة/الإمارة. يمكنك حفظه كمسودة، لكن لا تتوقع عروضاً قبل وجود مطابقة.",
                    "No verified provider currently matches this category and emirate. The request will not appear in provider opportunities until an eligible provider is available or you change the category/emirate. You can save it as a draft, but offers cannot arrive without a match."
                  )}
                </Note>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <Num>{matchingCount ?? 0}</Num>{" "}
                  {L(
                    "مزودون موثقون يطابقون هذا الطلب",
                    "verified providers match this request"
                  )}
                  .{" "}
                  {L(
                    "عدد مجهول الهوية فقط، والأهلية تُراجع عند النشر.",
                    "Anonymous count only; eligibility is checked again on publish."
                  )}
                </p>
              )
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              {L(
                "اختر الفئة والإمارة لعرض عدد المطابقات، دون أسماء أو بيانات مزودين.",
                "Choose a category and emirate to see the match count, without provider names or details."
              )}
            </p>
          )}
        </div>
      </Section>
      {form.competitionMode === "auction" && (
        <Section
          title={L("قواعد المزاد العكسي", "Reverse auction rules")}
          description={L(
            "توقيت المنصة هو المرجع. تظهر القواعد للمزودين قبل المشاركة، ولا تتغير أثناء جريان المزاد.",
            "Platform time is the reference. Providers see the rules before bidding, and rules cannot change while the auction is running."
          )}
        >
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            <Field
              label={L("بدء المزاد", "Auction start")}
              required
              htmlFor="auction-start"
              error={errors.auctionStart}
            >
              <Input
                id="auction-start"
                type="datetime-local"
                value={form.auction.startAt}
                onChange={e => auctionPatch({ startAt: e.target.value })}
              />
            </Field>
            <Field
              label={L("نهاية المزاد", "Auction end")}
              required
              htmlFor="auction-end"
              error={errors.auctionEnd}
              hint={L(
                "تحدد الموعد النهائي للعروض أيضاً",
                "Also sets the offers deadline"
              )}
            >
              <Input
                id="auction-end"
                type="datetime-local"
                value={form.auction.endAt}
                onChange={e =>
                  setForm(f => ({
                    ...f,
                    quotesDeadline: e.target.value,
                    auction: { ...f.auction, endAt: e.target.value },
                  }))
                }
              />
            </Field>
            <Field
              label={L("نوع التحسين", "Decrement type")}
              htmlFor="auction-decrement-type"
            >
              <SimpleSelect
                id="auction-decrement-type"
                value={form.auction.decrementType}
                onChange={v =>
                  auctionPatch({ decrementType: v as "amount" | "percent" })
                }
                options={[
                  { value: "amount", label: L("مبلغ", "Amount") },
                  { value: "percent", label: L("نسبة مئوية", "Percentage") },
                ]}
              />
            </Field>
            <Field
              label={
                form.auction.decrementType === "amount"
                  ? L("الحد الأدنى للتحسين", "Minimum decrement amount")
                  : L("الحد الأدنى للتحسين (%)", "Minimum decrement (%)")
              }
              required
              htmlFor="auction-decrement-value"
              error={errors.decrementValue}
            >
              <Input
                id="auction-decrement-value"
                inputMode="decimal"
                dir="ltr"
                value={form.auction.decrementValue}
                onChange={e => auctionPatch({ decrementValue: e.target.value })}
              />
            </Field>
            <Field
              label={L("أدنى مزايدة اختيارياً", "Optional minimum bid")}
              htmlFor="auction-min-bid"
              error={errors.minBid}
            >
              <Input
                id="auction-min-bid"
                inputMode="decimal"
                dir="ltr"
                value={form.auction.minBid}
                onChange={e => auctionPatch({ minBid: e.target.value })}
              />
            </Field>
            <Field
              label={L("أقصى مزايدة اختيارياً", "Optional maximum bid")}
              htmlFor="auction-max-bid"
              error={errors.maxBid}
            >
              <Input
                id="auction-max-bid"
                inputMode="decimal"
                dir="ltr"
                value={form.auction.maxBid}
                onChange={e => auctionPatch({ maxBid: e.target.value })}
              />
            </Field>
            <Field
              label={L(
                "إظهار أفضل سعر للمزودين",
                "Show the best price to providers"
              )}
              htmlFor="auction-best-price"
            >
              <label className="flex min-h-9 items-center gap-3 text-sm">
                <Switch
                  id="auction-best-price"
                  checked={form.auction.showBestPrice}
                  onCheckedChange={v => auctionPatch({ showBestPrice: v })}
                />
                {form.auction.showBestPrice
                  ? L("ظاهر وفق القواعد", "Visible under the rules")
                  : L("مخفي", "Hidden")}
              </label>
            </Field>
            <Field
              label={L("تعليمات المزاد", "Auction instructions")}
              htmlFor="auction-rules"
              className="sm:col-span-2 lg:col-span-4"
            >
              <Textarea
                id="auction-rules"
                value={form.auction.rulesText}
                onChange={e => auctionPatch({ rulesText: e.target.value })}
                rows={3}
                maxLength={3000}
              />
            </Field>
          </div>
          <div className="mt-5 space-y-4 rounded-xl border border-border p-4">
            <label
              className="flex min-h-9 items-center gap-3 text-sm"
              htmlFor="auction-antisnipe"
            >
              <Switch
                id="auction-antisnipe"
                checked={form.auction.antiSnipeEnabled}
                onCheckedChange={v => auctionPatch({ antiSnipeEnabled: v })}
              />
              {L(
                "تمديد تلقائي ضد المزايدة في اللحظة الأخيرة",
                "Automatic extension against last-second bids"
              )}
            </label>
            {form.auction.antiSnipeEnabled && (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field
                  label={L(
                    "نافذة التمديد (ثانية)",
                    "Extension window (seconds)"
                  )}
                  error={errors.snipeWindow}
                >
                  <Input
                    aria-label={L(
                      "نافذة التمديد بالثواني",
                      "Extension window in seconds"
                    )}
                    type="number"
                    min={30}
                    max={3600}
                    step={1}
                    dir="ltr"
                    value={form.auction.antiSnipeWindowSec}
                    onChange={e =>
                      auctionPatch({ antiSnipeWindowSec: e.target.value })
                    }
                  />
                </Field>
                <Field
                  label={L(
                    "مدة التمديد (ثانية)",
                    "Extension duration (seconds)"
                  )}
                  error={errors.snipeExtend}
                >
                  <Input
                    aria-label={L(
                      "مدة التمديد بالثواني",
                      "Extension duration in seconds"
                    )}
                    type="number"
                    min={30}
                    max={3600}
                    step={1}
                    dir="ltr"
                    value={form.auction.antiSnipeExtendSec}
                    onChange={e =>
                      auctionPatch({ antiSnipeExtendSec: e.target.value })
                    }
                  />
                </Field>
                <Field
                  label={L("أقصى عدد للتمديدات", "Maximum extensions")}
                  error={errors.maxExtensions}
                >
                  <Input
                    aria-label={L(
                      "أقصى عدد للتمديدات",
                      "Maximum number of extensions"
                    )}
                    type="number"
                    min={0}
                    max={20}
                    step={1}
                    dir="ltr"
                    value={form.auction.maxExtensions}
                    onChange={e =>
                      auctionPatch({ maxExtensions: e.target.value })
                    }
                  />
                </Field>
              </div>
            )}
          </div>
        </Section>
      )}
      <Section
        title={L("معايير القيمة والترسية", "Value and award criteria")}
        description={L(
          "النسب أدناه تُعرض للتخطيط. تعيد المنصة حساب درجة القيمة عند المقارنة باستخدام أوزانك. أقل سعر ليس توصية.",
          "The shares below help you plan. The platform recalculates value scores using your weights. Cheapest is not a recommendation."
        )}
      >
        <div className="space-y-4">
          {EVALUATION_KEYS.map(key => (
            <div
              key={key}
              className="grid items-center gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_8rem]"
            >
              <label className="text-sm" htmlFor={`weight-${key}`}>
                {evaluationLabel(key, L)}
              </label>
              <Input
                id={`weight-${key}`}
                type="number"
                min={0}
                max={100}
                step="any"
                dir="ltr"
                value={form.evaluationCriteria[key]}
                onChange={e =>
                  setForm(f => ({
                    ...f,
                    evaluationCriteria: {
                      ...f.evaluationCriteria,
                      [key]: e.target.value,
                    },
                  }))
                }
              />
              <span className="text-xs text-muted-foreground">
                <Num>
                  {total > 0
                    ? fmtNum(
                        (Number(form.evaluationCriteria[key] || 0) / total) *
                          100,
                        1
                      )
                    : "0.0"}
                  %
                </Num>{" "}
                {L("من الإجمالي", "normalized share")}
              </span>
            </div>
          ))}
          <p
            className={`text-sm ${errors.weights || total <= 0 ? "text-destructive" : "text-muted-foreground"}`}
            role={errors.weights ? "alert" : undefined}
          >
            {L("مجموع الأوزان:", "Total weight:")} <Num>{fmtNum(total)}</Num>.{" "}
            {errors.weights ??
              L(
                "يجب أن يكون المجموع أكبر من صفر، ويجب أن تكون كل قيمة بين 0 و100.",
                "The sum must be greater than zero; each weight must be between 0 and 100."
              )}
          </p>
        </div>
        <div className="mt-6 grid gap-5 border-t border-border pt-5 sm:grid-cols-2">
          <label
            className="flex min-h-9 items-center gap-3 text-sm"
            htmlFor="request-partial"
          >
            <Switch
              id="request-partial"
              checked={form.allowPartialAward}
              onCheckedChange={v =>
                setForm(f => ({ ...f, allowPartialAward: v }))
              }
            />
            {L(
              "السماح بترسية البنود أو الكميات المتبقية على أكثر من عرض",
              "Allow awarding remaining items or quantities across offers"
            )}
          </label>
          {form.allowPartialAward && form.competitionMode === "auction" && (
            <Note tone="warn">
              {L(
                "المزاد العكسي يرسّى هنا على إجمالي عرض واحد. لا يستخدم اختيار الترسية الجزئية لتغيير مبلغ المزاد.",
                "This reverse auction is awarded on one overall bid. Partial-item selection is not used to change the auction amount."
              )}
            </Note>
          )}
          <Field
            label={L("الميزانية الاختيارية", "Optional budget")}
            htmlFor="request-budget"
            error={errors.budget}
          >
            <Input
              id="request-budget"
              inputMode="decimal"
              dir="ltr"
              value={form.budget}
              onChange={e => setForm(f => ({ ...f, budget: e.target.value }))}
            />
          </Field>
          <label
            className="flex min-h-9 items-center gap-3 text-sm"
            htmlFor="request-budget-visible"
          >
            <Switch
              id="request-budget-visible"
              checked={form.budgetVisible}
              onCheckedChange={v => setForm(f => ({ ...f, budgetVisible: v }))}
            />
            {form.budgetVisible
              ? L(
                  "الميزانية ظاهرة للمزودين قبل الترسية",
                  "Budget visible to providers before award"
                )
              : L(
                  "الميزانية مخفية عن المزودين",
                  "Budget hidden from providers"
                )}
          </label>
        </div>
        {memberships.length > 0 && (
          <p className="mt-4 text-xs text-muted-foreground">
            {policyHint ??
              L(
                "تقرر المنصة ما إذا كان الطلب يحتاج موافقة داخلية وفق سياسة الشركة والميزانية.",
                "The platform decides whether internal approval is required under your organization's policy and budget."
              )}
          </p>
        )}
      </Section>
    </div>
  );
}

export function ReviewStep(props: StepProps) {
  const {
    form,
    setForm,
    errors,
    categories,
    category,
    countries,
    busy,
    fieldFiles,
    savedAttachments,
    newFiles,
    setNewFiles,
    memberships,
  } = props;
  const { t, L, bi, locale } = useI18n();
  const selectedCategory = (categories ?? []).find(
    c => c.id === form.categoryId
  );
  const country = (countries ?? []).find(c => c.code === form.countryCode);
  const currencyOptions = [
    ...new Map(
      (countries ?? []).filter(c => c.isActive).map(c => [c.currency, c])
    ).values(),
  ].map(c => ({ value: c.currency, label: `${c.currency} — ${bi(c)}` }));
  const emirate = props.regions?.find(
    r => r.code === form.emirateCode && r.kind === "emirate"
  );
  const rows = form.items.map((i, index) => ({
    id: i.id ?? i.key,
    requestId: form.id ?? "",
    itemNo: index + 1,
    // a quick request takes its single line from the title when it is published, so show that here too
    description: i.description || (index === 0 && form.items.length === 1 ? form.title : ""),
    specs: i.specs || null,
    quantity: i.quantity,
    unit: i.unit || null,
    deliveryDate: fromLocalInput(i.deliveryDate) ?? null,
    alternativesAllowed: i.alternativesAllowed,
    isMandatory: i.isMandatory,
    awardedQuantity: "0",
    closedWithoutAwardAt: null,
    closedWithoutAwardByUserId: null,
    closedWithoutAwardReason: null,
    rentalPeriodValue:
      form.requestType === "rental" || i.rentalPeriodValue !== ""
        ? Number(i.rentalPeriodValue || 0)
        : null,
    rentalPeriodUnit:
      i.rentalPeriodValue !== "" || form.requestType === "rental"
        ? i.rentalPeriodUnit || "day"
        : null,
    sortOrder: index,
  }));
  return (
    <div className="space-y-6">
      <Section
        title={L(
          "راجع طلبك قبل النشر",
          "Review your request before publishing"
        )}
      >
        <div className="space-y-4">
          <CategoryCrumb categoryId={form.categoryId} categories={categories} />
          <h3 className="text-xl font-semibold">{form.title}</h3>
          <p className="whitespace-pre-line text-sm text-muted-foreground">
            {form.description}
          </p>
        </div>
        <div className="mt-5">
          <RequestItemsTable items={rows} />
        </div>
      </Section>
      <Section title={L("ملخص النشر", "Publishing summary")}>
        <dl className="grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">
              {L("الفئة والنوع", "Category and type")}
            </dt>
            <dd className="mt-1 font-medium">
              {selectedCategory ? bi(selectedCategory) : "—"} ·{" "}
              {t(`type.${form.requestType}`)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {L("آلية المنافسة", "Competition mode")}
            </dt>
            <dd className="mt-1 font-medium">
              {t(`mode.${form.competitionMode}`)} ·{" "}
              {t(`vis.${form.visibility}`)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{L("الموقع", "Location")}</dt>
            <dd className="mt-1 font-medium">
              {emirate ? bi(emirate) : "—"} · {form.city || "—"} ·{" "}
              {form.area || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {L("التنفيذ والاستعجال", "Execution and urgency")}
            </dt>
            <dd className="mt-1 font-medium">
              {t(`exec.${form.executionMode}`)} · {t(`urg.${form.urgency}`)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {L("الموعد النهائي للعروض", "Offers deadline")}
            </dt>
            <dd className="mt-1 font-medium">
              {fmtDateTime(form.quotesDeadline, locale)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("m.budget")}</dt>
            <dd className="mt-1 font-medium">
              {form.budget ? (
                <Money value={form.budget} currency={form.currency} />
              ) : (
                "—"
              )}{" "}
              ·{" "}
              {form.budgetVisible
                ? L("ظاهرة للمزودين", "Visible to providers")
                : L("مخفية عن المزودين", "Hidden from providers")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {L("الضمان وشروط الدفع", "Warranty and payment terms")}
            </dt>
            <dd className="mt-1 font-medium">
              {form.warrantyMonths ? (
                <>
                  {L("الضمان", "Warranty")} <Num>{form.warrantyMonths}</Num>{" "}
                  {L("شهر", "months")}
                </>
              ) : (
                "—"
              )}{" "}
              · {form.paymentTerms || "—"}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">
              {L("خطة الدفعات", "Payment schedule")}
            </dt>
            <dd className="mt-1">
              <PaymentPlanView plan={form.paymentPlan} currency={form.currency} />
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {L("الترسية الجزئية", "Partial award")}
            </dt>
            <dd className="mt-1 font-medium">
              {form.allowPartialAward
                ? L(
                    "مسموحة للبنود أو الكميات المتبقية",
                    "Enabled for remaining items or quantities"
                  )
                : L("غير مسموحة", "Not allowed")}
            </dd>
          </div>
        </dl>
      </Section>
      {form.competitionMode === "auction" && (
        <Section
          title={L("قواعد المزاد في الطلب", "Auction rules in this request")}
        >
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">
                {L("بدء ونهاية المزاد", "Auction start and end")}
              </dt>
              <dd className="mt-1">
                {fmtDateTime(form.auction.startAt, locale)}
                <br />
                {fmtDateTime(form.auction.endAt, locale)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {L("الحد الأدنى للتحسين", "Minimum decrement")}
              </dt>
              <dd className="mt-1">
                {form.auction.decrementType === "percent" ? (
                  <Num>{form.auction.decrementValue}%</Num>
                ) : (
                  <Money
                    value={form.auction.decrementValue}
                    currency={form.currency}
                  />
                )}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {L("حدود المزايدة", "Bid limits")}
              </dt>
              <dd className="mt-1">
                {L("أدنى", "Min")}: <Num>{form.auction.minBid || "—"}</Num> ·{" "}
                {L("أقصى", "Max")}: <Num>{form.auction.maxBid || "—"}</Num>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {L("التمديد التلقائي", "Automatic extension")}
              </dt>
              <dd className="mt-1">
                {form.auction.antiSnipeEnabled
                  ? L(
                      "مفعّل، مع حد لعدد التمديدات",
                      "Enabled, with a maximum number of extensions"
                    )
                  : L("معطل", "Disabled")}
              </dd>
            </div>
          </dl>
          {form.auction.rulesText && (
            <p className="mt-4 whitespace-pre-line text-sm">
              {form.auction.rulesText}
            </p>
          )}
        </Section>
      )}
      {category && (
        <Section title={L("حقول الفئة المدخلة", "Category-specific values")}>
          {!category.fields.length ? (
            <p className="text-sm text-muted-foreground">
              {L(
                "لا توجد حقول إضافية لهذه الفئة.",
                "No additional fields for this category."
              )}
            </p>
          ) : (
            <dl className="space-y-3">
              {category.fields
                .filter(f => fieldVisible(f, form.fieldValues))
                .map(f => {
                  const value = form.fieldValues[f.id];
                  const options = (f.options ?? []) as Array<{
                    ar: string;
                    en: string;
                  }>;
                  return (
                    <div
                      key={f.id}
                      className="grid gap-1 text-sm sm:grid-cols-[14rem_minmax(0,1fr)]"
                    >
                      <dt className="text-muted-foreground">{bi(f)}</dt>
                      <dd className="whitespace-pre-line break-words">
                        {f.type === "file" ? (
                          (fieldFiles[f.id] ?? [])
                            .map(file => file.name)
                            .join(", ") ||
                          (Array.isArray(value)
                            ? value.join(", ")
                            : String(value ?? "—"))
                        ) : Array.isArray(value) ? (
                          value
                            .map(
                              v =>
                                bi(options.find(o => o.en === v)) || String(v)
                            )
                            .join(", ")
                        ) : f.type === "select" ? (
                          bi(options.find(o => o.en === value)) || "—"
                        ) : f.type === "boolean" ? (
                          value ? (
                            t("a.yes")
                          ) : (
                            t("a.no")
                          )
                        ) : f.type === "number" ? (
                          <Num>{String(value ?? "—")}</Num>
                        ) : value != null && value !== "" ? (
                          String(value)
                        ) : (
                          "—"
                        )}
                      </dd>
                    </div>
                  );
                })}
            </dl>
          )}
        </Section>
      )}
      <Section
        title={L(
          "العملة والجهة الطالبة ووسيلة الاتصال",
          "Currency, requesting organization and contact"
        )}
        description={L(
          "بيانات الاتصال خاصة ولا تظهر للمزودين قبل الترسية. العملات المتاحة تعتمد على البلدان المفعّلة.",
          "Contact details are private and hidden from providers before award. Available currencies depend on active countries."
        )}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label={L("البلد", "Country")}
            required
            htmlFor="request-country"
          >
            <Select
              value={form.countryCode}
              disabled={busy}
              onValueChange={code => {
                const c = (countries ?? []).find(x => x.code === code);
                if (c?.isActive)
                  setForm(f => ({
                    ...f,
                    countryCode: code,
                    currency: c.currency,
                  }));
              }}
            >
              <SelectTrigger id="request-country" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(countries ?? []).map(c => (
                  <SelectItem
                    key={c.code}
                    value={c.code}
                    disabled={!c.isActive}
                  >
                    {bi(c)}
                    {!c.isActive ? ` — ${L("غير مفعّل", "not active")}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {country && !country.isActive
                ? L(
                    "هذا البلد غير مفعّل. الإطلاق الحالي للإمارات فقط.",
                    "This country is not active. This launch supports the UAE only."
                  )
                : L(
                    "البلد المفعّل يحدد العملة والضريبة التي تحسبها المنصة.",
                    "The active country determines the currency and tax calculated by the platform."
                  )}
            </p>
          </Field>
          <Field label={t("m.currency")} required htmlFor="request-currency">
            <SimpleSelect
              id="request-currency"
              value={form.currency}
              onChange={v => setForm(f => ({ ...f, currency: v }))}
              options={currencyOptions}
              disabled={busy}
            />
          </Field>
          {memberships.length > 0 ? (
            <Field
              label={L("شركة الطلب", "Request organization")}
              htmlFor="request-org"
              className="sm:col-span-2"
            >
              <SimpleSelect
                id="request-org"
                value={form.buyerOrgId}
                onChange={v => setForm(f => ({ ...f, buyerOrgId: v }))}
                disabled={busy}
                options={[
                  {
                    value: "",
                    label: L(
                      "طلب فردي بدون شركة",
                      "Individual request — no organization"
                    ),
                  },
                  ...memberships
                    .filter(m => m.type === "buyer_company")
                    .map(m => ({ value: m.orgId, label: m.name })),
                ]}
              />
              <p className="text-xs text-muted-foreground">
                {L(
                  "قد تتطلب الشركة موافقة داخلية قبل النشر. تحدد السياسة والفترة عند الإرسال.",
                  "Your organization may require internal approval before publishing. Its policy is checked on submission."
                )}
              </p>
            </Field>
          ) : (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              {L(
                "هذا طلب فردي. لاستخدام موافقات الشركة، انضم إلى شركة أو افتح مساحة الشركة.",
                "This is an individual request. To use company approvals, join an organization or open its workspace."
              )}
            </p>
          )}
          <Field
            label={L("اسم جهة الاتصال (اختياري)", "Contact name (optional)")}
            htmlFor="request-contact-name"
          >
            <Input
              id="request-contact-name"
              value={form.contact.name}
              maxLength={200}
              onChange={e =>
                setForm(f => ({
                  ...f,
                  contact: { ...f.contact, name: e.target.value },
                }))
              }
            />
          </Field>
          <Field
            label={L("الهاتف (اختياري)", "Phone (optional)")}
            htmlFor="request-contact-phone"
            error={errors.contactPhone}
          >
            <Input
              id="request-contact-phone"
              type="tel"
              value={form.contact.phone}
              maxLength={40}
              onChange={e =>
                setForm(f => ({
                  ...f,
                  contact: { ...f.contact, phone: e.target.value },
                }))
              }
            />
          </Field>
          <Field
            label={L("البريد الإلكتروني (اختياري)", "Email (optional)")}
            htmlFor="request-contact-email"
            error={errors.contactEmail}
            className="sm:col-span-2"
          >
            <Input
              id="request-contact-email"
              type="email"
              value={form.contact.email}
              maxLength={320}
              dir="ltr"
              onChange={e =>
                setForm(f => ({
                  ...f,
                  contact: { ...f.contact, email: e.target.value },
                }))
              }
            />
          </Field>
        </div>
        <PrivacyNote className="mt-5">
          {L(
            "الاسم والهاتف والبريد الخاص تُحفظ مع الطلب ولا تُرسل للمزودين قبل الترسية. حظر وسائل الاتصال في الوصف والنصوص الحرة هو حماية إضافية وليس ضماناً مطلقاً.",
            "Private name, phone and email are retained with the request and are not sent to providers before award. Contact filtering in descriptions and free text is an additional safeguard, not an absolute guarantee."
          )}
        </PrivacyNote>
      </Section>
      <Section
        title={L("المرفقات", "Attachments")}
        description={
          form.id
            ? L(
                "الملفات خاصة وتُرفع بعد حفظ المسودة؛ تُخزن الملفات دون فحص.",
                "Files are private and can be uploaded after saving a draft"
              )
            : L(
                "احفظ المسودة أولاً لربط المرفقات بالطلب، ثم ارفعها هنا.",
                "Save a draft first to attach files to your request, then upload them here."
              )
        }
      >
        {savedAttachments.length > 0 && (
          <ul className="mb-4 divide-y divide-border rounded-lg border border-border">
            {savedAttachments.map(a => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <a
                  className="min-w-0 truncate text-teal hover:underline"
                  href={`/api/files/${a.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {a.displayName}
                </a>
                <Tag>
                  {a.scanStatus === "pending"
                    ? L("لم يُفحص", "Not scanned")
                    : a.scanStatus}
                </Tag>
              </li>
            ))}
          </ul>
        )}
        {form.id ? (
          <>
            <FileUploader
              context="request"
              requestId={form.id}
              value={newFiles}
              onChange={files => {
                setNewFiles(files);
                setForm(f => ({
                  ...f,
                  attachmentIds: [
                    ...new Set([
                      ...savedAttachments.map(a => a.id),
                      ...files.map(x => x.id),
                    ]),
                  ],
                }));
              }}
              disabled={busy}
              accept={props.flow === "quick" ? "image/*" : undefined}
              maxFiles={props.flow === "quick" ? 5 : undefined}
              maxFileSize={
                props.flow === "quick" ? 10 * 1024 * 1024 : undefined
              }
              label={L("رفع مرفقات الطلب", "Upload request attachments")}
              hint={uploadHint(L)}
            />
            <p className="mt-2 text-xs text-muted-foreground">
              {L(
                "المرفقات تبقى خاصة. إزالة ملف من القائمة تستبعده من الاختيار فقط؛ لا يحذف نسخته المخزنة.",
                "Attachments remain private. Removing a file only excludes it from this selection; it does not delete its stored copy."
              )}
            </p>
          </>
        ) : (
          <Note>
            {L(
              "زر «حفظ المسودة» ينشئ الطلب ويحفظ بياناتك المدخلة دون نشر. لن تفقد النموذج إذا فشل الإرسال.",
              "Save draft creates the request and saves your entered data without publishing it. Your form is retained if submission fails."
            )}
          </Note>
        )}
      </Section>
      <Note tone="legal">
        {t("m.noFunds")} {t("m.noTaxInvoice")} {t("legal.draft")}
      </Note>
    </div>
  );
}
