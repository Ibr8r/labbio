import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import type { inferRouterOutputs } from "@trpc/server";
import { staffCan, type StaffCapability } from "../../../../server/domain/permissions";
import type { AppRole } from "../../../../server/domain/constants";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate, fmtDateTime, fmtNum, fmtRel } from "@/lib/format";
import { formatWait, waitHours, waitLevel } from "@shared/verificationWait";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { ArrowDownLeft, ArrowUpRight, FileText, Info, Loader2, MessageSquare, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, Field, Note, PageSkeleton, Section, Spinner, Tag, Num, ConfirmDialog, SimpleSelect } from "@/components/app/ui";
import { fileUrl } from "@/lib/upload";

export type AdminOutputs = inferRouterOutputs<AppRouter>;
type PagedItems<T> = T extends { items: infer I } ? (I extends readonly (infer R)[] ? R : never) : never;
/** Row type of any paged tRPC query, e.g. "verificationQueue" (admin router) or "dispute.list". */
export type PagedRow<K extends string> =
  K extends keyof AdminOutputs["admin"] ? PagedItems<AdminOutputs["admin"][K]> :
  K extends `${infer A}.${infer P}` ? (A extends keyof AdminOutputs ? (P extends keyof AdminOutputs[A] ? PagedItems<AdminOutputs[A][P]> : never) : never) : never;
export type FlagRow = AdminOutputs["admin"]["flags"][number];
export type VerificationRow = PagedRow<"verificationQueue">;
export type AuditRow = PagedRow<"audit">;
export type CategoryRow = AdminOutputs["admin"]["catalog"][number];
export type CmsPageRow = AdminOutputs["admin"]["cmsPages"][number];
export type FaqRow = AdminOutputs["admin"]["faq"][number];

export function useCan(cap: StaffCapability): boolean {
  const me = useMe();
  return Boolean(me.data?.staff && (me.data.platformAdmin || staffCan(me.data.roles.map((r) => r.role as AppRole), cap)));
}

export function usePlatformAdmin(): boolean {
  return Boolean(useMe().data?.platformAdmin);
}

export function StaffNote({ children, tone = "info", title }: { children: ReactNode; tone?: "info" | "warn" | "privacy" | "legal"; title?: ReactNode }) {
  return <Note tone={tone} title={title}>{children}</Note>;
}

export function DeniedNote() {
  const { L } = useI18n();
  return <Note tone="warn" title={L("صلاحية غير كافية", "Insufficient permission")}><p>{L("دور موظفك لا يسمح بهذا الإجراء. يمكنك مراجعة الصفحات الأخرى المتاحة لدورك.", "Your staff role cannot perform this action. You can use the other pages available to your role.")}</p></Note>;
}

/** Gate before mounting data queries. Server capability checks remain authoritative. */
export function CapGate({ cap, children }: { cap: StaffCapability; children: ReactNode }) {
  const me = useMe();
  const can = useCan(cap);
  if (me.isLoading) return <PageSkeleton />;
  if (me.error) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  if (!can) return <DeniedNote />;
  return <>{children}</>;
}

export function RequiredSearch({ value, onSearch, placeholder, busy }: { value: string; onSearch: (value: string) => void; placeholder?: string; busy?: boolean }) {
  const { t, L } = useI18n();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <form className="flex min-w-0 flex-1 flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); onSearch(draft.trim()); }} role="search">
      <Input aria-label={placeholder ?? t("a.search")} placeholder={placeholder ?? t("dt.searchPlaceholder")} value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)} className="h-9 min-w-0 flex-1 sm:max-w-sm" />
      <Button type="submit" variant="outline" size="sm" className="h-9" disabled={busy}>{busy ? <Spinner /> : null}{t("a.search")}</Button>
      <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => { setDraft(""); onSearch(""); }}>{t("a.reset")}</Button>
      <span className="sr-only">{L("البحث من الخادم", "Search on the server")}</span>
    </form>
  );
}

export function ServerPager({ total, page, pageSize, onPage, busy }: { total: number; page: number; pageSize: number; onPage: (page: number) => void; busy?: boolean }) {
  const { t, L } = useI18n();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const start = total ? (page - 1) * pageSize + 1 : 0;
  const end = Math.min(page * pageSize, total);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
      <p>{t("a.showing")} <Num>{start}–{end}</Num> {t("a.of")} <Num>{total}</Num> · {L("بيانات من الخادم", "Server results")}</p>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy || page <= 1} onClick={() => onPage(page - 1)} aria-label={t("a.prev")}><ArrowDownLeft className="size-4 rtl:rotate-180" />{t("a.prev")}</Button>
        <span>{t("a.page")} <Num>{page} / {pages}</Num></span>
        <Button variant="outline" size="sm" disabled={busy || page >= pages} onClick={() => onPage(page + 1)} aria-label={t("a.next")}>{t("a.next")}<ArrowUpRight className="size-4 rtl:rotate-180" /></Button>
      </div>
    </div>
  );
}

export function ReasonDialog({ open, onOpenChange, title, description, reason, setReason, onConfirm, pending, destructive, children, required = true, min = 3, max = 400, disabledReason, confirmLabel }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  reason: string;
  setReason: (reason: string) => void;
  onConfirm: () => void | Promise<void>;
  pending?: boolean;
  destructive?: boolean;
  children?: ReactNode;
  required?: boolean;
  min?: number;
  max?: number;
  disabledReason?: ReactNode;
  confirmLabel?: string;
}) {
  const { t, L } = useI18n();
  const id = useId();
  const invalid = required && reason.trim().length < min;
  return (
    <ConfirmDialog open={open} onOpenChange={onOpenChange} title={title} description={description} onConfirm={onConfirm} pending={pending} destructive={destructive} confirmLabel={confirmLabel} confirmDisabled={Boolean(disabledReason) || invalid}>
      {children}
      {required && <>
        <Field label={t("ad.reason")} required htmlFor={id} hint={<>{L("يُحفظ السبب في سجل التدقيق.", "The reason is saved in the audit log.")} <Num>{max}</Num> {L("حرف كحد أقصى.", "characters maximum.")}</>}>
          <Textarea id={id} value={reason} maxLength={max} minLength={min} onChange={(e) => setReason(e.target.value)} disabled={pending} />
        </Field>
        {reason.length > 0 && invalid && <p className="text-xs font-medium text-destructive" role="alert">{L("اكتب سبباً لا يقل عن", "Enter a reason of at least")} <Num>{min}</Num> {L("أحرف.", "characters.")}</p>}
      </>}
      {disabledReason && <p className="text-sm text-destructive">{disabledReason}</p>}
    </ConfirmDialog>
  );
}

export function BooleanTag({ value, labelOn, labelOff }: { value: boolean; labelOn?: string; labelOff?: string }) {
  const { L } = useI18n();
  return <Tag tone={value ? "green" : "neutral"}>{value ? labelOn ?? L("نعم", "Yes") : labelOff ?? L("لا", "No")}</Tag>;
}

export function BusinessType({ value }: { value: string }) {
  const { L } = useI18n();
  return <>{L({ independent: "فرد مستقل", company: "شركة", supplier: "مورد" }[value] ?? value, { independent: "Independent", company: "Company", supplier: "Supplier" }[value] ?? value)}</>;
}

/** The kind of account a verification row is about. */
export function accountTypeLabel(value: string, L: (ar: string, en: string) => string): string {
  return L(
    { provider_independent: "مزود خدمة فرد", provider_company: "شركة مزودة", supplier: "متجر / مورد", buyer_company: "شركة مشترية" }[value] ?? value,
    { provider_independent: "Independent provider", provider_company: "Provider company", supplier: "Merchant / supplier", buyer_company: "Buyer company" }[value] ?? value,
  );
}

export function appRoleLabel(role: string, L: (ar: string, en: string) => string): string {
  return L({ user: "مستخدم", admin: "مدير (صلاحية سابقة)", buyer_individual: "مشترٍ فرد", company_employee: "موظف شركة", provider_individual: "مزود فرد", provider_company: "مزود شركة", supplier: "مورد", support: "دعم", supervisor: "مشرف", super_admin: "مدير المنصة" }[role] ?? role, { user: "User", admin: "Legacy admin", buyer_individual: "Individual buyer", company_employee: "Company employee", provider_individual: "Individual provider", provider_company: "Company provider", supplier: "Supplier", support: "Support", supervisor: "Supervisor", super_admin: "Super admin" }[role] ?? role);
}

/** A stored role list ("buyer_individual,company_employee,company_employee,+5") as distinct readable names. */
export function roleListLabel(roles: string, L: (ar: string, en: string) => string): string {
  const parts = roles.split(",").map((r) => r.trim()).filter(Boolean);
  const more = parts.filter((p) => /^\+\d+$/.test(p));
  const names = [...new Set(parts.filter((p) => !/^\+\d+$/.test(p)).map((p) => appRoleLabel(p, L)))];
  return [...names, ...more].join("، ");
}

/** Ticket categories from every place a ticket is opened (support form, Ask LabiBid hand-off, account deletion). */
export const TICKET_CATEGORIES = ["account", "account_deletion", "assistant", "billing", "payment", "project", "offers", "opportunities", "messages", "privacy", "technical", "other"] as const;
export function ticketCategoryLabel(c: string | null | undefined, L: (ar: string, en: string) => string): string {
  if (!c) return L("غير مصنّفة", "Uncategorized");
  const m: Record<string, [string, string]> = {
    account: ["الحساب", "Account"], account_deletion: ["حذف الحساب", "Account deletion"], assistant: ["من «اسأل لبيبد»", "From Ask LabiBid"],
    billing: ["الفواتير والدفع", "Billing & payments"], payment: ["الفواتير والدفع", "Billing & payments"], project: ["مشروع", "Project"], offers: ["العروض", "Offers"],
    opportunities: ["الفرص", "Opportunities"], messages: ["الرسائل", "Messages"], privacy: ["الخصوصية", "Privacy"], technical: ["مشكلة تقنية", "Technical issue"], other: ["موضوع آخر", "Other"],
  };
  return m[c] ? L(m[c][0], m[c][1]) : c;
}

export function accountStatusLabel(status: string, L: (ar: string, en: string) => string): string {
  return L({ active: "نشط", suspended: "موقوف", closed: "مغلق" }[status] ?? status, { active: "Active", suspended: "Suspended", closed: "Closed" }[status] ?? status);
}

export function priorityLabel(priority: string, L: (ar: string, en: string) => string): string {
  return L({ low: "منخفضة", normal: "عادية", high: "عالية", urgent: "عاجلة" }[priority] ?? priority, { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" }[priority] ?? priority);
}

export function priorityTone(priority: string): "neutral" | "amber" | "red" | "teal" {
  return priority === "urgent" ? "red" : priority === "high" ? "amber" : priority === "normal" ? "teal" : "neutral";
}

export function ExtraStatus({ status }: { status: string }) {
  const { L } = useI18n();
  const label = L({ pending: "بانتظار المراجعة", approved: "معتمد", rejected: "مرفوض", expired: "منتهي", quarantined: "معزول", open: "مفتوح", investigating: "قيد التحقيق", actioned: "تم اتخاذ إجراء", dismissed: "تم الرفض", active: "نشط", suspended: "موقوف", closed: "مغلق" }[status] ?? status, { pending: "Pending review", approved: "Approved", rejected: "Rejected", expired: "Expired", quarantined: "Quarantined", open: "Open", investigating: "Investigating", actioned: "Actioned", dismissed: "Dismissed", active: "Active", suspended: "Suspended", closed: "Closed" }[status] ?? status);
  const tone = ["approved", "actioned"].includes(status) ? "green" : ["rejected", "quarantined", "suspended", "closed"].includes(status) ? "red" : ["pending", "investigating", "open"].includes(status) ? "amber" : "neutral";
  return <Tag tone={tone}>{label}</Tag>;
}

/** Expiry date printed on a document, entered by staff when approving it: required for insurance, optional for others. */
export function DocExpiryField({ type, value, onChange, id }: { type: string; value: string; onChange: (v: string) => void; id: string }) {
  const { L } = useI18n();
  const insurance = type === "insurance";
  const today = new Date().toISOString().slice(0, 10);
  return <Field label={L("تاريخ انتهاء المستند", "Document expiry date")} htmlFor={id} required={insurance}
    hint={type === "trade_license" ? L("تاريخ الرخصة نفسه يُحفظ عند اعتماد الحساب. هذا التاريخ للمستند فقط.", "The licence date itself is saved when the account is approved. This one is for the document only.") : L("كما يظهر على المستند. يصل تذكير لصاحب الحساب قبل الانتهاء بشهر وبأسبوع، ثم إشعار يوم الانتهاء.", "As printed on the document. The account is reminded a month and a week before, then told on the day it lapses.")}>
    <Input id={id} type="date" dir="ltr" className="text-start" min={today} value={value} onChange={(e) => onChange(e.target.value)} data-testid="doc-expiry" />
  </Field>;
}

export function docTypeLabel(type: string, L: (ar: string, en: string) => string): string {
  return L({ trade_license: "الرخصة التجارية", identity: "إثبات الهوية", insurance: "التأمين", certification: "الشهادة", other: "مستند آخر" }[type] ?? type, { trade_license: "Trade licence", identity: "Identity", insurance: "Insurance", certification: "Certification", other: "Other document" }[type] ?? type);
}

export function cmsKindLabel(kind: string, L: (ar: string, en: string) => string): string {
  return L({ legal: "قانوني", help: "مساعدة", faq: "أسئلة شائعة", page: "صفحة", policy: "سياسة" }[kind] ?? kind, { legal: "Legal", help: "Help", faq: "FAQ", page: "Page", policy: "Policy" }[kind] ?? kind);
}

export function moderationTargetLabel(type: string, L: (ar: string, en: string) => string): string {
  return L({ message: "رسالة", review: "تقييم", quotation: "عرض سعر", request: "طلب خدمة", attachment: "مرفق", user: "مستخدم", hood_listing: "إعلان في سوق الحارة", hood_question: "سؤال للجيران", hood_answer: "ردّ على سؤال جيران" }[type] ?? type, { message: "Message", review: "Review", quotation: "Quotation", request: "Request", attachment: "Attachment", user: "User", hood_listing: "Neighbourhood market listing", hood_question: "Neighbours' question", hood_answer: "Answer to a neighbours' question" }[type] ?? type);
}

/** Upload security check result (server/services/fileScan.ts), for staff. */
export function ScanTag({ status }: { status?: string | null }) {
  const { locale } = useI18n();
  const L = (ar: string, en: string) => locale === "ar" ? ar : en;
  if (!status) return null;
  if (status === "clean") return <Tag tone="green">{L("فُحص: سليم","Scanned: clean")}</Tag>;
  if (status === "quarantined") return <Tag tone="amber">{L("محجوز للمراجعة (فحص الأمان)","Held for review (security check)")}</Tag>;
  if (status === "rejected") return <Tag tone="red">{L("مرفوض بفحص الأمان","Refused by security check")}</Tag>;
  return <Tag tone="neutral" title={L("اجتاز الفحص المدمج؛ لا يوجد محرك مكافحة فيروسات مفعّل","Passed the built-in checks; no antivirus engine is set up")}>{L("فحص مدمج فقط","Built-in check only")}</Tag>;
}

export function FileDownload({ id, name, mime, note, scanStatus }: { id: string; name: string; mime?: string | null; note?: string | null; scanStatus?: string | null }) {
  const { t, locale } = useI18n();
  return <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3">
    <div className="min-w-0 space-y-1"><p className="flex items-center gap-2 break-words text-sm font-medium"><FileText className="size-4 shrink-0 text-teal" /><span>{name}</span></p>{scanStatus && <ScanTag status={scanStatus} />}{mime && <p className="text-xs text-muted-foreground" dir="ltr">{mime}</p>}{note && <p className="text-xs text-muted-foreground">{note}</p>}</div>
    <Button asChild variant="outline" size="sm"><a href={fileUrl(id)} target="_blank" rel="noopener noreferrer" title={t("a.download")}>{t("a.download")}<ArrowUpRight className="size-3.5" /></a></Button>
  </div>;
}

export function formatJson(value: unknown): string {
  if (value == null) return "null";
  if (typeof value === "string") { try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; } }
  try { return JSON.stringify(value, null, 2); } catch { return "[unavailable]"; }
}

export function JsonBlock({ value, emptyLabel }: { value: unknown; emptyLabel?: string }) {
  const { L } = useI18n();
  return <pre className="num max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/50 p-3 text-xs leading-relaxed" dir="ltr">{value == null ? emptyLabel ?? L("لا توجد بيانات مسجلة.","No recorded data.") : formatJson(value)}</pre>;
}

/** A small, safe Markdown subset. Raw HTML is text; only absolute HTTP(S) links become anchors. */
export function SafeMarkdown({ text, className }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushParagraph = () => { if (paragraph.length) { blocks.push(<p key={blocks.length}>{inlineMarkdown(paragraph.join(" "))}</p>); paragraph = []; } };
  const flushList = () => { if (list) { const C = list.ordered ? "ol" : "ul"; blocks.push(<C key={blocks.length}>{list.items.map((it, i) => <li key={i}>{inlineMarkdown(it)}</li>)}</C>); list = null; } };
  const flush = () => { flushParagraph(); flushList(); };
  for (const line of lines) {
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    const ul = line.match(/^[-*]\s+(.+)$/);
    const ol = line.match(/^\d+\.\s+(.+)$/);
    const quote = line.match(/^>\s*(.*)$/);
    if (!line.trim()) { flush(); continue; }
    if (heading) { flush(); const TagName = `h${Math.min(4, heading[1].length + 1)}` as "h2" | "h3" | "h4"; blocks.push(<TagName key={blocks.length}>{inlineMarkdown(heading[2])}</TagName>); continue; }
    if (ul || ol) { flushParagraph(); const ordered = Boolean(ol); if (list && list.ordered !== ordered) flushList(); if (!list) list = { ordered, items: [] }; list.items.push((ul ?? ol)![1]); continue; }
    if (quote) { flush(); blocks.push(<blockquote key={blocks.length}>{inlineMarkdown(quote[1])}</blockquote>); continue; }
    flushList(); paragraph.push(line);
  }
  flush();
  return <div dir="auto" className={cn("min-w-0 break-words text-sm leading-7 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mt-3 [&_h3]:text-lg [&_h3]:font-semibold [&_h4]:mt-2 [&_h4]:font-semibold [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:ps-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:ps-6 [&_a]:text-teal [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-s-4 [&_blockquote]:border-teal/40 [&_blockquote]:ps-4 [&_blockquote]:text-muted-foreground", className)}>{blocks}</div>;
}

function inlineMarkdown(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\[([^\]]+)\]\(([^\s)]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[3] != null) out.push(<strong key={out.length}>{match[3]}</strong>);
    else {
      const label = match[1];
      const href = safeHttpUrl(match[2]);
      out.push(href ? <a key={out.length} href={href} target="_blank" rel="noopener noreferrer nofollow">{label}</a> : label);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function safeHttpUrl(value: string): string | null {
  if (!value || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? url.href : null; } catch { return null; }
}

export type MessageTarget = { disputeId: string } | { ticketId: string };

/** Staff can read an existing thread only after explicitly joining it. Detail APIs do not return a thread ID. */
export function StaffMessageThread({ target, closed, allowed = true, onSent }: { target: MessageTarget; closed: boolean; allowed?: boolean; onSent?: () => void }) {
  const { t, L, locale } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [page, setPage] = useState(1);
  const inputId = useId();
  const onSentRef = useRef(onSent);
  useEffect(() => { onSentRef.current = onSent; }, [onSent]);
  const thread = trpc.messaging.messages.useQuery({ conversationId: conversationId ?? "", page, pageSize: 50 }, { enabled: allowed && Boolean(conversationId), refetchInterval: 20_000 });
  const open = trpc.messaging.open.useMutation({
    onSuccess: (data) => { setConversationId(data.id); setPage(1); void utils.messaging.list.invalidate(); toast.success(L("تم الانضمام إلى المحادثة الموجودة.","Joined the existing conversation.")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const send = trpc.messaging.send.useMutation({
    onSuccess: () => { setBody(""); void utils.messaging.messages.invalidate({ conversationId: conversationId ?? "" }); void utils.messaging.list.invalidate(); onSentRef.current?.(); toast.success(L("أُرسلت الرسالة.","Message sent.")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const total = thread.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 50));
  return <Section title={L("الرسائل والردود","Messages and responses")} description={L("هذه المحادثة الحقيقية فقط. لا تُنشأ رسائل تجريبية.","Only the real conversation is shown. No sample messages are created.")}>
    <div className="space-y-4">
      <Note tone="info"><p>{L("لا يعيد واجهة التفاصيل معرّف المحادثة أو سجل الرسائل. افتح المحادثة الموجودة صراحةً أولاً. الانضمام يسجل عضويتك في المحادثة؛ ولا ينشئ محادثة جديدة إذا لم تكن موجودة.","The detail API returns neither a conversation ID nor its messages. Explicitly open an existing conversation first. Joining records your membership; it does not create a new thread when none exists.")}</p></Note>
      {!conversationId ? <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={!allowed || open.isPending} onClick={() => { if (allowed) open.mutate(target); }} title={!allowed ? L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.") : undefined}>{open.isPending ? <Spinner /> : <MessageSquare className="size-4" />}{L("فتح المحادثة الموجودة","Open existing conversation")}</Button>{!allowed && <DeniedNote />}</div> : <>
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{L("المحادثة المفتوحة","Opened conversation")} · <Num>{conversationId}</Num></p><Button variant="ghost" size="sm" disabled={thread.isFetching} onClick={() => void thread.refetch()}>{t("a.retry")}</Button></div>
        {thread.error ? <ErrorState error={thread.error} onRetry={() => void thread.refetch()} /> : thread.isLoading ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Spinner />{t("a.loading")}</div> : !thread.data?.items.length ? <p className="rounded-lg border border-dashed border-border p-5 text-sm text-muted-foreground">{t("a.noData")}</p> : <ol className="max-h-[28rem] space-y-3 overflow-y-auto rounded-lg bg-canvas/70 p-3 dark:bg-navy-900/40" aria-label={L("رسائل المحادثة","Conversation messages")}>{thread.data.items.map((m) => <li key={m.id} className={cn("rounded-xl border border-border p-3", m.mine ? "ms-auto max-w-[90%] bg-teal/10" : "me-auto max-w-[95%] bg-card")}><div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{m.mine ? L("أنت","You") : m.type === "system" ? L("النظام","System") : <>{L("المستخدم","User")} <Num>{m.senderUserId ?? "—"}</Num></>}</span><span>{fmtDateTime(m.createdAt, locale)}</span></div><p dir="auto" className="whitespace-pre-wrap break-words text-sm leading-6">{m.body}</p>{m.contactBlocked && <p className="mt-2 text-xs text-destructive">{L("حُجب محتوى من الرسالة بسبب معلومات اتصال قبل الترسية.","Content was blocked because it contained contact information before award.")}</p>}</li>)}</ol>}
        {pages > 1 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{L("الأحدث أولاً في هذه الصفحة.","Newest first within this page.")} <Num>{total}</Num></span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={page <= 1 || thread.isFetching} onClick={() => setPage(page - 1)}>{L("أحدث","Newer")}</Button><Button size="sm" variant="outline" disabled={page >= pages || thread.isFetching} onClick={() => setPage(page + 1)}>{L("أقدم","Older")}</Button></div></div>}
        <div className="space-y-2 border-t border-border pt-4"><Field label={L("رد الموظف","Staff reply")} htmlFor={inputId} hint={closed ? L("التذكرة أو النزاع مغلق؛ لا يمكن إرسال رد جديد.","This ticket or dispute is closed; no new reply can be sent.") : L("الإرسال من حسابك الموظفي. قد يحجب الخادم بيانات الاتصال قبل الترسية.","Sent from your staff account. The server may remove contact information before award.")}><Textarea id={inputId} value={body} minLength={1} maxLength={4000} onChange={(e) => setBody(e.target.value)} disabled={closed || send.isPending || thread.isLoading} /></Field><div className="flex flex-wrap items-center gap-3">{"ticketId" in target && !closed && <CannedReplyPicker onPick={(text) => setBody((b) => (b.trim() ? `${b.trim()}\n\n${text}` : text))} />}<Button disabled={closed || !body.trim() || send.isPending || thread.isLoading || !allowed} title={closed ? L("التذكرة أو النزاع مغلق.","The ticket or dispute is closed.") : !allowed ? L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.") : undefined} onClick={() => { if (!closed && allowed && body.trim()) send.mutate({ conversationId: conversationId, body: body.trim() }); }}>{send.isPending && <Spinner />}{t("a.send")}</Button>{!me.data && <span className="text-xs text-muted-foreground">{t("a.loading")}</span>}</div></div>
      </>}
    </div>
  </Section>;
}

export function PageBusy({ label }: { label?: string }) {
  const { t } = useI18n();
  return <span className="inline-flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{label ?? t("a.loading")}</span>;
}

export function shortDate(value: Date | string | null | undefined) {
  const { locale } = useI18n();
  return fmtDate(value, locale);
}

/**
 * Pure formatter used from column definitions and mapped rows.
 *
 * This must not call a hook: callers intentionally invoke it while building
 * table cells, which can be conditional during the loading -> loaded render
 * transition. Components that already have a locale should pass it explicitly;
 * the document language is a safe fallback for existing call sites.
 */
export function compactTime(value: Date | string | null | undefined, locale?: "ar" | "en") {
  const currentLocale = locale ?? (typeof document !== "undefined" && document.documentElement.lang === "en" ? "en" : "ar");
  return <time dateTime={value ? new Date(value).toISOString() : undefined}>{fmtDateTime(value, currentLocale)}</time>;
}

export function Age({ value }: { value: Date | string | null | undefined }) {
  const { locale, L } = useI18n();
  return <span title={L("العمر منذ الإنشاء، وليس مؤشر التزام بخدمة.","Age since creation, not a service-level commitment.")}>{fmtRel(value, locale)}</span>;
}

export function StaffSectionLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="inline-flex items-center gap-1 rounded-md text-sm font-medium text-teal hover:underline">{children}<ArrowUpRight className="size-3.5 rtl:rotate-180" /></Link>;
}

/** How long an account has waited for review: plain under 24 h, amber to 48 h, red (overdue) after. */
export function WaitBadge({ since }: { since: string | Date | null | undefined }) {
  const { L, locale } = useI18n();
  const hours = waitHours(since);
  if (hours == null) return <span className="text-muted-foreground">—</span>;
  const level = waitLevel(hours);
  const text = formatWait(hours, locale === "ar" ? "ar" : "en");
  if (level === "ok") return <span data-wait="ok">{text}</span>;
  return <Tag tone={level === "late" ? "red" : "amber"}><span data-wait={level}>{level === "late" ? L(`متأخر · ${text}`, `Overdue · ${text}`) : text}</span></Tag>;
}

/** Staff summary of the verification wait: how many wait, the longest wait, overdue count, usual review time. */
export function VerificationWaitSummary({ className }: { className?: string }) {
  const { L, locale } = useI18n();
  const q = trpc.admin.verificationWait.useQuery(undefined, { refetchInterval: 60_000 });
  if (!q.data) return null;
  const w = q.data;
  const fmt = (h: number) => formatWait(h, locale === "ar" ? "ar" : "en");
  const item = (label: string, value: ReactNode, tone?: "late") => <div className={"rounded-xl border px-4 py-3 " + (tone === "late" ? "border-destructive/40 bg-destructive/5" : "border-border bg-card")}><p className="text-xs text-muted-foreground">{label}</p><p className={"mt-1 text-lg font-bold " + (tone === "late" ? "text-destructive" : "text-foreground")}>{value}</p></div>;
  return (
    <div className={"grid grid-cols-2 gap-3 lg:grid-cols-4 " + (className ?? "")} data-testid="verification-wait-summary">
      {item(L("بانتظار المراجعة", "Waiting for review"), <Num>{w.waiting}</Num>)}
      {item(L("أطول انتظار", "Longest wait"), w.oldestHours == null ? "—" : fmt(w.oldestHours), w.oldestHours != null && w.oldestHours >= w.lateHours ? "late" : undefined)}
      {item(L(`متأخر (أكثر من ${w.lateHours} ساعة)`, `Overdue (over ${w.lateHours} h)`), <Link href="/admin/verification?late=1" className="hover:underline" data-testid="wait-late-link"><Num>{w.late}</Num></Link>, w.late ? "late" : undefined)}
      {item(L("مدة المراجعة المعتادة (30 يوماً)", "Usual review time (30 days)"), w.typicalHours == null ? <span className="text-sm font-medium text-muted-foreground">{L(`مراجعات غير كافية (${w.samples})`, `Too few reviews (${w.samples})`)}</span> : fmt(w.typicalHours))}
    </div>
  );
}

/** Saved replies for tickets: inserts the reply in the conversation's language (the staff member can edit it before sending). */
export function CannedReplyPicker({ onPick }: { onPick: (text: string) => void }) {
  const { L, locale } = useI18n();
  const q = trpc.adminTools.cannedReplies.useQuery(undefined, { staleTime: 60_000 });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <div className="w-56" data-testid="canned-reply-picker">
      <SimpleSelect
        value=""
        onChange={(id) => { const r = list.find((x) => x.id === id); if (r) onPick(locale === "ar" ? r.bodyAr : r.bodyEn); }}
        ariaLabel={L("ردود جاهزة", "Saved replies")}
        placeholder={L("إدراج رد جاهز…", "Insert a saved reply…")}
        options={list.map((r) => ({ value: r.id, label: locale === "ar" ? r.titleAr : r.titleEn }))}
      />
    </div>
  );
}
