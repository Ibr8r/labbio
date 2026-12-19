import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ExternalLink, Truck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Field, Money, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { n4, SupplierOrgPicker, useSupplierOrg, type SupplierOutputs } from "./_shared";

type Order = SupplierOutputs["orders"][number];

function DispatchDialog({ order, onClose }: { order: Order | null; onClose: () => void }) {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const utils = trpc.useUtils();
  const warehouses = trpc.supplier.warehouses.useQuery(org.input, { enabled: Boolean(order && org.orgId) });
  const [wh, setWh] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!order) return;
    setQty(Object.fromEntries(order.lines.filter((l) => l.supplierProductId).map((l) => [l.supplierProductId!, String(Math.max(0, Number(l.quantity) - Number(l.dispatched)))])));
    setNote("");
  }, [order]);
  useEffect(() => { if (!wh && warehouses.data?.length) setWh(warehouses.data.find((w) => w.isActive)?.id ?? ""); }, [warehouses.data, wh]);
  const dispatch = trpc.supplier.dispatch.useMutation({ onSuccess: () => { toast.success(L("تم تسجيل الشحن وخصم المخزون", "Dispatch recorded and stock deducted")); void utils.supplier.orders.invalidate(); void utils.supplier.list.invalidate(); void utils.supplier.dashboard.invalidate(); onClose(); }, onError: (e) => toast.error(errMsg(e)) });
  const lines = Object.entries(qty).filter(([, q]) => Number(q) > 0).map(([productId, quantity]) => ({ productId, quantity }));
  return (
    <Dialog open={Boolean(order)} onOpenChange={(v) => { if (!v && !dispatch.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{L("شحن بضاعة", "Dispatch goods")} — <Num>{order?.projectNo ?? ""}</Num></DialogTitle></DialogHeader>
        <Field label={L("من مستودع", "From warehouse")} htmlFor="d-wh"><SimpleSelect id="d-wh" value={wh} onChange={setWh} options={(warehouses.data ?? []).filter((w) => w.isActive).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} /></Field>
        <div className="space-y-2">{order?.lines.filter((l) => l.supplierProductId).map((l) => <div key={l.id} className="flex items-end gap-3">
          <div className="min-w-0 flex-1 text-sm"><p className="truncate font-medium">{l.description}</p><p className="text-xs text-muted-foreground">{L("مطلوب", "Ordered")} <Num>{n4(l.quantity)}</Num> · {L("تم شحنه", "Dispatched")} <Num>{n4(l.dispatched)}</Num></p></div>
          <Input aria-label={L("كمية الشحن", "Dispatch qty")} className="num w-28" dir="ltr" inputMode="decimal" value={qty[l.supplierProductId!] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [l.supplierProductId!]: e.target.value.replace(/[^\d.]/g, "") }))} />
        </div>)}</div>
        <Field label={L("ملاحظة / رقم بوليصة الشحن", "Note / waybill no.")} htmlFor="d-note"><Input id="d-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={dispatch.isPending}>{L("إلغاء", "Cancel")}</Button><Button disabled={!wh || !lines.length || dispatch.isPending} onClick={() => order && dispatch.mutate({ ...org.input, projectId: order.id, warehouseId: wh, lines, note: note || undefined })}>{dispatch.isPending ? <Spinner /> : <Truck className="size-4" aria-hidden />}{L("تأكيد الشحن", "Confirm dispatch")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function SupplierOrders() {
  const { L, locale } = useI18n();
  const org = useSupplierOrg();
  const [status, setStatus] = useState<"open" | "completed" | "all">("open");
  const orders = trpc.supplier.orders.useQuery({ ...org.input, status }, { enabled: Boolean(org.orgId) });
  const [dispatching, setDispatching] = useState<Order | null>(null);
  if (org.orgs.isLoading) return <PageSkeleton />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر", "No merchant account")} />;
  const canShip = org.can("orders.fulfil");
  return (
    <div className="space-y-6">
      <PageHeader title={L("الطلبات والتسليم", "Orders & delivery")} subtitle={L("كل عرض تمت ترسيته يصبح طلب بيع: اشحن الكميات من مستودعاتك ثم سلّم الطلب من صفحته ليؤكد المشتري الاستلام.", "Every awarded offer becomes a sales order: dispatch quantities from your warehouses, then submit delivery from the order page for buyer acceptance.")} actions={<div className="flex gap-2"><SupplierOrgPicker /><SimpleSelect className="w-40" ariaLabel={L("الحالة", "Status")} value={status} onChange={(v) => setStatus(v as typeof status)} options={[{ value: "open", label: L("قيد التنفيذ", "Open") }, { value: "completed", label: L("مكتملة", "Completed") }, { value: "all", label: L("الكل", "All") }]} /></div>} />
      <Note tone="info">{L("الشحن يخصم المخزون فوراً ويسجل حركة مرتبطة بالطلب. البنود غير المرتبطة بمنتج من الكتالوج تُسلَّم دون خصم مخزون.", "Dispatch deducts stock immediately and records a movement linked to the order. Lines not linked to a catalog product are delivered without stock deduction.")}</Note>
      {orders.error ? <ErrorState error={orders.error} onRetry={() => void orders.refetch()} /> : orders.isLoading ? <Spinner /> : !orders.data?.length ? <EmptyState title={L("لا توجد طلبات", "No orders")} hint={L("تظهر الطلبات هنا بعد ترسية عروضك على طلبات الشراء أو المزادات.", "Orders appear here after your offers on purchase requests or auctions are awarded.")} action={<Button asChild variant="outline"><Link href="/supplier/opportunities">{L("الفرص", "Opportunities")}</Link></Button>} /> :
        <div className="space-y-4">{orders.data.map((o) => {
          const goods = o.lines.filter((l) => l.supplierProductId);
          return <Section key={o.id} title={<span className="flex flex-wrap items-center gap-2">{o.title} <Num className="text-xs text-muted-foreground">{o.projectNo}</Num><StatusBadge kind="project" status={o.status} />{goods.length > 0 && (o.fullyDispatched ? <Tag tone="teal">{L("شُحن بالكامل", "Fully dispatched")}</Tag> : <Tag tone="amber">{L("بانتظار الشحن", "Awaiting dispatch")}</Tag>)}</span>}
            description={<span>{fmtDate(o.createdAt, locale)}{o.total && <> · <Money value={o.total} currency={o.currency} /></>}</span>}
            actions={<div className="flex flex-wrap gap-2">{canShip && goods.length > 0 && !o.fullyDispatched && ["scheduled", "in_progress", "awaiting_confirmation"].includes(o.status) && <Button size="sm" onClick={() => setDispatching(o)}><Truck className="size-4" aria-hidden />{L("شحن", "Dispatch")}</Button>}<Button size="sm" variant="outline" asChild><Link href={`/supplier/projects/${o.id}`}><ExternalLink className="size-4" aria-hidden />{L("صفحة الطلب والتسليم", "Order & delivery page")}</Link></Button></div>}>
            <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="py-1 text-start">{L("البند", "Item")}</th><th className="text-start">{L("الكمية", "Qty")}</th><th className="text-start">{L("تم شحنه", "Dispatched")}</th><th className="text-start">{L("الإجمالي", "Total")}</th></tr></thead>
              <tbody className="divide-y divide-border">{o.lines.map((l) => <tr key={l.id}><td className="py-1.5">{l.description}{!l.supplierProductId && <span className="ms-2 text-xs text-muted-foreground">({L("غير مرتبط بالكتالوج", "not catalog-linked")})</span>}</td><td><Num>{n4(l.quantity)}</Num> {l.unit}</td><td><Num>{l.supplierProductId ? n4(l.dispatched) : "—"}</Num></td><td><Money value={l.lineTotal} currency={o.currency} /></td></tr>)}</tbody></table></div>
          </Section>;
        })}</div>}
      <DispatchDialog order={dispatching} onClose={() => setDispatching(null)} />
    </div>
  );
}
