import { useState } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Archive, BookmarkPlus, FilePlus2, LayoutTemplate, Pencil } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, Field, Num, Section, SkeletonRows, Spinner, ErrorState } from "@/components/app/ui";

/** Name dialog shared by «save as template» and «rename». */
function NameDialog({ open, onOpenChange, title, description, initial, pending, onSave }: { open: boolean; onOpenChange: (v: boolean) => void; title: string; description?: string; initial: string; pending: boolean; onSave: (name: string) => void }) {
  const { L, t } = useI18n();
  const [name, setName] = useState(initial);
  const valid = name.trim().length >= 3;
  return <Dialog open={open} onOpenChange={(v) => { if (!pending) onOpenChange(v); if (v) setName(initial); }}>
    <DialogContent data-testid="template-name-dialog">
      <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
      <form onSubmit={(e) => { e.preventDefault(); if (valid && !pending) onSave(name.trim()); }} className="space-y-4">
        <Field label={L("اسم القالب", "Template name")} htmlFor="template-name" required error={name && !valid ? L("3 أحرف على الأقل.", "At least 3 characters.") : null}>
          <Input id="template-name" value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} placeholder={L("مثال: صيانة تكييف شهرية — الفروع", "e.g. Monthly AC maintenance — branches")} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>{t("a.cancel")}</Button>
          <Button type="submit" disabled={!valid || pending} data-testid="template-name-save">{pending && <Spinner />}{L("حفظ", "Save")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** On a company request: keep its details as a template for the team. */
export function SaveTemplateButton({ requestId, orgId, title }: { requestId: string; orgId: string; title: string }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const save = trpc.requestTemplate.saveFromRequest.useMutation({
    onSuccess: () => { setOpen(false); void utils.requestTemplate.list.invalidate({ orgId }); toast.success(L("حُفظ القالب. تجده في صفحة طلبات الشركة.", "Template saved. You will find it on the company requests page.")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  return <>
    <Button variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="save-template"><BookmarkPlus className="size-4" aria-hidden />{L("حفظ كقالب", "Save as template")}</Button>
    <NameDialog open={open} onOpenChange={setOpen} title={L("حفظ الطلب كقالب", "Save request as a template")} description={L("نحفظ البنود والتفاصيل والموقع والفرع ومركز التكلفة. المواعيد والدعوات والمرفقات تُختار من جديد في كل مرة.", "We keep the items, details, location, branch and cost center. Dates, invitations and attachments are chosen afresh each time.")} initial={title.slice(0, 120)} pending={save.isPending} onSave={(name) => save.mutate({ requestId, name })} />
  </>;
}

/** Company requests page: the team's templates, each one a new draft in one click. */
export function TemplatesSection({ orgId, canCreate }: { orgId: string; canCreate: boolean }) {
  const { L, t, locale } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const list = trpc.requestTemplate.list.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [archiving, setArchiving] = useState<{ id: string; name: string } | null>(null);
  const refresh = () => void utils.requestTemplate.list.invalidate({ orgId });
  const use = trpc.requestTemplate.use.useMutation({
    onSuccess: (r) => { void utils.request.mine.invalidate(); refresh(); nav(`/company/requests/${r.id}/edit?publish=1`); toast.success(L("جهّزنا مسودة من القالب بموعد عروض بعد 7 أيام. راجع التفاصيل ثم انشرها.", "A draft is ready from the template, with offers closing in 7 days. Check the details, then publish.")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const rename = trpc.requestTemplate.rename.useMutation({ onSuccess: () => { setRenaming(null); refresh(); toast.success(t("a.saved")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const archive = trpc.requestTemplate.archive.useMutation({ onSuccess: () => { setArchiving(null); refresh(); toast.success(L("أُرشف القالب.", "Template archived.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const items = list.data ?? [];
  if (!list.isLoading && !list.error && items.length === 0) {
    return <p className="mb-5 flex items-start gap-2 rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground" data-testid="templates-empty"><LayoutTemplate className="mt-0.5 size-4 shrink-0" aria-hidden />{L("تطلبون الخدمة نفسها كثيراً؟ افتح أي طلب للشركة واختر «حفظ كقالب»، ثم ابدأ منه مسودة جديدة بنقرة.", "Ordering the same service often? Open any company request and choose «Save as template», then start a new draft from it in one click.")}</p>;
  }
  return <Section title={L("قوالب الطلبات", "Request templates")} description={L("قوالب يحفظها فريق الشركة. كل استخدام ينشئ مسودة تراجعها قبل النشر.", "Templates saved by your team. Each use creates a draft you review before publishing.")} className="mb-5">
    {list.isLoading ? <SkeletonRows rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> :
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="templates">{items.map((tp) => <li key={tp.id} className="flex flex-col gap-2 rounded-lg border border-border p-3">
        <div className="min-w-0">
          <p className="truncate font-semibold" title={tp.name}>{tp.name}</p>
          <p className="truncate text-xs text-muted-foreground">{tp.category ? (locale === "ar" ? tp.category.nameAr : tp.category.nameEn || tp.category.nameAr) : tp.title} · <Num>{tp.itemsCount}</Num> {L("بند", tp.itemsCount === 1 ? "item" : "items")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{tp.useCount ? <>{tp.useCount === 1 ? L("استُخدم مرة واحدة", "Used once") : <>{L("استُخدم", "Used")} <Num>{tp.useCount}</Num> {L("مرة", "times")}</>} · {L("آخرها", "last")} {fmtDate(tp.lastUsedAt, locale)}</> : L("لم يُستخدم بعد", "Not used yet")}{tp.createdBy ? <> · {tp.createdBy}</> : null}</p>
        </div>
        <div className="mt-auto flex flex-wrap gap-1.5">
          {canCreate && <Button size="sm" disabled={use.isPending} onClick={() => use.mutate({ templateId: tp.id })} data-testid="use-template">{use.isPending && use.variables?.templateId === tp.id ? <Spinner /> : <FilePlus2 className="size-4" aria-hidden />}{L("طلب جديد منه", "New request from it")}</Button>}
          {tp.canManage && <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: tp.id, name: tp.name })} aria-label={L("إعادة التسمية", "Rename")}><Pencil className="size-4" aria-hidden /></Button>}
          {tp.canManage && <Button size="sm" variant="ghost" onClick={() => setArchiving({ id: tp.id, name: tp.name })} aria-label={L("أرشفة", "Archive")}><Archive className="size-4" aria-hidden /></Button>}
        </div>
      </li>)}</ul>}
    {renaming && <NameDialog open onOpenChange={(v) => { if (!v) setRenaming(null); }} title={L("إعادة تسمية القالب", "Rename template")} initial={renaming.name} pending={rename.isPending} onSave={(name) => rename.mutate({ templateId: renaming.id, name })} />}
    <ConfirmDialog open={!!archiving} onOpenChange={(v) => { if (!v && !archive.isPending) setArchiving(null); }} pending={archive.isPending} title={L("أرشفة القالب؟", "Archive template?")} description={L(`لن يظهر «${archiving?.name ?? ""}» في القائمة. الطلبات التي أُنشئت منه لا تتأثر.`, `«${archiving?.name ?? ""}» will no longer be listed. Requests created from it are not affected.`)} confirmLabel={L("أرشفة", "Archive")} onConfirm={() => { if (archiving) archive.mutate({ templateId: archiving.id }); }} />
  </Section>;
}
