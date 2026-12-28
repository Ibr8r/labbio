import { useBuyerBase, useCanonicalArea } from "@/pages/shared/common";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { ArrowLeft, ArrowRight, Check, Save } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { errMsg, fmtDateTime, fromLocalInput } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Note,
  PageHeader,
  PageSkeleton,
  Spinner,
  Stepper,
} from "@/components/app/ui";
import type { UploadedFile } from "@/lib/upload";
import RequestModes from "./RequestModes";
import {
  CategoryStep,
  CompetitionStep,
  DetailsStep,
  LocationStep,
  QuickServiceStep,
  ReviewStep,
  TermsStep,
  fieldEmpty,
  fieldVisible,
  validateDynamicFields,
  type WizardProps,
} from "./WizardSteps";
import {
  DECIMAL_RE,
  EDITABLE_STATUSES,
  EVALUATION_KEYS,
  autosaveForm,
  emptyForm,
  formFromRequest,
  requestAutosaveKey,
  requestFlowFromLocation,
  restoreAutosave,
  useDebounced,
  type FormState,
  type RequestFlow,
  type RequestFull,
  type RequestSaveInput,
} from "./_shared";

export default function RequestWizard() {
  const buyerBase = useBuyerBase();
  const { t, L } = useI18n();
  const params = useParams<{ id?: string }>();
  const [, nav] = useLocation();
  const search = useSearch();
  const id = params.id;
  const detail = trpc.request.get.useQuery(
    { id: id ?? "" },
    { enabled: Boolean(id) }
  );
  useCanonicalArea(detail.data);
  const catalog = trpc.catalog.flat.useQuery(undefined, { staleTime: 60_000 });
  const regions = trpc.catalog.regions.useQuery(undefined, {
    staleTime: 60_000,
  });
  const countries = trpc.catalog.countries.useQuery(undefined, {
    staleTime: 60_000,
  });
  const me = useMe();
  if (
    me.isLoading ||
    catalog.isLoading ||
    regions.isLoading ||
    countries.isLoading ||
    (id && detail.isLoading)
  )
    return <PageSkeleton />;
  if (id && detail.error)
    return (
      <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
    );
  if (id && !detail.data)
    return (
      <EmptyState
        title={t("e.notFound")}
        hint={L(
          "لم نجد هذا الطلب في مساحة حسابك.",
          "This request was not found in your workspace."
        )}
        action={
          <Button asChild>
            <Link href={`${buyerBase}/requests`}>{t("nav.requests")}</Link>
          </Button>
        }
      />
    );
  if (id && detail.data && !EDITABLE_STATUSES.includes(detail.data.status))
    return (
      <>
        <PageHeader
          title={L(
            "لا يمكن تعديل هذا الطلب الآن",
            "This request cannot be edited now"
          )}
          actions={
            <Button asChild>
              <Link href={`${buyerBase}/requests/${id}`}>
                {L("العودة إلى الطلب", "Back to request")}
              </Link>
            </Button>
          }
        />
        <ErrorState
          title={L(
            "الطلب في مرحلة أخرى من دورة الحياة",
            "The request is in another lifecycle stage"
          )}
          error={L(
            "التعديل غير مسموح في هذه الحالة وفق المنصة.",
            "Editing is not allowed in this lifecycle state under rules."
          )}
        />
      </>
    );
  const effectiveSearch = window.location.search || search;
  const url = new URLSearchParams(effectiveSearch);
  const selectedFlow = requestFlowFromLocation(
    `${window.location.pathname}${effectiveSearch}`
  );
  if (!id && selectedFlow !== "quick" && selectedFlow !== "professional")
    return (
      <RequestModes
        onBack={() => nav(`${buyerBase}/requests`)}
        onSelect={flow => {
          const next = new URLSearchParams(window.location.search);
          next.set("flow", flow);
          nav(`/app/requests/new?${next.toString()}`);
        }}
      />
    );
  return (
    <FormEditor
      key={`${id ?? "new"}-${selectedFlow ?? "professional"}`}
      initial={detail.data ?? null}
      initialFlow={selectedFlow ?? "professional"}
      initialCategory={url.get("cat") ?? ""}
      initialOrg={url.get("org") ?? ""}
      categories={catalog.data}
      regions={regions.data}
      countries={countries.data}
      catalogError={catalog.error ?? regions.error ?? countries.error}
      me={me.data}
    />
  );
}

type FormEditorProps = {
  initial: RequestFull | null;
  initialFlow: RequestFlow;
  initialCategory: string;
  initialOrg: string;
  categories?: WizardProps["categories"];
  regions?: WizardProps["regions"];
  countries?: WizardProps["countries"];
  catalogError?: unknown;
  me: ReturnType<typeof useMe>["data"];
};
const PROFESSIONAL_STEPS = [
  "category",
  "details",
  "schedule",
  "competition",
  "terms",
  "review",
];
const QUICK_STEPS = ["service", "schedule", "review"];
function stepForErrors(errors: Record<string, string>, flow: RequestFlow) {
  if (
    Object.keys(errors).some(
      k =>
        k === "categoryId" ||
        k.startsWith("field.") ||
        k === "title" ||
        k === "description" ||
        k === "items" ||
        k.startsWith("item.")
    )
  )
    return 0;
  if (
    Object.keys(errors).some(k =>
      ["quotesDeadline", "warrantyMonths"].includes(k)
    )
  )
    return flow === "quick" ? 1 : 2;
  if (
    Object.keys(errors).some(
      k => !["contactEmail", "contactPhone", "attachmentIds"].includes(k)
    )
  )
    return flow === "quick" ? 2 : 3;
  return flow === "quick" ? 2 : 5;
}

function FormEditor({
  initial,
  initialFlow,
  initialCategory,
  initialOrg,
  categories,
  regions,
  countries,
  catalogError,
  me,
}: FormEditorProps) {
  const buyerBase = useBuyerBase();
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const params = useParams<{ id?: string }>();
  const query = new URLSearchParams(window.location.search);
  const memberships =
    me?.memberships.filter(m => m.type === "buyer_company") ?? [];
  const autosaveKey = requestAutosaveKey(
    me?.user.id,
    initialCategory,
    initialOrg
  );
  const [flow, setFlow] = useState<RequestFlow>(initialFlow);
  const [form, setForm] = useState<FormState>(() => {
    const base = initial ? formFromRequest(initial) : emptyForm();
    if (!initial?.contactName && !base.contact.name)
      base.contact.name = me?.buyerProfile?.fullName ?? me?.user.name ?? "";
    if (!initial?.contactPhone && !base.contact.phone)
      base.contact.phone = me?.buyerProfile?.phone || me?.user.phone || "";
    if (!initial?.contactEmail && !base.contact.email)
      base.contact.email = me?.user.email ?? "";
    const org =
      initial?.buyerOrgId ??
      (memberships.some(m => m.orgId === initialOrg) ? initialOrg : "");
    base.buyerOrgId = org;
    if (
      !initial &&
      initialCategory &&
      categories?.some(
        c => c.id === initialCategory && c.isActive && !c.isRegulated
      )
    )
      base.categoryId = initialCategory;
    if (!initial && initialFlow === "professional" && query.get("invite") === "favorites") base.visibility = "invited";
    // «مزاد عكسي» chosen in the quick request: the saved draft opens here with the auction settings to fill in
    if (initial?.status === "draft" && query.get("mode") === "auction" && base.competitionMode === "rfq") base.competitionMode = "auction";
    return base;
  });
  const [savedAttachments, setSavedAttachments] = useState<
    RequestFull["attachments"]
  >(initial?.attachments ?? []);
  const [newFiles, setNewFiles] = useState<UploadedFile[]>([]);
  const [fieldFiles, setFieldFiles] = useState<Record<string, UploadedFile[]>>(
    () =>
      Object.fromEntries(
        Object.entries(
          (initial ? formFromRequest(initial) : emptyForm()).fieldValues
        )
          .filter(([, v]) => Array.isArray(v))
          .map(([id, v]) => [
            id,
            (initial?.attachments ?? [])
              .filter(a => (v as string[]).includes(a.id))
              .map(a => ({
                id: a.id,
                name: a.displayName,
                mime: a.mime,
                size: a.size,
              })),
          ])
      )
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState(
    query.has("publish") ? (initialFlow === "quick" ? 2 : 5) : 0
  );
  const [action, setAction] = useState<"draft" | "publish" | null>(null);
  const [publishConfirm, setPublishConfirm] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [changeSummary, setChangeSummary] = useState("");
  const [summaryError, setSummaryError] = useState("");
  const [restored, setRestored] = useState(false);
  const idRef = useRef<string | undefined>(form.id);
  const formRef = useRef(form);
  formRef.current = form;
  const currentRef = useRef(current);
  currentRef.current = current;
  const busy = action !== null;
  const utils = trpc.useUtils();
  const category = trpc.catalog.get.useQuery(
    { slugOrId: form.categoryId },
    { enabled: !!form.categoryId, staleTime: 60_000 }
  );
  const debouncedCategory = useDebounced(form.categoryId, 400);
  const debouncedEmirate = useDebounced(form.emirateCode, 400);
  const debouncedBudget = useDebounced(form.budget, 600);
  const matching = trpc.request.matchingCount.useQuery(
    {
      categoryId: debouncedCategory,
      emirateCode: debouncedEmirate,
      executionMode: form.executionMode,
      visibility: form.visibility === "invited" ? "public" : form.visibility,
      id: idRef.current,
      requestType: form.requestType,
      budget: debouncedBudget && /^\d{1,14}(\.\d{1,4})?$/.test(debouncedBudget) ? debouncedBudget : undefined,
    },
    {
      enabled: !!debouncedCategory && !!debouncedEmirate && !initial?.auction,
      staleTime: 20_000,
    }
  );
  const policy = trpc.org.approvalPolicies.useQuery(
    { orgId: form.buyerOrgId },
    {
      enabled: memberships.some(m => m.orgId === form.buyerOrgId),
      staleTime: 20_000,
    }
  );
  const policyApplicable = policy.data?.some(
    p =>
      p.entityType === "service_request" &&
      p.isActive &&
      (!p.minAmount || Number(form.budget || 0) >= Number(p.minAmount)) &&
      (!p.maxAmount || Number(form.budget || 0) <= Number(p.maxAmount))
  );
  const policyHint = policyApplicable
    ? L(
        "تنطبق سياسة موافقة على الشركة والميزانية الحالية. ستتحقق المنصة عند الإرسال.",
        "An organization approval policy applies to this budget. The platform checks it on submission."
      )
    : L(
        "تقرر المنصة ما إذا كان الطلب يحتاج موافقة داخلية وفق سياسة الشركة والميزانية.",
        "The platform decides whether internal approval is required under the organization policy and budget."
      );
  const steps =
    flow === "quick"
      ? [
          L("الخدمة", "Service"),
          L("الموقع والموعد", "Location & timing"),
          L("المراجعة والنشر", "Review & publish"),
        ]
      : [
          L("نوع الطلب", "Request type"),
          L("المواصفات والكميات", "Specifications & quantities"),
          L("الموقع والتنفيذ", "Location & execution"),
          L("المنافسة", "Competition"),
          L("الشروط", "Terms"),
          L("المراجعة والنشر", "Review & publish"),
        ];
  const reviewStep = steps.length - 1;

  useEffect(() => {
    if (initial || restored) return;
    const saved = restoreAutosave(sessionStorage.getItem(autosaveKey));
    if (saved) {
      setForm(f => ({
        ...f,
        ...saved.form,
        privateLine1: f.privateLine1,
        privateNotes: f.privateNotes,
        contact: f.contact,
        attachmentIds: f.attachmentIds,
      }));
      setCurrent(
        Math.min(saved.current, (initialFlow === "quick" ? 3 : 6) - 1)
      );
    }
    setRestored(true);
  }, [autosaveKey, initial, initialFlow, restored]);
  useEffect(() => {
    if (!initial && restored && !form.id) {
      const timer = window.setTimeout(() => {
        try {
          sessionStorage.setItem(
            autosaveKey,
            JSON.stringify({
              version: 1,
              flow,
              current,
              form: autosaveForm(form),
              savedAt: new Date().toISOString(),
            })
          );
        } catch {
          /* storage can be unavailable or full */
        }
      }, 250);
      return () => window.clearTimeout(timer);
    }
  }, [autosaveKey, current, flow, form, initial, restored]);
  useEffect(() => {
    if (flow === "quick" && form.description.trim() && !form.title.trim())
      setForm(f => ({
        ...f,
        title: f.description.trim().replace(/\s+/g, " ").slice(0, 120),
      }));
  }, [flow, form.description, form.title]);

  function safeError(e: unknown) {
    const message = errMsg(e, t);
    if (/deadline must be in the future/i.test(message))
      return L(
        "يجب أن يكون الموعد النهائي للعروض في المستقبل.",
        "The offers deadline must be in the future."
      );
    if (/required|invalid|must be|Field /i.test(message))
      return L(
        "راجع الحقول الإلزامية والقيم المدخلة.",
        "Check required fields and entered values."
      );
    // AUD-8: a refusal by role says why (the server's own message is translated when it has a translation)
    const code = (e as { data?: { code?: string } } | null)?.data?.code;
    if (code === "FORBIDDEN" && /Your role \(/i.test(message))
      return L(
        "دورك في الشركة لا يسمح بتعديل الطلبات المنشورة. اطلب ذلك من مالك الحساب أو مديره.",
        "Your role in the company cannot edit published requests. Ask the account owner or a manager."
      );
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED" || /FORBIDDEN|UNAUTHORIZED|forbidden|ممنوع|صلاحية/i.test(message))
      return message;
    return L(
      "تعذر حفظ الطلب. احتفظنا ببيانات النموذج لإعادة المحاولة.",
      "The request could not be saved. Your form data has been retained."
    );
  }
  const saveDraft = trpc.request.saveDraft.useMutation();
  const publish = trpc.request.publish.useMutation();
  const updatePublished = trpc.request.updatePublished.useMutation();
  function validate(onlyStep?: number): Record<string, string> {
    const f = formRef.current;
    const all: Record<string, string> = {};
    const catFields = category.data?.fields ?? [];
    const include = (step: number) =>
      onlyStep === undefined || onlyStep === step;
    if (include(0)) {
      if (
        !f.categoryId ||
        !(categories ?? []).some(c => c.id === f.categoryId && c.isActive)
      )
        all.categoryId = L(
          "اختر فئة نشطة لطلبك.",
          "Choose an active category."
        );
      Object.assign(all, validateDynamicFields(catFields, f.fieldValues, L));
    }
    const details = flow === "quick" ? include(0) : include(1);
    if (details) {
      if (f.title.trim().length < 5 || f.title.trim().length > 300)
        all.title = L(
          "العنوان من 5 إلى 300 حرف.",
          "The title must contain 5–300 characters."
        );
      if (
        f.description.trim().length < 20 ||
        f.description.trim().length > 8000
      )
        all.description = L(
          "الوصف من 20 إلى 8000 حرف.",
          "The description must contain 20–8,000 characters."
        );
      if (!f.items.length)
        all.items = L("أضف بنداً واحداً على الأقل.", "Add at least one item.");
      if (flow !== "quick") {
        f.items.forEach(item => {
          const description = item.description.trim();
          if (description.length < 2 || description.length > 1000)
            all[`item.${item.key}.description`] = L(
              "اكتب وصفاً للبند من حرفين إلى 1000 حرف.",
              "Enter an item description between 2 and 1,000 characters."
            );
          if (!DECIMAL_RE.test(item.quantity) || Number(item.quantity) <= 0)
            all[`item.${item.key}.quantity`] = L(
              "أدخل كمية موجبة بالأرقام اللاتينية.",
              "Enter a positive quantity using Latin digits."
            );
        });
      }
    }
    const schedule = flow === "quick" ? include(1) : include(2);
    if (schedule) {
      const deadline = fromLocalInput(f.quotesDeadline);
      if (!deadline || deadline.getTime() <= Date.now())
        all.quotesDeadline = L(
          "اختر موعداً نهائياً في المستقبل.",
          "Choose a future deadline."
        );
      if (
        f.warrantyMonths &&
        (!/^\d+$/.test(f.warrantyMonths) || Number(f.warrantyMonths) > 120)
      )
        all.warrantyMonths = L(
          "الضمان من 0 إلى 120 شهراً.",
          "Warranty must be 0–120 months."
        );
    }
    const competition = flow === "quick" ? false : include(3);
    if (competition) {
      if (f.visibility === "invited" && !f.invitedUserIds.length)
        all.invitedUserIds = L(
          "اختر مزوداً واحداً على الأقل من المفضلين لدعوته.",
          "Choose at least one favourite provider to invite."
        );
      if (f.budget && (!DECIMAL_RE.test(f.budget) || Number(f.budget) <= 0))
        all.budget = L(
          "الميزانية يجب أن تكون رقماً موجباً.",
          "Budget must be a positive number."
        );
      const total = EVALUATION_KEYS.reduce(
        (sum, key) => sum + Number(f.evaluationCriteria[key] || 0),
        0
      );
      if (
        total <= 0 ||
        EVALUATION_KEYS.some(
          key =>
            !Number.isFinite(Number(f.evaluationCriteria[key])) ||
            Number(f.evaluationCriteria[key]) < 0 ||
            Number(f.evaluationCriteria[key]) > 100
        )
      )
        all.weights = L("راجع أوزان التقييم.", "Review evaluation weights.");
    }
    if (include(reviewStep)) {
      if (
        f.contact.email &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.contact.email)
      )
        all.contactEmail = L(
          "أدخل بريداً صالحاً أو اتركه فارغاً.",
          "Enter a valid email or leave it empty."
        );
      if (f.attachmentIds.length > 30)
        all.attachmentIds = L(
          "يمكن ربط 30 مرفقاً كحد أقصى.",
          "Up to 30 attachments can be linked."
        );
    }
    return all;
  }
  function check(step = currentRef.current) {
    const next = validate(step);
    setErrors(next);
    if (Object.keys(next).length) {
      toast.error(
        L(
          "راجع الحقول المطلوبة في هذه الخطوة.",
          "Review the required fields in this step."
        )
      );
      return false;
    }
    return true;
  }
  function stepTo(step: number) {
    if (busy) return;
    if (step > currentRef.current && !check()) return;
    setCurrent(step);
    currentRef.current = step;
    document
      .getElementById("buyer-wizard-heading")
      ?.scrollIntoView({ block: "start" });
  }
  function startNew() {
    if (
      !window.confirm(
        L(
          "حذف النسخة المحلية وبدء طلب جديد؟",
          "Delete the local copy and start a new request?"
        )
      )
    )
      return;
    try {
      sessionStorage.removeItem(autosaveKey);
    } catch {
      /* ignore storage errors */
    }
    const next = new URLSearchParams();
    if (initialCategory) next.set("cat", initialCategory);
    if (initialOrg) next.set("org", initialOrg);
    next.set("flow", flow);
    nav(`/app/requests/new?${next.toString()}`);
    window.location.reload();
  }
  function buildPayload(id?: string, change?: string): RequestSaveInput {
    const f = formRef.current;
    const activeFields = (category.data?.fields ?? []).filter(
      field => field.isActive && fieldVisible(field, f.fieldValues)
    );
    const fieldValues = activeFields
      .filter(field => !fieldEmpty(f.fieldValues[field.id]))
      .map(field => ({ fieldId: field.id, value: f.fieldValues[field.id] }));
    const items =
      flow === "quick"
        ? [
            {
              ...f.items[0],
              description: (f.title.trim() || f.description.trim()).slice(0, 1000),
              quantity: "1",
              sortOrder: 0,
            },
          ]
        : f.items;
    const input: RequestSaveInput = {
      id,
      title: f.title.trim(),
      description: f.description.trim(),
      categoryId: f.categoryId,
      requestType: f.requestType,
      competitionMode: f.competitionMode,
      currency: f.currency,
      budget: f.budget || undefined,
      budgetVisible: f.budgetVisible,
      emirateCode: f.emirateCode || undefined,
      city: f.city || undefined,
      area: f.area || undefined,
      privateAddress:
        f.privateLine1 || f.privateNotes
          ? { line1: f.privateLine1, notes: f.privateNotes || undefined }
          : undefined,
      executionMode: f.executionMode,
      urgency: f.urgency,
      startDate: fromLocalInput(f.startDate),
      quotesDeadline: fromLocalInput(f.quotesDeadline)!,
      warrantyMonths: f.warrantyMonths ? Number(f.warrantyMonths) : undefined,
      paymentTerms: f.paymentTerms || undefined,
      paymentPlan: f.paymentPlan,
      siteVisitRequired: f.siteVisitRequired,
      visitWindow: f.visitWindow || undefined,
      allowPartialAward: f.allowPartialAward,
      visibility: f.visibility,
      evaluationCriteria: EVALUATION_KEYS.map(key => ({
        key,
        weight: Number(f.evaluationCriteria[key]),
      })),
      buyerOrgId: f.buyerOrgId || undefined,
      items: items.map((item, index) => ({
        ...(item.id ? { id: item.id } : {}),
        description: item.description.trim(),
        specs: item.specs || undefined,
        quantity: item.quantity,
        unit: item.unit || undefined,
        deliveryDate: fromLocalInput(item.deliveryDate),
        alternativesAllowed: item.alternativesAllowed,
        isMandatory: item.isMandatory,
        ...(f.requestType === "rental" || item.rentalPeriodValue !== ""
          ? {
              rentalPeriodValue: Number(item.rentalPeriodValue),
              rentalPeriodUnit: (item.rentalPeriodUnit || "day") as
                | "day"
                | "week"
                | "month"
                | "year",
            }
          : {}),
        sortOrder: index,
      })),
      fieldValues,
      attachmentIds: [...new Set(f.attachmentIds)],
      invitedUserIds: f.visibility === "invited" ? [...new Set(f.invitedUserIds)] : [],
      contact:
        f.contact.name || f.contact.phone || f.contact.email
          ? {
              name: f.contact.name || undefined,
              phone: f.contact.phone || undefined,
              email: f.contact.email || undefined,
            }
          : undefined,
      ...(f.competitionMode === "auction"
        ? {
            auction: {
              startAt: fromLocalInput(f.auction.startAt)!,
              endAt: fromLocalInput(f.auction.endAt)!,
              decrementType: f.auction.decrementType,
              decrementValue: f.auction.decrementValue,
              minBid: f.auction.minBid || undefined,
              maxBid: f.auction.maxBid || undefined,
              antiSnipeEnabled: f.auction.antiSnipeEnabled,
              antiSnipeWindowSec: Number(f.auction.antiSnipeWindowSec),
              antiSnipeExtendSec: Number(f.auction.antiSnipeExtendSec),
              maxExtensions: Number(f.auction.maxExtensions),
              showBestPrice: f.auction.showBestPrice,
              rulesText: f.auction.rulesText || undefined,
            },
          }
        : {}),
    };
    return change === undefined
      ? input
      : ({ ...input, changeSummary: change } as RequestSaveInput & {
          changeSummary: string;
        });
  }
  async function handleSave(mode: "draft" | "publish", change?: string) {
    if (busy) return;
    const all = validate();
    setErrors(all);
    if (Object.keys(all).length) {
      const step = stepForErrors(all, flow);
      setCurrent(step);
      currentRef.current = step;
      toast.error(
        L(
          "راجع الحقول المطلوبة. ما زالت بياناتك محفوظة.",
          "Review required fields. Your data is still retained."
        )
      );
      return;
    }
    setAction(mode);
    try {
      const payload = buildPayload(idRef.current, change);
      const status = formRef.current.status;
      let result: { id: string; status: string };
      let approved = false;
      if (
        mode === "publish" &&
        (status === "published" || status === "closed")
      ) {
        if (!idRef.current || change === undefined)
          throw new Error("Published requests require a change summary");
        const out = await updatePublished.mutateAsync({
          ...payload,
          id: idRef.current,
          changeSummary: change,
        });
        result = { id: idRef.current, status: out.status };
      } else if (mode === "publish" || status === "pending_approval") {
        const out = await publish.mutateAsync(payload);
        result = { id: out.id, status: out.status };
        approved = out.status === "pending_approval";
      } else result = await saveDraft.mutateAsync(payload);
      idRef.current = result.id;
      setForm(f => ({ ...f, id: result.id, status: result.status }));
      try {
        sessionStorage.removeItem(autosaveKey);
      } catch {
        /* ignore storage errors */
      }
      await Promise.all([
        utils.request.get.invalidate({ id: result.id }),
        utils.request.mine.invalidate(),
        utils.quote.compare.invalidate({ requestId: result.id }),
        utils.org.myApprovals.invalidate(),
        utils.project.list.invalidate(),
      ]);
      setSummaryOpen(false);
      setPublishConfirm(false);
      if (mode === "publish" || status === "pending_approval") {
        toast.success(
          approved
            ? L(
                "أُرسل الطلب لموافقة الشركة، ولم يُنشر بعد.",
                "Request submitted for organization approval; it is not published yet."
              )
            : L("تم حفظ الطلب بنجاح.", "Request saved successfully.")
        );
        nav(`${buyerBase}/requests/${result.id}`);
      } else {
        toast.success(L("حُفظت المسودة.", "Draft saved."));
        window.history.replaceState(
          window.history.state,
          "",
          `${buyerBase}/requests/${result.id}/edit?flow=${flow}`
        );
      }
    } catch (e) {
      toast.error(safeError(e));
    } finally {
      setAction(null);
    }
  }
  const props: WizardProps = {
    form,
    setForm,
    errors,
    categories,
    category: category.data ?? null,
    regions,
    countries,
    fieldFiles,
    setFieldFiles,
    savedAttachments,
    newFiles,
    setNewFiles,
    memberships,
    policyHint,
    matchingLoading: matching.isFetching,
    matchingError: matching.error,
    matchingCount: matching.data?.count,
    busy,
    flow,
  };
  const isPublished = form.status === "published" || form.status === "closed";
  return (
    <div className="space-y-5">
      <PageHeader
        title={
          flow === "quick"
            ? L("طلب سريع", "Quick request")
            : L("طلب احترافي", "Professional request")
        }
        subtitle={
          form.id ? (
            <span className="num">
              {initial?.requestNo ?? L("مسودة محفوظة", "Saved draft")}
            </span>
          ) : (
            L(
              "بياناتك تحفظ محلياً أثناء الكتابة ولا تشمل الاتصال الخاص أو الملفات.",
              "Your form is saved locally while you type; private contact data and files are excluded."
            )
          )
        }
        back={
          <Link
            href={form.id ? `${buyerBase}/requests/${form.id}` : `${buyerBase}/requests`}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-teal"
          >
            <ArrowLeft className="size-4 rtl:rotate-180" />
            {form.id ? L("الطلب", "Request") : t("nav.requests")}
          </Link>
        }
        actions={
          flow === "quick" && !form.id ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setFlow("professional");
                const next = new URLSearchParams(window.location.search);
                next.set("flow", "professional");
                nav(`${window.location.pathname}?${next.toString()}`);
              }}
            >
              {L(
                "الانتقال إلى الطلب الاحترافي",
                "Switch to professional request"
              )}
            </Button>
          ) : undefined
        }
      />
      {initial?.tender && (
        <Note tone="info" title={L("هذه مناقصة شركة", "This is a company tender")}>
          {L("المنافسة مختومة دائماً، ومن يرى المناقصة يتبع طريقة المشاركة في إعداداتها. غيّر الإعدادات من تبويب «المناقصة».", "Competition is always sealed, and who sees it follows the participation method in its settings. Change the settings in the «Tender» tab.")}
        </Note>
      )}
      <div id="buyer-wizard-heading">
        <Stepper
          steps={(flow === "quick" ? QUICK_STEPS : PROFESSIONAL_STEPS).map(
            (key, i) => ({ key, label: steps[i] })
          )}
          current={current}
        />
      </div>
      {Boolean(catalogError) && (
        <ErrorState
          error={catalogError ? String(catalogError) : undefined}
          onRetry={() => window.location.reload()}
        />
      )}
      {category.error && (
        <ErrorState
          error={category.error ? String(category.error) : undefined}
          onRetry={() => void category.refetch()}
        />
      )}
      <fieldset disabled={busy} className="min-w-0 space-y-6">
        {flow === "quick" ? (
          <>
            <div className={current === 0 ? "block" : "hidden"}>
              <QuickServiceStep {...props} />
            </div>
            <div className={current === 1 ? "block" : "hidden"}>
              <LocationStep {...props} />
            </div>
            <div className={current === 2 ? "block" : "hidden"}>
              <ReviewStep {...props} />
            </div>
          </>
        ) : (
          <>
            <div className={current === 0 ? "block" : "hidden"}>
              <CategoryStep {...props} />
            </div>
            <div className={current === 1 ? "block" : "hidden"}>
              <DetailsStep {...props} />
            </div>
            <div className={current === 2 ? "block" : "hidden"}>
              <LocationStep {...props} />
            </div>
            <div className={current === 3 ? "block" : "hidden"}>
              <CompetitionStep {...props} />
            </div>
            <div className={current === 4 ? "block" : "hidden"}>
              <TermsStep {...props} />
            </div>
            <div className={current === 5 ? "block" : "hidden"}>
              <ReviewStep {...props} />
            </div>
          </>
        )}
      </fieldset>
      {errors._summary && <Note tone="warn">{errors._summary}</Note>}
      <div className="sticky bottom-0 z-20 -mx-4 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-background/95 px-4 py-3 backdrop-blur sm:-mx-6">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy || current === 0}
            onClick={() => stepTo(current - 1)}
          >
            <ArrowLeft className="size-4 rtl:rotate-180" />
            {t("a.prev")}
          </Button>
          {current < reviewStep && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => stepTo(current + 1)}
            >
              {t("a.next")}
              <ArrowRight className="size-4 rtl:rotate-180" />
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isPublished && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void handleSave("draft")}
            >
              <Save className="size-4" />
              {form.status === "pending_approval"
                ? L("حفظ وإعادة الإرسال", "Save & resubmit")
                : L("حفظ المسودة", "Save draft")}
            </Button>
          )}
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              const all = validate();
              setErrors(all);
              if (Object.keys(all).length) {
                setCurrent(stepForErrors(all, flow));
                return;
              }
              if (isPublished) {
                setSummaryOpen(true);
                setSummaryError("");
              } else setPublishConfirm(true);
            }}
          >
            <Check className="size-4" />
            {isPublished
              ? L("حفظ التعديلات", "Save changes")
              : form.status === "pending_approval"
                ? L("حفظ وإعادة الإرسال", "Save & resubmit")
                : policyApplicable
                  ? L("إرسال للموافقة / نشر", "Submit for approval / publish")
                  : L("نشر الطلب", "Publish request")}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <p>
          {restored && !form.id
            ? L(
                "تم تفعيل الحفظ التلقائي المحلي لهذا النموذج.",
                "Local autosave is active for this form."
              )
            : form.id
              ? L("طلب محفوظ", "Saved request")
              : L("لم يُحفظ النموذج بعد", "Form not saved yet")}
        </p>
        {!form.id && (
          <Button type="button" variant="ghost" size="sm" onClick={startNew}>
            {L(
              "بدء طلب جديد / حذف النسخة المحلية",
              "Start new / delete local copy"
            )}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={publishConfirm}
        onOpenChange={setPublishConfirm}
        pending={action === "publish"}
        title={
          form.status === "pending_approval"
            ? L("إعادة إرسال الطلب", "Resubmit request")
            : L("نشر هذا الطلب؟", "Publish this request?")
        }
        description={L(
          "ستطبق المنصة سياسات الصلاحيات والموافقات قبل النشر.",
          "The platform will apply permissions and approval policies before publishing."
        )}
        confirmLabel={L("تأكيد النشر", "Confirm publish")}
        onConfirm={() => handleSave("publish")}
      >
        <dl className="space-y-2 rounded-lg bg-muted/40 p-3 text-sm">
          <div className="flex justify-between gap-3">
            <dt>{L("الطلب", "Request")}</dt>
            <dd className="font-medium">{form.title}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt>{L("الموعد النهائي", "Deadline")}</dt>
            <dd>
              <span className="num">
                {fmtDateTime(form.quotesDeadline, locale)}
              </span>
            </dd>
          </div>
        </dl>
      </ConfirmDialog>
      <ConfirmDialog
        open={summaryOpen}
        onOpenChange={setSummaryOpen}
        pending={action === "publish"}
        title={L("حفظ تعديلات الطلب", "Save request changes")}
        description={L(
          "ستُنشأ نسخة جديدة وفق قواعد المنصة.",
          "A new version will be created under rules."
        )}
        confirmLabel={L("حفظ التعديلات", "Save changes")}
        onConfirm={() => {
          if (
            changeSummary.trim().length < 3 ||
            changeSummary.trim().length > 500
          ) {
            setSummaryError(
              L(
                "أدخل ملخصاً من 3 إلى 500 حرف.",
                "Enter a summary of 3–500 characters."
              )
            );
            return;
          }
          void handleSave("publish", changeSummary.trim());
        }}
        confirmDisabled={busy}
      >
        <Field
          label={L("ملخص التغييرات", "Change summary")}
          required
          error={summaryError}
          htmlFor="change-summary"
        >
          <Textarea
            id="change-summary"
            value={changeSummary}
            onChange={e => {
              setChangeSummary(e.target.value);
              setSummaryError("");
            }}
            maxLength={500}
            rows={4}
          />
        </Field>
      </ConfirmDialog>
    </div>
  );
}
