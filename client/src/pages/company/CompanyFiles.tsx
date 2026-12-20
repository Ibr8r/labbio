import { useRef, useState } from "react";
import { FileText, ImageUp, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { fileUrl, uploadFiles } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Field, FileUploader, Note, Section, SimpleSelect, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";

const DOC_TYPES = ["trade_license", "identity", "insurance", "certification", "other"] as const;

/** Company logo: part of the company profile. Private to members and staff before award. */
export function CompanyLogo({ orgId, canManage, hasLogo }: { orgId: string; canManage: boolean; hasLogo: boolean }) {
  const { L, t } = useI18n();
  const [logoVersion, setLogoVersion] = useState(() => Date.now());
  const [logoOk, setLogoOk] = useState(hasLogo);
  const [logoBusy, setLogoBusy] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  async function onLogo(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error(L("الشعار يجب ألا يتجاوز 2 ميغابايت", "The logo must be 2 MB or smaller")); return; }
    setLogoBusy(true);
    try {
      await uploadFiles([file], { context: "logo", orgId });
      setLogoOk(true);
      setLogoVersion(Date.now());
      toast.success(L("تم تحديث الشعار", "Logo updated"));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setLogoBusy(false);
      if (logoInput.current) logoInput.current.value = "";
    }
  }
  return (
    <Section title={L("شعار المنشأة", "Company logo")} description={L("PNG أو JPEG أو WebP حتى 2 ميغابايت. لا يظهر للطرف الآخر قبل الترسية.", "PNG, JPEG or WebP up to 2 MB. Not shown to the other party before award.")}>
      <div className="flex flex-col items-center gap-4">
        <div className="flex size-32 items-center justify-center overflow-hidden rounded-2xl border border-border bg-muted/40">
          {logoOk ? (
            <img src={`/api/orgs/${orgId}/logo?v=${logoVersion}`} alt={L("شعار المنشأة", "Company logo")} className="size-full object-contain" onError={() => setLogoOk(false)} />
          ) : (
            <ImageUp className="size-10 text-muted-foreground" aria-hidden />
          )}
        </div>
        <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label={L("ملف الشعار", "Logo file")} id={`logo-${orgId}`} onChange={(e) => void onLogo(e.target.files?.[0])} disabled={!canManage || logoBusy} />
        <Button type="button" variant="outline" disabled={!canManage || logoBusy} onClick={() => logoInput.current?.click()}>
          {logoBusy ? <Spinner /> : <ImageUp className="size-4" aria-hidden />}
          {logoOk ? L("تغيير الشعار", "Change logo") : L("رفع الشعار", "Upload logo")}
        </Button>
      </div>
    </Section>
  );
}

/**
 * Company verification documents: the one place where a company (buyer, provider company or supplier)
 * uploads its licence and ID. Documents are private: only the uploader and platform staff can open a
 * file; members see the list and its review status.
 */
export function CompanyDocs({ orgId, canManage, verificationStatus, verificationNote }: { orgId: string; canManage: boolean; verificationStatus: string; verificationNote?: string | null }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const docs = trpc.org.documents.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [docType, setDocType] = useState<(typeof DOC_TYPES)[number]>("trade_license");
  const docLabel: Record<(typeof DOC_TYPES)[number], string> = {
    trade_license: L("الرخصة التجارية", "Trade licence"),
    identity: L("هوية الشخص المسؤول", "Responsible person's ID"),
    insurance: L("وثيقة تأمين", "Insurance"),
    certification: L("شهادة / اعتماد", "Certificate"),
    other: L("مستند آخر", "Other document"),
  };
  const needsAction = ["not_submitted", "needs_information", "rejected", "expired"].includes(verificationStatus);
  return (
    <Section
      title={L("توثيق المنشأة", "Company verification")}
      description={L("ارفع الرخصة التجارية وهوية الشخص المسؤول. يراجعها فريق labbio يدوياً، والمستندات محمية لا يطّلع عليها إلا الفريق.", "Upload the trade licence and the responsible person's ID. labbio staff review them manually; documents are private to staff.")}
      actions={<StatusBadge kind="verif" status={verificationStatus} />}
    >
      {verificationNote && ["rejected", "needs_information"].includes(verificationStatus) && (
        <Note tone="warn" className="mb-4" title={verificationStatus === "rejected" ? L("سبب الرفض", "Reason for rejection") : L("المطلوب منك", "What we need")}>{verificationNote}</Note>
      )}
      {verificationStatus === "verified" && <Note tone="success" className="mb-4" icon={<ShieldCheck className="size-4" />}>{L("منشأتك موثّقة. ستظهر شارة التوثيق في عروضك ومقارناتك.", "Your company is verified. The verified badge shows on your offers and comparisons.")}</Note>}
      {canManage ? (
        <div className="mb-5 grid gap-3 sm:grid-cols-[14rem_minmax(0,1fr)] sm:items-end">
          <Field label={L("نوع المستند", "Document type")} htmlFor={`doc-type-${orgId}`}>
            <SimpleSelect id={`doc-type-${orgId}`} value={docType} onChange={(v) => setDocType(v as typeof docType)} options={DOC_TYPES.map((d) => ({ value: d, label: docLabel[d] }))} />
          </Field>
          <FileUploader
            context="verification"
            orgId={orgId}
            docType={docType}
            value={[]}
            accept="application/pdf,image/png,image/jpeg"
            multiple={false}
            label={needsAction ? L("ارفع المستند", "Upload document") : L("إضافة مستند", "Add a document")}
            onChange={(files) => {
              if (files.length) {
                toast.success(L("تم رفع المستند وإرساله للمراجعة", "Document uploaded and sent for review"));
                void Promise.all([utils.org.documents.invalidate({ orgId }), utils.org.get.invalidate({ orgId }), utils.me.bootstrap.invalidate()]);
              }
            }}
          />
        </div>
      ) : (
        <Note tone="info" className="mb-4">{L("يرفع المستندات مالك المنشأة أو مديرها.", "The company owner or manager uploads documents.")}</Note>
      )}
      {docs.isLoading ? (
        <SkeletonRows rows={2} />
      ) : !docs.data?.length ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{L("لم تُرفع مستندات بعد.", "No documents uploaded yet.")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {docs.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
              <FileText className="size-4 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{docLabel[d.type as (typeof DOC_TYPES)[number]] ?? d.type}</p>
                <p className="text-xs text-muted-foreground">{fmtDate(d.createdAt, locale)}{d.reviewNote ? ` · ${d.reviewNote}` : ""}</p>
              </div>
              <Tag tone={d.status === "approved" ? "green" : d.status === "rejected" || d.status === "expired" || d.status === "quarantined" ? "red" : "amber"}>
                {{ approved: L("مقبول", "Approved"), rejected: L("مرفوض", "Rejected"), expired: L("منتهي", "Expired"), quarantined: L("معزول", "Quarantined") }[d.status as string] ?? L("قيد المراجعة", "In review")}
              </Tag>
              {Boolean(d.mine) && <a className="text-xs font-medium text-teal-700 underline dark:text-teal-300" href={fileUrl(d.id)} target="_blank" rel="noreferrer">{L("فتح", "Open")}</a>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
