import { useEffect, useState } from "react";
import { Archive, CheckCircle2, Layers, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Field, Money, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { n4, SupplierOrgPicker, useSupplierOrg, type SupplierOutputs } from "./_shared";

type Product = SupplierOutputs["list"]["items"][number];
type Status = "draft" | "active" | "archived";

const emptyForm = { sku: "", name: "", description: "", categoryId: "", kind: "product" as "product" | "service", unit: "unit", minOrderQty: "1", leadTimeDays: "", warrantyMonths: "", price: "", taxRatePct: "5", brand: "", barcode: "", status: "draft" as Status };
const dec = (v: string) => v.replace(/[^\d.]/g, "");
const validDec = (v: string) => v === "" || /^\d{1,14}(\.\d{1,4})?$/.test(v);

function statusTag(s: string, L: (a: string, b: string) => string) {
  return <Tag tone={s === "active" ? "teal" : s === "archived" ? "neutral" : "amber"}>{s === "active" ? L("نشط", "Active") : s === "archived" ? L("مؤرشف", "Archived") : L("مسودة", "Draft")}</Tag>;
}

function ProductDialog({ product, open, onOpenChange, onSaved }: { product: Product | null; open: boolean; onOpenChange: (v: boolean) => void; onSaved: () => void }) {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const cat = useProviderCatalog();
  const [form, setForm] = useState(emptyForm);
  useEffect(() => {
    if (!open) return;
    setForm(product ? {
      sku: product.sku ?? "", name: product.name, description: product.description ?? "", categoryId: product.categoryId ?? "", kind: product.kind, unit: product.unit,
      minOrderQty: n4(product.minOrderQty), leadTimeDays: product.leadTimeDays == null ? "" : String(product.leadTimeDays), warrantyMonths: product.warrantyMonths == null ? "" : String(product.warrantyMonths),
      price: product.price == null ? "" : n4(product.price), taxRatePct: product.taxRatePct == null ? "" : n4(product.taxRatePct), brand: product.brand ?? "", barcode: product.barcode ?? "", status: product.status,
    } : emptyForm);
  }, [open, product]);
  const set = <K extends keyof typeof emptyForm>(k: K, v: (typeof emptyForm)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const create = trpc.supplier.create.useMutation();
  const update = trpc.supplier.update.useMutation();
  const pending = create.isPending || update.isPending;
  const canPrice = org.can("pricing.manage");
  const invalid = form.name.trim().length < 2 || !validDec(form.price) || !validDec(form.minOrderQty) || !form.minOrderQty || !/^(\d{1,2}(\.\d{1,4})?)?$/.test(form.taxRatePct);
  async function save() {
    const body = {
      ...org.input, sku: form.sku || undefined, name: form.name.trim(), description: form.description || undefined, categoryId: form.categoryId || undefined, kind: form.kind, unit: form.unit || "unit",
      minOrderQty: form.minOrderQty, leadTimeDays: form.leadTimeDays ? Number(form.leadTimeDays) : undefined, warrantyMonths: form.warrantyMonths ? Number(form.warrantyMonths) : undefined,
      price: form.price || undefined, taxRatePct: form.taxRatePct || undefined, brand: form.brand || undefined, barcode: form.barcode || undefined, status: form.status,
    };
    try {
      if (product) await update.mutateAsync({ ...body, id: product.id });
      else await create.mutateAsync(body);
      toast.success(L("تم الحفظ", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (e) { toast.error(errMsg(e)); }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!pending) onOpenChange(v); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{product ? L("تعديل المنتج", "Edit product") : L("منتج أو خدمة جديدة", "New product or service")}</DialogTitle></DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={L("الاسم", "Name")} htmlFor="p-name" required><Input id="p-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={240} /></Field>
          <Field label="SKU" htmlFor="p-sku"><Input id="p-sku" dir="ltr" value={form.sku} onChange={(e) => set("sku", e.target.value)} maxLength={80} /></Field>
          <Field label={L("النوع", "Type")} htmlFor="p-kind"><SimpleSelect id="p-kind" value={form.kind} onChange={(v) => set("kind", v as typeof form.kind)} options={[{ value: "product", label: L("منتج", "Product") }, { value: "service", label: L("خدمة", "Service") }]} /></Field>
          <Field label={L("التصنيف", "Category")} htmlFor="p-cat"><SimpleSelect id="p-cat" value={form.categoryId} onChange={(v) => set("categoryId", v)} options={[{ value: "", label: L("بدون تصنيف", "No category") }, ...cat.categoryOptions()]} /></Field>
          <Field label={L("سعر الوحدة (د.إ، قبل الضريبة)", "Unit price (AED, excl. VAT)")} htmlFor="p-price" hint={canPrice ? undefined : L("دورك لا يسمح بتعديل الأسعار.", "Your role cannot change prices.")} error={validDec(form.price) ? null : L("رقم غير صالح", "Invalid number")}><Input id="p-price" dir="ltr" inputMode="decimal" className="num" value={form.price} onChange={(e) => set("price", dec(e.target.value))} disabled={!canPrice} /></Field>
          <Field label={L("نسبة الضريبة %", "VAT %")} htmlFor="p-tax"><Input id="p-tax" dir="ltr" inputMode="decimal" className="num" value={form.taxRatePct} onChange={(e) => set("taxRatePct", dec(e.target.value))} disabled={!canPrice} /></Field>
          <Field label={L("الوحدة", "Unit")} htmlFor="p-unit"><Input id="p-unit" value={form.unit} onChange={(e) => set("unit", e.target.value)} maxLength={32} /></Field>
          <Field label={L("الحد الأدنى للطلب", "Minimum order")} htmlFor="p-moq"><Input id="p-moq" dir="ltr" inputMode="decimal" className="num" value={form.minOrderQty} onChange={(e) => set("minOrderQty", dec(e.target.value))} /></Field>
          <Field label={L("العلامة التجارية", "Brand")} htmlFor="p-brand"><Input id="p-brand" value={form.brand} onChange={(e) => set("brand", e.target.value)} maxLength={120} /></Field>
          <Field label={L("الباركود", "Barcode")} htmlFor="p-barcode"><Input id="p-barcode" dir="ltr" value={form.barcode} onChange={(e) => set("barcode", e.target.value)} maxLength={64} /></Field>
          <Field label={L("مدة التجهيز (أيام)", "Lead time (days)")} htmlFor="p-lead"><Input id="p-lead" type="number" min={0} max={3650} dir="ltr" value={form.leadTimeDays} onChange={(e) => set("leadTimeDays", e.target.value)} /></Field>
          <Field label={L("الضمان (أشهر)", "Warranty (months)")} htmlFor="p-war"><Input id="p-war" type="number" min={0} max={120} dir="ltr" value={form.warrantyMonths} onChange={(e) => set("warrantyMonths", e.target.value)} /></Field>
          <Field label={L("الحالة", "Status")} htmlFor="p-status"><SimpleSelect id="p-status" value={form.status} onChange={(v) => set("status", v as Status)} options={[{ value: "draft", label: L("مسودة", "Draft") }, { value: "active", label: L("نشط — متاح للعروض", "Active — available for offers") }, { value: "archived", label: L("مؤرشف", "Archived") }]} /></Field>
          <Field label={L("الوصف", "Description")} htmlFor="p-desc" className="sm:col-span-2"><Textarea id="p-desc" rows={3} value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={5000} /></Field>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>{L("إلغاء", "Cancel")}</Button><Button onClick={() => void save()} disabled={pending || invalid}>{pending ? <Spinner /> : <Save className="size-4" aria-hidden />}{L("حفظ", "Save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TiersDialog({ product, onClose, onSaved }: { product: Product | null; onClose: () => void; onSaved: () => void }) {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const [rows, setRows] = useState<Array<{ minQty: string; unitPrice: string }>>([]);
  useEffect(() => { setRows(product ? product.tiers.map((t) => ({ minQty: n4(t.minQty), unitPrice: n4(t.unitPrice) })) : []); }, [product]);
  const save = trpc.supplier.setPriceTiers.useMutation({ onSuccess: () => { toast.success(L("تم حفظ شرائح الأسعار", "Price breaks saved")); onSaved(); onClose(); }, onError: (e) => toast.error(errMsg(e)) });
  const invalid = rows.some((r) => !r.minQty || !r.unitPrice || !validDec(r.minQty) || !validDec(r.unitPrice) || Number(r.minQty) <= 0);
  return (
    <Dialog open={Boolean(product)} onOpenChange={(v) => { if (!v && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{L("شرائح الأسعار حسب الكمية", "Quantity price breaks")} — {product?.name}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{L("عند ربط بند عرض بهذا المنتج يُستخدم سعر أعلى شريحة لا تتجاوز الكمية المطلوبة، وإلا سعر القائمة.", "When an offer line is linked to this product, the highest break not above the requested quantity is used; otherwise the list price.")} {product?.price != null && <>{L("سعر القائمة:", "List price:")} <Money value={product.price} /></>}</p>
        <div className="space-y-2">
          {rows.map((r, i) => <div key={i} className="flex items-end gap-2">
            <Field label={L("من كمية", "From quantity")} htmlFor={`t-q-${i}`} className="flex-1"><Input id={`t-q-${i}`} dir="ltr" inputMode="decimal" className="num" value={r.minQty} onChange={(e) => setRows((x) => x.map((y, j) => j === i ? { ...y, minQty: dec(e.target.value) } : y))} /></Field>
            <Field label={L("سعر الوحدة", "Unit price")} htmlFor={`t-p-${i}`} className="flex-1"><Input id={`t-p-${i}`} dir="ltr" inputMode="decimal" className="num" value={r.unitPrice} onChange={(e) => setRows((x) => x.map((y, j) => j === i ? { ...y, unitPrice: dec(e.target.value) } : y))} /></Field>
            <Button variant="ghost" size="icon" aria-label={L("حذف", "Remove")} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button>
          </div>)}
          {rows.length < 10 && <Button variant="outline" size="sm" onClick={() => setRows((x) => [...x, { minQty: "", unitPrice: "" }])}><Plus className="size-4" aria-hidden />{L("إضافة شريحة", "Add break")}</Button>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={save.isPending}>{L("إلغاء", "Cancel")}</Button><Button disabled={save.isPending || invalid || !product} onClick={() => product && save.mutate({ ...org.input, productId: product.id, tiers: rows })}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{L("حفظ", "Save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function SupplierCatalog() {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<"all" | Status>("all");
  const [editing, setEditing] = useState<Product | null>(null);
  const [dialog, setDialog] = useState(false);
  const [tiersFor, setTiersFor] = useState<Product | null>(null);
  const list = trpc.supplier.list.useQuery({ ...org.input, status, page: 1, pageSize: 100 }, { enabled: Boolean(org.orgId) });
  const refresh = () => { void utils.supplier.list.invalidate(); void utils.supplier.dashboard.invalidate(); void utils.supplier.catalogForQuote.invalidate(); };
  const setSt = trpc.supplier.setStatus.useMutation({ onSuccess: refresh, onError: (e) => toast.error(errMsg(e)) });
  const canEdit = org.can("catalog.manage");
  const canPrice = org.can("pricing.manage");

  if (org.orgs.isLoading) return <PageSkeleton />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر", "No merchant account")} />;

  const columns: Column<Product>[] = [
    { key: "name", header: L("المنتج", "Product"), sortValue: (p) => p.name, searchValue: (p) => `${p.name} ${p.sku ?? ""} ${p.brand ?? ""} ${p.barcode ?? ""}`, cell: (p) => <div className="min-w-48"><p className="font-semibold">{p.name}</p><p className="text-xs text-muted-foreground" dir="ltr">{[p.sku, p.brand, p.unit].filter(Boolean).join(" · ")}</p></div>, csv: (p) => p.name },
    { key: "status", header: L("الحالة", "Status"), cell: (p) => statusTag(p.status, L), sortValue: (p) => p.status, csv: (p) => p.status },
    { key: "price", header: L("السعر", "Price"), cell: (p) => p.price == null ? <span className="text-xs text-muted-foreground">{L("غير مسعّر", "Not priced")}</span> : <div><Money value={p.price} />{p.tiers.length > 0 && <p className="text-xs text-muted-foreground"><Num>{p.tiers.length}</Num> {L("شرائح", "breaks")}</p>}</div>, sortValue: (p) => Number(p.price ?? -1), csv: (p) => p.price ?? "" },
    { key: "stock", header: L("المتاح / الرصيد", "Available / on hand"), cell: (p) => p.kind === "service" ? "—" : <span className="num" dir="ltr">{n4(p.available)} / {n4(p.onHand)}</span>, sortValue: (p) => Number(p.available), csv: (p) => p.available },
    { key: "actions", header: "", cell: (p) => <div className="flex flex-wrap gap-1">
      {canEdit && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(p); setDialog(true); }}><Pencil className="size-4" aria-hidden />{L("تعديل", "Edit")}</Button>}
      {canPrice && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setTiersFor(p); }}><Layers className="size-4" aria-hidden />{L("شرائح", "Breaks")}</Button>}
      {canEdit && p.status !== "active" && <Button size="sm" variant="ghost" disabled={setSt.isPending} onClick={(e) => { e.stopPropagation(); setSt.mutate({ ...org.input, id: p.id, status: "active" }); }}><CheckCircle2 className="size-4" aria-hidden />{L("تفعيل", "Activate")}</Button>}
      {canEdit && p.status !== "archived" && <Button size="sm" variant="ghost" disabled={setSt.isPending} onClick={(e) => { e.stopPropagation(); setSt.mutate({ ...org.input, id: p.id, status: "archived" }); }}><Archive className="size-4" aria-hidden />{L("أرشفة", "Archive")}</Button>}
    </div> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={L("المنتجات والأسعار", "Products & prices")} subtitle={L("كتالوج منشأتك: أسعار القائمة، الضريبة، شرائح الكمية والمخزون المتاح. المنتجات النشطة فقط يمكن ربطها بعروض الأسعار.", "Your business catalog: list prices, VAT, quantity breaks and available stock. Only active products can be linked to offers.")} actions={<div className="flex flex-wrap gap-2"><SupplierOrgPicker />{canEdit && <Button onClick={() => { setEditing(null); setDialog(true); }}><Plus className="size-4" aria-hidden />{L("منتج جديد", "New product")}</Button>}</div>} />
      <Note tone="privacy">{L("الكتالوج خاص بمنشأتك ولا يظهر للمشترين. عند ربط بند عرض بمنتج، يرى المشتري الوصف والسعر فقط دون هويتك حتى الترسية.", "Your catalog is private to your business. When an offer line is linked to a product the buyer sees only the description and price — never your identity — until award.")}</Note>
      <Section title={L("الكتالوج", "Catalog")}>
        {list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> :
          <DataTable data={list.data?.items} columns={columns} rowKey={(p) => p.id} isLoading={list.isLoading} exportName="catalog" initialPageSize={25}
            toolbar={<div className="flex flex-wrap gap-2"><SimpleSelect className="w-40" ariaLabel={L("الحالة", "Status")} value={status} onChange={(v) => setStatus(v as typeof status)} options={[{ value: "all", label: L("كل الحالات", "All statuses") }, { value: "active", label: L("نشط", "Active") }, { value: "draft", label: L("مسودة", "Draft") }, { value: "archived", label: L("مؤرشف", "Archived") }]} /></div>}
            emptyTitle={L("لا توجد منتجات", "No products")} empty={L("أضف أول منتج أو خدمة لبناء كتالوجك.", "Add your first product or service to build your catalog.")} />}
      </Section>
      <ProductDialog product={editing} open={dialog} onOpenChange={setDialog} onSaved={refresh} />
      <TiersDialog product={tiersFor} onClose={() => setTiersFor(null)} onSaved={refresh} />
    </div>
  );
}
