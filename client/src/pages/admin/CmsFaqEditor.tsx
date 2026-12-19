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
import { ConfirmDialog, Field, Note, Num, SimpleSelect, Spinner } from "@/components/app/ui";
import { SafeMarkdown, type FaqRow } from "./_shared";

export function CmsFaqEditor({ faq, onClose, allowed }: { faq: FaqRow | null; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const id = useId();
  const utils = trpc.useUtils();
  const [questionAr, setQuestionAr] = useState(faq?.questionAr ?? "");
  const [questionEn, setQuestionEn] = useState(faq?.questionEn ?? "");
  const [answerAr, setAnswerAr] = useState(faq?.answerAr ?? "");
  const [answerEn, setAnswerEn] = useState(faq?.answerEn ?? "");
  const [sortOrder, setSortOrder] = useState(String(faq?.sortOrder ?? 0));
  const [published, setPublished] = useState(faq?.isPublished ?? true);
  const [previewLocale, setPreviewLocale] = useState<"ar" | "en">("ar");
  const mutation = trpc.admin.saveFaq.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); void utils.admin.faq.invalidate(); void utils.cms.faq.invalidate(); onClose(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const questionValid = questionAr.trim().length >= 3 && questionEn.trim().length >= 3;
  const answerValid = answerAr.trim().length >= 3 && answerEn.trim().length >= 3;
  const order = Number(sortOrder);
  const orderValid = Number.isInteger(order) && sortOrder.trim() !== "";
  const valid = questionValid && answerValid && orderValid;
  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}><DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-5xl"><DialogHeader><DialogTitle>{faq ? L("تعديل سؤال شائع", "Edit FAQ entry") : L("إضافة سؤال شائع", "Add FAQ entry")}</DialogTitle><DialogDescription>{L("تظهر الإجابات الآمنة المعاينة فقط، دون تنفيذ HTML.", "Only the safe preview is rendered; HTML is not executed.")}</DialogDescription></DialogHeader>
    {!allowed && <Note tone="warn">{L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.")}</Note>}
    <div className="grid gap-4 sm:grid-cols-2"><Field label={L("السؤال بالعربية", "Arabic question")} required htmlFor={`${id}-q-ar`} error={questionAr && questionAr.trim().length < 3 ? L("أدخل 3 أحرف على الأقل.", "Enter at least 3 characters.") : null}><Input id={`${id}-q-ar`} value={questionAr} onChange={(e) => setQuestionAr(e.target.value)} maxLength={400} disabled={!allowed || mutation.isPending} dir="rtl" /></Field><Field label={L("السؤال بالإنجليزية", "English question")} required htmlFor={`${id}-q-en`} error={questionEn && questionEn.trim().length < 3 ? L("أدخل 3 أحرف على الأقل.", "Enter at least 3 characters.") : null}><Input id={`${id}-q-en`} value={questionEn} onChange={(e) => setQuestionEn(e.target.value)} maxLength={400} disabled={!allowed || mutation.isPending} dir="ltr" /></Field><Field label={L("الإجابة بالعربية", "Arabic answer")} required htmlFor={`${id}-a-ar`} error={answerAr && answerAr.trim().length < 3 ? L("أدخل 3 أحرف على الأقل.", "Enter at least 3 characters.") : null} hint={<>{L("Markdown مبسّط؛ حد أقصى","Markdown-lite; maximum")} <Num>4000</Num> {L("حرف.", "characters.")}</>}><Textarea id={`${id}-a-ar`} value={answerAr} onChange={(e) => setAnswerAr(e.target.value)} maxLength={4000} disabled={!allowed || mutation.isPending} dir="rtl" className="min-h-40" /></Field><Field label={L("الإجابة بالإنجليزية", "English answer")} required htmlFor={`${id}-a-en`} error={answerEn && answerEn.trim().length < 3 ? L("أدخل 3 أحرف على الأقل.", "Enter at least 3 characters.") : null}><Textarea id={`${id}-a-en`} value={answerEn} onChange={(e) => setAnswerEn(e.target.value)} maxLength={4000} disabled={!allowed || mutation.isPending} dir="ltr" className="min-h-40" /></Field></div>
    <div className="flex flex-wrap items-center gap-4"><Field label={L("ترتيب العرض", "Display order")} required htmlFor={`${id}-sort`} error={!orderValid ? L("أدخل عدداً صحيحاً.", "Enter a whole number.") : null}><Input id={`${id}-sort`} type="number" step={1} value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} disabled={!allowed || mutation.isPending} className="w-32" /></Field><label className="flex items-center gap-2 pt-5 text-sm"><Checkbox checked={published} onCheckedChange={(value) => setPublished(value === true)} disabled={!allowed || mutation.isPending} />{L("منشور", "Published")}</label><SimpleSelect value={previewLocale} onChange={(value) => setPreviewLocale(value as "ar" | "en")} options={[{ value: "ar", label: L("معاينة عربية", "Arabic preview") }, { value: "en", label: L("معاينة إنجليزية", "English preview") }]} ariaLabel={L("لغة المعاينة", "Preview language")} className="w-44" /></div>
    <div className="rounded-xl border border-border p-4" dir={previewLocale === "ar" ? "rtl" : "ltr"}><h3 className="mb-3 font-bold">{previewLocale === "ar" ? questionAr : questionEn}</h3><SafeMarkdown text={previewLocale === "ar" ? answerAr : answerEn} /></div>
    <DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{t("a.cancel")}</Button><Button disabled={!allowed || !valid || mutation.isPending} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.") : !valid ? L("أكمل الحقول المطلوبة أولاً.", "Complete the required fields first.") : undefined} onClick={() => { if (allowed && valid) mutation.mutate({ id: faq?.id, questionAr: questionAr.trim(), questionEn: questionEn.trim(), answerAr: answerAr.trim(), answerEn: answerEn.trim(), sortOrder: order, isPublished: published }); }}>{mutation.isPending && <Spinner />}{t("a.save")}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

export function CmsFaqDelete({ faq, onClose, allowed }: { faq: FaqRow; onClose: () => void; allowed: boolean }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const mutation = trpc.admin.deleteFaq.useMutation({ onSuccess: () => { toast.success(t("a.done")); void utils.admin.faq.invalidate(); void utils.cms.faq.invalidate(); onClose(); }, onError: (error) => toast.error(errMsg(error, t)) });
  return <ConfirmDialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }} title={L("حذف سؤال شائع", "Delete FAQ entry")} description={<span>{L(faq.questionAr, faq.questionEn)}</span>} destructive pending={mutation.isPending} confirmLabel={t("a.delete")} confirmDisabled={!allowed || mutation.isPending} onConfirm={() => { if (allowed && !mutation.isPending) mutation.mutate({ id: faq.id }); }}><Note tone="warn">{L("حذف سؤال حقيقي يزيله من قائمة الأسئلة المنشورة. لا تقبل واجهة الحذف سبباً في التدقيق؛ الحذف الحالي غير موثّق بمدخل تدقيق خاص.","Deleting removes the real FAQ entry. The delete API accepts no audit reason; the current delete operation writes no specific audit entry.")}</Note>{!allowed && <Note tone="warn">{L("دور موظفك لا يسمح بهذا الإجراء.", "Your staff role cannot perform this action.")}</Note>}</ConfirmDialog>;
}
