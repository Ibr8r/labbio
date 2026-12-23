import { useState } from "react";
import { Building2, CheckCircle2, Circle, FileText } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { fmtDate } from "@/lib/format";
import { fileUrl } from "@/lib/upload";
import { trpc } from "@/lib/trpc";
import { formatWait, waitHours } from "@shared/verificationWait";
import { RENEWAL_WINDOW_DAYS, uploadsLocked } from "@shared/verificationLock";
import { Link } from "wouter";
import { Field, FileUploader, Note, Num, PrivacyNote, Section, SimpleSelect, SkeletonRows, StatusBadge, Tag, useNow } from "@/components/app/ui";

export const VERIFICATION_DOC_TYPES = ["trade_license", "identity", "insurance", "certification", "other"] as const;
type DocType = (typeof VERIFICATION_DOC_TYPES)[number];

export type VerificationDoc = { id: string; type: string; status: string; reviewNote: string | null; expiresAt: string | Date | null; createdAt: string | Date; mine?: number | boolean | null };

/**
 * One verification page for every account: provider, company (buyer or provider) and merchant.
 * Status and what it means, what to upload, the upload itself and the documents sent, in that order.
 * Uploading here puts the account on the LabiBid reviewers' queue.
 */
export function VerificationPanel({
  status,
  note,
  expiresAt,
  docs,
  loading,
  canUpload,
  orgId,
  onUploaded,
}: {
  status: string;
  note?: string | null;
  expiresAt?: string | Date | null;
  docs: VerificationDoc[] | undefined;
  loading?: boolean;
  canUpload: boolean;
  /** Set for a company or merchant: the documents belong to that company. */
  orgId?: string;
  onUploaded: () => void;
}) {
  const { L, t, locale } = useI18n();
  const now = useNow(60_000);
  const [docType, setDocType] = useState<DocType>("trade_license");
  const typeLabel = (type: string) => ({
    trade_license: L("الرخصة التجارية", "Trade licence"),
    identity: L("هوية المالك أو المفوّض", "Owner's or representative's ID"),
    insurance: L("وثيقة التأمين", "Insurance"),
    certification: L("شهادة مهنية أو فنية", "Professional certificate"),
    other: L("مستند آخر", "Other document"),
  })[type] ?? L("مستند", "Document");

  const meaning: Record<string, string> = {
    not_submitted: L("لم ترفع مستندات بعد. ارفع الرخصة التجارية وهوية المالك ليبدأ فريق لبيبد المراجعة.", "No documents yet. Upload the trade licence and the owner's ID so LabiBid staff can start the review."),
    pending: L("وصلت مستنداتك إلى فريق لبيبد وهي قيد المراجعة. سنرسل لك إشعاراً بالنتيجة.", "Your documents reached LabiBid staff and are being reviewed. You will be notified of the result."),
    needs_information: L("يحتاج الفريق معلومات أو مستندات إضافية. اقرأ الملاحظة وارفع المطلوب، فيعود الحساب إلى المراجعة تلقائياً.", "Staff need more information or documents. Read the note and upload what is asked; the account goes back to review automatically."),
    verified: L("حسابك موثّق، وتظهر شارة التوثيق للطرف الآخر.", "Your account is verified, and the verified badge shows to the other side."),
    rejected: L("لم يُقبل التوثيق في آخر مراجعة. اقرأ السبب وارفع مستندات صحيحة لتعود المراجعة.", "Verification was not accepted in the last review. Read the reason and upload correct documents to be reviewed again."),
    suspended: L("التوثيق موقوف من الإدارة، ولا يُرفع الإيقاف برفع مستند جديد. تواصل مع الدعم.", "Verification is suspended by staff; a new upload does not lift it. Contact support."),
    expired: L("انتهت صلاحية التوثيق. ارفع المستندات المجدّدة لمراجعة التجديد.", "Verification has expired. Upload the renewed documents for a renewal review."),
  };
  const live = (docs ?? []).filter((d) => !["rejected", "expired", "quarantined"].includes(d.status));
  const has = (type: string) => live.some((d) => d.type === type);
  const required = [
    { type: "trade_license", optional: false, hint: L("سارية، يظهر فيها الاسم القانوني ورقم الرخصة والنشاط.", "Valid, showing the legal name, licence number and activity.") },
    { type: "identity", optional: false, hint: L("هوية المالك أو الشخص المفوّض بتمثيل النشاط.", "ID of the owner or the person authorized to represent the business.") },
    { type: "insurance", optional: true, hint: L("عند طلبها للخدمة أو النشاط.", "When the service or business needs it.") },
  ];
  const expiry = expiresAt ? new Date(expiresAt).getTime() : null;
  // verification is done once: after approval the documents are locked until the renewal window
  const locked = uploadsLocked(status, expiresAt, now);
  // in the renewal window: has a renewed licence already been sent for this expiry?
  const renewalSent = !!expiry && (docs ?? []).some((d) => d.type === "trade_license" && d.status === "pending" && new Date(d.createdAt).getTime() > expiry - RENEWAL_WINDOW_DAYS * 86_400_000);
  // while staff review: since when, and how long a review usually takes (real reviews), or the target
  const waitInfo = trpc.me.verificationWait.useQuery(undefined, { enabled: status === "pending", staleTime: 300_000 });
  const pendingTimes = (docs ?? []).filter((d) => d.status === "pending").map((d) => new Date(d.createdAt).getTime()).filter(Number.isFinite);
  const sentAt = pendingTimes.length ? Math.min(...pendingTimes) : null;
  const waited = waitHours(sentAt ? new Date(sentAt) : null, now);

  return (
    <div className="space-y-5" data-testid="verification-panel">
      <Section title={L("حالة التوثيق", "Verification status")} actions={<StatusBadge kind="verif" status={status} />}>
        <p className="text-sm leading-relaxed text-muted-foreground" data-testid="verification-meaning">{meaning[status] ?? meaning.not_submitted}</p>
        {status === "pending" && waitInfo.data && (
          <div className="mt-3 rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm leading-relaxed" data-testid="verification-wait">
            {waited != null && <p className="font-medium text-foreground">{L(`أرسلت مستنداتك قبل ${formatWait(waited, "ar", "gen")}.`, `You sent your documents ${formatWait(waited, "en")} ago.`)}</p>}
            <p className="text-muted-foreground">{waitInfo.data.typicalHours != null
              ? L(`تستغرق المراجعة عادةً حوالي ${formatWait(waitInfo.data.typicalHours, "ar", "gen")} (محسوبة من آخر ${waitInfo.data.samples} مراجعة خلال 30 يوماً).`, `A review usually takes about ${formatWait(waitInfo.data.typicalHours, "en")} (from the last ${waitInfo.data.samples} reviews in 30 days).`)
              : L(`هدفنا مراجعتها خلال ${waitInfo.data.targetHours} ساعة (${formatWait(waitInfo.data.targetHours, "ar", "nom")}). هذا هدف وليس مدة محسوبة بعد.`, `We aim to review within ${formatWait(waitInfo.data.targetHours, "en")}. This is a target, not a measured time yet.`)}</p>
            {waited != null && waited >= waitInfo.data.targetHours && <p className="mt-1 text-amber-700 dark:text-amber-300">{L("تأخرت المراجعة عن هدفنا، ونبّهنا فريق المراجعة.", "The review is later than our target, and the review team has been reminded.")}</p>}
          </div>
        )}
        {note && status !== "verified" && (
          <Note tone="warn" className="mt-3" title={status === "rejected" ? L("سبب الرفض", "Reason for rejection") : L("ملاحظة المراجعة", "Review note")}>{note}</Note>
        )}
        {status === "verified" && expiry && (
          <p className={`mt-3 text-sm ${expiry - now < 30 * 86400_000 ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>
            {L("صالح حتى", "Valid until")} {fmtDate(expiresAt!, locale)}
          </p>
        )}
        {status === "verified" && expiry && !locked && (renewalSent ? (
          <Note tone="info" className="mt-3" title={L("التجديد قيد المراجعة", "Renewal under review")} data-testid="renewal-sent">
            {L("استلمنا الرخصة المجدّدة وهي بانتظار المراجعة. يبقى حسابك موثّقاً حتى تاريخ انتهاء الرخصة الحالية.", "We received the renewed licence and it is waiting for review. Your account stays verified until the current licence expires.")}
          </Note>
        ) : (
          <Note tone="warn" className="mt-3" title={L("حان تجديد الرخصة", "Time to renew the licence")} data-testid="renewal-open">
            {L(`تنتهي الرخصة في ${fmtDate(expiresAt!, locale)}. رفع الوثائق مفتوح الآن: ارفع الرخصة المجدّدة أدناه حتى لا يتوقف التوثيق. يحدّث فريق لبيبد تاريخها الجديد عند اعتمادها.`, `The licence ends on ${fmtDate(expiresAt!, "en")}. Uploads are open now: upload the renewed licence below so verification does not stop. LabiBid staff set its new date when they approve it.`)}
          </Note>
        ))}
      </Section>

      <Section title={L("المستندات المطلوبة", "Documents needed")} description={L("يراجعها موظف من لبيبد يدوياً، ولا تُقرأ آلياً.", "A LabiBid staff member reviews them by hand; they are not read automatically.")}>
        <ul className="grid gap-3 sm:grid-cols-3" data-testid="verification-required">
          {required.map((r) => (
            <li key={r.type} className={`rounded-xl border p-4 ${has(r.type) ? "border-teal/40 bg-teal/5" : "border-border bg-muted/20"}`}>
              <div className="flex items-center gap-2">
                {has(r.type) ? <CheckCircle2 className="size-4 text-teal" aria-hidden /> : <Circle className="size-4 text-muted-foreground" aria-hidden />}
                <h3 className="text-sm font-semibold">{typeLabel(r.type)}</h3>
                {r.optional && <Tag>{L("عند الحاجة", "If needed")}</Tag>}
              </div>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{r.hint}</p>
              <p className="mt-2 text-xs font-medium">{has(r.type) ? L("مرفوع", "Uploaded") : L("لم يُرفع", "Not uploaded")}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={L("رفع مستند", "Upload a document")} description={L("اختر نوع المستند ثم ارفعه. يصل مباشرة إلى فريق المراجعة؛ لا توجد خطوة إرسال منفصلة.", "Choose the document type and upload it. It goes straight to the review team; there is no separate submit step.")}>
        {locked ? (
          <Note tone="success" title={L("تم التوثيق", "Verified")} data-testid="verification-locked">
            {L(`حسابك موثّق، فلا حاجة لرفع وثائق أخرى. يُفتح الرفع مجدداً قبل ${RENEWAL_WINDOW_DAYS} يوماً من انتهاء الرخصة لتجديدها، أو إذا طلب فريق لبيبد معلومات إضافية.`, `Your account is verified, so no more documents are needed. Uploading opens again ${RENEWAL_WINDOW_DAYS} days before the licence expires, for the renewal, or if LabiBid staff ask for more information.`)}
          </Note>
        ) : canUpload ? (
          <div className="grid gap-3 sm:grid-cols-[14rem_minmax(0,1fr)] sm:items-end">
            <Field label={L("نوع المستند", "Document type")} htmlFor="verification-doc-type">
              <SimpleSelect id="verification-doc-type" value={docType} onChange={(v) => setDocType(v as DocType)} options={VERIFICATION_DOC_TYPES.map((d) => ({ value: d, label: typeLabel(d) }))} ariaLabel={L("نوع المستند", "Document type")} />
            </Field>
            <FileUploader
              context="verification"
              orgId={orgId}
              docType={docType}
              value={[]}
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              multiple
              label={L("ارفع المستند", "Upload document")}
              hint={L("PDF أو JPG أو PNG أو WEBP · حتى 10 م.ب · تخزين خاص", "PDF, JPG, PNG or WEBP · up to 10 MB · private storage")}
              onChange={(files) => {
                if (!files.length) return;
                toast.success(L("وصل المستند إلى فريق المراجعة.", "The document reached the review team."));
                onUploaded();
              }}
            />
          </div>
        ) : (
          <Note tone="info">{L("يرفع المستندات مالك المنشأة أو مديرها.", "The company owner or manager uploads documents.")}</Note>
        )}
      </Section>

      <Section title={L("المستندات المرسلة", "Documents sent")}>
        {loading ? (
          <SkeletonRows rows={2} />
        ) : !docs?.length ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{L("لم ترفع مستندات بعد.", "No documents uploaded yet.")}</p>
        ) : (
          <ul className="divide-y divide-border" data-testid="verification-docs">
            {docs.map((d) => {
              const exp = d.expiresAt ? new Date(d.expiresAt).getTime() : null;
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
                  <FileText className="size-4 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{typeLabel(d.type)}</p>
                    <p className="text-xs text-muted-foreground">
                      {fmtDate(d.createdAt, locale)}
                      {exp && <> · {L("ينتهي", "Expires")} {fmtDate(d.expiresAt!, locale)}{exp <= now ? <> ({L("منتهٍ", "expired")})</> : exp - now < 30 * 86400_000 ? <> ({L("خلال", "in")} <Num>{Math.ceil((exp - now) / 86400_000)}</Num> {t("u.days")})</> : null}</>}
                    </p>
                    {d.reviewNote && <p className="mt-1 whitespace-pre-wrap text-xs">{d.reviewNote}</p>}
                  </div>
                  <Tag tone={d.status === "approved" ? "green" : ["rejected", "expired", "quarantined"].includes(d.status) ? "red" : "amber"}>
                    {{ approved: L("مقبول", "Approved"), rejected: L("مرفوض", "Rejected"), expired: L("منتهٍ", "Expired"), quarantined: L("معزول", "Quarantined") }[d.status] ?? L("قيد المراجعة", "In review")}
                  </Tag>
                  {Boolean(d.mine) && <a className="text-xs font-medium text-teal-700 underline dark:text-teal-300" href={fileUrl(d.id)} target="_blank" rel="noreferrer">{L("فتح", "Open")}</a>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <PrivacyNote>{L("المستندات خاصة: لا يراها الطرف الآخر، ولا يفتحها إلا من رفعها وفريق المراجعة المخوّل.", "Documents are private: the other side never sees them; only the uploader and authorized reviewers can open them.")}</PrivacyNote>
      <Note tone="legal">{L("التوثيق لا يُشترى ولا يُمنح تلقائياً، وهو شرط لتقديم العروض لكنه لا يضمن الترسية.", "Verification cannot be bought or granted automatically. It is needed to quote but does not guarantee an award.")}</Note>
    </div>
  );
}

/**
 * A provider company or merchant opened from the person's company has no verification of its own: it shows the
 * company's, and documents are uploaded once, in the company account.
 */
export function InheritedVerification({ source }: { source: { id: string; orgNo: string | null; name: string; nameAr: string | null; nameEn: string | null; verificationStatus: string; licenseExpiresAt: string | Date | null } }) {
  const { L, locale } = useI18n();
  const name = L(source.nameAr || source.name, source.nameEn || source.name);
  const meaning: Record<string, string> = {
    verified: L("شركتك موثّقة، فهذا الحساب موثّق أيضاً ويمكنه تقديم العروض.", "Your company is verified, so this account is verified too and can make offers."),
    pending: L("وثائق شركتك قيد المراجعة. عند اعتمادها يُوثَّق هذا الحساب تلقائياً.", "Your company's documents are being reviewed. When they are approved, this account is verified automatically."),
    not_submitted: L("لم ترفع شركتك وثائقها بعد. ارفعها مرة واحدة في حساب الشركة، فيُوثَّق هذا الحساب معها.", "Your company has not uploaded its documents yet. Upload them once in the company account, and this account is verified with it."),
  };
  return (
    <Section title={L("التوثيق من حساب شركتك", "Verified through your company")} actions={<StatusBadge kind="verif" status={source.verificationStatus} />}>
      <div className="space-y-3 text-sm" data-testid="inherited-verification">
        <p className="flex items-center gap-2 font-medium"><Building2 className="size-4 text-teal" aria-hidden />{name}{source.orgNo ? <span className="text-xs text-muted-foreground"> · {source.orgNo}</span> : null}</p>
        <p className="leading-relaxed text-muted-foreground">{meaning[source.verificationStatus] ?? L("هذا الحساب يتبع حالة توثيق شركتك. تابعها وارفع المطلوب في حساب الشركة.", "This account follows your company's verification. Follow it and upload what is needed in the company account.")}</p>
        {source.verificationStatus === "verified" && source.licenseExpiresAt && <p className="text-muted-foreground">{L("الرخصة سارية حتى", "Licence valid until")} {fmtDate(source.licenseExpiresAt, locale)}</p>}
        <p className="text-xs text-muted-foreground">{L("التوثيق يتم مرة واحدة للرخصة الواحدة: لا ترفع وثائق هنا.", "Verification is done once per licence: there is nothing to upload here.")}</p>
        <Link href={`/company/verification?org=${encodeURIComponent(source.id)}`} className="inline-block font-medium text-teal-700 underline dark:text-teal-300">{L("فتح توثيق الشركة", "Open the company's verification")}</Link>
      </div>
    </Section>
  );
}
