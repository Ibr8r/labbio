import { useState } from "react";
import { Plus, Save } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, Field, Note, PageHeader, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";

const emptyForm = { sku: "", name: "", description: "", kind: "product" as "product" | "service", unit: "unit", minOrderQty: "1", leadTimeDays: "", warrantyMonths: "" };

type InventoryEditorProps = {
  productId: string;
  initial?: { quantity: string | null; reservedQuantity: string | null; reorderPoint: string | null; warehouseLabel: string };
  onSaved: () => void;
};

function InventoryEditor({ productId, initial, onSaved }: InventoryEditorProps) {
  const { L } = useI18n();
  const [quantity, setQuantity] = useState(initial?.quantity ?? "0");
  const [reservedQuantity, setReservedQuantity] = useState(initial?.reservedQuantity ?? "0");
  const [reorderPoint, setReorderPoint] = useState(initial?.reorderPoint ?? "0");
  const inventory = trpc.supplier.setInventory.useMutation({ onSuccess: onSaved });
  return (
    <div className="mt-4 grid gap-3 rounded-lg border border-border bg-muted/20 p-3 sm:grid-cols-4 sm:items-end">
      <Field label={L("الكمية", "Quantity")} htmlFor={`quantity-${productId}`}><Input id={`quantity-${productId}`} inputMode="decimal" dir="ltr" value={quantity} onChange={(e) => setQuantity(e.target.value)} disabled={inventory.isPending} /></Field>
      <Field label={L("محجوزة", "Reserved")} htmlFor={`reserved-${productId}`}><Input id={`reserved-${productId}`} inputMode="decimal" dir="ltr" value={reservedQuantity} onChange={(e) => setReservedQuantity(e.target.value)} disabled={inventory.isPending} /></Field>
      <Field label={L("حد إعادة الطلب", "Reorder point")} htmlFor={`reorder-${productId}`}><Input id={`reorder-${productId}`} inputMode="decimal" dir="ltr" value={reorderPoint} onChange={(e) => setReorderPoint(e.target.value)} disabled={inventory.isPending} /></Field>
      <Button type="button" onClick={() => inventory.mutate({ productId, quantity, reservedQuantity, reorderPoint })} disabled={inventory.isPending}><Save className="size-4" aria-hidden />{inventory.isPending ? <Spinner /> : L("حفظ المخزون", "Save stock")}</Button>
      {inventory.error && <p className="text-sm text-destructive sm:col-span-4" role="alert">{L("تعذر حفظ المخزون. تحقق من القيم المدخلة.", "Stock could not be saved. Check the entered values.")}</p>}
    </div>
  );
}

export default function SupplierCatalog() {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<"all" | "draft" | "active" | "archived">("all");
  const [form, setForm] = useState(emptyForm);
  const list = trpc.supplier.list.useQuery({ status, page: 1, pageSize: 100 });
  const create = trpc.supplier.create.useMutation({ onSuccess: async () => { setForm(emptyForm); await utils.supplier.list.invalidate(); await utils.supplier.dashboard.invalidate(); } });
  const update = <K extends keyof typeof emptyForm>(key: K, value: (typeof emptyForm)[K]) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <div className="space-y-6">
      <PageHeader title={L("كتالوج المنتجات والخدمات", "Products & services catalog")} subtitle={L("أضف ما يقدمه نشاطك دون نشر أي بيانات أو أسعار قبل اعتمادك لها.", "Add what your business supplies without publishing data or prices before you approve it.")} />
      <Note tone="privacy">{L("تُحفظ بيانات الكتالوج داخل منظمة المورد. الأسعار والعروض والتواصل مع المشترين ستُضاف في مراحل منفصلة مع ضوابط السرية الحالية.", "Catalog data is stored inside the supplier organization. Pricing, quotations and buyer communication will be added in separate stages with the platform's existing privacy controls.")}</Note>
      <Section title={L("إضافة عنصر جديد", "Add a catalog item")}>
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); create.mutate({ sku: form.sku || undefined, name: form.name, description: form.description || undefined, kind: form.kind, unit: form.unit, minOrderQty: form.minOrderQty, leadTimeDays: form.leadTimeDays ? Number(form.leadTimeDays) : undefined, warrantyMonths: form.warrantyMonths ? Number(form.warrantyMonths) : undefined }); }}>
          <Field label={L("الاسم", "Name")} htmlFor="supplier-product-name" required><Input id="supplier-product-name" value={form.name} onChange={(e) => update("name", e.target.value)} maxLength={240} required /></Field>
          <Field label={L("رمز المنتج SKU", "SKU")} htmlFor="supplier-product-sku"><Input id="supplier-product-sku" value={form.sku} onChange={(e) => update("sku", e.target.value)} maxLength={80} dir="ltr" /></Field>
          <Field label={L("النوع", "Type")} htmlFor="supplier-product-kind"><SimpleSelect id="supplier-product-kind" value={form.kind} onChange={(value) => update("kind", value as typeof form.kind)} options={[{ value: "product", label: L("منتج", "Product") }, { value: "service", label: L("خدمة", "Service") }]} /></Field>
          <Field label={L("الوحدة", "Unit")} htmlFor="supplier-product-unit"><Input id="supplier-product-unit" value={form.unit} onChange={(e) => update("unit", e.target.value)} maxLength={32} /></Field>
          <Field label={L("الحد الأدنى للطلب", "Minimum order quantity")} htmlFor="supplier-product-min"><Input id="supplier-product-min" value={form.minOrderQty} onChange={(e) => update("minOrderQty", e.target.value)} inputMode="decimal" dir="ltr" required /></Field>
          <Field label={L("مدة التجهيز بالأيام", "Lead time in days")} htmlFor="supplier-product-lead"><Input id="supplier-product-lead" value={form.leadTimeDays} onChange={(e) => update("leadTimeDays", e.target.value)} type="number" min={0} max={3650} dir="ltr" /></Field>
          <Field label={L("الضمان بالأشهر", "Warranty in months")} htmlFor="supplier-product-warranty"><Input id="supplier-product-warranty" value={form.warrantyMonths} onChange={(e) => update("warrantyMonths", e.target.value)} type="number" min={0} max={120} dir="ltr" /></Field>
          <Field label={L("الوصف", "Description")} htmlFor="supplier-product-description" className="sm:col-span-2"><Textarea id="supplier-product-description" value={form.description} onChange={(e) => update("description", e.target.value)} maxLength={5000} rows={3} /></Field>
          {create.error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{L("تعذر إنشاء العنصر. تحقق من البيانات والصلاحيات.", "The item could not be created. Check the data and permissions.")}</p>}
          <div className="sm:col-span-2"><Button type="submit" disabled={create.isPending || !form.name.trim()}>{create.isPending ? <Spinner /> : <Plus className="size-4" aria-hidden />}{L("إضافة إلى الكتالوج", "Add to catalog")}</Button></div>
        </form>
      </Section>
      <Section title={L("العناصر المسجلة", "Registered items")} actions={<SimpleSelect value={status} onChange={(value) => setStatus(value as typeof status)} options={[{ value: "all", label: L("كل الحالات", "All statuses") }, { value: "draft", label: L("مسودة", "Draft") }, { value: "active", label: L("نشط", "Active") }, { value: "archived", label: L("مؤرشف", "Archived") }]} ariaLabel={L("حالة العنصر", "Item status")} /> }>
        {list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : list.isLoading ? <Spinner /> : !list.data?.items.length ? <EmptyState title={L("لا توجد عناصر بعد", "No items yet")} hint={L("أضف أول منتج أو خدمة لتبدأ بناء كتالوج نشاطك.", "Add your first product or service to start building your business catalog.")} /> : <div className="space-y-3">{list.data.items.map((item) => <article key={item.id} className="surface p-4"><div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{item.name}</h3><Tag>{item.kind === "product" ? L("منتج", "Product") : L("خدمة", "Service")}</Tag><Tag tone={item.status === "active" ? "teal" : "neutral"}>{item.status === "active" ? L("نشط", "Active") : item.status === "archived" ? L("مؤرشف", "Archived") : L("مسودة", "Draft")}</Tag></div><p className="mt-1 text-xs text-muted-foreground" dir="ltr">{item.sku || L("بدون SKU", "No SKU")} · {item.unit} · {L("الحد الأدنى", "Min")}: {item.minOrderQty}</p>{item.description && <p className="mt-3 text-sm text-muted-foreground">{item.description}</p>}</div></div><InventoryEditor productId={item.id} initial={item.inventory[0]} onSaved={() => { void list.refetch(); void utils.supplier.dashboard.invalidate(); }} /></article>)}</div>}
      </Section>
    </div>
  );
}
