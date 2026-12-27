import { useState } from "react";
import { RotateCcw, Scale, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { Money, Num, Tag } from "@/components/app/ui";
import { ExtendDeadline } from "./ExtendDeadline";

/**
 * E2E-F1: an award cancelled before signing hands the request (or the lines that award held) back to the buyer.
 * The buyer chooses: bring back offers that lost to it (valid ones to the comparison, lapsed ones for renewal),
 * re-open the competition with a new deadline, end the open lines (partial award) or cancel the request with a reason.
 * Nothing returns by itself; withdrawn and excluded offers never appear here.
 */
export function AwardRecoveryPanel({ requestId, decide, onCancel, onOffers, onEndRemaining }: { requestId: string; decide: boolean; onCancel: () => void; onOffers: () => void; onEndRemaining: () => void }) {
  const { L, t, locale } = useI18n();
  const utils = trpc.useUtils();
  const rec = trpc.award.recovery.useQuery({ requestId });
  const [picked, setPicked] = useState<string[]>([]);
  const restore = trpc.award.restoreOffers.useMutation({
    onSuccess: async (res) => {
      setPicked([]);
      toast.success(res.expired
        ? L(`أُعيد ${res.restored} عرضاً؛ منها ${res.expired} منتهي الصلاحية: اطلب من صاحبه تمديده من قائمة العروض.`, `${res.restored} offer(s) back; ${res.expired} lapsed: ask its provider to extend it from the offers list.`)
        : L(`أُعيد ${res.restored} عرضاً إلى المقارنة، وأُبلغ أصحابها.`, `${res.restored} offer(s) back in the comparison; their providers were told.`));
      await Promise.all([utils.award.recovery.invalidate({ requestId }), utils.quote.compare.invalidate({ requestId }), utils.request.get.invalidate({ id: requestId }), utils.pending.invalidate()]);
      onOffers();
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const d = rec.data;
  if (!d?.deciding) return null;
  const last = d.cancelledAwards[0];
  const toggle = (id: string, on: boolean) => setPicked((p) => (on ? [...new Set([...p, id])] : p.filter((x) => x !== id)));
  return (
    <section className="surface space-y-4 border border-amber-500/40 bg-amber-500/5 p-4" data-testid="award-recovery" aria-label={L("بانتظار قرار المشتري", "Awaiting the buyer's decision")}>
      <div className="flex flex-wrap items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300"><Scale className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <Tag tone="amber">{d.partial ? L("بنود بانتظار قرارك", "Items awaiting your decision") : L("بانتظار قرار المشتري", "Awaiting the buyer's decision")}</Tag>
          <p className="mt-1 font-semibold">{d.partial ? L("أُلغيت ترسية جزء من الطلب قبل التوقيع، وبقية الأجزاء مستمرة", "An award on part of the request was cancelled before signing; the other parts carry on") : L("أُلغيت الترسية قبل توقيع العقد، والقرار الآن لك", "The award was cancelled before the contract was signed; the decision is yours")}</p>
          {last && <p className="mt-0.5 text-sm text-muted-foreground"><span className="num">{last.awardNo}</span>{last.cancelledAt ? ` · ${fmtDateTime(last.cancelledAt, locale)}` : ""}{last.reason ? ` · ${L("السبب:", "Reason:")} ${last.reason}` : ""}</p>}
          <p className="mt-1 text-xs text-muted-foreground">{L("تبقى الترسية الملغاة وعقدها وسجلها محفوظة. لا يعود أي عرض إلى المقارنة إلا باختيارك، ولا تعود العروض المسحوبة أو المستبعدة.", "The cancelled award, its contract and its record are kept. No offer returns to the comparison unless you choose it; withdrawn or excluded offers never return.")}</p>
        </div>
      </div>

      {d.liveOffers > 0 && <div className="flex flex-wrap items-center gap-2 text-sm"><Num>{d.liveOffers}</Num> {L("عرض ما زال قائماً ويمكن ترسيته الآن.", "offer(s) still standing can be awarded now.")}<Button size="sm" variant="outline" onClick={onOffers}>{L("قارن واختر", "Compare and choose")}</Button></div>}

      {decide && d.restorable.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">{L("1. اختر عرضاً آخر خسر بسبب الترسية الملغاة", "1. Choose another offer that lost to the cancelled award")}</p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {d.restorable.map((o) => (
              <li key={o.id} className="flex min-h-12 flex-wrap items-center gap-3 px-3 py-2">
                <Checkbox id={`rec-${o.id}`} checked={picked.includes(o.id)} onCheckedChange={(v) => toggle(o.id, v === true)} aria-label={o.quoteNo} className="size-5" />
                <label htmlFor={`rec-${o.id}`} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <span className="num text-sm">{o.quoteNo}</span>
                  <Money value={o.grandTotal} currency={o.currency} />
                  {o.expired ? <Tag tone="amber">{L("انتهت صلاحيته: يحتاج تجديداً", "Lapsed: needs renewal")}</Tag> : o.validUntil ? <span className="text-xs text-muted-foreground">{L("ساري حتى", "Valid until")} {fmtDate(o.validUntil, locale)}</span> : null}
                </label>
              </li>
            ))}
          </ul>
          <Button size="sm" disabled={!picked.length || restore.isPending} data-testid="restore-offers" onClick={() => restore.mutate({ requestId, quotationIds: picked, confirm: true })}><RotateCcw className="size-4" aria-hidden />{L("أعد المختار إلى المقارنة", "Bring the chosen back to the comparison")}</Button>
          <p className="text-xs text-muted-foreground">{L("العرض الساري يعود كما كان وتستطيع ترسيته فوراً. العرض المنتهي يعود «منتهي الصلاحية»، فاطلب من صاحبه تجديده (2).", "A valid offer comes back as it was and can be awarded at once. A lapsed one comes back as expired: ask its provider to renew it (2).")}</p>
        </div>
      )}
      {decide && d.expiredOffers > 0 && <p className="text-sm">{L("2. لديك", "2. You have")} <Num>{d.expiredOffers}</Num> {L("عرض منتهي الصلاحية: اطلب تجديده من قائمة العروض.", "lapsed offer(s): ask for renewal from the offers list.")} <Button size="sm" variant="link" className="h-auto p-0" onClick={onOffers}>{L("قائمة العروض", "Offers list")}</Button></p>}

      {decide && <div className="flex flex-wrap items-start gap-3 border-t border-border pt-3">
        {d.canReopen && <div><p className="text-sm font-medium">{L("3. أعد فتح المنافسة بموعد جديد", "3. Re-open the competition with a new deadline")}</p><p className="text-xs text-muted-foreground">{L("يُبلَّغ المزودون المؤهلون، وتعود عروض من خسروا بسبب الترسية الملغاة ليعدّلوها أو يسحبوها.", "Eligible providers are told; offers that lost to the cancelled award come back so their providers can revise or withdraw them.")}</p><ExtendDeadline requestId={requestId} reopen /></div>}
        {d.canCloseRemaining && <Button size="sm" variant="outline" onClick={onEndRemaining}>{L("4. أنهِ البنود المتبقية دون ترسية", "4. End the remaining items without award")}</Button>}
        {d.canCancel && <Button size="sm" variant="ghost" className="text-destructive" data-testid="recovery-cancel" onClick={onCancel}><X className="size-4" aria-hidden />{L("4. ألغِ الطلب نهائياً مع ذكر السبب", "4. Cancel the request for good, with a reason")}</Button>}
      </div>}
    </section>
  );
}
