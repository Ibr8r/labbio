import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, PackagePlus, Pencil, Plus, Save, SlidersHorizontal, Warehouse } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, Field, Num, PageHeader, PageSkeleton, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { movementLabel, n4, SupplierOrgPicker, useSupplierOrg, type SupplierOutputs } from "./_shared";

type WarehouseRow = SupplierOutputs["warehouses"][number];
type Mode = "receipt" | "adjustment" | "reservation" | "release" | "transfer";
const dec = (v: string, signed = false) => (signed ? v.replace(/[^\d.-]/g, "").replace(/(?!^)-/g, "") : v.replace(/[^\d.]/g, ""));

function WarehouseDialog({ row, open, onOpenChange, onSaved }: { row: WarehouseRow | null; open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void }) {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const cat = useProviderCatalog();
  const [f, setF] = useState({ code: "", name: "", emirateCode: "", city: "", address: "", isActive: true });
  useEffect(() => { if (open) setF(row ? { code: row.code, name: row.name, emirateCode: row.emirateCode ?? "", city: row.city ?? "", address: row.address ?? "", isActive: row.isActive } : { code: "", name: "", emirateCode: "", city: "", address: "", isActive: true }); }, [open, row]);
  const save = trpc.supplier.saveWarehouse.useMutation({ onSuccess: () => { toast.success(L("تم حفظ المستودع", "Warehouse saved")); onSaved(); onOpenChange(false); }, onError: (e) => toast.error(errMsg(e)) });
  const valid = /^[A-Za-z0-9_-]{1,40}$/.test(f.code) && f.name.trim().length >= 2;
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!save.isPending) onOpenChange(v); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{row ? L("تعديل مستودع", "Edit warehouse") : L("مستودع جديد", "New warehouse")}</DialogTitle></DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={L("الرمز", "Code")} htmlFor="w-code" required hint={L("أحرف لاتينية وأرقام و - أو _", "Latin letters, digits, - or _")}><Input id="w-code" dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={40} /></Field>
          <Field label={L("الاسم", "Name")} htmlFor="w-name" required><Input id="w-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={160} /></Field>
          <Field label={L("الإمارة", "Emirate")} htmlFor="w-em"><SimpleSelect id="w-em" value={f.emirateCode} onChange={(v) => setF({ ...f, emirateCode: v })} options={[{ value: "", label: "—" }, ...cat.regionOptions()]} /></Field>
          <Field label={L("المدينة", "City")} htmlFor="w-city"><Input id="w-city" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} maxLength={100} /></Field>
          <Field label={L("العنوان", "Address")} htmlFor="w-addr" className="sm:col-span-2"><Input id="w-addr" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={500} /></Field>
          <Field label={L("الحالة", "Status")} htmlFor="w-act"><SimpleSelect id="w-act" value={f.isActive ? "1" : "0"} onChange={(v) => setF({ ...f, isActive: v === "1" })} options={[{ value: "1", label: L("فعّال", "Active") }, { value: "0", label: L("متوقف", "Inactive") }]} /></Field>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>{L("إلغاء", "Cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate({ ...org.input, id: row?.id, code: f.code, name: f.name.trim(), emirateCode: f.emirateCode || undefined, city: f.city || undefined, address: f.address || undefined, isActive: f.isActive })}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{L("حفظ", "Save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog({ mode, onClose, warehouses, products, onSaved, preset }: { mode: Mode | null; onClose: () => void; warehouses: WarehouseRow[]; products: Array<{ id: string; name: string; sku: string | null }>; onSaved: () => void; preset?: { productId?: string; warehouseId?: string } }) {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const [f, setF] = useState({ productId: "", warehouseId: "", toWarehouseId: "", quantity: "", reason: "", reorderPoint: "" });
  useEffect(() => { if (mode) setF({ productId: preset?.productId ?? products[0]?.id ?? "", warehouseId: preset?.warehouseId ?? warehouses[0]?.id ?? "", toWarehouseId: "", quantity: "", reason: "", reorderPoint: "" }); }, [mode, preset, products, warehouses]);
  const opts = { onSuccess: () => { toast.success(L("تم تسجيل الحركة", "Movement recorded")); onSaved(); onClose(); }, onError: (e: unknown) => toast.error(errMsg(e)) };
  const move = trpc.supplier.moveStock.useMutation(opts);
  const transfer = trpc.supplier.transferStock.useMutation(opts);
  const pending = move.isPending || transfer.isPending;
  const qtyOk = mode === "adjustment" ? /^-?\d{1,14}(\.\d{1,4})?$/.test(f.quantity) && Number(f.quantity) !== 0 : /^\d{1,14}(\.\d{1,4})?$/.test(f.quantity) && Number(f.quantity) > 0;
  const valid = Boolean(f.productId && f.warehouseId && qtyOk && (mode === "transfer" ? f.toWarehouseId && f.toWarehouseId !== f.warehouseId : f.reason.trim().length >= 2));
  const title: Record<Mode, string> = { receipt: L("استلام بضاعة", "Receive goods"), adjustment: L("تسوية رصيد (+/−)", "Stock adjustment (+/−)"), reservation: L("حجز كمية", "Reserve quantity"), release: L("فك حجز", "Release reservation"), transfer: L("تحويل بين مستودعين", "Transfer between warehouses") };
  const whOpts = warehouses.filter((w) => w.isActive).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }));
  return (
    <Dialog open={Boolean(mode)} onOpenChange={(v) => { if (!v && !pending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{mode ? title[mode] : ""}</DialogTitle></DialogHeader>
        <div className="grid gap-4">
          <Field label={L("المنتج", "Product")} htmlFor="m-prod"><SimpleSelect id="m-prod" value={f.productId} onChange={(v) => setF({ ...f, productId: v })} options={products.map((p) => ({ value: p.id, label: `${p.sku ? `${p.sku} · ` : ""}${p.name}` }))} /></Field>
          <Field label={mode === "transfer" ? L("من مستودع", "From warehouse") : L("المستودع", "Warehouse")} htmlFor="m-wh"><SimpleSelect id="m-wh" value={f.warehouseId} onChange={(v) => setF({ ...f, warehouseId: v })} options={whOpts} /></Field>
          {mode === "transfer" && <Field label={L("إلى مستودع", "To warehouse")} htmlFor="m-to"><SimpleSelect id="m-to" value={f.toWarehouseId} onChange={(v) => setF({ ...f, toWarehouseId: v })} options={[{ value: "", label: "—" }, ...whOpts.filter((o) => o.value !== f.warehouseId)]} /></Field>}
          <Field label={L("الكمية", "Quantity")} htmlFor="m-qty" hint={mode === "adjustment" ? L("استخدم رقماً سالباً للإنقاص (تالف، فاقد...).", "Use a negative number to reduce (damaged, lost…).") : undefined}><Input id="m-qty" dir="ltr" inputMode="decimal" className="num" value={f.quantity} onChange={(e) => setF({ ...f, quantity: dec(e.target.value, mode === "adjustment") })} /></Field>
          <Field label={L("السبب / المرجع", "Reason / reference")} htmlFor="m-reason" required={mode !== "transfer"}><Input id="m-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} placeholder={mode === "receipt" ? L("مثال: فاتورة مورد 1043", "e.g. vendor bill 1043") : ""} /></Field>
          {mode === "receipt" && <Field label={L("حد إعادة الطلب (اختياري)", "Reorder point (optional)")} htmlFor="m-rp"><Input id="m-rp" dir="ltr" inputMode="decimal" className="num" value={f.reorderPoint} onChange={(e) => setF({ ...f, reorderPoint: dec(e.target.value) })} /></Field>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={pending}>{L("إلغاء", "Cancel")}</Button><Button disabled={!valid || pending} onClick={() => {
          if (!mode) return;
          if (mode === "transfer") transfer.mutate({ ...org.input, productId: f.productId, fromWarehouseId: f.warehouseId, toWarehouseId: f.toWarehouseId, quantity: f.quantity, reason: f.reason || undefined });
          else move.mutate({ ...org.input, productId: f.productId, warehouseId: f.warehouseId, type: mode, quantity: f.quantity, reason: f.reason.trim(), reorderPoint: f.reorderPoint || undefined });
        }}>{pending ? <Spinner /> : <Save className="size-4" aria-hidden />}{L("تسجيل", "Record")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Balance = { key: string; productId: string; name: string; sku: string | null; warehouseId: string | null; warehouse: string; quantity: string; reserved: string; available: number; reorderPoint: string };

export default function SupplierInventory() {
  const { L, locale } = useI18n();
  const org = useSupplierOrg();
  const utils = trpc.useUtils();
  const enabled = Boolean(org.orgId);
  const warehouses = trpc.supplier.warehouses.useQuery(org.input, { enabled });
  const products = trpc.supplier.list.useQuery({ ...org.input, status: "all", page: 1, pageSize: 100 }, { enabled });
  const [whFilter, setWhFilter] = useState("");
  const movements = trpc.supplier.movements.useQuery({ ...org.input, warehouseId: whFilter || undefined, page: 1, pageSize: 100 }, { enabled });
  const [whDialog, setWhDialog] = useState<{ open: boolean; row: WarehouseRow | null }>({ open: false, row: null });
  const [mode, setMode] = useState<Mode | null>(null);
  const [preset, setPreset] = useState<{ productId?: string; warehouseId?: string } | undefined>();
  const canStock = org.can("inventory.manage");
  const refresh = () => { void utils.supplier.warehouses.invalidate(); void utils.supplier.list.invalidate(); void utils.supplier.movements.invalidate(); void utils.supplier.dashboard.invalidate(); };

  const goods = useMemo(() => (products.data?.items ?? []).filter((p) => p.kind === "product" && p.status !== "archived"), [products.data]);
  const balances: Balance[] = useMemo(() => (products.data?.items ?? []).flatMap((p) => p.inventory.map((i) => ({
    key: i.id, productId: p.id, name: p.name, sku: p.sku, warehouseId: i.warehouseId, warehouse: warehouses.data?.find((w) => w.id === i.warehouseId)?.name ?? i.warehouseLabel,
    quantity: i.quantity, reserved: i.reservedQuantity, available: Number(i.quantity) - Number(i.reservedQuantity), reorderPoint: i.reorderPoint,
  }))).filter((b) => !whFilter || b.warehouseId === whFilter), [products.data, warehouses.data, whFilter]);

  if (org.orgs.isLoading) return <PageSkeleton />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر", "No merchant account")} />;

  const balanceCols: Column<Balance>[] = [
    { key: "p", header: L("المنتج", "Product"), cell: (b) => <div><p className="font-medium">{b.name}</p>{b.sku && <p className="text-xs text-muted-foreground" dir="ltr">{b.sku}</p>}</div>, sortValue: (b) => b.name, searchValue: (b) => `${b.name} ${b.sku ?? ""}`, csv: (b) => b.name },
    { key: "w", header: L("المستودع", "Warehouse"), cell: (b) => b.warehouse, sortValue: (b) => b.warehouse, csv: (b) => b.warehouse },
    { key: "q", header: L("الرصيد", "On hand"), cell: (b) => <Num>{n4(b.quantity)}</Num>, sortValue: (b) => Number(b.quantity), csv: (b) => b.quantity },
    { key: "r", header: L("محجوز", "Reserved"), cell: (b) => <Num>{n4(b.reserved)}</Num>, sortValue: (b) => Number(b.reserved), csv: (b) => b.reserved },
    { key: "a", header: L("المتاح", "Available"), cell: (b) => <span className="flex items-center gap-2"><Num>{String(b.available)}</Num>{b.available <= Number(b.reorderPoint) && <Tag tone="red">{L("تحت الحد", "Low")}</Tag>}</span>, sortValue: (b) => b.available, csv: (b) => b.available },
    { key: "rp", header: L("حد الطلب", "Reorder at"), cell: (b) => <Num>{n4(b.reorderPoint)}</Num>, hideOnMobile: true },
    ...(canStock ? [{ key: "act", header: "", cell: (b: Balance) => <Button size="sm" variant="ghost" onClick={() => { setPreset({ productId: b.productId, warehouseId: b.warehouseId ?? undefined }); setMode("receipt"); }}><PackagePlus className="size-4" aria-hidden />{L("استلام", "Receive")}</Button> }] : []),
  ];
  type Mv = NonNullable<typeof movements.data>["items"][number];
  const mvCols: Column<Mv>[] = [
    { key: "t", header: L("التاريخ", "Date"), cell: (m) => <span className="text-xs">{fmtDateTime(m.createdAt, locale)}</span>, sortValue: (m) => new Date(m.createdAt).getTime(), csv: (m) => new Date(m.createdAt).toISOString() },
    { key: "type", header: L("الحركة", "Movement"), cell: (m) => <Tag tone={Number(m.quantityDelta) < 0 ? "amber" : Number(m.quantityDelta) > 0 ? "teal" : "neutral"}>{movementLabel(m.type, L)}</Tag>, csv: (m) => m.type },
    { key: "p", header: L("المنتج", "Product"), cell: (m) => m.productName ?? "—", searchValue: (m) => `${m.productName ?? ""} ${m.sku ?? ""} ${m.reason ?? ""}`, csv: (m) => m.productName ?? "" },
    { key: "w", header: L("المستودع", "Warehouse"), cell: (m) => <span dir="ltr">{m.warehouseCode ?? "—"}</span>, csv: (m) => m.warehouseCode ?? "" },
    { key: "q", header: L("الكمية", "Qty"), cell: (m) => <span className="num" dir="ltr">{Number(m.quantityDelta) !== 0 ? `${Number(m.quantityDelta) > 0 ? "+" : ""}${n4(m.quantityDelta)}` : `${L("حجز", "res.")} ${Number(m.reservedDelta) > 0 ? "+" : ""}${n4(m.reservedDelta)}`}</span>, csv: (m) => m.quantityDelta },
    { key: "b", header: L("الرصيد بعد", "Balance after"), cell: (m) => <Num>{n4(m.balanceAfter)}</Num>, csv: (m) => m.balanceAfter },
    { key: "why", header: L("السبب / بواسطة", "Reason / by"), cell: (m) => <div className="max-w-xs text-xs"><p className="truncate">{m.reason ?? "—"}</p><p className="text-muted-foreground">{m.userName ?? ""}</p></div>, hideOnMobile: true, csv: (m) => m.reason ?? "" },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={L("المخزون والمستودعات", "Inventory & warehouses")} subtitle={L("كل تغيير في الرصيد يُسجَّل كحركة مع المستخدم والسبب. لا يمكن أن ينزل الرصيد تحت الصفر أو يتجاوز الحجز المتاح.", "Every stock change is recorded as a movement with user and reason. Balances never go below zero and reservations never exceed stock.")}
        actions={<div className="flex flex-wrap gap-2"><SupplierOrgPicker />{canStock && <><Button onClick={() => { setPreset(undefined); setMode("receipt"); }} disabled={!goods.length || !warehouses.data?.length}><PackagePlus className="size-4" aria-hidden />{L("استلام", "Receive")}</Button><Button variant="outline" onClick={() => { setPreset(undefined); setMode("adjustment"); }} disabled={!goods.length}><SlidersHorizontal className="size-4" aria-hidden />{L("تسوية", "Adjust")}</Button><Button variant="outline" onClick={() => { setPreset(undefined); setMode("transfer"); }} disabled={(warehouses.data?.length ?? 0) < 2}><ArrowLeftRight className="size-4" aria-hidden />{L("تحويل", "Transfer")}</Button></>}</div>} />

      <Section title={L("المستودعات", "Warehouses")} actions={canStock && <Button size="sm" variant="outline" onClick={() => setWhDialog({ open: true, row: null })}><Plus className="size-4" aria-hidden />{L("مستودع", "Warehouse")}</Button>}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {(warehouses.data ?? []).map((w) => <button type="button" key={w.id} onClick={() => setWhFilter(whFilter === w.id ? "" : w.id)} className={`surface flex items-start justify-between gap-3 p-4 text-start transition ${whFilter === w.id ? "ring-2 ring-teal" : ""}`}>
            <div className="min-w-0"><p className="flex items-center gap-2 font-semibold"><Warehouse className="size-4 text-teal" aria-hidden />{w.name}</p><p className="mt-1 text-xs text-muted-foreground" dir="ltr">{w.code}{w.city ? ` · ${w.city}` : ""}</p><p className="mt-2 text-sm"><Num>{w.lines}</Num> {L("صنف", "items")} · <Num>{n4(w.units)}</Num> {L("وحدة", "units")}</p></div>
            <div className="flex flex-col items-end gap-2">{!w.isActive && <Tag>{L("متوقف", "Inactive")}</Tag>}{canStock && <span role="button" tabIndex={0} aria-label={L("تعديل", "Edit")} className="rounded p-1 hover:bg-muted" onClick={(e) => { e.stopPropagation(); setWhDialog({ open: true, row: w }); }} onKeyDown={(e) => { if (e.key === "Enter") { e.stopPropagation(); setWhDialog({ open: true, row: w }); } }}><Pencil className="size-4" /></span>}</div>
          </button>)}
        </div>
        {whFilter && <p className="mt-2 text-xs text-muted-foreground">{L("التصفية حسب المستودع المحدد — اضغط عليه مجدداً لإلغائها.", "Filtered by the selected warehouse — click it again to clear.")}</p>}
      </Section>

      <Tabs defaultValue="balances">
        <TabsList><TabsTrigger value="balances">{L("الأرصدة", "Balances")}</TabsTrigger><TabsTrigger value="movements">{L("سجل الحركات", "Movement log")}</TabsTrigger></TabsList>
        <TabsContent value="balances" className="mt-4"><DataTable data={balances} columns={balanceCols} rowKey={(b) => b.key} isLoading={products.isLoading} exportName="stock-balances" initialPageSize={25} emptyTitle={L("لا توجد أرصدة بعد", "No balances yet")} empty={L("سجّل أول استلام لبدء تتبع المخزون.", "Record a first receipt to start tracking stock.")} /></TabsContent>
        <TabsContent value="movements" className="mt-4"><DataTable data={movements.data?.items} columns={mvCols} rowKey={(m) => m.id} isLoading={movements.isLoading} error={movements.error} onRetry={() => void movements.refetch()} exportName="stock-movements" initialPageSize={25} emptyTitle={L("لا توجد حركات", "No movements")} /></TabsContent>
      </Tabs>

      <WarehouseDialog row={whDialog.row} open={whDialog.open} onOpenChange={(v) => setWhDialog((s) => ({ ...s, open: v }))} onSaved={refresh} />
      <MoveDialog mode={mode} onClose={() => setMode(null)} warehouses={warehouses.data ?? []} products={goods} onSaved={refresh} preset={preset} />
    </div>
  );
}
