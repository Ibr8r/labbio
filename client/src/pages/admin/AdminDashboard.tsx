import { useState } from "react";
import { Search as SearchIcon } from "lucide-react";
import { ClipboardList, FileText, Flag, Gavel, Headphones, ShieldCheck, Users, Wallet } from "lucide-react";
import { Link } from "wouter";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtNum } from "@/lib/format";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Money, Note, Num, RefNo, PageHeader, PageSkeleton, Section, StatCard, StatusBadge, Tag } from "@/components/app/ui";
import { WeeklyTrends } from "./WeeklyTrends";
import { CapGate, Age, StaffSectionLink, VerificationWaitSummary, WaitBadge, accountTypeLabel, roleListLabel, compactTime, useCan, type PagedRow } from "./_shared";
import { auditActionLabel } from "./auditLabels";

const INTEGRATION_KEYS = ["paymentsOnline", "aiAssistant", "emailNotifications", "pushNotifications", "smsWhatsApp", "twoFactor"] as const;

const KIND_LABEL: Record<string, [string, string]> = {
  account: ["حساب مستخدم", "User account"], buyer_company: ["شركة مشترية", "Buyer company"], provider_company: ["شركة مزوّد", "Provider company"], supplier: ["تاجر / مورّد", "Merchant"],
  provider: ["ملف مزوّد", "Provider profile"], request: ["طلب", "Request"], auction: ["مزاد", "Auction"], tender: ["مناقصة", "Tender"], quote: ["عرض سعر", "Offer"], award: ["ترسية", "Award"],
  contract: ["عقد / أمر شراء", "Contract / PO"], project: ["مشروع", "Project"], invoice: ["فاتورة", "Invoice"], payment: ["دفعة", "Payment"], receipt: ["إيصال استلام", "Receipt"],
  return: ["مرتجع", "Return"], dispute: ["نزاع", "Dispute"], ticket: ["تذكرة دعم", "Support ticket"],
};

/** One box that tells staff what any LAB-… number is and opens it. */
function FindByNumber() {
  const { L } = useI18n();
  const [text, setText] = useState("");
  const [no, setNo] = useState("");
  const res = trpc.admin.findByNumber.useQuery({ no }, { enabled: no.length >= 5 || /^\d+$/.test(no) });
  return <Section title={L("ابحث برقم", "Find by number")} description={L("أدخل رقم حساب (مثل K7X4M2Q، أو 00307 للحسابات القديمة: مستخدم أو شركة أو مزوّد أو تاجر) أو رقم سجل يبدأ بـ LAB- (طلب، مزاد، مناقصة، عرض، عقد، فاتورة، …) لتعرف ما هو وتفتحه.", "Enter an account number (e.g. K7X4M2Q, or 00307 for older accounts: user, company, provider or merchant) or a LAB-… record number (request, auction, tender, offer, contract, invoice, …) to see what it is and open it.")}>
    <form className="flex flex-wrap gap-2" data-testid="find-by-number" onSubmit={(e) => { e.preventDefault(); setNo(text.trim()); }}>
      <label htmlFor="find-no" className="sr-only">{L("الرقم", "Number")}</label>
      <input id="find-no" dir="ltr" value={text} onChange={(e) => setText(e.target.value)} placeholder="K7X4M2Q · LAB-REQ-2026-000001" className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-sm" />
      <button type="submit" className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-teal px-4 text-sm font-medium text-white"><SearchIcon className="size-4" />{L("ابحث", "Find")}</button>
    </form>
    {no.length > 0 && no.length < 5 && !/^\d+$/.test(no) ? <p className="mt-3 text-sm text-muted-foreground">{L("الرقم قصير جداً.", "That number is too short.")}</p> : null}
    {res.isFetching ? <p className="mt-3 text-sm text-muted-foreground">{L("جارٍ البحث…", "Searching…")}</p> : null}
    {res.error ? <p className="mt-3 text-sm text-destructive">{res.error.message}</p> : null}
    {res.data && !res.isFetching ? (res.data.length === 0
      ? <p className="mt-3 text-sm text-muted-foreground" data-testid="find-none">{L("لا يوجد سجل بهذا الرقم.", "No record has this number.")}</p>
      : <ul className="mt-3 divide-y divide-border rounded-lg border border-border" data-testid="find-results">{res.data.map((r) => <li key={r.kind + r.number} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <div className="min-w-0"><Tag tone="teal">{L(...(KIND_LABEL[r.kind] ?? [r.kind, r.kind]))}</Tag> <RefNo no={r.number} /> <span className="ms-2 text-sm">{r.title}</span></div>
          <Link href={r.href} className="text-sm font-medium text-teal hover:underline">{L("فتح", "Open")}</Link>
        </li>)}</ul>) : null}
  </Section>;
}

function DashboardContent() {
  const { t, L, sys } = useI18n();
  const canReview = useCan("verification.review");
  const canReports = useCan("reports.view");
  const canDisputes = useCan("disputes.manage");
  const canSupport = useCan("support.manage");
  const canAudit = useCan("audit.view");
  const canFlags = useCan("flags.manage");
  const dashboard = trpc.admin.dashboard.useQuery();
  const queue = trpc.admin.verificationQueue.useQuery({ page: 1, pageSize: 5, status: "pending" }, { enabled: canReview });
  const disputes = trpc.dispute.list.useQuery({ mine: false, page: 1, pageSize: 5 }, { enabled: canDisputes });
  const tickets = trpc.admin.tickets.useQuery({ page: 1, pageSize: 5, status: "all" }, { enabled: canSupport });
  const audit = trpc.admin.audit.useQuery({ page: 1, pageSize: 5 }, { enabled: canAudit });
  const info = trpc.catalog.publicInfo.useQuery();
  const d = dashboard.data;
  const refresh = () => { void dashboard.refetch(); if (canReview) void queue.refetch(); if (canDisputes) void disputes.refetch(); if (canSupport) void tickets.refetch(); if (canAudit) void audit.refetch(); void info.refetch(); };

  if (dashboard.isLoading) return <PageSkeleton />;
  if (dashboard.error) return <ErrorState error={dashboard.error} onRetry={refresh} />;
  if (!d) return null;

  const verificationColumns : Column<PagedRow<"verificationQueue">>[] = [
    { key: "provider", header: L("الحساب", "Account"), cell: (r: PagedRow<"verificationQueue">) => <Link href={r.href} className="font-medium text-teal hover:underline">{r.displayName}</Link> },
    { key: "type", header: L("النوع", "Type"), cell: (r: PagedRow<"verificationQueue">) => accountTypeLabel(r.accountType, L) },
    { key: "status", header: t("a.status"), cell: (r: PagedRow<"verificationQueue">) => <StatusBadge kind="verif" status={r.verificationStatus} /> },
    { key: "wait", header: L("ينتظر منذ", "Waiting for"), cell: (r: PagedRow<"verificationQueue">) => <WaitBadge since={r.waitingSince} /> },
    { key: "docs", header: L("المستندات", "Documents"), cell: (r: PagedRow<"verificationQueue">) => <span>{t("a.total")} <Num>{r.docCounts.total}</Num> · {L("معلّق", "Pending")} <Num>{r.docCounts.pending}</Num></span> },
  ];
  const disputeColumns : Column<PagedRow<"dispute.list">>[] = [
    { key: "number", header: L("رقم النزاع", "Dispute number"), cell: (r: PagedRow<"dispute.list">) => <Num className="font-medium">{r.disputeNo}</Num> },
    { key: "status", header: t("a.status"), cell: (r: PagedRow<"dispute.list">) => <StatusBadge kind="dispute" status={r.status} /> },
    { key: "opened", header: L("فتح بواسطة", "Opened by"), cell: (r: PagedRow<"dispute.list">) => <span>{L("المستخدم", "User")} <Num>{r.openedByUserId}</Num></span> },
    { key: "age", header: L("العمر منذ الإنشاء", "Age since opened"), cell: (r: PagedRow<"dispute.list">) => <Age value={r.createdAt} /> },
  ];
  const ticketColumns : Column<PagedRow<"tickets">>[] = [
    { key: "number", header: L("رقم التذكرة", "Ticket number"), cell: (r: PagedRow<"tickets">) => <Num className="font-medium">{r.ticketNo}</Num> },
    { key: "subject", header: L("الموضوع", "Subject"), cell: (r: PagedRow<"tickets">) => sys(r.subject) },
    { key: "user", header: L("المستخدم", "User"), cell: (r: PagedRow<"tickets">) => r.user?.name ?? <>{L("المستخدم", "User")} <Num>{r.userId}</Num></> },
    { key: "status", header: t("a.status"), cell: (r: PagedRow<"tickets">) => <StatusBadge kind="ticket" status={r.status} /> },
  ];
  const auditColumns : Column<PagedRow<"audit">>[] = [
    { key: "time", header: L("الوقت", "Time"), cell: (r: PagedRow<"audit">) => compactTime(r.createdAt) },
    { key: "action", header: L("الإجراء", "Action"), cell: (r: PagedRow<"audit">) => <span title={r.action}>{auditActionLabel(r.action, L)}</span> },
    { key: "actor", header: L("منفّذ الإجراء", "Actor"), cell: (r: PagedRow<"audit">) => <span>{r.actorUserId ? (r.actorName ?? `#${r.actorUserId}`) : L("النظام", "System")}{r.actorRole ? <span className="text-xs text-muted-foreground"> · {roleListLabel(r.actorRole, L)}</span> : null}</span> },
    { key: "entity", header: L("السجل", "Entity"), cell: (r: PagedRow<"audit">) => <span>{r.entityType} <Num>{r.entityId ?? "—"}</Num></span> },
  ];

  return <div className="space-y-6">
    <PageHeader title={t("nav.dashboard")} subtitle={L("متابعة التوثيق والنزاعات والدعم والضبط التشغيلي من البيانات الفعلية.","Monitor verification, disputes, support, and platform operations using live data.")} actions={<div className="flex flex-wrap gap-2"><StaffSectionLink href="/admin/requests">{t("nav.adminRequests")}</StaffSectionLink><StaffSectionLink href="/admin/organizations">{t("nav.organizations")}</StaffSectionLink><StaffSectionLink href="/admin/operations">{t("nav.operations")}</StaffSectionLink><StaffSectionLink href="/admin/broadcast">{t("nav.broadcast")}</StaffSectionLink></div>} badge={<Tag tone="teal"><ShieldCheck className="size-3.5" />{L("بيانات حيّة", "Live data")}</Tag>} />
    <Note tone="privacy" title={t("ad.liveData")}><p>{L("القيم التالية هي ما أعاده الخادم فعلاً، دون جمع أو قيم تقريبية من المتصفح.","The values below are exactly what the server returned, with no browser-side aggregation or estimates.")}</p></Note>
    <FindByNumber />
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label={t("nav.users")} value={<Num>{fmtNum(d.users)}</Num>} icon={<Users className="size-5" />} />
      <StatCard label={L("مزودو الخدمة", "Service providers")} value={<Num>{fmtNum(d.providers)}</Num>} icon={<ShieldCheck className="size-5" />} />
      <StatCard label={L("طلبات خارج المسودات", "Requests excluding drafts")} value={<Num>{fmtNum(d.requests)}</Num>} hint={<>{L("منشورة الآن:","Published now:")} <Num>{d.published}</Num></>} icon={<ClipboardList className="size-5" />} />
      <StatCard label={L("العروض النشطة", "Active offers")} value={<Num>{fmtNum(d.quotes)}</Num>} icon={<FileText className="size-5" />} />
      <StatCard label={L("ترسيات نشطة", "Active awards")} value={<Num>{fmtNum(d.awards)}</Num>} icon={<Gavel className="size-5" />} />
      <StatCard label={L("مشاريع غير ملغاة", "Non-cancelled projects")} value={<Num>{fmtNum(d.projects)}</Num>} hint={<>{L("مكتملة:","Completed:")} <Num>{d.completed}</Num></>} icon={<ClipboardList className="size-5" />} />
      <StatCard label={L("قيمة الترسيات النشطة بالدرهم", "Active award value in AED")} value={<Money value={d.gmvAed} currency="AED" />} hint={L("مجموع الترسيات النشطة بالدرهم فقط؛ ليس GMV ولا نقداً مستلماً أو إيراداً للمنصة.","Sum of active AED awards only; not GMV, cash received, or platform revenue.")} icon={<Wallet className="size-5" />} tone="teal" />
      <StatCard label={L("مستندات بانتظار المراجعة", "Documents awaiting review")} value={<Num>{fmtNum(d.docsPending)}</Num>} hint={L("ملفات توثيق المزودين بانتظار المراجعة، بخلاف حالة الملف الشخصي.","Provider verification files awaiting review; distinct from the profile status.")} icon={<FileText className="size-5" />} />
      <StatCard label={L("نزاعات مفتوحة", "Open disputes")} value={<Num>{fmtNum(d.disputesOpen)}</Num>} icon={<Gavel className="size-5" />} tone="danger" />
      <StatCard label={L("تذاكر دعم غير مغلقة", "Unclosed support tickets")} value={<Num>{fmtNum(d.ticketsOpen)}</Num>} icon={<Headphones className="size-5" />} />
      <StatCard label={L("ملفات انتظار توثيق", "Verification profiles waiting")} value={<Num>{fmtNum(d.pendingVerif)}</Num>} hint={L("بانتظار المراجعة أو معلومات إضافية.","Pending review or additional information.")} icon={<ShieldCheck className="size-5" />} tone="gold" />
      <StatCard label={L("أحداث إشعارات فاشلة", "Failed notification events")} value={<Num>{fmtNum(d.outboxFailed)}</Num>} hint={L("أحداث صندوق الإرسال ذات الحالة failed. ليست تأكيداً بأن قناة الإرسال مفعّلة.","Outbox events with status failed, not proof that a notification channel is enabled.")} icon={<Flag className="size-5" />} tone={d.outboxFailed ? "danger" : "default"} />
    </div>
    {canReports && <WeeklyTrends />}
    <div className="grid min-w-0 gap-6 xl:grid-cols-2">
      <Section title={L("قائمة انتظار التوثيق", "Verification queue")} actions={canReview && <StaffSectionLink href="/admin/verification">{t("nav.verification")}</StaffSectionLink>}>
        {canReview && <VerificationWaitSummary className="mb-4" />}
        {canReview ? <DataTable data={queue.data?.items} columns={verificationColumns} rowKey={(r) => r.id} isLoading={queue.isLoading} error={queue.error} onRetry={() => void queue.refetch()} empty={L("لا توجد ملفات توثيق بانتظار المراجعة.","No accounts are awaiting verification.")} dense initialPageSize={5} pageSizeOptions={[5]} /> : <p className="text-sm text-muted-foreground">{L("يلزم دور مشرف أو مدير منصة لمراجعة التوثيق.","A supervisor or super admin role is required to review verification.")}</p>}
        {queue.data && queue.data.total > queue.data.items.length && <div className="mt-3"><StaffSectionLink href="/admin/verification">{L("عرض بقية ملفات الانتظار","View the rest of the queue")}</StaffSectionLink></div>}
      </Section>
      <Section title={L("النزاعات المفتوحة", "Open disputes")} actions={canDisputes && <StaffSectionLink href="/admin/disputes">{t("nav.disputes")}</StaffSectionLink>}>
        {canDisputes ? <DataTable data={disputes.data?.items} columns={disputeColumns} rowKey={(r) => r.id} isLoading={disputes.isLoading} error={disputes.error} onRetry={() => void disputes.refetch()} empty={L("لا توجد نزاعات مسجلة.","No disputes are recorded.")} dense initialPageSize={5} pageSizeOptions={[5]} /> : <p className="text-sm text-muted-foreground">{L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.")}</p>}
      </Section>
      <Section title={L("تذاكر الدعم", "Support tickets")} actions={canSupport && <StaffSectionLink href="/admin/tickets">{t("nav.tickets")}</StaffSectionLink>}>
        {canSupport ? <DataTable data={tickets.data?.items} columns={ticketColumns} rowKey={(r) => r.id} isLoading={tickets.isLoading} error={tickets.error} onRetry={() => void tickets.refetch()} empty={L("لا توجد تذاكر مسجلة.","No support tickets are recorded.")} dense initialPageSize={5} pageSizeOptions={[5]} /> : <p className="text-sm text-muted-foreground">{L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.")}</p>}
      </Section>
      <Section title={L("آخر نشاط التدقيق", "Recent audit activity")} actions={canAudit && <StaffSectionLink href="/admin/audit">{t("nav.audit")}</StaffSectionLink>}>
        {canAudit ? <DataTable data={audit.data?.items} columns={auditColumns} rowKey={(r) => r.id} isLoading={audit.isLoading} error={audit.error} onRetry={() => void audit.refetch()} empty={L("لا توجد سجلات تدقيق.","No audit records.")} dense initialPageSize={5} pageSizeOptions={[5]} /> : <p className="text-sm text-muted-foreground">{L("دور موظفك لا يسمح بهذا الإجراء.","Your staff role cannot perform this action.")}</p>}
      </Section>
    </div>
    <Section title={L("حالة تكاملات الميزات", "Feature integration status")} description={L("تُعرض الحالات الفعلية من معلومات المنصة العامة، وليست توصيات للتفعيل.","Actual statuses from public platform information, not recommendations to enable features.")} actions={canFlags && <StaffSectionLink href="/admin/flags">{t("nav.flags")}</StaffSectionLink>}>
      {info.error ? <ErrorState error={info.error} onRetry={() => void info.refetch()} /> : info.isLoading ? <p className="text-sm text-muted-foreground">{t("a.loading")}</p> : info.data && <div className="space-y-4"><div className="flex flex-wrap gap-2">{INTEGRATION_KEYS.map((key) => <Tag key={key} tone={info.data.integrations[key] ? "teal" : "neutral"}>{L({ paymentsOnline: "المدفوعات الإلكترونية", aiAssistant: "قراءة الطلب الذكي بالذكاء الاصطناعي", emailNotifications: "إشعارات البريد", pushNotifications: "الإشعارات المنبثقة", smsWhatsApp: "SMS / WhatsApp", twoFactor: "التحقق الثنائي" }[key], { paymentsOnline: "Online payments", aiAssistant: "AI reading of smart requests", emailNotifications: "Email notifications", pushNotifications: "Push notifications", smsWhatsApp: "SMS / WhatsApp", twoFactor: "Two-factor authentication" }[key])}: {info.data.integrations[key] ? t("flags.on") : t("flags.off")}</Tag>)}</div><Note tone="warn" title={t("ad.externalReq")}><p>{L("الدفع الإلكتروني يحتاج مزود دفع مرخصاً، ومفاتيح لبيئة الاختبار ثم الإنتاج، وروابط إشعارات من مزود الدفع. قراءة الطلب الذكي بالذكاء الاصطناعي تحتاج مفتاح نموذج مهيأً وتبقى خلف علم. البريد، وإشعارات الهاتف والمتصفح، والرسائل النصية وواتساب، والتحقق الثنائي تحتاج مزودي تكامل وإعدادات حقيقية. تفعيل علم لا يثبت أن التكامل جاهز.","Online payments need a licensed PSP, sandbox and production keys, and webhooks. AI needs a configured model and remains flag-gated. Email, push, SMS/WhatsApp, and two-factor authentication need real providers and configuration. Enabling a flag does not prove an integration is ready.")}</p></Note><p className="text-xs text-muted-foreground">{L("تبقى خطط الاشتراك والإيرادات والتوسع معطلة عند الإطلاق.","Subscription plans, revenue features, and expansion remain off at launch.")}</p>{!canFlags && <p className="text-xs text-muted-foreground">{L("عرض الحالة فقط؛ دور موظفك لا يسمح بتغيير الأعلام.","Status only; your staff role cannot change flags.")}</p>}</div>}
    </Section>
  </div>;
}

export default function AdminDashboard() {
  return <CapGate cap="reports.view"><DashboardContent /></CapGate>;
}
