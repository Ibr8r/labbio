import { useBuyerBase } from "@/pages/shared/common";
import { PaymentPlanView } from "@/components/app/PaymentPlan";
import type { PaymentPlan } from "@shared/paymentPlan";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Check, Clock3, FileText, Landmark, LockKeyhole, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { openPdf, pdfUrl } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, EmptyState, ErrorState, Field, KV, Money, Note, Num, PrivacyNote, Section, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { AuctionRules, CategoryCrumb, RequestItemsTable, type Approval, type Award, type CatalogRow, type Region, type RequestFull } from "./_shared";

export function OverviewPanel({ request, categories, regions }: { request: RequestFull; categories?: CatalogRow[]; regions?: Region[] }) {
  const { t, L, locale, bi: name } = useI18n();
  const bi = (option: { ar: string; en: string } | undefined) => option ? locale === "ar" ? option.ar : option.en : undefined;
  const category = trpc.catalog.get.useQuery({ slugOrId: request.categoryId ?? "" }, { enabled: !!request.categoryId });
  const emirate = regions?.find((r) => r.code === request.emirateCode && r.kind === "emirate");
  const pa = request.privateAddress as { line1?: string; notes?: string } | null;
  const criteria = (request.evaluationCriteria as { criteria?: Array<{ key: string; weight: number }> } | null)?.criteria ?? [];
  const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
  function fieldDisplay(value: unknown, type: string, options: unknown) {
    const opts = (options ?? []) as Array<{ ar: string; en: string }>;
    if (type === "file") return Array.isArray(value) ? value.map((id) => request.attachments.find((a) => a.id === id)?.displayName ?? L("مرفق خاص", "Private attachment")).join(", ") || "—" : "—";
    if (type === "boolean") return value === true ? t("a.yes") : t("a.no");
    if (type === "number") return <Num>{String(value ?? "—")}</Num>;
    if (type === "select") return bi(opts.find((o) => o.en === value)) || "—";
    if (Array.isArray(value)) return value.map((v) => bi(opts.find((o) => o.en === v)) || String(v)).join(", ");
    return String(value ?? "—");
  }
  const columns: Column<RequestFull["attachments"][number]>[] = [
    { key: "name", header: L("المرفق", "Attachment"), cell: (a) => <a href={`/api/files/${a.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-teal hover:underline"><FileText className="size-4 shrink-0" aria-hidden />{a.displayName}</a>, searchValue: (a) => a.displayName },
    { key: "type", header: L("النوع", "Type"), cell: (a) => <span className="num text-xs text-muted-foreground">{a.mime}</span>, searchValue: (a) => a.mime },
    { key: "size", header: L("الحجم (بايت)", "Size (bytes)"), cell: (a) => <Num>{a.size}</Num>, searchValue: (a) => a.size },
    { key: "scan", header: L("الفحص", "Scan status"), cell: (a) => <Tag tone={a.scanStatus === "pending" ? "amber" : "neutral"}>{a.scanStatus === "pending" ? L("لم يُفحص", "Not scanned") : a.scanStatus}</Tag>, searchValue: (a) => a.scanStatus },
    { key: "download", header: L("تنزيل", "Download"), cell: (a) => <a className="text-teal underline" href={`/api/files/${a.id}`} target="_blank" rel="noopener noreferrer" aria-label={L("فتح المرفق", "Open attachment")}>{t("a.download")}</a>, searchValue: () => "" },
  ];
  return <div className="space-y-6">
    <Section title={L("نطاق الطلب", "Request scope")}><div className="mb-4"><CategoryCrumb categoryId={request.categoryId} categories={categories} /></div><p className="whitespace-pre-line text-sm leading-relaxed">{request.description}</p><KV className="mt-5" items={[
      { k: L("نوع الطلب", "Request type"), v: t(`type.${request.requestType}`) },
      { k: L("آلية المنافسة", "Competition mode"), v: t(`mode.${request.competitionMode}`) },
      { k: L("نطاق الظهور", "Visibility"), v: t(`vis.${request.visibility}`) },
      { k: t("m.currency"), v: <Num>{request.currency}</Num> },
      { k: t("m.budget"), v: request.budgetVisible ? <Money value={request.budget} currency={request.currency} /> : L("مخفية عن المزودين (يمكنك رؤيتها هنا)", "Hidden from providers; visible to you here") },
      { k: L("الموقع العام", "Public location"), v: `${emirate ? name(emirate) : request.emirateCode ?? "—"} · ${request.city ?? "—"} · ${request.area ?? "—"}` },
      { k: L("العنوان الخاص — للمشتري فقط", "Private address — buyer only"), v: pa?.line1 || pa?.notes ? <div className="space-y-1"><p className="whitespace-pre-line">{pa.line1}</p><p className="whitespace-pre-line text-xs text-muted-foreground">{pa.notes}</p></div> : "—" },
      { k: L("طريقة التنفيذ والاستعجال", "Execution and urgency"), v: `${t(`exec.${request.executionMode}`)} · ${t(`urg.${request.urgency}`)}` },
      { k: L("تاريخ البدء", "Start date"), v: <span className="num">{fmtDate(request.startDate, locale)}</span> },
      { k: L("إغلاق العروض", "Offers deadline"), v: <span className="num">{fmtDateTime(request.quotesDeadline, locale)}</span> },
      { k: L("الضمان", "Warranty"), v: request.warrantyMonths == null ? "—" : <><Num>{request.warrantyMonths}</Num> {L("شهر", "months")}</> },
      { k: L("شروط الدفع", "Payment terms"), v: request.paymentTerms || "—" },
      { k: L("خطة الدفعات", "Payment schedule"), v: <PaymentPlanView plan={request.paymentPlan as PaymentPlan | null} items={request.items.map((it: { itemNo: number; description: string }) => ({ itemNo: it.itemNo, description: it.description }))} /> },
      { k: L("زيارة الموقع", "Site visit"), v: request.siteVisitRequired ? `${L("مطلوبة", "Required")} · ${request.visitWindow ?? L("لم تُحدد نافذة", "Window not specified")}` : L("غير مطلوبة", "Not required") },
      { k: L("الترسية الجزئية", "Partial award"), v: request.allowPartialAward ? L("مسموحة وفق بنود وكميات الخادم", "Allowed under server items and quantities") : L("غير مسموحة", "Not allowed") },
      { k: L("معايير القيمة", "Value weights"), v: criteria.length ? <div className="flex flex-wrap gap-1">{criteria.map((c) => <Tag key={c.key}>{c.key === "price" ? L("السعر", "Price") : c.key === "timeline" ? L("المدة", "Timeline") : c.key === "warranty" ? L("الضمان", "Warranty") : c.key === "rating" ? L("التقييم", "Rating") : L("التوثيق", "Verification")} <Num>{totalWeight > 0 ? Math.round(c.weight / totalWeight * 1000) / 10 : 0}%</Num></Tag>)}</div> : "—" },
    ]} /></Section>
    {request.buyerOrgId && (request.placement.branch || request.placement.costCenter || request.internalRef) && <Section title={L("داخل الشركة", "Inside the company")} description={L("لا يراها المزودون.", "Not shown to providers.")}><div data-testid="request-placement"><KV items={[
      { k: L("الفرع", "Branch"), v: request.placement.branch?.name ?? "—" },
      { k: L("مركز التكلفة", "Cost center"), v: request.placement.costCenter ? <><span className="num" dir="ltr">{request.placement.costCenter.code}</span> · {request.placement.costCenter.name}</> : "—" },
      { k: L("المرجع الداخلي", "Internal reference"), v: request.internalRef ? <span className="num" dir="ltr">{request.internalRef}</span> : "—" },
    ]} /></div></Section>}
    <Section title={L("البنود والكميات", "Items and quantities")}><RequestItemsTableWithAwards items={request.items} /></Section>
    <Section title={L("تفاصيل خاصة بالفئة", "Category-specific details")} description={category.data ? name(category.data) : undefined}>{category.isLoading ? <SkeletonRows rows={3} /> : category.error ? <ErrorState error={category.error} onRetry={() => void category.refetch()} /> : !category.data ? <p className="text-sm text-muted-foreground">—</p> : <KV items={category.data.fields.filter((f) => request.fieldValues.some((v) => v.fieldId === f.id)).map((f) => ({ k: L(f.labelAr, f.labelEn), v: fieldDisplay(request.fieldValues.find((v) => v.fieldId === f.id)?.value, f.type, f.options) }))} />}</Section>
    {request.auction && <Section title={L("قواعد المزاد", "Auction rules")}><AuctionRules auction={request.auction} /></Section>}
    <Section title={L("المرفقات الخاصة", "Private attachments")} description={L("متاحة للمشتري والطرف المرخص له بعد الترسية وفق صلاحيات الخادم. لا يوجد ماسح برمجيات خبيثة مهيأ.", "Available to the buyer and authorized parties after award under server permissions. No malware scanner is configured.")}>{request.attachments.length ? <DataTable data={request.attachments} columns={columns} rowKey={(a) => a.id} exportName={L("مرفقات-الطلب", "request-attachments")} /> : <EmptyState title={L("لا توجد مرفقات", "No attachments")} hint={L("يمكن رفع ملفات الطلب من المعالج بعد حفظ المسودة.", "Request files can be uploaded from the wizard after saving a draft.")} />}</Section>
    <Section title={L("سجل الإصدارات", "Version history")} description={L("إصدارات فعلية من سجل الخادم. التغييرات الجوهرية قد تتطلب إعادة تأكيد عروض المزودين.", "Actual server version records. Material changes may require providers to reconfirm their offers.")}><ol className="space-y-3">{request.versions.slice().sort((a, b) => a.version - b.version).map((v) => <li key={v.version} className="flex flex-wrap items-start gap-3 rounded-lg border border-border p-3"><Tag tone="teal">{L("الإصدار", "Version")} <Num>v{v.version}</Num></Tag><div className="min-w-0 flex-1"><p className="whitespace-pre-line text-sm">{v.changeSummary || "—"}</p><p className="num mt-1 text-xs text-muted-foreground">{fmtDateTime(v.createdAt, locale)}</p></div>{v.isMaterial && <Tag tone="amber">{L("تغيير جوهري", "Material change")}</Tag>}</li>)}</ol></Section>
    <PrivacyNote>{L("العنوان الدقيق وبيانات اتصالك خاصة. لا تُنشر في صفحات الوصول أو التنبيهات العامة للمزودين.", "Your exact address and contact details are private and are not published on opportunity pages or provider notifications.")}</PrivacyNote>
  </div>;
}
function RequestItemsTableWithAwards({ items }: { items: RequestFull["items"] }) {
  const { L } = useI18n();
  return <RequestItemsTable items={items} showAwarded={items.some((i) => i.awardedQuantity !== "0" && i.awardedQuantity !== "0.0000")} />;
}

export function RevealIdentities({ requestId, awards }: { requestId: string; awards?: Award[] }) {
  const buyerBase = useBuyerBase();
  const { t, L, locale } = useI18n();
  const [pdfPending, setPdfPending] = useState<string | null>(null);
  const contracts = (awards ?? []).filter((a) => a.contract);
  if (!contracts.length) return null;
  return <Section title={L("تم كشف الهويات بعد الترسية", "Identities revealed after award")} description={L("يُعرض الطرف الفائز المرتبط باتفاق هذا الطلب فقط، لا بيانات المنافسين الآخرين.", "Only the winning party linked to this request's agreement is shown, not other competitors' details.")}><div className="divide-y divide-border">{contracts.map((award) => {
    const contract = award.contract!;
    const provider = (contract.snapshot as { provider?: { displayName?: string; legalName?: string | null } } | null)?.provider;
    if (!provider?.displayName) return null;
    return <div key={contract.id} className="space-y-3 py-4 first:pt-0 last:pb-0"><div className="flex flex-wrap items-center gap-2"><Tag tone="green"><ShieldCheck className="size-3.5" aria-hidden />{L("الطرف الفائز", "Winning party")}</Tag><p className="font-semibold">{provider.displayName}</p>{provider.legalName && <span className="text-sm text-muted-foreground">{provider.legalName}</span>}</div><div className="flex flex-wrap items-center gap-3 text-sm"><span className="num">{contract.contractNo}</span><StatusBadge kind="contract" status={contract.status} /><Money value={award.amount} currency={award.currency} /><span className="num text-xs text-muted-foreground">{fmtDate(award.createdAt, locale)}</span></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" asChild><Link href={`${buyerBase}/contracts/${contract.id}`}>{L("الاتفاق / أمر الشراء", "Agreement / purchase order")}</Link></Button>{award.project && <Button variant="outline" size="sm" asChild><Link href={`${buyerBase}/projects/${award.project.id}`}>{L("المشروع", "Project")}</Link></Button>}<Button variant="outline" size="sm" disabled={pdfPending === award.quotationId} onClick={async () => { setPdfPending(award.quotationId); try { await openPdf(pdfUrl("quotation", award.quotationId, locale)); } finally { setPdfPending(null); } }}>{pdfPending === award.quotationId ? <Spinner /> : <FileText className="size-4" aria-hidden />}{L("العرض المعتمد PDF", "Awarded offer PDF")}</Button></div></div>;
  })}</div><Note className="mt-4" tone="legal">{L("الاتفاق مستند مسودة يحتاج مراجعة قانونية. لا توجد توقيعات إلكترونية معتمدة أو مدفوعات مفعّلة؛ لا تشارك أسرار العروض غير الفائزة.", "The agreement is a draft requiring legal review. No approved e-signatures or payments are enabled; do not share losing offers' confidential details.")}</Note></Section>;
}

export function TimelinePanel({ request, awards, approvals }: { request: RequestFull; awards?: Award[]; approvals?: Approval[] }) {
  const { L, locale } = useI18n();
  type Event = { at: Date; title: string; detail?: string; tone?: "teal" | "amber" | "blue" };
  const events: Event[] = [];
  const add = (at: Date | string | null | undefined, title: string, detail?: string, tone?: Event["tone"]) => { if (at && !Number.isNaN(new Date(at).getTime())) events.push({ at: new Date(at), title, detail, tone }); };
  add(request.createdAt, L("إنشاء الطلب / حفظ المسودة", "Request created / draft saved"));
  add(request.publishedAt, L("نُشر الطلب أو أُعيد فتحه", "Request published or reopened"), undefined, "teal");
  for (const version of request.versions) add(version.createdAt, `${L("إصدار الطلب", "Request version")} v${version.version}`, version.changeSummary ?? undefined, version.isMaterial ? "amber" : "blue");
  add(request.closedAt, L("أُغلق تقديم العروض", "Offers closed"));
  if (request.auction) { add(request.auction.startAt, L("موعد بدء المزاد وفق قواعد الطلب", "Scheduled auction start under request rules")); add(request.auction.endAt, L("نهاية المزاد وفق قواعد الطلب — لا ترسية تلقائية", "Auction end under request rules — no automatic award")); }
  for (const award of awards ?? []) add(award.createdAt, L("الترسية وقبول العرض", "Offer accepted and awarded"), award.awardNo, "teal");
  for (const approval of approvals ?? []) { add(approval.createdAt, L("أُرسل الطلب لموافقة الشركة", "Request submitted for organization approval"), `${L("الخطوة الحالية", "Current step")} ${approval.currentStep}`, "amber"); add(approval.decidedAt, approval.status === "rejected" ? L("رُفضت الموافقة", "Approval rejected") : L("اكتملت الموافقة", "Approval completed"), approval.note ?? undefined); }
  if (request.cancelledReason) add(request.updatedAt, L("إلغاء الطلب", "Request cancelled"), request.cancelledReason, "amber");
  events.sort((a, b) => a.at.getTime() - b.at.getTime());
  if (!events.length) return <EmptyState title={L("لا توجد أحداث مسجلة بعد", "No recorded events yet")} hint={L("تظهر هنا بيانات الإنشاء والنشر والإصدارات والمواعيد والترسية من الخادم فقط.", "Creation, publication, versions, timing and award records from the server appear here.")} />;
  return <Section title={L("الخط الزمني الحقيقي", "Real event timeline")} description={L("أحداث مستندة إلى بيانات الطلب والإصدارات والمزاد والترسيات والموافقات. المواعيد المستقبلية موسومة كمواعيد مخططة، وليست أحداث تنفيذ.", "Events from request, version, auction, award and approval data. Future dates are scheduled milestones, not execution events.")}><ol className="relative space-y-6 border-s border-border ps-6">{events.map((event, index) => <li key={`${event.at.toISOString()}-${index}`} className="relative"><span className="absolute -start-[31px] top-1 grid size-3 place-items-center rounded-full border-2 border-background bg-teal ring-4 ring-background" aria-hidden /><div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold">{event.title}</h3>{event.at.getTime() > Date.now() && <Tag tone="blue">{L("موعد مخطط", "Scheduled")}</Tag>}</div><p className="num mt-1 text-xs text-muted-foreground">{fmtDateTime(event.at, locale)}</p>{event.detail && <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{event.detail}</p>}</li>)}</ol><Note className="mt-5">{L("لا يعرض هذا القسم أحداثاً افتراضية. سجل القرارات والتدقيق الكامل متاح حسب صلاحيات حسابك، ولا يكشف معلومات العروض غير المصرح بها.", "This section contains no invented events. Full decision and audit records are available under your account permissions without revealing unauthorized offer information.")}</Note></Section>;
}

type PolicyStep = { step: number; orgRole: string; userId?: number; slaHours?: number };
function roleLabel(role: string, L: (ar: string, en: string) => string) {
  const labels: Record<string, [string, string]> = { owner: ["مالك الشركة", "Organization owner"], manager: ["مدير", "Manager"], procurement: ["مشتريات", "Procurement"], finance: ["مالية", "Finance"], approver: ["معتمد", "Approver"], employee: ["موظف", "Employee"], reader: ["قارئ", "Reader"], project_manager: ["مدير مشروع", "Project manager"] };
  return L(...(labels[role] ?? [role, role]));
}
export function ApprovalsPanel({ request, me }: { request: RequestFull; me?: { id: number; memberships: Array<{ orgId: string; role: string }> } }) {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const approvals = trpc.org.myApprovals.useQuery(undefined);
  const orgId = request.buyerOrgId ?? "";
  const membership = me?.memberships.find((m) => m.orgId === orgId);
  const policyQuery = trpc.org.approvalPolicies.useQuery({ orgId }, { enabled: !!orgId && !!membership });
  const members = trpc.org.members.useQuery({ orgId }, { enabled: !!orgId && !!membership });
  const [approval, setApproval] = useState<Approval | null>(null);
  const [decision, setDecision] = useState<"approved" | "rejected">("approved");
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState("");
  const decide = trpc.request.decideApproval.useMutation({ onSuccess: (result) => { setApproval(null); setComment(""); setCommentError(""); void utils.request.get.invalidate({ id: request.id }); void utils.org.myApprovals.invalidate(); void utils.quote.compare.invalidate({ requestId: request.id }); toast.success(result.status === "approved" ? L("اكتملت الموافقة ونُشر الطلب.", "Approval complete; request published.") : result.status === "rejected" ? L("رُفض الطلب وأعيد إلى المسودة.", "Request rejected and returned to draft.") : L("سُجلت موافقتك وأُرسل الطلب للخطوة التالية.", "Your approval is recorded; request sent to the next step.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const scoped = (approvals.data ?? []).filter((a) => a.entityType === "service_request" && a.entityId === request.id);
  const pending = scoped.find((a) => a.status === "pending");
  const policy = policyQuery.data?.find((p) => pending?.policyId ? p.id === pending.policyId : p.entityType === "service_request" && p.isActive && (!p.minAmount || Number(request.budget ?? 0) >= Number(p.minAmount)) && (!p.maxAmount || Number(request.budget ?? 0) <= Number(p.maxAmount)));
  const steps = ((policy?.steps ?? []) as PolicyStep[]).slice().sort((a, b) => a.step - b.step);
  const current = steps[(pending?.currentStep ?? 1) - 1];
  const selfBlocked = !!policy?.preventSelfApproval && pending?.requestedByUserId === me?.id;
  const stepAllowed = current ? (current.userId ? current.userId === me?.id : current.orgRole === membership?.role || membership?.role === "owner" || (current.orgRole === "approver" && ["manager", "owner"].includes(membership?.role ?? ""))) : ["owner", "manager"].includes(membership?.role ?? "");
  const canApprove = !!pending && !!membership && ["owner", "manager", "procurement", "finance", "approver"].includes(membership.role) && stepAllowed && !selfBlocked;
  function openDecision(value: "approved" | "rejected", entry: Approval) { setApproval(entry); setDecision(value); setComment(""); setCommentError(""); }
  return <div className="space-y-6"><Section title={L("الموافقة الداخلية على الطلب", "Internal request approval")} description={L("تستند هذه الشاشة إلى الموافقات المعلقة وسياسات الشركة. لا تُفترض موافقة ولا يُنشر الطلب قبل اكتمال الخطوات.", "This screen uses pending approvals and organization policies. No approval is assumed and publication waits for all required steps.")}>{!orgId ? <Note>{L("هذا طلب فردي دون شركة، ولا توجد موافقة داخلية مرتبطة به.", "This is an individual request without an organization, so no internal approval applies.")}</Note> : approvals.isLoading || policyQuery.isLoading ? <SkeletonRows rows={4} /> : approvals.error || policyQuery.error ? <ErrorState error={approvals.error ?? policyQuery.error} onRetry={() => { void approvals.refetch(); void policyQuery.refetch(); }} /> : !pending ? <EmptyState title={request.status === "draft" ? L("الطلب مسودة", "The request is a draft") : L("لا موافقة معلقة في صندوقك لهذا الطلب", "No pending approval in your inbox for this request")} hint={request.status === "pending_approval" ? L("قد تكون الموافقة مسندة إلى عضو آخر أو خطوة أخرى. يمكنك متابعة سياسة الشركة وصندوق الاعتمادات المشترك.", "Approval may be assigned to another member or step. Review the organization policy and shared approvals inbox.") : L("لا تظهر هنا إلا الموافقات المعلقة من الخادم. الموافقة ليست مطلوبة ما لم تنطبق سياسة الشركة.", "Only pending server approvals are shown here. Approval is required only when an organization policy applies.")} /> : <div className="space-y-4"><div className="flex flex-wrap items-center gap-2"><StatusBadge kind="request" status={request.status} /><Tag tone="amber">{L("بانتظار الموافقة", "Awaiting approval")}</Tag>{policy && <Tag>{locale === "ar" ? policy.name : L("سياسة الموافقة", "Approval policy")}</Tag>}</div><Note>{L("هذا الطلب معلّق لموافقة شركتك. يُنشر بعد اكتمال الموافقة، وليس عند إرسال الطلب فقط.", "This request is awaiting your organization's approval. It publishes after approval, not merely on submission.")}</Note>{policy && <div className="space-y-3"><h3 className="text-sm font-semibold">{L("خطوات الموافقة وسجلها", "Approval steps and record")}</h3><ol className="space-y-3">{steps.map((step) => { const member = members.data?.find((m) => m.userId === step.userId); const active = step.step === pending.currentStep; return <li key={step.step} className={`rounded-lg border p-3 ${active ? "border-teal bg-teal/5" : "border-border"}`}><div className="flex flex-wrap items-center gap-2"><Tag tone={active ? "teal" : "neutral"}>{L("الخطوة", "Step")} <Num>{step.step}</Num></Tag><span className="text-sm font-medium">{roleLabel(step.orgRole, L)}</span>{active && <Tag tone="amber">{L("حالياً", "Current")}</Tag>}</div><p className="mt-1 text-xs text-muted-foreground">{step.userId ? member?.name ?? L("معتمد محدد ضمن الشركة", "Specific organization approver") : L("أي عضو بدور المعتمد المسموح", "An eligible member with this role")}{step.slaHours && <> · <Num>{step.slaHours}</Num> {L("ساعة هدف للمعالجة", "hours target")}</>}</p>{active && !canApprove && <p className="mt-2 text-xs text-muted-foreground">{selfBlocked ? L("لا يمكنك اعتماد طلبك وفق سياسة منع اعتماد الطلبات الذاتية.", "You cannot approve your own request under the self-approval policy.") : L("هذه الخطوة مسندة إلى معتمد أو دور آخر. لا تستطيع اتخاذ القرار هنا.", "This step is assigned to another approver or role. You cannot decide here.")}</p>}</li>; })}</ol><div className="flex flex-wrap gap-2"><Button disabled={!canApprove || decide.isPending} title={!canApprove ? selfBlocked ? L("سياسة منع الاعتماد الذاتي تمنع هذا القرار.", "The self-approval policy blocks this decision.") : L("هذه الخطوة ليست مسندة لدورك.", "This step is not assigned to your role.") : undefined} onClick={() => openDecision("approved", pending)}><Check className="size-4" aria-hidden />{t("a.approve")}</Button><Button variant="destructive" disabled={!canApprove || decide.isPending} title={!canApprove ? L("لا تملك صلاحية اعتماد هذه الخطوة.", "You cannot approve this step.") : undefined} onClick={() => openDecision("rejected", pending)}><X className="size-4" aria-hidden />{t("a.reject")}</Button></div></div>}{!policy && <Note tone="warn">{L("تعذر تحديد سياسة الخطوات بدقة. يبقى الخادم صاحب القرار عند الاعتماد، ويمكنك مراجعة صندوق الشركة.", "The detailed policy steps could not be resolved. The server remains authoritative on decision, and the company approvals inbox can be reviewed.")}</Note>}</div>}</Section>{orgId && membership && <Button variant="outline" asChild><Link href="/company/approvals">{L("فتح صندوق موافقات الشركة", "Open organization approvals inbox")}</Link></Button>}<Note tone="legal">{L("يتاح هنا سجل الموافقة المعلقة فقط من واجهة الخادم. سجل القرارات التاريخية الكامل غير متاح عبر واجهة عامة؛ يلزم سجل موافقات مرتبط بالطلب لعرض التعليقات والقرارات السابقة.", "Only the pending approval record is available through the server's API here. Full historical decision records are not exposed by a public endpoint; request-linked approval history is needed to display previous comments and decisions.")}</Note>
    <ConfirmDialog open={!!approval} onOpenChange={(open) => { if (!open && !decide.isPending) setApproval(null); }} pending={decide.isPending} destructive={decision === "rejected"} title={decision === "approved" ? L("اعتماد الطلب؟", "Approve request?") : L("رفض الطلب؟", "Reject request?")} description={decision === "approved" ? L("تُسجل موافقتك. قد ينتقل الطلب إلى خطوة معتمدة أخرى أو يُنشر بعد اكتمال الخطوات.", "Your approval is recorded. The request may move to another approver or publish after all steps.") : L("يُرفض الطلب ويعود إلى المسودة. أدخل سبب الرفض ليصل إلى مقدم الطلب.", "The request is rejected and returns to draft. Add a reason for the requester.")} confirmLabel={decision === "approved" ? t("a.approve") : t("a.reject")} onConfirm={() => { if (!approval) return; if (decision === "rejected" && !comment.trim()) { setCommentError(L("سبب الرفض مطلوب.", "A rejection reason is required.")); return; } decide.mutate({ approvalRequestId: approval.id, decision, comment: comment.trim() || undefined }); }} confirmDisabled={decide.isPending}><Field label={L("تعليق", "Comment")} required={decision === "rejected"} error={commentError} hint={L("حتى 500 حرف. لا تضع بيانات مزودين أو أسرار عروض قبل الترسية.", "Up to 500 characters. Do not include provider data or offer secrets before award.")}><Textarea value={comment} onChange={(e) => { setComment(e.target.value); setCommentError(""); }} maxLength={500} rows={4} disabled={decide.isPending} /></Field></ConfirmDialog>
  </div>;
}
