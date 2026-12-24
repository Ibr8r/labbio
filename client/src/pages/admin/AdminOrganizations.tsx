import { useState } from "react";
import { Link } from "wouter";
import { Bell, Building2, CheckCircle2, Clock, FileText, MessageSquareWarning, ShieldCheck, ShieldOff, XCircle } from "lucide-react";
import { fileUrl } from "@/lib/upload";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Num, PageHeader, Section, SimpleSelect, StatusBadge, Tag, RefNo } from "@/components/app/ui";
import { CapGate, ReasonDialog, RequiredSearch, ServerPager, useCan, type PagedRow } from "./_shared";

type OrgRow = PagedRow<"organizations">;

const TYPE_OPTS = ["all", "buyer_company", "provider_company", "supplier"] as const;
const VERIF_OPTS = ["all", "not_submitted", "pending", "needs_information", "verified", "rejected", "suspended", "expired"] as const;

function OrganizationsContent() {
  const { t, L, locale } = useI18n();
  const canReview = useCan("verification.review");
  const utils = trpc.useUtils();
  const [page, setPage] = useState(1);
  const [type, setType] = useState<(typeof TYPE_OPTS)[number]>("all");
  const [verificationStatus, setVerificationStatus] = useState<(typeof VERIF_OPTS)[number]>("all");
  // ?q= opens the list already filtered (the admin number search links here)
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [withinDays, setWithinDays] = useState(30);
  const [actionTarget, setActionTarget] = useState<{ org: OrgRow; decision: "approve" | "suspend" | "reinstate" | "reject" | "request_info" } | null>(null);
  const [docsFor, setDocsFor] = useState<OrgRow | null>(null);
  const [reason, setReason] = useState("");
  const [productsOrg, setProductsOrg] = useState<OrgRow | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string } | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const statsQ = trpc.admin.accountTypeStats.useQuery();
  const productsQ = trpc.admin.supplierProducts.useQuery({ orgId: productsOrg?.id ?? "" }, { enabled: Boolean(productsOrg) });
  const archiveMut = trpc.admin.archiveSupplierProduct.useMutation({
    onSuccess: async () => { toast.success(L("أُرشف المنتج وأُبلغ المورّد.", "Product archived and the supplier notified.")); setArchiveTarget(null); setArchiveReason(""); await utils.admin.supplierProducts.invalidate(); await utils.admin.organizations.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const orgsQ = trpc.admin.organizations.useQuery({
    page,
    pageSize: 25,
    type,
    verificationStatus,
    ...(q ? { q } : {}),
  });
  const expiryQ = trpc.admin.expiringVerifications.useQuery({ withinDays }, { enabled: canReview });

  const decideOrg = trpc.admin.setOrganizationStatus.useMutation({
    onSuccess: async () => {
      toast.success(L("تم تحديث حالة المنظمة وتسجيل القرار.", "Organization status updated and audited."));
      setActionTarget(null);
      setReason("");
      await utils.admin.organizations.invalidate();
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const remindMut = trpc.admin.sendRenewalReminder.useMutation({
    onSuccess: () => toast.success(L("أُرسل تذكير تجديد التوثيق للمزود.", "Renewal reminder sent to the provider.")),
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const orgTypeLabel = (v: string) =>
    v === "buyer_company"
      ? L("شركة مشتري", "Buyer company")
      : v === "supplier"
        ? L("تاجر ومورّد", "Merchant & supplier")
        : L("شركة مقدم خدمة", "Provider company");

  const orgColumns: Column<OrgRow>[] = [
    {
      key: "name",
      header: L("المنظمة / الشركة", "Organization"),
      searchValue: (o) => `${o.orgNo ?? ""} ${o.name} ${o.nameAr ?? ""} ${o.nameEn ?? ""} ${o.legalName ?? ""} ${o.email ?? ""} ${o.taxRegNo ?? ""} ${o.licenseNo ?? ""}`,
      cell: (o) => (
        <div className="min-w-48">
          <p className="font-semibold text-navy dark:text-white">{o.nameAr || o.name}</p>
          <p className="text-xs text-muted-foreground">{L("رقم الحساب", "Account no.")}: <RefNo no={o.orgNo} /></p>
          {o.nameEn && <p className="text-xs font-medium text-muted-foreground" dir="ltr">{o.nameEn}</p>}
          {o.legalName && o.legalName !== o.name && <p className="text-xs text-muted-foreground">{o.legalName}</p>}
          <p className="mt-0.5 text-xs text-muted-foreground" dir="ltr">
            {o.email ?? "—"}{o.taxRegNo ? ` · TRN: ${o.taxRegNo}` : ""}{o.licenseNo ? ` · LIC: ${o.licenseNo}` : ""}
          </p>
          {o.licenseExpiresAt && (
            <p className={`text-xs ${new Date(o.licenseExpiresAt).getTime() < Date.now() ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
              {L("انتهاء الرخصة", "Licence expires")}: {fmtDate(o.licenseExpiresAt, locale)}
            </p>
          )}
          {o.contactPersonName && <p className="text-xs text-muted-foreground">{L("المسؤول", "Responsible")}: {o.contactPersonName}{o.contactPersonTitle ? ` — ${o.contactPersonTitle}` : ""}</p>}
        </div>
      ),
    },
    {
      key: "type",
      header: L("النوع", "Type"),
      cell: (o) => <Tag tone={o.type === "supplier" ? "gold" : o.type === "provider_company" ? "teal" : "blue"}>{orgTypeLabel(o.type)}</Tag>,
    },
    {
      key: "status",
      header: t("a.status"),
      cell: (o) => (
        <div className="flex flex-wrap gap-1.5">
          <StatusBadge kind="verif" status={o.verificationStatus} />
          {o.status === "suspended" && <Tag tone="red">{L("معلّقة", "Suspended")}</Tag>}
        </div>
      ),
    },
    {
      key: "metrics",
      header: L("النشاط", "Activity"),
      cell: (o) => (
        <div className="flex flex-wrap gap-1.5 text-xs">
          <Tag><Num>{o.membersCount}</Num> {L("عضو", "members")}</Tag>
          <Tag><Num>{o.branchesCount}</Num> {L("فرع", "branches")}</Tag>
          {o.requestsCount > 0 && <Tag tone="blue"><Num>{o.requestsCount}</Num> {L("طلب", "requests")}</Tag>}
          {o.productsCount > 0 && <Tag tone="teal"><Num>{o.productsCount}</Num> {L("منتج", "products")}</Tag>}
          {o.supplier && <><Tag><Num>{o.supplier.warehouses}</Num> {L("مستودع", "warehouses")}</Tag><Tag tone="blue"><Num>{o.supplier.openOrders}</Num> {L("طلب مفتوح", "open orders")}</Tag><Tag tone="green"><Num>{o.supplier.completedOrders}</Num> {L("طلب مكتمل", "completed")}</Tag>{o.supplier.openReturns > 0 && <Tag tone="amber"><Num>{o.supplier.openReturns}</Num> {L("مرتجع مفتوح", "open returns")}</Tag>}</>}
          {o.type === "supplier" && <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setProductsOrg(o)}>{L("الكتالوج", "Catalog")}</Button>}
        </div>
      ),
    },
    {
      key: "provider",
      header: L("ملف المزود المرتبط", "Linked provider"),
      cell: (o) =>
        o.providerProfile ? (
          <Link href={`/admin/verification/${o.providerProfile.id}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-teal hover:underline">
            <ShieldCheck className="size-3.5" aria-hidden />
            {o.providerProfile.displayName}
          </Link>
        ) : (
          <Link href={`/admin/verification/org/${o.id}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-teal hover:underline">
            <ShieldCheck className="size-3.5" aria-hidden />
            {L("مراجعة توثيق المنشأة", "Review company verification")}
          </Link>
        ),
    },
    {
      key: "actions",
      header: t("a.actions"),
      cell: (o) =>
        canReview ? (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setDocsFor(o)}>
              <FileText className="size-3.5" aria-hidden />
              {L("المستندات", "Documents")}
            </Button>
            {["pending", "needs_information", "not_submitted"].includes(o.verificationStatus) && o.status !== "suspended" && (
              <>
                <Button size="sm" variant="outline" onClick={() => { setActionTarget({ org: o, decision: "request_info" }); setReason(""); }}>
                  <MessageSquareWarning className="size-3.5" aria-hidden />
                  {L("طلب معلومات", "Request info")}
                </Button>
                <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => { setActionTarget({ org: o, decision: "reject" }); setReason(""); }}>
                  <XCircle className="size-3.5" aria-hidden />
                  {L("رفض", "Reject")}
                </Button>
              </>
            )}
            {o.verificationStatus !== "verified" && o.status !== "suspended" && (
              <Button size="sm" variant="outline" onClick={() => { setActionTarget({ org: o, decision: "approve" }); setReason(""); }}>
                <CheckCircle2 className="size-3.5" aria-hidden />
                {L("اعتماد", "Verify")}
              </Button>
            )}
            {o.status !== "suspended" ? (
              <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => { setActionTarget({ org: o, decision: "suspend" }); setReason(""); }}>
                <ShieldOff className="size-3.5" aria-hidden />
                {L("تعليق", "Suspend")}
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => { setActionTarget({ org: o, decision: "reinstate" }); setReason(""); }}>
                <CheckCircle2 className="size-3.5" aria-hidden />
                {L("إعادة تفعيل", "Reinstate")}
              </Button>
            )}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
  ];

  type ExpiryRow = NonNullable<typeof expiryQ.data>[number];
  const expiryColumns: Column<ExpiryRow>[] = [
    {
      key: "provider",
      header: L("المزود / الشركة", "Provider"),
      cell: (p) => (
        <div>
          <Link href={`/admin/verification/${p.id}`} className="font-semibold text-navy hover:text-teal dark:text-white">
            {p.displayName}
          </Link>
          <p className="text-xs text-muted-foreground" dir="ltr">{p.userEmail ?? "—"}{p.licenseNo ? ` · ${p.licenseNo}` : ""}</p>
        </div>
      ),
    },
    { key: "status", header: t("a.status"), cell: (p) => <StatusBadge kind="verif" status={p.verificationStatus} /> },
    {
      key: "expires",
      header: L("تاريخ الانتهاء", "Expiry date"),
      sortValue: (p) => p.daysLeft,
      cell: (p) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs">{fmtDate(p.verificationExpiresAt, locale)}</span>
          <Tag tone={p.expired ? "red" : p.daysLeft <= 10 ? "amber" : "neutral"}>
            {p.expired ? L("منتهٍ", "Expired") : <>{L("متبقٍ", "Left")} <Num>{p.daysLeft}</Num> {t("u.perDay")}</>}
          </Tag>
        </div>
      ),
    },
    {
      key: "actions",
      header: t("a.actions"),
      cell: (p) => (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" disabled={remindMut.isPending} onClick={() => remindMut.mutate({ providerId: p.id })}>
            <Bell className="size-3.5" aria-hidden />
            {L("إرسال تذكير", "Send reminder")}
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/admin/verification/${p.id}`}>{t("a.details")}</Link>
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.organizations")}
        subtitle={L("إدارة شركات المشترين ومقدمي الخدمات والموردين ومتابعة انتهاء صلاحية التوثيق والتراخيص.", "Manage buyer companies, provider companies, suppliers, and upcoming verification expiries.")}
      />

      {statsQ.data && <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {[
          { k: L("مشترون أفراد", "Individual buyers"), v: statsQ.data.individualBuyers },
          { k: L("مستخدمو شركات مشترية", "Business-buyer users"), v: statsQ.data.businessBuyers },
          { k: L("مزودو خدمات", "Service providers"), v: statsQ.data.providers },
          { k: L("تجار وموردون", "Merchants & suppliers"), v: statsQ.data.suppliers },
          { k: L("مستخدمون بأكثر من نوع", "Users with 2+ types"), v: statsQ.data.multiType },
        ].map((x) => <div key={x.k} className="surface p-4"><p className="text-xs text-muted-foreground">{x.k}</p><p className="mt-1 text-2xl font-semibold"><Num>{x.v}</Num></p></div>)}
      </div>}

      <Dialog open={Boolean(productsOrg)} onOpenChange={(v) => { if (!v) setProductsOrg(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{L("كتالوج المورّد", "Supplier catalog")} — {productsOrg?.name}</DialogTitle></DialogHeader>
          {productsQ.isLoading ? <p className="text-sm text-muted-foreground">…</p> : !productsQ.data?.length ? <p className="text-sm text-muted-foreground">{L("لا توجد منتجات.", "No products.")}</p> :
            <ul className="divide-y divide-border text-sm">{productsQ.data.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span className="min-w-0"><span className="font-medium">{p.name}</span> {p.sku && <span className="text-xs text-muted-foreground" dir="ltr">{p.sku}</span>}</span><span className="flex items-center gap-2"><Tag tone={p.status === "active" ? "teal" : "neutral"}>{p.status}</Tag>{canReview && p.status !== "archived" && <Button size="sm" variant="outline" className="text-destructive" onClick={() => { setArchiveTarget({ id: p.id, name: p.name }); setArchiveReason(""); }}>{L("أرشفة", "Archive")}</Button>}</span></li>)}</ul>}
        </DialogContent>
      </Dialog>
      <ReasonDialog open={Boolean(archiveTarget)} onOpenChange={(v) => { if (!v) setArchiveTarget(null); }} title={`${L("أرشفة منتج", "Archive product")}: ${archiveTarget?.name ?? ""}`} description={L("يُسجَّل القرار في سجل التدقيق ويُبلَّغ مالك المنشأة بالسبب.", "The decision is audited and the business owner is told the reason.")} reason={archiveReason} setReason={setArchiveReason} min={5} pending={archiveMut.isPending} destructive onConfirm={() => { if (archiveTarget) archiveMut.mutate({ productId: archiveTarget.id, reason: archiveReason.trim() }); }} />

      <Tabs defaultValue="orgs" className="space-y-4">
        <TabsList>
          <TabsTrigger value="orgs" className="gap-1.5">
            <Building2 className="size-4" aria-hidden />
            {L("الشركات والموردون", "Organizations & suppliers")}
          </TabsTrigger>
          <TabsTrigger value="expiring" className="gap-1.5">
            <Clock className="size-4" aria-hidden />
            {L("انتهاء التوثيق", "Expiring verifications")}
            {expiryQ.data && expiryQ.data.length > 0 && <Tag tone="amber" className="ms-1"><Num>{expiryQ.data.length}</Num></Tag>}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="orgs">
          <Section title={L("سجل الشركات والموردين", "Registered organizations")}>
            <div className="mb-4 flex flex-col gap-3">
              <RequiredSearch
                value={q}
                onSearch={(v) => { setQ(v); setPage(1); }}
                placeholder={L("ابحث باسم الشركة أو البريد أو الرقم الضريبي", "Search by name, email, or TRN")}
                busy={orgsQ.isFetching}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <SimpleSelect
                  value={type}
                  onChange={(v) => { setType(v as (typeof TYPE_OPTS)[number]); setPage(1); }}
                  options={TYPE_OPTS.map((opt) => ({ value: opt, label: opt === "all" ? L("كل الأنواع", "All types") : orgTypeLabel(opt) }))}
                  ariaLabel={L("نوع المنظمة", "Organization type")}
                />
                <SimpleSelect
                  value={verificationStatus}
                  onChange={(v) => { setVerificationStatus(v as (typeof VERIF_OPTS)[number]); setPage(1); }}
                  options={VERIF_OPTS.map((opt) => ({ value: opt, label: opt === "all" ? L("كل حالات التوثيق", "All verification statuses") : t(`st.verif.${opt}`) }))}
                  ariaLabel={t("a.status")}
                />
              </div>
            </div>
            {orgsQ.error ? (
              <ErrorState error={orgsQ.error} onRetry={() => void orgsQ.refetch()} />
            ) : (
              <>
                <DataTable mobileCards
                  data={orgsQ.data?.items}
                  columns={orgColumns}
                  rowKey={(o) => o.id}
                  isLoading={orgsQ.isLoading}
                  exportName="admin-organizations"
                  initialPageSize={25}
                  pageSizeOptions={[25]}
                  emptyTitle={L("لا توجد شركات مطابقة", "No matching organizations")}
                />
                {orgsQ.data && <ServerPager total={orgsQ.data.total} page={page} pageSize={25} onPage={setPage} busy={orgsQ.isFetching} />}
              </>
            )}
          </Section>
        </TabsContent>

        <TabsContent value="expiring">
          <Section
            title={L("توثيقات قريبة الانتهاء أو منتهية", "Expiring or expired verifications")}
            actions={
              <SimpleSelect
                className="w-44"
                value={String(withinDays)}
                onChange={(v) => setWithinDays(Number(v) || 30)}
                options={[
                  { value: "14", label: L("خلال 14 يوماً", "Within 14 days") },
                  { value: "30", label: L("خلال 30 يوماً", "Within 30 days") },
                  { value: "60", label: L("خلال 60 يوماً", "Within 60 days") },
                  { value: "90", label: L("خلال 90 يوماً", "Within 90 days") },
                ]}
                ariaLabel={L("نطاق الأيام", "Days window")}
              />
            }
          >
            {!canReview ? (
              <p className="text-sm text-muted-foreground">{L("يلزم دور مراجعة التوثيق لعرض هذه القائمة.", "Verification review permission is required.")}</p>
            ) : expiryQ.error ? (
              <ErrorState error={expiryQ.error} onRetry={() => void expiryQ.refetch()} />
            ) : (
              <DataTable mobileCards
                data={expiryQ.data}
                columns={expiryColumns}
                rowKey={(p) => p.id}
                isLoading={expiryQ.isLoading}
                exportName="admin-expiring-verifications"
                initialPageSize={25}
                pageSizeOptions={[25, 50]}
                emptyTitle={L("لا توجد توثيقات قريبة الانتهاء", "No verifications expiring soon")}
                empty={L("جميع المزودين الموثقين حالياً ضمن فترة صلاحية آمنة.", "All verified providers are within a safe validity window.")}
              />
            )}
          </Section>
        </TabsContent>
      </Tabs>

      <ReasonDialog
        open={Boolean(actionTarget)}
        onOpenChange={(open) => { if (!open) setActionTarget(null); }}
        title={
          actionTarget?.decision === "suspend"
            ? L("تعليق المنظمة", "Suspend organization")
            : actionTarget?.decision === "reinstate"
              ? L("إعادة تفعيل المنظمة", "Reinstate organization")
              : actionTarget?.decision === "reject"
                ? L("رفض توثيق المنظمة — اكتب السبب ليظهر للشركة", "Reject verification — the reason is shown to the company")
                : actionTarget?.decision === "request_info"
                  ? L("طلب معلومات إضافية — اكتب المطلوب", "Request more information — say what is needed")
                  : L("اعتماد توثيق المنظمة", "Verify organization")
        }
        description={actionTarget?.org.name}
        reason={reason}
        setReason={setReason}
        destructive={actionTarget?.decision === "suspend" || actionTarget?.decision === "reject"}
        pending={decideOrg.isPending}
        onConfirm={() => {
          if (!actionTarget) return;
          decideOrg.mutate({ orgId: actionTarget.org.id, decision: actionTarget.decision, reason: reason.trim() });
        }}
      />
      <OrgDocsDialog org={docsFor} onClose={() => setDocsFor(null)} />
    </div>
  );
}

function OrgDocsDialog({ org, onClose }: { org: { id: string; name: string; nameAr?: string | null; nameEn?: string | null } | null; onClose: () => void }) {
  const { L, locale } = useI18n();
  const docs = trpc.admin.organizationDocuments.useQuery({ orgId: org?.id ?? "" }, { enabled: Boolean(org) });
  const label: Record<string, string> = { trade_license: L("الرخصة التجارية", "Trade licence"), identity: L("هوية المسؤول", "Responsible person's ID"), insurance: L("تأمين", "Insurance"), certification: L("شهادة", "Certificate"), other: L("أخرى", "Other") };
  return (
    <Dialog open={Boolean(org)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{L("مستندات التوثيق", "Verification documents")} — {org ? (locale === "ar" ? org.nameAr || org.name : org.nameEn || org.name) : ""}</DialogTitle></DialogHeader>
        {docs.isLoading ? <p className="text-sm text-muted-foreground">…</p> : !docs.data?.length ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{L("لم ترفع الشركة مستندات بعد.", "The company has not uploaded documents yet.")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {docs.data.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2.5 text-sm">
                <FileText className="size-4 text-muted-foreground" aria-hidden />
                <span className="flex-1">{label[d.type] ?? d.type} <span className="text-xs text-muted-foreground">· {fmtDate(d.createdAt, locale)}</span></span>
                <a className="text-xs font-semibold text-teal-700 underline dark:text-teal-300" href={fileUrl(d.id)} target="_blank" rel="noreferrer">{L("فتح (يُسجَّل)", "Open (logged)")}</a>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function AdminOrganizations() {
  return (
    <CapGate cap="users.manage">
      <OrganizationsContent />
    </CapGate>
  );
}
