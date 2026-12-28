/**
 * /request — the smart request flow: understand → only the missing questions → review → sign in (if needed) → publish.
 *
 * Works for guests until the moment something must be stored on the server. The draft (text, choices, files, voice
 * note) stays on this device (lib/guestDraft.ts); after sign-in the person comes back to the same draft. Saving and
 * publishing go through the existing request.saveDraft / request.publish with the draft's clientRef, so retries and
 * double clicks never create a second request. Publishing always needs an explicit confirmation.
 */
import { SitePicker } from "@/pages/buyer/Sites";
import { REQUEST_KINDS, REQUEST_KIND_INFO, REQUEST_TYPE_INFO, typeForKind, type RequestKind } from "@shared/requestTypes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { toast } from "sonner";
import { Siren, ArrowLeft, ArrowRight, Building2, User, Star, Users, CalendarDays, Check, ChevronDown, ClipboardList, EyeOff, FileSpreadsheet, HelpCircle, Lock, MapPin, Package, Pencil, Search, ShieldCheck, Sparkles, Tag as TagIcon, Trash2, Wallet, Wrench } from "lucide-react";
import { useI18n } from "@/i18n";
import { findPlace } from "@shared/places";
import { trpc } from "@/lib/trpc";
import { DemoBadge, IndicativeNote, NotEnoughData, SERIES_TEXT, SourceLine, bandText, basisText, money, type SeriesKey } from "@/components/market/MarketUi";
import { cn } from "@/lib/utils";
import { errMsg } from "@/lib/format";
import { uploadFiles } from "@/lib/upload";
import { useIsMobile } from "@/hooks/useMobile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Note, Spinner } from "@/components/app/ui";
import { roleLabel } from "@/pages/company/_shared";
import { SIGN_IN_TO_CONTINUE_REQUEST, newRequestHref } from "@/lib/requestLinks";
import { DraftFileList, SmartRequestBox } from "@/components/smart/SmartRequestBox";
import { QUICK_START_CARDS, RequestTypeCards, START_CARD_EFFECT, StartShortcuts, startCardTitle } from "@/components/smart/RequestTypeCards";
import { DRAFT_TTL_DAYS, clearDraft, deleteBlob, emptyDraft, getBlob, loadDraft, putBlob, saveDraft, type SmartDraft, type SmartKind, type StartCard } from "@/lib/guestDraft";
import { useDebounced } from "@/pages/buyer/_shared";
import { CategoryBrowser, type PickedCategory } from "@/components/app/CategoryBrowser";

type Understood = NonNullable<ReturnType<typeof trpc.intake.understand.useMutation>["data"]>;
type Question = Understood["questions"][number];
type Emirate = { code: string; ar: string; en: string };

import { ORG_ROLES_THAT_REQUEST } from "@/lib/orgRoles";
const ORG_ROLES_THAT_PUBLISH = ["owner", "manager", "procurement"];
const UNIT_LABEL: Record<string, [string, string]> = { pcs: ["قطعة", "pcs"], m2: ["م²", "m²"], m3: ["م³", "m³"], m: ["متر", "m"], ton: ["طن", "ton"], kg: ["كغ", "kg"], lot: ["بند", "lot"] };
const todayPlus = (days: number) => new Date(Date.now() + 4 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

/* ---------------------------------------------------------------- payload */

/** Lines added to the description from the answers, so providers read them; nothing invented. */
function answerLines(d: SmartDraft, L: (ar: string, en: string) => string): string[] {
  const out: string[] = [];
  const m = d.answers.materials;
  if (m === "provider") out.push(L("المواد: يوفّرها مقدم الخدمة", "Materials: supplied by the provider"));
  if (m === "me") out.push(L("المواد: يوفّرها العميل", "Materials: supplied by the customer"));
  if (d.area) out.push(L(`المساحة التقريبية: ${d.area} م²`, `Approximate area: ${d.area} m²`));
  if (d.specs) out.push(L(`المواصفات: ${d.specs}`, `Specifications: ${d.specs}`));
  const freq: Record<string, [string, string]> = { weekly: ["أسبوعياً", "weekly"], monthly: ["شهرياً", "monthly"], quarterly: ["كل 3 أشهر", "every 3 months"], yearly: ["مرة بالسنة", "once a year"] };
  const term: Record<string, [string, string]> = { "6m": ["6 أشهر", "6 months"], "1y": ["سنة", "1 year"], "2y": ["سنتان", "2 years"] };
  if (d.requestType === "recurring" && freq[d.answers.frequency]) out.push(L(`التكرار: ${freq[d.answers.frequency][0]}`, `Frequency: ${freq[d.answers.frequency][1]}`));
  if (d.requestType === "recurring" && term[d.answers.term]) out.push(L(`مدة العقد: ${term[d.answers.term][0]}`, `Contract term: ${term[d.answers.term][1]}`));
  return out;
}

export function descriptionOf(d: SmartDraft, L: (ar: string, en: string) => string) {
  return [d.text.trim(), ...answerLines(d, L)].filter(Boolean).join("\n");
}

function missingFor(d: SmartDraft, L: (ar: string, en: string) => string): Array<{ key: string; label: string }> {
  const out: Array<{ key: string; label: string }> = [];
  if (!d.categoryId) out.push({ key: "category", label: L("اختر التصنيف الأقرب لطلبك", "Choose the closest category") });
  if (!d.emirateCode) out.push({ key: "emirate", label: L("حدّد الإمارة", "Choose the emirate") });
  if (d.title.trim().length < 5) out.push({ key: "title", label: L("عنوان الطلب قصير جداً (5 أحرف على الأقل)", "The title is too short (at least 5 characters)") });
  if (descriptionOf(d, L).length < 20) out.push({ key: "description", label: L("أضف تفاصيل أكثر في الوصف (20 حرفاً على الأقل)", "Add a little more detail to the description (at least 20 characters)") });
  if (d.requestType === "supply" && !(Number(d.quantity) > 0) && !d.items.length) out.push({ key: "quantity", label: L("حدّد الكمية المطلوبة", "Enter the quantity") });
  return out;
}

/** «طلب عاجل»: offers within 2, 4 or 6 hours, sent at once to the available providers in the emirate. */
function UrgentRow({ hours, emirate, onChange }: { hours: number; emirate: boolean; onChange: (h: number) => void }) {
  const { L } = useI18n();
  return <div className={cn("rounded-xl border p-3 sm:p-4", hours ? "border-red-300 bg-red-50/60 dark:border-red-400/40 dark:bg-red-400/10" : "border-border")} data-testid="urgent-row">
    <label className="flex items-start gap-2 text-sm font-semibold"><input type="checkbox" className="mt-0.5 size-4" checked={!!hours} onChange={(e) => onChange(e.target.checked ? 4 : 0)} data-testid="urgent-toggle" /><span><Siren className="me-1 inline size-4 text-red-600" aria-hidden />{L("طلب عاجل (طوارئ)", "Urgent request (emergency)")}<span className="mt-0.5 block text-xs font-normal text-muted-foreground">{L("مثل تسرّب ماء أو عطل مكيف في الصيف: يصل فوراً للمزوّدين المتاحين في إمارتك وتصلك العروض خلال ساعات.", "Such as a water leak or a broken AC in summer: it reaches the available providers in your emirate at once and offers come within hours.")}</span></span></label>
    {!!hours && <div className="mt-2 flex flex-wrap items-center gap-2 ps-6 text-sm">{L("استقبال العروض خلال", "Receive offers within")}
      {[2, 4, 6].map((h) => <button key={h} type="button" onClick={() => onChange(h)} className={cn("h-9 rounded-full border px-3 text-sm", hours === h ? "border-red-600 bg-red-600 text-white" : "border-input bg-card")} data-testid={`urgent-${h}`}>{L(`${h} ساعات`, `${h} hours`)}</button>)}
      {!emirate && <p className="w-full text-xs text-amber-700 dark:text-amber-400">{L("اختر الإمارة: الطلب العاجل يُرسل لمزوّدي الإمارة فقط.", "Choose the emirate: an urgent request goes to that emirate's providers.")}</p>}
    </div>}
  </div>;
}

/** An urgent request is a personal or company service request open to all matching providers, with ordinary offers. */
/** «مع الجيران»: a personal service with one line, open to all matching providers. */
export function canBeGroup(d: SmartDraft) {
  return !d.buyerOrgId && (d.requestType === "service" || d.requestType === "recurring") && !d.invite && d.items.length <= 1;
}
const groupOf = (d: SmartDraft) => (d.how === "group" && d.group && canBeGroup(d) ? d.group : null);

export function canBeUrgent(d: SmartDraft) {
  return (d.requestType === "service" || d.requestType === "recurring") && !d.invite?.userIds.length && !d.tender && d.competitionMode !== "sealed" && !d.items.length;
}

function buildPayload(d: SmartDraft, L: (ar: string, en: string) => string, attachmentIds: string[], publishing = false) {
  const invited = publishing && d.invite?.userIds.length ? [...new Set(d.invite.userIds)] : [];
  const deadlineDays = Number(d.answers.deadlineDays || 7);
  const emergency = canBeUrgent(d) && !!d.emergencyHours;
  const unit = d.unit || (d.requestType === "service" || d.requestType === "recurring" ? "lot" : "pcs");
  const items = d.items.length
    ? d.items.map((it, i) => ({ description: it.description.slice(0, 1000), specs: it.specs || undefined, quantity: it.quantity, unit: it.unit || undefined, alternativesAllowed: false, isMandatory: true, sortOrder: i }))
    : [{
        description: d.title.trim().slice(0, 1000),
        specs: d.specs || undefined,
        quantity: Number(d.quantity) > 0 ? String(d.quantity) : "1",
        unit,
        alternativesAllowed: false,
        isMandatory: true,
        sortOrder: 0,
        ...(d.requestType === "rental" && d.rentalPeriod ? { rentalPeriodValue: d.rentalPeriod.value, rentalPeriodUnit: d.rentalPeriod.unit } : {}),
      }];
  return {
    clientRef: d.clientRef,
    title: d.title.trim().slice(0, 300),
    description: descriptionOf(d, L).slice(0, 8000),
    categoryId: d.categoryId!,
    requestType: d.requestType,
    ...(d.requestKind && typeForKind(d.requestKind) === d.requestType ? { requestKind: d.requestKind } : {}),
    competitionMode: d.buyerOrgId ? d.competitionMode : ("rfq" as const),
    currency: "AED",
    budget: Number(d.budget) > 0 ? String(d.budget) : undefined,
    budgetVisible: Number(d.budget) > 0 ? d.budgetVisible : false,
    emirateCode: d.emirateCode || undefined,
    city: d.city || undefined,
    executionMode: "onsite" as const,
    urgency: d.urgent || emergency ? ("high" as const) : ("normal" as const),
    emergency,
    startDate: d.startDate ? new Date(`${d.startDate}T09:00:00+04:00`) : undefined,
    quotesDeadline: new Date(Date.now() + (emergency ? d.emergencyHours! * 3_600_000 : deadlineDays * 86_400_000)),
    // a saved site (personal requests only): the server fills the place and the private address from it
    siteId: !d.buyerOrgId && d.siteId ? d.siteId : null,
    warrantyMonths: d.warrantyMonths !== "" && Number.isFinite(Number(d.warrantyMonths)) ? Number(d.warrantyMonths) : undefined,
    siteVisitRequired: false,
    allowPartialAward: d.items.length > 1,
    visibility: invited.length ? ("invited" as const) : ("public" as const),
    buyerOrgId: d.buyerOrgId ? d.buyerOrgId : undefined,
    // inside the company (never sent for a personal request); an empty choice clears it
    ...(d.buyerOrgId ? { branchId: d.branchId || undefined, costCenterId: d.costCenterId || undefined, internalRef: d.internalRef?.trim() || undefined } : {}),
    items,
    fieldValues: Object.entries(d.fieldValues).filter(([, v]) => v !== "" && v !== "unknown").map(([fieldId, value]) => ({ fieldId, value })),
    invitedUserIds: invited,
    attachmentIds,
  };
}

/* ---------------------------------------------------------------- pieces */

function Steps({ step, company, tender }: { step: SmartDraft["step"]; company?: boolean; tender?: boolean }) {
  const { L } = useI18n();
  // a company purchase: type → describe → company details → who offers → review (a tender sets who offers in its own settings)
  const order: Array<[SmartDraft["step"], string]> = company
    ? [["write", L("النوع", "Type")], ["understand", L("الوصف", "Describe")], ["company", L("تفاصيل الشركة", "Company details")], ...(tender ? [] : [["audience", L("من يقدّم", "Who offers")] as [SmartDraft["step"], string]]), ["review", L("المراجعة", "Review")]]
    : [["understand", L("فهم الطلب", "Understand")], ["questions", L("أسئلة سريعة", "Quick questions")], ["review", L("مراجعة ونشر", "Review & publish")]];
  const at = Math.max(0, order.findIndex(([k]) => k === (company && step === "questions" ? "understand" : step)));
  return (
    <ol className="mb-6 flex items-center gap-2 text-xs sm:text-sm" aria-label={L("خطوات الطلب", "Request steps")}>
      {order.map(([k, label], i) => (
        <li key={k} className={cn("flex min-w-0 items-center gap-2", order.length > 3 && i !== at ? "flex-none sm:flex-1" : "flex-1")} aria-current={i === at ? "step" : undefined}>
          <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold", i < at ? "bg-teal text-white" : i === at ? "bg-navy text-white dark:bg-teal" : "bg-muted text-muted-foreground")}>{i < at ? <Check className="size-3.5" aria-hidden /> : i + 1}</span>
          <span className={cn("truncate", i === at ? "font-semibold text-foreground" : "text-muted-foreground", order.length > 3 && i !== at && "hidden sm:inline")}>{label}</span>{order.length > 3 && i !== at && <span className="sr-only sm:hidden">{label}</span>}
          {i < order.length - 1 && <span className="hidden h-px flex-1 bg-border sm:block" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function Chip({ active, onClick, children, className }: { active?: boolean; onClick: () => void; children: React.ReactNode; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition-colors", active ? "border-teal bg-teal text-white" : "border-border bg-card text-foreground hover:border-teal/60 hover:bg-accent", className)}>
      {active && <Check className="size-3.5" aria-hidden />}{children}
    </button>
  );
}

/** Choosing the category when none of the suggestions fit: groups → sections → subcategories → specialties, or search. */
function CategoryPicker({ onPick }: { onPick: (c: PickedCategory) => void }) {
  return <CategoryBrowser className="mt-3" onPick={onPick} autoFocus />;
}

function QuestionField({ q, d, update, emirates }: { q: Question; d: SmartDraft; update: (p: Partial<SmartDraft>) => void; emirates: Emirate[] }) {
  const { L, bi } = useI18n();
  const answer = (v: string) => update({ answers: { ...d.answers, [q.key]: v } });
  const unknown = d.answers[q.key] === "unknown";
  const setForm = (value: string) => {
    const t = q.target;
    if (t.kind === "field") { update({ fieldValues: { ...d.fieldValues, [t.fieldId]: q.type === "number" ? Number(value) : value }, answers: { ...d.answers, [q.key]: value } }); return; }
    if (t.field === "emirateCode") update({ emirateCode: value, answers: { ...d.answers, [q.key]: value } });
    else if (t.field === "quantity") update({ quantity: value, unit: d.unit || (q.unit ?? "pcs"), answers: { ...d.answers, [q.key]: value } });
    else if (t.field === "area") update({ area: value, answers: { ...d.answers, [q.key]: value } });
    else if (t.field === "specs") update({ specs: value, answers: { ...d.answers, [q.key]: value } });
    else if (t.field === "warrantyMonths") update({ warrantyMonths: value, answers: { ...d.answers, [q.key]: value } });
    else if (t.field === "startDate") {
      const map: Record<string, string> = { today: todayPlus(0), week: todayPlus(7), month: todayPlus(30), flexible: "" };
      update({ startDate: map[value] ?? "", urgent: value === "today", answers: { ...d.answers, [q.key]: value } });
    } else answer(value);
  };
  const current = q.target.kind === "field" ? String(d.fieldValues[q.target.fieldId] ?? d.answers[q.key] ?? q.prefill ?? "") : d.answers[q.key] ?? (q.target.field === "emirateCode" ? d.emirateCode : q.target.field === "quantity" ? d.quantity : q.target.field === "area" ? d.area : q.target.field === "specs" ? d.specs : "");
  const id = `q-${q.key.replace(/[^a-z0-9]/gi, "-")}`;
  return (
    <fieldset className="space-y-2.5">
      <legend id={`${id}-l`} className="text-sm font-semibold text-foreground">{bi(q)}{q.required && <span className="text-destructive"> *</span>}{q.recommended && <span className="ms-2 rounded-full bg-teal/10 px-2 py-0.5 text-[11px] font-medium text-teal-700 dark:text-teal-300">{L("مستحسن", "Recommended")}</span>}</legend>
      {q.type === "emirate" && <div className="flex flex-wrap gap-2">{emirates.map((e) => <Chip key={e.code} active={d.emirateCode === e.code} onClick={() => setForm(e.code)}>{bi(e)}</Chip>)}</div>}
      {q.type === "chips" && <div className="flex flex-wrap gap-2">{q.options?.map((o) => <Chip key={o.value} active={current === o.value} onClick={() => setForm(o.value)}>{bi(o)}</Chip>)}</div>}
      {q.type === "boolean" && <div className="flex flex-wrap gap-2"><Chip active={current === "true"} onClick={() => setForm("true")}>{L("نعم", "Yes")}</Chip><Chip active={current === "false"} onClick={() => setForm("false")}>{L("لا", "No")}</Chip></div>}
      {(q.type === "number" || q.type === "text") && (
        <div className="flex items-center gap-2">
          <Input id={id} aria-labelledby={`${id}-l`} inputMode={q.type === "number" ? "decimal" : undefined} type={q.type === "number" ? "number" : "text"} min={q.type === "number" ? 0 : undefined} value={unknown ? "" : current} onChange={(e) => setForm(e.target.value)} className="h-11 max-w-xs" dir="auto" maxLength={q.type === "text" ? 400 : undefined} />
          {q.unit && <span className="text-sm text-muted-foreground">{L(UNIT_LABEL[q.unit]?.[0] ?? q.unit, UNIT_LABEL[q.unit]?.[1] ?? q.unit)}</span>}
        </div>
      )}
      {q.allowUnknown && (
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={() => answer("unknown")} aria-pressed={unknown} className={cn("rounded-full px-3 py-1.5", unknown ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted")}>{L("لا أعرف", "I don't know")}</button>
          <button type="button" onClick={() => answer("skip")} className="rounded-full px-3 py-1.5 text-muted-foreground hover:bg-muted">{L("تخطي", "Skip")}</button>
        </div>
      )}
    </fieldset>
  );
}

/* ---------------------------------------------------------------- page */

export default function SmartRequest() {
  const { L, bi, locale, t } = useI18n();
  const [, navigate] = useLocation();
  const search = useSearch();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  // ?org=<id> comes from a company workspace: the request is company procurement in that company's name
  const orgParam = /^[0-9A-Z]{26}$/.test(params.get("org") ?? "") ? params.get("org")! : null;
  // «New tender» from a company: the request is saved as a draft and continues to the tender settings
  const tenderMode = Boolean(orgParam && params.get("tender") === "1");
  const kindParam = (orgParam ? "procurement" : ["service", "supply", "procurement"].includes(params.get("kind") ?? "") ? params.get("kind") : null) as SmartKind | null;
  const resume = params.get("resume") === "1";
  // ?cat=<id> from a category page: that category is chosen from the start; ?invite=favorites: invite-only to favourite providers
  const catParam = /^[0-9A-Za-z_-]{1,26}$/.test(params.get("cat") ?? "") ? params.get("cat")! : null;
  // from a service page in one emirate: the request starts in that emirate (the person can change it)
  const emirateParam = findPlace(params.get("emirate"))?.code ?? null;
  const inviteParam = params.get("invite") === "favorites";
  // ?for=me comes from the personal workspace: a personal request, nothing to ask
  const forMe = !orgParam && params.get("for") === "me";
  const isMobile = useIsMobile();
  const me = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const boot = trpc.me.bootstrap.useQuery(undefined, { enabled: !!me.data, retry: false });
  const caps = trpc.intake.capabilities.useQuery(undefined, { staleTime: 300_000 });
  const favorites = trpc.favorites.list.useQuery(undefined, { enabled: !!me.data, retry: 1, staleTime: 60_000 });
  const emirates = caps.data?.emirates ?? [];
  const utils = trpc.useUtils();

  // text typed in a dashboard's quick box starts a fresh draft with it (an unfinished draft is never overwritten)
  const textParam = (params.get("text") ?? "").trim().slice(0, 2000);
  const [d, setD] = useState<SmartDraft | null>(() => {
    const saved = loadDraft();
    const x = textParam && (!saved || (saved.step === "write" && !saved.text.trim())) ? { ...(saved ?? emptyDraft(kindParam)), text: textParam } : saved;
    // the writing box reads the saved draft, so the quick-box text is saved before it renders
    if (x && x !== saved) saveDraft(x);
    if (forMe && (!x || x.step === "write")) return { ...(x ?? emptyDraft(kindParam)), buyerOrgId: "", tender: false, decided: true };
    if (kindParam && (!x || x.step === "write")) return { ...(x ?? emptyDraft(kindParam)), kind: kindParam, requestType: kindParam === "supply" ? "supply" : (x?.requestType ?? "service"), buyerOrgId: orgParam ?? x?.buyerOrgId ?? "", decided: Boolean(orgParam) || x?.decided, ...(tenderMode ? { tender: true } : {}) };
    return x;
  });
  // company purchase: the company's branches, cost centers and what its approval policy will ask for
  const qOrg = d?.buyerOrgId || "";
  const companyQ = { enabled: !!me.data && !!qOrg, retry: 1, staleTime: 60_000 };
  const branchesQ = trpc.org.branches.useQuery({ orgId: qOrg }, companyQ);
  const costCentersQ = trpc.org.costCenters.useQuery({ orgId: qOrg }, companyQ);
  const budgetKey = d && /^\d{1,14}(\.\d{1,4})?$/.test(d.budget) && Number(d.budget) > 0 ? d.budget : null;
  const approvalQ = trpc.request.approvalPreview.useQuery({ orgId: qOrg, budget: budgetKey }, companyQ);
  const update = useCallback((patch: Partial<SmartDraft>) => setD((cur) => { if (!cur) return cur; const next = { ...cur, ...patch }; saveDraft(next); return next; }), []);
  const [understood, setUnderstood] = useState<Understood | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [editTitle, setEditTitle] = useState(false);
  const [busy, setBusy] = useState<null | "save" | "publish" | "professional" | "tender" | "group">(null);
  // the company flow starts by choosing what kind of purchase this is
  const [showChooser, setShowChooser] = useState(false);
  const [firstType, setFirstType] = useState<"single" | "items" | "tender">(tenderMode ? "tender" : "single");
  // step 1: the type card. A link that already says what it is (tender, supply, favourites, a category or text) skips the cards
  const [startCard, setStartCard] = useState<StartCard | null>(() => tenderMode ? "tender" : inviteParam ? "favorites" : !orgParam && params.get("kind") === "supply" ? "supply" : !orgParam && (QUICK_START_CARDS as readonly string[]).includes(params.get("card") ?? "") ? params.get("card") as StartCard : null);
  const [boq, setBoq] = useState<{ key: string; items: Array<{ description: string; quantity: string; unit: string; specs: string; keep: boolean }>; errors: string[] } | null>(null);
  const resumed = useRef(false);

  // a company in the draft that this account cannot request for (left the company, or a hand-edited link) is dropped
  useEffect(() => {
    if (!d?.buyerOrgId || !boot.data) return;
    const ok = boot.data.memberships.some((m) => m.orgId === d.buyerOrgId && m.type === "buyer_company" && ORG_ROLES_THAT_REQUEST.includes(m.role));
    if (!ok) update({ buyerOrgId: "" });
  }, [boot.data, d?.buyerOrgId, update]);
  /** one save/publish at a time: a second click while one runs does nothing (no second upload, no second publish) */
  const inflight = useRef(false);

  const understand = trpc.intake.understand.useMutation();
  const saveDraftM = trpc.request.saveDraft.useMutation();
  const publishM = trpc.request.publish.useMutation();
  const parseBoq = trpc.request.parseBoq.useMutation();
  const groupOpen = trpc.groupRequest.open.useMutation();

  // understand the text (again when the category changes, to get that category's questions)
  const runUnderstand = useCallback(async (draft: SmartDraft, categoryId?: string | null) => {
    try {
      const r = await understand.mutateAsync({ text: draft.text, locale, kind: draft.kind ?? undefined, categoryId: categoryId ?? draft.categoryId ?? undefined });
      setUnderstood(r);
      if (!draft.title) {
        const q = r.facts.quantities[0];
        update({
          title: r.facts.title,
          categoryId: r.categoryId,
          candidates: r.candidates.map((c) => ({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, path: c.path, breadcrumb: c.breadcrumb })),
          requestType: draft.typeChosen ? draft.requestType : draft.kind === "supply" && r.facts.requestType === "service" ? "supply" : r.facts.requestType,
          emirateCode: draft.emirateCode || r.facts.emirateCode || "",
          city: draft.city || r.facts.city || "",
          quantity: q ? String(q.qty) : "",
          unit: q ? q.unit : "",
          startDate: r.facts.timing?.date ?? "",
          urgent: r.facts.urgent || r.facts.timing?.urgency === "high",
          budget: r.facts.budget ? String(r.facts.budget.amount) : "",
          rentalPeriod: r.facts.duration ? { value: r.facts.duration.value, unit: r.facts.duration.unit } : null,
        });
      } else {
        update({ candidates: r.candidates.map((c) => ({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, path: c.path, breadcrumb: c.breadcrumb })), categoryId: categoryId ?? draft.categoryId ?? r.categoryId });
      }
    } catch (e) {
      // understanding never blocks: the person picks the category and fills the rest by hand
      toast.error(L("تعذّر تحليل الطلب تلقائياً. اختر التصنيف وأكمل يدوياً.", "Automatic reading failed. Pick the category and continue by hand."));
      if (!draft.title) update({ title: draft.text.split("\n")[0].slice(0, 90) });
      console.warn(errMsg(e));
    }
  }, [understand, locale, update, L]);

  // a category field the text already answers (e.g. the quantity) starts filled in, and counts as answered
  useEffect(() => {
    if (!understood || !d) return;
    const add: Record<string, string | number | boolean> = {};
    for (const q of understood.questions) if (q.target.kind === "field" && q.prefill != null && d.fieldValues[q.target.fieldId] === undefined) add[q.target.fieldId] = q.prefill;
    if (Object.keys(add).length) update({ fieldValues: { ...d.fieldValues, ...add } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [understood]);

  // a visitor who wrote the request signs in (or creates an account) before going on; the draft stays on this device
  const mustSignIn = !me.isLoading && !me.data && !!d && d.step !== "write";
  useEffect(() => {
    if (mustSignIn) navigate(SIGN_IN_TO_CONTINUE_REQUEST, { replace: true });
  }, [mustSignIn, navigate]);

  useEffect(() => {
    if (!me.data) return;
    if (d && d.step !== "write" && !understood && !understand.isPending && d.text.trim().length >= 3) void runUnderstand(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.step, !!me.data]);

  /* ---- server actions (signed in) */
  async function persist(action: "save" | "publish" | "professional" | "tender" | "group") {
    if (!d) return;
    const missing = missingFor(d, L);
    if (missing.length) { toast.error(missing[0].label); update({ step: "review" }); return; }
    if (!me.data) {
      update({ pendingAction: action, step: "review" });
      navigate(SIGN_IN_TO_CONTINUE_REQUEST);
      return;
    }
    if (inflight.current) return;
    inflight.current = true;
    setBusy(action);
    try {
      // 1) the request exists as a draft (same clientRef → same request, however often this runs)
      let draft = d;
      const first = await saveDraftM.mutateAsync(buildPayload(draft, L, Object.values(draft.uploadedIds)) as never);
      if (first.status !== "draft") {
        await clearDraft(draft);
        toast.success(L("هذا الطلب منشور بالفعل.", "This request is already published."));
        navigate(`/app/requests/${first.id}`);
        return;
      }
      draft = { ...draft, requestId: first.id };
      // 2) files that are still only on this device
      const pending = draft.files.filter((f) => !draft.uploadedIds[f.key]);
      for (let i = 0; i < pending.length; i += 5) {
        const batch = pending.slice(i, i + 5);
        const blobs = await Promise.all(batch.map(async (f) => { const b = await getBlob(f.key); return b ? new File([b], f.name, { type: f.type || b.type }) : null; }));
        const files = blobs.filter((x): x is File => !!x);
        if (!files.length) continue;
        const up = await uploadFiles(files, { context: "request", requestId: first.id });
        const ids = { ...draft.uploadedIds };
        batch.forEach((f, j) => { if (up[j]) ids[f.key] = up[j].id; });
        draft = { ...draft, uploadedIds: ids };
        saveDraft(draft);
        setD(draft);
      }
      const attachmentIds = Object.values(draft.uploadedIds);
      // with neighbours: the group opens on the draft, then the request is published at once; neighbours keep joining until offers close
      if (action === "group" && draft.group) await groupOpen.mutateAsync({ requestId: first.id, units: draft.group.units });
      if (action === "publish" || action === "group") {
        const r = await publishM.mutateAsync(buildPayload(draft, L, attachmentIds, true) as never) as { id: string; status: string; needsApproval?: boolean };
        await clearDraft(draft);
        setD(null);
        void utils.request.invalidate();
        if (action === "group") { toast.success(L("نُشر طلبك الجماعي. شارك الرابط مع جيرانك؛ يمكنهم الانضمام حتى إغلاق العروض.", "Your group request is published. Share the link with your neighbours; they can join until offers close.")); navigate(`/app/requests/${r.id}?group=1`); return; }
        toast.success(r.status === "pending_approval" ? L("أُرسل الطلب لموافقة شركتك قبل النشر.", "Sent to your company for approval before publishing.") : L("نُشر طلبك. سنخبرك عند وصول العروض.", "Your request is published. We'll let you know when offers arrive."));
        navigate(`/app/requests/${r.id}`);
        return;
      }
      if (pending.length) await saveDraftM.mutateAsync(buildPayload(draft, L, attachmentIds) as never);
      await clearDraft(draft);
      setD(null);
      void utils.request.invalidate();
      if (action === "professional") navigate(`/app/requests/${first.id}/edit?flow=professional${draft.how === "auction" ? "&mode=auction" : ""}`);
      else if (action === "tender") { toast.success(L("حُفظ المشروع كمسودة. اختر الآن إعدادات المناقصة.", "The project is saved as a draft. Now choose the tender settings.")); navigate(`/app/requests/${first.id}?tab=tender`); }
      else { toast.success(L("حُفظت المسودة في طلباتك.", "Saved as a draft in your requests.")); navigate(`/app/requests/${first.id}`); }
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      inflight.current = false;
      setBusy(null);
    }
  }

  // back from sign-in: the same draft; save / continue run by themselves, publishing still waits for a click
  useEffect(() => {
    if (!resume || resumed.current || !d || me.isLoading) return;
    if (!me.data || !boot.data) return;
    // a person who can buy for a company first says who this is for
    if (!d.decided && !d.buyerOrgId && boot.data.memberships.some((m) => m.type === "buyer_company" && ORG_ROLES_THAT_REQUEST.includes(m.role))) return;
    resumed.current = true;
    const action = d.pendingAction;
    update({ pendingAction: null });
    if (action === "save" || action === "professional" || action === "tender" || action === "group") void persist(action);
    else if (action === "publish") { update({ step: "review" }); toast.message(L("تم تسجيل دخولك. راجع طلبك ثم اضغط «تأكيد ونشر الطلب».", "You're signed in. Review your request, then press «Confirm and publish».")); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, me.isLoading, me.data, boot.data, d?.clientRef, d?.decided, d?.buyerOrgId]);

  /** a bill of quantities chosen right here: kept on this device like any attachment, then read */
  async function addBoqFile(file: File) {
    if (!d || !/\.(xlsx|csv)$/i.test(file.name)) { toast.error(L("اختر ملف Excel بصيغة xlsx أو csv.", "Choose an Excel file (xlsx or csv).")); return; }
    const key = `boq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!(await putBlob(key, file))) { toast.error(L("تعذّر حفظ الملف على هذا الجهاز.", "The file could not be kept on this device.")); return; }
    const entry = { key, name: file.name, size: file.size, type: file.type };
    update({ files: [...d.files, entry] });
    await readBoq(key, entry, file);
  }

  async function readBoq(key: string, given?: { key: string; name: string }, givenBlob?: Blob) {
    const f = given ?? d?.files.find((x) => x.key === key);
    const blob = givenBlob ?? (f ? await getBlob(key) : null);
    if (!f || !blob) return;
    try {
      const buf = new Uint8Array(await blob.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const r = await parseBoq.mutateAsync({ filename: f.name, base64: btoa(bin) });
      setBoq({ key, items: r.items.map((it) => ({ description: it.description, quantity: it.quantity, unit: it.unit ?? "", specs: it.specs ?? "", keep: true })), errors: r.errors.map((e) => (e.row ? `${L("سطر", "Row")} ${e.row}: ${e.message}` : e.message)) });
    } catch (e) {
      toast.error(errMsg(e, t));
    }
  }

  const orgName = (id: string) => boot.data?.memberships.find((m) => m.orgId === id)?.name ?? "";
  // tenders are for company members who may publish
  const orgMayTender = (id: string) => { const m = boot.data?.memberships.find((x) => x.orgId === id && x.type === "buyer_company"); return !!m && ORG_ROLES_THAT_PUBLISH.includes(m.role); };

  function startOver() {
    void clearDraft(d);
    setUnderstood(null);
    setD(emptyDraft(kindParam));
  }

  /* ---- who is this request for? Asked once, before anything else, of a person who can buy for a company */
  const myOrgs = (boot.data?.memberships ?? []).filter((m) => m.type === "buyer_company" && ORG_ROLES_THAT_REQUEST.includes(m.role));
  const orgLabel = (m: (typeof myOrgs)[number]) => (locale === "ar" ? m.nameAr : m.nameEn) || m.name;
  const startedClear = Boolean(orgParam || forMe || (d && d.step !== "write" && (d.decided || d.buyerOrgId)));
  const needChoice = showChooser || (!!me.data && !!boot.data && myOrgs.length > 0 && !startedClear);
  function choose(orgId: string | null) {
    setShowChooser(false);
    if (!d || d.step === "write") {
      // a fresh start: the address says who it is for, so a reload or a back step keeps it
      navigate(newRequestHref({ org: orgId, kind: orgId ? "procurement" : kindParam === "procurement" ? null : kindParam, cat: catParam, emirate: emirateParam, invite: inviteParam ? "favorites" : null, forMe: !orgId }), { replace: true });
      if (d) update(orgId ? { buyerOrgId: orgId, decided: true } : { buyerOrgId: "", decided: true, tender: false });
      return;
    }
    // a request already described: the same draft moves over, nothing is retyped
    if (orgId) update({ buyerOrgId: orgId, decided: true, companyType: d.companyType ?? (d.items.length ? "items" : "single"), step: d.step === "review" ? "company" : d.step });
    else update({ buyerOrgId: "", decided: true, tender: false, branchId: "", costCenterId: "", internalRef: "", competitionMode: "rfq", step: d.step === "company" || d.step === "audience" ? "review" : d.step });
  }
  if (me.data && boot.isLoading && !orgParam && !forMe) {
    return <div className="container max-w-3xl py-16 text-center"><Spinner /></div>;
  }
  if (needChoice) {
    const fresh = !d || d.step === "write";
    return (
      <div className="container max-w-3xl py-8 sm:py-12" data-testid="who-for">
        <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{L("لمن هذا الطلب؟", "Who is this request for?")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{fresh ? L("اختر قبل أن تبدأ: طلبك الشخصي منفصل تماماً عن طلبات شركتك.", "Choose before you start: your personal requests are kept apart from your company's.") : L("طلبك محفوظ كما هو، اختر لمن يكون.", "Your request is kept as it is; choose who it is for.")}</p>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          <button type="button" data-testid="who-me" onClick={() => choose(null)} className="group rounded-2xl border-2 border-border bg-card p-5 text-start transition hover:border-teal">
            <span className="grid size-11 place-items-center rounded-xl bg-teal/10 text-teal"><User className="size-5" aria-hidden /></span>
            <span className="mt-3 block text-lg font-semibold text-foreground">{L("لي شخصياً", "For me")}</span>
            <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{L("لبيتك أو استخدامك الخاص. باسمك ولا علاقة لشركتك به.", "For your home or own use. In your name, nothing to do with your company.")}</span>
            <span className="mt-3 inline-block rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">{L("3 خطوات سريعة", "3 quick steps")}</span>
          </button>
          {myOrgs.map((m) => (
            <button key={m.orgId} type="button" data-testid="who-org" onClick={() => choose(m.orgId)} className="group rounded-2xl border-2 border-navy/20 bg-navy/[0.03] p-5 text-start transition hover:border-navy dark:border-teal/30 dark:bg-teal/5 dark:hover:border-teal">
              <span className="grid size-11 place-items-center rounded-xl bg-navy text-white dark:bg-teal"><Building2 className="size-5" aria-hidden /></span>
              <span className="mt-3 block text-lg font-semibold text-foreground">{L("لشركتي", "For my company")}: {orgLabel(m)}</span>
              <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{L("باسم الشركة، يمر بموافقاتها ويُحسب على فرعها ومركز تكلفتها.", "In the company's name, through its approvals, charged to its branch and cost center.")}</span>
              <span className="mt-3 inline-block rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">{L("5 خطوات", "5 steps")}</span>
            </button>
          ))}
        </div>
        {showChooser && <button type="button" className="mt-5 text-sm text-muted-foreground underline underline-offset-4" onClick={() => setShowChooser(false)}>{L("رجوع دون تغيير", "Back without changing")}</button>}
      </div>
    );
  }
  const identityOrg = orgParam ?? (d?.buyerOrgId || null);
  const identityBar = me.data ? (
    <IdentityBar
      company={identityOrg ? (myOrgs.find((m) => m.orgId === identityOrg) ? orgLabel(myOrgs.find((m) => m.orgId === identityOrg)!) : orgName(identityOrg)) : null}
      onChange={myOrgs.length ? () => setShowChooser(true) : undefined}
    />
  ) : null;

  /* ---- step: write (no draft yet) — first the type card, then the description */
  if (!d || d.step === "write") {
    const company = Boolean(orgParam);
    const card: StartCard | null = startCard ?? (d?.startCard ?? (d?.text.trim() || catParam || textParam ? "unsure" : null));
    const effect = card ? START_CARD_EFFECT[card] : null;
    const pick = (c: StartCard) => { setStartCard(c); if (company) setFirstType(START_CARD_EFFECT[c].companyType ?? "single"); };
    const boxKind = kindParam ?? (!company && card === "supply" ? "supply" : null);
    return (
      <div className="container max-w-3xl py-8 sm:py-12">
        {identityBar}
        {company && <Steps step="write" company tender={firstType === "tender"} />}
        <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{card ? startCardTitle(card, company, L) : company ? L("طلب شراء للشركة: ما الذي تحتاجه؟", "Company purchase: what do you need?") : L("ماذا تريد أن تطلب؟", "What would you like to request?")}</h1>
        {company && orgName(orgParam!) && <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-foreground"><Building2 className="size-4 text-teal" aria-hidden />{orgName(orgParam!)}</p>}
        {!card ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{company ? L("اختر نوع الشراء، ثم صف ما تحتاجه بكلماتك. بعدها تحدد الفرع ومركز التكلفة ومن يقدّم العروض.", "Choose the kind of purchase, then describe what you need. Next you set the branch, cost center and who may offer.") : L("اختر نوع طلبك، ثم صفه بكلماتك. سنقترح التصنيف ونسألك فقط عمّا ينقص.", "Choose the kind of request, then describe it in your own words. We suggest the category and only ask what's missing.")}</p>
            <RequestTypeCards company={company} canTender={company && orgMayTender(orgParam!)} hasFavorites={!company && !!favorites.data?.length} onPick={pick} />
            {me.data && <StartShortcuts orgId={orgParam} />}
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{card === "unsure" ? L("اكتب احتياجك بكلماتك. سنقترح نوع الطلب والتصنيف، ويمكنك تغييرهما.", "Describe what you need in your own words. We suggest the type and category; you can change them.") : card === "tender" ? L("صف المشروع. بعد الحفظ تختار التأهيل والمشاركين وضمان العطاء ولجنة التقييم.", "Describe the project. After saving you choose prequalification, participants, bid bond and the committee.") : card === "phased" ? L("صف المشروع كاملاً. ستحدد المراحل ودفعة كل مرحلة قبل النشر.", "Describe the whole project. You set the phases and each phase's payment before publishing.") : card === "rfp" ? L("صف نطاق العمل والمتطلبات. تصل العروض مغلقة، وتحدد معايير التقييم قبل النشر.", "Describe the scope and requirements. Offers arrive sealed; you set the evaluation criteria before publishing.") : company ? L("صف ما تحتاجه بكلماتك، أو ارفع ملف المواصفات وجدول الكميات.", "Describe what you need, or upload the specification and the bill of quantities.") : L("صف ما تحتاجه بكلماتك، بأي لهجة. سنقترح التصنيف ونسألك فقط عمّا ينقص.", "Describe what you need in your own words. We suggest the category and only ask what's missing.")}</p>
            {!tenderMode && !inviteParam && <button type="button" data-testid="change-type" className="mt-2 text-xs font-medium text-teal underline underline-offset-4" onClick={() => { setStartCard(null); if (d) update({ startCard: undefined, typeChosen: false }); }}>{L("غيّر نوع الطلب", "Change the request type")}</button>}
            {(inviteParam || card === "favorites") && <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-400/10 dark:text-amber-300"><Star className="size-3.5" aria-hidden />{L("طلب بدعوة لمزوديك المفضلين: تختارهم في خطوة المراجعة.", "Invite-only request to your favourite providers: you pick them at review.")}</p>}
            <SmartRequestBox kind={boxKind} buyerOrgId={orgParam} preset={{ ...(catParam ? { categoryId: catParam } : {}), ...(emirateParam ? { emirateCode: emirateParam } : {}), ...(inviteParam || effect?.invite ? { invite: { userIds: [] } } : {}) }} className="mt-6" autoFocus onStarted={(x) => {
              const typed = { startCard: card, typeChosen: card !== "unsure", ...(effect?.requestType ? { requestType: effect.requestType } : {}), ...(effect?.sealed ? { competitionMode: "sealed" as const } : {}), ...(effect?.invite ? { invite: x.invite ?? { userIds: [] } } : {}) };
              const next = company ? { ...x, ...typed, decided: true, companyType: firstType, tender: firstType === "tender", requestType: firstType === "items" ? ("supply" as const) : (effect?.requestType ?? x.requestType) } : forMe ? { ...x, ...typed, buyerOrgId: "", decided: true } : { ...x, ...typed };
              saveDraft(next); setD(next);
            }} />
          </>
        )}
        <p className="mt-3 text-xs text-muted-foreground">{me.data ? L(`تُحفظ المسودة على هذا الجهاز لمدة ${DRAFT_TTL_DAYS} أيام، ولا يُرسل شيء حتى تحفظها أو تنشرها.`, `The draft is kept on this device for ${DRAFT_TTL_DAYS} days. Nothing is sent until you save or publish it.`) : L(`تُحفظ المسودة على هذا الجهاز فقط لمدة ${DRAFT_TTL_DAYS} أيام، ولا يُرسل شيء قبل تسجيل الدخول.`, `The draft is kept on this device only, for ${DRAFT_TTL_DAYS} days. Nothing is sent before you sign in.`)}</p>
      </div>
    );
  }

  const candidates = d.candidates;
  const chosen = candidates.find((c) => c.id === d.categoryId);
  const questions = understood?.questions ?? [];
  const missing = missingFor(d, L);
  const requiredOpen = questions.filter((q) => q.required && !(q.target.kind === "form" && q.target.field === "emirateCode" ? d.emirateCode : q.target.kind === "form" && q.target.field === "quantity" ? Number(d.quantity) > 0 || d.items.length : q.target.kind === "field" ? d.fieldValues[q.target.fieldId] !== undefined && d.fieldValues[q.target.fieldId] !== "" && (q.type !== "chips" || !!q.options?.some((o) => o.value === String(d.fieldValues[(q.target as { fieldId: string }).fieldId]))) : d.answers[q.key]));
  const orgs = (boot.data?.memberships ?? []).filter((m) => m.type === "buyer_company" && ORG_ROLES_THAT_REQUEST.includes(m.role));
  const chosenOrg = d.buyerOrgId ? orgs.find((o) => o.orgId === d.buyerOrgId) : undefined;
  // employees and project managers may draft for their company; publishing needs the owner, a manager or procurement
  const draftOnly = !!chosenOrg && !ORG_ROLES_THAT_PUBLISH.includes(chosenOrg.role);
  // tenders are for company accounts that may publish; the choice is kept in the draft (the address loses ?tender=1)
  const canTender = !!chosenOrg && chosenOrg.type === "buyer_company" && !draftOnly;
  const isTender = canTender && Boolean(d.tender);
  const inviteOnly = !!d.invite;
  const inviteEmpty = inviteOnly && !!me.data && !d.invite!.userIds.length;
  // a company purchase has its own steps after the description: company details, then who offers (not for a tender)
  const companyFlow = Boolean(d.buyerOrgId);
  const afterDescribe: SmartDraft["step"] = companyFlow ? "company" : "review";
  const beforeReview: SmartDraft["step"] = companyFlow ? (d.tender ? "company" : "audience") : questions.length ? "questions" : "understand";
  const needsApproval = companyFlow && !!approvalQ.data?.needed;
  const unitText = (u: string) => L(UNIT_LABEL[u]?.[0] ?? u, UNIT_LABEL[u]?.[1] ?? u);

  /* ---- step: understand */
  const understandStep = (
    <section aria-labelledby="und-h" className="space-y-5">
      <div className="surface p-4 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <Sparkles className="size-5 text-teal" aria-hidden />
          <h2 id="und-h" className="text-lg font-semibold text-foreground">{L("هذا ما فهمناه من طلبك", "Here's what we understood")}</h2>
          {understood && <span className="ms-auto rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground">{understood.source === "ai" ? L("بمساعدة الذكاء الاصطناعي", "AI-assisted") : L("قراءة تلقائية", "Automatic reading")}</span>}
        </div>
        {understand.isPending && !understood ? (
          <p role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Spinner />{L("نقرأ طلبك ونبحث عن التصنيف الأنسب…", "Reading your request and finding the right category…")}</p>
        ) : (
          <div className="space-y-5">
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{L("عنوان الطلب", "Request title")}</p>
              {editTitle ? (
                <Input value={d.title} onChange={(e) => update({ title: e.target.value.slice(0, 300) })} onBlur={() => setEditTitle(false)} autoFocus className="h-11 text-base" dir="auto" />
              ) : (
                <button type="button" onClick={() => setEditTitle(true)} className="group flex w-full items-start gap-2 text-start"><span className="text-base font-semibold text-foreground" dir="auto">{d.title || L("بدون عنوان", "Untitled")}</span><Pencil className="mt-1 size-3.5 shrink-0 text-muted-foreground group-hover:text-teal" aria-hidden /><span className="sr-only">{L("تعديل العنوان", "Edit title")}</span></button>
              )}
            </div>
            <div>
              <p className="mb-2 text-xs font-medium text-muted-foreground">{chosen ? L("التصنيف المقترح (يمكنك تغييره)", "Suggested category (you can change it)") : candidates.length ? L("اختر التصنيف الأقرب لطلبك", "Choose the closest category") : L("لم نجد تصنيفاً مطابقاً، ابحث عنه", "No matching category found, search for it")}</p>
              <div className="flex flex-wrap gap-2">
                {candidates.map((c) => (
                  <Chip key={c.id} active={c.id === d.categoryId} onClick={() => { update({ categoryId: c.id }); setShowPicker(false); void runUnderstand({ ...d, categoryId: c.id }, c.id); }}>
                    <span>{bi(c)}</span>{c.breadcrumb.length > 1 && <span className={cn("text-[11px]", c.id === d.categoryId ? "text-white/80" : "text-muted-foreground")}>· {bi(c.breadcrumb[0])}</span>}
                  </Chip>
                ))}
                <button type="button" onClick={() => setShowPicker((v) => !v)} aria-expanded={showPicker} className="inline-flex min-h-10 items-center gap-1 rounded-full px-3 text-sm font-medium text-teal hover:bg-accent"><Search className="size-3.5" aria-hidden />{L("تصنيف آخر", "Another category")}<ChevronDown className={cn("size-3.5 transition-transform", showPicker && "rotate-180")} aria-hidden /></button>
              </div>
              {showPicker && <CategoryPicker onPick={(c) => { update({ categoryId: c.id, candidates: [c, ...candidates.filter((x) => x.id !== c.id)].slice(0, 6) }); setShowPicker(false); void runUnderstand({ ...d, categoryId: c.id }, c.id); }} />}
            </div>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Fact icon={TagIcon} label={L("نوع الطلب", "Request type")}>
                {(() => {
                  // the kind shown as chosen: the person's choice, or the plain kind of the type read from the text
                  const kind: RequestKind = d.requestKind && typeForKind(d.requestKind) === d.requestType ? d.requestKind : d.requestType;
                  const info = REQUEST_KIND_INFO[kind];
                  return <>
                    <div className="flex flex-wrap gap-1.5" data-testid="smart-kind-picker">{REQUEST_KINDS.map((k) => <Chip key={k} className="min-h-8 px-2.5 py-1 text-xs" active={kind === k} onClick={() => update({ requestKind: k, requestType: typeForKind(k) })}>{L(REQUEST_KIND_INFO[k].ar, REQUEST_KIND_INFO[k].en)}</Chip>)}</div>
                    <p className="mt-1.5 text-[11px] text-muted-foreground" data-testid="smart-type-hint">{L(info.hintAr, info.hintEn)}{info.includesAr ? <> {L(info.includesAr, info.includesEn ?? "")}</> : null}</p>
                  </>;
                })()}
              </Fact>
              <Fact icon={MapPin} label={L("الموقع", "Location")}>
                <select value={d.emirateCode} onChange={(e) => update({ emirateCode: e.target.value })} className="h-9 rounded-lg border border-input bg-card px-2 text-sm" aria-label={L("الإمارة", "Emirate")}>
                  <option value="">{L("اختر الإمارة", "Choose emirate")}</option>
                  {emirates.map((e) => <option key={e.code} value={e.code}>{bi(e)}</option>)}
                </select>
                {d.city && <span className="ms-2 text-sm text-muted-foreground">{d.city}</span>}
                {understood?.emirateFrom === "usual" && d.emirateCode === understood.facts.emirateCode && <p className="mt-1 text-xs text-muted-foreground" data-testid="emirate-usual">{L("من طلباتك السابقة — غيّرها إن لزم.", "From your earlier requests — change it if needed.")}</p>}
              </Fact>
              <Fact icon={Package} label={L("الكمية", "Quantity")}>
                <span className="flex items-center gap-2"><Input type="number" min={0} inputMode="decimal" value={d.quantity} onChange={(e) => update({ quantity: e.target.value })} className="h-9 w-24" aria-label={L("الكمية", "Quantity")} placeholder="—" />{d.quantity && <span className="text-sm text-muted-foreground">{unitText(d.unit || "pcs")}</span>}</span>
              </Fact>
              <Fact icon={CalendarDays} label={L("الموعد", "Timing")}>
                <span className="flex items-center gap-2"><Input type="date" value={d.startDate} min={todayPlus(0)} onChange={(e) => update({ startDate: e.target.value })} className="h-9 w-40" aria-label={L("تاريخ البدء", "Start date")} />{d.urgent && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">{L("مستعجل", "Urgent")}</span>}</span>
              </Fact>
              {d.budget && <Fact icon={Wallet} label={L("الميزانية التي ذكرتها", "Budget you mentioned")}><span className="text-sm font-medium text-foreground" dir="ltr">AED {Number(d.budget).toLocaleString()}</span></Fact>}
            </dl>
            {me.data && d.categoryId && <PriceHint d={d} update={update} />}
            {companyFlow && d.companyType === "items" && (
              <div className="rounded-xl border border-dashed border-teal/50 bg-teal/5 p-3 sm:p-4" data-testid="boq-box">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><FileSpreadsheet className="size-4 text-teal" aria-hidden />{L("جدول الكميات", "Bill of quantities")}</p>
                {d.items.length ? <p className="mt-1 text-sm text-foreground">{L(`${d.items.length} بند من الملف. تراجعها في المراجعة.`, `${d.items.length} items from the file. You review them at the end.`)} <button type="button" className="text-xs text-destructive hover:underline" onClick={() => update({ items: [] })}>{L("إزالة البنود", "Remove the items")}</button></p>
                  : <>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{L("ارفع ملف Excel فيه عمود للوصف وعمود للكمية (والوحدة اختيارياً). نقرأ البنود وتختار ما تحتفظ به.", "Upload an Excel file with a description column and a quantity column (unit optional). We read the items and you keep what you need.")}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {me.data ? <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-teal px-3 text-sm font-medium text-white hover:bg-teal-600">{parseBoq.isPending ? <Spinner /> : <FileSpreadsheet className="size-4" aria-hidden />}{L("ارفع ملف Excel", "Upload an Excel file")}<input type="file" accept=".xlsx,.csv" className="sr-only" data-testid="boq-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addBoqFile(f); }} /></label>
                        : <p className="text-xs text-muted-foreground">{L("سجّل الدخول لقراءة البنود من الملف.", "Sign in to read the items from the file.")}</p>}
                      {me.data && d.files.filter((f) => /\.(xlsx|csv)$/i.test(f.name)).map((f) => <Button key={f.key} variant="outline" size="sm" onClick={() => void readBoq(f.key)} disabled={parseBoq.isPending}>{L(`قراءة ${f.name}`, `Read ${f.name}`)}</Button>)}
                    </div>
                  </>}
              </div>
            )}
            {understood && understood.facts.quantities.length > 1 && <p className="text-xs text-muted-foreground">{L("أرقام أخرى في نصك:", "Other numbers in your text:")} {understood.facts.quantities.slice(1).map((q) => q.text).join("، ")}</p>}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" className="h-12 bg-teal px-6 text-white hover:bg-teal-600" disabled={understand.isPending && !understood} onClick={() => update({ step: questions.length ? "questions" : afterDescribe })}>{requiredOpen.length || !questions.length ? L("متابعة", "Continue") : L("أسئلة اختيارية سريعة", "Quick optional questions")}<ArrowLeft className="size-4 ltr:rotate-180" aria-hidden /></Button>
        {questions.length > 0 && !requiredOpen.length && missing.length === 0 && <Button size="lg" variant="outline" className="h-12" data-testid="skip-to-review" onClick={() => update({ step: afterDescribe })}>{L("تخطَّ وراجع الطلب", "Skip and review")}</Button>}
        <Button variant="ghost" onClick={() => update({ step: "write" })}><Pencil className="size-4" aria-hidden />{L("تعديل النص", "Edit the text")}</Button>
      </div>
    </section>
  );

  /* ---- step: questions */
  const questionsStep = (
    <section aria-labelledby="q-h" className="space-y-5">
      <div className="surface space-y-6 p-4 sm:p-6">
        <div>
          <h2 id="q-h" className="text-lg font-semibold text-foreground">{L("أسئلة سريعة", "A few quick questions")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{L("فقط ما ينقص طلبك. المعلّم بـ * مطلوب للنشر، والباقي اختياري يساعد المزودين على التسعير.", "Only what your request is missing. Questions marked * are needed to publish; the rest are optional and help providers price.")}</p>
        </div>
        {questions.length ? questions.map((q) => <QuestionField key={q.key} q={q} d={d} update={update} emirates={emirates} />) : <p className="text-sm text-muted-foreground">{L("لا توجد أسئلة إضافية.", "No further questions.")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" className="h-12 bg-teal px-6 text-white hover:bg-teal-600" onClick={() => update({ step: afterDescribe })} disabled={requiredOpen.length > 0}>{companyFlow ? L("متابعة", "Continue") : L("مراجعة الطلب", "Review the request")}<ArrowLeft className="size-4 ltr:rotate-180" aria-hidden /></Button>
        <Button variant="ghost" onClick={() => update({ step: "understand" })}><ArrowRight className="size-4 ltr:rotate-180" aria-hidden />{L("رجوع", "Back")}</Button>
        {requiredOpen.length > 0 && <p className="text-xs text-muted-foreground">{L("أجب عن الأسئلة المعلّمة بـ * للمتابعة.", "Answer the questions marked * to continue.")}</p>}
      </div>
    </section>
  );

  /* ---- step: review */
  const sectionEdit = (step: SmartDraft["step"]) => <Button variant="ghost" size="sm" className="h-8 text-teal" onClick={() => update({ step })}><Pencil className="size-3.5" aria-hidden />{L("تعديل", "Edit")}</Button>;
  const xlsx = d.files.filter((f) => /\.(xlsx|csv)$/i.test(f.name));
  const competitionRow = (
<ReviewRow icon={ClipboardList} title={L("طريقة استقبال العروض", "How offers are received")}>
        <div className="grid gap-2 sm:grid-cols-3" data-testid="company-how">
          {([["rfq", L("أفضل سعر", "Best price"), L("عروض أسعار مفصّلة، ويمكن للمزود تحديث عرضه حتى الموعد.", "Detailed quotations; a provider may update the offer until the deadline.")], ["sealed", L("عروض مغلقة", "Sealed offers"), L("لا يُرى أي عرض قبل الإغلاق، ثم تُفتح معاً.", "No offer is visible before closing; then all open together.")], ["auction", L("مزاد عكسي", "Reverse auction"), L("يتنافس المزودون مباشرة بتخفيض السعر في وقت محدد.", "Providers compete live by lowering the price in a set time.")]] as const).map(([v, t, b]) => {
            const on = v === "auction" ? d.how === "auction" : d.how !== "auction" && d.competitionMode === v;
            return (
            <button key={v} type="button" data-testid={`how-${v}`} onClick={() => update(v === "auction" ? { how: "auction", competitionMode: "rfq" } : { how: "best", competitionMode: v })} aria-pressed={on} className={cn("rounded-xl border p-3 text-start", on ? "border-teal bg-accent" : "border-border hover:border-teal/50")}>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">{on && <Check className="size-4 text-teal" aria-hidden />}{v === "sealed" && <Lock className="size-3.5" aria-hidden />}{t}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{b}</span>
            </button>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{d.how === "auction" ? L("تحدد مواعيد المزاد وأقل تخفيض مسموح وقواعده في الخطوة التالية بعد الحفظ.", "You set the auction times, minimum decrement and rules in the next step after saving.") : L("تقييم العروض بمعايير وأوزان، والدفعات، وزيارة الموقع في «خيارات متقدمة».", "Weighted evaluation criteria, payments and site visits are under «Advanced options».")}</p>
      </ReviewRow>
  );
  const audienceRow = (
<ReviewRow icon={Users} title={L("من يرى الطلب", "Who sees the request")}>
        <div className="grid gap-2 sm:grid-cols-2">
          {([[false, L("المزودون المطابقون", "Matching providers"), L("كل مزود موثّق يطابق التصنيف والإمارة.", "Every verified provider matching the category and emirate.")], [true, L("بالدعوة: مزودوك المفضلون", "Invite-only: your favourites"), L("يراه من تختارهم فقط من مزودين تعاملت معهم.", "Only providers you pick from those you've worked with.")]] as const).map(([inv, t, b]) => (
            <button key={String(inv)} type="button" onClick={() => update({ invite: inv ? { userIds: d.invite?.userIds ?? [] } : null })} aria-pressed={inviteOnly === inv} className={cn("rounded-xl border p-3 text-start", inviteOnly === inv ? "border-teal bg-accent" : "border-border hover:border-teal/50")}>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">{inviteOnly === inv && <Check className="size-4 text-teal" aria-hidden />}{inv && <Star className="size-3.5" aria-hidden />}{t}</span>
              <span className="mt-1 block text-xs text-muted-foreground">{b}</span>
            </button>
          ))}
        </div>
        {inviteOnly && (!me.data ? <p className="mt-2 text-xs text-muted-foreground">{L("تختار مزوديك المفضلين بعد تسجيل الدخول.", "You pick your favourite providers after signing in.")}</p>
          : favorites.isLoading ? <p className="mt-2 text-xs text-muted-foreground"><Spinner /></p>
          : !favorites.data?.length ? <p className="mt-2 text-xs text-muted-foreground">{L("لا يوجد مفضلون بعد. افتح أي عقد واضغط «أضف للمفضلة»، أو اجعل الطلب مفتوحاً للمزودين المطابقين.", "No favourites yet. Open any contract and press “Add to favourites”, or open the request to matching providers.")}</p>
          : <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="invite-favorites">{favorites.data.map((fav) => {
              const on = d.invite!.userIds.includes(fav.providerUserId);
              return <label key={fav.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border p-2 text-sm">
                <input type="checkbox" className="size-4 accent-teal" checked={on} onChange={(e) => update({ invite: { userIds: e.target.checked ? [...new Set([...d.invite!.userIds, fav.providerUserId])] : d.invite!.userIds.filter((x) => x !== fav.providerUserId) } })} />
                <span className="min-w-0 flex-1 truncate">{fav.name ?? L("مزود خدمة", "Service provider")}</span>
                {fav.verified && <span className="text-xs text-teal">{L("موثّق", "Verified")}</span>}
              </label>;
            })}</div>)}
      </ReviewRow>
  );
  const budgetRow = (
<ReviewRow icon={Wallet} title={L("الميزانية (اختيارية)", "Budget (optional)")}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2"><span className="text-sm text-muted-foreground">AED</span><Input type="number" min={0} inputMode="decimal" value={d.budget} onChange={(e) => update({ budget: e.target.value })} className="h-10 w-36" aria-label={L("الميزانية", "Budget")} placeholder="—" /></span>
          {Number(d.budget) > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.budgetVisible} onChange={(e) => update({ budgetVisible: e.target.checked })} className="size-4 accent-teal" />{L("أظهرها للمزودين", "Show it to providers")}</label>}
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">{L("إن لم تظهرها، تبقى خاصة بك ولا تُستخدم لترتيب العروض.", "If hidden, it stays private to you.")}</p>
      </ReviewRow>
  );
  /* ---- company purchase: steps 3 (company details) and 4 (who offers), and their summary in the review */
  const branchList = (branchesQ.data ?? []).filter((b) => b.isActive || b.id === d.branchId);
  const ccList = (costCentersQ.data ?? []).filter((c) => (c.isActive || c.id === d.costCenterId) && (!d.branchId || !c.branchId || c.branchId === d.branchId));
  const branchName = branchList.find((b) => b.id === d.branchId)?.name;
  const cc = (costCentersQ.data ?? []).find((c) => c.id === d.costCenterId);
  const approvalText = approvalQ.isLoading ? L("نتحقق من سياسة الموافقات…", "Checking the approval policy…")
    : needsApproval ? L(`يحتاج موافقة قبل النشر (${approvalQ.data!.policyName}): `, `Needs approval before publishing (${approvalQ.data!.policyName}): `) + approvalQ.data!.steps.map((st) => `${roleLabel(st.orgRole, L)} — ${st.approvers.length ? st.approvers.join("، ") : L("لا يوجد عضو بهذا الدور بعد، أضفه من الأعضاء", "no member has this role yet; add one in Members")}`).join(L(" ثم ", " then "))
    : L("لا تحتاج موافقة حسب سياسة شركتك: يُنشر مباشرة.", "No approval needed under your company's policy: it is published directly.");
  const manageLink = <Link href={`/company/branches?org=${d.buyerOrgId}`} className="font-medium text-teal underline underline-offset-4">{L("أدِر الفروع ومراكز التكلفة", "Manage branches and cost centers")}</Link>;
  const companyStep = (
    <section aria-labelledby="co-h" className="space-y-5" data-testid="company-step">
      <div className="surface space-y-5 p-4 sm:p-6">
        <div>
          <h2 id="co-h" className="text-lg font-semibold text-foreground">{L("تفاصيل الشركة", "Company details")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{chosenOrg ? (locale === "ar" ? chosenOrg.nameAr : chosenOrg.nameEn) || chosenOrg.name : orgName(d.buyerOrgId)} · {L("هذه البيانات داخلية ولا يراها المزودون.", "These stay inside your company; providers do not see them.")}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm"><span className="font-medium text-foreground">{L("الفرع", "Branch")}</span>
            <select data-testid="pick-branch" value={d.branchId ?? ""} onChange={(e) => { const v = e.target.value; const keepCc = !cc?.branchId || cc.branchId === v; update({ branchId: v, ...(keepCc ? {} : { costCenterId: "" }) }); }} className="h-10 w-full rounded-lg border border-input bg-card px-2 text-sm">
              <option value="">{branchList.length ? L("بدون فرع محدد", "No specific branch") : L("لا توجد فروع بعد", "No branches yet")}</option>
              {branchList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="space-y-1.5 text-sm"><span className="font-medium text-foreground">{L("مركز التكلفة", "Cost center")}</span>
            <select data-testid="pick-cost-center" value={d.costCenterId ?? ""} onChange={(e) => { const v = e.target.value; const c = costCentersQ.data?.find((x) => x.id === v); update({ costCenterId: v, ...(c?.branchId ? { branchId: c.branchId } : {}) }); }} className="h-10 w-full rounded-lg border border-input bg-card px-2 text-sm">
              <option value="">{ccList.length ? L("بدون مركز تكلفة", "No cost center") : L("لا توجد مراكز تكلفة بعد", "No cost centers yet")}</option>
              {ccList.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
            </select>
          </label>
          <label className="space-y-1.5 text-sm"><span className="font-medium text-foreground">{L("المرجع الداخلي (اختياري)", "Internal reference (optional)")}</span>
            <Input data-testid="internal-ref" value={d.internalRef ?? ""} maxLength={80} onChange={(e) => update({ internalRef: e.target.value.slice(0, 80) })} placeholder={L("مثال: رقم طلب الشراء PR-1042", "e.g. requisition no. PR-1042")} className="h-10" dir="auto" />
          </label>
          <label className="space-y-1.5 text-sm"><span className="font-medium text-foreground">{L("الميزانية التقديرية (اختيارية)", "Estimated budget (optional)")}</span>
            <span className="flex items-center gap-2"><span className="text-sm text-muted-foreground">AED</span><Input type="number" min={0} inputMode="decimal" value={d.budget} onChange={(e) => update({ budget: e.target.value })} className="h-10" aria-label={L("الميزانية", "Budget")} placeholder="—" /></span>
            {Number(d.budget) > 0 && <span className="flex items-center gap-2 text-xs"><input type="checkbox" checked={d.budgetVisible} onChange={(e) => update({ budgetVisible: e.target.checked })} className="size-4 accent-teal" />{L("أظهرها للمزودين", "Show it to providers")}</span>}
          </label>
        </div>
        {!branchesQ.isLoading && !costCentersQ.isLoading && !branchList.length && !ccList.length && <p className="text-xs text-muted-foreground">{L("لم تضف شركتك فروعاً أو مراكز تكلفة بعد. ", "Your company has no branches or cost centers yet. ")}{manageLink}</p>}
        {cc?.budgetAmount && Number(cc.budgetAmount) > 0 && <p className="text-xs text-muted-foreground" data-testid="cc-budget-note">{Number(cc.spentThisYear) > 0 ? L(`رُسّي على ${cc.code} هذه السنة ${Number(cc.spentThisYear).toLocaleString()} درهم من ميزانية ${Number(cc.budgetAmount).toLocaleString()} درهم.`, `${cc.code}: AED ${Number(cc.spentThisYear).toLocaleString()} awarded this year of a ${Number(cc.budgetAmount).toLocaleString()} budget.`) : L(`ميزانية ${cc.code} السنوية ${Number(cc.budgetAmount).toLocaleString()} درهم، ولم يُرسَّ عليها شيء هذه السنة بعد.`, `${cc.code} has a yearly budget of AED ${Number(cc.budgetAmount).toLocaleString()}; nothing awarded on it this year yet.`)}</p>}
        <div className={cn("rounded-xl border p-3 text-sm", needsApproval ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200" : "border-border bg-muted/30 text-foreground")} data-testid="approval-preview">
          <p className="flex items-start gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{approvalText}</p>
        </div>
        {draftOnly && <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">{L("دورك في هذه الشركة يسمح بحفظ الطلب كمسودة فقط. النشر يقوم به المالك أو المدير أو مسؤول المشتريات من طلبات الشركة.", "Your role in this company can save the request as a draft only. The owner, a manager or procurement publishes it from the company's requests.")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" className="h-12 bg-teal px-6 text-white hover:bg-teal-600" data-testid="company-continue" onClick={() => update({ step: isTender ? "review" : "audience" })}>{isTender ? L("مراجعة الطلب", "Review the request") : L("متابعة", "Continue")}<ArrowLeft className="size-4 ltr:rotate-180" aria-hidden /></Button>
        <Button variant="ghost" onClick={() => update({ step: questions.length ? "questions" : "understand" })}><ArrowRight className="size-4 ltr:rotate-180" aria-hidden />{L("رجوع", "Back")}</Button>
      </div>
    </section>
  );
  const audienceStep = (
    <section aria-labelledby="aud-h" className="space-y-5" data-testid="audience-step">
      <div className="surface space-y-4 p-4 sm:p-6">
        <div>
          <h2 id="aud-h" className="text-lg font-semibold text-foreground">{L("من يقدّم العروض", "Who may offer")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{L("اختر من يصله الطلب وكيف تُستقبل العروض.", "Choose who receives the request and how offers come in.")}</p>
        </div>
        {audienceRow}
        {competitionRow}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" className="h-12 bg-teal px-6 text-white hover:bg-teal-600" data-testid="audience-continue" disabled={inviteEmpty} onClick={() => update({ step: "review" })}>{L("مراجعة الطلب", "Review the request")}<ArrowLeft className="size-4 ltr:rotate-180" aria-hidden /></Button>
        <Button variant="ghost" onClick={() => update({ step: "company" })}><ArrowRight className="size-4 ltr:rotate-180" aria-hidden />{L("رجوع", "Back")}</Button>
        {inviteEmpty && <p className="text-xs text-amber-700 dark:text-amber-400">{L("اختر مزوداً واحداً على الأقل، أو اجعله مفتوحاً للمزودين المطابقين.", "Pick at least one provider, or open it to matching providers.")}</p>}
      </div>
    </section>
  );
  const companySummary = (
    <>
      <ReviewRow icon={Building2} title={L("تفاصيل الشركة", "Company details")} action={sectionEdit("company")}>
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2" data-testid="company-summary">
          <div className="flex gap-1.5"><dt className="text-muted-foreground">{L("الشركة:", "Company:")}</dt><dd className="font-medium">{chosenOrg ? (locale === "ar" ? chosenOrg.nameAr : chosenOrg.nameEn) || chosenOrg.name : orgName(d.buyerOrgId)}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted-foreground">{L("الفرع:", "Branch:")}</dt><dd>{branchName ?? "—"}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted-foreground">{L("مركز التكلفة:", "Cost center:")}</dt><dd>{cc ? `${cc.code} · ${cc.name}` : "—"}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted-foreground">{L("المرجع:", "Reference:")}</dt><dd dir="auto">{d.internalRef?.trim() || "—"}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted-foreground">{L("الميزانية:", "Budget:")}</dt><dd>{Number(d.budget) > 0 ? <span dir="ltr">AED {Number(d.budget).toLocaleString()}</span> : "—"}{Number(d.budget) > 0 && <span className="text-xs text-muted-foreground"> · {d.budgetVisible ? L("ظاهرة للمزودين", "shown to providers") : L("مخفية", "hidden")}</span>}</dd></div>
        </dl>
        <p className={cn("mt-2 text-xs", needsApproval ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{approvalText}</p>
      </ReviewRow>
      {isTender
        ? <ReviewRow icon={Users} title={L("مناقصة رسمية", "Formal tender")}><p className="text-sm text-muted-foreground">{L("تحفظ المشروع كمسودة ثم تختار التأهيل والمشاركين وضمان العطاء ولجنة التقييم.", "The project is saved as a draft; then you choose prequalification, participants, bid bond and the committee.")}</p></ReviewRow>
        : <ReviewRow icon={Users} title={L("من يقدّم", "Who offers")} action={sectionEdit("audience")}>
            <p className="text-sm">{inviteOnly ? L(`بالدعوة: ${d.invite!.userIds.length} مزود`, `Invite-only: ${d.invite!.userIds.length} provider(s)`) : L("كل المزودين المطابقين", "All matching providers")} · {d.competitionMode === "sealed" ? L("عروض مغلقة", "Sealed offers") : L("عروض أسعار مفصّلة", "Detailed quotations")}</p>
          </ReviewRow>}
    </>
  );
  const review = (
    <div className="space-y-4">
      {missing.length > 0 && <Note tone="warn" title={L("ينقص الطلب", "Still missing")}><ul className="list-inside list-disc space-y-1">{missing.map((m) => <li key={m.key}>{m.label}</li>)}</ul></Note>}
      <ReviewRow icon={ClipboardList} title={L("العنوان", "Title")} action={sectionEdit("understand")}><Input value={d.title} onChange={(e) => update({ title: e.target.value.slice(0, 300) })} className="h-10" dir="auto" aria-label={L("العنوان", "Title")} /></ReviewRow>
      <ReviewRow icon={Wrench} title={L("التصنيف والخدمة", "Category & service")} action={sectionEdit("understand")}>
        {chosen ? <p className="text-sm text-foreground">{chosen.breadcrumb.map((b) => bi(b)).join(" › ")}</p> : <p className="text-sm text-destructive">{L("لم يُختر تصنيف بعد", "No category chosen yet")}</p>}
        <p className="mt-1 text-xs text-muted-foreground">{d.requestKind && typeForKind(d.requestKind) === d.requestType ? L(`طلب ${REQUEST_KIND_INFO[d.requestKind].ar}`, `${REQUEST_KIND_INFO[d.requestKind].en} request`) : L(`طلب ${REQUEST_TYPE_INFO[d.requestType].ar}`, `${REQUEST_TYPE_INFO[d.requestType].en} request`)}</p>
      </ReviewRow>
      <ReviewRow icon={Pencil} title={L("الوصف", "Description")}>
        <textarea value={d.text} onChange={(e) => update({ text: e.target.value.slice(0, 4000) })} rows={4} dir="auto" className="w-full rounded-lg border border-input bg-card px-3 py-2 text-sm leading-relaxed" aria-label={L("الوصف", "Description")} />
        {answerLines(d, L).length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">{answerLines(d, L).map((x) => <li key={x}>• {x}</li>)}</ul>}
      </ReviewRow>
      <ReviewRow icon={Package} title={L("الكمية والمواصفات", "Quantity & specifications")} action={questions.length ? sectionEdit("questions") : undefined}>
        {d.items.length ? (
          <ul className="space-y-1 text-sm">{d.items.map((it, i) => <li key={i} className="flex gap-2"><span className="min-w-0 flex-1 truncate" dir="auto">{it.description}</span><span className="shrink-0 tabular-nums text-muted-foreground" dir="ltr">{it.quantity} {it.unit}</span></li>)}<li><button type="button" className="text-xs text-destructive hover:underline" onClick={() => update({ items: [] })}>{L("إزالة بنود الملف", "Remove the file's items")}</button></li></ul>
        ) : (
          <p className="text-sm text-foreground">{Number(d.quantity) > 0 ? <><span dir="ltr" className="tabular-nums">{d.quantity}</span> {unitText(d.unit || "pcs")}</> : L("غير محددة (بند واحد بالنطاق الموصوف)", "Not specified (one item for the described scope)")}{d.specs && <span className="block text-xs text-muted-foreground">{d.specs}</span>}</p>
        )}
        {me.data && xlsx.length > 0 && !d.items.length && <div className="mt-2 flex flex-wrap gap-2">{xlsx.map((f) => <Button key={f.key} variant="outline" size="sm" onClick={() => void readBoq(f.key)} disabled={parseBoq.isPending}>{parseBoq.isPending ? <Spinner /> : <FileSpreadsheet className="size-4" aria-hidden />}{L(`قراءة البنود من ${f.name}`, `Read items from ${f.name}`)}</Button>)}</div>}
        {!me.data && xlsx.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{L("بعد تسجيل الدخول يمكنك قراءة بنود جدول الكميات من ملف Excel ومراجعتها.", "After signing in you can read the bill of quantities from the Excel file and review the items.")}</p>}
      </ReviewRow>
      <ReviewRow icon={MapPin} title={L("الموقع", "Location")}>
        <div className="flex flex-wrap items-center gap-2">
          <select value={d.emirateCode} onChange={(e) => update({ emirateCode: e.target.value })} className="h-10 rounded-lg border border-input bg-card px-2 text-sm" aria-label={L("الإمارة", "Emirate")}><option value="">{L("اختر الإمارة", "Choose emirate")}</option>{emirates.map((e) => <option key={e.code} value={e.code}>{bi(e)}</option>)}</select>
          <Input value={d.city} onChange={(e) => update({ city: e.target.value.slice(0, 120) })} placeholder={L("المدينة أو المنطقة (اختياري)", "City or area (optional)")} className="h-10 max-w-56" dir="auto" aria-label={L("المدينة", "City")} />
        </div>
        {me.data && !companyFlow && !d.buyerOrgId ? <SitePicker className="mt-2" value={d.siteId ?? ""} onPick={(x) => update(x ? { siteId: x.id, ...(x.emirateCode ? { emirateCode: x.emirateCode } : {}), ...(x.city || x.area ? { city: [x.city, x.area].filter(Boolean).join(" — ").slice(0, 120) } : {}) } : { siteId: undefined })} />
          : <p className="mt-1.5 text-[11px] text-muted-foreground">{L("العنوان الدقيق لا يُطلب هنا ولا يظهر للمزودين قبل الترسية.", "The exact address isn't asked here and isn't shown to providers before award.")}</p>}
      </ReviewRow>
      <ReviewRow icon={CalendarDays} title={L("التوقيت", "Timing")}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">{L("البدء", "Start")}<Input type="date" value={d.startDate} min={todayPlus(0)} onChange={(e) => update({ startDate: e.target.value })} className="h-10 w-40" /></label>
          <label className="flex items-center gap-2">{L("استقبال العروض لمدة", "Receive offers for")}<select value={d.answers.deadlineDays || "7"} onChange={(e) => update({ answers: { ...d.answers, deadlineDays: e.target.value } })} className="h-10 rounded-lg border border-input bg-card px-2">{["3", "7", "14", "21", "30"].map((n) => <option key={n} value={n}>{L(Number(n) > 10 ? `${n} يوماً` : `${n} أيام`, `${n} days`)}</option>)}</select></label>
        </div>
      </ReviewRow>
      {!companyFlow ? <HowChoice d={d} update={update} /> : canBeUrgent(d) && <UrgentRow hours={d.emergencyHours ?? 0} emirate={!!d.emirateCode} onChange={(h) => update({ emergencyHours: h })} />}
      <ReviewRow icon={FileSpreadsheet} title={L("المرفقات", "Attachments")}>
        {d.files.length ? <DraftFileList files={d.files} uploaded={d.uploadedIds} onRemove={(key) => { void deleteBlob(key); update({ files: d.files.filter((f) => f.key !== key) }); }} /> : <p className="text-sm text-muted-foreground">{L("لا توجد مرفقات.", "No attachments.")}</p>}
        {d.voice && <p className="mt-2 text-[11px] text-muted-foreground">{L("التسجيل الصوتي يبقى على جهازك ولا يُرفق بالطلب.", "The voice note stays on your device and isn't attached to the request.")}</p>}
      </ReviewRow>
      {!companyFlow && budgetRow}
      {!companyFlow && audienceRow}
      {companyFlow && companySummary}
      {!companyFlow && me.data && !orgs.length && d.kind === "procurement" && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground" data-testid="to-company">
          <Building2 className="size-3.5 text-teal" aria-hidden />{L("طلبات الشركات تحتاج حساب شركة.", "Company requests need a company account.")}
          <Link href="/company/new" className="font-medium text-teal underline underline-offset-4">{L("أنشئ حساب شركة", "Create a company account")}</Link>
        </p>
      )}
      <AdvancedOptions company={companyFlow} busy={!!busy} onOpen={() => void persist("professional")} />
      <ReviewRow icon={ShieldCheck} title={L("الخصوصية", "Privacy")}>
        <ul className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          <li className="flex gap-1.5"><EyeOff className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{L("هويتك وبيانات التواصل مخفية عن المزودين حتى الترسية.", "Your identity and contact details are hidden from providers until award.")}</li>
          <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{inviteOnly ? L("يصل الطلب للمزودين الذين تدعوهم فقط.", "Only the providers you invite receive the request.") : L("تُرسل الفرصة للمزودين المطابقين للتصنيف والإمارة فقط.", "The opportunity goes only to providers matching the category and emirate.")}</li>
          <li className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{L("لا ترسية تلقائية: أنت من يختار العرض، أو لا تختار أياً منها.", "No automatic award: you choose an offer, or none.")}</li>
        </ul>
      </ReviewRow>
    </div>
  );

  // a phased project, an RFP or a reverse auction is finished in the full editor (phases and payments, criteria, auction rules)
  const nextInEditor = d.startCard === "phased" ? L("حفظ ومتابعة لتحديد المراحل والدفعات", "Save and continue to the phases and payments")
    : companyFlow && d.how === "auction" ? L("حفظ ومتابعة لإعداد المزاد العكسي", "Save and continue to the reverse auction")
    : companyFlow && d.startCard === "rfp" ? L("حفظ ومتابعة لمعايير التقييم", "Save and continue to the evaluation criteria")
    : null;
  const actions = (
    <div className="flex flex-col gap-2 sm:flex-row-reverse sm:flex-wrap sm:items-center">
      {inviteEmpty && <p className="w-full text-xs text-amber-700 sm:order-last dark:text-amber-400">{L("اختر مزوداً مفضلاً واحداً على الأقل لطلب بالدعوة، أو اجعله مفتوحاً للمزودين المطابقين.", "Pick at least one favourite provider for an invite-only request, or open it to matching providers.")}</p>}
      {draftOnly && <p className="w-full text-xs text-amber-700 sm:order-last dark:text-amber-400">{L("دورك في الشركة يسمح بالحفظ كمسودة فقط؛ ينشره المالك أو المدير أو مسؤول المشتريات.", "Your company role can save a draft only; the owner, a manager or procurement publishes it.")}</p>}
      {requiredOpen.length > 0 && <p className="w-full text-xs text-amber-700 sm:order-last dark:text-amber-400" data-testid="answer-before-publish">{L("بقي سؤال لم تُجب عنه:", "A question is still unanswered:")} {requiredOpen.map((q) => bi(q)).join("، ")}. <button type="button" className="font-medium underline" onClick={() => update({ step: "understand" })}>{L("أجب عنه", "Answer it")}</button></p>}
      {me.data && !isTender && !nextInEditor && <p className="w-full text-xs text-muted-foreground sm:order-last" data-testid="publish-explainer">{groupOf(d) ? L("يُنشر الطلب فوراً ويصل للمزودين، ويبقى الانضمام مفتوحاً لجيرانك حتى إغلاق العروض. يقدّم المزودون سعراً للوحدة، ويُحسب الإجمالي من العدد النهائي.", "The request is published at once and reaches providers; neighbours can join until offers close. Providers price per unit, and the total follows the final number.") : needsApproval ? L("يصل الطلب لمن يوافق في شركتك أولاً، ويُنشر للمزودين بعد الموافقة.", "The request goes to your company's approvers first and reaches providers once approved.") : L("بالضغط على النشر يصل طلبك إلى المزودين المطابقين وتبدأ العروض بالوصول. يمكنك إلغاؤه لاحقاً قبل الترسية.", "Publishing sends your request to matching providers and offers start arriving. You can cancel it later, before award.")}</p>}
      {nextInEditor && !isTender ? <Button className="h-11 w-full bg-teal px-5 text-white hover:bg-teal-600 sm:ms-auto sm:w-auto" data-testid="editor-continue" disabled={!!busy || missing.length > 0 || requiredOpen.length > 0} onClick={() => void persist("professional")}>{busy === "professional" && <Spinner />}{nextInEditor}</Button> :
      groupOf(d) ? <Button className="h-11 w-full bg-teal px-5 text-white hover:bg-teal-600 sm:ms-auto sm:w-auto" data-testid="group-start" disabled={!!busy || missing.length > 0 || requiredOpen.length > 0} onClick={() => void persist("group")}>{busy === "group" && <Spinner />}{L("انشر الطلب وشارك الرابط مع الجيران", "Publish and share the link with neighbours")}</Button> :
      isTender ? <Button className="h-11 w-full bg-teal px-5 text-white hover:bg-teal-600 sm:ms-auto sm:w-auto" data-testid="tender-continue" disabled={!!busy || missing.length > 0 || requiredOpen.length > 0} onClick={() => void persist("tender")}>{busy === "tender" && <Spinner />}{L("حفظ ومتابعة لإعدادات المناقصة", "Save and continue to tender settings")}</Button> :
      <Button className="h-11 w-full bg-teal px-5 text-white hover:bg-teal-600 sm:ms-auto sm:w-auto" disabled={!!busy || missing.length > 0 || requiredOpen.length > 0 || draftOnly || inviteEmpty} title={draftOnly ? L("النشر باسم هذه الشركة يحتاج المالك أو المدير أو مسؤول المشتريات", "Publishing for this company needs the owner, a manager or procurement") : undefined} onClick={() => void persist("publish")}>{busy === "publish" && <Spinner />}{needsApproval ? L("إرسال للموافقة", "Send for approval") : companyFlow ? L("نشر باسم الشركة", "Publish for the company") : me.data ? L("نشر طلبي", "Publish my request") : L("تأكيد ونشر الطلب", "Confirm and publish")}</Button>}
      <div className={cn("grid gap-1.5", companyFlow ? "grid-cols-3" : "grid-cols-2", " sm:flex sm:flex-1 sm:flex-wrap sm:gap-2")}>
        <Button variant="ghost" size="sm" className="h-auto min-h-10 whitespace-normal px-1.5 text-xs leading-tight sm:h-9 sm:px-3 sm:text-sm" onClick={() => update({ step: "understand" })} disabled={!!busy}><Pencil className="hidden size-4 sm:block" aria-hidden />{L("تعديل الطلب", "Edit request")}</Button>
        <Button variant="outline" size="sm" className="h-auto min-h-10 whitespace-normal px-1.5 text-xs leading-tight sm:h-9 sm:px-3 sm:text-sm" onClick={() => void persist("save")} disabled={!!busy}>{busy === "save" && <Spinner />}{L("حفظ كمسودة", "Save as draft")}</Button>
        {companyFlow && !nextInEditor && <Button variant="outline" size="sm" className="h-auto min-h-10 whitespace-normal px-1.5 text-xs leading-tight sm:h-9 sm:px-3 sm:text-sm" onClick={() => void persist("professional")} disabled={!!busy}>{busy === "professional" && <Spinner />}{L("متابعة للطلب الاحترافي", "Continue to professional request")}</Button>}
      </div>
    </div>
  );

  const stepView = (s: SmartDraft["step"]) => (s === "company" && companyFlow ? companyStep : s === "audience" && companyFlow ? audienceStep : s === "questions" ? questionsStep : understandStep);
  const behind = d.step === "review" ? stepView(beforeReview) : stepView(d.step);

  return (
    <div className="container max-w-3xl py-6 pb-28 sm:py-10">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-foreground sm:text-2xl">{companyFlow ? L("طلب شراء للشركة", "Company purchase request") : d.kind === "supply" ? L("طلب توريد", "Supply request") : L("طلبك", "Your request")}</h1>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={startOver}><Trash2 className="size-4" aria-hidden />{L("ابدأ من جديد", "Start over")}</Button>
      </div>
      {identityBar}
      <Steps step={d.step} company={companyFlow} tender={isTender} />
      {d.step === "review" && isMobile ? (
        <section aria-labelledby="rev-h" className="space-y-4">
          <h2 id="rev-h" className="text-lg font-semibold text-foreground">{L("راجع طلبك قبل النشر", "Review before publishing")}</h2>
          {review}
          <div className="sticky bottom-0 -mx-4 border-t border-border bg-background/95 px-4 py-3 backdrop-blur">{actions}</div>
        </section>
      ) : behind}
      <p className="mt-6 flex items-start gap-1.5 text-xs text-muted-foreground"><HelpCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{me.data ? L("المسودة محفوظة على هذا الجهاز حتى تحفظها أو تنشرها.", "The draft is kept on this device until you save or publish it.") : L(`المسودة محفوظة على هذا الجهاز فقط لمدة ${DRAFT_TTL_DAYS} أيام. لن يُرسل شيء قبل تسجيل الدخول، ولن يُنشر الطلب إلا بعد تأكيدك.`, `The draft is kept on this device only, for ${DRAFT_TTL_DAYS} days. Nothing is sent before you sign in, and nothing is published without your confirmation.`)}</p>

      {!isMobile && (
        <Dialog open={d.step === "review"} onOpenChange={(open) => { if (!open) update({ step: beforeReview }); }}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{L("راجع طلبك قبل النشر", "Review before publishing")}</DialogTitle>
              <DialogDescription>{L("كل قسم قابل للتعديل. لن يُنشر شيء قبل ضغطك على «تأكيد ونشر الطلب».", "Every section is editable. Nothing is published until you press «Confirm and publish».")}</DialogDescription>
            </DialogHeader>
            {review}
            <div className="sticky bottom-0 -mx-6 -mb-6 border-t border-border bg-background px-6 py-4">{actions}</div>
          </DialogContent>
        </Dialog>
      )}


      {boq && (
        <Dialog open onOpenChange={(o) => !o && setBoq(null)}>
          <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader><DialogTitle>{L("بنود جدول الكميات", "Bill of quantities")}</DialogTitle><DialogDescription>{L("راجع البنود المقروءة من الملف واحتفظ بما يلزم.", "Review the items read from the file and keep what you need.")}</DialogDescription></DialogHeader>
            {boq.errors.length > 0 && <Note tone="warn">{boq.errors.slice(0, 5).map((e) => <p key={e}>{e}</p>)}</Note>}
            <ul className="divide-y divide-border">{boq.items.map((it, i) => (
              <li key={i} className="flex items-center gap-3 py-2 text-sm">
                <input type="checkbox" checked={it.keep} onChange={(e) => setBoq({ ...boq, items: boq.items.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)) })} className="size-4 accent-teal" aria-label={it.description} />
                <span className="min-w-0 flex-1 truncate" dir="auto">{it.description}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground" dir="ltr">{it.quantity} {it.unit}</span>
              </li>
            ))}</ul>
            <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setBoq(null)}>{L("إلغاء", "Cancel")}</Button><Button onClick={() => { update({ items: boq.items.filter((x) => x.keep).map(({ keep: _k, ...x }) => x) }); setBoq(null); }} disabled={!boq.items.some((x) => x.keep)}>{L("اعتماد البنود", "Use these items")}</Button></div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** What this service usually cost on the platform: shown only with at least three awarded projects (never estimated). */
/**
 * «الأسعار المعتادة» (reference image 3): the market's published prices for this category, from the same read layer as
 * the analytics page. Award and list prices apart, never mixed. Never fills the budget by itself: «استخدم الوسيط» is
 * the person's own choice. Hidden unless the part is on for the account in use (the server refuses otherwise).
 */
function PriceHint({ d, update }: { d: SmartDraft; update: (p: Partial<SmartDraft>) => void }) {
  const { L, locale: lang } = useI18n();
  const account = d.buyerOrgId ? `company:${d.buyerOrgId}` : "buyer";
  const status = trpc.marketView.status.useQuery({ account }, { retry: false, staleTime: 300_000 });
  const kind = d.requestType === "supply" ? "supply" : d.requestType === "rental" ? "rental" : d.requestType === "recurring" ? "maintenance" : d.requestType === "service" ? "service" : null;
  const q = trpc.marketView.priceCard.useQuery({ account, categoryId: d.categoryId!, emirateCode: d.emirateCode || null, kind }, { enabled: !!status.data?.price_card, retry: false, staleTime: 300_000 });
  if (!status.data?.price_card || !q.data) return null;
  const { award, list } = q.data;
  const qty = Number(d.quantity);
  const unit = (d.unit || "pcs").toLowerCase();
  const card = (series: SeriesKey, c: NonNullable<typeof award>) => {
    // a total only for a unit price in the same unit as the request: never across units or for lump sums
    const sameUnit = c.basis === "unit" && (c.unit ?? "").split("|")[0].toLowerCase() === unit && qty > 0;
    const total = sameUnit ? Math.round(c.median * qty) : null;
    return (
      <div key={series} className="rounded-lg border border-border bg-card p-3" data-testid={`price-hint-${series}`}>
        <p className="text-xs font-semibold text-muted-foreground">{L(...SERIES_TEXT[series].label)}</p>
        <p className="mt-1 text-foreground">{L("الوسيط", "Median")} <span dir="ltr" className="font-semibold tabular-nums">AED {money(c.median)}</span> <span className="text-xs text-muted-foreground">{basisText(c.basis as "unit" | "lump", c.unit, L, lang)}</span></p>
        <p className="text-xs text-muted-foreground">{L("النطاق المعتاد", "Typical range")} <span dir="ltr" className="tabular-nums">AED {money(c.typicalLow)} – {money(c.typicalHigh)}</span> · {bandText(c.transactions, series, L)}</p>
        {total !== null && <p className="mt-1 text-xs text-foreground" data-testid="price-hint-total">{L(`لكميتك (${qty}): نحو`, `For your quantity (${qty}): about`)} <span dir="ltr" className="tabular-nums">AED {money(total)}</span> {L("حسب الوسيط", "at the median")}</p>}
        {c.fellBack && d.emirateCode && <p className="mt-1 text-[11px] text-muted-foreground">{L("لا تكفي بيانات إمارتك، فهذا سعر جميع الإمارات.", "Not enough data for your emirate, so this is the all-emirates price.")}</p>}
        <SourceLine className="mt-2" series={series} period={c.period} basis={c.basis as "unit" | "lump"} unit={c.unit} builtAt={q.data.release?.builtAt} />
        {series === "award" && total !== null && (
          <button type="button" className="mt-2 text-xs font-medium text-teal-700 hover:underline dark:text-teal-300" onClick={() => update({ budget: String(total) })} data-testid="price-hint-use">{L("استخدم الوسيط كميزانية تقديرية", "Use the median as the estimated budget")}</button>
        )}
      </div>
    );
  };
  return (
    <div className="rounded-xl border border-teal/30 bg-teal/5 p-3 text-sm" data-testid="price-hint">
      <p className="flex flex-wrap items-center gap-1.5 font-semibold text-foreground"><Wallet className="size-4 text-teal" aria-hidden />{L("الأسعار المعتادة لهذه الخدمة", "Usual prices for this service")}<DemoBadge show={q.data.demo} /></p>
      {!award && !list ? <NotEnoughData /> : <div className="mt-2 grid gap-2 sm:grid-cols-2">{award && card("award", award)}{list && card("list", list)}</div>}
      <p className="mt-2 text-[11px] text-muted-foreground">{L("للاسترشاد فقط، ولست ملزماً باختيار الأرخص. الميزانية لا تُعبّأ تلقائياً.", "A guide only; you are not obliged to choose the cheapest. The budget is never filled in for you.")}</p>
      <IndicativeNote />
    </div>
  );
}

/** Personal: how the offers come in. Best price is the default; urgent within hours; or together with neighbours. */
function HowChoice({ d, update }: { d: SmartDraft; update: (p: Partial<SmartDraft>) => void }) {
  const { L } = useI18n();
  const urgentOk = canBeUrgent(d);
  const groupOk = canBeGroup(d);
  const how = d.how ?? (d.emergencyHours ? "urgent" : "best");
  const units = Math.max(1, Math.round(Number(d.quantity) || 1));
  const opts = [
    ["best", Wallet, L("أفضل سعر", "Best price"), L("تصلك عروض المزودين المطابقين خلال المدة التي تحددها، وتختار الأنسب.", "Matching providers send offers within the period you set; you choose the best fit."), true],
    ["urgent", Siren, L("طلب عاجل", "Urgent"), L("للطوارئ: تصلك العروض خلال 2 أو 4 أو 6 ساعات.", "For emergencies: offers within 2, 4 or 6 hours."), urgentOk],
    ["group", Users, L("مع الجيران", "With neighbours"), L("اجمع طلبك مع جيرانك في البناية أو المجمع لسعر أفضل.", "Join with neighbours in the building or compound for a better price."), groupOk],
  ] as const;
  return (
    <ReviewRow icon={ClipboardList} title={L("كيف تريد استقبال العروض؟", "How would you like to receive offers?")}>
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" data-testid="how-choice">
        {opts.map(([v, Icon, t, b, ok]) => (
          <button key={v} type="button" role="radio" aria-checked={how === v} disabled={!ok} data-testid={`how-${v}`}
            onClick={() => update(v === "best" ? { how: "best", emergencyHours: 0, group: null } : v === "urgent" ? { how: "urgent", emergencyHours: d.emergencyHours || 4, group: null } : { how: "group", emergencyHours: 0, group: d.group ?? { units, waitHours: 48 }, answers: { ...d.answers, deadlineDays: Number(d.answers.deadlineDays || 0) >= 14 ? d.answers.deadlineDays : "14" } })}
            className={cn("rounded-xl border p-3 text-start disabled:cursor-not-allowed disabled:opacity-50", how === v ? (v === "urgent" ? "border-red-400 bg-red-50/60 dark:bg-red-400/10" : "border-teal bg-accent") : "border-border hover:border-teal/50")}>
            <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">{how === v ? <Check className="size-4 text-teal" aria-hidden /> : <Icon className="size-4 text-teal" aria-hidden />}{t}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{b}</span>
          </button>
        ))}
      </div>
      {!groupOk && !d.buyerOrgId && <p className="mt-2 text-[11px] text-muted-foreground">{L("الطلب مع الجيران متاح لطلب خدمة واحدة مفتوح للمزودين المطابقين (بدون دعوة وبدون بنود متعددة).", "With neighbours works for one service open to matching providers (no invitation, no multiple items).")}</p>}
      {how === "urgent" && urgentOk && <div className="mt-3"><UrgentRow hours={d.emergencyHours ?? 0} emirate={!!d.emirateCode} onChange={(h) => update(h ? { emergencyHours: h } : { emergencyHours: 0, how: "best" })} /></div>}
      {how === "group" && groupOk && d.group && (
        <div className="mt-3 space-y-3 rounded-xl border border-teal/30 bg-teal/5 p-3 sm:p-4" data-testid="group-setup">
          <label className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{L("عدد وحداتك أنت", "Your own units")}</span>
            <Input type="number" min={1} max={200} value={d.group.units} onChange={(e) => update({ group: { ...d.group!, units: Math.min(200, Math.max(1, Number(e.target.value) || 1)) } })} className="h-9 w-24" dir="ltr" data-testid="group-units-input" />
            <span className="text-xs text-muted-foreground">{L("مثل عدد المكيفات في شقتك", "e.g. the AC units in your flat")}</span>
          </label>
          <label className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{L("مدة الانضمام واستقبال العروض", "Joining and offers period")}</span>
            <select value={d.answers.deadlineDays || "14"} onChange={(e) => update({ answers: { ...d.answers, deadlineDays: e.target.value } })} className="h-9 rounded-lg border border-input bg-card px-2" data-testid="group-days">{["7", "14", "21", "30"].map((n) => <option key={n} value={n}>{L(Number(n) > 10 ? `${n} يوماً` : `${n} أيام`, `${n} days`)}</option>)}</select>
            <span className="text-xs text-muted-foreground">{L("مدة أطول تعطي جيرانك وقتاً أكبر للانضمام", "A longer period gives neighbours more time to join")}</span>
          </label>
          <ul className="space-y-1 text-xs leading-relaxed text-muted-foreground">
            <li>• {L("بعد الحفظ تحصل على رابط ورمز QR لمشاركتهما عبر واتساب أو مجموعة البناية.", "After saving you get a link and a QR code to share on WhatsApp or the building group.")}</li>
            <li>• {L("يضيف كل جار وحداته وعنوانه الخاص، ولا يرى أحد عنوان غيره.", "Each neighbour adds their units and own address; nobody sees another's address.")}</li>
            <li>• {L("يُنشر الطلب فوراً، ويستطيع الجيران الانضمام قبل الترسية حتى إغلاق العروض.", "The request is published at once; neighbours can join until offers close.")}</li>
            <li>• {L("يقدّم المزودون سعراً للوحدة، ويُحسب الإجمالي من العدد النهائي للوحدات.", "Providers quote a unit price; the total follows the final number of units.")}</li>
            <li>• {L("بعد الترسية يحصل كل مشارك على عقده ومشروعه، ويدفع حصته ويقيّم بنفسه.", "After award each member gets their own contract and project, pays their share and rates on their own.")}</li>
          </ul>
        </div>
      )}
    </ReviewRow>
  );
}

/** Every option of the full request editor stays one click away, without crowding the quick request. */
function AdvancedOptions({ company, busy, onOpen }: { company: boolean; busy: boolean; onOpen: () => void }) {
  const { L } = useI18n();
  const [open, setOpen] = useState(false);
  const items = [
    L("بنود متعددة بمواصفات وكميات، واستيراد جدول كميات", "Several items with specs and quantities, and importing a bill of quantities"),
    L("زيارة الموقع قبل التسعير ومواعيدها", "A site visit before pricing, and its times"),
    L("شروط الدفع وخطة دفعات على مراحل", "Payment terms and a staged payment plan"),
    L("مدة الضمان، والسماح بالبدائل، والترسية الجزئية", "Warranty period, alternatives and partial award"),
    L("معايير تقييم العروض وأوزانها", "Offer evaluation criteria and weights"),
    L("من يقدّم: الجميع أو بالدعوة أو الموردون المعتمدون", "Who may offer: everyone, by invitation or approved suppliers"),
    ...(company ? [L("المزاد العكسي: المواعيد، أقل تخفيض، التمديد التلقائي", "Reverse auction: times, minimum decrement, automatic extension")] : []),
    L("بيانات التواصل وطريقة التنفيذ وملاحظات الوصول", "Contact details, delivery mode and access notes"),
  ];
  return (
    <section className="rounded-xl border border-dashed border-border bg-card p-3.5 sm:p-4" data-testid="advanced-options">
      <button type="button" className="flex w-full items-center gap-2 text-start" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Wrench className="size-4 text-teal" aria-hidden /><span className="text-sm font-semibold text-foreground">{L("خيارات متقدمة", "Advanced options")}</span>
        <span className="text-xs text-muted-foreground">{L("(اختيارية)", "(optional)")}</span>
        <ChevronDown className={cn("ms-auto size-4 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && <div className="mt-3 space-y-3">
        <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">{items.map((x) => <li key={x} className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-teal" aria-hidden />{x}</li>)}</ul>
        <Button variant="outline" size="sm" disabled={busy} onClick={onOpen} data-testid="advanced-open">{L("حفظ وفتح المحرر الكامل", "Save and open the full editor")}</Button>
        <p className="text-[11px] text-muted-foreground">{L("يُحفظ طلبك كمسودة بكل ما كتبته، وتكمل الخيارات ثم تنشر من المحرر.", "Your request is saved as a draft with everything you wrote; you finish the options and publish from the editor.")}</p>
      </div>}
    </section>
  );
}

/** Always on top of the request: whose request this is, with a way to change it. */
function IdentityBar({ company, onChange }: { company: string | null; onChange?: () => void }) {
  const { L } = useI18n();
  return (
    <div data-testid="identity-bar" data-kind={company ? "company" : "personal"} className={cn("mb-5 flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm", company ? "bg-navy text-white dark:bg-teal/20 dark:text-foreground" : "border border-teal/30 bg-teal/5 text-foreground")}>
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", company ? "bg-white/15" : "bg-teal/15 text-teal")}>{company ? <Building2 className="size-4" aria-hidden /> : <User className="size-4" aria-hidden />}</span>
      <span className="min-w-0 flex-1 leading-snug">
        <span className="block font-semibold">{company ? L(`طلب باسم شركة ${company}`, `Request for ${company}`) : L("طلب شخصي باسمك", "A personal request in your name")}</span>
        <span className={cn("block text-xs", company ? "text-white/75 dark:text-muted-foreground" : "text-muted-foreground")}>{company ? L("يمر بموافقات الشركة ويُحسب على فرعها ومركز تكلفتها.", "Goes through the company's approvals, charged to its branch and cost center.") : L("لا علاقة لشركتك به ولا يظهر في طلباتها.", "Nothing to do with your company; not in its requests.")}</span>
      </span>
      {onChange && <button type="button" data-testid="identity-change" onClick={onChange} className={cn("shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium underline-offset-4 hover:underline", company ? "text-white" : "text-teal")}>{L("غيّر", "Change")}</button>}
    </div>
  );
}

function Fact({ icon: Icon, label, children }: { icon: typeof MapPin; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3">
      <dt className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="size-3.5 text-teal" aria-hidden />{label}</dt>
      <dd className="flex flex-wrap items-center">{children}</dd>
    </div>
  );
}

function ReviewRow({ icon: Icon, title, action, children }: { icon: typeof MapPin; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-3.5 sm:p-4">
      <div className="mb-2 flex items-center gap-2"><Icon className="size-4 text-teal" aria-hidden /><h3 className="text-sm font-semibold text-foreground">{title}</h3><span className="ms-auto">{action}</span></div>
      {children}
    </section>
  );
}
