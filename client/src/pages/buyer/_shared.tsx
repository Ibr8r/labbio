import type { PaymentPlan } from "@shared/paymentPlan";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  ChevronRight,
  Clock3,
  Eye,
  EyeOff,
  Gavel,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate, toLocalInput } from "@/lib/format";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Money, Num, Tag } from "@/components/app/ui";

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RequestRow = RouterOutputs["request"]["mine"]["items"][number];
export type RequestFull = NonNullable<RouterOutputs["request"]["get"]>;
export type CatalogRow = RouterOutputs["catalog"]["flat"][number];
export type CategoryFull = NonNullable<RouterOutputs["catalog"]["get"]>;
export type CategoryField = CategoryFull["fields"][number];
export type Region = RouterOutputs["catalog"]["regions"][number];
export type Country = RouterOutputs["catalog"]["countries"][number];
export type Compare = RouterOutputs["quote"]["compare"];
export type Offer = Extract<Compare, { sealed: false }>["offers"][number];
export type QuoteDetail = RouterOutputs["quote"]["detail"];
export type ProjectRow = RouterOutputs["project"]["list"]["items"][number];
export type Approval = RouterOutputs["org"]["myApprovals"][number];
export type Award = RouterOutputs["award"]["forRequest"][number];
export type RequestSaveInput =
  inferRouterInputs<AppRouter>["request"]["publish"];
export type RequestItemInput = RequestSaveInput["items"][number];
export type RequestItem = RequestFull["items"][number];
export type BuyerMembership = {
  orgId: string;
  name: string;
  role: string;
  type: string;
};

export const REQUEST_TYPES = [
  "service",
  "recurring",
  "supply",
  "rental",
  "multiphase",
  "tender",
  "rfi",
  "rfq",
  "rfp",
] as const;
export const COMPETITION_MODES = ["rfq", "auction", "sealed"] as const;
export const EDITABLE_STATUSES = [
  "draft",
  "pending_approval",
  "published",
  "closed",
  "no_award",
  "expired",
];
export const DECIMAL_RE = /^\d+(\.\d+)?$/;
export const PERIOD_UNITS = ["day", "week", "month", "year"] as const;
export const EVALUATION_KEYS = [
  "price",
  "timeline",
  "warranty",
  "rating",
  "verification",
] as const;

export function requestFlowFromLocation(location: string): RequestFlow | null {
  const query = location.includes("?")
    ? location.slice(location.indexOf("?") + 1)
    : "";
  const flow = new URLSearchParams(query.split("#", 1)[0]).get("flow");
  return flow === "quick" || flow === "professional" ? flow : null;
}

export function aliasText(
  alias: string,
  L: (ar: string, en: string) => string
) {
  return L(`مقدم خدمة ${alias}`, `Provider ${alias}`);
}
export function periodUnitLabel(
  unit: string | null | undefined,
  L: (ar: string, en: string) => string
) {
  return unit === "day"
    ? L("يوم", "day")
    : unit === "week"
      ? L("أسبوع", "week")
      : unit === "month"
        ? L("شهر", "month")
        : unit === "year"
          ? L("سنة", "year")
          : "—";
}
export function evaluationLabel(
  key: string,
  L: (ar: string, en: string) => string
) {
  return key === "price"
    ? L("السعر", "Price")
    : key === "timeline"
      ? L("الجدول الزمني", "Timeline")
      : key === "warranty"
        ? L("الضمان", "Warranty")
        : key === "rating"
          ? L("التقييم", "Rating")
          : key === "verification"
            ? L("التوثيق", "Verification")
            : key;
}
export function pricingLabel(
  key: string,
  L: (ar: string, en: string) => string
) {
  return key === "hourly"
    ? L("بالساعة", "Hourly")
    : key === "daily"
      ? L("باليوم", "Daily")
      : key === "monthly"
        ? L("بالشهر", "Monthly")
        : key === "unit_price"
          ? L("سعر الوحدة", "Unit price")
          : key === "unit_rental"
            ? L("إيجار الوحدة", "Unit rental")
            : L("سعر مقطوع", "Fixed price");
}

/** Role affordance only. Every procedure enforces the real capability server-side. */
export function canDecide(
  role: string | null | undefined,
  ownRequest: boolean
) {
  if (!role) return ownRequest;
  return ["owner", "manager", "procurement"].includes(role);
}

export function useDebounced<T>(value: T, delay = 400): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function ModeBadge({ mode }: { mode: string }) {
  const { t } = useI18n();
  const Icon =
    mode === "auction" ? Gavel : mode === "sealed" ? LockKeyhole : ShieldCheck;
  return (
    <Tag
      tone={mode === "auction" ? "gold" : mode === "sealed" ? "blue" : "teal"}
    >
      <Icon className="size-3.5" aria-hidden />
      {t(`mode.${mode}`)}
    </Tag>
  );
}
export function VisibilityBadge({ visibility }: { visibility: string }) {
  const { t } = useI18n();
  const Icon = visibility === "public" ? Eye : EyeOff;
  return (
    <Tag>
      <Icon className="size-3.5" aria-hidden />
      {t(`vis.${visibility}`)}
    </Tag>
  );
}

export function useBuyerCatalog() {
  return trpc.catalog.flat.useQuery(undefined, { staleTime: 60_000 });
}

export function CategoryCrumb({
  categoryId,
  categories,
}: {
  categoryId: string | null | undefined;
  categories: CatalogRow[] | undefined;
}) {
  const { bi, t } = useI18n();
  if (!categoryId) return <span>—</span>;
  const byId = new Map((categories ?? []).map(c => [c.id, c]));
  const chain: CatalogRow[] = [];
  let cat = byId.get(categoryId);
  while (cat) {
    chain.unshift(cat);
    cat = cat.parentId ? byId.get(cat.parentId) : undefined;
  }
  if (!chain.length) return <span>—</span>;
  return (
    <nav
      aria-label={bi(chain[chain.length - 1])}
      className="flex flex-wrap items-center gap-1 text-sm"
    >
      <Link
        href="/categories"
        className="text-muted-foreground hover:text-teal"
      >
        {t("nav.categories")}
      </Link>
      {chain.map(c => (
        <span key={c.id} className="flex items-center gap-1">
          <ChevronRight
            className="size-3.5 text-muted-foreground rtl:rotate-180"
            aria-hidden
          />
          <Link href={`/categories/${c.slug}`} className="hover:text-teal">
            {bi(c)}
          </Link>
        </span>
      ))}
    </nav>
  );
}

/** "4.0000" → "4": quantities are stored with four decimals, people read whole numbers */
export function trimQty(q: string | number | null | undefined) {
  const n = Number(q);
  return Number.isFinite(n) ? String(Math.round(n * 10000) / 10000) : String(q ?? "");
}
const COUNT_UNITS = new Set(["pcs", "pc", "piece", "pieces", "unit", "units", "each", "ea", "no", "nos", "وحدة", "قطعة"]);
/** "4.0000 pcs" → "4 وحدات" (counted units get an Arabic word; other units such as m² keep their symbol) */
export function fmtQty(q: string | number | null | undefined, unit: string | null | undefined, L: (ar: string, en: string) => string) {
  const v = trimQty(q);
  const n = Number(q);
  const u = (unit ?? "").trim();
  if (!u || COUNT_UNITS.has(u.toLowerCase())) {
    const word = n === 1 ? L("وحدة", "unit") : n === 2 ? L("وحدتان", "units") : n >= 3 && n <= 10 && Number.isInteger(n) ? L("وحدات", "units") : L("وحدة", "units");
    return <span><Num>{v}</Num> <span className="text-xs text-muted-foreground">{word}</span></span>;
  }
  return <span><Num>{v}</Num> <span className="text-xs text-muted-foreground">{u}</span></span>;
}

export function RequestItemsTable({
  items,
  showAwarded = false,
}: {
  items: RequestItem[];
  showAwarded?: boolean;
}) {
  const { t, L, locale } = useI18n();
  const columns: Column<RequestItem>[] = [
    {
      key: "no",
      header: L("رقم البند", "Item"),
      cell: r => <Num>{r.itemNo}</Num>,
      sortValue: r => r.itemNo,
      csv: r => r.itemNo,
      className: "w-16",
    },
    {
      key: "description",
      header: t("d.description"),
      cell: r => (
        <div className="min-w-44">
          <p className="font-medium">{r.description}</p>
          {r.specs && (
            <p className="mt-1 whitespace-pre-line text-xs text-muted-foreground">
              {r.specs}
            </p>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            <Tag>
              {r.isMandatory
                ? L("إلزامي", "Mandatory")
                : L("اختياري", "Optional")}
            </Tag>
            {r.alternativesAllowed && (
              <Tag tone="teal">{L("بدائل مسموحة", "Alternatives allowed")}</Tag>
            )}
          </div>
        </div>
      ),
      searchValue: r => `${r.description} ${r.specs ?? ""}`,
    },
    {
      key: "quantity",
      header: L("الكمية", "Quantity"),
      cell: r => (
        <span>
          {fmtQty(r.quantity, r.unit, L)}
        </span>
      ),
      sortValue: r => r.quantity,
      searchValue: r => `${r.quantity} ${r.unit ?? ""}`,
    },
    {
      key: "delivery",
      header: L("تاريخ التسليم", "Delivery date"),
      cell: r => fmtDate(r.deliveryDate, locale),
      searchValue: r => fmtDate(r.deliveryDate, locale),
    },
    {
      key: "rental",
      header: L("فترة الإيجار", "Rental period"),
      cell: r =>
        r.rentalPeriodValue != null ? (
          <span>
            <Num>{r.rentalPeriodValue}</Num>{" "}
            {periodUnitLabel(r.rentalPeriodUnit, L)}
          </span>
        ) : (
          "—"
        ),
      searchValue: r =>
        r.rentalPeriodValue != null
          ? `${r.rentalPeriodValue} ${periodUnitLabel(r.rentalPeriodUnit, L)}`
          : "",
      hideOnMobile: true,
    },
  ];
  if (showAwarded)
    columns.push({
      key: "awarded",
      header: L("المُرسّى", "Awarded"),
      // WF-N6: the line's state is derived: awarded, ended without award (with its reason) or still open
      cell: r => <span className="inline-flex flex-wrap items-center gap-1.5"><Num>{trimQty(r.awardedQuantity)}</Num>{r.closedWithoutAwardAt && <span data-testid="item-ended" title={r.closedWithoutAwardReason ?? undefined} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{L("أُنهي دون ترسية", "Ended without award")}</span>}</span>,
      sortValue: r => r.awardedQuantity,
      searchValue: r => r.awardedQuantity,
    });
  return (
    <DataTable
      data={items}
      columns={columns}
      rowKey={r => r.id}
      dense
      bare={items.length <= 5}
      exportName={items.length > 5 ? "request-items" : undefined}
      pageSizeOptions={[10, 25, 50]}
    />
  );
}

export type FormItem = {
  key: string;
  id?: string;
  description: string;
  specs: string;
  quantity: string;
  unit: string;
  deliveryDate: string;
  alternativesAllowed: boolean;
  isMandatory: boolean;
  rentalPeriodValue: string;
  rentalPeriodUnit: string;
};
export type AuctionForm = {
  startAt: string;
  endAt: string;
  decrementType: "amount" | "percent";
  decrementValue: string;
  minBid: string;
  maxBid: string;
  antiSnipeEnabled: boolean;
  antiSnipeWindowSec: string;
  antiSnipeExtendSec: string;
  maxExtensions: string;
  showBestPrice: boolean;
  rulesText: string;
};
export type FormState = {
  id?: string;
  status: string;
  title: string;
  description: string;
  categoryId: string;
  requestType: (typeof REQUEST_TYPES)[number];
  competitionMode: (typeof COMPETITION_MODES)[number];
  currency: string;
  countryCode: string;
  budget: string;
  budgetVisible: boolean;
  emirateCode: string;
  city: string;
  area: string;
  privateLine1: string;
  privateNotes: string;
  executionMode: "onsite" | "remote" | "hybrid";
  urgency: "low" | "normal" | "high";
  startDate: string;
  quotesDeadline: string;
  warrantyMonths: string;
  paymentTerms: string;
  /** agreed payment schedule proposed to providers (null = a single invoice) */
  paymentPlan: PaymentPlan | null;
  siteVisitRequired: boolean;
  visitWindow: string;
  allowPartialAward: boolean;
  visibility: "public" | "invited" | "approved_suppliers";
  invitedUserIds: number[];
  evaluationCriteria: Record<(typeof EVALUATION_KEYS)[number], string>;
  items: FormItem[];
  fieldValues: Record<string, unknown>;
  contact: { name: string; phone: string; email: string };
  buyerOrgId: string;
  attachmentIds: string[];
  auction: AuctionForm;
};
export type RequestFlow = "quick" | "professional";
export type RequestAutosave = {
  version: 1;
  flow: RequestFlow;
  current: number;
  form: Partial<FormState>;
  savedAt: string;
};

export function requestAutosaveKey(
  userId: number | string | undefined,
  categoryId: string,
  orgId: string
) {
  return `labbio.request.autosave.${userId ?? "anonymous"}.${categoryId || "none"}.${orgId || "personal"}`;
}
export function autosaveForm(form: FormState): Partial<FormState> {
  // Never persist private address, contact details, or uploaded-file identifiers in sessionStorage.
  const {
    privateLine1: _line,
    privateNotes: _notes,
    contact: _contact,
    attachmentIds: _attachments,
    ...safe
  } = form;
  return {
    ...safe,
    fieldValues: form.fieldValues,
    items: form.items,
    auction: form.auction,
  };
}
export function restoreAutosave(raw: string | null): RequestAutosave | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as RequestAutosave;
    if (
      value?.version !== 1 ||
      !["quick", "professional"].includes(value.flow) ||
      !value.form ||
      typeof value.current !== "number"
    )
      return null;
    return value;
  } catch {
    return null;
  }
}
export function newItem(): FormItem {
  return {
    key: `new-${Math.random().toString(36).slice(2, 10)}`,
    description: "",
    specs: "",
    quantity: "1",
    unit: "",
    deliveryDate: "",
    alternativesAllowed: false,
    isMandatory: true,
    rentalPeriodValue: "",
    rentalPeriodUnit: "day",
  };
}
export function emptyForm(): FormState {
  return {
    status: "draft",
    title: "",
    description: "",
    categoryId: "",
    requestType: "service",
    competitionMode: "rfq",
    currency: "AED",
    countryCode: "AE",
    budget: "",
    budgetVisible: false,
    emirateCode: "",
    city: "",
    area: "",
    privateLine1: "",
    privateNotes: "",
    executionMode: "onsite",
    urgency: "normal",
    startDate: "",
    quotesDeadline: toLocalInput(new Date(Date.now() + 7 * 86400_000)),
    warrantyMonths: "",
    paymentTerms: "",
    paymentPlan: null,
    siteVisitRequired: false,
    visitWindow: "",
    allowPartialAward: false,
    visibility: "public",
    invitedUserIds: [],
    evaluationCriteria: {
      price: "40",
      timeline: "20",
      warranty: "10",
      rating: "20",
      verification: "10",
    },
    items: [newItem()],
    fieldValues: {},
    contact: { name: "", phone: "", email: "" },
    buyerOrgId: "",
    attachmentIds: [],
    auction: {
      startAt: toLocalInput(new Date(Date.now() + 3600_000)),
      endAt: toLocalInput(new Date(Date.now() + 7 * 86400_000)),
      decrementType: "amount",
      decrementValue: "1",
      minBid: "",
      maxBid: "",
      antiSnipeEnabled: true,
      antiSnipeWindowSec: "120",
      antiSnipeExtendSec: "120",
      maxExtensions: "5",
      showBestPrice: true,
      rulesText: "",
    },
  };
}
export function formFromRequest(r: RequestFull): FormState {
  const pa = (r.privateAddress ?? {}) as { line1?: string; notes?: string };
  const criteria =
    (
      r.evaluationCriteria as {
        criteria?: Array<{ key: string; weight: number }>;
      } | null
    )?.criteria ?? [];
  const f = emptyForm();
  const au = r.auction;
  return {
    ...f,
    id: r.id,
    status: r.status,
    title: r.title,
    description: r.description ?? "",
    categoryId: r.categoryId ?? "",
    requestType: r.requestType as FormState["requestType"],
    competitionMode: r.competitionMode,
    currency: r.currency,
    countryCode: r.currency === "AED" ? "AE" : f.countryCode,
    budget: r.budget ?? "",
    budgetVisible: r.budgetVisible,
    emirateCode: r.emirateCode ?? "",
    city: r.city ?? "",
    area: r.area ?? "",
    privateLine1: pa.line1 ?? "",
    privateNotes: pa.notes ?? "",
    executionMode: r.executionMode,
    urgency: r.urgency,
    startDate: toLocalInput(r.startDate),
    quotesDeadline: toLocalInput(r.quotesDeadline),
    warrantyMonths: r.warrantyMonths?.toString() ?? "",
    paymentTerms: r.paymentTerms ?? "",
    paymentPlan: (r.paymentPlan as PaymentPlan | null) ?? null,
    siteVisitRequired: r.siteVisitRequired,
    visitWindow: r.visitWindow ?? "",
    allowPartialAward: r.allowPartialAward,
    visibility: r.visibility,
    invitedUserIds: r.invitedUserIds ?? [],
    buyerOrgId: r.buyerOrgId ?? "",
    evaluationCriteria: { ...f.evaluationCriteria },
    fieldValues: Object.fromEntries(
      r.fieldValues.map(v => [v.fieldId, v.value])
    ),
    contact: {
      name: r.contactName ?? "",
      phone: r.contactPhone ?? "",
      email: r.contactEmail ?? "",
    },
    attachmentIds: r.attachments.map(a => a.id),
    items: r.items.length
      ? r.items.map(it => ({
          key: it.id,
          id: it.id,
          description: it.description,
          specs: it.specs ?? "",
          quantity: it.quantity,
          unit: it.unit ?? "",
          deliveryDate: toLocalInput(it.deliveryDate),
          alternativesAllowed: it.alternativesAllowed,
          isMandatory: it.isMandatory,
          rentalPeriodValue: it.rentalPeriodValue?.toString() ?? "",
          rentalPeriodUnit: it.rentalPeriodUnit ?? "day",
        }))
      : [newItem()],
    auction: au
      ? {
          startAt: toLocalInput(au.startAt),
          endAt: toLocalInput(au.endAt),
          decrementType: au.decrementType,
          decrementValue: au.decrementValue,
          minBid: au.minBid ?? "",
          maxBid: au.maxBid ?? "",
          antiSnipeEnabled: au.antiSnipeEnabled,
          antiSnipeWindowSec: String(au.antiSnipeWindowSec),
          antiSnipeExtendSec: String(au.antiSnipeExtendSec),
          maxExtensions: String(au.maxExtensions),
          showBestPrice: au.showBestPrice,
          rulesText: au.rulesText ?? "",
        }
      : f.auction,
  };
}

export function AuctionRules({
  auction,
}: {
  auction: NonNullable<RequestFull["auction"]>;
}) {
  const { L, locale } = useI18n();
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <dt className="text-muted-foreground">
          {L("البدء / النهاية", "Start / end")}
        </dt>
        <dd className="mt-1">
          {fmtDate(auction.startAt, locale)}
          <br />
          {fmtDate(auction.endAt, locale)}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {L("الحد الأدنى للتحسين", "Minimum decrement")}
        </dt>
        <dd className="mt-1">
          {auction.decrementType === "amount" ? (
            <Money value={auction.decrementValue} currency={auction.currency} />
          ) : (
            <Num>{auction.decrementValue}%</Num>
          )}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {L("حدود المزايدة", "Bid limits")}
        </dt>
        <dd className="mt-1">
          {auction.minBid ? (
            <Money value={auction.minBid} currency={auction.currency} />
          ) : (
            L("بدون حد أدنى", "No minimum")
          )}{" "}
          ·{" "}
          {auction.maxBid ? (
            <Money value={auction.maxBid} currency={auction.currency} />
          ) : (
            L("بدون حد أقصى", "No maximum")
          )}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {L("التمديد التلقائي", "Automatic extension")}
        </dt>
        <dd className="mt-1">
          {auction.antiSnipeEnabled ? (
            <span>
              {L("قبل الإغلاق", "Before close")}:{" "}
              <Num>{auction.antiSnipeWindowSec}</Num> {L("ث", "sec")} ·{" "}
              <Num>{auction.antiSnipeExtendSec}</Num> {L("ث", "sec")} ·{" "}
              <Num>{auction.maxExtensions}</Num>
            </span>
          ) : (
            L("معطل", "Disabled")
          )}
        </dd>
      </div>
      <div className="sm:col-span-2">
        <dt className="text-muted-foreground">
          {L("عرض أفضل سعر للمزودين", "Show best price to providers")}
        </dt>
        <dd className="mt-1">
          {auction.showBestPrice
            ? L("مفعّل وفق قواعد المزاد", "Enabled under the auction rules")
            : L("مخفٍ", "Hidden")}
        </dd>
      </div>
      {auction.rulesText && (
        <div className="sm:col-span-2 lg:col-span-4">
          <dt className="text-muted-foreground">
            {L("تعليمات المزاد", "Auction instructions")}
          </dt>
          <dd className="mt-1 whitespace-pre-line">{auction.rulesText}</dd>
        </div>
      )}
    </dl>
  );
}

export function InfoPair({
  label,
  children,
  icon,
}: {
  label: ReactNode;
  children: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="surface p-4">
      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {icon}
        {label}
      </p>
      <div className="mt-2 text-sm font-semibold text-foreground">
        {children}
      </div>
    </div>
  );
}

export function SelectionCard({
  active,
  title,
  description,
  onClick,
  disabled,
  note,
}: {
  active: boolean;
  title: string;
  description: string;
  onClick: () => void;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={note}
      className={`rounded-xl border p-4 text-start transition-colors ${active ? "border-teal bg-teal/5 ring-1 ring-teal" : "border-border bg-card hover:border-teal/60"} disabled:cursor-not-allowed disabled:opacity-50`}
    >
      <p className="flex items-center gap-2 font-semibold">
        <Clock3 className="size-4 text-teal" aria-hidden />
        {title}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      {note && <p className="mt-2 text-xs text-muted-foreground">{note}</p>}
    </button>
  );
}
