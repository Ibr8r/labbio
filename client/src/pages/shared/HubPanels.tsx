/**
 * What the project page shows in place instead of sending the person to another page: the original request, the
 * accepted offer, and the invoices, disputes and conversations of the project. The full records are the existing
 * pages' own components (ContractDetail, InvoiceDetail, DisputeDetail, MessageThread) with their own permissions.
 */
import { type ReactNode } from "react";
import { Link } from "wouter";
import { ChevronDown, Download, ExternalLink } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate } from "@/lib/format";
import { fileUrl } from "@/lib/upload";
import { ErrorState, KV, Money, Num, Section, SkeletonRows } from "@/components/app/ui";
import { PaymentPlanView } from "@/components/app/PaymentPlan";
import type { PaymentPlan } from "@shared/paymentPlan";
import { OverviewPanel } from "../buyer/RequestSections";
import { useBuyerCatalog } from "../buyer/_shared";
import type { ProjectData } from "./common";

type Snap = {
  request?: { description?: string | null; paymentTerms?: string | null; startDate?: string | null };
  quotation?: { quoteNo?: string; inclusions?: string | null; exclusions?: string | null; alternatives?: string | null; notes?: string | null; timelineDays?: number | null; warrantyMonths?: number | null; paymentTerms?: string | null; paymentPlan?: PaymentPlan | null };
  items?: Array<{ itemNo?: number; description: string; quantity: string; unit?: string | null; unitPrice: string; taxRatePct: string; lineTotal: string }>;
};
const snapOf = (d: ProjectData) => (d.contract.snapshot ?? {}) as Snap;

/** Records of one kind: a press opens one in place, below its own line; one record alone is open from the start. */
export function InlineRecords({ rows, open, onOpen, children, testId }: {
  rows: Array<{ id: string; head: ReactNode }>;
  /** undefined: nothing chosen yet; "" : closed by the person */
  open: string | undefined; onOpen: (id: string) => void;
  children: (id: string) => ReactNode; testId: string;
}) {
  const current = open ?? (rows.length === 1 ? rows[0].id : "");
  return <ul className="space-y-3" data-testid={testId}>
    {rows.map((x) => {
      const on = x.id === current;
      return <li key={x.id} className={`rounded-xl border ${on ? "border-primary/50" : "border-border"}`} data-open={on ? "1" : "0"}>
        <button type="button" aria-expanded={on} onClick={() => onOpen(on ? "" : x.id)} data-testid={`${testId}-row`}
          className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-4 py-3 text-start text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {x.head}<ChevronDown className={`ms-auto size-4 shrink-0 text-muted-foreground transition-transform ${on ? "rotate-180" : ""}`} aria-hidden />
        </button>
        {on && <div className="border-t border-border p-3 sm:p-4">{children(x.id)}</div>}
      </li>;
    })}
  </ul>;
}

function ItemsTable({ d }: { d: ProjectData }) {
  const { t, L } = useI18n();
  const cur = d.contract.currency;
  const items = snapOf(d).items ?? [];
  if (!items.length) return null;
  return <div className="scroll-x"><table className="w-full min-w-[32rem] text-sm">
    <thead className="text-xs text-muted-foreground"><tr>{[L("البند", "Item"), L("الكمية", "Quantity"), L("سعر الوحدة", "Unit price"), L("الضريبة", "VAT"), t("m.total")].map((h) => <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>)}</tr></thead>
    <tbody>{items.map((it, i) => <tr key={i} className="border-t border-border"><td className="px-3 py-2.5 font-medium">{it.description}</td><td className="px-3 py-2.5"><Num>{Number(it.quantity)}</Num> {it.unit}</td><td className="px-3 py-2.5"><Money value={it.unitPrice} currency={cur} /></td><td className="px-3 py-2.5"><Num>{Number(it.taxRatePct)}%</Num></td><td className="px-3 py-2.5 font-medium"><Money value={it.lineTotal} currency={cur} /></td></tr>)}</tbody>
  </table></div>;
}

/** The buyer sees the whole request; the other side sees what was agreed from it and the request's files. */
export function RequestPanel({ d, base }: { d: ProjectData; base: string }) {
  return d.side === "buyer" ? <BuyerRequest d={d} base={base} /> : <AgreedRequest d={d} />;
}

function BuyerRequest({ d, base }: { d: ProjectData; base: string }) {
  const { L } = useI18n();
  const q = trpc.request.get.useQuery({ id: d.request.id }, { retry: false });
  const categories = useBuyerCatalog();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  if (q.isLoading) return <SkeletonRows rows={5} />;
  // a neighbour's share of a group request: the request itself belongs to its organizer
  if (q.error || !q.data) return <AgreedRequest d={d} />;
  return <div className="space-y-4">
    <OverviewPanel request={q.data} categories={categories.data} regions={regions.data} base={base} full />
    <Link href={`${base}/requests/${d.request.id}?tab=offers`} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline" data-testid="hub-all-offers"><ExternalLink className="size-4" aria-hidden />{L("كل العروض التي وصلت على الطلب (صفحة الطلب)", "All offers received (request page)")}</Link>
  </div>;
}

function AgreedRequest({ d }: { d: ProjectData }) {
  const { L, locale } = useI18n();
  const s = snapOf(d);
  const view = trpc.request.providerView.useQuery({ id: d.request.id }, { enabled: d.side === "provider", retry: false });
  const files = view.data?.attachments ?? [];
  const address = d.request.privateAddress as { line1?: string; notes?: string } | null;
  return <div className="space-y-4">
    <Section title={L("الطلب الأصلي", "Original request")} description={<Num>{d.request.requestNo}</Num>}>
      <p className="font-semibold" dir="auto">{d.request.title}</p>
      {s.request?.description && <p className="mt-2 whitespace-pre-line text-sm leading-relaxed" dir="auto">{s.request.description}</p>}
      <KV className="mt-4" items={[
        ...(d.request.city ? [{ k: L("المدينة", "City"), v: d.request.city }] : []),
        ...(address?.line1 ? [{ k: L("العنوان", "Address"), v: <span className="whitespace-pre-line">{address.line1}{address.notes ? `\n${address.notes}` : ""}</span> }] : []),
        ...(s.request?.startDate ? [{ k: L("تاريخ البدء المطلوب", "Requested start"), v: fmtDate(s.request.startDate, locale) }] : []),
        ...(s.request?.paymentTerms ? [{ k: L("شروط الدفع", "Payment terms"), v: s.request.paymentTerms }] : []),
      ]} />
    </Section>
    <Section title={L("البنود المتفق عليها", "Agreed items")}><ItemsTable d={d} /></Section>
    {files.length > 0 && <Section title={L("مرفقات الطلب", "Request files")}><ul className="divide-y divide-border">{files.map((f) => <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-sm"><span className="truncate">{f.displayName}</span><a href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-primary"><Download className="size-4" aria-hidden />{L("تنزيل", "Download")}</a></li>)}</ul></Section>}
  </div>;
}

/** The accepted offer as the contract keeps it; its money adds up as project.finance works it out (V9). */
export function OfferPanel({ d }: { d: ProjectData }) {
  const { L } = useI18n();
  const fin = trpc.project.finance.useQuery({ id: d.id });
  const s = snapOf(d);
  const o = s.quotation;
  const cur = d.contract.currency;
  const b = fin.data && !fin.data.restricted ? fin.data.offer?.breakdown : undefined;
  const sums: Array<[string, string | null | undefined]> = b ? [
    [L("البنود بعد الخصم (قبل الضريبة)", "Items after discount (before VAT)"), b.itemsNet],
    ...(b.transportNet != null || b.installationNet != null
      ? [[L("رسوم النقل (قبل الضريبة)", "Transport (before VAT)"), b.transportNet], [L("رسوم التركيب (قبل الضريبة)", "Installation (before VAT)"), b.installationNet]] as Array<[string, string | null]>
      : [[L("رسوم النقل والتركيب (قبل الضريبة)", "Transport and installation (before VAT)"), b.feesNet]] as Array<[string, string | null]>),
    [L("الضريبة", "VAT"), b.tax],
  ] : [];
  const texts = [[L("يشمل العرض", "Included"), o?.inclusions], [L("لا يشمل", "Not included"), o?.exclusions], [L("بدائل", "Alternatives"), o?.alternatives], [L("ملاحظات المزوّد", "Provider's notes"), o?.notes]].filter(([, v]) => v) as Array<[string, string]>;
  return <div className="space-y-4">
    <Section title={L("العرض المعتمد", "Accepted offer")} description={o?.quoteNo ? <Num>{o.quoteNo}</Num> : undefined}>
      <ItemsTable d={d} />
      {b && <dl className="mt-3 ms-auto max-w-md divide-y divide-border rounded-xl border border-border text-sm" data-testid="hub-offer-total">
        {sums.filter(([, v]) => v != null && Number(v) !== 0).map(([k, v]) => <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}</dt><dd><Money value={v!} currency={cur} /></dd></div>)}
        <div className="flex justify-between gap-3 px-3 py-2 font-bold"><dt>{L("إجمالي العرض", "Offer total")}</dt><dd><Money value={b.total} currency={cur} /></dd></div>
      </dl>}
    </Section>
    <Section title={L("شروط العرض", "Offer terms")}>
      <KV items={[
        { k: L("مدة التنفيذ", "Time to complete"), v: o?.timelineDays != null ? <><Num>{o.timelineDays}</Num> {L("يوم", "days")}</> : "—" },
        { k: L("الضمان", "Warranty"), v: o?.warrantyMonths ? <><Num>{o.warrantyMonths}</Num> {L("شهر", "months")}</> : "—" },
        { k: L("شروط الدفع", "Payment terms"), v: o?.paymentTerms || s.request?.paymentTerms || "—" },
        ...(o?.paymentPlan ? [{ k: L("خطة الدفعات", "Payment plan"), v: <PaymentPlanView plan={o.paymentPlan} items={(s.items ?? []).map((it, i) => ({ itemNo: it.itemNo ?? i + 1, description: it.description }))} /> }] : []),
      ]} />
      {texts.map(([k, v]) => <div key={k} className="mt-4"><p className="text-xs text-muted-foreground">{k}</p><p className="mt-1 whitespace-pre-line text-sm" dir="auto">{v}</p></div>)}
    </Section>
    {fin.error && <ErrorState error={fin.error} onRetry={() => void fin.refetch()} />}
  </div>;
}
