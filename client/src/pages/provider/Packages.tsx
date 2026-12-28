import { useState } from "react";
import { toast } from "sonner";
import { Archive, Package, Pause, PenLine, Play, Plus } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, EmptyState, ErrorState, Field, Money, Note, PageHeader, Section, SimpleSelect, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";

type Pkg = { id: string; packageNo: string; categoryId: string; title: string; description: string; includes: string | null; price: string; currency: string; unitLabel: string | null; maxUnits: number; durationDays: number | null; warrantyMonths: number | null; emirates: string[]; ordersCount: number; status: string; category: { nameAr: string; nameEn: string } | null };

function PackageDialog({ pkg, onClose }: { pkg: Pkg | null; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const opts = trpc.servicePackage.options.useQuery();
  const [categoryId, setCategory] = useState(pkg?.categoryId ?? "");
  const [title, setTitle] = useState(pkg?.title ?? "");
  const [description, setDescription] = useState(pkg?.description ?? "");
  const [includes, setIncludes] = useState(pkg?.includes ?? "");
  const [price, setPrice] = useState(pkg?.price ?? "");
  const [unitLabel, setUnit] = useState(pkg?.unitLabel ?? "");
  const [maxUnits, setMax] = useState(pkg?.maxUnits ?? 1);
  const [durationDays, setDays] = useState(pkg?.durationDays ? String(pkg.durationDays) : "");
  const [warrantyMonths, setWarranty] = useState(pkg?.warrantyMonths != null ? String(pkg.warrantyMonths) : "");
  const [emirates, setEmirates] = useState<string[]>(pkg?.emirates ?? []);
  const save = trpc.servicePackage.save.useMutation({ onSuccess: () => { toast.success(L("حُفظت الباقة", "Package saved")); void utils.servicePackage.invalidate(); onClose(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const served = opts.data?.emirates ?? [];
  return <Dialog open onOpenChange={(v) => { if (!v && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" data-testid="package-dialog">
      <DialogHeader><DialogTitle>{pkg ? L("تعديل الباقة", "Edit package") : L("باقة جديدة", "New package")}</DialogTitle>
        <DialogDescription>{L("خدمة جاهزة بسعر ثابت يطلبها العميل مباشرة دون مناقصة، مثل «تنظيف مكيف سبليت — للوحدة». تصبح عقداً ومشروعاً كأي صفقة.", "A ready service at a fixed price that a client orders directly without a tender, e.g. «Split AC cleaning — per unit». It becomes a contract and project like any deal.")}</DialogDescription></DialogHeader>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: pkg?.id, categoryId, title, description, includes: includes || undefined, price, unitLabel: unitLabel || undefined, maxUnits, durationDays: durationDays ? Number(durationDays) : undefined, warrantyMonths: warrantyMonths !== "" ? Number(warrantyMonths) : undefined, emirates }); }}>
        <Field label={L("الخدمة (من تخصصاتك)", "Service (one of your specialties)")} required>
          <SimpleSelect value={categoryId} onChange={setCategory} placeholder={L("اختر", "Choose")} options={(opts.data?.categories ?? []).map((c) => ({ value: c.id, label: L(c.nameAr, c.nameEn) }))} ariaLabel={L("الخدمة", "Service")} />
        </Field>
        <Field label={L("اسم الباقة", "Package name")} required htmlFor="pkg-title"><Input id="pkg-title" value={title} onChange={(e) => setTitle(e.target.value)} minLength={5} maxLength={200} required data-testid="pkg-title" /></Field>
        <Field label={L("الوصف", "Description")} required htmlFor="pkg-desc" hint={L("20 حرفاً على الأقل. لا تكتب رقم هاتف أو بريداً.", "At least 20 characters. No phone or email.")}><Textarea id="pkg-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} minLength={20} maxLength={4000} required data-testid="pkg-desc" /></Field>
        <Field label={L("ماذا تشمل (سطر لكل بند)", "What it includes (one per line)")} htmlFor="pkg-inc"><Textarea id="pkg-inc" rows={3} value={includes} onChange={(e) => setIncludes(e.target.value)} maxLength={2000} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={L("السعر قبل الضريبة (درهم)", "Price before VAT (AED)")} required htmlFor="pkg-price"><Input id="pkg-price" inputMode="decimal" dir="ltr" value={price} onChange={(e) => setPrice(e.target.value)} required pattern="\d{1,9}(\.\d{1,2})?" data-testid="pkg-price" /></Field>
          <Field label={L("الوحدة", "Unit")} htmlFor="pkg-unit" hint={L("مثل: مكيف، غرفة، زيارة", "e.g. AC unit, room, visit")}><Input id="pkg-unit" value={unitLabel} onChange={(e) => setUnit(e.target.value)} maxLength={60} /></Field>
          <Field label={L("أقصى عدد وحدات للطلب", "Max units per order")} htmlFor="pkg-max"><Input id="pkg-max" type="number" min={1} max={100} dir="ltr" value={maxUnits} onChange={(e) => setMax(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} /></Field>
          <Field label={L("مدة التنفيذ (أيام)", "Duration (days)")} htmlFor="pkg-days"><Input id="pkg-days" type="number" min={1} max={365} dir="ltr" value={durationDays} onChange={(e) => setDays(e.target.value)} /></Field>
          <Field label={L("الضمان (أشهر)", "Warranty (months)")} htmlFor="pkg-war"><Input id="pkg-war" type="number" min={0} max={120} dir="ltr" value={warrantyMonths} onChange={(e) => setWarranty(e.target.value)} /></Field>
        </div>
        <Field label={L("الإمارات", "Emirates")} hint={L("بدون اختيار = كل الإمارات التي تخدمها", "None chosen = every emirate you serve")}>
          <div className="flex flex-wrap gap-2">{served.map((code) => { const e = EMIRATE_PLACES.find((x) => x.code === code); const on = emirates.includes(code); return <button key={code} type="button" onClick={() => setEmirates((v) => on ? v.filter((x) => x !== code) : [...v, code])} className={`h-9 rounded-full border px-3 text-sm ${on ? "border-teal bg-teal text-white" : "border-input bg-card"}`}>{e ? L(e.ar, e.en) : code}</button>; })}</div>
        </Field>
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>{t("a.cancel")}</Button>
          <Button type="submit" disabled={save.isPending || !categoryId} data-testid="pkg-save">{save.isPending && <Spinner />}{L("حفظ", "Save")}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

export default function ProviderPackages() {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const opts = trpc.servicePackage.options.useQuery();
  const q = trpc.servicePackage.mine.useQuery({ includeArchived: false });
  const [edit, setEdit] = useState<Pkg | null | "new">(null);
  const [archive, setArchive] = useState<Pkg | null>(null);
  const setStatus = trpc.servicePackage.setStatus.useMutation({ onSuccess: () => { void utils.servicePackage.invalidate(); setArchive(null); }, onError: (e) => toast.error(errMsg(e, t)) });
  const rows = (q.data ?? []) as Pkg[];
  return <div>
    <PageHeader title={t("nav.packages")} subtitle={L("اعرض خدمات جاهزة بسعر ثابت يطلبها العملاء مباشرة من صفحة «باقات بسعر ثابت»، بجانب المنافسة على الطلبات.", "Offer ready services at a fixed price that clients order directly from «Fixed-price packages», next to competing on requests.")}
      actions={<Button onClick={() => setEdit("new")} data-testid="pkg-new"><Plus className="size-4" />{L("باقة جديدة", "New package")}</Button>} />
    {opts.data && !opts.data.verified && <Note tone="warn" className="mb-4">{L("تظهر باقاتك للعملاء بعد توثيق حسابك ونشر صفحتك العامة.", "Your packages show to clients once your account is verified and your public page is published.")}</Note>}
    <Note className="mb-4">{L("الطلب المباشر يصبح عقداً ومشروعاً بالسعر المعلن مع الضريبة. وضع «مشغول» يوقف الطلبات الجديدة على باقاتك أيضاً.", "A direct order becomes a contract and project at the listed price plus VAT. «Busy» mode stops new orders on your packages too.")}</Note>
    <Section>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !rows.length
        ? <EmptyState icon={<Package className="size-6" />} title={L("لا باقات بعد", "No packages yet")} hint={L("أضف خدمتك الأكثر طلباً بسعر ثابت.", "Add your most requested service at a fixed price.")} action={<Button onClick={() => setEdit("new")}><Plus className="size-4" />{L("باقة جديدة", "New package")}</Button>} />
        : <ul className="grid gap-3 md:grid-cols-2" data-testid="packages-list">{rows.map((p) => <li key={p.id} className="rounded-lg border border-border p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0"><p className="font-semibold">{p.title}</p><p className="text-xs text-muted-foreground">{p.category ? L(p.category.nameAr, p.category.nameEn) : ""} · <span dir="ltr">{p.packageNo}</span></p></div>
            <Tag tone={p.status === "active" ? "green" : "neutral"}>{p.status === "active" ? L("معروضة", "Live") : L("متوقفة", "Paused")}</Tag>
          </div>
          <p className="mt-2 text-lg font-bold"><Money value={p.price} currency={p.currency} /> <span className="text-xs font-normal text-muted-foreground">/ {p.unitLabel || L("الطلب", "order")} · {L("قبل الضريبة", "before VAT")}</span></p>
          <p className="mt-1 text-xs text-muted-foreground">{L(`${p.ordersCount} طلبات`, `${p.ordersCount} orders`)}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setEdit(p)}><PenLine className="size-4" />{L("تعديل", "Edit")}</Button>
            <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: p.id, status: p.status === "active" ? "paused" : "active" })}>{p.status === "active" ? <><Pause className="size-4" />{L("إيقاف مؤقت", "Pause")}</> : <><Play className="size-4" />{L("عرض", "Show")}</>}</Button>
            <Button size="sm" variant="ghost" onClick={() => setArchive(p)}><Archive className="size-4" />{L("أرشفة", "Archive")}</Button>
          </div>
        </li>)}</ul>}
    </Section>
    {edit && <PackageDialog pkg={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    <ConfirmDialog open={!!archive} onOpenChange={(v) => { if (!v) setArchive(null); }} title={L("أرشفة الباقة؟", "Archive this package?")} description={L("تختفي من العرض نهائياً، وتبقى طلباتها ومشاريعها كما هي.", "It leaves the listing for good; its orders and projects stay as they are.")} confirmLabel={L("أرشفة", "Archive")} pending={setStatus.isPending} onConfirm={() => { if (archive) setStatus.mutate({ id: archive.id, status: "archived" }); }} />
  </div>;
}
