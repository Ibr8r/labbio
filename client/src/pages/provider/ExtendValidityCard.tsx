import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Note, Spinner } from "@/components/app/ui";

const DAY = 86400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const LIVE = ["submitted", "revised", "shortlisted"];
const AWARDABLE = ["published", "closed", "partially_awarded"];

/**
 * Provider: keep the offer valid for longer at the same prices. Shows the buyer's request when there is one; an
 * expired offer can be brought back only after such a request (the server enforces the same rules).
 */
export function ExtendValidityCard({ offer, requestStatus }: {
  offer: { id: string; status: string; validUntil: Date | string | null; extensionRequestedAt?: Date | string | null };
  requestStatus?: string;
}) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const asked = offer.extensionRequestedAt ? new Date(offer.extensionRequestedAt) : null;
  const current = offer.validUntil ? new Date(offer.validUntil).getTime() : 0;
  const now = Date.now();
  const min = Math.max(now + DAY, current + DAY);
  const [date, setDate] = useState(() => ymd(Math.max(min, now + 14 * DAY)));
  const extend = trpc.quote.extendValidity.useMutation({
    onSuccess: () => { toast.success(L("مُدّدت صلاحية العرض وأُبلغ المشتري.", "Offer extended; the buyer was told.")); void utils.quote.detail.invalidate({ quotationId: offer.id }); void utils.quote.mine.invalidate(); void utils.pending.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (requestStatus && !AWARDABLE.includes(requestStatus)) return null;
  const canExtend = LIVE.includes(offer.status) || (offer.status === "expired" && asked);
  if (!canExtend) return null;
  const soon = current > 0 && current - now < 7 * DAY;
  if (!asked && !soon && offer.status !== "expired") {
    // nothing pressing: a quiet link-sized form keeps the sheet calm
    return <details className="rounded-lg border border-border p-3 text-sm" data-testid="extend-validity">
      <summary className="cursor-pointer font-medium">{L("تمديد صلاحية العرض", "Extend the offer's validity")}</summary>
      {form()}
    </details>;
  }
  return <Note tone={asked ? "warn" : "info"} title={asked ? L("المشتري يطلب تمديد صلاحية عرضك", "The buyer asks you to extend your offer") : current < now ? L("انتهت صلاحية عرضك", "Your offer has expired") : L("صلاحية عرضك تنتهي قريباً", "Your offer expires soon")}>
    <div data-testid="extend-validity" data-asked={asked ? "1" : "0"}>
      {asked && <p>{L(`طلب المشتري في ${fmtDateTime(asked, locale)} إبقاء العرض صالحاً لمدة أطول. إن كنت ما زلت ملتزماً بأسعاره وشروطه، اختر تاريخاً جديداً.`, `On ${fmtDateTime(asked, locale)} the buyer asked to keep the offer valid for longer. If you still stand by its prices and terms, choose a new date.`)}</p>}
      {current > 0 && <p className="mt-1 text-xs">{L("الصلاحية الحالية حتى", "Currently valid until")} {fmtDate(offer.validUntil, locale)}</p>}
      {form()}
    </div>
  </Note>;

  function form() {
    return <div className="mt-3 flex flex-wrap items-end gap-2">
      <Field label={L("صالح حتى", "Valid until")} className="w-44">
        <Input type="date" value={date} min={ymd(min)} max={ymd(now + 180 * DAY)} onChange={(e) => setDate(e.target.value)} data-testid="extend-date" />
      </Field>
      <Button size="sm" disabled={!date || extend.isPending} onClick={() => extend.mutate({ quotationId: offer.id, validUntil: new Date(`${date}T23:59:59`) })} data-testid="extend-submit">
        {extend.isPending ? <Spinner /> : <CalendarClock className="size-4" aria-hidden />}{L("تمديد بنفس الأسعار", "Extend at the same prices")}
      </Button>
      <p className="w-full text-xs text-muted-foreground">{L("التمديد لا يغيّر الأسعار ولا الشروط. لتغييرها استخدم تعديل العرض.", "Extending changes neither prices nor terms. To change them, revise the offer.")}</p>
    </div>;
  }
}
