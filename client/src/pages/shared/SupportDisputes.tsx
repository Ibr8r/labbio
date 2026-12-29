import { useAccountKey } from "@/components/app/HeaderMenus";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { Scale, Plus, MessageSquare, ShieldCheck, FileText, ExternalLink, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/app/DataTable";
import { PageHeader, Section, KV, StatusBadge, Num, Note, PrivacyNote, EmptyState, ErrorState, PageSkeleton, SkeletonRows, Spinner, Field, SimpleSelect, Tag, ConfirmDialog, FileUploader } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime, errMsg } from "@/lib/format";
import { fileUrl, type UploadedFile } from "@/lib/upload";
import { BackLink, BackLinks, ListPager, QueryErrorRetry, StatusFilter, usePageState, useScopeBase, type Outputs, type DisputeData, type TicketData } from "./common";
import { MessageThread } from "./Messaging";

type DisputeRow = Outputs["dispute"]["list"]["items"][number];
type TicketRow = Outputs["support"]["mine"]["items"][number];
function useCaseLabels() {
  const { t, L } = useI18n();
  return {
    reason: (r: string) => ({ non_delivery: L("عدم التسليم", "Non-delivery"), quality: L("جودة العمل", "Quality"), scope_dispute: L("خلاف على النطاق", "Scope dispute"), late: L("تأخر التنفيذ", "Late execution"), payment: L("دفع", "Payment"), other: L("سبب آخر", "Other") }[r] ?? L("نوع النزاع", "Dispute")),
    priority: (p: string) => ({ low: L("منخفضة", "Low"), normal: L("عادية", "Normal"), high: L("عالية", "High"), urgent: L("حرجة", "Urgent") }[p] ?? L("عادية", "Normal")),
    category: (c: string | null) => c ? ({ payment: L("الدفع والفواتير", "Payments & invoices"), project: L("مشروع", "Project"), privacy: L("الخصوصية", "Privacy"), account_deletion: L("حذف الحساب", "Account deletion"), technical: L("مشكلة تقنية", "Technical issue"), other: L("موضوع آخر", "Other") }[c] ?? L("أخرى", "Other")) : L("غير مصنّفة", "Uncategorized"),
    ticketStatus: (s: string) => t(`st.ticket.${s}`),
  };
}

function DisputeContext({ id }: { id: string }) {
  const { L } = useI18n();
  const base = useScopeBase();
  const q = trpc.dispute.get.useQuery({ id });
  if (q.isLoading) return <SkeletonRows rows={1} />;
  if (q.error) return <div><p className="text-xs text-destructive">{L("تعذر تحميل السياق", "Could not load context")}</p><Button size="sm" variant="link" onClick={() => void q.refetch()}>{L("إعادة المحاولة", "Retry")}</Button></div>;
  const d = q.data;
  if (!d) return "—";
  return <div className="space-y-1 text-sm"><p className="text-xs text-muted-foreground">{L("فتح: ", "Opened: ")}{d.side === "opener" ? L("أنت", "You") : L("الطرف الآخر", "Other party")} · {L("ضد: ", "Against: ")}{d.side === "respondent" ? L("أنت", "You") : L("الطرف الآخر", "Other party")}</p>{d.projectId && <Link href={`${base}/projects/${d.projectId}`} className="block text-teal">{L("عرض المشروع", "View project")}</Link>}{d.requestId && <Link href={`${base}/requests/${d.requestId}`} className="block text-teal">{L("عرض الطلب", "View request")}</Link>}{d.contractId && <Link href={`${base}/contracts/${d.contractId}`} className="block text-teal">{L("عرض العقد", "View contract")}</Link>}</div>;
}

function DisputeOpenDialog({ projectId, onClose }: { projectId?: string; onClose: () => void }) {
  const { t, L } = useI18n();
  const labels = useCaseLabels();
  const base = useScopeBase();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const projectSide = base === "/provider" || base === "/supplier" ? "provider" : "buyer";
  const account = useAccountKey();
  const projects = trpc.project.list.useQuery({ page: 1, pageSize: 100, side: projectSide, account }, { enabled: !projectId && Boolean(account), retry: 1 });
  const [selectedProjectId, setSelectedProjectId] = useState(projectId ?? "");
  const [reason, setReason] = useState("non_delivery");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const m = trpc.dispute.open.useMutation({ onSuccess: r => { toast.success(L("فُتح النزاع للمراجعة","Dispute opened for review")); void utils.dispute.invalidate(); void utils.project.invalidate(); onClose(); nav(`${base}/disputes/${r.id}`); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const chosenProjectId = projectId ?? selectedProjectId;
  const projectOptions = (projects.data?.items ?? []).map(p => ({ value: p.id, label: `${p.projectNo}${p.requestNo ? ` · ${p.requestNo}` : ""}` }));
  const projectLoading = !projectId && projects.isLoading;
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) onClose(); }} title={t("d.open")} pending={m.isPending} confirmLabel={t("a.confirm")} confirmDisabled={!chosenProjectId || projectLoading || description.trim().length < 10} onConfirm={() => { if (!chosenProjectId) return setError(L("اختر مشروعاً مرتبطاً بالنزاع.", "Choose the project related to this dispute.")); if (description.trim().length < 10) return setError(L("اكتب وصفاً من 10 أحرف على الأقل.","Enter a description of at least 10 characters.")); m.mutate({ projectId: chosenProjectId, reason: reason as "non_delivery" | "quality" | "scope_dispute" | "late" | "payment" | "other", description: description.trim() }); }}>
    {!projectId && <Field label={L("المشروع المرتبط", "Related project")} required htmlFor="dispute-open-project" hint={L("لا يمكن فتح نزاع بلا مشروع أو طلب مرتبط.", "A dispute must be linked to a project or request.")}><SimpleSelect id="dispute-open-project" value={selectedProjectId} onChange={setSelectedProjectId} disabled={projectLoading || m.isPending} placeholder={projectLoading ? L("جارٍ تحميل المشاريع…", "Loading projects…") : projectOptions.length ? L("اختر مشروعاً", "Choose a project") : L("لا توجد مشاريع متاحة", "No projects available")} options={projectOptions} /></Field>}
    {projectOptions.length === 0 && !projectLoading && !projectId && <Note tone="info">{L("لا توجد مشاريع متاحة لفتح نزاع منها. افتح النزاع من صفحة المشروع بعد الترسية.", "No eligible projects are available. Open a dispute from a project page after award.")}</Note>}
    <Field label={t("d.reason")} htmlFor="dispute-open-reason"><SimpleSelect id="dispute-open-reason" value={reason} onChange={setReason} options={["non_delivery", "quality", "scope_dispute", "late", "payment", "other"].map(v => ({ value: v, label: labels.reason(v) }))} /></Field><Field label={t("d.description")} required htmlFor="dispute-open-description"><Textarea id="dispute-open-description" value={description} maxLength={4000} onChange={e => setDescription(e.target.value)} disabled={m.isPending} /></Field><Note tone="warn">{L("تراجع لبيبد النزاع؛ لا تفترض صدور حكم أو استرداد مالي تلقائي. الأدلة خاصة بالأطراف وفريق الدعم.","LabiBid reviews disputes. Do not assume an automatic ruling or refund. Evidence is private to the parties and staff.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

export function DisputesList() {
  const { t, L, locale } = useI18n();
  const base = useScopeBase();
  const [, nav] = useLocation();
  const { page, pageSize, setPage } = usePageState();
  const [status, setStatus] = useState("");
  const [openProject] = useState(() => new URLSearchParams(window.location.search).get("project") ?? undefined);
  const [openDialog, setOpenDialog] = useState(!!openProject);
  const account = useAccountKey();
  const q = trpc.dispute.list.useQuery({ page, pageSize, status: status || undefined, mine: true, account }, { retry: 1, enabled: Boolean(account) });
  const qError = q.data ? (q.error as Error | null) : null;
  const labels = useCaseLabels();
  const columns: Column<DisputeRow>[] = [
    { key: "number", header: L("النزاع","Dispute"), cell: r => <span className="font-semibold text-teal" dir="ltr">{r.disputeNo}</span>, searchValue: r => r.disputeNo, sortValue: r => r.disputeNo },
    { key: "type", header: t("d.reason"), cell: r => labels.reason(r.reason), searchValue: r => labels.reason(r.reason), sortValue: r => r.reason },
    { key: "subject", header: t("d.description"), cell: r => <p className="line-clamp-2 max-w-sm text-sm">{r.description}</p>, searchValue: r => r.description },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="dispute" status={r.status} />, searchValue: r => t(`st.dispute.${r.status}`), sortValue: r => r.status },
    { key: "context", header: L("الطرفان والطلب","Parties & request"), cell: r => <DisputeContext id={r.id} /> },
    { key: "created", header: L("فُتح في","Opened"), cell: r => fmtDateTime(r.createdAt, locale), sortValue: r => r.createdAt.getTime(), hideOnMobile: true },
  ];
  return <div className="space-y-5"><PageHeader title={t("nav.disputes")} subtitle={L("سجل نزاعات يفحصها فريق لبيبد. لا تُعرض أدلة أو تفاصيل اتصال للطرف غير المشارك.","Disputes reviewed by LabiBid staff. Evidence and private contact details are not exposed to unrelated parties.")} actions={<Button onClick={() => setOpenDialog(true)}><Plus className="size-4" />{t("d.open")}</Button>} /><Note tone="warn">{L("يراجع فريق لبيبد البلاغ والنزاع، لكن لبيبد تسهّل التواصل ولا تحكم نزاعاً قضائياً ولا تحتفظ بالأموال. أي دفع أو استرداد ينفّذ بين الطرفين خارج المنصة.","LabiBid staff facilitate review; LabiBid does not arbitrate as a court and holds no funds. Any payment or refund takes place between the parties off-platform.")}</Note><StatusFilter value={status} onChange={v => { setStatus(v); setPage(1); }} options={["open", "under_review", "awaiting_response", "resolved_buyer", "resolved_provider", "resolved_split", "cancelled", "escalated"].map(v => ({ value: v, label: t(`st.dispute.${v}`) }))} />{q.isLoading ? <PageSkeleton /> : q.error && !q.data ? <ErrorState error={qError} onRetry={() => void q.refetch()} /> : <>{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}<DataTable data={q.data?.items} columns={columns} rowKey={r => r.id} isLoading={q.isLoading} error={q.data ? undefined : q.error} onRetry={() => void q.refetch()} onRowClick={r => nav(`${base}/disputes/${r.id}`)} exportName="labibid-disputes" pageSizeOptions={[25]} initialPageSize={25} empty={L("لا نزاعات مسجلة في هذا النطاق.","No disputes recorded for this scope.")} /><ListPager page={page} pageSize={pageSize} total={q.data?.total ?? 0} onPage={setPage} pending={q.isFetching} /></>}{openDialog && <DisputeOpenDialog projectId={openProject} onClose={() => setOpenDialog(false)} />}</div>;
}

function DisputeRespondDialog({ id, onClose, onOpened }: { id: string; onClose: () => void; onOpened: (id: string) => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const open = trpc.messaging.open.useMutation();
  const m = trpc.dispute.respond.useMutation({ onSuccess: async () => { try { const c = await open.mutateAsync({ disputeId: id }); onOpened(c.id); toast.success(L("أُرسل ردك إلى محادثة النزاع","Your response was sent to the dispute conversation")); void utils.dispute.invalidate(); void utils.project.invalidate(); void utils.messaging.invalidate(); onClose(); } catch (e) { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending && !open.isPending) onClose(); }} title={L("الرد على النزاع","Respond to dispute")} pending={m.isPending || open.isPending} confirmDisabled={message.trim().length < 5} confirmLabel={t("a.submit")} onConfirm={() => { if (message.trim().length < 5) return setError(L("اكتب رداً من 5 أحرف على الأقل.","Enter a response of at least 5 characters.")); m.mutate({ disputeId: id, message: message.trim() }); }}><Field label={L("ردك","Your response")} required htmlFor="dispute-response"><Textarea id="dispute-response" value={message} maxLength={4000} onChange={e => setMessage(e.target.value)} disabled={m.isPending || open.isPending} /></Field>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

export function DisputeDetail({ id }: { id: string }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase();
  const labels = useCaseLabels();
  const q = trpc.dispute.get.useQuery({ id });
  const qError = q.data ? (q.error as Error | null) : null;
  const conversations = trpc.messaging.list.useQuery({ page: 1, pageSize: 100 }, { retry: 1 });
  const [openedConversation, setOpenedConversation] = useState<string | null>(null);
  const [respondOpen, setRespondOpen] = useState(false);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [uploadNote, setUploadNote] = useState("");
  const utils = trpc.useUtils();
  const open = trpc.messaging.open.useMutation({ onSuccess: r => setOpenedConversation(r.id), onError: e => toast.error(errMsg(e, t)) });
  const conversationId = openedConversation ?? conversations.data?.items.find(c => c.type === "dispute" && c.subject === `dispute:${id}`)?.id;
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <EmptyState title={t("e.notFoundTitle")} hint={t("e.notFound")} />;
  const d = q.data;
  const closed = ["cancelled", "resolved_buyer", "resolved_provider", "resolved_split"].includes(d.status);
  const stage = ["open", "under_review", "awaiting_response"].indexOf(d.status);
  return <div className="space-y-5"><PageHeader back={<BackLinks base={base} list={{ href: `${base}/disputes`, label: t("nav.disputes") }} project={d.projectId ? { id: d.projectId } : null} />} title={d.disputeNo} subtitle={labels.reason(d.reason)} badge={<StatusBadge kind="dispute" status={d.status} />} actions={<><Button disabled={closed || respondOpen} title={closed ? L("النزاع مغلق ولا يمكن إرسال رد.","This dispute is closed and cannot receive responses.") : undefined} onClick={() => setRespondOpen(true)}><MessageSquare className="size-4" />{t("d.respond")}</Button><Button asChild variant="outline"><Link href={`${base}/support${d.requestId ? `?request=${d.requestId}` : ""}`}>{t("nav.support")}</Link></Button></>} />{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}<Section title={L("ملخص النزاع","Dispute summary")}><KV items={[{ k: L("النوع","Type"), v: labels.reason(d.reason) }, { k: L("دورك","Your role"), v: d.side === "opener" ? L("فاعل النزاع","Opened the dispute") : d.side === "respondent" ? L("الطرف الآخر","Respondent") : L("فريق لبيبد","LabiBid staff") }, { k: L("تاريخ الفتح","Opened at"), v: fmtDateTime(d.createdAt, locale) }, { k: L("موعد الرد","Response due"), v: fmtDateTime(d.dueAt, locale) }, { k: L("المشروع","Project"), v: d.projectId ? <Link className="text-teal" href={`${base}/projects/${d.projectId}`}>{L("عرض المشروع","View project")}</Link> : "—" }, { k: L("الطلب","Request"), v: d.requestId ? <Link className="text-teal" href={`${base}/requests/${d.requestId}`}>{L("عرض الطلب","View request")}</Link> : "—" }, { k: L("العقد","Contract"), v: d.contractId ? <Link className="text-teal" href={`${base}/contracts/${d.contractId}`}>{L("عرض العقد","View contract")}</Link> : "—" }]} /><p className="mt-4 whitespace-pre-wrap text-sm">{d.description}</p></Section>
    <Section title={L("مسار المراجعة","Review timeline")}><ol className="flex flex-wrap gap-3">{["open", "under_review", "awaiting_response", "resolved_buyer"].map((s, i) => <li key={s} className="flex flex-1 items-center gap-2 text-sm"><span className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold ${closed && i === 3 ? "bg-teal text-white" : i <= stage ? "bg-navy text-white dark:bg-white dark:text-navy" : "border border-border text-muted-foreground"}`}><Num>{i + 1}</Num></span><span>{i === 3 ? L("نتيجة المراجعة","Review outcome") : t(`st.dispute.${s}`)}</span></li>)}</ol><div className="mt-4">{closed && <Tag tone="green">{t(`st.dispute.${d.status}`)} · {fmtDateTime(d.resolvedAt, locale)}</Tag>}{["cancelled", "escalated"].includes(d.status) && <Tag tone="red">{t(`st.dispute.${d.status}`)}</Tag>}<p className="mt-2 text-xs text-muted-foreground">{L("لا يعيد سجل النزاع توقيتات المراحل الوسيطة؛ لا نفترض انتقالات لم تسجلها الواجهة.","The dispute API does not return timestamps for intermediate stages. No untracked transition is inferred.")}</p></div></Section>
    <Note tone="legal" title={L("مراجعة تسهيلية لدى لبيبد","Facilitated review by LabiBid")}>{L("لبيبد تسهّل مراجعة النزاع ولا تتحكّم كجهة قضائية. قرار الموظف مسجل في المنصة؛ لا تنفّذ المنصة دفعاً أو استرداداً مالياً تلقائياً.","LabiBid facilitates the review and does not arbitrate as a judicial body. Staff outcomes are recorded in the platform; it does not automatically make payments or refunds.")}</Note>
    <Section title={t("d.evidence")} description={L("أدلة خاصة بالأطراف وفريق لبيبد فقط. ارفعها قبل الرد أو بعده.","Evidence is private to the parties and LabiBid staff. Upload before or after responding.")}>{closed && <Note tone="warn">{L("النزاع مغلق؛ لا ترفع أدلة جديدة.","This dispute is closed; new evidence cannot be added.")}</Note>}<Field label={L("ملاحظة الدليل","Evidence note")} htmlFor="evidence-note"><Input id="evidence-note" value={uploadNote} maxLength={400} onChange={e => setUploadNote(e.target.value)} disabled={closed} /></Field><div className="mt-3">{!closed && <FileUploader context="dispute" disputeId={id} value={files} onChange={setFiles} note={uploadNote.trim() || undefined} label={L("رفع دليل (يُحفظ فوراً)","Upload evidence (saved immediately)")} hint={L("PDF، صور، مستندات Office أو نص · 10 MB كحد أقصى · تخزين خاص","PDF, images, Office documents or text · 10 MB max · private storage")} />}</div>{files.length > 0 && <div className="mt-3 space-y-2"><p className="text-xs font-medium">{L("روابط الملفات المرفوعة في هذه الجلسة","Files uploaded during this session")}</p>{files.map(f => <a key={f.id} href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded border border-border p-2 text-sm text-teal"><FileText className="size-4" />{f.name}</a>)}</div>}<div className="mt-4 space-y-3"><DataTable data={d.evidence} columns={[{ key: "file", header: L("الدليل","Evidence"), cell: r => <span className="flex items-center gap-2"><FileText className="size-4 text-muted-foreground" />{r.displayName}</span>, searchValue: r => r.displayName }, { key: "type", header: L("نوع الملف","File type"), cell: r => <span className="text-xs text-muted-foreground">{r.mime}</span>, hideOnMobile: true }, { key: "note", header: L("ملاحظة","Note"), cell: r => r.note ?? "—", searchValue: r => r.note ?? "" }, { key: "uploaded", header: L("رُفع بواسطة","Uploaded by"), cell: r => <Num>{r.uploadedByUserId}</Num>, hideOnMobile: true }, { key: "date", header: t("a.date"), cell: r => fmtDateTime(r.createdAt, locale), sortValue: r => r.createdAt.getTime() }]} rowKey={r => r.id} empty={L("لا أدلة مرفقة بعد.","No evidence uploaded yet.")} /></div><Note tone="warn" className="mt-3">{L("لا يتوفر تنزيل مباشر للأدلة المحفوظة حالياً لأن معرّف الدليل غير مرتبط بمعرّف التنزيل. ملفات هذه الجلسة متاحة بالروابط أعلاه.","Direct downloads of stored evidence are unavailable because evidence identifiers are not linked to download identifiers. Files uploaded during this session are available through the links above.")}</Note></Section>
    <Section title={L("محادثة النزاع","Dispute conversation")} actions={!conversationId && <Button variant="outline" disabled={open.isPending} onClick={() => open.mutate({ disputeId: id })}>{open.isPending && <Spinner />}{L("فتح محادثة موجودة أو إنشاء محادثة للمتابعة","Open an existing conversation or create one")}</Button>}><Note tone="info">{L("إجراء الرد ينشئ أو يفتح محادثة النزاع. يتم البحث عن المحادثة في آخر 100 محادثة. قد لا تظهر المحادثات القديمة إلا بعد فتحها.","Responding opens or creates the dispute conversation. It is searched in the latest 100 conversations; older conversations may appear only after opening them.")}</Note><div className="mt-4">{conversationId ? <MessageThread conversationId={conversationId} readOnly /> : conversations.isLoading || open.isPending ? <SkeletonRows rows={3} /> : <EmptyState title={L("لم تُعثر على المحادثة في القائمة المحمّلة","No matching conversation in the loaded inbox")} hint={L("استخدم زر فتح المحادثة أو أرسل رداً باستخدام إجراء الرد.","Use Open conversation or submit a response.")} />}</div></Section>{closed && d.resolution && <Section title={L("قرار المراجعة","Review outcome")}><p className="whitespace-pre-wrap text-sm">{d.resolution}</p></Section>}
    {respondOpen && <DisputeRespondDialog id={id} onClose={() => setRespondOpen(false)} onOpened={cid => setOpenedConversation(cid)} />}
  </div>;
}

function MyRequestSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { L } = useI18n();
  const account = useAccountKey();
  const q = trpc.request.mine.useQuery({ page: 1, pageSize: 100, account }, { retry: 1, enabled: Boolean(account) });
  return <Field label={L("ربط تذكرة بطلب (اختياري)","Link a ticket to a request (optional)")} htmlFor="support-request" hint={L("الطلبات المتاحة من آخر 100 طلب/عضوية لديك. يمكن تركها دون ربط.","Requests from your latest 100 accessible requests/memberships. You can leave this unlinked.")}>{q.isLoading ? <SkeletonRows rows={2} /> : q.error ? <QueryErrorRetry error={q.error} retry={() => void q.refetch()} /> : <SimpleSelect id="support-request" value={value} onChange={onChange} options={[{ value: "", label: L("بدون طلب مرتبط","No linked request") }, ...(q.data?.items ?? []).map(r => ({ value: r.id, label: `${r.requestNo} · ${r.title}` }))]} />}</Field>;
}

function TicketCreateDialog({ requestId, onClose }: { requestId?: string; onClose: () => void }) {
  const { t, L } = useI18n();
  const base = useScopeBase();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("other");
  const [message, setMessage] = useState("");
  const [priority, setPriority] = useState("normal");
  const [linkedRequest, setLinkedRequest] = useState(requestId ?? "");
  const [error, setError] = useState("");
  const labels = useCaseLabels();
  const m = trpc.support.create.useMutation({ onSuccess: r => { toast.success(L("فُتحت تذكرة الدعم","Support ticket opened")); void utils.support.invalidate(); void utils.messaging.invalidate(); onClose(); nav(`${base}/support/${r.id}`); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) onClose(); }} title={L("تذكرة دعم جديدة","New support ticket")} pending={m.isPending} confirmLabel={t("a.submit")} confirmDisabled={subject.trim().length < 3 || message.trim().length < 10} onConfirm={() => { if (subject.trim().length < 3 || message.trim().length < 10) return setError(L("اكتب عنواناً من 3 أحرف ورسالة من 10 أحرف على الأقل.","Enter a subject of at least 3 characters and a message of at least 10 characters.")); m.mutate({ subject: subject.trim(), message: message.trim(), category, requestId: linkedRequest || undefined, priority: priority as "low" | "normal" | "high" | "urgent" }); }}><Field label={L("الموضوع","Subject")} required htmlFor="ticket-subject"><Input id="ticket-subject" value={subject} maxLength={300} onChange={e => setSubject(e.target.value)} disabled={m.isPending} /></Field><div className="grid gap-3 sm:grid-cols-2"><Field label={L("الفئة","Category")} htmlFor="ticket-category"><SimpleSelect id="ticket-category" value={category} onChange={setCategory} options={["payment", "project", "privacy", "technical", "other"].map(v => ({ value: v, label: labels.category(v) }))} disabled={m.isPending} /></Field><Field label={L("الأولوية","Priority")} htmlFor="ticket-priority"><SimpleSelect id="ticket-priority" value={priority} onChange={setPriority} options={["low", "normal", "high", "urgent"].map(v => ({ value: v, label: labels.priority(v) }))} disabled={m.isPending} /></Field></div><MyRequestSelect value={linkedRequest} onChange={setLinkedRequest} /><Field label={L("رسالتك","Your message")} required htmlFor="ticket-message"><Textarea id="ticket-message" value={message} maxLength={4000} onChange={e => setMessage(e.target.value)} disabled={m.isPending} /></Field><Note tone="info">{L("البريد والرسائل النصية والدفع ليست متاحة تلقائياً. تظهر التذكرة هنا للمتابعة، مع تنبيه داخلي لفريق الدعم.","Email, SMS and payment integrations are not configured. Follow the ticket here; LabiBid support receives an in-app notification.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

export function SupportList() {
  const { t, L, locale, sys } = useI18n();
  const base = useScopeBase();
  const [, nav] = useLocation();
  const { page, pageSize, setPage } = usePageState();
  const [status, setStatus] = useState("");
  const [requestId] = useState(() => new URLSearchParams(window.location.search).get("request") ?? undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const q = trpc.support.mine.useQuery({ page, pageSize, status: status || undefined }, { retry: 1 });
  const qError = q.data ? (q.error as Error | null) : null;
  const labels = useCaseLabels();
  const columns: Column<TicketRow>[] = [
    { key: "number", header: L("التذكرة","Ticket"), cell: r => <span className="font-semibold text-teal" dir="ltr">{r.ticketNo}</span>, searchValue: r => r.ticketNo, sortValue: r => r.ticketNo },
    { key: "subject", header: L("الموضوع","Subject"), cell: r => <span className="font-medium">{sys(r.subject)}</span>, searchValue: r => r.subject },
    { key: "category", header: L("الفئة","Category"), cell: r => labels.category(r.category), searchValue: r => labels.category(r.category), hideOnMobile: true },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="ticket" status={r.status} />, searchValue: r => labels.ticketStatus(r.status), sortValue: r => r.status },
    { key: "priority", header: L("الأولوية","Priority"), cell: r => <Tag tone={r.priority === "urgent" ? "red" : r.priority === "high" ? "amber" : "neutral"}>{labels.priority(r.priority)}</Tag>, searchValue: r => labels.priority(r.priority), sortValue: r => r.priority },
    { key: "updated", header: L("آخر تحديث","Updated"), cell: r => fmtDateTime(r.updatedAt, locale), sortValue: r => r.updatedAt.getTime() },
  ];
  return <div className="space-y-5"><PageHeader title={t("nav.support")} subtitle={L("تذاكر الدعم الخاصة بك ومتابعة ردود فريق لبيبد.","Your support tickets and responses from LabiBid staff.")} actions={<Button onClick={() => setCreateOpen(true)}><Plus className="size-4" />{L("تذكرة جديدة","New ticket")}</Button>} /><StatusFilter value={status} onChange={v => { setStatus(v); setPage(1); }} options={["open", "in_progress", "pending_user", "resolved", "closed"].map(v => ({ value: v, label: labels.ticketStatus(v) }))} />{q.isLoading ? <PageSkeleton /> : q.error && !q.data ? <ErrorState error={qError} onRetry={() => void q.refetch()} /> : <>{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}<DataTable data={q.data?.items} columns={columns} rowKey={r => r.id} isLoading={q.isLoading} error={q.data ? undefined : q.error} onRetry={() => void q.refetch()} onRowClick={r => nav(`${base}/support/${r.id}`)} exportName="labibid-support-tickets" pageSizeOptions={[25]} initialPageSize={25} empty={L("لا تذاكر دعم بعد. افتح تذكرة لمراسلة فريق لبيبد.","No support tickets yet. Open a ticket to contact LabiBid staff.")} /><ListPager page={page} pageSize={pageSize} total={q.data?.total ?? 0} onPage={setPage} pending={q.isFetching} /></>}{createOpen && <TicketCreateDialog requestId={requestId} onClose={() => setCreateOpen(false)} />}</div>;
}

function TicketReplyDialog({ id, conversationId, onClose, onOpened }: { id: string; conversationId?: string; onClose: () => void; onOpened: (id: string) => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const open = trpc.messaging.open.useMutation();
  const send = trpc.messaging.send.useMutation();
  const pending = open.isPending || send.isPending;
  return <ConfirmDialog open onOpenChange={v => { if (!v && !pending) onClose(); }} title={L("الرد على التذكرة","Reply to ticket")} pending={pending} confirmDisabled={!message.trim() || message.trim().length > 4000} confirmLabel={t("a.send")} onConfirm={async () => { setError(""); if (!message.trim() || message.trim().length > 4000) return setError(L("اكتب رسالة بين حرف واحد و4000 حرف.","Enter a message between 1 and 4000 characters.")); try { const cid = conversationId ?? (await open.mutateAsync({ ticketId: id })).id; const result = await send.mutateAsync({ conversationId: cid, body: message.trim() }); onOpened(cid); toast.success(result.blocked ? L("أُرسل الرد بعد حذف تفاصيل التواصل","Reply sent after removing contact details") : L("أُرسل الرد","Reply sent")); if (result.blocked) toast.warning(L("حُذفت وسيلة تواصل من النص.","Contact details were removed from the text.")); void utils.messaging.invalidate(); void utils.support.invalidate(); onClose(); } catch (e) { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } }}><Field label={L("ردك","Your reply")} required htmlFor="ticket-reply"><Textarea id="ticket-reply" value={message} maxLength={4000} onChange={e => setMessage(e.target.value)} disabled={pending} /></Field><Note tone="info">{L("يُرسل هذا الرد إلى محادثة التذكرة. يمكن لموظف الدعم متابعة الرد في المحادثة نفسها.","This reply is sent to the ticket conversation. Staff can follow up in the same thread.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

export function SupportDetail({ id }: { id: string }) {
  const { t, L, locale, sys } = useI18n();
  const base = useScopeBase();
  const q = trpc.support.get.useQuery({ id });
  const qError = q.data ? (q.error as Error | null) : null;
  const conversations = trpc.messaging.list.useQuery({ page: 1, pageSize: 100 }, { retry: 1 });
  const [openedConversation, setOpenedConversation] = useState<string | null>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const open = trpc.messaging.open.useMutation({ onSuccess: r => setOpenedConversation(r.id), onError: e => toast.error(errMsg(e, t)) });
  const labels = useCaseLabels();
  const conversationId = openedConversation ?? conversations.data?.items.find(c => c.type === "support" && c.subject === `ticket:${id}`)?.id;
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <EmptyState title={t("e.notFoundTitle")} hint={t("e.notFound")} />;
  const ticket = q.data;
  const closed = ["resolved", "closed"].includes(ticket.status);
  return <div className="space-y-5"><PageHeader back={<BackLink href={`${base}/support`} label={t("nav.support")} />} title={ticket.ticketNo} subtitle={sys(ticket.subject)} badge={<StatusBadge kind="ticket" status={ticket.status} />} actions={<Button disabled={closed || replyOpen} title={closed ? L("التذكرة مغلقة. افتح تذكرة جديدة للمتابعة.","This ticket is closed. Open a new ticket to continue.") : undefined} onClick={() => setReplyOpen(true)}><MessageSquare className="size-4" />{L("رد","Reply")}</Button>} />{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}<Section title={L("بيانات التذكرة","Ticket details")}>{ticket.staff && <Tag tone="teal" className="mb-3"><ShieldCheck className="size-3" />{L("فريق دعم لبيبد","LabiBid support")}</Tag>}<KV items={[{ k: L("الفئة","Category"), v: labels.category(ticket.category) }, { k: L("الأولوية","Priority"), v: labels.priority(ticket.priority) }, { k: L("تاريخ الفتح","Opened at"), v: fmtDateTime(ticket.createdAt, locale) }, { k: L("آخر تحديث","Updated at"), v: fmtDateTime(ticket.updatedAt, locale) }, { k: L("موعد خدمة الدعم","Support deadline"), v: fmtDateTime(ticket.slaDueAt, locale) }, { k: L("الطلب المرتبط","Linked request"), v: ticket.requestId ? <Link className="text-teal" href={`${base}/requests/${ticket.requestId}`}>{L("عرض الطلب","View request")}</Link> : L("بدون طلب مرتبط","No linked request") }, { k: L("الموظف المعيّن","Assigned staff ID"), v: ticket.assignedToUserId == null ? L("لم يُعيّن بعد","Not assigned yet") : L("أحد أعضاء فريق الدعم","A member of the support team") }]} />{closed && <p className="mt-3 text-sm text-muted-foreground">{L("لا يمكن الرد على تذكرة محلولة أو مغلقة باستخدام إجراء الدعم.","A resolved or closed ticket cannot receive a reply through the support action.")}</p>}</Section><Section title={L("سجل المحادثة","Conversation thread")} actions={!conversationId && <Button variant="outline" disabled={open.isPending} onClick={() => open.mutate({ ticketId: id })}>{open.isPending && <Spinner />}{L("فتح محادثة الدعم","Open support conversation")}</Button>}><Note tone="info">{L("إذا لم تظهر المحادثة في آخر 100 محادثة محمّلة، استخدم زر فتح محادثة الدعم لعرض السجل. إنشاء المحادثة يحدث فقط عندما تطلبه أو عند إنشاء التذكرة.","If the conversation is not among the latest 100 loaded conversations, use Open support conversation to read it. A conversation is not created just to display the list.")}</Note><div className="mt-4">{conversationId ? <MessageThread conversationId={conversationId} readOnly supportMode /> : conversations.isLoading || open.isPending ? <SkeletonRows rows={4} /> : <EmptyState title={L("لم تُعثر على المحادثة في القائمة المحمّلة","No matching conversation in the loaded inbox")} hint={L("استخدم فتح محادثة الدعم لعرض السجل أو إضافة رد.","Use Open support conversation to view the history or add a reply.")} />}</div></Section>{ticket.requestId && <Button asChild variant="outline"><Link href={`${base}/requests/${ticket.requestId}`}><ExternalLink className="size-4" />{L("العودة إلى الطلب المرتبط","Back to linked request")}</Link></Button>}{replyOpen && <TicketReplyDialog id={id} conversationId={conversationId} onClose={() => setReplyOpen(false)} onOpened={cid => setOpenedConversation(cid)} />}</div>;
}
