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
import { Field, Note, Num, Spinner, Tag } from "@/components/app/ui";
import { SafeMarkdown, cmsKindLabel, type CmsPageRow } from "./_shared";

export function CmsPageEditor({ page, onClose, allowed }: { page: CmsPageRow; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const id = useId();
  const utils = trpc.useUtils();
  const [titleAr, setTitleAr] = useState(page.titleAr);
  const [titleEn, setTitleEn] = useState(page.titleEn);
  const [bodyAr, setBodyAr] = useState(page.bodyAr);
  const [bodyEn, setBodyEn] = useState(page.bodyEn);
  const [published, setPublished] = useState(page.isPublished);
  const [needsReview, setNeedsReview] = useState(page.needsLegalReview);
  const [reaccept, setReaccept] = useState(false);
  const [previewLocale, setPreviewLocale] = useState<"ar" | "en">("ar");
  const mutation = trpc.admin.saveCmsPage.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); void utils.admin.cmsPages.invalidate(); void utils.cms.pages.invalidate(); void utils.cms.page.invalidate(); void utils.admin.audit.invalidate(); onClose(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const titlesValid = titleAr.trim().length >= 2 && titleEn.trim().length >= 2;
  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}><DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-6xl"><DialogHeader><DialogTitle>{L("تعديل صفحة المحتوى", "Edit content page")}</DialogTitle><DialogDescription><Num>{page.slug}</Num> · {cmsKindLabel(page.kind, L)}</DialogDescription></DialogHeader>
    {!allowed && <Note tone="warn">{L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.")}</Note>}
    {needsReview && <Note tone="warn" title={L("مسودة قانونية تحتاج مراجعة مختص", "Draft legal text needs professional review")}>{t("legal.draft")}</Note>}
    <div className="grid gap-4 sm:grid-cols-2"><Field label={L("العنوان بالعربية", "Arabic title")} required htmlFor={`${id}-title-ar`} error={titleAr && titleAr.trim().length < 2 ? L("أدخل حرفين على الأقل.", "Enter at least two characters.") : null}><Input id={`${id}-title-ar`} value={titleAr} onChange={(e) => setTitleAr(e.target.value)} maxLength={200} disabled={!allowed || mutation.isPending} dir="rtl" /></Field><Field label={L("العنوان بالإنجليزية", "English title")} required htmlFor={`${id}-title-en`} error={titleEn && titleEn.trim().length < 2 ? L("أدخل حرفين على الأقل.", "Enter at least two characters.") : null}><Input id={`${id}-title-en`} value={titleEn} onChange={(e) => setTitleEn(e.target.value)} maxLength={200} disabled={!allowed || mutation.isPending} dir="ltr" /></Field></div>
    <div className="flex flex-wrap items-center gap-4"><label className="flex items-center gap-2 text-sm"><Checkbox checked={published} onCheckedChange={(value) => setPublished(value === true)} disabled={!allowed || mutation.isPending} />{L("منشور على الموقع العام", "Published on the public site")}</label><label className="flex items-center gap-2 text-sm"><Checkbox checked={needsReview} onCheckedChange={(value) => setNeedsReview(value === true)} disabled={!allowed || mutation.isPending} />{L("يحتاج مراجعة قانونية مهنية", "Needs professional legal review")}</label></div>
    {page.needsAcceptance && <Note tone="info" title={<>{L("موافقة المستخدمين", "User acceptance")} · {L("النسخة", "version")} <Num>{page.acceptVersion}</Num></>}>
      <p>{L("وافق على النسخة الحالية", "Accepted the current version:")} <Num>{page.acceptedCurrent}</Num> {L("مستخدم.", "people.")}</p>
      <label className="mt-2 flex items-center gap-2 text-sm"><Checkbox checked={reaccept} onCheckedChange={(v) => setReaccept(v === true)} disabled={!allowed || mutation.isPending} data-testid="require-reaccept" />{L(`تغيير جوهري: اطلب من الجميع الموافقة على النسخة ${page.acceptVersion + 1} عند زيارتهم التالية`, `Substantive change: ask everyone to accept version ${page.acceptVersion + 1} at their next visit`)}</label>
    </Note>}
    <div className="grid gap-4 sm:grid-cols-2"><Field label={L("نوع الصفحة — لا يمكن تغييره", "Page kind — immutable")} htmlFor={`${id}-kind`} hint={L("لا تقبل واجهة الحفظ الحالية تغيير النوع.", "The current save API does not accept a kind change.")}><Input id={`${id}-kind`} value={cmsKindLabel(page.kind, L)} disabled /></Field><Field label={L("ترتيب العرض — لا يمكن تغييره", "Display order — immutable")} htmlFor={`${id}-sort`} hint={L("الترتيب محفوظ في البيانات، لكن saveCmsPage لا يقبله.", "The stored order exists in data, but saveCmsPage does not accept it.")}><Input id={`${id}-sort`} value={String(page.sortOrder)} disabled /></Field></div>
    <div className="grid gap-4 xl:grid-cols-2"><Field label={L("النص بالعربية — Markdown مبسّط", "Arabic body — Markdown-lite")} htmlFor={`${id}-body-ar`} hint={<>{L("حد أقصى","Maximum")} <Num>100000</Num> {L("حرف. يدعم العناوين والقوائم والنص العريض وروابط http/https الآمنة فقط.", "characters. Supports headings, lists, bold, and safe http/https links only.")}</>}><Textarea id={`${id}-body-ar`} value={bodyAr} maxLength={100000} onChange={(e) => setBodyAr(e.target.value)} disabled={!allowed || mutation.isPending} dir="rtl" className="min-h-80 font-mono text-sm" /></Field><Field label={L("النص بالإنجليزية — Markdown مبسّط", "English body — Markdown-lite")} htmlFor={`${id}-body-en`} hint={L("لا تُنفّذ HTML أو JavaScript داخل النص.", "HTML and JavaScript inside the body are never executed.")}><Textarea id={`${id}-body-en`} value={bodyEn} maxLength={100000} onChange={(e) => setBodyEn(e.target.value)} disabled={!allowed || mutation.isPending} dir="ltr" className="min-h-80 font-mono text-sm" /></Field></div>
    <div className="space-y-3 rounded-xl border border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{L("معاينة آمنة", "Safe preview")}</h3><div className="flex gap-2"><Button size="sm" variant={previewLocale === "ar" ? "default" : "outline"} onClick={() => setPreviewLocale("ar")}>{L("العربية", "Arabic")}</Button><Button size="sm" variant={previewLocale === "en" ? "default" : "outline"} onClick={() => setPreviewLocale("en")}>{L("الإنجليزية", "English")}</Button></div></div><div dir={previewLocale === "ar" ? "rtl" : "ltr"}><h3 className="mb-4 text-2xl font-bold">{previewLocale === "ar" ? titleAr : titleEn}</h3><SafeMarkdown text={previewLocale === "ar" ? bodyAr : bodyEn} />{!(previewLocale === "ar" ? bodyAr : bodyEn).trim() && <p className="text-sm text-muted-foreground">{L("لا يوجد نص للمعاينة.", "No body text to preview.")}</p>}</div></div>
    <Note tone="warn">{L("حفظ النص أو إزالة علامة المراجعة لا يعادل مراجعة قانونية مهنية. راجع مختصاً قبل النشر القانوني.", "Saving text or clearing the review flag is not a professional legal review. Obtain professional review before publishing legal terms.")}</Note>
    <DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{t("a.cancel")}</Button><Button disabled={!allowed || !titlesValid || mutation.isPending} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.") : !titlesValid ? L("أدخل عنواناً بالعربية والإنجليزية أولاً.", "Enter both Arabic and English titles first.") : undefined} onClick={() => { if (allowed && titlesValid) mutation.mutate({ id: page.id, titleAr: titleAr.trim(), titleEn: titleEn.trim(), bodyAr, bodyEn, isPublished: published, needsLegalReview: needsReview, ...(reaccept ? { requireNewAcceptance: true } : {}) }); }}>{mutation.isPending && <Spinner />}{t("a.save")}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
