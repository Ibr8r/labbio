import { useMemo, useState } from "react";
import { D, lineAmounts } from "@shared/money";
import { ArrowRight, Trophy } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Money, Note, Num, Spinner } from "@/components/app/ui";

/** Client-side estimate with the server's own line rule (shared/money: decimals, rounded per line): F6. The server recomputes. */
function lineTotal(qty: string, price: string, disc: string, tax: string, inclusive: boolean) {
  try { return lineAmounts({ quantity: qty, unitPrice: price || "0", discountPct: disc || "0", taxRatePct: tax, inclusive }).total; } catch { return D(0); }
}

/** Provider: banner + one-shot final-offer form when the buyer invited this offer to a BAFO round. */
export function FinalOfferCard({ quotationId }: { quotationId: string }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.finalOffer.forMyQuote.useQuery({ quotationId }, { enabled: Boolean(quotationId) });
  const [open, setOpen] = useState(false);
  const [prices, setPrices] = useState<Record<string, { unitPrice: string; discountPct: string }>>({});
  const [timeline, setTimeline] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const submit = trpc.finalOffer.submit.useMutation({
    onSuccess: (r) => { setOpen(false); toast.success(L(`أُرسل عرضك النهائي: ${r.grandTotal}`, `Final offer sent: ${r.grandTotal}`)); void utils.finalOffer.forMyQuote.invalidate({ quotationId }); void utils.quote.detail.invalidate(); void utils.quote.mine.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const data = q.data;
  const fixed = data ? D(data.quote.transportFee || 0).plus(data.quote.installationFee || 0).toNumber() : 0;
  const estimate = useMemo(() => {
    if (!data) return 0;
    // fees (and their tax) stay as in the current offer: estimate = current total - current lines + new lines
    const cur = data.items.reduce((s, i) => s.plus(lineTotal(i.quantity, i.unitPrice, i.discountPct, i.taxRatePct, data.quote.taxInclusive)), D(0));
    const next = data.items.reduce((s, i) => { const p = prices[i.id]; return s.plus(lineTotal(i.quantity, p?.unitPrice ?? i.unitPrice, p?.discountPct ?? i.discountPct, i.taxRatePct, data.quote.taxInclusive)); }, D(0));
    return Number(D(data.quote.grandTotal).minus(cur).plus(next).toFixed(2));
  }, [data, prices]);
  if (!data?.live) return null;
  const { live, answered } = data;
  if (answered) return <Note tone="success" icon={<Trophy className="size-4" aria-hidden />} title={L(`قدّمت عرضك النهائي — الجولة ${live.roundNo}`, `Final offer given — round ${live.roundNo}`)}>
    {L("الإجمالي", "Total")}: <Money value={answered.previousTotal} currency={data.quote.currency} className="line-through opacity-60" /> <ArrowRight className="inline size-3.5 rtl:rotate-180" aria-hidden /> <Money value={answered.finalTotal} currency={data.quote.currency} className="font-semibold" />. {L("لا يمكن تعديله مرة أخرى في هذه الجولة.", "It cannot be changed again in this round.")}
  </Note>;

  function openForm() {
    setPrices(Object.fromEntries(data!.items.map((i) => [i.id, { unitPrice: String(Number(i.unitPrice)), discountPct: String(Number(i.discountPct)) }])));
    setTimeline(data!.quote.timelineDays == null ? "" : String(data!.quote.timelineDays));
    setNote(""); setConfirm(false); setOpen(true);
  }
  const badLine = Object.values(prices).some((p) => !/^\d{1,14}(\.\d{1,4})?$/.test(p.unitPrice) || !/^\d{1,3}(\.\d{1,4})?$/.test(p.discountPct) || Number(p.discountPct) > 100);
  const higher = D(estimate).gt(data.quote.grandTotal); // both are 2-decimal values from the same rule
  const badTimeline = timeline !== "" && !/^\d{1,4}$/.test(timeline);

  return <>
    <Note tone="warn" icon={<Trophy className="size-4" aria-hidden />} title={L(`دعوة لعرض نهائي — الجولة ${live.roundNo}`, `Invited to a final offer — round ${live.roundNo}`)}>
      <p>{L(`يمكنك تقديم سعر أخير واحد قبل ${fmtDateTime(live.deadline, locale)}. لا يمكن رفع السعر، ولا تُعرض عليك أسعار أو أسماء المنافسين.`, `You may give one last price before ${fmtDateTime(live.deadline, locale)}. The price cannot go up, and competitors' prices or names are never shown.`)}</p>
      {live.message && <p className="mt-1 text-sm">{L("رسالة العميل", "Buyer's message")}: {live.message}</p>}
      <Button size="sm" className="mt-2" onClick={openForm}>{L("تقديم العرض النهائي", "Give final offer")}</Button>
    </Note>
    <Dialog open={open} onOpenChange={(v) => { if (!submit.isPending) setOpen(v); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{L("العرض النهائي", "Final offer")}</DialogTitle>
          <DialogDescription>{L("عدّل سعر الوحدة أو الخصم لكل بند. الكميات والرسوم ثابتة. يُرسل مرة واحدة فقط.", "Adjust unit price or discount per line. Quantities and fees are fixed. You can send it only once.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {data.items.map((i) => <div key={i.id} className="grid grid-cols-[1fr_7rem_5rem] items-end gap-2 rounded-lg border border-border p-2 text-sm">
            <div><p className="font-medium">{i.description}</p><p className="text-xs text-muted-foreground"><Num>{Number(i.quantity)}</Num> {i.unit ?? ""} · {L("حالياً", "now")} <Money value={i.unitPrice} currency={data.quote.currency} /></p></div>
            <Field label={L("سعر الوحدة", "Unit price")}><Input dir="ltr" inputMode="decimal" className="num" value={prices[i.id]?.unitPrice ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [i.id]: { ...p[i.id]!, unitPrice: e.target.value } }))} /></Field>
            <Field label={L("خصم %", "Disc. %")}><Input dir="ltr" inputMode="decimal" className="num" value={prices[i.id]?.discountPct ?? ""} onChange={(e) => setPrices((p) => ({ ...p, [i.id]: { ...p[i.id]!, discountPct: e.target.value } }))} /></Field>
          </div>)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={L("مدة التنفيذ (أيام)", "Timeline (days)")} error={badTimeline ? L("رقم صحيح فقط.", "Whole number only.") : null}><Input dir="ltr" inputMode="numeric" className="num" value={timeline} onChange={(e) => setTimeline(e.target.value)} /></Field>
          <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <p className="text-muted-foreground">{L("الإجمالي التقديري", "Estimated total")}{fixed > 0 ? L(" (مع الرسوم)", " (incl. fees)") : ""}</p>
            <p className="mt-1"><Money value={data.quote.grandTotal} currency={data.quote.currency} className="line-through opacity-60" /> <ArrowRight className="inline size-3.5 rtl:rotate-180" aria-hidden /> <Money value={estimate.toFixed(2)} currency={data.quote.currency} className={higher ? "font-bold text-destructive" : "font-bold"} /></p>
          </div>
        </div>
        {higher && <Note tone="warn">{L("العرض النهائي لا يمكن أن يتجاوز عرضك الحالي.", "A final offer cannot be higher than your current offer.")}</Note>}
        <Field label={L("ملاحظة للعميل (اختياري)", "Note to the buyer (optional)")} hint={L("بدون اسم الشركة أو بيانات تواصل.", "No company name or contact details.")}><Textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} />{L("أؤكد أن هذا عرضي النهائي ولا يمكن تعديله في هذه الجولة.", "I confirm this is my final offer and cannot be changed in this round.")}</label>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={submit.isPending}>{t("a.cancel")}</Button>
          <Button disabled={!confirm || badLine || higher || badTimeline || submit.isPending} onClick={() => submit.mutate({ quotationId, lines: Object.entries(prices).map(([itemId, p]) => ({ itemId, unitPrice: p.unitPrice, discountPct: p.discountPct })), timelineDays: timeline === "" ? undefined : Number(timeline), note: note.trim() || undefined, confirmFinal: true })}>
            {submit.isPending && <Spinner />}{L("إرسال العرض النهائي", "Send final offer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
