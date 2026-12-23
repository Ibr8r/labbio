import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, ExternalLink, Link2, MailPlus, Trash2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, EmptyState, Field, Note, Section, SimpleSelect, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { CompanyHeader, INVITE_ROLES, orgCan, roleLabel, roleOptions, useOrg, type MemberRow } from "./_shared";

function CopyInviteButton({ url, onCopied }: { url?: string; onCopied?: () => void }) {
  const { L, t } = useI18n();
  const [busy, setBusy] = useState(false);
  const reason = L("الرابط لا يعود بعد إغلاق النافذة أو إعادة تحميل الصفحة. ألغِ الدعوة وأعد إرسالها للحصول على رابط جديد.", "The link is not returned after reload. Revoke and re-invite to create a new link.");
  async function copy() {
    if (!url || busy) return;
    setBusy(true);
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else {
        const area = document.createElement("textarea");
        area.value = url;
        area.setAttribute("readonly", "");
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error(reason);
      }
      toast.success(L("تم نسخ رابط الدعوة", "Invite link copied"));
      onCopied?.();
    } catch (e) { toast.error(errMsg(e, t)); } finally { setBusy(false); }
  }
  return <Button variant="outline" size="icon" className="size-8" disabled={!url || busy} title={!url ? reason : L("نسخ رابط الدعوة", "Copy invite link")} aria-label={L("نسخ رابط الدعوة", "Copy invite link")} onClick={() => void copy()}>{busy ? <Spinner /> : <Copy className="size-4" />}</Button>;
}

function InviteDialog({ orgId, open, onOpenChange, onInvited }: { orgId: string; open: boolean; onOpenChange: (v: boolean) => void; onInvited: (memberId: string, url: string) => void }) {
  const { L, t } = useI18n();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("employee");
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [delivery, setDelivery] = useState<string>("");
  const invite = trpc.org.invite.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    if (!validEmail || email.length > 320) { setError(L("أدخل بريداً إلكترونياً صحيحاً", "Enter a valid email address")); return; }
    try {
      const result = await invite.mutateAsync({ orgId, email: email.trim(), orgRole: role as "manager" | "procurement" | "project_manager" | "finance" | "approver" | "employee" | "reader" });
      const url = new URL(result.inviteUrl, window.location.origin).href;
      setLink(url); onInvited(result.id, url);
      setDelivery(result.emailDelivery);
      toast.success(result.emailDelivery === "sent" ? L("أُرسلت الدعوة بالبريد.", "The invitation was emailed.") : result.emailDelivery === "demo_mailbox" ? L("أُرسلت الدعوة إلى صندوق البريد التجريبي.", "The invitation was sent to the demo mailbox.") : L("أُنشئت الدعوة. شارك الرابط بنفسك.", "Invitation created. Share the link yourself."));
    } catch { /* mutation onError reports the server error */ }
  }
  function changeOpen(v: boolean) { onOpenChange(v); if (!v) { setError(""); setLink(""); setDelivery(""); } }
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>{t("a.invite")} · {t("nav.members")}</DialogTitle><DialogDescription>{L("أضف عضو فريق بدور يناسب صلاحياته.", "Add a team member with a role that matches their responsibilities.")}</DialogDescription></DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <Field label={L("البريد الإلكتروني", "Email address")} htmlFor="invite-email" required error={error}><Input id="invite-email" type="email" value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} required maxLength={320} disabled={invite.isPending} dir="ltr" className="text-start" autoComplete="off" /></Field>
        <Field label={L("دور العضو", "Member role")} htmlFor="invite-role"><SimpleSelect id="invite-role" value={role} onChange={setRole} options={roleOptions(L, INVITE_ROLES)} disabled={invite.isPending} /></Field>
        {!delivery ? null : delivery === "sent" || delivery === "demo_mailbox" ? <Note tone="success">{delivery === "demo_mailbox" ? L("في النسخة التجريبية تصل الدعوة إلى صندوق البريد التجريبي (/dev/mailbox) ولا تُرسل لأحد. يمكنك أيضاً مشاركة الرابط؛ الدعوة صالحة سبعة أيام.", "On the demo the invitation lands in the demo mailbox (/dev/mailbox) and is sent to no one. You can also share the link; it is valid for seven days.") : L("أُرسلت الدعوة بالبريد. يمكنك أيضاً مشاركة الرابط؛ الدعوة صالحة سبعة أيام.", "The invitation was emailed. You can also share the link; it is valid for seven days.")}</Note>
          : <Note tone="warn">{L("إرسال البريد غير مهيأ. شارك هذا الرابط يدوياً؛ تبقى الدعوة صالحة لمدة سبعة أيام.", "Email sending is not configured. Share this link manually; the invitation expires after seven days.")}</Note>}
        {link ? <div className="space-y-2 rounded-lg border border-teal/30 bg-teal/5 p-3"><label htmlFor="invite-link" className="text-sm font-medium">{L("رابط الدعوة", "Invite link")}</label><Input id="invite-link" value={link} readOnly dir="ltr" className="text-start" onFocus={(e) => e.target.select()} /><div className="flex gap-2"><CopyInviteButton url={link} /><Button type="button" variant="outline" asChild><a href={link} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" aria-hidden />{t("a.open")}</a></Button></div></div> : null}
        <DialogFooter className="gap-2"><Button type="button" variant="outline" onClick={() => changeOpen(false)}>{link ? t("a.done") : t("a.cancel")}</Button><Button type="submit" disabled={invite.isPending || !email.trim()}>{invite.isPending ? <Spinner /> : <MailPlus className="size-4" aria-hidden />}{L("إنشاء الدعوة", "Create invitation")}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export default function Members() {
  const { L, t, locale } = useI18n();
  const { orgId, role } = useOrg();
  const utils = trpc.useUtils();
  const query = trpc.org.members.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<MemberRow | null>(null);
  const canInvite = orgCan(role, "invite");
  const canRemove = orgCan(role, "remove");
  useEffect(() => { setLinks({}); setRemoving(null); setInviteOpen(false); }, [orgId]);
  function invalidate() {
    void utils.org.members.invalidate({ orgId });
    void utils.org.get.invalidate({ orgId });
    void utils.me.bootstrap.invalidate();
  }
  const update = trpc.org.updateRole.useMutation({ onSuccess: () => { toast.success(L("تم تحديث الدور", "Role updated")); invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const revoke = trpc.org.revokeInvite.useMutation({ onSuccess: () => { toast.success(L("تمت إزالة الوصول", "Access removed")); invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const rows = query.data ?? [];
  const active = rows.filter((m) => m.status === "active");
  const pending = rows.filter((m) => m.status === "invited");
  const columns: Column<MemberRow>[] = [
    { key: "name", header: L("الاسم", "Name"), cell: (m) => <span className="font-medium">{m.name || L("عضو شركة", "Organization member")}</span>, searchValue: (m) => `${m.name ?? ""} ${m.userEmail ?? ""} ${m.email ?? ""}`, sortValue: (m) => m.name },
    { key: "email", header: L("البريد الإلكتروني", "Email"), cell: (m) => <span dir="ltr" className="inline-block text-start text-muted-foreground">{m.userEmail || m.email || "—"}</span>, searchValue: (m) => m.userEmail || m.email || "" },
    { key: "role", header: L("الدور", "Role"), cell: (m) => canInvite && m.role !== "owner" ? <SimpleSelect ariaLabel={`${L("تغيير دور", "Change role")} ${m.name ?? m.id}`} value={m.role} onChange={(v) => update.mutate({ orgId, memberId: m.id, orgRole: v as Exclude<MemberRow["role"], "owner"> })} disabled={update.isPending || revoke.isPending} options={roleOptions(L, INVITE_ROLES)} className="w-48" /> : <Tag tone={m.role === "owner" ? "teal" : "neutral"}>{roleLabel(m.role, L)}</Tag>, searchValue: (m) => roleLabel(m.role, L), sortValue: (m) => m.role },
    { key: "status", header: t("a.status"), cell: (m) => <Tag tone={m.status === "active" ? "green" : "amber"}>{m.status === "active" ? L("نشط", "Active") : L("بانتظار الانضمام", "Awaiting acceptance")}</Tag>, searchValue: (m) => m.status === "active" ? L("نشط", "Active") : L("بانتظار الانضمام", "Awaiting acceptance") },
    { key: "joined", header: L("تاريخ الانضمام", "Joined"), cell: (m) => m.acceptedAt ? <span className="whitespace-nowrap text-muted-foreground">{fmtDateTime(m.acceptedAt, locale)}</span> : "—", sortValue: (m) => m.acceptedAt ? new Date(m.acceptedAt).getTime() : null, csv: (m) => m.acceptedAt ? new Date(m.acceptedAt).toISOString() : "" },
    { key: "actions", header: t("a.actions"), cell: (m) => <div className="flex gap-1"><Button variant="ghost" size="icon" className="size-8" aria-label={`${t("a.remove")} ${m.name ?? m.id}`} disabled={m.role === "owner" || !canRemove || update.isPending || revoke.isPending} title={m.role === "owner" ? L("لا يمكن إزالة المالك من هذه الصفحة", "Owner access cannot be removed here") : !canRemove ? L("إزالة الأعضاء متاحة للمالك فقط حسب صلاحيات الخادم", "Only the owner can remove members, as enforced by the server") : t("a.remove")} onClick={() => setRemoving(m)}><Trash2 className="size-4 text-destructive" /></Button></div> },
  ];
  return <>
    <CompanyHeader title={t("nav.members")} subtitle={L("ادعُ فريقك ونظّم الوصول إلى الطلبات والموافقات والفواتير.", "Invite your team and control access to requests, approvals and invoices.")} actions={<Button disabled={!canInvite} title={!canInvite ? L("تحتاج صلاحية دعوة الأعضاء", "Member invitation permission required") : undefined} onClick={() => setInviteOpen(true)}><MailPlus className="size-4" aria-hidden />{t("a.invite")}</Button>} />
    <Section title={L("أعضاء الفريق", "Team members")} description={<><span className="num">{active.length}</span> {L("عضو نشط", "active members")} · <span className="num">{pending.length}</span> {L("دعوة معلّقة", "pending invitations")}</>}><DataTable data={active} columns={columns} rowKey={(m) => m.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} exportName="company-members" filters={[{ key: "role", label: L("الدور", "Role"), options: roleOptions(L), predicate: (m, v) => m.role === v }]} emptyTitle={L("لم تُضف أعضاء بعد", "No team members yet")} empty={L("استخدم زر الدعوة لإضافة فريقك.", "Use Invite to add your team.")} /></Section>
    <Note tone="privacy" className="mt-5"><strong>{L("صلاحيات الأدوار", "Role capabilities")}</strong><ul className="mt-2 list-disc space-y-1 ps-5 text-xs"><li>{L("المالك: جميع الصلاحيات، بما فيها إدارة الفوترة وإزالة الأعضاء. المدير: الطلبات والفروع والسياسات والموافقات والأعضاء والفواتير، باستثناء الفوترة وإزالة الأعضاء.", "Owner: all permissions, including billing and removing members. Manager: requests, branches, policies, approvals, members and invoices, except billing and removing members.")}</li><li>{L("مسؤول المشتريات: إنشاء الطلبات والترسية والعقود ومشاهدة الفواتير. مدير المشاريع: إنشاء الطلبات وتحديث المشاريع وقبول التسليم.", "Procurement: request creation, awards, contracts and invoice viewing. Project manager: request creation, project updates and acceptance.")}</li><li>{L("المالية: الفواتير والمدفوعات والفوترة. المعتمد: اعتماد الطلبات. الموظف: إنشاء الطلبات. المطّلع: مشاهدة العروض والتقارير.", "Finance: invoices, payments and billing. Approver: request approvals. Employee: request creation. Read only: offer and report viewing.")}</li></ul><p className="mt-2">{L("تطبق الخادم هذه الصلاحيات؛ قد يختلف دور المعتمد أو المالية المكلّف في سياسة الموافقة عن صلاحية تنفيذ القرار.", "The server enforces these capabilities. An approval policy’s assigned role does not itself grant decision-making permission.")}</p></Note>
    <Section className="mt-5" title={L("الدعوات المعلّقة", "Pending invitations")} description={L("شارك روابط الدعوات يدوياً. إرسال البريد غير مهيأ.", "Share invitation links manually. Email sending is not configured.")}>
      {pending.length ? <div className="space-y-3">{pending.map((m) => <div key={m.id} className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="break-all text-sm font-medium" dir="ltr">{m.email || L("بريد غير متوفر", "Email unavailable")}</p><div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Tag>{roleLabel(m.role, L)}</Tag><Tag tone="amber">{L("بانتظار الانضمام", "Awaiting acceptance")}</Tag></div></div><div className="flex gap-1"><CopyInviteButton url={links[m.id]} />{links[m.id] ? <Button variant="ghost" size="icon" className="size-8" aria-label={t("a.open")} asChild><a href={links[m.id]} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" /></a></Button> : null}<Button variant="ghost" size="icon" className="size-8" aria-label={`${L("إلغاء دعوة", "Revoke invitation")} ${m.email ?? m.id}`} disabled={!canRemove || revoke.isPending} title={!canRemove ? L("إلغاء الدعوات متاح للمالك فقط", "Only the owner can revoke invitations") : L("إلغاء الدعوة", "Revoke invitation")} onClick={() => setRemoving(m)}><Trash2 className="size-4 text-destructive" /></Button></div></div>)}</div> : <EmptyState icon={<Link2 className="size-6" />} title={L("لا توجد دعوات معلّقة", "No pending invitations")} hint={L("بعد إنشاء الدعوة، انسخ الرابط وشاركه مع الشخص مباشرة.", "After creating an invitation, copy its link and share it directly.")} />}
      <Note tone="info" className="mt-4">{L("يحتفظ الخادم ببصمة الرابط فقط ولا يعيد الرابط الأصلي بعد إنشاء الدعوة. الدعوات القديمة تظهر هنا، لكن رابطها لا يمكن استرجاعه؛ ألغِ الدعوة وأعد إنشاءها لإصدار رابط جديد.", "The server stores only the token hash and cannot return the original link later. Existing invitations are listed, but their links cannot be recovered. Revoke and re-invite to issue a new link.")}</Note>
    </Section>
    <InviteDialog orgId={orgId} open={inviteOpen} onOpenChange={setInviteOpen} onInvited={(id, url) => setLinks((s) => ({ ...s, [id]: url }))} />
    <ConfirmDialog open={Boolean(removing)} onOpenChange={(v) => { if (!v) setRemoving(null); }} title={removing?.status === "invited" ? L("إلغاء الدعوة؟", "Revoke invitation?") : L("إزالة عضو؟", "Remove member?")} description={L("سيُلغى وصول هذا الشخص إلى مساحة الشركة. لا يمكن إلغاء الدعوة القديمة بعد ذلك؛ أعد الإنشاء لإصدار رابط جديد.", "This person’s organization access will be revoked. An old invitation cannot be restored; create a new one for a fresh link.")} destructive pending={revoke.isPending} confirmDisabled={!canRemove || !removing} onConfirm={() => { if (removing && canRemove) revoke.mutate({ orgId, memberId: removing.id }, { onSuccess: () => { setLinks((s) => { const out = { ...s }; delete out[removing.id]; return out; }); setRemoving(null); } }); }} />
  </>;
}
