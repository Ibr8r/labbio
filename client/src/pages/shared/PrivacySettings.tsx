import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Download, Trash2 } from "lucide-react";
import { ConfirmDialog, ErrorState, Field, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { downloadText, errMsg, fmtDateTime } from "@/lib/format";
import { trpc } from "@/lib/trpc";

/** "Download my data" and "delete my account" (a request LabiBid staff review; records the law needs are kept). */
export default function PrivacySettings() {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.privacy.status.useQuery();
  const accepted = trpc.legal.mine.useQuery();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const word = L("حذف", "DELETE");
  const refresh = () => void utils.privacy.status.invalidate();
  const exp = trpc.privacy.exportData.useMutation({
    onSuccess: (r) => {
      downloadText(`labibid-my-data-${r.exportedAt.slice(0, 10)}.json`, JSON.stringify(r, null, 2), "application/json;charset=utf-8");
      toast.success(L("نُزّل ملف بياناتك", "Your data file was downloaded"));
      refresh();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const ask = trpc.privacy.requestDeletion.useMutation({
    onSuccess: (r) => { toast.success(L(`أُرسل طلب الحذف (${r.ticketNo})`, `Deletion request sent (${r.ticketNo})`)); setAsking(false); setReason(""); setTyped(""); refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const cancel = trpc.privacy.cancelDeletion.useMutation({ onSuccess: () => { toast.success(L("سُحب طلب الحذف", "Deletion request withdrawn")); refresh(); }, onError: (e) => toast.error(errMsg(e)) });

  if (q.isLoading) return <PageSkeleton />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const blockerText = (k: string, n: number) => ({
    requests: L(`${n} طلب مفتوح`, `${n} open request${n === 1 ? "" : "s"}`),
    contracts: L(`${n} عقد غير منتهٍ`, `${n} unfinished contract${n === 1 ? "" : "s"}`),
    projects: L(`${n} مشروع جارٍ`, `${n} running project${n === 1 ? "" : "s"}`),
    disputes: L(`${n} نزاع مفتوح`, `${n} open dispute${n === 1 ? "" : "s"}`),
    invoices: L(`${n} فاتورة غير مسددة`, `${n} unpaid invoice${n === 1 ? "" : "s"}`),
    companies: L(`${n} شركة أنت مالكها ويعمل فيها غيرك (انقل الملكية أولاً)`, `${n} company you own where others work (hand over ownership first)`),
  }[k] ?? k);

  return (
    <div className="space-y-5">
      <PageHeader title={L("بياناتي وحذف الحساب", "My data and account deletion")} subtitle={L("نزّل نسخة من بياناتك، أو اطلب حذف حسابك.", "Download a copy of your data, or ask to delete your account.")} />

      <Section title={L("تنزيل بياناتي", "Download my data")} description={L("ملف واحد (JSON) فيه حسابك وشركاتك وطلباتك وعروضك وعقودك وفواتيرك ورسائلك وإشعاراتك وأجهزتك وسجل نشاطك. لا يتضمن محتوى الملفات المرفوعة، بل بياناتها.", "One file (JSON) with your account, companies, requests, offers, contracts, invoices, messages, notifications, devices and activity log. Uploaded files are listed, not included.")}>
        <div className="flex flex-wrap items-center gap-3">
          <Button data-testid="export-data" disabled={exp.isPending} onClick={() => exp.mutate()}><Download className="size-4" />{exp.isPending ? L("جارٍ التجهيز…", "Preparing…") : L("تنزيل بياناتي", "Download my data")}</Button>
          {d.lastExportAt && <span className="text-sm text-muted-foreground">{L("آخر تنزيل", "Last download")} {fmtDateTime(d.lastExportAt, locale)}</span>}
        </div>
      </Section>

      <Section title={L("الشروط التي وافقت عليها", "Terms you accepted")}>
        {accepted.data?.length ? (
          <ul className="space-y-1 text-sm" data-testid="terms-accepted">
            {accepted.data.map((a) => (
              <li key={`${a.slug}:${a.version}`}>
                <Link href={`/page/${a.slug}`} className="text-teal underline underline-offset-4">{a.slug === "terms" ? L("الشروط والأحكام", "Terms and conditions") : L("سياسة الخصوصية", "Privacy policy")}</Link>
                {" · "}{L("النسخة", "version")} {a.version} · {fmtDateTime(a.acceptedAt, locale)}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{L("لا توجد موافقات مسجّلة.", "No acceptances recorded.")}</p>}
      </Section>

      <Section title={L("حذف الحساب", "Delete account")}>
        {d.deletionRequest ? (
          <div className="space-y-3" data-testid="deletion-pending">
            <Note tone="warn" title={L("طلب الحذف قيد المراجعة", "Deletion request under review")}>
              {L("أرسلت طلب حذف في", "You asked on")} {fmtDateTime(d.deletionRequest.createdAt, locale)} — {L("رقم الطلب", "request")} <span dir="ltr">{d.deletionRequest.ticketNo}</span>. {L("يراجعه فريق لبيبد ويتواصل معك عبر تذكرة الدعم. حسابك يعمل كالمعتاد حتى ذلك الحين.", "LabiBid staff review it and reply on the support ticket. Your account works as usual until then.")}
            </Note>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline"><Link href={`/app/support/${d.deletionRequest.id}`}>{L("فتح التذكرة", "Open the ticket")}</Link></Button>
              <Button variant="ghost" data-testid="cancel-deletion" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{L("سحب طلب الحذف", "Withdraw the request")}</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <ul className="list-disc space-y-1 ps-5 text-sm text-muted-foreground">
              <li>{L("يُغلق حسابك ويُسجَّل خروجك من كل الأجهزة، ويُحذف اسمك وبريدك ورقم موبايلك وبيانات التواصل في طلباتك.", "Your account is closed and signed out everywhere; your name, email, mobile number and the contact details on your requests are removed.")}</li>
              <li>{L("تبقى العقود والفواتير والعروض والرسائل وسجل التدقيق محفوظة كما يطلب القانون والطرف الآخر، وتظهر باسم «حساب محذوف».", "Contracts, invoices, offers, messages and the audit trail are kept as the law and the other party require; they show a deleted account.")}</li>
              <li>{L("الشركات التي أنت وحدك فيها تتوقف. يراجع فريق لبيبد الطلب قبل التنفيذ، ويمكنك سحبه حتى ذلك الحين.", "Companies where you are the only member stop. LabiBid staff review the request before carrying it out; you can withdraw it until then.")}</li>
            </ul>
            {d.blockers.length > 0 && (
              <Note tone="warn" title={L("قبل أن يُنفَّذ الحذف", "Before the deletion can be carried out")} data-testid="deletion-blockers">
                <p>{L("هذه الأعمال يجب أن تنتهي أو تُسلَّم أولاً. يمكنك إرسال الطلب الآن، وننفّذه بعد انتهائها:", "These have to finish or be handed over first. You can send the request now; it is carried out once they are done:")}</p>
                <ul className="mt-1 list-disc ps-5">{d.blockers.map((b) => <li key={b.kind}>{blockerText(b.kind, b.count)}</li>)}</ul>
              </Note>
            )}
            <Button variant="destructive" data-testid="request-deletion" onClick={() => setAsking(true)}><Trash2 className="size-4" />{L("طلب حذف الحساب", "Ask to delete my account")}</Button>
          </div>
        )}
      </Section>

      <ConfirmDialog
        open={asking}
        onOpenChange={(o) => { if (!ask.isPending) setAsking(o); }}
        title={L("طلب حذف الحساب", "Ask to delete your account")}
        description={L("ننصحك بتنزيل بياناتك أولاً. بعد التنفيذ لا يمكن استرجاع الحساب.", "Download your data first. Once carried out, the account cannot be restored.")}
        destructive
        pending={ask.isPending}
        confirmLabel={L("إرسال الطلب", "Send the request")}
        confirmDisabled={typed.trim().toUpperCase() !== word.toUpperCase()}
        onConfirm={() => ask.mutate({ confirm: true, reason: reason.trim() || undefined })}
      >
        <Field label={L("السبب (اختياري)", "Reason (optional)")} htmlFor="del-reason"><Textarea id="del-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label={L(`اكتب «${word}» للتأكيد`, `Type “${word}” to confirm`)} htmlFor="del-confirm"><Input id="del-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
      </ConfirmDialog>
    </div>
  );
}
