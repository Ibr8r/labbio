import { useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, PackageCheck, XCircle, Lock } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, Field, Money, Num, PageHeader, PageSkeleton, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { n4, returnStatusLabel, returnTone, useSupplierOrg, type SupplierOutputs } from "./_shared";

type Ret = SupplierOutputs["returns"][number];
type Item = { productId: string | null; description: string; quantity: string; unitPrice: string | null };

export default function SupplierReturns() {
  return <SupplierReturnsView />;
}

/** All the merchant's returns, or one order's (the project page). */
export function SupplierReturnsView({ projectId }: { projectId?: string }) {
  const { L, locale, sys } = useI18n();
  const org = useSupplierOrg();
  const utils = trpc.useUtils();
  const list = trpc.supplier.returns.useQuery({ ...org.input, side: "supplier", projectId }, { enabled: Boolean(org.orgId) });
  const warehouses = trpc.supplier.warehouses.useQuery(org.input, { enabled: Boolean(org.orgId) });
  const [decide, setDecide] = useState<{ r: Ret; approve: boolean } | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [receive, setReceive] = useState<Ret | null>(null);
  const [wh, setWh] = useState("");
  const done = () => { void utils.supplier.returns.invalidate(); void utils.project.invalidate(); void utils.supplier.dashboard.invalidate(); void utils.supplier.list.invalidate(); };
  const decideM = trpc.supplier.decideReturn.useMutation({ onSuccess: (r) => { void utils.pending.invalidate(); const cn = r.creditNotes?.[0]; toast.success(cn ? L(`تم الاعتماد وصدر الإشعار الدائن ${cn.invoiceNo} على ${cn.forInvoiceNo}`, `Approved; credit note ${cn.invoiceNo} issued against ${cn.forInvoiceNo}`) : L("تم حفظ القرار وإبلاغ المشتري", "Decision saved and buyer notified")); setDecide(null); done(); }, onError: (e) => toast.error(errMsg(e)) });
  const receiveM = trpc.supplier.receiveReturn.useMutation({ onSuccess: () => { toast.success(L("تم استلام المرتجع", "Return received")); setReceive(null); done(); }, onError: (e) => toast.error(errMsg(e)) });
  const closeM = trpc.supplier.closeReturn.useMutation({ onSuccess: done, onError: (e) => toast.error(errMsg(e)) });
  if (org.orgs.isLoading) return <PageSkeleton />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر", "No merchant account")} />;
  const can = org.can("returns.manage");
  const suggested = (r: Ret) => (r.items as Item[]).reduce((a, i) => a + Number(i.quantity) * Number(i.unitPrice ?? 0), 0).toFixed(2);

  const cols: Column<Ret>[] = [
    { key: "no", header: L("رقم المرتجع", "Return no."), cell: (r) => <div><Num className="font-semibold">{r.returnNo}</Num><p className="text-xs text-muted-foreground">{fmtDate(r.createdAt, locale)}</p></div>, sortValue: (r) => r.returnNo, searchValue: (r) => `${r.returnNo} ${r.projectNo ?? ""} ${r.title ?? ""}`, csv: (r) => r.returnNo },
    { key: "order", header: L("الطلب", "Order"), cell: (r) => <Link href={`/supplier/projects/${r.projectId}`} className="hover:text-teal">{r.title} <Num className="text-xs text-muted-foreground">{r.projectNo}</Num></Link>, csv: (r) => r.projectNo ?? "" },
    { key: "items", header: L("البنود", "Items"), cell: (r) => <ul className="text-xs">{(r.items as Item[]).map((i, k) => <li key={k}>{i.description} × <Num>{n4(i.quantity)}</Num></li>)}</ul> },
    { key: "reason", header: L("السبب", "Reason"), cell: (r) => <p className="max-w-xs text-xs">{r.reason}{r.decisionNote && <span className="block text-muted-foreground">↳ {r.decisionNote}</span>}</p>, hideOnMobile: true },
    { key: "status", header: L("الحالة", "Status"), cell: (r) => <Tag tone={returnTone(r.status)}>{returnStatusLabel(r.status, L)}</Tag>, sortValue: (r) => r.status, csv: (r) => r.status },
    { key: "amount", header: L("مبلغ الاسترداد", "Refund"), cell: (r) => r.status === "requested" || r.status === "rejected" ? "—" : <Money value={r.amount} currency={r.currency} />, csv: (r) => r.amount },
    ...(can ? [{ key: "act", header: "", cell: (r: Ret) => <div className="flex flex-wrap gap-1">
      {r.status === "requested" && <><Button size="sm" onClick={() => { setAmount(suggested(r)); setNote(""); setDecide({ r, approve: true }); }}><CheckCircle2 className="size-4" aria-hidden />{L("موافقة", "Approve")}</Button><Button size="sm" variant="outline" onClick={() => { setNote(""); setDecide({ r, approve: false }); }}><XCircle className="size-4" aria-hidden />{L("رفض", "Reject")}</Button></>}
      {r.status === "approved" && <Button size="sm" onClick={() => { setWh(warehouses.data?.find((w) => w.isActive)?.id ?? ""); setReceive(r); }}><PackageCheck className="size-4" aria-hidden />{L("استلام", "Receive")}</Button>}
      {r.status === "received" && <Button size="sm" variant="outline" disabled={closeM.isPending} onClick={() => closeM.mutate({ ...org.input, id: r.id })}><Lock className="size-4" aria-hidden />{L("إغلاق", "Close")}</Button>}
    </div> }] : []),
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={L("المرتجعات", "Returns")} subtitle={L("يطلب المشتري الإرجاع من صفحة الطلب؛ وافق أو ارفض مع سبب، ثم استلم البضاعة وأعدها للمخزون إن كانت صالحة. استرداد المبلغ يتم عبر مسار الفواتير والمدفوعات الحالي.", "Buyers request returns from the order page; approve or reject with a reason, then receive the goods and restock them if sellable. Refunds go through the existing invoices & payments flow.")} />
      <DataTable data={list.data} columns={cols} rowKey={(r) => r.id} isLoading={list.isLoading} error={list.error} onRetry={() => void list.refetch()} exportName="returns" initialPageSize={25} emptyTitle={L("لا توجد مرتجعات", "No returns")} />

      <Dialog open={Boolean(decide)} onOpenChange={(v) => { if (!v && !decideM.isPending) setDecide(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{decide?.approve ? L("الموافقة على الإرجاع", "Approve return") : L("رفض الإرجاع", "Reject return")} — <Num>{decide?.r.returnNo ?? ""}</Num></DialogTitle></DialogHeader>
          {decide?.approve && <Field label={L("مبلغ الاسترداد قبل الضريبة", "Refund amount before tax")} htmlFor="r-amt" hint={L("قيمة البضاعة قبل الضريبة، مقترحة من أسعار البنود ولا تتجاوز إجمالي الطلب. عند الاعتماد يصدر إشعار دائن مرتبط بفاتورة الطلب (أو عند إصدارها) يضيف ضريبة البنود ويخفض المستحق دون تعديل الفاتورة.", "Value of the goods before tax, suggested from line prices and no more than the order total. On approval a credit note linked to the order's invoice (or issued with it) adds the lines' tax and reduces what is due without editing the invoice.")}><Input id="r-amt" dir="ltr" className="num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} /></Field>}
          <Field label={L("ملاحظة للمشتري", "Note to buyer")} htmlFor="r-note" required={!decide?.approve}><Textarea id="r-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
          <DialogFooter><Button variant="outline" onClick={() => setDecide(null)}>{L("إلغاء", "Cancel")}</Button><Button variant={decide?.approve ? "default" : "destructive"} disabled={decideM.isPending || (!decide?.approve && note.trim().length < 3)} onClick={() => decide && decideM.mutate({ ...org.input, id: decide.r.id, approve: decide.approve, amount: decide.approve && amount ? amount : undefined, note: note.trim() || undefined })}>{decideM.isPending && <Spinner />}{L("تأكيد", "Confirm")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(receive)} onOpenChange={(v) => { if (!v && !receiveM.isPending) setReceive(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{L("استلام المرتجع", "Receive return")} — <Num>{receive?.returnNo ?? ""}</Num></DialogTitle></DialogHeader>
          <Field label={L("إعادة للمخزون في", "Restock into")} htmlFor="r-wh" hint={L("اختر «بدون إعادة» إذا كانت البضاعة تالفة.", "Choose “no restock” if the goods are damaged.")}><SimpleSelect id="r-wh" value={wh} onChange={setWh} options={[{ value: "", label: L("بدون إعادة للمخزون", "No restock") }, ...(warehouses.data ?? []).filter((w) => w.isActive).map((w) => ({ value: w.id, label: `${w.code} · ${sys(w.name)}` }))]} /></Field>
          <DialogFooter><Button variant="outline" onClick={() => setReceive(null)}>{L("إلغاء", "Cancel")}</Button><Button disabled={receiveM.isPending} onClick={() => receive && receiveM.mutate({ ...org.input, id: receive.id, restockWarehouseId: wh || undefined })}>{receiveM.isPending && <Spinner />}{L("تأكيد الاستلام", "Confirm receipt")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
