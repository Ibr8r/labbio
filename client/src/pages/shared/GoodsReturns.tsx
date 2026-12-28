import { useState } from "react";
import { Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Money, Num, Section, Spinner, Tag } from "@/components/app/ui";
import { returnStatusLabel, returnTone } from "../supplier/_shared";

/** Buyer view of a goods order from a supplier: dispatched quantities, return requests and their status. Renders nothing for service projects. */
export function GoodsReturnsPanel({ projectId }: { projectId: string }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const info = trpc.supplier.buyerOrderInfo.useQuery({ projectId }, { retry: false });
  const mine = trpc.supplier.returns.useQuery({ side: "buyer", projectId }, { enabled: Boolean(info.data?.isSupplierOrder) });
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const req = trpc.supplier.requestReturn.useMutation({ onSuccess: (r) => { toast.success(L(`أُرسل طلب الإرجاع ${r.returnNo}`, `Return request ${r.returnNo} sent`)); setOpen(false); setQty({}); setReason(""); void utils.supplier.returns.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  if (!info.data?.isSupplierOrder) return null;
  const lines = info.data.lines;
  const items = lines.map((l, i) => ({ l, q: qty[i] ?? "" })).filter((x) => Number(x.q) > 0).map((x) => ({ lineId: x.l.lineId, productId: x.l.productId ?? undefined, description: x.l.description, quantity: x.q }));
  // the server decides; this only mirrors its answer so the button is not pressed in vain (W1)
  const over = lines.some((l, i) => Number(qty[i] ?? 0) > Number(l.returnable));
  return (
    <Section title={L("البضاعة المستلمة والمرتجعات", "Received goods & returns")} actions={info.data.canReturn && <Button variant="outline" onClick={() => setOpen(true)}><Undo2 className="size-4" aria-hidden />{L("طلب إرجاع", "Request a return")}</Button>}>
      <table className="w-full text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="py-1 text-start">{L("البند", "Item")}</th><th className="text-start">{L("المطلوب", "Ordered")}</th><th className="text-start">{L("المستلم", "Received")}</th><th className="text-start">{L("قابل للإرجاع", "Returnable")}</th></tr></thead>
        <tbody className="divide-y divide-border">{lines.map((l, i) => <tr key={i}><td className="py-1.5">{l.description}</td><td><Num>{String(Number(l.quantity))}</Num> {l.unit}</td><td><Num>{String(Number(l.received))}</Num></td><td><Num>{String(Number(l.returnable))}</Num></td></tr>)}</tbody></table>
      {Boolean(mine.data?.length) && <ul className="mt-4 divide-y divide-border text-sm">{mine.data!.map((r) => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><Num className="font-medium">{r.returnNo}</Num> · {fmtDate(r.createdAt, locale)}</span><span className="flex items-center gap-2">{(r.status === "approved" || r.status === "received" || r.status === "closed") && <Money value={r.amount} currency={r.currency} />}<Tag tone={returnTone(r.status)}>{returnStatusLabel(r.status, L)}</Tag></span>{r.decisionNote && <p className="basis-full text-xs text-muted-foreground">{r.decisionNote}</p>}</li>)}</ul>}
      <Dialog open={open} onOpenChange={(v) => { if (!req.isPending) setOpen(v); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle>{L("طلب إرجاع بضاعة", "Request a goods return")}</DialogTitle></DialogHeader>
          <div className="space-y-2">{lines.map((l, i) => Number(l.returnable) <= 0 ? null : <div key={i} className="flex items-center gap-3"><p className="min-w-0 flex-1 truncate text-sm">{l.description} <span className="text-xs text-muted-foreground">({L("حد أقصى", "max")} <Num>{String(Number(l.returnable))}</Num>)</span></p><Input aria-label={L("الكمية المرتجعة", "Return qty")} className="num w-24" dir="ltr" inputMode="decimal" value={qty[i] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [i]: e.target.value.replace(/[^\d.]/g, "") }))} /></div>)}</div>
          <Field label={L("سبب الإرجاع", "Reason for return")} htmlFor="ret-reason" required><Textarea id="ret-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={L("مثال: 3 كراتين وصلت تالفة", "e.g. 3 cartons arrived damaged")} /></Field>
          {over && <p className="text-sm text-destructive">{L("لا يمكن إرجاع أكثر من الكمية القابلة للإرجاع (المستلم ناقص المرتجعات السابقة والمعلقة).", "You cannot return more than the returnable quantity (received minus earlier and pending returns).")}</p>}
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>{L("إلغاء", "Cancel")}</Button><Button disabled={!items.length || over || reason.trim().length < 5 || req.isPending} onClick={() => req.mutate({ projectId, items, reason: reason.trim() })}>{req.isPending && <Spinner />}{L("إرسال الطلب", "Send request")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
