import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { CheckCheck, ClipboardList, Pencil, Plus, UserRoundCheck, Workflow, XCircle } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, KV, Money, Note, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { CompanyHeader, entityTypeLabel, orgCan, useOrg, type ApprovalRow, type MemberRow, type PolicyRow } from "./_shared";
import { StandIns } from "./StandIns";
import ApprovalPolicyDialog, { PolicyStepsSummary } from "./ApprovalPolicyDialog";

function eligibility(a: ApprovalRow, role: string, userId: number | undefined, policies: PolicyRow[], L: (ar: string, en: string) => string): string | null {
  // the server found this member is the stand-in of the step's away approver
  if (a.onBehalfOfUserId) return null;
  if (!orgCan(role, "approve")) return L("قرار الموافقة يتطلب دور معتمد أو مدير أو مالك حسب صلاحيات الخادم.", "Decisions require the approver capability. The server grants it to owners, managers and approvers.");
  if (!userId) return L("يلزم حساب موثّق لاتخاذ القرار.", "A signed-in account is required.");
  const policy = policies.find((p) => p.id === a.policyId);
  if (policy?.preventSelfApproval && a.requestedByUserId === userId) return L("لا يمكنك الموافقة على طلبك. منع الموافقة الذاتية مفعّل في السياسة.", "You cannot approve your own request. The policy prevents self-approval.");
  const current = policy?.steps.slice().sort((x, y) => x.step - y.step)[a.currentStep - 1];
  const allowed = current ? (current.userId ? current.userId === userId : current.orgRole === role || role === "owner" || (current.orgRole === "approver" && role === "manager")) : role === "owner" || role === "manager";
  return allowed ? null : L("المرحلة الحالية مكلّفة بعضو آخر. يظهر هذا الطلب للشركة، لكن القرار يتم عند خطوتك المكلّف بها.", "This step belongs to another assignee. The request is visible to the organization, but only its assigned approver can decide.");
}

/** Where this approval leaves the cost center's yearly budget, before the approver decides. */
function BudgetImpact({ b }: { b: NonNullable<ApprovalRow["budget"]> }) {
  const { L } = useI18n();
  const budget = Number(b.budget ?? 0);
  const used = Number(b.spentThisYear ?? 0), pending = Number(b.otherPending ?? 0);
  const after = b.remainingAfter == null ? null : Number(b.remainingAfter);
  const thisOne = budget > 0 && after != null ? Math.max(0, budget - used - pending - after) : 0;
  const pct = (n: number) => (budget > 0 ? `${Math.min(100, Math.max(0, (n / budget) * 100))}%` : "0%");
  const tone = b.state === "over" ? "border-destructive/40 bg-destructive/5" : b.state === "near" ? "border-amber-400/50 bg-amber-50 dark:bg-amber-950/20" : "border-border bg-muted/30";
  const msg = b.state === "over"
    ? L(`الموافقة على هذا الطلب تتجاوز ميزانية مركز التكلفة بمقدار`, "Approving this request goes over the cost center budget by")
    : b.state === "near" ? L("بعد هذه الموافقة يصل الصرف إلى 80% أو أكثر من الميزانية السنوية.", "After this approval, spending reaches 80% or more of the yearly budget.")
    : b.state === "within" ? L("ضمن ميزانية مركز التكلفة.", "Within the cost center budget.")
    : L("لم تُحدَّد ميزانية لمركز التكلفة هذا.", "No budget is set for this cost center.");
  return <div className={`mt-4 rounded-lg border p-3 sm:p-4 ${tone}`} data-testid="approval-budget" data-state={b.state}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-sm font-semibold">{L("مركز التكلفة", "Cost center")}: <span className="num">{b.costCenterCode}</span> · {b.costCenterName}</p>
      {budget > 0 ? <p className="text-xs text-muted-foreground">{L("الميزانية السنوية", "Yearly budget")} <Money value={b.budget!} /></p> : null}
    </div>
    {budget > 0 ? <>
      <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-background ring-1 ring-border" role="img" aria-label={L("توزيع الميزانية", "Budget split")}>
        <span className="bg-teal" style={{ width: pct(used) }} />
        <span className="bg-teal/45" style={{ width: pct(pending) }} />
        <span className={b.state === "over" ? "bg-destructive" : "bg-amber-500"} style={{ width: pct(thisOne) }} />
      </div>
      <dl className="mt-3 grid max-w-xl gap-y-1.5 text-xs">
        <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{L("المُرسّى هذه السنة", "Awarded this year")}</dt><dd><Money value={b.spentThisYear!} /></dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{L(`طلبات أخرى بانتظار الموافقة (${b.otherPendingCount})`, `Other requests awaiting approval (${b.otherPendingCount})`)}</dt><dd><Money value={b.otherPending!} /></dd></div>
        <div className="flex justify-between gap-2 border-t border-border/70 pt-1.5 font-semibold"><dt>{L("المتبقي بعد هذه الموافقة", "Left after this approval")}</dt><dd className={after != null && after < 0 ? "text-destructive" : undefined} data-testid="approval-budget-left"><Money value={b.remainingAfter!} /></dd></div>
      </dl>
    </> : null}
    <p className={`mt-2 text-xs ${b.state === "over" ? "font-medium text-destructive" : "text-muted-foreground"}`}>{msg}{b.state === "over" && after != null ? <> <Money value={String(Math.abs(after).toFixed(2))} />.</> : null}{!b.amountCounted ? ` ${L("مبلغ هذا الطلب غير محسوب لأنه غير محدد أو بعملة غير الدرهم.", "This request's amount is not counted: it has none, or it is not in AED.")}` : ""}</p>
    <p className="mt-1 text-[11px] text-muted-foreground">{L("الميزانية للإرشاد فقط ولا تمنع القرار.", "The budget is guidance only and does not block the decision.")}</p>
  </div>;
}

function PendingApproval({ approval, members, policies, canDecide, reason }: { approval: ApprovalRow; members: MemberRow[]; policies: PolicyRow[]; canDecide: boolean; reason: string | null }) {
  const { L, t, locale } = useI18n();
  const { orgId, me } = useOrg();
  const utils = trpc.useUtils();
  const isRequest = approval.entityType === "service_request";
  // an award or a change order comes with its own title and link from the server
  const subject = approval.subject;
  const supported = isRequest || Boolean(subject);
  const request = trpc.request.get.useQuery({ id: approval.entityId }, { enabled: isRequest, retry: false });
  const [decision, setDecision] = useState<"approved" | "rejected" | null>(null);
  const [comment, setComment] = useState("");
  const decide = trpc.request.decideApproval.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  const policy = policies.find((p) => p.id === approval.policyId);
  const requester = members.find((m) => m.userId === approval.requestedByUserId);
  const requesterName = requester?.name || (approval.requestedByUserId === me.data?.user.id ? me.data.user.name : null) || L("عضو الشركة", "Organization member");
  const title = subject?.title || request.data?.title || (request.isLoading ? L("جارٍ تحميل الطلب…", "Loading request…") : L("تعذر تحميل عنوان الطلب", "Request title unavailable"));
  const currency = request.data?.currency || "AED";
  async function submit() {
    if (!decision || !canDecide || decide.isPending) return;
    try {
      await decide.mutateAsync({ approvalRequestId: approval.id, decision, comment: comment.trim() || undefined });
      toast.success(decision === "approved"
        ? (approval.entityType === "award" ? L("تمت الموافقة. إن كانت هذه آخر خطوة فقد نُفّذت الترسية.", "Approved. If this was the last step, the award is done.") : approval.entityType === "change_order" ? L("تمت الموافقة. إن كانت هذه آخر خطوة فقد اعتُمد أمر التغيير من جهة الشركة.", "Approved. If this was the last step, the company has agreed to the change order.") : L("تم اعتماد الطلب أو الانتقال إلى الخطوة التالية", "Request approved or advanced to the next step"))
        : (isRequest ? L("تم رفض الطلب وإعادته إلى المسودة", "Request rejected and returned to draft") : L("تم الرفض وأُبلغ صاحب الطلب", "Rejected; the person who asked was told")));
      void utils.project.invalidate();
      void utils.award.invalidate();
      setDecision(null); setComment("");
      void utils.org.myApprovals.invalidate({ orgId });
      void utils.org.get.invalidate({ orgId });
      void utils.org.approvalPolicies.invalidate({ orgId });
      void utils.request.mine.invalidate();
      void utils.request.get.invalidate({ id: approval.entityId });
    } catch { /* mutation onError reports the server error */ }
  }
  return <article className="rounded-xl border border-border bg-card p-4 sm:p-5">
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Tag tone="amber"><Workflow className="size-3.5" aria-hidden />{L("بانتظار القرار", "Awaiting decision")}</Tag>{approval.onBehalfOfName ? <Tag tone="blue" data-testid="on-behalf"><UserRoundCheck className="size-3.5" aria-hidden />{L("نيابة عن", "On behalf of")} {approval.onBehalfOfName}</Tag> : null}{policy ? <span className="text-xs text-muted-foreground">{policy.name}</span> : null}</div>
        {!isRequest && supported ? <Tag className="mt-3">{entityTypeLabel(approval.entityType, L)}</Tag> : null}{supported ? <Link href={subject?.link ?? `/company/requests/${approval.entityId}`} className="mt-3 block font-semibold text-foreground hover:text-teal" data-testid="approval-subject">{title}</Link> : <p className="mt-3 font-semibold">{entityTypeLabel(approval.entityType, L)}</p>}
        {request.data || subject?.ref ? <p className="mt-1 text-xs text-muted-foreground"><span className="num">{subject?.ref ?? request.data?.requestNo}</span></p> : null}
      </div>
      <div className="shrink-0 text-start sm:text-end"><p className="text-xs text-muted-foreground">{approval.entityType === "award" ? L("قيمة الترسية", "Award amount") : approval.entityType === "change_order" ? L("زيادة السعر", "Price increase") : L("الميزانية المرفقة بالموافقة", "Budget attached to approval")}</p><p className="mt-1 text-lg font-bold">{approval.amount == null ? L("غير محددة", "Not specified") : <Money value={approval.amount} currency={currency} />}</p></div>
    </div>
    <KV className="mt-4 border-t border-border pt-4" items={[
      { k: L("صاحب الطلب", "Requested by"), v: requesterName },
      { k: L("خطوة الموافقة", "Approval step"), v: <><span className="num">{approval.currentStep}</span>{policy ? <span className="ms-2"><PolicyStepsSummary steps={policy.steps} L={L} /></span> : null}</> },
      { k: L("تاريخ الطلب", "Created"), v: fmtDateTime(approval.createdAt, locale) },
      { k: L("الملاحظة", "Note"), v: approval.note || "—" },
    ]} />
    {approval.budget ? <BudgetImpact b={approval.budget} /> : null}
    {reason || request.error || !supported ? <Note tone="warn" className="mt-4">{reason}{request.error ? <ErrorState error={request.error} onRetry={() => void request.refetch()} className="mt-3" /> : null}{!supported ? L("تنفيذ قرارات أوامر الشراء وأوامر التغيير والترسية غير متاح حالياً؛ الصفحة تعرض بيانات الموافقة الخام.", "Decision execution for purchase orders, change orders and awards is not currently available. The raw approval record is shown.") : null}</Note> : null}
    <div className="mt-4 flex flex-wrap gap-2"><Button size="sm" disabled={!canDecide || decide.isPending} title={!canDecide ? reason ?? undefined : undefined} onClick={() => { setComment(""); setDecision("approved"); }}><CheckCheck className="size-4" aria-hidden />{t("a.approve")}</Button><Button size="sm" variant="destructive" disabled={!canDecide || decide.isPending} title={!canDecide ? reason ?? undefined : undefined} onClick={() => { setComment(""); setDecision("rejected"); }}><XCircle className="size-4" aria-hidden />{t("a.reject")}</Button>{supported ? <Button size="sm" variant="outline" asChild><Link href={subject?.link ?? `/company/requests/${approval.entityId}`}><ClipboardList className="size-4" aria-hidden />{approval.entityType === "award" ? L("فتح الطلب والعروض", "Open the request and offers") : approval.entityType === "change_order" ? L("فتح المشروع", "Open the project") : L("فتح الطلب في مساحة المشتري", "Open in buyer workspace")}</Link></Button> : null}</div>
    <Dialog open={Boolean(decision)} onOpenChange={(v) => { if (!v && !decide.isPending) { setDecision(null); setComment(""); } }}><DialogContent className="sm:max-w-lg"><DialogHeader><DialogTitle>{decision === "rejected" ? t("a.reject") : t("a.approve")}</DialogTitle><DialogDescription>{decision === "rejected" ? L("سيعود الطلب إلى المسودة ولن يُنشر. ينتقل إلى منشئه أو الشركة للمراجعة.", "The request returns to draft and is not published. The requester or organization can revise it.") : L("عند الموافقة على الخطوة الأخيرة، سيُنشر الطلب. وإلا ينتقل إلى خطوة الموافقة التالية.", "Approving the last step publishes the request. Otherwise it advances to the next approval step.")}</DialogDescription></DialogHeader><div className="space-y-3"><KV items={[{ k: L("الطلب", "Request"), v: title }, { k: L("صاحب الطلب", "Requested by"), v: requesterName }]} /><div className="space-y-2"><label htmlFor="approval-comment" className="text-sm font-medium">{L("ملاحظة القرار (اختيارية)", "Decision comment (optional)")}</label><Textarea id="approval-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} rows={3} disabled={decide.isPending} /></div></div><DialogFooter className="gap-2"><Button variant="outline" disabled={decide.isPending} onClick={() => { setDecision(null); setComment(""); }}>{t("a.cancel")}</Button><Button variant={decision === "rejected" ? "destructive" : "default"} disabled={!canDecide || decide.isPending || !decision} onClick={() => void submit()}>{decide.isPending ? <Spinner /> : decision === "rejected" ? <XCircle className="size-4" /> : <CheckCheck className="size-4" />}{decision === "rejected" ? t("a.reject") : t("a.approve")}</Button></DialogFooter></DialogContent></Dialog>
  </article>;
}

export default function Approvals() {
  const { L, t } = useI18n();
  const { orgId, role, me } = useOrg();
  const utils = trpc.useUtils();
  const approvals = trpc.org.myApprovals.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const policiesQuery = trpc.org.approvalPolicies.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const membersQuery = trpc.org.members.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [editor, setEditor] = useState<PolicyRow | null | undefined>(undefined);
  const canEdit = orgCan(role, "policy");
  const members = membersQuery.data ?? [];
  const policies: PolicyRow[] = (policiesQuery.data ?? []).map((p) => ({ ...p, steps: Array.isArray(p.steps) ? p.steps as PolicyRow["steps"] : [] }));
  useEffect(() => { setEditor(undefined); }, [orgId]);
  const actionable = (approvals.data ?? []).filter((a) => !eligibility(a, role, me.data?.user.id, policies, L));
  const unavailable = (approvals.data ?? []).filter((a) => eligibility(a, role, me.data?.user.id, policies, L));
  const invalidatePolicies = () => {
    void utils.org.approvalPolicies.invalidate({ orgId });
    void utils.org.myApprovals.invalidate({ orgId });
    void utils.org.get.invalidate({ orgId });
    setEditor(undefined);
  };
  const activeSwitch = trpc.org.saveApprovalPolicy.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  async function setPolicyActive(p: PolicyRow, active: boolean) {
    if (!canEdit || activeSwitch.isPending) return;
    try {
      await activeSwitch.mutateAsync({ orgId, id: p.id, name: p.name, entityType: p.entityType, minAmount: p.minAmount ?? undefined, maxAmount: p.maxAmount ?? undefined, steps: p.steps, preventSelfApproval: p.preventSelfApproval, isActive: active });
      toast.success(active ? L("تم تفعيل السياسة", "Policy activated") : L("تم تعطيل السياسة", "Policy deactivated")); invalidatePolicies();
    } catch { /* mutation onError reports the server error */ }
  }
  const columns: Column<PolicyRow>[] = [
    { key: "name", header: L("السياسة", "Policy"), cell: (p) => <span className="font-medium">{p.name}</span>, searchValue: (p) => p.name, sortValue: (p) => p.name },
    { key: "entity", header: L("نوع السجل", "Record type"), cell: (p) => <span className="inline-flex flex-wrap items-center gap-1"><Tag>{entityTypeLabel(p.entityType, L)}</Tag>{p.entityType === "purchase_order" ? <Tag tone="amber" title={L("لا يوجد مسار مستقل لأوامر الشراء في المنصة، لذلك لا تُطبَّق هذه السياسة. استخدم «ترسية».", "Purchase orders have no separate flow on the platform, so this policy does not apply. Use «Award».")}>{L("لا تُطبَّق", "Not applied")}</Tag> : null}</span>, searchValue: (p) => entityTypeLabel(p.entityType, L) },
    { key: "range", header: L("نطاق المبلغ — AED", "Amount range — AED"), cell: (p) => <span className="inline-flex flex-wrap items-center gap-1 text-xs">{p.minAmount ? <><span>{L("من", "From")}</span><Money value={p.minAmount} currency="AED" /></> : null}{p.maxAmount ? <><span>{L("إلى", "To")}</span><Money value={p.maxAmount} currency="AED" /></> : null}{!p.minAmount && !p.maxAmount ? L("جميع المبالغ", "All amounts") : null}</span>, searchValue: (p) => `${p.minAmount ?? ""} ${p.maxAmount ?? ""}` },
    { key: "steps", header: L("خطوات الموافقة", "Approval steps"), cell: (p) => <PolicyStepsSummary steps={p.steps} L={L} />, searchValue: (p) => p.steps.map((s) => s.orgRole).join(" ") },
    { key: "active", header: t("a.status"), cell: (p) => <SimpleSelect ariaLabel={`${L("تفعيل السياسة", "Policy status")} ${p.name}`} value={p.isActive ? "active" : "inactive"} onChange={(v) => void setPolicyActive(p, v === "active")} options={[{ value: "active", label: L("مفعّلة", "Active") }, { value: "inactive", label: L("معطّلة", "Inactive") }]} disabled={!canEdit || activeSwitch.isPending} className="w-36" />, searchValue: (p) => p.isActive ? L("مفعّلة", "Active") : L("معطّلة", "Inactive") },
    { key: "actions", header: t("a.actions"), cell: (p) => <Button size="icon" variant="ghost" className="size-8" aria-label={`${t("a.edit")} ${p.name}`} disabled={!canEdit || activeSwitch.isPending} title={!canEdit ? L("تحتاج صلاحية إدارة سياسات الموافقة", "Approval-policy management permission required") : undefined} onClick={() => setEditor(p)}><Pencil className="size-4" /></Button> },
  ];
  return <>
    <CompanyHeader title={t("nav.approvals")} subtitle={L("راجع الطلبات المعلّقة وحدّد متى ومن يجب أن يوافق.", "Review pending requests and decide when and who must approve.")} actions={<Button disabled={!canEdit} title={!canEdit ? L("إدارة السياسات متاحة للمالك أو المدير فقط", "Only owners or managers can manage policies") : undefined} onClick={() => setEditor(null)}><Plus className="size-4" aria-hidden />{L("سياسة جديدة", "New policy")}</Button>} />
    <Section title={L("بانتظار قرارك", "Waiting for your decision")} description={L("تُعرض هنا الطلبات المعلّقة للشركة التي تملك صلاحية القرار في مرحلتها الحالية.", "Pending organization approvals where your role or assignment allows a decision at the current step.")}>
      {approvals.isLoading || membersQuery.isLoading || policiesQuery.isLoading ? <div className="flex justify-center p-8"><Spinner className="size-6" /></div> : approvals.error ? <ErrorState error={approvals.error} onRetry={() => void approvals.refetch()} /> : membersQuery.error ? <ErrorState error={membersQuery.error} onRetry={() => void membersQuery.refetch()} /> : policiesQuery.error ? <ErrorState error={policiesQuery.error} onRetry={() => void policiesQuery.refetch()} /> : actionable.length ? <div className="space-y-3">{actionable.map((a) => <PendingApproval key={a.id} approval={a} members={members} policies={policies} canDecide reason={null} />)}</div> : <EmptyState icon={<CheckCheck className="size-6" />} title={L("لا توجد موافقات بانتظار قرارك", "No approvals awaiting your decision")} hint={L("عندما تُنشأ موافقة جديدة على طلب في خطوتك، ستظهر هنا.", "New approvals assigned to your current step will appear here.")} />}
      {unavailable.length ? <Note tone="info" className="mt-4"><span className="num">{unavailable.length}</span> {L("طلب معلّق معلن للشركة، لكنك لست مخوّلاً بقراره في خطوته الحالية. لا تُظهر بطاقاته أزرار قرار مفعّلة.", "pending organization approval records are not yours to decide at the current step. Their decision buttons remain disabled.")}</Note> : null}
      <Note className="mt-4">{L("واجهة org.myApprovals تعيد جميع الموافقات المعلّقة للشركة، لا الموافقات المكلّف بها حسابياً. طبّقنا فلترة الخطوة والدور ومنع الموافقة الذاتية في الواجهة، والخادم يتحقق منها عند اتخاذ القرار.", "org.myApprovals returns every pending approval for the organization, not a user-specific assignment filter. The UI filters by step, role and self-approval; the server rechecks all of these on a decision.")}</Note>
    </Section>
    <StandIns orgId={orgId} role={role} myUserId={me.data?.user.id} members={members} />
    <Section className="mt-6" title={L("سياسات الموافقة", "Approval policies")} description={L("مثال: الطلبات فوق مبلغ X تحتاج إلى موافقة الدور Y.", "For example: requests above amount X need approval by role Y.")}>
      {policiesQuery.error ? <ErrorState error={policiesQuery.error} onRetry={() => void policiesQuery.refetch()} /> : <DataTable data={policies} columns={columns} rowKey={(p) => p.id} isLoading={policiesQuery.isLoading} exportName="company-approval-policies" filters={[{ key: "active", label: t("a.status"), options: [{ value: "active", label: L("مفعّلة", "Active") }, { value: "inactive", label: L("معطّلة", "Inactive") }], predicate: (p, v) => p.isActive === (v === "active") }, { key: "entity", label: L("نوع السجل", "Record type"), options: ["service_request", "purchase_order", "change_order", "award"].map((v) => ({ value: v, label: entityTypeLabel(v, L) })), predicate: (p, v) => p.entityType === v }]} emptyTitle={L("لم تُضف سياسات بعد", "No approval policies yet")} empty={L("يُنشر الطلب مباشرة دون موافقة حتى تُضاف سياسة مفعّلة تنطبق عليه.", "Until an active matching policy exists, a company request publishes without approval.")} />}
      {!canEdit ? <Note tone="info" className="mt-4">{L("يمكنك مراجعة السياسات؛ إنشاءها وتعديلها وتفعيلها متاح للمالك والمدير فقط.", "You can review policies. Only owners and managers can create, edit or activate them.")}</Note> : <Note className="mt-4">{L("لا تتوفر واجهة حذف للسياسات. استخدم تفعيلها أو تعطيلها؛ تبقى السجلات للتدقيق. المعالجة الآلية الحالية تقرأ سياسات طلبات الخدمات فقط.", "No policy-deletion endpoint is available. Activate or deactivate policies; their records remain audited. Runtime approval matching currently reads service-request policies only.")}</Note>}
    </Section>
    <Note className="mt-5">{t("flags.free")} {t("m.noTaxInvoice")} {t("m.noFunds")}</Note>
    {editor !== undefined ? <ApprovalPolicyDialog key={editor?.id ?? "new"} orgId={orgId} policy={editor} members={members} onOpenChange={(v) => { if (!v) setEditor(undefined); }} onSaved={invalidatePolicies} /> : null}
  </>;
}
