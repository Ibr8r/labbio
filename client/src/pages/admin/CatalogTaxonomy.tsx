import { useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CatIcon, CATEGORY_ICON_NAMES } from "@/components/app/CatIcon";
import { ErrorState, Num, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { ReasonDialog, type CategoryRow } from "./_shared";

/** Archive a category (kept with its history, hidden from new choices) or bring it back. */
export function ArchiveCategoryDialog({ category, onClose }: { category: CategoryRow; onClose: () => void }) {
  const { L, t } = useI18n();
  const [reason, setReason] = useState("");
  const utils = trpc.useUtils();
  const archived = Boolean(category.archivedAt);
  const m = trpc.admin.archiveCategory.useMutation({
    onSuccess: () => { toast.success(archived ? L("أُعيد التصنيف من الأرشيف", "Category restored") : L("أُرشف التصنيف. سجلاته محفوظة.", "Category archived. Its records are kept.")); void utils.admin.catalog.invalidate(); void utils.catalog.invalidate(); onClose(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  return (
    <ReasonDialog
      open onOpenChange={(o) => { if (!o && !m.isPending) onClose(); }}
      title={archived ? L("إعادة التصنيف من الأرشيف", "Restore category") : L("أرشفة التصنيف", "Archive category")}
      description={<>{L(category.nameAr, category.nameEn)} · <Num>{category.path}</Num></>}
      reason={reason} setReason={setReason} required={!archived} min={archived ? 0 : 3} max={300} pending={m.isPending} destructive={!archived}
      confirmLabel={archived ? L("إعادة", "Restore") : L("أرشفة", "Archive")}
      onConfirm={() => m.mutate({ id: category.id, archived: !archived, reason: reason.trim() || undefined })}
    >
      <p className="text-sm text-muted-foreground">{archived
        ? L("يعود التصنيف ظاهراً للاختيار في الطلبات والتخصصات والبحث.", "The category shows again in requests, specialties and search.")
        : L("لا يُحذف شيء: الطلبات والعروض والعقود والمختصون المرتبطون به يبقون كما هم، ويختفي التصنيف من الاختيارات الجديدة فقط.", "Nothing is deleted: linked requests, offers, contracts and specialists stay as they are; the category only leaves new choices.")}
        {category.archivedReason ? <span className="mt-1 block">{L("سبب الأرشفة:", "Archived because:")} {category.archivedReason}</span> : null}</p>
    </ReasonDialog>
  );
}

/** The display groups: names in both languages, icon, order, on/off, and the sections in each. */
export function CategoryGroupsSection() {
  const { L, t } = useI18n();
  const q = trpc.admin.categoryGroups.useQuery();
  const utils = trpc.useUtils();
  const [edit, setEdit] = useState<Record<string, { nameAr: string; nameEn: string; icon: string; sortOrder: string; isActive: boolean }>>({});
  const save = trpc.admin.saveCategoryGroup.useMutation({ onSuccess: (_r, v) => { toast.success(t("a.saved")); setEdit((e) => { const n = { ...e }; if (v.id) delete n[v.id]; return n; }); void utils.admin.categoryGroups.invalidate(); void utils.catalog.groups.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const move = trpc.admin.setSectionGroup.useMutation({ onSuccess: () => { void utils.admin.categoryGroups.invalidate(); void utils.catalog.groups.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const groups = q.data ?? [];
  const real = groups.filter((g) => g.id);
  return (
    <Section title={L("مجموعات العرض", "Display groups")} description={L("المجموعات التي يرى فيها الناس الأقسام عند اختيار التصنيف. انقل القسم إلى مجموعة أخرى من القائمة بجانبه.", "The groups people see sections under when choosing a category. Move a section to another group from the list beside it.")}>
      {q.isLoading ? <Spinner /> : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {groups.map((g) => {
            const e = g.id ? edit[g.id] : undefined;
            return (
              <li key={g.id || "none"} className="rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <CatIcon name={e?.icon ?? g.icon} className="size-5 text-teal" />
                  {e ? (
                    <>
                      <Input className="h-8 w-36" dir="rtl" value={e.nameAr} maxLength={200} aria-label={L("الاسم بالعربية", "Arabic name")} onChange={(x) => setEdit((s) => ({ ...s, [g.id]: { ...e, nameAr: x.target.value } }))} />
                      <Input className="h-8 w-36" dir="ltr" value={e.nameEn} maxLength={200} aria-label={L("الاسم بالإنجليزية", "English name")} onChange={(x) => setEdit((s) => ({ ...s, [g.id]: { ...e, nameEn: x.target.value } }))} />
                      <SimpleSelect value={e.icon} onChange={(v) => setEdit((s) => ({ ...s, [g.id]: { ...e, icon: v } }))} options={CATEGORY_ICON_NAMES.map((v) => ({ value: v, label: v }))} ariaLabel={L("الأيقونة", "Icon")} />
                      <Input className="h-8 w-16" type="number" value={e.sortOrder} aria-label={L("الترتيب", "Order")} onChange={(x) => setEdit((s) => ({ ...s, [g.id]: { ...e, sortOrder: x.target.value } }))} />
                      <Switch checked={e.isActive} aria-label={L("مفعّلة", "Active")} onCheckedChange={(v) => setEdit((s) => ({ ...s, [g.id]: { ...e, isActive: v } }))} />
                      <Button size="sm" disabled={save.isPending || e.nameAr.trim().length < 2 || e.nameEn.trim().length < 2} onClick={() => save.mutate({ id: g.id, nameAr: e.nameAr.trim(), nameEn: e.nameEn.trim(), icon: e.icon || null, sortOrder: Math.max(0, Number(e.sortOrder) || 0), isActive: e.isActive })}>{t("a.save")}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEdit((s) => { const n = { ...s }; delete n[g.id]; return n; })}>{t("a.cancel")}</Button>
                    </>
                  ) : (
                    <>
                      <span className="font-semibold">{L(g.nameAr, g.nameEn)}</span>
                      <span className="text-xs text-muted-foreground">{L(g.nameEn, g.nameAr)}</span>
                      {!g.isActive && <Tag tone="amber">{L("موقوفة", "Off")}</Tag>}
                      <Tag tone="neutral"><Num>{g.sections.length}</Num> {L("قسم", "sections")}</Tag>
                      {g.id && <Button size="sm" variant="outline" className="ms-auto" onClick={() => setEdit((s) => ({ ...s, [g.id]: { nameAr: g.nameAr, nameEn: g.nameEn, icon: g.icon ?? "Shapes", sortOrder: String(g.sortOrder), isActive: g.isActive } }))}>{t("a.edit")}</Button>}
                    </>
                  )}
                </div>
                <ul className="mt-2 space-y-1">
                  {g.sections.map((c) => (
                    <li key={c.id} className="flex items-center gap-2 text-sm">
                      <span className={c.isActive ? "min-w-0 flex-1 truncate" : "min-w-0 flex-1 truncate text-muted-foreground line-through"}>{L(c.nameAr, c.nameEn)}</span>
                      <SimpleSelect value={g.id} onChange={(v) => move.mutate({ categoryId: c.id, groupId: v || null })} options={[{ value: "", label: L("بلا مجموعة", "No group") }, ...real.map((x) => ({ value: x.id, label: L(x.nameAr, x.nameEn) }))]} ariaLabel={`${L("مجموعة", "Group")}: ${L(c.nameAr, c.nameEn)}`} disabled={move.isPending} />
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

const STATUSES = ["pending", "accepted", "added", "rejected"] as const;

/** «Didn't find it?» descriptions: staff confirm the suggested category, link another, mark a specialty added, or reject. */
export function CategorySuggestionsSection() {
  const { L, t, locale } = useI18n();
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("pending");
  const q = trpc.admin.categorySuggestions.useQuery({ status });
  const flat = trpc.catalog.flat.useQuery();
  const utils = trpc.useUtils();
  const [pick, setPick] = useState<Record<string, string>>({});
  const resolve = trpc.admin.resolveCategorySuggestion.useMutation({ onSuccess: () => { toast.success(t("a.saved")); void utils.admin.categorySuggestions.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const label: Record<(typeof STATUSES)[number], string> = { pending: L("بانتظار المراجعة", "Pending"), accepted: L("تصنيف موجود يناسب", "Existing fits"), added: L("أُضيف تخصص", "Specialty added"), rejected: L("مرفوض", "Rejected") };
  const options = (flat.data ?? []).filter((c) => c.isActive && c.level >= 2).map((c) => ({ value: c.id, label: `${c.path} · ${L(c.nameAr, c.nameEn)}` }));
  return (
    <Section title={L("اقتراحات «لم تجد ما تبحث عنه؟»", "«Didn't find it?» suggestions")} description={L("ما كتبه الناس حين لم يجدوا تصنيفاً، والتصنيف الذي اقترحته المنصة. أضف التخصص الناقص من الكتالوج ثم علّمه هنا.", "What people wrote when they found no category, and the category the platform suggested. Add a missing specialty in the catalog, then mark it here.")}>
      <div className="mb-3 flex flex-wrap gap-2">
        {STATUSES.map((s) => <Button key={s} size="sm" variant={status === s ? "default" : "outline"} aria-pressed={status === s} onClick={() => setStatus(s)}>{label[s]} <Num>{q.data?.counts[s] ?? 0}</Num></Button>)}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <Spinner /> : !q.data?.items.length ? <p className="py-4 text-center text-sm text-muted-foreground">{L("لا اقتراحات هنا.", "No suggestions here.")}</p> : (
        <ul className="space-y-2">
          {q.data.items.map((r) => (
            <li key={r.id} className="rounded-lg border border-border p-3">
              <p className="text-sm" dir="auto">{r.text}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {fmtDate(r.createdAt, locale)} · {r.source === "ai" ? L("اقتراح بالذكاء الاصطناعي", "AI suggestion") : L("اقتراح بالقواعد", "Rules suggestion")}
                {r.suggested ? <> · {L("المقترح:", "Suggested:")} <span className="font-medium text-foreground">{L(r.suggested.nameAr, r.suggested.nameEn)}</span></> : <> · {L("لا تصنيف مقترح", "No category suggested")}</>}
                {r.resolved ? <> · {L("المعتمد:", "Resolved:")} <span className="font-medium text-foreground">{L(r.resolved.nameAr, r.resolved.nameEn)}</span></> : null}
              </p>
              {status === "pending" && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <SimpleSelect value={pick[r.id] ?? r.suggestedCategoryId ?? ""} onChange={(v) => setPick((p) => ({ ...p, [r.id]: v }))} options={[{ value: "", label: L("اختر التصنيف المناسب", "Choose the fitting category") }, ...options]} ariaLabel={L("التصنيف المناسب", "Fitting category")} />
                  <Button size="sm" disabled={resolve.isPending || !(pick[r.id] ?? r.suggestedCategoryId)} onClick={() => resolve.mutate({ id: r.id, status: "accepted", categoryId: pick[r.id] ?? r.suggestedCategoryId })}>{L("تصنيف موجود يناسب", "Existing fits")}</Button>
                  <Button size="sm" variant="outline" disabled={resolve.isPending || !(pick[r.id] ?? r.suggestedCategoryId)} onClick={() => resolve.mutate({ id: r.id, status: "added", categoryId: pick[r.id] ?? r.suggestedCategoryId })}>{L("أضفت تخصصاً له", "I added a specialty")}</Button>
                  <Button size="sm" variant="ghost" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: r.id, status: "rejected" })}>{L("رفض", "Reject")}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
