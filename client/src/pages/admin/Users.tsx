import { useState } from "react";
import { toast } from "sonner";
import { UsersRound } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, KV, Note, Num, PageHeader, Section, SimpleSelect, Spinner, RefNo, StatusBadge, Tag } from "@/components/app/ui";
import { UserTimelineDialog } from "./UserTimeline";
import { accountStatusLabel, appRoleLabel, CapGate, useCan, ReasonDialog, RequiredSearch, ServerPager, compactTime, usePlatformAdmin, type PagedRow } from "./_shared";

type UserRow = PagedRow<"users">;
type StaffRole = "support" | "supervisor" | "super_admin";
const STAFF_ROLES: StaffRole[] = ["support", "supervisor", "super_admin"];
const BASE_ROLE_FILTERS = ["user", "admin", ...STAFF_ROLES, "buyer_individual", "company_employee", "provider_individual", "provider_company", "supplier"];

function UserDirectory() {
  const { t, L, sys } = useI18n();
  const me = useMe();
  const platformAdmin = usePlatformAdmin();
  const utils = trpc.useUtils();
  // ?q= opens the list already filtered (the admin number search links here)
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [status, setStatus] = useState("all");
  const [staffOnly, setStaffOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.users.useQuery({ page, pageSize, q: q || undefined, status: status as "all" | "active" | "suspended" | "closed", staffOnly });
  const [rolesUser, setRolesUser] = useState<UserRow | null>(null);
  const [accountsUser, setAccountsUser] = useState<UserRow | null>(null);
  const [timelineUser, setTimelineUser] = useState<UserRow | null>(null);
  const canAudit = useCan("audit.view");
  const [statusUser, setStatusUser] = useState<UserRow | null>(null);
  const [nextStatus, setNextStatus] = useState("active");
  const [reason, setReason] = useState("");
  const [staffDialog, setStaffDialog] = useState<{ user: UserRow; grant: boolean } | null>(null);
  const [staffRole, setStaffRole] = useState<StaffRole>("support");
  const setStatusMutation = trpc.admin.setUserStatus.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setStatusUser(null); setReason(""); void utils.admin.users.invalidate(); void utils.admin.audit.invalidate(); void utils.admin.dashboard.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const grantMutation = trpc.admin.grantStaffRole.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setStaffDialog(null); setReason(""); void utils.admin.users.invalidate(); void utils.admin.audit.invalidate(); void utils.me.bootstrap.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const refresh = () => void query.refetch();
  const columns : Column<UserRow>[] = [
    { key: "accountNo", header: L("رقم الحساب", "Account no."), cell: (r: UserRow) => <div className="space-y-0.5"><RefNo no={r.accountNo} />{r.provider?.providerNo && <div><RefNo no={r.provider.providerNo} className="text-muted-foreground" /></div>}</div>, csv: (r: UserRow) => r.accountNo ?? "", sortValue: (r: UserRow) => r.accountNo ?? "" },
    { key: "name", header: L("الاسم", "Name"), cell: (r: UserRow) => sys(r.name) || "—", csv: (r: UserRow) => r.name ?? "", sortValue: (r: UserRow) => r.name ?? "" },
    { key: "email", header: L("البريد الإلكتروني", "Email"), cell: (r: UserRow) => <span dir="ltr">{r.email ?? "—"}</span>, csv: (r: UserRow) => r.email ?? "", sortValue: (r: UserRow) => r.email ?? "" },
    { key: "phone", header: L("الموبايل", "Mobile"), cell: (r: UserRow) => <span dir="ltr">{r.phone ?? "—"}</span>, csv: (r: UserRow) => r.phone ?? "", sortValue: (r: UserRow) => r.phone ?? "" },
    { key: "role", header: L("الدور", "Role"), cell: (r: UserRow) => <div className="flex max-w-xs flex-wrap gap-1"><Tag>{appRoleLabel(r.role, L)}</Tag>{distinctRoles(r).map(({ role, count, suspended }) => <Tag key={role} tone={suspended ? "neutral" : STAFF_ROLES.includes(role as StaffRole) ? "teal" : "neutral"}>{appRoleLabel(role, L)}{count > 1 ? ` ×${count}` : ""}</Tag>)}</div>, csv: (r: UserRow) => [r.role, ...r.roles.map((role) => `${role.role}:${role.status}${role.orgId ? `:${role.orgId}` : ""}`)].join(" | "), sortValue: (r: UserRow) => r.role },
    { key: "status", header: t("a.status"), cell: (r: UserRow) => <Tag tone={r.status === "active" ? "green" : "red"}>{accountStatusLabel(r.status, L)}</Tag>, csv: (r: UserRow) => r.status },
    { key: "created", header: L("تاريخ الإنشاء", "Created"), cell: (r: UserRow) => compactTime(r.createdAt), csv: (r: UserRow) => new Date(r.createdAt).toISOString(), sortValue: (r: UserRow) => new Date(r.createdAt).getTime() },
    { key: "signed", header: L("آخر دخول", "Last signed in"), cell: (r: UserRow) => compactTime(r.lastSignedIn), csv: (r: UserRow) => new Date(r.lastSignedIn).toISOString(), sortValue: (r: UserRow) => new Date(r.lastSignedIn).getTime() },
    { key: "actions", header: t("a.actions"), cell: (r: UserRow) => <div className="flex min-w-max flex-wrap gap-1"><Button size="sm" variant="outline" onClick={() => setRolesUser(r)}>{L("الأدوار","Roles")}</Button><Button size="sm" variant="outline" onClick={() => setAccountsUser(r)}>{L("الحسابات","Accounts")}</Button>{canAudit && <Button size="sm" variant="outline" onClick={() => setTimelineUser(r)} data-testid="user-timeline-open">{L("سجل النشاط","Activity")}</Button>}<Button size="sm" variant="outline" disabled={r.id === me.data?.user.id || (r.role === "admin" && !platformAdmin && r.status === "active")} title={r.id === me.data?.user.id ? L("لا يمكنك تغيير حالة حسابك.","You cannot change your own account status.") : r.role === "admin" && !platformAdmin && r.status === "active" ? L("يلزم دور مدير منصة لتغيير حالة حساب admin.","A platform-admin role is required to change a legacy admin account's status.") : undefined} onClick={() => { if (r.id !== me.data?.user.id) { setStatusUser(r); setNextStatus(r.status); setReason(""); } }}>{L("الحالة","Status")}</Button>{platformAdmin && <Button size="sm" variant="outline" disabled={r.id === me.data?.user.id} title={r.id === me.data?.user.id ? L("لا يمكنك تغيير دورك الموظفي.","You cannot change your own staff role.") : undefined} onClick={() => { if (r.id !== me.data?.user.id) { setStaffDialog({ user: r, grant: true }); setStaffRole("support"); setReason(""); } }}>{L("أدوار الموظفين","Staff roles")}</Button>}</div> },
  ];
  const targetRoleDisabled = statusUser?.role === "admin" && !platformAdmin && nextStatus !== "active";
  const statusBusy = setStatusMutation.isPending || grantMutation.isPending;
  return <div className="space-y-6">
    <PageHeader title={t("nav.users")} subtitle={L("بحث المستخدمين وإدارة حالات الحسابات ومراجعة الأدوار. تغيير دور الموظفين لمديري المنصة فقط.","Search users, manage account status, and review roles. Only platform admins can change staff roles.")} badge={<UsersRound className="size-5 text-teal" />} />
    <Section title={L("بحث المستخدمين","User search")}>
      <div className="flex flex-wrap items-center gap-3"><RequiredSearch value={q} busy={query.isFetching} onSearch={(value) => { setQ(value); setPage(1); }} placeholder={L("الاسم أو البريد أو الموبايل أو رقم الحساب","Name, email, mobile or account number")} /><SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "all", label: L("كل الحالات","All statuses") }, { value: "active", label: L("نشط","Active") }, { value: "suspended", label: L("موقوف","Suspended") }, { value: "closed", label: L("مغلق","Closed") }]} ariaLabel={L("حالة الحساب","Account status")} className="sm:w-44" /><label className="flex items-center gap-2 text-sm"><Checkbox checked={staffOnly} onCheckedChange={(checked) => { setStaffOnly(checked === true); setPage(1); }} disabled={query.isFetching} />{L("الموظفون فقط","Staff only")}</label></div>
      <p className="mt-3 text-xs text-muted-foreground">{L("البحث بالاسم والبريد ورقم الموبايل والحالة والموظفين يشمل كل المستخدمين. مرشح الدور أدناه يعمل على الصفحة المعروضة فقط.","Search by name, email, mobile number, status and staff covers all users. The role filter below applies to the current page only.")}</p>
    </Section>
    <DataTable mobileCards data={query.data?.items} columns={columns} rowKey={(r) => String(r.id)} isLoading={query.isLoading} error={query.error} onRetry={refresh} initialPageSize={Number(pageSize)} pageSizeOptions={[Number(pageSize)]} exportName="users-page" empty={L("لا توجد حسابات مطابقة. جرّب تغيير البحث أو المرشحات.","No matching accounts. Try a different search or filters.")} filters={[{ key: "role", label: L("تصفية الدور (الصفحة الحالية)","Role filter (current page)"), options: BASE_ROLE_FILTERS.map((role) => ({ value: role, label: appRoleLabel(role, L) })), predicate: (row, value) => row.role === value || row.roles.some((role) => role.role === value) }]} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <p className="text-xs text-muted-foreground">{L("التصدير يشمل الصفحة الحالية فقط. الأدوار المعروضة تتضمن الحالات النشطة والموقوفة التي أعادها الخادم.","Export includes the current page only. Displayed roles include the active and suspended records returned by the server.")}</p>
    <Dialog open={Boolean(rolesUser)} onOpenChange={(open) => { if (!open && !statusBusy) setRolesUser(null); }}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{L("أدوار المستخدم","User roles")}</DialogTitle><DialogDescription>{rolesUser?.name ?? "—"} · <Num>{rolesUser?.id}</Num></DialogDescription></DialogHeader>{rolesUser && <div className="space-y-4"><KV items={[
      { k: L("الاسم","Name"), v: sys(rolesUser.name) || "—" }, { k: L("البريد الإلكتروني","Email"), v: <span dir="ltr">{rolesUser.email ?? "—"}</span> }, { k: L("الموبايل","Mobile"), v: <span dir="ltr">{rolesUser.phone ?? "—"}</span> }, { k: L("الدور الأساسي","Base role"), v: appRoleLabel(rolesUser.role, L) }, { k: L("حالة الحساب","Account status"), v: accountStatusLabel(rolesUser.status, L) }, { k: L("مزود الخدمة","Provider profile"), v: rolesUser.provider ? <span><Num>{rolesUser.provider.id}</Num> · <StatusBadge kind="verif" status={rolesUser.provider.v} /></span> : L("لا يوجد ملف مزود","No provider profile") },
    ]} /><div className="space-y-2"><h3 className="text-sm font-semibold">{L("سجلات الأدوار","Role records")}</h3>{!rolesUser.roles.length ? <p className="text-sm text-muted-foreground">{L("لا توجد أدوار إضافية مسجلة.","No additional role records.")}</p> : rolesUser.roles.map((role) => <div key={`${role.role}-${role.orgId ?? "platform"}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"><Tag tone={STAFF_ROLES.includes(role.role as StaffRole) ? "teal" : "neutral"}>{appRoleLabel(role.role, L)}</Tag><span className="text-xs text-muted-foreground">{L("المنظمة:","Organization:")} <Num>{role.orgId ?? L("منصة","Platform")}</Num> · {role.status === "active" ? L("نشط","Active") : L("موقوف","Suspended")}</span></div>)}</div></div>}<DialogFooter><Button variant="outline" onClick={() => setRolesUser(null)} disabled={statusBusy}>{t("a.close")}</Button></DialogFooter></DialogContent></Dialog>
    <ReasonDialog open={Boolean(statusUser)} onOpenChange={(open) => { if (!open && !setStatusMutation.isPending) setStatusUser(null); }} title={L("تغيير حالة الحساب","Change account status")} description={statusUser ? <>{statusUser.name ?? L("مستخدم بدون اسم","Unnamed user")} · <Num>{statusUser.id}</Num></> : ""} reason={reason} setReason={setReason} pending={setStatusMutation.isPending} destructive={nextStatus !== "active"} disabledReason={targetRoleDisabled ? L("يلزم دور مدير منصة لتغيير حالة حساب admin.","A platform-admin role is required to change a legacy admin account's status.") : statusUser?.id === me.data?.user.id ? L("لا يمكنك تغيير حالة حسابك.","You cannot change your own account status.") : undefined} onConfirm={() => { if (!statusUser || setStatusMutation.isPending || reason.trim().length < 3 || targetRoleDisabled || statusUser.id === me.data?.user.id) return; setStatusMutation.mutate({ userId: statusUser.id, status: nextStatus as "active" | "suspended" | "closed", reason: reason.trim() }); }}>
      <SimpleSelect value={nextStatus} onChange={setNextStatus} disabled={setStatusMutation.isPending} options={["active", "suspended", "closed"].map((value) => ({ value, label: accountStatusLabel(value, L) }))} ariaLabel={L("الحالة الجديدة","New status")} />
      <Note tone="warn">{L("إيقاف الشخص يوقف كل حساباته معاً (الشخصي والشركات والمزوّد والتاجر). لإيقاف حساب واحد فقط استخدم زر «الحسابات». الإغلاق قرار حساس؛ راجع سبب القرار قبل الحفظ. يُرسل إشعار أمني للمستخدم.","Suspending the person stops all their accounts together (personal, companies, provider, merchant). To stop just one account, use the Accounts button. Closing is a sensitive decision; review the reason before saving. The user receives a security notification.")}</Note>
    </ReasonDialog>
    {accountsUser && <AccountsDialog user={accountsUser} onClose={() => setAccountsUser(null)} />}
    {timelineUser && <UserTimelineDialog userId={timelineUser.id} name={timelineUser.name} onClose={() => setTimelineUser(null)} />}
    <ReasonDialog open={Boolean(staffDialog)} onOpenChange={(open) => { if (!open && !grantMutation.isPending) setStaffDialog(null); }} title={staffDialog?.grant ? L("منح دور موظفي","Grant staff role") : L("إيقاف دور موظفي","Revoke staff role")} description={staffDialog ? <>{staffDialog.user.name ?? L("مستخدم بدون اسم","Unnamed user")} · <Num>{staffDialog.user.id}</Num></> : ""} reason={reason} setReason={setReason} min={3} max={400} pending={grantMutation.isPending} destructive={staffDialog?.grant === false} disabledReason={!platformAdmin ? L("مدير المنصة فقط يمكنه تغيير أدوار الموظفين.","Only a platform admin can change staff roles.") : staffDialog?.user.id === me.data?.user.id ? L("لا يمكنك تغيير دورك الموظفي.","You cannot change your own staff role.") : undefined} onConfirm={() => { if (!staffDialog || !platformAdmin || staffDialog.user.id === me.data?.user.id || reason.trim().length < 3 || grantMutation.isPending) return; grantMutation.mutate({ userId: staffDialog.user.id, role: staffRole, grant: staffDialog.grant, reason: reason.trim() }); }}>
      <SimpleSelect value={staffRole} onChange={(value) => setStaffRole(value as StaffRole)} disabled={grantMutation.isPending} options={STAFF_ROLES.map((role) => ({ value: role, label: appRoleLabel(role, L) }))} ariaLabel={L("دور الموظف","Staff role")} />
      <SimpleSelect value={staffDialog?.grant ? "grant" : "revoke"} onChange={(value) => setStaffDialog((current) => current ? { ...current, grant: value === "grant" } : current)} disabled={grantMutation.isPending} options={[{ value: "grant", label: L("منح أو إعادة تفعيل","Grant or reactivate") }, { value: "revoke", label: L("إيقاف الدور","Revoke role") }]} ariaLabel={L("إجراء الدور","Role action")} />
      <Note tone="warn">{L("دعم: التذاكر فقط. مشرف: التوثيق والنزاعات والإشراف والدعم والتدقيق والتقارير. مدير منصة: كل الصلاحيات الإدارية. لا تمنح دوراً يتجاوز الاحتياج.","Support: tickets only. Supervisor: verification, disputes, moderation, support, audit, and reports. Super admin: all administrative capabilities. Grant only the access actually needed.")}</Note>
    </ReasonDialog>
  </div>;
}

/** Every account one person holds, each stopped or restarted on its own; the others keep running. */
function AccountsDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.admin.userAccounts.useQuery({ userId: user.id });
  const [target, setTarget] = useState<{ account: string; label: string; next: "active" | "suspended" } | null>(null);
  const [reason, setReason] = useState("");
  const save = trpc.admin.setAccountStatus.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setTarget(null); setReason(""); void q.refetch(); void utils.admin.users.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const d = q.data;
  const typeLabel = (type: string) => type === "buyer_company" ? L("شركة مشترية", "Buyer company") : type === "supplier" ? L("تاجر / مورّد", "Merchant / supplier") : L("شركة مزوّدة", "Provider company");
  const stateTag = (st: string) => st === "suspended" ? <Tag tone="red">{L("موقوف من الإدارة", "Suspended by staff")}</Tag> : st === "paused" ? <Tag tone="gold">{L("أوقفه المالك مؤقتاً", "Paused by owner")}</Tag> : <Tag tone="green">{L("يعمل", "Running")}</Tag>;
  const rows = d ? [
    ...(d.personal.onboarded || d.personal.status === "suspended" ? [{ account: "buyer", no: d.user.accountNo, label: L("الحساب الشخصي (مشترٍ فرد)", "Personal account (individual buyer)"), sub: "", state: d.personal.status }] : []),
    ...(d.provider ? [{ account: "provider", no: d.provider.providerNo, label: L("حساب مزوّد الخدمة", "Service-provider account"), sub: d.provider.displayName, state: d.provider.status }] : []),
    ...d.organizations.map((o) => ({ account: `org:${o.orgId}`, no: o.orgNo, label: (locale === "ar" ? o.nameAr : o.nameEn) || o.name, sub: o.providerNo ? `${typeLabel(o.type)} · ${L("ملف المنافسة", "Competition profile")} ${o.providerNo}` : typeLabel(o.type), state: o.state })),
  ] : [];
  return <>
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose(); }}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{L("حسابات الشخص", "This person's accounts")}</DialogTitle><DialogDescription>{user.name ?? "—"} · <RefNo no={d?.user.accountNo ?? user.accountNo} /></DialogDescription></DialogHeader>
      {q.isLoading ? <Spinner /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <div className="space-y-3">
        {d?.user.status !== "active" && <Note tone="warn">{L("الشخص نفسه موقوف، فكل حساباته متوقفة حتى يُعاد تفعيله من «تغيير الحالة».", "The person is suspended, so all their accounts are stopped until they are reactivated from Change status.")}</Note>}
        {!rows.length && <p className="text-sm text-muted-foreground">{L("لا توجد حسابات بعد.", "No accounts yet.")}</p>}
        {d && <AccountLimitsEditor key={JSON.stringify(d.limitsOverride)} userId={user.id} limits={d.limits} override={d.limitsOverride} />}
        {rows.map((r) => <div key={r.account} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3" data-testid={`acct-${r.account}`}>
          <div className="min-w-0"><p className="font-medium">{r.label}</p><p className="text-xs text-muted-foreground">{L("رقم الحساب", "Account no.")}: <RefNo no={r.no} /></p>{r.sub && <p className="text-xs text-muted-foreground">{r.sub}</p>}<div className="mt-1">{stateTag(r.state)}</div></div>
          {r.state === "suspended"
            ? <Button size="sm" variant="outline" onClick={() => setTarget({ account: r.account, label: r.label, next: "active" })}>{L("إعادة التفعيل", "Reactivate")}</Button>
            : <Button size="sm" variant="destructive" onClick={() => setTarget({ account: r.account, label: r.label, next: "suspended" })}>{L("إيقاف هذا الحساب فقط", "Stop this account only")}</Button>}
        </div>)}
        <Note tone="info">{L("إيقاف حساب واحد يمنع الطلبات والعروض والترسيات الجديدة فيه فقط، وتبقى بقية حسابات الشخص تعمل. الشركة مشتركة بين أعضائها، فإيقافها يسري على كل أعضائها.", "Stopping one account blocks new requests, offers and awards in it only; the person's other accounts keep working. A company is shared by its members, so stopping it applies to all of them.")}</Note>
      </div>}
      <DialogFooter><Button variant="outline" onClick={onClose} disabled={save.isPending}>{t("a.close")}</Button></DialogFooter>
    </DialogContent></Dialog>
    <ReasonDialog open={Boolean(target)} onOpenChange={(open) => { if (!open && !save.isPending) setTarget(null); }} title={target?.next === "suspended" ? L("إيقاف حساب واحد", "Stop one account") : L("إعادة تفعيل الحساب", "Reactivate the account")} description={target?.label ?? ""} reason={reason} setReason={setReason} pending={save.isPending} destructive={target?.next === "suspended"} onConfirm={() => { if (!target || reason.trim().length < 3) return; save.mutate({ userId: user.id, account: target.account, status: target.next, reason: reason.trim() }); }}>
      <Note tone="warn">{L("يصل إشعار لصاحب الحساب بالسبب، ويُسجَّل القرار في سجل التدقيق.", "The account holder is notified with the reason, and the decision is recorded in the audit log.")}</Note>
    </ReasonDialog>
  </>;
}

/** One chip per role ("موظف شركة ×3" for three companies), the base role not repeated. */
function distinctRoles(r: UserRow) {
  const m = new Map<string, { role: string; count: number; suspended: boolean }>();
  for (const x of r.roles) {
    if ((x.role as string) === r.role && !x.orgId) continue;
    const cur = m.get(x.role) ?? { role: x.role, count: 0, suspended: true };
    cur.count++; cur.suspended = cur.suspended && x.status === "suspended";
    m.set(x.role, cur);
  }
  return [...m.values()];
}

export default function Users() {
  return <CapGate cap="users.manage"><UserDirectory /></CapGate>;
}

/** Staff raise or lower how many buyer companies / merchants this one person may own (empty = platform default). */
function AccountLimitsEditor({ userId, limits, override }: { userId: number; limits: { buyerCompanies: number; merchants: number; providers: number }; override: { buyerCompanies?: number; merchants?: number } | null }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const [bc, setBc] = useState(override?.buyerCompanies != null ? String(override.buyerCompanies) : "");
  const [mc, setMc] = useState(override?.merchants != null ? String(override.merchants) : "");
  const ok = (v: string) => v === "" || (/^\d+$/.test(v) && Number(v) <= 50);
  const save = trpc.admin.setAccountLimits.useMutation({
    onSuccess: async () => { toast.success(L("حُفظت حدود الحسابات", "Account limits saved")); await utils.admin.userAccounts.invalidate({ userId }); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return <div className="space-y-2 rounded-lg border p-3" data-testid="account-limits">
    <p className="text-sm font-medium">{L("حدود الحسابات لهذا العميل", "Account limits for this customer")}</p>
    <p className="text-xs text-muted-foreground">{L(`المطبّق الآن: ${limits.buyerCompanies} شركات مشترية، ${limits.merchants} تاجر، ${limits.providers} مزوّد خدمة. اترك الحقل فارغاً لاستخدام الافتراضي.`, `Now: ${limits.buyerCompanies} buyer companies, ${limits.merchants} merchants, ${limits.providers} service provider. Leave empty for the platform default.`)}</p>
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-xs">{L("الشركات المشترية", "Buyer companies")}<input className="h-9 w-24 rounded-md border px-2 text-sm" inputMode="numeric" dir="ltr" value={bc} onChange={(e) => setBc(e.target.value.trim())} aria-label={L("الشركات المشترية", "Buyer companies")} /></label>
      <label className="grid gap-1 text-xs">{L("حسابات التاجر", "Merchants")}<input className="h-9 w-24 rounded-md border px-2 text-sm" inputMode="numeric" dir="ltr" value={mc} onChange={(e) => setMc(e.target.value.trim())} aria-label={L("حسابات التاجر", "Merchants")} /></label>
      <Button size="sm" variant="outline" disabled={!ok(bc) || !ok(mc) || save.isPending} onClick={() => save.mutate({ userId, buyerCompanies: bc === "" ? null : Number(bc), merchants: mc === "" ? null : Number(mc) })}>{save.isPending ? <Spinner /> : null}{L("حفظ", "Save")}</Button>
    </div>
  </div>;
}
