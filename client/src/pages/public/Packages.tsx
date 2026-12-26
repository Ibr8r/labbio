import { useMemo, useState } from "react";
import { lineAmounts } from "@shared/money";
import { Link, useLocation, useParams } from "wouter";
import { toast } from "sonner";
import { CalendarDays, Check, Clock, LogIn, MapPin, Package, Search, ShieldCheck, Star } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Field, Money, Note, PageHeader, PageSkeleton, Section, SimpleSelect, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate } from "@/lib/format";
import { newClientRef } from "@/lib/guestDraft";
import { SitePicker } from "@/pages/buyer/Sites";

const ORDER_ROLES = ["owner", "manager", "procurement"];

function Stars({ rating, count }: { rating: number | null; count: number }) {
  const { L } = useI18n();
  if (!rating) return <span className="text-xs text-muted-foreground">{L("جديد على المنصة", "New on the platform")}</span>;
  return <span className="inline-flex items-center gap-1 text-xs"><Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden /><span dir="ltr">{rating.toFixed(1)}</span><span className="text-muted-foreground">({count})</span></span>;
}

/** /packages — fixed-price services offered by verified providers, ordered directly without a tender. */
export default function PackagesBrowse() {
  const { L } = useI18n();
  const [emirate, setEmirate] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const list = trpc.servicePackage.browse.useQuery({ emirateCode: emirate || undefined, q: query || undefined, limit: 60 });
  return <div className="container max-w-5xl py-8">
    <PageHeader title={L("باقات بسعر ثابت", "Fixed-price packages")} subtitle={L("خدمات جاهزة من مزوّدين موثّقين بسعر معلن. اطلبها مباشرة دون انتظار العروض، أو انشر طلبك ليتنافس عليه المزوّدون.", "Ready services from verified providers at a listed price. Order directly without waiting for offers, or post your request for providers to compete on it.")}
      actions={<Button variant="outline" asChild><Link href="/request">{L("انشر طلباً للعروض", "Post a request for offers")}</Link></Button>} />
    <form className="mb-5 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
      <div className="w-44"><SimpleSelect value={emirate} onChange={setEmirate} options={[{ value: "", label: L("كل الإمارات", "All emirates") }, ...EMIRATE_PLACES.map((x) => ({ value: x.code, label: L(x.ar, x.en) }))]} ariaLabel={L("الإمارة", "Emirate")} /></div>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("ابحث: تنظيف مكيف، صيانة…", "Search: AC cleaning, maintenance…")} className="h-9 max-w-xs" aria-label={L("بحث", "Search")} />
      <Button type="submit" size="sm" variant="outline"><Search className="size-4" />{L("بحث", "Search")}</Button>
    </form>
    {list.isLoading ? <SkeletonRows rows={4} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length
      ? <EmptyState icon={<Package className="size-6" />} title={L("لا باقات مطابقة الآن", "No matching packages now")} hint={L("جرّب إمارة أخرى، أو انشر طلبك ليصل للمزوّدين المطابقين.", "Try another emirate, or post your request to reach matching providers.")} action={<Button asChild><Link href="/request">{L("انشر طلباً", "Post a request")}</Link></Button>} />
      : <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="packages-browse">{list.data.map((p) => <li key={p.id} className="surface flex flex-col p-4">
        <p className="text-xs text-muted-foreground">{p.category ? L(p.category.nameAr, p.category.nameEn) : ""}</p>
        <Link href={`/packages/${p.id}`} className="mt-1 font-semibold text-navy hover:text-teal dark:text-white">{p.title}</Link>
        <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{p.description}</p>
        <div className="mt-3 flex items-center justify-between gap-2 text-sm"><span className="font-medium">{p.provider.name}</span><Stars rating={p.provider.rating} count={p.provider.reviewCount} /></div>
        <div className="mt-auto flex items-end justify-between gap-2 pt-3">
          <p className="text-lg font-bold"><Money value={p.price} currency={p.currency} /><span className="block text-[11px] font-normal text-muted-foreground">/ {p.unitLabel || L("الطلب", "order")} · {L("قبل الضريبة", "before VAT")}</span></p>
          {p.provider.busy ? <Tag tone="gold">{L("مشغول حالياً", "Busy now")}</Tag> : <Button size="sm" asChild><Link href={`/packages/${p.id}`}>{L("اطلب", "Order")}</Link></Button>}
        </div>
      </li>)}</ul>}
  </div>;
}

/** /packages/:id — the package, and ordering it: units, place, date. A company account can order in the company's name. */
export function PackageOrderPage() {
  const { t, L, locale } = useI18n();
  const { id = "" } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const me = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const boot = trpc.me.bootstrap.useQuery(undefined, { enabled: !!me.data, retry: false });
  const q = trpc.servicePackage.get.useQuery({ id });
  const p = q.data;
  const [units, setUnits] = useState(1);
  const [who, setWho] = useState("");
  const [emirate, setEmirate] = useState("");
  const [city, setCity] = useState("");
  const [area, setArea] = useState("");
  const [address, setAddress] = useState("");
  const [siteId, setSiteId] = useState("");
  const [startDate, setStart] = useState("");
  const [notes, setNotes] = useState("");
  const [ref] = useState(newClientRef);
  const orgs = (boot.data?.memberships ?? []).filter((m) => m.type === "buyer_company" && ORDER_ROLES.includes(m.role));
  const order = trpc.servicePackage.order.useMutation({
    onSuccess: (r) => {
      const base = who ? "/company" : "/app";
      if (r.pendingApproval) { toast.success(L("أُرسل الطلب لموافقة شركتك", "The order went to your company's approvers")); navigate(`${base}/requests/${r.requestId}`); }
      else { toast.success(L("تم الطلب: العقد والمشروع جاهزان", "Ordered: the contract and project are ready")); navigate(r.projectId ? `${base}/projects/${r.projectId}` : `${base}/requests/${r.requestId}`); }
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const totals = useMemo(() => {
    if (!p) return null;
    // the same line rule as the order on the server (shared/money): F6
    const a = lineAmounts({ quantity: String(units), unitPrice: p.price, taxRatePct: p.vatRatePct ?? "0" });
    return { net: a.net.toFixed(2), vat: a.tax.toFixed(2), total: a.total.toFixed(2) };
  }, [p, units]);
  if (q.isLoading) return <div className="container max-w-3xl py-8"><PageSkeleton /></div>;
  if (q.error) return <div className="container max-w-3xl py-8"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  if (!p) return <div className="container max-w-3xl py-8"><EmptyState icon={<Package className="size-6" />} title={L("هذه الباقة غير متاحة", "This package is not available")} action={<Button asChild><Link href="/packages">{L("كل الباقات", "All packages")}</Link></Button>} /></div>;
  const emirates = EMIRATE_PLACES.filter((e) => p.emirates.includes(e.code));
  return <div className="container max-w-3xl py-8">
    <PageHeader back={<Button variant="ghost" size="sm" asChild><Link href="/packages">{t("a.back")}</Link></Button>} title={p.title} subtitle={<span className="flex flex-wrap items-center gap-2">{p.category && <span>{L(p.category.nameAr, p.category.nameEn)}</span>}<span dir="ltr" className="text-xs">{p.packageNo}</span></span>} />
    <div className="grid gap-4 md:grid-cols-[1fr_18rem]">
      <Section>
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{p.description}</p>
        {p.includes && <ul className="mt-3 space-y-1 text-sm">{p.includes.split("\n").filter(Boolean).map((x) => <li key={x} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{x}</li>)}</ul>}
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          {p.durationDays && <Tag><Clock className="size-3.5" />{L(`التنفيذ ${p.durationDays} يوم`, `${p.durationDays} day(s)`)}</Tag>}
          {p.warrantyMonths ? <Tag tone="green"><ShieldCheck className="size-3.5" />{L(`ضمان ${p.warrantyMonths} شهر`, `${p.warrantyMonths}-month warranty`)}</Tag> : null}
          <Tag tone="teal"><MapPin className="size-3.5" />{emirates.map((e) => L(e.ar, e.en)).join("، ")}</Tag>
        </div>
      </Section>
      <Section>
        <p className="text-sm font-semibold">{p.provider.name}</p>
        <Stars rating={p.provider.rating} count={p.provider.reviewCount} />
        <p className="mt-1 text-xs text-muted-foreground">{L(`${p.provider.completedCount} مشروع مكتمل`, `${p.provider.completedCount} completed projects`)}</p>
        <Button variant="link" size="sm" className="px-0" asChild><Link href={`/providers/${p.provider.id}`}>{L("صفحة المزوّد", "Provider page")}</Link></Button>
        <p className="mt-3 text-2xl font-bold"><Money value={p.price} currency={p.currency} /></p>
        <p className="text-xs text-muted-foreground">/ {p.unitLabel || L("الطلب", "order")} · {L("قبل الضريبة", "before VAT")}</p>
      </Section>
    </div>
    <div className="mt-4">
      {p.provider.busyUntil ? <Note tone="warn">{L(`المزوّد مشغول حتى ${fmtDate(p.provider.busyUntil, locale)} ولا يستقبل طلبات جديدة.`, `The provider is busy until ${fmtDate(p.provider.busyUntil, locale)} and takes no new orders.`)}</Note>
        : !me.data ? <Section><p className="text-sm">{L("سجّل الدخول لطلب هذه الباقة.", "Sign in to order this package.")}</p><Button className="mt-3" onClick={() => navigate(`/login?next=${encodeURIComponent(`/packages/${id}`)}`)}><LogIn className="size-4" />{t("nav.login")}</Button></Section>
        : <Section title={L("اطلب الباقة", "Order the package")}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); order.mutate({ packageId: p.id, units, emirateCode: emirate, city: city || undefined, area: area || undefined, addressLine: address || undefined, siteId: !who && siteId ? siteId : undefined, startDate: startDate ? new Date(`${startDate}T09:00:00+04:00`) : undefined, notes: notes || undefined, buyerOrgId: who || undefined, clientRef: ref }); }}>
            {orgs.length > 0 && <Field label={L("لمن الطلب", "Who is it for")}><SimpleSelect value={who} onChange={setWho} options={[{ value: "", label: L("لي شخصياً", "For me") }, ...orgs.map((m) => ({ value: m.orgId, label: L(m.nameAr || m.name, m.nameEn || m.name) }))]} ariaLabel={L("لمن الطلب", "Who is it for")} /></Field>}
            {!who && <SitePicker value={siteId} onPick={(x) => { setSiteId(x?.id ?? ""); if (x?.emirateCode) setEmirate(x.emirateCode); if (x?.city) setCity(x.city); if (x?.area) setArea(x.area); }} />}
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={L(`عدد الوحدات (حتى ${p.maxUnits})`, `Units (up to ${p.maxUnits})`)} htmlFor="po-units"><Input id="po-units" type="number" min={1} max={p.maxUnits} dir="ltr" value={units} onChange={(e) => setUnits(Math.min(p.maxUnits, Math.max(1, Number(e.target.value) || 1)))} data-testid="po-units" /></Field>
              <Field label={L("الإمارة", "Emirate")} required><SimpleSelect value={emirate} onChange={setEmirate} placeholder={L("اختر", "Choose")} options={emirates.map((e) => ({ value: e.code, label: L(e.ar, e.en) }))} ariaLabel={L("الإمارة", "Emirate")} /></Field>
              <Field label={L("تاريخ البدء", "Start date")} htmlFor="po-date"><span className="relative block"><CalendarDays className="pointer-events-none absolute end-2 top-2.5 size-4 text-muted-foreground" aria-hidden /><Input id="po-date" type="date" value={startDate} onChange={(e) => setStart(e.target.value)} /></span></Field>
              <Field label={L("المدينة", "City")} htmlFor="po-city"><Input id="po-city" value={city} onChange={(e) => setCity(e.target.value)} maxLength={120} /></Field>
              <Field label={L("المنطقة", "Area")} htmlFor="po-area" className="sm:col-span-2"><Input id="po-area" value={area} onChange={(e) => setArea(e.target.value)} maxLength={200} /></Field>
            </div>
            {!(siteId && !who) && <Field label={L("العنوان", "Address")} htmlFor="po-address" hint={L("يصل للمزوّد مع العقد فقط.", "Goes to the provider with the contract only.")}><Input id="po-address" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} /></Field>}
            <Field label={L("ملاحظات للمزوّد (اختياري)", "Notes for the provider (optional)")} htmlFor="po-notes"><Input id="po-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
            {totals && <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm" data-testid="po-totals">
              <p className="flex justify-between"><span>{L("المبلغ قبل الضريبة", "Before VAT")}</span><Money value={totals.net} currency={p.currency} /></p>
              <p className="flex justify-between"><span>{L(`ضريبة القيمة المضافة ${p.vatRatePct}%`, `VAT ${p.vatRatePct}%`)}</span><Money value={totals.vat} currency={p.currency} /></p>
              <p className="mt-1 flex justify-between border-t border-border pt-1 font-bold"><span>{L("الإجمالي", "Total")}</span><Money value={totals.total} currency={p.currency} /></p>
            </div>}
            <Note tone="legal">{L("بالطلب تُرسى الباقة على هذا المزوّد بسعرها المعلن، ويُنشأ العقد والمشروع وتظهر هويتك له. لا يتم أي دفع عبر المنصة الآن.", "Ordering awards the package to this provider at its listed price; the contract and project are created and your identity is shown to them. No payment is taken through the platform now.")}</Note>
            <Button type="submit" disabled={order.isPending || !emirate} data-testid="po-submit">{order.isPending && <Spinner />}{L("تأكيد الطلب", "Confirm order")}</Button>
          </form>
        </Section>}
    </div>
  </div>;
}
