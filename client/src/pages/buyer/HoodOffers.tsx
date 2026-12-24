import { useState } from "react";
import { BadgePercent, Building2, CalendarDays, Clock, Home, MapPin, Star, Users } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Field, Note, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate, fmtMoney, fmtRel } from "@/lib/format";
import { emirateLabel } from "./Sites";

type Point = { lat: number; lng: number };
type Where = { near: Point | null; radius: 1 | 2 | 5; emirate: string; area: string; community: string };

/**
 * «حارتي» › «عروض المزوّدين»: a provider comes to the area on a visit day with one of its fixed-price packages, at a
 * discount once enough homes book. Booking is free and is not an order; once the minimum is reached each neighbour
 * confirms their own order (their own private address) and gets the usual contract and project.
 */
export function HoodOffers({ where, ready, dist }: { where: Where; ready: boolean; dist: (d: string, km: number | null) => string }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.hoodOffer.nearby.useQuery({
    near: where.near, radiusKm: where.radius, emirateCode: where.emirate || undefined,
    area: where.area.trim() || undefined, community: where.community.trim() || undefined,
  }, { enabled: ready });
  const mine = trpc.hoodOffer.myBookings.useQuery();
  const refresh = () => { void utils.hoodOffer.invalidate(); };
  const book = trpc.hoodOffer.book.useMutation({
    onSuccess: (r) => { toast.success(r.reached ? L("حُجز منزلك، واكتمل العدد: يمكنك تأكيد طلبك الآن", "Your home is booked and the minimum is reached: you can confirm your order now") : L("حُجز منزلك. نخبرك حين يكتمل العدد", "Your home is booked. We will tell you when the minimum is reached")); refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const unbook = trpc.hoodOffer.cancelBooking.useMutation({ onSuccess: () => { toast.success(L("أُلغي حجزك", "Your booking was withdrawn")); refresh(); }, onError: (e) => toast.error(errMsg(e)) });
  const [units, setUnits] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState<{ offerId: string; title: string; units: number; unitPrice: string; area: string | null } | null>(null);

  const bookings = mine.data ?? [];
  const listed = new Set((q.data ?? []).map((o) => o.id));
  // my bookings that are not in the list here (another area, or bookings closed): still shown, so nothing is lost
  const elsewhere = bookings.filter((b) => !listed.has(b.offerId));

  return (
    <div className="space-y-4" data-testid="hood-offers">
      {elsewhere.length > 0 && (
        <section className="surface space-y-2 p-4 shadow-xs" data-testid="hood-my-bookings">
          <h3 className="font-semibold">{L("حجوزاتي", "My bookings")}</h3>
          <ul className="space-y-2">
            {elsewhere.map((b) => (
              <li key={b.offerId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{b.title}</p>
                  <p className="text-xs text-muted-foreground">{[emirateLabel(b.emirateCode, L), b.area, b.communityName].filter(Boolean).join(" · ")} · {L("الزيارة", "Visit")} {fmtDate(b.visitDate, locale)}</p>
                </div>
                <BookingAction b={{ offerId: b.offerId, title: b.title, units: b.units, unitPrice: b.unitPrice, area: b.area, status: b.status, requestId: b.requestId, canConfirm: b.canConfirm, reached: b.reached, homes: b.homes, minHomes: b.minHomes, offerStatus: b.offerStatus }}
                  onConfirm={setConfirming} onUnbook={() => unbook.mutate({ offerId: b.offerId })} busy={unbook.isPending} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {!ready ? (
        <EmptyState icon={<MapPin className="size-6" aria-hidden />} title={L("أين تسكن؟", "Where do you live?")} hint={L("اختر منطقتك لترى المزوّدين القادمين إلى حارتك بخصم.", "Choose your area to see providers coming to your neighbourhood at a discount.")} />
      ) : q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={<BadgePercent className="size-6" aria-hidden />} title={L("لا توجد عروض مزوّدين لحارتك الآن", "No provider offers for your neighbourhood right now")}
          hint={L("حين يعرض مزوّد زيارة لحارتك بخصم، مثل تنظيف المكيفات يوم السبت، تظهر هنا.", "When a provider offers a discounted visit to your neighbourhood, like AC cleaning on Saturday, it shows here.")} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" data-testid="hood-offer-list">
          {q.data.map((o) => {
            const n = units[o.id] ?? o.myBooking?.units ?? 1;
            const left = Math.max(0, o.minHomes - o.homes);
            return (
              <li key={o.id} className="surface flex flex-col gap-2 p-4 shadow-xs" data-testid="hood-offer">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone="gold"><BadgePercent className="size-3.5" aria-hidden />{L(`خصم ${o.discountPct}٪`, `${o.discountPct}% off`)}</Tag>
                  <Tag tone={o.distance === "same" ? "green" : "teal"}>{o.distance === "same" ? <Building2 className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}{dist(o.distance, o.km)}</Tag>
                  {o.category && <Tag>{locale === "ar" ? o.category.nameAr : o.category.nameEn}</Tag>}
                </div>
                <p className="font-semibold leading-snug">{o.package.title}</p>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <Link href={`/providers/${o.provider.id}`} className="underline-offset-2 hover:underline">{o.provider.name}</Link>
                  {o.provider.rating != null && <span className="flex items-center gap-0.5"><Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden />{o.provider.rating} ({o.provider.reviewCount})</span>}
                  <span>{[emirateLabel(o.emirateCode, L), o.area, o.communityName].filter(Boolean).join(" · ")}</span>
                </p>
                <p className="text-sm">
                  <span className="font-semibold text-teal">{fmtMoney(o.unitPrice)}</span>
                  <span className="ms-2 text-muted-foreground line-through">{fmtMoney(o.package.price)}</span>
                  <span className="ms-1 text-xs text-muted-foreground">/ {o.package.unitLabel ?? L("وحدة", "unit")} · {L("قبل الضريبة", "before VAT")}</span>
                </p>
                <p className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="flex items-center gap-1"><CalendarDays className="size-4 text-teal" aria-hidden />{L("يوم الزيارة", "Visit day")} {fmtDate(o.visitDate, locale)}</span>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground"><Clock className="size-3.5" aria-hidden />{L("يغلق الحجز", "Booking closes")} {fmtRel(o.bookBy, locale)}</span>
                </p>
                <p className="flex items-center gap-1 text-sm" data-testid="hood-offer-homes">
                  <Home className="size-4 text-teal" aria-hidden />
                  {o.reached ? L(`اكتمل العدد: ${o.homes} منازل — الخصم مفعّل`, `Minimum reached: ${o.homes} homes — discount on`)
                    : L(`${o.homes} من ${o.minHomes} منازل · باقي ${left}`, `${o.homes} of ${o.minHomes} homes · ${left} to go`)}
                </p>
                {o.notes && <p className="text-xs text-muted-foreground">{o.notes}</p>}
                <div className="mt-auto flex flex-wrap items-end gap-2 pt-1">
                  {!o.myBooking ? (
                    o.full ? <Tag>{L("اكتمل العدد", "Full")}</Tag> : <>
                      <Field label={L(`عدد ${o.package.unitLabel ?? "الوحدات"}`, `Number of ${o.package.unitLabel ?? "units"}`)} htmlFor={`hu-${o.id}`}>
                        <Input id={`hu-${o.id}`} type="number" min={1} max={o.package.maxUnits} value={n} onChange={(e) => setUnits({ ...units, [o.id]: Math.max(1, Math.min(o.package.maxUnits, Number(e.target.value) || 1)) })} className="w-20" />
                      </Field>
                      <Button size="sm" onClick={() => book.mutate({ offerId: o.id, units: n })} disabled={book.isPending} data-testid="hood-book">{book.isPending ? <Spinner /> : <Users className="size-4" aria-hidden />}{L("احجز منزلي", "Book my home")}</Button>
                    </>
                  ) : (
                    <BookingAction b={{ offerId: o.id, title: o.package.title, units: o.myBooking.units, unitPrice: o.unitPrice, area: o.area, status: o.myBooking.status, requestId: o.myBooking.requestId, canConfirm: o.myBooking.status === "booked" && o.reached, reached: o.reached, homes: o.homes, minHomes: o.minHomes, offerStatus: "open" }}
                      onConfirm={setConfirming} onUnbook={() => unbook.mutate({ offerId: o.id })} busy={unbook.isPending} />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Note>{L("الحجز مجاني وليس طلباً. حين يكتمل العدد يؤكد كل جار طلبه بنفسه وبعنوانه الخاص، فيصله عقد ومشروع كأي طلب. لا يرى الجيران أسماء بعضهم ولا عناوينهم.", "Booking is free and is not an order. Once the minimum is reached each neighbour confirms their own order with their own address, and gets a contract and project like any order. Neighbours never see each other's names or addresses.")}</Note>
      {confirming && <ConfirmDialog c={confirming} onClose={() => setConfirming(null)} onDone={refresh} />}
    </div>
  );
}

type B = { offerId: string; title: string; units: number; unitPrice: string; area: string | null; status: string; requestId: string | null; canConfirm: boolean; reached: boolean; homes: number; minHomes: number; offerStatus: string };
function BookingAction({ b, onConfirm, onUnbook, busy }: { b: B; onConfirm: (c: { offerId: string; title: string; units: number; unitPrice: string; area: string | null }) => void; onUnbook: () => void; busy: boolean }) {
  const { L } = useI18n();
  if (b.status === "ordered") return <Button asChild size="sm" variant="outline"><Link href={b.requestId ? `/app/requests/${b.requestId}` : "/app/requests"}>{L("أكّدتَ طلبك — عرض", "Order confirmed — view")}</Link></Button>;
  if (b.offerStatus === "cancelled") return <Tag tone="red">{L("ألغى المزوّد العرض", "Cancelled by the provider")}</Tag>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Tag tone="green">{L(`محجوز: ${b.units}`, `Booked: ${b.units}`)}</Tag>
      {b.canConfirm ? <Button size="sm" onClick={() => onConfirm(b)} data-testid="hood-confirm">{L("أكّد طلبي بالخصم", "Confirm my order at the discount")}</Button>
        : <span className="text-xs text-muted-foreground">{L(`ننتظر ${Math.max(0, b.minHomes - b.homes)} منازل أخرى`, `Waiting for ${Math.max(0, b.minHomes - b.homes)} more homes`)}</span>}
      <Button size="sm" variant="ghost" onClick={onUnbook} disabled={busy}>{L("ألغِ حجزي", "Withdraw")}</Button>
    </div>
  );
}

function ConfirmDialog({ c, onClose, onDone }: { c: { offerId: string; title: string; units: number; unitPrice: string; area: string | null }; onClose: () => void; onDone: () => void }) {
  const { L } = useI18n();
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [ref] = useState(() => `hood-${c.offerId}-${Math.random().toString(36).slice(2, 10)}`);
  const go = trpc.hoodOffer.confirm.useMutation({
    onSuccess: (r) => { toast.success(r.pendingApproval ? L("أُرسل طلبك للاعتماد", "Your order was sent for approval") : L("أُكّد طلبك، وأُنشئ العقد والمشروع", "Your order is confirmed; the contract and project were created")); onDone(); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="hood-confirm-dialog">
        <DialogHeader>
          <DialogTitle>{L("تأكيد طلبك بخصم الحارة", "Confirm your order at the neighbourhood discount")}</DialogTitle>
          <DialogDescription>{c.title} · {L(`${c.units} × ${fmtMoney(c.unitPrice)} قبل الضريبة`, `${c.units} × ${fmtMoney(c.unitPrice)} before VAT`)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label={L("عنوانك (يراه المزوّد بعد التأكيد فقط)", "Your address (the provider sees it only after you confirm)")} htmlFor="hood-addr"><Input id="hood-addr" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={L("مثل: شقة 1204، البرج أ", "e.g. Apartment 1204, Tower A")} /></Field>
          <Field label={L("ملاحظات (اختياري)", "Notes (optional)")} htmlFor="hood-notes"><Input id="hood-notes" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{L("إلغاء", "Cancel")}</Button>
          <Button onClick={() => go.mutate({ offerId: c.offerId, addressLine: address.trim(), notes: notes.trim() || undefined, area: c.area ?? undefined, clientRef: ref })} disabled={address.trim().length < 3 || go.isPending} data-testid="hood-confirm-go">{go.isPending && <Spinner />}{L("أكّد الطلب", "Confirm the order")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
