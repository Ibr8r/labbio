import { useState } from "react";
import { toast } from "sonner";
import { CalendarClock, CalendarPlus, Check, MapPin, Phone, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, Note, Section, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDateTime, fromLocalInput, toLocalInput } from "@/lib/format";

const HOUR = 3_600_000;
function span(a: Date | string, b: Date | string, locale: "ar" | "en") {
  const end = new Date(b).toLocaleTimeString(locale === "ar" ? "ar-AE" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dubai" });
  return `${fmtDateTime(a, locale)} – ${end}`;
}

/**
 * Client: times when providers may come to see the site before quoting. Once times exist, a provider must book
 * one before its offer; the address is shown only to the provider who booked. Providers stay anonymous («زيارة 1»).
 */
export function VisitSlotsEditor({ requestId, editable }: { requestId: string; editable: boolean }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.siteVisit.forRequest.useQuery({ requestId });
  const [start, setStart] = useState(() => toLocalInput(new Date(Math.ceil((Date.now() + 26 * HOUR) / HOUR) * HOUR)));
  const [hours, setHours] = useState("1");
  const [cancel, setCancel] = useState<string | null>(null);
  const done = () => { void utils.siteVisit.forRequest.invalidate({ requestId }); void utils.request.invalidate(); };
  const add = trpc.siteVisit.addSlots.useMutation({ onSuccess: () => { toast.success(L("أُضيف موعد الزيارة", "Visit time added")); done(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const cancelSlot = trpc.siteVisit.cancelSlot.useMutation({ onSuccess: () => { toast.success(L("أُلغي الموعد", "Time cancelled")); setCancel(null); done(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const outcome = trpc.siteVisit.markOutcome.useMutation({ onSuccess: () => { toast.success(L("حُفظ", "Saved")); done(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const slots = q.data?.slots ?? [];
  if (!q.data) return null;
  if (!editable && !slots.length) return null;
  return <div data-testid="visit-slots"><Section title={L("مواعيد زيارة الموقع", "Site visit times")} description={L("اقترح أوقاتاً يأتي فيها المزوّدون لمعاينة الموقع قبل تقديم العرض. عند وجود مواعيد، لا يقدّم المزوّد عرضه قبل حجز زيارة. يرى العنوان من حجز فقط، ويصل للطرفين تذكير قبل يوم.", "Offer times when providers can come and see the site before quoting. Once there are times, a provider books one before its offer. Only the provider who booked sees the address; both get a reminder a day before.")}>
    {slots.length ? <ul className="divide-y divide-border rounded-lg border border-border">
      {slots.map((s) => {
        const past = new Date(s.endsAt).getTime() < Date.now();
        return <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm" data-testid="visit-slot">
          <span className="flex items-center gap-2"><CalendarClock className="size-4 text-teal" aria-hidden /><span dir="auto">{span(s.startsAt, s.endsAt, locale)}</span></span>
          <span className="flex flex-wrap items-center gap-2">
            {s.status === "open" && <Tag>{L("متاح", "Open")}</Tag>}
            {s.status === "booked" && <Tag tone="blue">{L(`محجوز — زيارة ${s.visitorNo}`, `Booked — visit ${s.visitorNo}`)}</Tag>}
            {s.status === "visited" && <Tag tone="green">{L("تمت الزيارة", "Visited")}</Tag>}
            {s.status === "missed" && <Tag tone="red">{L("لم يحضر", "Did not come")}</Tag>}
            {s.status === "booked" && past && editable && <>
              <Button size="sm" variant="outline" disabled={outcome.isPending} onClick={() => outcome.mutate({ slotId: s.id, outcome: "visited" })}><Check className="size-4" />{L("حضر", "Came")}</Button>
              <Button size="sm" variant="ghost" disabled={outcome.isPending} onClick={() => outcome.mutate({ slotId: s.id, outcome: "missed" })}><X className="size-4" />{L("لم يحضر", "Did not come")}</Button>
            </>}
            {editable && !past && (s.status === "open" || s.status === "booked") && <Button size="icon" variant="ghost" className="size-8" aria-label={L("إلغاء الموعد", "Cancel time")} onClick={() => setCancel(s.id)}><Trash2 className="size-4" /></Button>}
          </span>
        </li>;
      })}
    </ul> : <p className="text-sm text-muted-foreground">{L("لا مواعيد بعد. المزوّدون يقدّمون عروضهم بدون زيارة.", "No times yet. Providers quote without a visit.")}</p>}
    {editable && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const s = fromLocalInput(start); if (!s) return; add.mutate({ requestId, slots: [{ startsAt: s, endsAt: new Date(s.getTime() + Number(hours) * HOUR) }] }); }}>
      <label className="text-xs">{L("البداية", "Starts")}<Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} className="mt-1 h-9 w-56" data-testid="visit-start" /></label>
      <label className="text-xs">{L("المدة", "Length")}<select value={hours} onChange={(e) => setHours(e.target.value)} className="mt-1 block h-9 rounded-lg border border-input bg-card px-2 text-sm">{["1", "2", "3", "4"].map((h) => <option key={h} value={h}>{L(`${h} ساعة`, `${h} h`)}</option>)}</select></label>
      <Button type="submit" variant="outline" disabled={add.isPending} data-testid="visit-add">{add.isPending ? <Spinner /> : <CalendarPlus className="size-4" />}{L("إضافة موعد", "Add time")}</Button>
    </form>}
    <ConfirmDialog open={!!cancel} onOpenChange={(v) => { if (!v) setCancel(null); }} title={L("إلغاء موعد الزيارة؟", "Cancel this visit time?")} description={L("إن كان محجوزاً يصل إشعار للمزوّد.", "If it is booked, the provider is told.")} confirmLabel={L("إلغاء الموعد", "Cancel time")} onConfirm={() => { if (cancel) cancelSlot.mutate({ slotId: cancel }); }} pending={cancelSlot.isPending} />
  </Section></div>;
}

/** Provider: book a time to see the site before quoting; after booking, the address and the person to meet. */
export function VisitBookingCard({ requestId, open }: { requestId: string; open: boolean }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.siteVisit.forProvider.useQuery({ requestId }, { retry: false });
  const done = () => void utils.siteVisit.forProvider.invalidate({ requestId });
  const book = trpc.siteVisit.book.useMutation({ onSuccess: () => { toast.success(L("حُجزت الزيارة وأُبلغ العميل", "Visit booked; the client was told")); done(); }, onError: (e) => { toast.error(errMsg(e, t)); done(); } });
  const cancel = trpc.siteVisit.cancelBooking.useMutation({ onSuccess: () => { toast.success(L("أُلغي الحجز", "Booking cancelled")); done(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const v = q.data;
  if (!v || (!v.required && !v.mine)) return null;
  return <div data-testid="visit-booking"><Section title={L("زيارة الموقع قبل العرض", "Site visit before your offer")}>
    {v.mine ? <div className="space-y-3">
      <Note tone={v.mine.status === "visited" ? "success" : "info"} title={v.mine.status === "visited" ? L("تمت الزيارة", "Visit done") : L("زيارتك محجوزة", "Your visit is booked")}>
        <p dir="auto">{span(v.mine.startsAt, v.mine.endsAt, locale)}</p>
      </Note>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <p className="flex items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden /><span><span className="block font-medium">{[v.mine.address?.line1, v.mine.area].filter(Boolean).join(" — ") || "—"}</span>{v.mine.address?.notes && <span className="text-xs text-muted-foreground">{v.mine.address.notes}</span>}</span></p>
        {(v.mine.contactName || v.mine.contactPhone) && <p className="flex items-center gap-2"><Phone className="size-4 text-teal" aria-hidden />{v.mine.contactName} <span dir="ltr">{v.mine.contactPhone}</span></p>}
      </div>
      <p className="text-xs text-muted-foreground">{L("العنوان لزيارتك فقط. لا تشاركه، وتواصل عبر المنصة لأي سؤال.", "The address is for your visit only. Do not share it; ask through the platform.")}</p>
      {v.mine.canCancel && <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate({ slotId: v.mine!.id })}>{cancel.isPending && <Spinner />}{L("إلغاء الحجز", "Cancel booking")}</Button>}
    </div> : <div className="space-y-3">
      <Note tone="warn">{L("يطلب العميل زيارة الموقع قبل العروض: احجز أحد المواعيد ثم قدّم عرضك. يظهر العنوان بعد الحجز.", "The client asks for a site visit before offers: book a time, then send your offer. The address shows after booking.")}</Note>
      {v.missed && <Note tone="warn">{L("سُجّل أنك لم تحضر زيارة سابقة على هذا الطلب.", "A previous visit on this request was marked as missed.")}</Note>}
      {v.visitWindow && <p className="text-xs text-muted-foreground">{v.visitWindow}</p>}
      {v.open.length ? <div className="flex flex-wrap gap-2">
        {v.open.map((s) => <Button key={s.id} variant="outline" size="sm" disabled={!open || book.isPending} onClick={() => book.mutate({ slotId: s.id })} data-testid="visit-book"><CalendarClock className="size-4" /><span dir="auto">{span(s.startsAt, s.endsAt, locale)}</span></Button>)}
      </div> : <p className="text-sm text-muted-foreground">{L("حُجزت كل المواعيد. قد يضيف العميل مواعيد أخرى؛ اسأله عبر «اسأل المشتري».", "All times are booked. The client may add more; ask through «Ask the buyer».")}</p>}
    </div>}
  </Section></div>;
}
