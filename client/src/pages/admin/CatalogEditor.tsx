import { useId, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Note, Num, SimpleSelect, Spinner } from "@/components/app/ui";
import { CatIcon, CATEGORY_ICON_NAMES } from "@/components/app/CatIcon";
import type { CategoryRow } from "./_shared";

export const CATEGORY_ICONS = CATEGORY_ICON_NAMES;

export function CategoryEditor({ category, parentId, onClose, allowed }: { category: CategoryRow | null; parentId?: string | null; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const ids = useId();
  const [form, setForm] = useState(() => ({ parentId: category?.parentId ?? parentId ?? "", slug: category?.slug ?? "", nameAr: category?.nameAr ?? "", nameEn: category?.nameEn ?? "", descriptionAr: category?.descriptionAr ?? "", descriptionEn: category?.descriptionEn ?? "", icon: category?.icon ?? "", sortOrder: String(category?.sortOrder ?? 0), isActive: category?.isActive ?? true, requiresLicense: category?.requiresLicense ?? false, isRegulated: category?.isRegulated ?? false, regulatedReason: category?.regulatedReason ?? "", licenceAr: category?.licenceAr ?? "", licenceEn: category?.licenceEn ?? "", groupId: category?.groupId ?? "", aliases: Array.isArray(category?.aliases) ? (category.aliases as string[]).join("، ") : "" }));
  const groups = trpc.admin.categoryGroups.useQuery(undefined, { enabled: allowed });
  const utils = trpc.useUtils();
  const parents = trpc.catalog.flat.useQuery();
  // the server refuses a second service with the same name: offer to save it as a link to the existing one, or confirm a different scope
  const [dup, setDup] = useState<{ id: string; text: string } | null>(null);
  const mutation = trpc.admin.saveCategory.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); void utils.admin.catalog.invalidate(); void utils.catalog.invalidate(); onClose(); },
    onError: (error) => {
      const m = /^DUPLICATE_SERVICE:([0-9A-Z]{26}): (.*)$/.exec(error.message);
      if (m) setDup({ id: m[1], text: m[2] }); else toast.error(errMsg(error, t));
    },
  });
  const validParent = parents.data?.filter((parent) => parent.level < 3 && parent.isActive && parent.id !== category?.id && !(category && (parent.path.startsWith(`${category.path}/`) || parent.path.startsWith(`${category.path}.`)))) ?? [];
  const parentOptions = [{ value: "", label: L("تصنيف رئيسي من المستوى الأول", "Top-level category") }, ...validParent.map((parent) => ({ value: parent.id, label: `${parent.level} · ${L(parent.nameAr, parent.nameEn)}` }))];
  const selectedParent = parents.data?.find((parent) => parent.id === form.parentId);
  const nameError = form.nameAr.trim().length < 2 || form.nameEn.trim().length < 2;
  const slugError = form.slug.length < 2 || !/^[a-z0-9-]+$/.test(form.slug);
  const order = Number(form.sortOrder);
  const orderError = !Number.isInteger(order) || form.sortOrder.trim() === "";
  const regulationError = form.isRegulated && form.regulatedReason.trim().length < 2;
  const licenceError = form.requiresLicense && (form.licenceAr.trim().length < 2 || form.licenceEn.trim().length < 2);
  const level = category ? category.level : selectedParent ? selectedParent.level + 1 : 1;
  function update<K extends keyof typeof form>(key: K, value: (typeof form)[K]) { setForm((current) => ({ ...current, [key]: value })); }
  const checkboxFields = [
    { key: "isActive", label: L("التصنيف مفعّل", "Category is active") },
    { key: "requiresLicense", label: L("يتطلب ترخيصاً مهنياً", "Requires a professional licence") },
    { key: "isRegulated", label: L("نشاط منظّم يحتاج مراجعة قانونية", "Regulated activity requiring legal review") },
  ] as const;
  function save(extra: { canonicalId?: string; allowSimilarName?: boolean } = {}) {
    if (!allowed || mutation.isPending) return;
    setDup(null);
    if (nameError || slugError || orderError || regulationError || licenceError) { toast.error(L("أكمل الحقول المطلوبة بشكل صحيح.","Complete the required fields correctly.")); return; }
    mutation.mutate({ ...extra, id: category?.id, parentId: category ? category.parentId : form.parentId || null, slug: form.slug, nameAr: form.nameAr.trim(), nameEn: form.nameEn.trim(), descriptionAr: form.descriptionAr, descriptionEn: form.descriptionEn, icon: form.icon || undefined, requiresLicense: form.requiresLicense, isRegulated: form.isRegulated, regulatedReason: form.isRegulated ? form.regulatedReason : undefined, isActive: form.isActive, sortOrder: order,
      licenceAr: form.requiresLicense ? form.licenceAr.trim() : null, licenceEn: form.requiresLicense ? form.licenceEn.trim() : null,
      ...(level === 1 ? { groupId: form.groupId || null } : {}),
      aliases: form.aliases.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 40) });
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}>
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{category ? L("تعديل التصنيف", "Edit category") : L("إنشاء تصنيف", "Create category")}</DialogTitle><DialogDescription>{category ? <Num>{category.path}</Num> : L("تحديث بيانات حقيقية في كتالوج الخدمات.","Update real data in the service catalog.")}</DialogDescription></DialogHeader>
      {!allowed && <Note tone="warn">{L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.")}</Note>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={L("التصنيف الأب", "Parent category")} htmlFor={`${ids}-parent`} hint={category ? L("لنقل التصنيفات استخدم الدمج؛ حفظ التعديل يحافظ على الأصل الحالي.","Use merge to move categories; saving an edit preserves the current parent.") : L("المستوى يُحسب من الأصل ولا يقبل إدخالاً مباشراً.","The level is derived from the parent; there is no direct level input.")}><SimpleSelect id={`${ids}-parent`} value={category ? category.parentId ?? "" : form.parentId} onChange={(value) => update("parentId", value)} options={parentOptions} disabled={Boolean(category) || mutation.isPending || !allowed} ariaLabel={L("التصنيف الأب", "Parent category")} /></Field>
        <Field label={L("المستوى المحسوب", "Derived level")} htmlFor={`${ids}-level`} hint={L("أقصى عمق هو 3 مستويات.","Maximum depth is three levels.")}><Input id={`${ids}-level`} value={category ? String(category.level) : selectedParent ? String(selectedParent.level + 1) : "1"} readOnly disabled /></Field>
        <Field label={L("المسار اللاتيني", "URL slug")} required htmlFor={`${ids}-slug`} error={form.slug && slugError ? L("استخدم حروفاً إنجليزية صغيرة وأرقاماً وشرطة فقط، بحد أدنى حرفين.","Use lowercase English letters, digits, and hyphens only, with at least two characters.") : null} hint={L("المسار جزء من رابط التصنيف. تغييره قد يكسر الروابط القديمة.","The slug is part of the category URL. Changing it can break existing links.")}><Input id={`${ids}-slug`} value={form.slug} maxLength={160} onChange={(e) => update("slug", e.target.value)} disabled={mutation.isPending || !allowed} dir="ltr" /></Field>
        <Field label={L("ترتيب العرض", "Display order")} required htmlFor={`${ids}-sort`} error={orderError ? L("أدخل عدداً صحيحاً.","Enter a whole number.") : null}><Input id={`${ids}-sort`} type="number" step={1} value={form.sortOrder} onChange={(e) => update("sortOrder", e.target.value)} disabled={mutation.isPending || !allowed} /></Field>
        <Field label={L("الاسم بالعربية", "Arabic name")} required htmlFor={`${ids}-name-ar`} error={form.nameAr && form.nameAr.trim().length < 2 ? L("أدخل حرفين على الأقل.","Enter at least two characters.") : null}><Input id={`${ids}-name-ar`} value={form.nameAr} maxLength={200} onChange={(e) => update("nameAr", e.target.value)} disabled={mutation.isPending || !allowed} dir="rtl" /></Field>
        <Field label={L("الاسم بالإنجليزية", "English name")} required htmlFor={`${ids}-name-en`} error={form.nameEn && form.nameEn.trim().length < 2 ? L("أدخل حرفين على الأقل.","Enter at least two characters.") : null}><Input id={`${ids}-name-en`} value={form.nameEn} maxLength={200} onChange={(e) => update("nameEn", e.target.value)} disabled={mutation.isPending || !allowed} dir="ltr" /></Field>
        <Field label={L("الوصف بالعربية", "Arabic description")} htmlFor={`${ids}-desc-ar`} className="sm:col-span-2"><Textarea id={`${ids}-desc-ar`} value={form.descriptionAr} maxLength={4000} onChange={(e) => update("descriptionAr", e.target.value)} disabled={mutation.isPending || !allowed} dir="rtl" className="min-h-24" /></Field>
        <Field label={L("الوصف بالإنجليزية", "English description")} htmlFor={`${ids}-desc-en`} className="sm:col-span-2"><Textarea id={`${ids}-desc-en`} value={form.descriptionEn} maxLength={4000} onChange={(e) => update("descriptionEn", e.target.value)} disabled={mutation.isPending || !allowed} dir="ltr" className="min-h-24" /></Field>
        <Field label={L("الأيقونة", "Icon")} htmlFor={`${ids}-icon`}><SimpleSelect id={`${ids}-icon`} value={form.icon} onChange={(value) => update("icon", value)} options={[{ value: "", label: L("بدون أيقونة","No icon") }, ...CATEGORY_ICONS.map((value) => ({ value, label: value }))]} disabled={mutation.isPending || !allowed} /></Field>
        <div className="flex items-center gap-3 pt-6"><CatIcon name={form.icon} className="size-8 text-teal" /><span className="text-sm text-muted-foreground">{L("معاينة الأيقونة", "Icon preview")}</span></div>
        {level === 1 && <Field label={L("مجموعة العرض", "Display group")} htmlFor={`${ids}-group`} hint={L("المجموعة التي يظهر فيها القسم عند اختيار التصنيف.", "The group the section shows under when people choose a category.")}><SimpleSelect id={`${ids}-group`} value={form.groupId} onChange={(value) => update("groupId", value)} options={[{ value: "", label: L("بلا مجموعة", "No group") }, ...(groups.data ?? []).filter((g) => g.id).map((g) => ({ value: g.id, label: L(g.nameAr, g.nameEn) }))]} disabled={mutation.isPending || !allowed} /></Field>}
        <Field label={L("مرادفات البحث (عربي وإنجليزي)", "Search synonyms (Arabic and English)")} htmlFor={`${ids}-aliases`} className="sm:col-span-2" hint={L("كلمات يكتبها الناس للبحث عن هذا التصنيف، افصل بينها بفاصلة.", "Words people type to find this category, separated by commas.")}><Textarea id={`${ids}-aliases`} value={form.aliases} maxLength={3000} onChange={(e) => update("aliases", e.target.value)} disabled={mutation.isPending || !allowed} dir="auto" className="min-h-16" /></Field>
      </div>
      <div className="space-y-3 rounded-lg border border-border p-4">{checkboxFields.map((item) => <div key={item.key} className="flex items-center gap-3"><Checkbox id={`${ids}-${item.key}`} checked={form[item.key]} disabled={mutation.isPending || !allowed} onCheckedChange={(checked) => update(item.key, checked === true)} /><label htmlFor={`${ids}-${item.key}`} className="text-sm">{item.label}</label></div>)}</div>
      {form.requiresLicense && <div className="grid gap-4 sm:grid-cols-2">
        <Field label={L("الترخيص المطلوب بالعربية", "Required licence (Arabic)")} required htmlFor={`${ids}-lic-ar`} error={form.licenceAr && form.licenceAr.trim().length < 2 ? L("أدخل حرفين على الأقل.","Enter at least two characters.") : null}><Input id={`${ids}-lic-ar`} value={form.licenceAr} maxLength={400} onChange={(e) => update("licenceAr", e.target.value)} disabled={mutation.isPending || !allowed} dir="rtl" /></Field>
        <Field label={L("الترخيص المطلوب بالإنجليزية", "Required licence (English)")} required htmlFor={`${ids}-lic-en`} error={form.licenceEn && form.licenceEn.trim().length < 2 ? L("أدخل حرفين على الأقل.","Enter at least two characters.") : null}><Input id={`${ids}-lic-en`} value={form.licenceEn} maxLength={400} onChange={(e) => update("licenceEn", e.target.value)} disabled={mutation.isPending || !allowed} dir="ltr" /></Field>
      </div>}
      {form.isRegulated && <Field label={L("سبب تصنيف النشاط كمنظّم", "Reason for regulated classification")} required htmlFor={`${ids}-regulated`} error={regulationError ? L("أدخل سبباً لا يقل عن حرفين.","Enter a reason of at least two characters.") : null} hint={L("الخدمات المنظّمة غير مفعّلة للتعاقد حتى اكتمال مراجعة الترخيص والقانون.","Regulated services are not contracting-enabled until licensing and legal review are complete.")}><Textarea id={`${ids}-regulated`} value={form.regulatedReason} maxLength={300} onChange={(e) => update("regulatedReason", e.target.value)} disabled={mutation.isPending || !allowed} className="min-h-20" /></Field>}
      {dup && <Note tone="warn" title={L("يوجد تصنيف بالاسم نفسه", "A service with this name already exists")}>
        <p className="text-sm">{L("لتجنّب تكرار الخدمات، اربط هذا الإدخال بالخدمة الموجودة: يظهر في المكانين، وتذهب الطلبات والمزودون إلى خدمة واحدة. إن كان النطاق مختلفاً فعلاً، وضّح ذلك في الاسم أو أكّد الحفظ.", "To avoid duplicate services, save this entry as a link to the existing service: it shows in both places while requests and providers go to one service. If the scope really differs, make that clear in the name or confirm.")}</p>
        <p className="mt-1 text-xs text-muted-foreground" dir="ltr">{dup.text}</p>
        <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" onClick={() => save({ canonicalId: dup.id })}>{L("احفظ كرابط للخدمة الموجودة", "Save as a link to the existing service")}</Button><Button size="sm" variant="outline" onClick={() => save({ allowSimilarName: true })}>{L("النطاق مختلف، احفظ", "Different scope, save")}</Button></div>
      </Note>}
      <Note tone="warn">{L("يحدّث الحفظ بيانات الكتالوج الحقيقية، ويبطل الخادم مخزّنه المؤقت. المسارات والأسماء العامة قد تتغير فور حفظها.","Saving updates real catalog data and invalidates the server cache. Public paths and names can change immediately.")}</Note>
      <DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{t("a.cancel")}</Button><Button disabled={!allowed || mutation.isPending || nameError || slugError || orderError || regulationError || licenceError} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.") : L("أكمل الحقول المطلوبة الصحيحة أولاً.","Complete valid required fields first.")} onClick={() => save()}>{mutation.isPending && <Spinner />}{t("a.save")}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
