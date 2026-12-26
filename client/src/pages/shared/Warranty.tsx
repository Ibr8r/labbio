import { useState, type ReactNode } from "react";
import { AddToCalendar } from "@/components/app/CalendarShare";
import { Link } from "wouter";
import { toast } from "sonner";
import { Ban, FileText, ShieldCheck, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, EmptyState, ErrorState, Field, FileUploader, KV, Note, PageHeader, Section, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { fileUrl, type UploadedFile } from "@/lib/upload";
import { useAccountKey } from "@/components/app/HeaderMenus";
import type { ProjectData } from "./common";

type Claim = ProjectData["warrantyClaims"][number];
type ProofFile = { id: string; name: string; mime: string; size: number };
const MAX_FILES = 10;
const PROOF_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";

/** Photos (as thumbnails) and other files that prove a milestone or a warranty fix. */
export function ProofFiles({ files, label }: { files: ProofFile[]; label?: string }) {
  const { L } = useI18n();
  if (!files.length) return null;
  return <div className="mt-3" data-testid="proof-files">
    <p className="text-xs font-medium text-muted-foreground">{label ?? L("صور وملفات الإنجاز", "Proof photos and files")} · <span dir="ltr">{files.length}</span></p>
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map((f) => f.mime.startsWith("image/")
        ? <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noreferrer" className="block size-20 overflow-hidden rounded-md border border-border bg-muted" title={f.name}><img src={fileUrl(f.id)} alt={f.name} loading="lazy" className="size-full object-cover" /></a>
        : <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noreferrer" className="flex h-20 max-w-[11rem] items-center gap-2 rounded-md border border-border px-3 text-xs hover:bg-muted"><FileText className="size-4 shrink-0" /><span className="truncate" dir="ltr">{f.name}</span></a>)}
    </div>
  </div>;
}

/** Upload field for proof files tied to one project. */
export function ProofUploader({ projectId, value, onChange, label, hint }: { projectId: string; value: UploadedFile[]; onChange: (v: UploadedFile[]) => void; label?: string; hint?: string }) {
  const { L } = useI18n();
  return <FileUploader context="delivery" projectId={projectId} value={value} onChange={onChange} accept={PROOF_ACCEPT} maxFiles={MAX_FILES}
    label={label ?? L("صور أو ملفات (اختياري)", "Photos or files (optional)")} hint={hint ?? L(`حتى ${MAX_FILES} ملفات: صور JPG أو PNG أو WebP، أو PDF.`, `Up to ${MAX_FILES} files: JPG, PNG or WebP photos, or PDF.`)} />;
}

function Dlg({ title, description, children, pending, onClose, submitLabel, onSubmit, testId }: { title: string; description?: string; children: ReactNode; pending?: boolean; onClose: () => void; submitLabel: string; onSubmit: () => void; testId?: string }) {
  const { t } = useI18n();
  return <Dialog open onOpenChange={(v) => { if (!v && !pending) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid={testId}><DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="space-y-4">{children}<div className="flex justify-end gap-2 border-t border-border pt-4"><Button type="button" variant="outline" onClick={onClose} disabled={pending}>{t("a.cancel")}</Button><Button type="submit" disabled={pending} data-testid={testId ? `${testId}-submit` : undefined}>{pending && <Spinner />}{submitLabel}</Button></div></form>
  </DialogContent></Dialog>;
}

/** "3 أشهر" / "12 شهراً" / "3 months": Arabic counted nouns change with the number. */
function monthsLabel(n: number | null, L: (ar: string, en: string) => string) {
  if (!n) return "";
  const ar = n === 1 ? "شهر واحد" : n === 2 ? "شهران" : n <= 10 ? `${n} أشهر` : `${n} شهراً`;
  return L(ar, n === 1 ? "1 month" : `${n} months`);
}

function useClaimLabels() {
  const { L } = useI18n();
  return (s: string) => ({ open: L("بانتظار رد المزوّد", "Waiting for the provider"), accepted: L("قبله المزوّد — قيد المعالجة", "Accepted — being fixed"), fixed: L("عولج — بانتظار تأكيد العميل", "Fixed — waiting for the client"), closed: L("مغلق بعد التأكيد", "Closed"), declined: L("اعتذر المزوّد", "Declined by the provider") }[s] ?? s);
}
const claimTone = (s: string) => (s === "closed" ? "green" : s === "declined" ? "red" : s === "fixed" ? "blue" : "gold") as "green" | "red" | "blue" | "gold";

type Action = { kind: "open" } | { kind: "respond"; claim: Claim } | { kind: "fix"; claim: Claim } | { kind: "confirm"; claim: Claim };

function ClaimDialog({ projectId, action, onClose }: { projectId: string; action: Action; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [accept, setAccept] = useState(true);
  const [visit, setVisit] = useState("");
  const [error, setError] = useState("");
  const ok = (msg: string) => () => { toast.success(msg); void utils.project.invalidate(); void utils.warranty.invalidate(); void utils.pending.invalidate(); onClose(); };
  const fail = (e: unknown) => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); };
  const open = trpc.warranty.open.useMutation({ onSuccess: ok(L("أُرسل طلب الضمان إلى المزوّد", "Warranty claim sent to the provider")), onError: fail });
  const respond = trpc.warranty.respond.useMutation({ onSuccess: ok(L("أُرسل ردك إلى العميل", "Your answer was sent to the client")), onError: fail });
  const fix = trpc.warranty.markFixed.useMutation({ onSuccess: ok(L("أُبلغ العميل بالمعالجة", "The client was told it is fixed")), onError: fail });
  const confirm = trpc.warranty.confirm.useMutation({ onSuccess: ok(L("حُفظ ردك", "Your answer was saved")), onError: fail });
  const pending = open.isPending || respond.isPending || fix.isPending || confirm.isPending;
  const ids = files.map((f) => f.id);

  if (action.kind === "open") return <Dlg testId="warranty-open" title={L("الإبلاغ عن مشكلة ضمن الضمان", "Report a problem under warranty")} description={L("صف المشكلة وأرفق صوراً إن أمكن. يصل الطلب إلى المزوّد مباشرة.", "Describe the problem and add photos if you can. The provider gets it right away.")} pending={pending} onClose={onClose} submitLabel={L("إرسال طلب الضمان", "Send warranty claim")}
    onSubmit={() => { setError(""); if (text.trim().length < 10) return setError(L("اكتب وصفاً من 10 أحرف على الأقل.", "Write at least 10 characters.")); open.mutate({ projectId, description: text.trim(), attachmentIds: ids }); }}>
    <Field label={L("ما المشكلة؟", "What is wrong?")} htmlFor="wc-text" required><Textarea id="wc-text" data-testid="warranty-text" maxLength={3000} rows={4} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    <ProofUploader projectId={projectId} value={files} onChange={setFiles} />
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </Dlg>;

  const c = action.claim;
  if (action.kind === "respond") return <Dlg testId="warranty-respond" title={L("الرد على طلب الضمان", "Answer the warranty claim")} description={c.description} pending={pending} onClose={onClose} submitLabel={accept ? L("قبول الطلب", "Accept claim") : L("الاعتذار عن الطلب", "Decline claim")}
    onSubmit={() => { setError(""); if (!accept && text.trim().length < 5) return setError(L("اشرح للعميل لماذا لا يشمله الضمان.", "Explain why it is not covered.")); respond.mutate({ claimId: c.id, accept, note: text.trim() || undefined, visitAt: accept && visit ? new Date(visit) : undefined }); }}>
    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant={accept ? "default" : "outline"} onClick={() => setAccept(true)}>{L("سأعالجها", "I will fix it")}</Button><Button type="button" size="sm" variant={!accept ? "default" : "outline"} onClick={() => setAccept(false)} data-testid="warranty-decline">{L("لا يشملها الضمان", "Not covered")}</Button></div>
    {accept && <Field label={L("موعد الزيارة (اختياري)", "Visit time (optional)")} htmlFor="wc-visit"><Input id="wc-visit" type="datetime-local" value={visit} onChange={(e) => setVisit(e.target.value)} /></Field>}
    <Field label={accept ? L("ملاحظة للعميل (اختياري)", "Note for the client (optional)") : L("السبب", "Reason")} htmlFor="wc-note" required={!accept}><Textarea id="wc-note" data-testid="warranty-text" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    {!accept && <Note tone="info">{L("يستطيع العميل فتح نزاع إن لم يوافق على اعتذارك.", "The client can open a dispute if they disagree.")}</Note>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </Dlg>;

  if (action.kind === "fix") return <Dlg testId="warranty-fix" title={L("تمت معالجة المشكلة", "The problem is fixed")} description={c.description} pending={pending} onClose={onClose} submitLabel={L("إبلاغ العميل", "Tell the client")}
    onSubmit={() => fix.mutate({ claimId: c.id, note: text.trim() || undefined, attachmentIds: ids })}>
    <Field label={L("ماذا فعلت؟ (اختياري)", "What did you do? (optional)")} htmlFor="wc-fix"><Textarea id="wc-fix" data-testid="warranty-text" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    <ProofUploader projectId={projectId} value={files} onChange={setFiles} label={L("صور بعد المعالجة (اختياري)", "Photos after the fix (optional)")} />
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </Dlg>;

  return <Dlg testId="warranty-confirm" title={L("هل عولجت المشكلة؟", "Is the problem fixed?")} description={c.providerNote ?? c.description} pending={pending} onClose={onClose} submitLabel={accept ? L("نعم، أغلق الطلب", "Yes, close the claim") : L("لم تُحل — أعدها للمزوّد", "Not fixed — send it back")}
    onSubmit={() => { setError(""); if (!accept && text.trim().length < 5) return setError(L("اكتب ما زال غير سليم.", "Say what is still wrong.")); confirm.mutate({ claimId: c.id, resolved: accept, comment: text.trim() || undefined }); }}>
    <ProofFiles files={c.files} label={L("ملفات الطلب والمعالجة", "Claim and fix files")} />
    <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant={accept ? "default" : "outline"} onClick={() => setAccept(true)}>{L("عولجت", "Fixed")}</Button><Button type="button" size="sm" variant={!accept ? "default" : "outline"} onClick={() => setAccept(false)}>{L("لم تُحل بعد", "Not fixed yet")}</Button></div>
    {!accept && <Field label={L("ما الذي ما زال غير سليم؟", "What is still wrong?")} htmlFor="wc-again" required><Textarea id="wc-again" data-testid="warranty-text" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
  </Dlg>;
}

/** Project tab: the warranty and its claims, for both parties. */
export function WarrantyPanel({ d, side, onOpenDispute }: { d: ProjectData; side: "buyer" | "provider"; onOpenDispute: () => void }) {
  const { L, locale } = useI18n();
  const label = useClaimLabels();
  const [action, setAction] = useState<Action | null>(null);
  const w = d.warranty;
  const live = d.warrantyClaims.filter((c) => ["open", "accepted", "fixed"].includes(c.status)).length;
  return <div className="space-y-5" data-testid="warranty-panel">
    <Section title={L("الضمان", "Warranty")} actions={side === "buyer" && w.active ? <Button onClick={() => setAction({ kind: "open" })} data-testid="warranty-report"><ShieldCheck className="size-4" />{L("أبلغ عن مشكلة", "Report a problem")}</Button> : undefined}>
      {!w.months ? <EmptyState title={L("لا يوجد ضمان في هذا الاتفاق", "No warranty in this agreement")} hint={L("مدة الضمان تأتي من العرض المقبول.", "The warranty comes from the accepted offer.")} />
        : <KV items={[
          { k: L("مدة الضمان", "Warranty"), v: <span>{monthsLabel(w.months, L)}</span> },
          { k: L("ينتهي في", "Ends on"), v: w.endsAt ? fmtDate(w.endsAt, locale) : L("يبدأ بعد قبول التسليم", "Starts when the handover is accepted") },
          { k: L("الحالة", "Status"), v: w.active ? <Tag tone="green">{L(`ساري — باقٍ ${w.daysLeft} يوماً`, `Active — ${w.daysLeft} days left`)}</Tag> : w.endsAt ? <Tag tone="neutral">{L("انتهى", "Ended")}</Tag> : <Tag tone="blue">{L("لم يبدأ بعد", "Not started yet")}</Tag> },
          { k: L("طلبات مفتوحة", "Open claims"), v: <span dir="ltr">{live}</span> },
        ]} />}
    </Section>
    {d.warrantyClaims.length > 0 && <Section title={L("طلبات الضمان", "Warranty claims")}>
      <ul className="space-y-3">{d.warrantyClaims.map((c) => <li key={c.id} className="rounded-lg border border-border p-4" data-testid="warranty-claim" data-status={c.status}>
        <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="text-sm font-semibold" dir="ltr">{c.claimNo}</p><p className="text-xs text-muted-foreground">{fmtDateTime(c.createdAt, locale)}</p></div><Tag tone={claimTone(c.status)}>{label(c.status)}</Tag></div>
        <p className="mt-2 whitespace-pre-wrap text-sm">{c.description}</p>
        {c.providerNote && <p className="mt-2 rounded-md bg-muted p-2 text-sm"><span className="font-medium">{L("المزوّد: ", "Provider: ")}</span>{c.providerNote}</p>}
        {c.visitAt && <div className="mt-2 flex flex-wrap items-center gap-2"><p className="text-xs text-muted-foreground">{L("موعد الزيارة: ", "Visit: ")}{fmtDateTime(c.visitAt, locale)}</p>{["open", "accepted"].includes(c.status) && new Date(c.visitAt).getTime() > Date.now() && <AddToCalendar variant="ghost" testId="warranty-visit-calendar" filename={`warranty-visit-${c.id}`} events={[{ uid: `wv-${c.id}`, title: L("زيارة ضمان", "Warranty visit"), start: new Date(c.visitAt), url: window.location.href }]} />}</div>}
        <ProofFiles files={c.files} label={L("صور وملفات", "Photos and files")} />
        <div className="mt-3 flex flex-wrap gap-2">
          {side === "provider" && c.status === "open" && <Button size="sm" onClick={() => setAction({ kind: "respond", claim: c })} data-testid="warranty-respond-btn">{L("الرد على الطلب", "Answer")}</Button>}
          {side === "provider" && ["open", "accepted"].includes(c.status) && <Button size="sm" variant="outline" onClick={() => setAction({ kind: "fix", claim: c })} data-testid="warranty-fix-btn">{L("تمت المعالجة", "Mark fixed")}</Button>}
          {side === "buyer" && c.status === "fixed" && <Button size="sm" onClick={() => setAction({ kind: "confirm", claim: c })} data-testid="warranty-confirm-btn">{L("تأكيد المعالجة", "Confirm the fix")}</Button>}
          {side === "buyer" && c.status === "declined" && <Button size="sm" variant="outline" onClick={onOpenDispute}>{L("فتح نزاع", "Open a dispute")}</Button>}
        </div>
      </li>)}</ul>
    </Section>}
    {action && <ClaimDialog projectId={d.id} action={action} onClose={() => setAction(null)} />}
  </div>;
}

/** Company owner/manager: keep this project's provider away from the company's future requests. */
export function ExcludeProviderControl({ d }: { d: ProjectData }) {
  const { t, L } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const orgId = d.buyerOrgId ?? "";
  const role = me.data?.memberships.find((m) => m.orgId === orgId)?.role;
  const canManage = role === "owner" || role === "manager";
  const list = trpc.providerExclusion.list.useQuery({ orgId }, { enabled: Boolean(orgId && canManage), retry: false });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const add = trpc.providerExclusion.add.useMutation({ onSuccess: () => { toast.success(L("لن تصل طلبات الشركة إلى هذا المزوّد بعد الآن", "This provider will no longer get the company's requests")); void utils.providerExclusion.invalidate(); setOpen(false); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (!orgId || !canManage || !d.provider || list.isLoading || list.error) return null;
  const entry = list.data?.items.find((x) => x.providerProfileId === d.provider!.profileId);
  if (entry) return <Note tone="warn" className="mt-4" data-testid="provider-excluded"><span className="inline-flex items-center gap-2"><ShieldOff className="size-4" />{L("هذا المزوّد مستبعد من طلبات الشركة. تديره من «ملف المنشأة».", "This provider is excluded from the company's requests. Manage it in the company profile.")}</span></Note>;
  return <>
    <Button variant="outline" size="sm" className="mt-4" onClick={() => setOpen(true)} data-testid="exclude-provider"><Ban className="size-4" />{L("استبعاد المزوّد من طلبات الشركة", "Exclude this provider from company requests")}</Button>
    {open && <Dlg testId="exclude-dialog" title={L("استبعاد المزوّد", "Exclude provider")} description={L("لن يرى هذا المزوّد طلبات شركتك القادمة ولن يصله إشعار بها، ولن يُبلَّغ بالاستبعاد. عروضه الحالية تبقى كما هي.", "This provider will not see or hear of your company's future requests, and is not told. Their current offers stay as they are.")} pending={add.isPending} onClose={() => setOpen(false)} submitLabel={L("استبعاد", "Exclude")}
      onSubmit={() => add.mutate({ orgId, projectId: d.id, reason: reason.trim() || undefined })}>
      <Field label={L("سبب داخلي (اختياري، لا يراه المزوّد)", "Internal reason (optional, never shown to the provider)")} htmlFor="ex-reason"><Input id="ex-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Dlg>}
  </>;
}

/** Company profile: the providers kept away from the company's requests. */
export function ExcludedProvidersSection({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const list = trpc.providerExclusion.list.useQuery({ orgId }, { enabled: Boolean(orgId && canManage), retry: false });
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = trpc.providerExclusion.remove.useMutation({ onSuccess: () => { toast.success(L("أُعيد المزوّد، وستصله طلبات الشركة المطابقة", "Provider restored; matching company requests reach them again")); void utils.providerExclusion.invalidate(); setRemoving(null); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (!canManage) return null;
  return <Section className="mt-5" title={L("مزوّدون مستبعدون", "Excluded providers")} description={L("لا تصل طلبات الشركة إلى هؤلاء المزوّدين، ولا يُبلَّغون بذلك. تضيف المزوّد من صفحة مشروع سابق معه.", "Company requests do not reach these providers, and they are not told. Add one from a past project with them.")}>
    <div data-testid="excluded-providers">
      {list.isLoading ? <SkeletonRows rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        : !list.data?.items.length ? <EmptyState title={L("لا يوجد مزوّدون مستبعدون", "No excluded providers")} />
          : <ul className="divide-y divide-border">{list.data.items.map((x) => <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0"><p className="font-medium">{x.providerName ?? x.legalName ?? "—"} {x.providerNo && <span className="text-xs text-muted-foreground" dir="ltr">· {x.providerNo}</span>}</p>
              <p className="text-xs text-muted-foreground">{x.reason ? `${x.reason} · ` : ""}{fmtDate(x.createdAt, locale)}{x.createdBy ? ` · ${x.createdBy}` : ""}</p></div>
            <Button size="sm" variant="outline" onClick={() => setRemoving(x.id)}>{L("إلغاء الاستبعاد", "Restore")}</Button>
          </li>)}</ul>}
    </div>
    <ConfirmDialog open={Boolean(removing)} onOpenChange={(v) => { if (!v) setRemoving(null); }} title={L("إلغاء الاستبعاد؟", "Restore this provider?")} description={L("ستصل طلبات الشركة المطابقة إلى هذا المزوّد مرة أخرى.", "Matching company requests will reach this provider again.")} pending={remove.isPending} onConfirm={() => { if (removing) remove.mutate({ id: removing }); }} />
  </Section>;
}

/** Every completed project with a warranty, active ones first: the buyer's, or (U4) the ones a provider gives. */
export function MyWarranties({ base }: { base: string }) {
  const { L, locale } = useI18n();
  const account = useAccountKey();
  const q = trpc.warranty.mine.useQuery({ account }, { enabled: Boolean(account) });
  const provider = q.data?.side === "provider";
  return <div className="space-y-5">
    <PageHeader title={provider ? L("الضمانات", "Warranties") : L("ضماناتي", "My warranties")} subtitle={provider ? L("الأعمال التي أنجزتها وما زال ضمانها سارياً، وطلبات الضمان المفتوحة عليها. تُعالج الطلبات من صفحة المشروع.", "Work you completed that is still under warranty, and its open claims. Claims are handled on the project page.") : L("الأعمال المنجزة وضماناتها. أبلغ عن أي مشكلة قبل انتهاء الضمان.", "Completed work and its warranty. Report any problem before it ends.")} />
    {q.isLoading ? <SkeletonRows rows={4} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      : !q.data?.items.length ? <EmptyState title={L("لا توجد ضمانات بعد", "No warranties yet")} hint={L("يظهر هنا كل عمل مكتمل فيه ضمان.", "Completed work with a warranty shows here.")} />
        : <ul className="grid gap-3 md:grid-cols-2" data-testid="warranties">{q.data.items.map((w) => <li key={w.id}>
          <Link href={`${base}/projects/${w.id}?tab=warranty`} className="surface block p-4 transition hover:border-teal" data-testid="warranty-item">
            <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><p className="font-semibold">{w.title}</p><p className="text-xs text-muted-foreground"><span dir="ltr">{w.projectNo}</span>{provider ? (w.clientName ? ` · ${L("العميل: ", "Client: ")}${w.clientName}` : "") : w.providerName ? ` · ${w.providerName}` : ""}</p></div>
              {w.active ? <Tag tone={(w.daysLeft ?? 0) <= 30 ? "gold" : "green"}>{L(`باقٍ ${w.daysLeft} يوماً`, `${w.daysLeft} days left`)}</Tag> : <Tag tone="neutral">{L("انتهى", "Ended")}</Tag>}</div>
            <p className="mt-2 text-sm text-muted-foreground">{L("ضمان ", "Warranty ")}{monthsLabel(w.months, L)}{L(" · ينتهي ", " · ends ")}{fmtDate(w.endsAt, locale)}</p>
            {w.openClaims > 0 && <p className="mt-1 text-xs font-medium text-teal">{L(`طلبات ضمان مفتوحة: ${w.openClaims}`, `Open claims: ${w.openClaims}`)}</p>}
          </Link></li>)}</ul>}
  </div>;
}
