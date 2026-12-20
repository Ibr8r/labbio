import { useState } from "react";
import { ArrowRight, Hourglass, Trophy } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog, Field, Money, Note, Section, Tag } from "@/components/app/ui";
import { aliasText, type Offer, type RequestFull } from "./_shared";

const pad = (n: number) => String(n).padStart(2, "0");
function localInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Buyer: best-and-final-offer round. Invites 2–5 anonymous offers to give one last price; award waits for it. */
export function FinalOfferRoundSection({ request, offers, canDecide, onChanged }: { request: RequestFull; offers: Offer[]; canDecide: boolean; onChanged: () => void }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.finalOffer.forRequest.useQuery({ requestId: request.id }, { refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [deadline, setDeadline] = useState("");
  const [message, setMessage] = useState("");
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  function refresh() { void utils.finalOffer.forRequest.invalidate({ requestId: request.id }); onChanged(); }
  const start = trpc.finalOffer.open.useMutation({ onSuccess: () => { setOpen(false); refresh(); toast.success(L("فُتحت جولة العرض النهائي وأُبلغ المزودون المدعوون فقط.", "Final-offer round opened. Only the invited providers were told.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const cancel = trpc.finalOffer.cancel.useMutation({ onSuccess: () => { setCancelId(null); refresh(); toast.success(L("أُلغيت الجولة. العروض السابقة تبقى صالحة.", "Round cancelled. Earlier offers stand.")); }, onError: (e) => toast.error(errMsg(e, t)) });

  if (request.competitionMode === "auction" || !q.data) return null;
  const eligible = offers.filter((o) => ["submitted", "revised", "shortlisted"].includes(o.status));
  const rounds = q.data.rounds;
  const live = rounds.find((r) => r.live);
  const allowedStatus = ["published", "closed"].includes(request.status);
  if (!rounds.length && (!canDecide || !allowedStatus || eligible.length < 2)) return null;
  const cur = offers[0]?.currency;
  const aliasOf = (id: string) => offers.find((o) => o.id === id)?.alias;

  function openDialog() {
    const shortlisted = eligible.filter((o) => o.shortlisted).map((o) => o.id);
    setPicked((shortlisted.length >= 2 ? shortlisted : [...eligible].sort((a, b) => Number(a.total) - Number(b.total)).map((o) => o.id)).slice(0, 5));
    setDeadline(localInput(new Date(Date.now() + 48 * 3600_000)));
    setMessage("");
    setOpen(true);
  }
  const dl = deadline ? new Date(deadline) : null;
  const dlMs = dl ? dl.getTime() - Date.now() : 0;
  const dlError = !dl || Number.isNaN(dl.getTime()) ? L("أدخل تاريخاً ووقتاً صحيحين.", "Enter a valid date and time.") : dlMs < 3600_000 || dlMs > 14 * 86400_000 ? L("الموعد بين ساعة و14 يوماً من الآن.", "Between 1 hour and 14 days from now.") : null;
  const pickError = picked.length < 2 ? L("اختر عرضين على الأقل.", "Pick at least two offers.") : picked.length > 5 ? L("خمسة عروض كحد أقصى.", "At most five offers.") : null;

  return <Section
    title={L("جولة العرض النهائي", "Best & final offer round")}
    description={L("ادعُ من 2 إلى 5 عروض لتقديم سعر أخير واحد قبل موعد تحدده. لا يعرف أي مزود من المدعوين الآخرين ولا أسعارهم، ولا يمكن رفع السعر.", "Invite 2–5 offers to give one last price before a deadline you set. Providers never learn who else was invited or their prices, and prices can only go down.")}
    actions={canDecide && q.data.canOpen && allowedStatus && eligible.length >= 2 ? <Button onClick={openDialog}><Trophy className="size-4" aria-hidden />{rounds.length ? L("جولة جديدة", "New round") : L("فتح جولة العرض النهائي", "Open final-offer round")}</Button> : undefined}
  >
    {live && <Note tone="warn" icon={<Hourglass className="size-4" aria-hidden />} title={L(`الجولة ${live.roundNo} مفتوحة`, `Round ${live.roundNo} is open`)}>
      {L(`تنتهي في ${fmtDateTime(live.deadline, locale)}. الترسية متوقفة حتى ذلك الحين أو حتى إلغاء الجولة.`, `Ends ${fmtDateTime(live.deadline, locale)}. Awarding is paused until then or until you cancel the round.`)}
    </Note>}
    {rounds.length === 0 ? <p className="text-sm text-muted-foreground">{L("لم تُفتح أي جولة بعد.", "No round yet.")}</p> : <div className="mt-3 space-y-3">
      {[...rounds].reverse().map((r) => <div key={r.id} className="rounded-xl border border-border p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="font-semibold">{L(`الجولة ${r.roundNo}`, `Round ${r.roundNo}`)}</span>
          <Tag tone={r.live ? "amber" : r.status === "cancelled" ? "neutral" : "teal"}>{r.live ? L("مفتوحة", "Open") : r.status === "cancelled" ? L("ملغاة", "Cancelled") : L("منتهية", "Ended")}</Tag>
          <span className="text-xs text-muted-foreground">{L("الموعد", "Deadline")}: {fmtDateTime(r.deadline, locale)}</span>
          {r.live && canDecide && <Button size="sm" variant="outline" className="ms-auto text-destructive" onClick={() => { setReason(""); setCancelId(r.id); }}>{L("إلغاء الجولة", "Cancel round")}</Button>}
        </div>
        {r.message && <p className="mb-2 text-sm text-muted-foreground">{r.message}</p>}
        <ul className="divide-y divide-border text-sm">
          {r.invited.map((i) => { const al = i.alias ?? aliasOf(i.quotationId); return <li key={i.quotationId} className="flex flex-wrap items-center gap-2 py-2">
            <span className="font-medium">{al ? aliasText(al, L) : L("عرض", "Offer")}</span>
            {i.responded ? <span className="ms-auto flex items-center gap-2"><span className="text-muted-foreground line-through"><Money value={i.previousTotal} currency={cur} /></span><ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden /><Money value={i.finalTotal} currency={cur} className="font-semibold text-emerald-700 dark:text-emerald-300" />
              {Number(i.previousTotal) > 0 && Number(i.finalTotal) < Number(i.previousTotal) && <Tag tone="green"><span dir="ltr">-{(100 - (Number(i.finalTotal) / Number(i.previousTotal)) * 100).toFixed(1)}%</span></Tag>}</span>
              : <span className="ms-auto text-muted-foreground">{r.live ? L("بانتظار الرد", "Awaiting answer") : L("لم يرد — بقي عرضه السابق", "No answer — earlier offer stands")}</span>}
          </li>; })}
        </ul>
      </div>)}
    </div>}

    <ConfirmDialog open={open} onOpenChange={(v) => { if (!start.isPending) setOpen(v); }} pending={start.isPending} confirmDisabled={!!dlError || !!pickError}
      title={L("فتح جولة العرض النهائي", "Open a final-offer round")}
      description={L(`سيُغلق الطلب أمام العروض الجديدة. الجولة ${rounds.length + 1} من ${q.data.maxRounds}.`, `The request closes to new offers. Round ${rounds.length + 1} of ${q.data.maxRounds}.`)}
      confirmLabel={L("إرسال الدعوات", "Send invitations")}
      onConfirm={() => start.mutate({ requestId: request.id, quotationIds: picked, deadline: new Date(deadline), message: message.trim() || undefined })}>
      <Field label={L("العروض المدعوة", "Invited offers")} error={pickError}>
        <div className="space-y-1.5">
          {eligible.map((o) => <label key={o.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
            <Checkbox checked={picked.includes(o.id)} onCheckedChange={(v) => setPicked((p) => v ? [...p, o.id] : p.filter((x) => x !== o.id))} />
            <span className="font-medium">{aliasText(o.alias, L)}</span>
            {o.shortlisted && <Tag tone="teal">{L("مختصرة", "Shortlisted")}</Tag>}
            <Money value={o.total} currency={cur} className="ms-auto" />
          </label>)}
        </div>
      </Field>
      <Field label={L("آخر موعد للعرض النهائي", "Final-offer deadline")} htmlFor="bafo-deadline" error={dlError}>
        <Input id="bafo-deadline" type="datetime-local" className="num text-start" dir="ltr" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
      </Field>
      <Field label={L("رسالة للمزودين (اختياري)", "Message to providers (optional)")} htmlFor="bafo-msg" hint={L("لا تضع بيانات تواصل أو أسعار منافسين.", "No contact details or competitor prices.")}>
        <Textarea id="bafo-msg" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </Field>
    </ConfirmDialog>

    <ConfirmDialog open={!!cancelId} onOpenChange={(v) => { if (!v && !cancel.isPending) setCancelId(null); }} pending={cancel.isPending} destructive confirmDisabled={reason.trim().length < 3}
      title={L("إلغاء جولة العرض النهائي؟", "Cancel the final-offer round?")}
      description={L("الردود التي وصلت تبقى على العروض، ومن لم يرد يبقى عرضه السابق. يمكنك الترسية بعد الإلغاء.", "Answers already given stay on the offers; others keep their earlier offer. You can award after cancelling.")}
      confirmLabel={L("إلغاء الجولة", "Cancel round")}
      onConfirm={() => { if (cancelId) cancel.mutate({ roundId: cancelId, reason: reason.trim() }); }}>
      <Field label={L("السبب", "Reason")} htmlFor="bafo-cancel" required><Textarea id="bafo-cancel" rows={2} maxLength={400} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </ConfirmDialog>
  </Section>;
}

/** Live round on a request, for blocking awards in the comparison table. */
export function useLiveFinalRound(requestId: string, enabled: boolean) {
  const q = trpc.finalOffer.forRequest.useQuery({ requestId }, { enabled, refetchInterval: 30_000 });
  return q.data?.rounds.find((r) => r.live) ?? null;
}
