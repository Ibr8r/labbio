import { useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { SimpleSelect, Note, Num } from "@/components/app/ui";
import { ReasonDialog, type CategoryRow } from "./_shared";

export function CategoryMergeDialog({ category, onClose, allowed }: { category: CategoryRow; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [target, setTarget] = useState("");
  const [reason, setReason] = useState("");
  const parents = trpc.catalog.flat.useQuery();
  const mutation = trpc.admin.mergeCategory.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); void utils.admin.catalog.invalidate(); void utils.catalog.invalidate(); onClose(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const targets = parents.data?.filter((row) => row.id !== category.id && row.level < 3 && row.isActive) ?? [];
  const disabled = !allowed || mutation.isPending || !target || reason.trim().length < 3;
  return <ReasonDialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }} title={L("دمج التصنيف في هدف آخر", "Merge category into another target")} description={<>{L(category.nameAr, category.nameEn)} · <Num>{category.path}</Num></>} reason={reason} setReason={setReason} min={3} max={400} pending={mutation.isPending} destructive onConfirm={() => { if (!disabled) mutation.mutate({ fromId: category.id, intoId: target, reason: reason.trim() }); }} confirmLabel={L("دمج وإيقاف المصدر", "Merge and deactivate source")} disabledReason={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.") : !target ? L("اختر تصنيف هدف مختلفاً.", "Choose a different target category.") : undefined}>
    <SimpleSelect value={target} onChange={setTarget} disabled={!allowed || mutation.isPending || parents.isLoading} options={[{ value: "", label: L("اختر تصنيف الهدف", "Choose a target category") }, ...targets.map((row) => ({ value: row.id, label: `${row.level} · ${L(row.nameAr, row.nameEn)}` }))]} ariaLabel={L("تصنيف الهدف", "Target category")} />
    {parents.error && <p className="text-sm text-destructive">{errMsg(parents.error, t)}</p>}
    <Note tone="warn" title={L("عملية غير قابلة للتراجع بضغطة واحدة", "Not a one-click reversible operation")}><p>{L("ينقل الخادم التصنيفات الفرعية المباشرة والطلبات إلى الهدف، ثم يوقف المصدر. لا يحذف التصنيف. المستوى المستهدف يجب أن يسمح بمستوى فرعي، لذا تظهر الأهداف من المستويين 1 و2 فقط.","The server moves direct child categories and requests to the target, then deactivates the source. It does not delete the category. Targets at levels 1 and 2 only are offered to preserve the three-level hierarchy.")}</p></Note>
    <Note tone="warn"><p>{L("تحدّث الواجهة المباشرة المسارات والطلبات المباشرة فقط. لا تُعاد مستويات الأحفاد أو مساراتهم بعد الدمج؛ راجع شجرة التصنيفات المدمجة بعناية وأبلغ مشغّل الخادم عن أي اختلاف.","The current server updates direct children and request assignments only. Grandchild levels and paths are not rebuilt by merge; inspect the resulting tree and report any inconsistency to the server operator.")}</p></Note>
  </ReasonDialog>;
}
