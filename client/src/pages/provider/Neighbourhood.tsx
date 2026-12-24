import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { BadgePercent, CalendarDays, Home, LocateFixed, MapPin, Plus, UsersRound, X } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, EmptyState, ErrorState, Field, Note, PageHeader, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate, fmtMoney, fmtRel, fromLocalInput, toLocalInput } from "@/lib/format";
import { emirateLabel } from "../buyer/Sites";

const DAY = 86_400_000;
const at = (days: number, hour: number) => { const d = new Date(Date.now() + days * DAY); d.setHours(hour, 0, 0, 0); return d; };

/**
 * «حارتي» for providers: take one of my fixed-price packages to an area or compound on a visit day, at a discount once
 * enough homes book. Each neighbour who confirms becomes an ordinary package order (contract, project, invoice).
 */
export default function ProviderNeighbourhood() {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const offers = trpc.hoodOffer.mine.useQuery();
  const [creating, setCreating] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const cancel = trpc.hoodOffer.cancel.useMutation({ onSuccess: () => { toast.success(L("أُلغي العرض، وأُبلغ الجيران الذين حجزوا", "The offer was cancelled and neighbours who booked were told")); setCancelId(null); void utils.hoodOffer.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  const list = offers.data ?? [];
  const open = list.filter((o) => o.status === "open" && new Date(o.visitDate).getTime() + DAY > Date.now());
  const past = list.filter((o) => !open.includes(o));

  return (
    <div className="space-y-5" data-testid="provider-neighbourhood">
      <PageHeader
        title={<span className="flex items-center gap-2"><UsersRound className="size-6 text-teal" aria-hidden />{L("حارتي", "My neighbourhood")}</span>}
        subtitle={L("اعرض إحدى باقاتك على حارة أو مجمّع في يوم زيارة، بخصم حين يحجز عدد كافٍ من المنازل. توفّر وقت التنقل، ويوفّر الجيران المال.", "Offer one of your packages to a neighbourhood or compound on a visit day, at a discount once enough homes book. You save travel time; neighbours save money.")}
        actions={!creating && <Button onClick={() => setCreating(true)} data-testid="hood-new"><Plus className="size-4" aria-hidden />{L("عرض جديد لحارة", "New neighbourhood offer")}</Button>}
      />
      {creating && <OfferForm onClose={() => setCreating(false)} />}
      {offers.isLoading ? <SkeletonRows rows={3} /> : offers.error ? <ErrorState error={offers.error} onRetry={() => void offers.refetch()} /> : !list.length ? (
        !creating && <EmptyState icon={<BadgePercent className="size-6" aria-hidden />} title={L("لم تعرض زيارة لأي حارة بعد", "You have not offered a neighbourhood visit yet")}
          hint={L("اختر باقة، والمنطقة، ويوم الزيارة، والخصم. يظهر العرض للجيران في «حارتي».", "Choose a package, the area, the visit day and the discount. Neighbours see it in «My neighbourhood».")}
          action={<Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />{L("عرض جديد لحارة", "New neighbourhood offer")}</Button>} />
      ) : (
        <>
          {[{ k: "open", title: L("العروض الجارية", "Current offers"), rows: open }, { k: "past", title: L("عروض سابقة أو ملغاة", "Past or cancelled offers"), rows: past }].filter((g) => g.rows.length).map((g) => (
            <section key={g.k} className="space-y-2">
              <h2 className="font-semibold">{g.title}</h2>
              <ul className="grid gap-3 sm:grid-cols-2">
                {g.rows.map((o) => (
                  <li key={o.id} className="surface flex flex-col gap-2 p-4 shadow-xs" data-testid="hood-offer-row">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone="gold"><BadgePercent className="size-3.5" aria-hidden />{L(`خصم ${o.discountPct}٪`, `${o.discountPct}% off`)}</Tag>
                      {o.status === "cancelled" ? <Tag tone="red">{L("ملغى", "Cancelled")}</Tag> : o.reached ? <Tag tone="green">{L("اكتمل الحد الأدنى", "Minimum reached")}</Tag> : o.bookingOpen ? <Tag tone="teal">{L("الحجز مفتوح", "Booking open")}</Tag> : <Tag>{L("أُغلق الحجز", "Booking closed")}</Tag>}
                    </div>
                    <p className="font-semibold">{o.packageTitle}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3.5" aria-hidden />{[emirateLabel(o.emirateCode, L), o.area, o.communityName].filter(Boolean).join(" · ") || L("موقع تقريبي", "Approximate location")}</p>
                    <p className="flex flex-wrap items-baseline gap-x-2 text-sm"><span className="font-semibold text-teal" dir="ltr">{fmtMoney(o.unitPrice)}</span><span className="text-muted-foreground line-through" dir="ltr">{fmtMoney(o.price)}</span> <span className="text-xs text-muted-foreground">/ {o.unitLabel ?? L("وحدة", "unit")}</span></p>
                    <p className="flex flex-wrap items-center gap-3 text-sm">
                      <span className="flex items-center gap-1"><CalendarDays className="size-4 text-teal" aria-hidden />{fmtDate(o.visitDate, locale)}</span>
                      {o.bookingOpen && <span className="text-xs text-muted-foreground">{L("يغلق الحجز", "Booking closes")} {fmtRel(o.bookBy, locale)}</span>}
                    </p>
                    <p className="flex items-center gap-1 text-sm" data-testid="hood-offer-count"><Home className="size-4 text-teal" aria-hidden />{L(`${o.homes} من ${o.minHomes}–${o.maxHomes} منازل · ${o.units} وحدة · أكّد ${o.ordered}`, `${o.homes} of ${o.minHomes}–${o.maxHomes} homes · ${o.units} units · ${o.ordered} confirmed`)}</p>
                    {o.ordered > 0 && <Button asChild size="sm" variant="outline" className="self-start"><Link href="/provider/projects">{L("المشاريع المؤكّدة", "Confirmed projects")}</Link></Button>}
                    {o.status === "open" && g.k === "open" && <Button size="sm" variant="ghost" className="self-start text-destructive" onClick={() => setCancelId(o.id)}><X className="size-4" aria-hidden />{L("ألغِ العرض", "Cancel the offer")}</Button>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      <Note>{L("لا يرى الجيران اسمك القانوني ولا أسماء بعضهم. حين يؤكد جار طلبه يصلك طلب باقة عادي بعنوانه، مع عقد ومشروع وفاتورة. ولا تُعدَّل شروط العرض بعد أول حجز.", "Neighbours do not see each other. When a neighbour confirms, you receive an ordinary package order with their address, contract, project and invoice. Terms cannot change after the first booking.")}</Note>
      <ConfirmDialog open={!!cancelId} onOpenChange={(o) => { if (!o) setCancelId(null); }} title={L("إلغاء عرض الحارة؟", "Cancel the neighbourhood offer?")}
        description={L("يُبلَّغ الجيران الذين حجزوا ولم يؤكدوا. الطلبات المؤكّدة تبقى كما هي.", "Neighbours who booked and did not confirm are told. Confirmed orders stay as they are.")}
        confirmLabel={L("ألغِ العرض", "Cancel the offer")} destructive pending={cancel.isPending} onConfirm={() => { if (cancelId) cancel.mutate({ id: cancelId }); }} />
    </div>
  );
}

function OfferForm({ onClose }: { onClose: () => void }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const pkgs = trpc.servicePackage.mine.useQuery();
  const opts = trpc.servicePackage.options.useQuery();
  const active = (pkgs.data ?? []).filter((p) => p.status === "active");
  const [packageId, setPackage] = useState("");
  const pkg = active.find((p) => p.id === packageId) ?? null;
  const served = pkg?.emirates.length ? pkg.emirates : opts.data?.emirates ?? [];
  const [emirateCode, setEmirate] = useState("");
  const [area, setArea] = useState("");
  const [community, setCommunity] = useState("");
  const [near, setNear] = useState<{ lat: number; lng: number } | null>(null);
  const [visitDate, setVisit] = useState(toLocalInput(at(10, 9)));
  const [bookBy, setBookBy] = useState(toLocalInput(at(7, 20)));
  const [minHomes, setMin] = useState(5);
  const [maxHomes, setMax] = useState(15);
  const [discountPct, setDiscount] = useState(15);
  const [notes, setNotes] = useState("");
  const save = trpc.hoodOffer.save.useMutation({
    onSuccess: () => { toast.success(L("نُشر العرض للجيران في «حارتي»", "The offer is now shown to neighbours in «My neighbourhood»")); void utils.hoodOffer.invalidate(); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const locate = () => navigator.geolocation?.getCurrentPosition((p) => setNear({ lat: Math.round(p.coords.latitude * 1000) / 1000, lng: Math.round(p.coords.longitude * 1000) / 1000 }), () => toast.error(L("لم نحصل على الموقع", "Could not get the location")), { timeout: 10_000 });
  const price = pkg ? Number(pkg.price) : 0;
  const sel = "h-9 w-full rounded-lg border border-input bg-background px-2 text-sm";

  if (pkgs.isLoading || opts.isLoading) return <SkeletonRows rows={2} />;
  if (!active.length) return (
    <EmptyState icon={<BadgePercent className="size-6" aria-hidden />} title={L("تحتاج باقة نشطة أولاً", "You need an active package first")} hint={L("عرض الحارة يُبنى على إحدى باقاتك ذات السعر الثابت.", "A neighbourhood offer is built on one of your fixed-price packages.")}
      action={<Button asChild><Link href="/provider/packages">{L("باقاتي", "My packages")}</Link></Button>} />
  );
  return (
    <section className="surface space-y-3 p-4 shadow-xs sm:p-5" data-testid="hood-offer-form">
      <h2 className="font-semibold">{L("عرض جديد لحارة", "New neighbourhood offer")}</h2>
      {opts.data && !opts.data.verified && <p className="text-sm text-destructive" role="alert">{L("لا يعرض زيارة للحارة إلا مزوّد موثَّق.", "Only a verified provider can offer a neighbourhood visit.")}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={L("الباقة", "Package")} htmlFor="ho-pkg">
          <select id="ho-pkg" className={sel} value={packageId} onChange={(e) => { setPackage(e.target.value); setEmirate(""); }}>
            <option value="">{L("اختر", "Choose")}</option>
            {active.map((p) => <option key={p.id} value={p.id}>{p.title} — {fmtMoney(p.price)}</option>)}
          </select>
        </Field>
        <Field label={L("الإمارة", "Emirate")} htmlFor="ho-em">
          <select id="ho-em" className={sel} value={emirateCode} onChange={(e) => setEmirate(e.target.value)} disabled={!pkg}>
            <option value="">{L("اختر", "Choose")}</option>
            {EMIRATE_PLACES.filter((e) => served.includes(e.code)).map((e) => <option key={e.code} value={e.code}>{L(e.ar, e.en)}</option>)}
          </select>
        </Field>
        <Field label={L("المنطقة", "Area")} htmlFor="ho-area"><Input id="ho-area" value={area} onChange={(e) => setArea(e.target.value)} placeholder={L("مثل: البرشاء", "e.g. Al Barsha")} /></Field>
        <Field label={L("البناية أو المجمّع (اختياري)", "Building or compound (optional)")} htmlFor="ho-com"><Input id="ho-com" value={community} onChange={(e) => setCommunity(e.target.value)} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Button type="button" size="sm" variant="outline" onClick={locate}><LocateFixed className="size-4" aria-hidden />{near ? L("حدّث الموقع التقريبي", "Refresh the approximate location") : L("أضف الموقع التقريبي للمنطقة (اختياري)", "Add the area's approximate location (optional)")}</Button>
        {near && <><Tag tone="teal">{L("أُضيف موقع تقريبي", "Approximate location added")}</Tag><Button type="button" size="sm" variant="ghost" onClick={() => setNear(null)}>{L("احذفه", "Remove")}</Button></>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Field label={L("يوم الزيارة", "Visit day")} htmlFor="ho-visit"><Input id="ho-visit" type="datetime-local" value={visitDate} onChange={(e) => setVisit(e.target.value)} /></Field>
        <Field label={L("يغلق الحجز", "Booking closes")} htmlFor="ho-by"><Input id="ho-by" type="datetime-local" value={bookBy} onChange={(e) => setBookBy(e.target.value)} /></Field>
        <Field label={L("أقل عدد منازل", "Minimum homes")} htmlFor="ho-min"><Input id="ho-min" type="number" min={2} max={50} value={minHomes} onChange={(e) => setMin(Number(e.target.value) || 2)} /></Field>
        <Field label={L("أقصى عدد منازل", "Most homes")} htmlFor="ho-max"><Input id="ho-max" type="number" min={2} max={100} value={maxHomes} onChange={(e) => setMax(Number(e.target.value) || 2)} /></Field>
        <Field label={L("الخصم ٪", "Discount %")} htmlFor="ho-pct"><Input id="ho-pct" type="number" min={1} max={50} value={discountPct} onChange={(e) => setDiscount(Number(e.target.value) || 1)} /></Field>
      </div>
      {pkg && <p className="text-sm text-muted-foreground" data-testid="ho-preview">{L(`سعر الوحدة للجيران: ${fmtMoney((price * (100 - discountPct)) / 100)} بدلاً من ${fmtMoney(price)}، حين يحجز ${minHomes} منازل على الأقل.`, `Unit price for neighbours: ${fmtMoney((price * (100 - discountPct)) / 100)} instead of ${fmtMoney(price)}, once at least ${minHomes} homes book.`)}</p>}
      <Field label={L("ملاحظة للجيران (اختياري)", "Note for neighbours (optional)")} htmlFor="ho-notes"><Input id="ho-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={L("مثل: نصل من التاسعة صباحاً حتى الخامسة مساءً", "e.g. We are there from 9 am to 5 pm")} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => save.mutate({ packageId, emirateCode, area: area.trim() || undefined, community: community.trim() || undefined, near, visitDate: fromLocalInput(visitDate)!, bookBy: fromLocalInput(bookBy)!, minHomes, maxHomes, discountPct, notes: notes.trim() || undefined })}
          disabled={!packageId || !emirateCode || !visitDate || !bookBy || save.isPending} data-testid="hood-offer-save">{save.isPending && <Spinner />}{L("انشر العرض", "Publish the offer")}</Button>
        <Button variant="ghost" onClick={onClose}>{L("إلغاء", "Cancel")}</Button>
      </div>
    </section>
  );
}
