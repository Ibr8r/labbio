import { useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { Building2, CalendarClock, ClipboardList, FileSearch, FileSpreadsheet, HelpCircle, Layers, Package, RefreshCw, Scale, Star, Truck, Wrench, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { errMsg } from "@/lib/format";
import type { StartCard } from "@/lib/guestDraft";
import { REPEATABLE_STATUSES, RepeatRequestButton } from "@/pages/buyer/RepeatRequest";

type Card = { key: StartCard; icon: LucideIcon; title: string; hint: string; tag?: string };

/** What each start card means for the request (type, kind, company purchase shape, how offers come in). */
export const START_CARD_EFFECT: Record<StartCard, { requestType?: "service" | "recurring" | "supply" | "rental"; kind?: "service" | "supply" | "procurement"; companyType?: "single" | "items" | "tender"; sealed?: boolean; invite?: boolean }> = {
  service: { requestType: "service", companyType: "single" },
  recurring: { requestType: "recurring", companyType: "single" },
  supply: { requestType: "supply", kind: "supply", companyType: "items" },
  rental: { requestType: "rental", companyType: "single" },
  favorites: { requestType: "service", invite: true },
  phased: { requestType: "service", companyType: "single" },
  rfq: { requestType: "supply", companyType: "items" },
  rfp: { requestType: "service", companyType: "single", sealed: true },
  tender: { requestType: "service", companyType: "tender" },
  unsure: {},
};

/** The heading of the description step, by the card chosen. */
export function startCardTitle(card: StartCard | undefined, company: boolean, L: (ar: string, en: string) => string): string {
  switch (card) {
    case "service": return company ? L("خدمة أو أعمال للشركة", "A service or works for the company") : L("خدمة لمرة واحدة", "A one-off service");
    case "recurring": return company ? L("عقد صيانة للشركة", "A maintenance contract for the company") : L("صيانة دورية", "Regular maintenance");
    case "supply": return company ? L("توريد مواد أو أجهزة", "Supply of materials or equipment") : L("شراء منتجات", "Buying products");
    case "rental": return L("استئجار معدات أو أجهزة", "Hiring equipment");
    case "favorites": return L("طلب من مزوّد تعاملت معه", "A request to a provider you know");
    case "phased": return L("مشروع على مراحل", "A project in phases");
    case "rfq": return L("طلب عروض أسعار (RFQ)", "Request for quotation (RFQ)");
    case "rfp": return L("طلب عروض فنية ومالية (RFP)", "Request for proposal (RFP)");
    case "tender": return L("مناقصة رسمية: صف المشروع", "Formal tender: describe the project");
    default: return company ? L("طلب شراء للشركة", "Company purchase request") : L("صف ما تحتاجه", "Describe what you need");
  }
}

/**
 * Step 1 of a new request: what kind of request it is, as large cards. A personal request and a company purchase
 * have different cards; «لست متأكداً» goes straight to the description and the reading suggests the type.
 */
export function RequestTypeCards({ company, canTender, hasFavorites, onPick }: { company: boolean; canTender: boolean; hasFavorites: boolean; onPick: (c: StartCard) => void }) {
  const { L } = useI18n();
  const [formal, setFormal] = useState(false);
  const personal: Card[] = [
    { key: "service", icon: Wrench, title: L("خدمة لمرة واحدة", "A one-off service"), hint: L("تصليح، تركيب، تنظيف، نقل، تشطيب…", "Repair, installation, cleaning, moving, fit-out…"), tag: L("الأكثر طلباً", "Most requested") },
    { key: "recurring", icon: RefreshCw, title: L("صيانة دورية", "Regular maintenance"), hint: L("عقد صيانة بزيارات منتظمة: مكيفات، مسابح، حدائق، مكافحة حشرات…", "A contract with regular visits: AC, pools, gardens, pest control…") },
    { key: "supply", icon: Package, title: L("شراء منتجات", "Buying products"), hint: L("أجهزة أو مواد بكميات محددة، مع التوصيل.", "Equipment or materials in set quantities, delivered.") },
    { key: "rental", icon: Truck, title: L("استئجار معدات", "Hiring equipment"), hint: L("معدات أو أجهزة لمدة محددة: سقالات، مولدات، رافعات…", "Equipment for a set period: scaffolding, generators, lifts…") },
    ...(hasFavorites ? [{ key: "favorites" as const, icon: Star, title: L("من مزوّد تعاملت معه", "From a provider you know"), hint: L("يصل الطلب لمزوديك المفضلين فقط.", "Only your favourite providers receive it.") }] : []),
  ];
  const companyCards: Card[] = [
    { key: "service", icon: Wrench, title: L("خدمة أو أعمال", "A service or works"), hint: L("صيانة، تركيب، تجهيز، أعمال لمرة واحدة.", "Maintenance, installation, fit-out, one-off works.") },
    { key: "recurring", icon: RefreshCw, title: L("عقد صيانة", "A maintenance contract"), hint: L("خدمة على مدة بزيارات وفواتير دورية.", "A service over time with visits and period billing.") },
    { key: "supply", icon: FileSpreadsheet, title: L("توريد", "Supply"), hint: L("مواد أو أجهزة، ويمكنك رفع جدول كميات Excel.", "Materials or equipment; you can upload an Excel bill of quantities.") },
    { key: "phased", icon: Layers, title: L("مشروع على مراحل", "A project in phases"), hint: L("أعمال تُسلَّم على مراحل، لكل مرحلة دفعتها.", "Works delivered in phases, each with its payment.") },
    { key: "rental", icon: Truck, title: L("استئجار معدات", "Hiring equipment"), hint: L("معدات أو أجهزة لمدة محددة.", "Equipment for a set period.") },
    { key: "rfq", icon: Scale, title: L("طلب رسمي", "A formal request"), hint: L("طلب عروض أسعار، أو عروض فنية ومالية، أو مناقصة.", "Request for quotation, for proposal, or a tender.") },
  ];
  if (company && formal) {
    const subs: Card[] = [
      { key: "rfq", icon: FileSpreadsheet, title: L("طلب عروض أسعار (RFQ)", "Request for quotation (RFQ)"), hint: L("بنود وكميات واضحة، ويُقارَن السعر لكل بند.", "Clear items and quantities; prices compared per item.") },
      { key: "rfp", icon: FileSearch, title: L("طلب عروض فنية ومالية (RFP)", "Request for proposal (RFP)"), hint: L("عروض مغلقة، وتحدد معايير التقييم وأوزانها في الخطوة التالية.", "Sealed offers; you set the evaluation criteria and weights next.") },
      ...(canTender ? [{ key: "tender" as const, icon: Building2, title: L("مناقصة رسمية", "A formal tender"), hint: L("تأهيل مسبق، ملاحق، ضمان عطاء ولجنة تقييم.", "Prequalification, addenda, bid bond and a committee.") }] : []),
    ];
    return (
      <div className="mt-6" data-testid="formal-cards">
        <p className="mb-3 text-sm font-semibold text-foreground">{L("أي نوع من الطلبات الرسمية؟", "Which kind of formal request?")}</p>
        <CardGrid cards={subs} onPick={onPick} />
        <button type="button" className="mt-4 text-sm text-muted-foreground underline underline-offset-4" onClick={() => setFormal(false)}>{L("رجوع إلى الأنواع", "Back to the types")}</button>
      </div>
    );
  }
  return (
    <div className="mt-6" data-testid="type-cards">
      <CardGrid cards={company ? companyCards : personal} onPick={(k) => (company && k === "rfq" ? setFormal(true) : onPick(k))} />
      <button type="button" data-testid="type-unsure" onClick={() => onPick("unsure")} className="mt-3 flex w-full items-center gap-3 rounded-2xl border border-dashed border-border p-4 text-start transition hover:border-teal">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground"><HelpCircle className="size-5" aria-hidden /></span>
        <span><span className="block text-sm font-semibold text-foreground">{L("لست متأكداً", "Not sure")}</span><span className="block text-xs text-muted-foreground">{L("اكتب ما تحتاجه بكلماتك، وسنقترح النوع والتصنيف المناسبين.", "Write what you need in your own words; we suggest the type and category.")}</span></span>
      </button>
    </div>
  );
}

function CardGrid({ cards, onPick }: { cards: Card[]; onPick: (k: StartCard) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {cards.map((c) => (
        <button key={c.key} type="button" data-testid={`type-${c.key}`} onClick={() => onPick(c.key)} className="group relative rounded-2xl border-2 border-border bg-card p-4 text-start transition hover:border-teal focus-visible:border-teal">
          <span className="grid size-10 place-items-center rounded-xl bg-teal/10 text-teal"><c.icon className="size-5" aria-hidden /></span>
          {c.tag && <span className="absolute end-3 top-3 rounded-full bg-teal/10 px-2 py-0.5 text-[11px] font-medium text-teal">{c.tag}</span>}
          <span className="mt-3 block text-base font-semibold text-foreground">{c.title}</span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{c.hint}</span>
        </button>
      ))}
    </div>
  );
}

/** Above the cards: start again from what you did before (personal: a past request; company: a template). */
export function StartShortcuts({ orgId }: { orgId: string | null }) {
  const { L, t } = useI18n();
  const [, nav] = useLocation();
  const mine = trpc.request.mine.useQuery({ page: 1, pageSize: 20, account: "buyer" }, { enabled: !orgId, retry: false });
  const templates = trpc.requestTemplate.list.useQuery({ orgId: orgId ?? "" }, { enabled: !!orgId, retry: false });
  const use = trpc.requestTemplate.use.useMutation({
    onSuccess: (r) => { nav(`/company/requests/${r.id}/edit?publish=1`); toast.success(L("جهّزنا مسودة من القالب بموعد عروض بعد 7 أيام. راجعها ثم انشرها.", "A draft is ready from the template, with offers closing in 7 days. Check it, then publish.")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (orgId) {
    const list = (templates.data ?? []).slice(0, 3);
    if (!list.length) return null;
    return (
      <div className="mt-6 rounded-2xl border border-border bg-muted/30 p-4" data-testid="start-templates">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><ClipboardList className="size-4 text-teal" aria-hidden />{L("ابدأ من قالب شركتك", "Start from a company template")}</p>
        <ul className="mt-2 space-y-2">{list.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate" dir="auto">{x.name}<span className="text-xs text-muted-foreground"> · {L(`استُخدم ${x.useCount} مرة`, `used ${x.useCount}×`)}</span></span>
            <Button size="sm" variant="outline" disabled={use.isPending} onClick={() => use.mutate({ templateId: x.id })}>{use.isPending && use.variables?.templateId === x.id ? <Spinner /> : null}{L("استخدمه", "Use it")}</Button>
          </li>
        ))}</ul>
      </div>
    );
  }
  const past = (mine.data?.items ?? []).filter((r) => REPEATABLE_STATUSES.includes(r.status) && !r.buyerOrgId).slice(0, 3);
  if (!past.length) return null;
  return (
    <div className="mt-6 rounded-2xl border border-border bg-muted/30 p-4" data-testid="start-repeat">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><CalendarClock className="size-4 text-teal" aria-hidden />{L("اطلب مجدداً ما طلبته سابقاً", "Request again what you asked for before")}</p>
      <ul className="mt-2 space-y-2">{past.map((r) => (
        <li key={r.id} className={cn("flex flex-wrap items-center justify-between gap-2 text-sm")}>
          <span className="min-w-0 flex-1 truncate" dir="auto">{r.title}</span>
          <RepeatRequestButton id={r.id} canInvite={r.status === "completed"} />
        </li>
      ))}</ul>
    </div>
  );
}

/** The personal start cards a link can open with: /request?card=… */
export const QUICK_START_CARDS = ["service", "recurring", "supply", "rental"] as const;

/** «ابدأ بسرعة» on the personal dashboard: each card opens the request with its type already chosen. */
export function QuickStartCards({ hrefFor }: { hrefFor: (card: StartCard) => string }) {
  const { L } = useI18n();
  const cards: Array<{ key: StartCard; icon: LucideIcon; title: string }> = [
    { key: "service", icon: Wrench, title: L("خدمة لمرة واحدة", "A one-off service") },
    { key: "recurring", icon: RefreshCw, title: L("صيانة دورية", "Regular maintenance") },
    { key: "supply", icon: Package, title: L("شراء منتجات", "Buying products") },
    { key: "rental", icon: Truck, title: L("استئجار معدات", "Hiring equipment") },
  ];
  return (
    <section className="surface p-4" data-testid="quick-start" aria-labelledby="quick-start-h">
      <h2 id="quick-start-h" className="mb-3 font-semibold">{L("ابدأ بسرعة", "Quick start")}</h2>
      <div className="grid grid-cols-2 gap-2">
        {cards.map((c) => {
          const I = c.icon;
          return (
            <Link key={c.key} href={hrefFor(c.key)} data-testid={`quick-${c.key}`} className="flex items-center gap-2 rounded-xl border border-border px-3 py-3 text-sm font-medium transition-colors hover:border-teal hover:bg-muted/50">
              <I className="size-5 shrink-0 text-teal" aria-hidden /><span className="min-w-0">{c.title}</span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
