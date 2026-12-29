import { useEmbedded } from "@/components/app/embedded";
import { useAccountKey } from "@/components/app/HeaderMenus";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { MessageSquare, Ban, Flag, Send, ShieldCheck, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { PageHeader, Section, EmptyState, ErrorState, SkeletonRows, Spinner, Field, SimpleSelect, Tag, ConfirmDialog, Note, Num, PrivacyNote, FileUploader } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDateTime, fmtRel, errMsg } from "@/lib/format";
import { useMe } from "@/lib/me";
import { fileUrl, type UploadedFile } from "@/lib/upload";
import { BackLink, ListPager, QueryErrorRetry, usePageState, useScopeBase, type Outputs } from "./common";

type Conversation = Outputs["messaging"]["list"]["items"][number];
type Message = Outputs["messaging"]["messages"]["items"][number];
function conversationType(type: string) {
  const { L } = useI18n();
  return ({ request: L("طلب / توضيح", "Request / clarification"), project: L("مشروع بعد الترسية", "Post-award project"), support: L("دعم لبيبد", "LabiBid support"), dispute: L("نزاع للمراجعة", "Dispute review"), hood: L("سوق الحارة", "Neighbourhood market") }[type] ?? L("محادثة", "Conversation"));
}

function ConversationRow({ c, selected }: { c: Conversation; selected?: boolean }) {
  const { L, locale } = useI18n();
  const base = useScopeBase();
  const partner = c.type === "hood" ? L("جار من حارتك", "A neighbour") : c.type === "support" ? L("فريق دعم لبيبد", "LabiBid support team") : c.type === "dispute" ? L("الطرف الآخر في النزاع", "Other dispute party") : c.revealed ? L("طرف الاتفاقية", "Agreement party") : c.partnerLabels.length ? c.partnerLabels.map(alias => alias.startsWith("Provider ") ? L(`مقدم خدمة ${alias.slice(9)}`, alias) : alias.startsWith("مقدم خدمة ") ? L(alias, `Provider ${alias.slice(12)}`) : L("مقدم خدمة", "Provider")).join("، ") : L("طرف آخر", "Other party");
  return <Link href={`${base}/messages/${c.id}`} aria-current={selected ? "page" : undefined} className={`block border-b border-border p-4 text-start transition-colors last:border-0 ${selected ? "bg-accent/70" : "hover:bg-muted/50"}`}><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="flex flex-wrap items-center gap-2 font-semibold"><span>{partner}</span>{c.unread > 0 && <span className="size-2 rounded-full bg-teal" aria-label={L("رسائل غير مقروءة", "Unread messages")} />}</p><p className="mt-0.5 text-xs text-muted-foreground">{conversationType(c.type)}</p></div><span className="shrink-0 text-xs text-muted-foreground">{fmtRel(c.lastMessageAt, locale)}</span></div>{c.request && <p className="mt-2 text-sm"><span className="text-teal" dir="ltr">{c.request.requestNo}</span> · {c.request.title}</p>}{c.lastMessagePreview && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{c.lastMessagePreview}</p>}<div className="mt-2 flex flex-wrap items-center gap-2">{c.blocked && <Tag>{L("محظورة","Blocked")}</Tag>}{c.unread > 0 && <Tag tone="teal"><Num>{c.unread}</Num> {L("غير مقروءة","unread")}</Tag>}</div></Link>;
}

export function MessagesView({ conversationId }: { conversationId?: string }) {
  const { t, L } = useI18n();
  const base = useScopeBase();
  const page = 1;
  const pageSize = 100;
  const [unreadOnly, setUnreadOnly] = useState(false);
  const account = useAccountKey();
  const q = trpc.messaging.list.useQuery({ page, pageSize, account }, { retry: 1, enabled: Boolean(account) });
  const items = (q.data?.items ?? []).filter(c => !unreadOnly || c.unread > 0);
  return <div className="space-y-4"><PageHeader title={t("nav.messages")} subtitle={L("رسائل الاتفاقية بعد الترسية والدعم والنزاعات. تظل هويات مقدمي الخدمة مخفية قبل الكشف الرسمي.","Agreement, support and dispute messages. Provider identities remain hidden until the platform reveals them.")} />{!conversationId && <div className="flex flex-wrap items-center gap-3"><Checkbox id="messages-unread" checked={unreadOnly} onCheckedChange={v => setUnreadOnly(v === true)} /><label htmlFor="messages-unread" className="text-sm">{L("غير المقروءة فقط","Unread only")}</label></div>}
    <div className="grid min-h-[28rem] gap-5 lg:grid-cols-[21rem_minmax(0,1fr)]"><div className={conversationId ? "hidden lg:block" : "block"}><Section title={t("nav.messages")} className="overflow-hidden p-0 sm:p-0"><div className="border-b border-border p-4"><Button asChild size="sm" variant="outline" className="w-full"><Link href={`${base}/requests`}>{L("ملفات الطلبات والعروض","Request and offer files")}</Link></Button></div>{q.isLoading ? <div className="p-4"><SkeletonRows rows={5} /></div> : q.error && !q.data ? <div className="p-4"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div> : items.length ? items.map(c => <ConversationRow key={c.id} c={c} selected={c.id === conversationId} />) : <EmptyState className="m-4" title={unreadOnly ? L("لا رسائل غير مقروءة في هذه الصفحة","No unread messages on this page") : t("e.emptyTitle")} hint={unreadOnly ? L("اختر «غير المقروءة فقط» مرة أخرى لعرض كل المحادثات.","Clear Unread only to see all conversations.") : L("تظهر المحادثات عندما يفتح أحد الطرفين تواصلاً أو عند إنشاء تذكرة دعم.","Conversations appear when a party opens a conversation or creates a support ticket.")} />}</Section>{q.data && <Note tone="info" className="m-4">{L("تظهر آخر 100 محادثة فقط. المرشّح «غير المقروءة» يخص المحادثات المحمّلة؛ للوصول إلى محادثة أقدم استخدم رابط الإشعار أو ملف الاتفاقية.","The inbox shows the latest 100 conversations only. Unread filtering applies to the loaded inbox; use a notification or agreement link to reach an older conversation.")}</Note>}</div>
    <div className={conversationId ? "min-w-0" : "hidden min-w-0 lg:block"}>{conversationId ? <MessageThread conversationId={conversationId} /> : <EmptyState icon={<MessageSquare />} title={L("اختر محادثة للمتابعة","Choose a conversation")} hint={L("تبقى الرسائل خاصة بأطرافها. مرفقات الرسائل غير متاحة في هذه الواجهة.","Messages are private to their participants. Message attachments are not exposed by this API.")} />}</div></div>
  </div>;
}

export function MessageThread({ conversationId, readOnly = false, supportMode = false }: { conversationId: string; readOnly?: boolean; supportMode?: boolean }) {
  const { t, L, locale } = useI18n();
  const embedded = useEmbedded();
  const base = useScopeBase();
  const me = useMe();
  const utils = trpc.useUtils();
  const { page, pageSize, setPage } = usePageState(50);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Array<{ key: string; at: string }>>([]);
  const [report, setReport] = useState<Message | null>(null);
  const [blockOpen, setBlockOpen] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [showFiles, setShowFiles] = useState(false);
  useEffect(() => { setPage(1); setDraft(""); setPending([]); setFieldError(""); setFiles([]); setShowFiles(false); void utils.messaging.list.invalidate(); }, [conversationId, setPage, utils]);
  const q = trpc.messaging.messages.useQuery({ conversationId, page, pageSize }, { enabled: !!conversationId, refetchInterval: 10_000, retry: 1 });
  const conv = q.data?.conversation;
  const send = trpc.messaging.send.useMutation({
    onSuccess: r => {
      setPending([]); setDraft(""); setFiles([]); setShowFiles(false); setPage(1);
      if (r.blocked) toast.warning(L("حُذفت وسائل الاتصال من الرسالة. شاركوها بعد الترسية فقط.","Contact details were removed. Share them only after award."));
      else toast.success(L("أُرسلت الرسالة","Message sent"));
      void utils.messaging.messages.invalidate({ conversationId }); void utils.messaging.list.invalidate();
    },
    onError: e => { setPending([]); setFieldError(errMsg(e, t)); toast.error(errMsg(e, t)); },
  });
  const blocked = trpc.messaging.setBlocked.useMutation({ onSuccess: () => { toast.success(L("تم حفظ إعداد المحادثة","Conversation setting saved")); void utils.messaging.messages.invalidate({ conversationId }); void utils.messaging.list.invalidate(); setBlockOpen(false); }, onError: e => toast.error(errMsg(e, t)) });
  function submit() {
    setFieldError("");
    const body = draft.trim();
    if (!body && !files.length) return setFieldError(L("اكتب رسالة أو أرفق ملفاً واحداً على الأقل.","Write a message or attach at least one file."));
    if (body.length > 4000) return setFieldError(L("اكتب رسالة بين حرف واحد و4000 حرف.","Enter a message between 1 and 4000 characters."));
    if (send.isPending || conv?.blocked) return;
    // Do not optimistically render unredacted contact details before the server sanitizer.
    setPending([{ key: crypto.randomUUID(), at: new Date().toISOString() }]);
    send.mutate({ conversationId, body, attachmentIds: files.map(f => f.id) });
  }
  const typeLabel = conversationType(conv?.type ?? "request");
  const title = conv?.subject && !conv.subject.startsWith("ticket:") && !conv.subject.startsWith("dispute:") ? conv.subject : typeLabel;
  return <div className="space-y-4"><Section title={<span className="flex items-center gap-2">{title}<Num>{q.data?.total ?? 0}</Num></span>} description={typeLabel} actions={<>{!embedded && <Button asChild size="sm" variant="outline"><Link href={`${base}/messages`}>{L("القائمة","Inbox")}</Link></Button>}{conv && <Button size="sm" variant="outline" disabled={blocked.isPending} onClick={() => setBlockOpen(true)}><Ban className="size-3.5" />{conv.blocked ? L("إلغاء الحظر","Unblock") : L("حظر المحادثة","Block conversation")}</Button>}</>}><div className="mb-4 flex flex-wrap gap-2">{!embedded && conv?.projectId && <Button asChild size="sm" variant="outline"><Link href={`${base}/projects/${conv.projectId}`}>{L("المشروع","Project")}</Link></Button>}{!embedded && conv?.requestId && <Button asChild size="sm" variant="outline"><Link href={`${base}/requests/${conv.requestId}`}>{L("الطلب","Request")}</Link></Button>}{conv?.revealed && <Tag tone="teal">{L("هوية الطرف مخفية حتى يحين وقت إظهارها","Identity details are shown only when authorized")}</Tag>}</div>{q.isLoading ? <SkeletonRows rows={6} /> : q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>{q.error && <QueryErrorRetry error={q.error} retry={() => void q.refetch()} />}{conv && <Note tone={conv.blocked ? "warn" : "privacy"}>{conv.blocked ? L("هذه المحادثة محظورة لك. ألغِ الحظر للرد. المحادثات المحظورة مستبعدة من قائمة الوارد.","This conversation is blocked for you. Unblock to reply. Blocked conversations are excluded from the inbox list.") : conv.revealed ? L("المنصة تحدد إظهار الهوية لهذا المستخدم. لا تفترض أن كل طرف في الطلب أصبح مكشوفاً بعد ترسية جزئية.","The platform decides reveal visibility for this user. A partial award does not necessarily reveal every other party on the request.") : t("p.contactFilter")}</Note>}
    <div className="max-h-[55dvh] min-h-64 space-y-3 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3" aria-label={L("الرسائل","Messages")}>{q.data?.items.map(m => <MessageBubble key={m.id} m={m} onReport={setReport} supportMode={supportMode} />)}{page === 1 && !readOnly && pending.map(p => <div key={p.key} className="ms-auto max-w-[85%] rounded-xl bg-teal/10 p-3 text-sm"><p className="flex items-center gap-2 text-muted-foreground"><Spinner />{L("جارٍ إرسال رسالتك…","Sending your message…")}</p></div>)}{!q.data?.total && !pending.length && <EmptyState title={L("لا رسائل بعد","No messages yet")} hint={L("أرسل أول رسالة بالأسفل.","Send the first message below.")} />}</div>
    {q.data && <div className="mt-4"><ListPager page={page} pageSize={pageSize} total={q.data.total} onPage={setPage} pending={q.isFetching} /><p className="text-xs text-muted-foreground">{L("صفحات الرسائل من الأحدث إلى الأقدم. انتقل للصفحة التالية لقراءة الرسائل الأقدم.","Message pages run newest first. Go to the next page for older messages.")}</p></div>}
    {!readOnly && <form className="mt-4 space-y-2" onSubmit={e => { e.preventDefault(); submit(); }}><Field label={L("رسالتك","Your message")} htmlFor="message-body" required error={fieldError}><Textarea id="message-body" value={draft} maxLength={4000} onChange={e => setDraft(e.target.value)} disabled={send.isPending || !conv || conv.blocked} placeholder={L("اكتب رسالة واضحة لأطراف المحادثة…","Write a clear message for the participants…")} /></Field><div className="flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" size="sm" onClick={() => setShowFiles(v => !v)} disabled={!conv || conv.blocked || send.isPending} aria-expanded={showFiles}><Paperclip className="size-4" aria-hidden />{L("إرفاق ملفات","Attach files")}{files.length ? <Num>{files.length}</Num> : null}</Button><p className="text-xs text-muted-foreground">{L("صور ومستندات خاصة تصل فقط لأطراف المحادثة.","Private images and documents visible only to the conversation participants.")}</p></div><Button type="submit" disabled={!conv || conv.blocked || send.isPending || (!draft.trim() && !files.length)} title={conv?.blocked ? L("ألغِ حظر المحادثة للرد.","Unblock the conversation to reply.") : undefined}>{send.isPending ? <Spinner /> : <Send className="size-4 rtl:rotate-180" />}{t("a.send")}</Button></div>{showFiles && conv && !conv.blocked && <FileUploader context="message" conversationId={conversationId} value={files} onChange={setFiles} accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" disabled={send.isPending} hint={L("حتى 10 ميجابايت لكل ملف. يُرفض النوع غير المطابق لمحتوى الملف","Up to 10 MB per file. File type must match its content")} />}</form>}
    <div className="mt-4"><PrivacyNote>{L("تُحذف وسائل الاتصال من نص الرسائل قبل الترسية. حالة الرسائل التي تتضمن تفاصيل محذوفة تظهر عليها علامة. الملفات خاصة بالأطراف فقط وتُفحص صلاحية نوعها","Contact details are removed from message text before award; messages with removed details are flagged. Files are private to the participants and their type is validated")}</PrivacyNote></div></>}
    </Section>{report && <ReportMessageDialog message={report} onClose={() => setReport(null)} />}<ConfirmDialog open={blockOpen} onOpenChange={v => { if (!blocked.isPending) setBlockOpen(v); }} title={conv?.blocked ? L("إلغاء حظر المحادثة؟","Unblock conversation?") : L("حظر هذه المحادثة؟","Block this conversation?")} description={conv?.blocked ? L("يمكنك استئناف الرسائل مع هذه المحادثة.","You can resume messages in this conversation.") : L("لن تتلقى رسائل أو إشعارات من هذه المحادثة حتى تلغي الحظر.","You will not receive messages or notifications from this conversation until you unblock it.")} pending={blocked.isPending} onConfirm={() => conv && blocked.mutate({ conversationId, blocked: !conv.blocked })} /></div>;
}

function MessageBubble({ m, onReport, supportMode = false }: { m: Message; onReport: (m: Message) => void; supportMode?: boolean }) {
  const { t, L, locale } = useI18n();
  const me = useMe();
  const sender = m.mine ? L("أنت","You") : m.senderUserId == null ? "LabiBid" : supportMode && !me.data?.staff ? L("فريق دعم لبيبد", "LabiBid support") : m.type === "system" ? "LabiBid support" : L("مشارك في المحادثة","Conversation participant");
  return <article className={`max-w-[92%] rounded-xl border p-3 text-sm ${m.mine ? "ms-auto border-teal/20 bg-accent" : "me-auto border-border bg-card"}`}><div className="mb-1 flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold">{sender}</span><span className="text-[11px] text-muted-foreground">{fmtDateTime(m.createdAt, locale)}</span></div><p className="whitespace-pre-wrap break-words">{m.body}</p>{m.attachments.length > 0 && <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">{m.attachments.map(a => <li key={a.id}><a href={fileUrl(a.id)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-teal underline"><Paperclip className="size-3.5" aria-hidden />{a.name}</a>{a.scanStatus === "quarantined" && <Tag tone="amber" className="ms-2">{L("قيد المراجعة","Under review")}</Tag>}</li>)}</ul>}{m.contactBlocked && <Tag tone="amber" className="mt-2">{L("حُذفت تفاصيل التواصل — شاركوها بعد الترسية فقط","Contact details were removed — share them only after award")}</Tag>}{m.type === "attachment" && <p className="mt-2 text-xs text-muted-foreground">{L("لا تتوفر بيانات الملف المرفق بهذه الرسالة.","The platform does not return attachment metadata for this message.")}</p>}<div className="mt-2 flex justify-end"><Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={() => onReport(m)}><Flag className="size-3" />{L("إبلاغ","Report")}</Button></div></article>;
}

function ReportMessageDialog({ message, onClose }: { message: Message; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("inappropriate");
  const [details, setDetails] = useState("");
  const [error, setError] = useState("");
  const m = trpc.messaging.reportMessage.useMutation({ onSuccess: () => { toast.success(L("أُرسل البلاغ للمراجعة","Report submitted for review")); void utils.messaging.list.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const reasons = [{ value: "inappropriate", label: L("محتوى غير مناسب","Inappropriate content") }, { value: "privacy", label: L("انتهاك خصوصية","Privacy violation") }, { value: "harassment", label: L("مضايقة","Harassment") }, { value: "fraud", label: L("اشتباه احتيال","Suspected fraud") }];
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) onClose(); }} title={L("الإبلاغ عن رسالة","Report a message")} description={message.body} pending={m.isPending} confirmDisabled={reason.length < 3} confirmLabel={t("a.submit")} onConfirm={() => { if (reason.length < 3) return setError(L("اختر سبب البلاغ.","Choose a reason for the report.")); m.mutate({ messageId: message.id, reason: reasons.find(r => r.value === reason)?.label ?? reason, details: details.trim() || undefined }); }}><Field label={L("سبب البلاغ","Report reason")} htmlFor="report-message-reason"><SimpleSelect id="report-message-reason" value={reason} onChange={setReason} disabled={m.isPending} options={reasons} /></Field><Field label={L("تفاصيل (اختياري)","Details (optional)")} htmlFor="report-message-details"><Textarea id="report-message-details" value={details} maxLength={2000} onChange={e => setDetails(e.target.value)} disabled={m.isPending} /></Field><Note tone="privacy">{L("يراجع فريق لبيبد البلاغ. الإبلاغ لا يحذف الرسالة تلقائياً.","LabiBid staff review reports. Reporting does not automatically delete the message.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}
