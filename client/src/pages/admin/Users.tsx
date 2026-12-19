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
import { ErrorState, KV, Note, Num, PageHeader, Section, SimpleSelect, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { accountStatusLabel, appRoleLabel, CapGate, ReasonDialog, RequiredSearch, ServerPager, compactTime, usePlatformAdmin, type PagedRow } from "./_shared";

type UserRow = PagedRow<"users">;
type StaffRole = "support" | "supervisor" | "super_admin";
const STAFF_ROLES: StaffRole[] = ["support", "supervisor", "super_admin"];
const BASE_ROLE_FILTERS = ["user", "admin", ...STAFF_ROLES, "buyer_individual", "company_employee", "provider_individual", "provider_company", "supplier"];

function UserDirectory() {
  const { t, L } = useI18n();
  const me = useMe();
  const platformAdmin = usePlatformAdmin();
  const utils = trpc.useUtils();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [staffOnly, setStaffOnly] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.users.useQuery({ page, pageSize, q: q || undefined, status: status as "all" | "active" | "suspended" | "closed", staffOnly });
  const [rolesUser, setRolesUser] = useState<UserRow | null>(null);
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
    { key: "id", header: L("المعرّف", "ID"), cell: (r: UserRow) => <Num>{r.id}</Num>, csv: (r: UserRow) => String(r.id), sortValue: (r: UserRow) => r.id },
    { key: "name", header: L("الاسم", "Name"), cell: (r: UserRow) => r.name ?? "—", csv: (r: UserRow) => r.name ?? "", sortValue: (r: UserRow) => r.name ?? "" },
    { key: "email", header: L("البريد الإلكتروني", "Email"), cell: (r: UserRow) => <span dir="ltr">{r.email ?? "—"}</span>, csv: (r: UserRow) => r.email ?? "", sortValue: (r: UserRow) => r.email ?? "" },
    { key: "phone", header: L("الموبايل", "Mobile"), cell: (r: UserRow) => <span dir="ltr">{r.phone ?? "—"}</span>, csv: (r: UserRow) => r.phone ?? "", sortValue: (r: UserRow) => r.phone ?? "" },
    { key: "role", header: L("الدور", "Role"), cell: (r: UserRow) => <div className="flex max-w-xs flex-wrap gap-1"><Tag>{appRoleLabel(r.role, L)}</Tag>{r.roles.map((role) => <Tag key={`${role.role}-${role.orgId ?? "platform"}`} tone={role.status === "suspended" ? "neutral" : STAFF_ROLES.includes(role.role as StaffRole) ? "teal" : "neutral"}>{appRoleLabel(role.role, L)}</Tag>)}</div>, csv: (r: UserRow) => [r.role, ...r.roles.map((role) => `${role.role}:${role.status}${role.orgId ? `:${role.orgId}` : ""}`)].join(" | "), sortValue: (r: UserRow) => r.role },
    { key: "status", header: t("a.status"), cell: (r: UserRow) => <Tag tone={r.status === "active" ? "green" : "red"}>{accountStatusLabel(r.status, L)}</Tag>, csv: (r: UserRow) => r.status },
    { key: "created", header: L("تاريخ الإنشاء", "Created"), cell: (r: UserRow) => compactTime(r.createdAt), csv: (r: UserRow) => new Date(r.createdAt).toISOString(), sortValue: (r: UserRow) => new Date(r.createdAt).getTime() },
    { key: "signed", header: L("آخر دخول", "Last signed in"), cell: (r: UserRow) => compactTime(r.lastSignedIn), csv: (r: UserRow) => new Date(r.lastSignedIn).toISOString(), sortValue: (r: UserRow) => new Date(r.lastSignedIn).getTime() },
    { key: "actions", header: t("a.actions"), cell: (r: UserRow) => <div className="flex min-w-max flex-wrap gap-1"><Button size="sm" variant="outline" onClick={() => setRolesUser(r)}>{L("الأدوار","Roles")}</Button><Button size="sm" variant="outline" disabled={r.id === me.data?.user.id || (r.role === "admin" && !platformAdmin && r.status === "active")} title={r.id === me.data?.user.id ? L("لا يمكنك تغيير حالة حسابك.","You cannot change your own account status.") : r.role === "admin" && !platformAdmin && r.status === "active" ? L("يلزم دور مدير منصة لتغيير حالة حساب admin.","A platform-admin role is required to change a legacy admin account's status.") : undefined} onClick={() => { if (r.id !== me.data?.user.id) { setStatusUser(r); setNextStatus(r.status); setReason(""); } }}>{L("الحالة","Status")}</Button>{platformAdmin && <Button size="sm" variant="outline" disabled={r.id === me.data?.user.id} title={r.id === me.data?.user.id ? L("لا يمكنك تغيير دورك الموظفي.","You cannot change your own staff role.") : undefined} onClick={() => { if (r.id !== me.data?.user.id) { setStaffDialog({ user: r, grant: true }); setStaffRole("support"); setReason(""); } }}>{L("أدوار الموظفين","Staff roles")}</Button>}</div> },
  ];
  const targetRoleDisabled = statusUser?.role === "admin" && !platformAdmin && nextStatus !== "active";
  const statusBusy = setStatusMutation.isPending || grantMutation.isPending;
  return <div className="space-y-6">
    <PageHeader title={t("nav.users")} subtitle={L("بحث المستخدمين وإدارة حالات الحسابات ومراجعة الأدوار. تغيير دور الموظفين لمديري المنصة فقط.","Search users, manage account status, and review roles. Only platform admins can change staff roles.")} badge={<UsersRound className="size-5 text-teal" />} />
    <Section title={L("بحث المستخدمين","User search")}>
      <div className="flex flex-wrap items-center gap-3"><RequiredSearch value={q} busy={query.isFetching} onSearch={(value) => { setQ(value); setPage(1); }} placeholder={L("الاسم أو البريد أو رقم الموبايل","Name, email or mobile number")} /><SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "all", label: L("كل الحالات","All statuses") }, { value: "active", label: L("نشط","Active") }, { value: "suspended", label: L("موقوف","Suspended") }, { value: "closed", label: L("مغلق","Closed") }]} ariaLabel={L("حالة الحساب","Account status")} className="sm:w-44" /><label className="flex items-center gap-2 text-sm"><Checkbox checked={staffOnly} onCheckedChange={(checked) => { setStaffOnly(checked === true); setPage(1); }} disabled={query.isFetching} />{L("الموظفون فقط","Staff only")}</label></div>
      <p className="mt-3 text-xs text-muted-foreground">{L("البحث بالاسم والبريد ورقم الموبايل والحالة والموظفين يتم على الخادم. مرشح الدور أدناه يعمل على الصفحة المعروضة فقط لأن admin.users لا يقبل معامل role.","Name, email, mobile number, status, and staff-only search run on the server. The role filter below applies only to the current page because admin.users does not accept a role parameter.")}</p>
    </Section>
    <DataTable data={query.data?.items} columns={columns} rowKey={(r) => String(r.id)} isLoading={query.isLoading} error={query.error} onRetry={refresh} initialPageSize={Number(pageSize)} pageSizeOptions={[Number(pageSize)]} exportName="users-page" empty={L("لا توجد حسابات مطابقة. جرّب تغيير البحث أو المرشحات.","No matching accounts. Try a different search or filters.")} filters={[{ key: "role", label: L("تصفية الدور (الصفحة الحالية)","Role filter (current page)"), options: BASE_ROLE_FILTERS.map((role) => ({ value: role, label: appRoleLabel(role, L) })), predicate: (row, value) => row.role === value || row.roles.some((role) => role.role === value) }]} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <p className="text-xs text-muted-foreground">{L("التصدير يشمل الصفحة الحالية فقط. الأدوار المعروضة تتضمن الحالات النشطة والموقوفة التي أعادها الخادم.","Export includes the current page only. Displayed roles include the active and suspended records returned by the server.")}</p>
    <Dialog open={Boolean(rolesUser)} onOpenChange={(open) => { if (!open && !statusBusy) setRolesUser(null); }}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{L("أدوار المستخدم","User roles")}</DialogTitle><DialogDescription>{rolesUser?.name ?? "—"} · <Num>{rolesUser?.id}</Num></DialogDescription></DialogHeader>{rolesUser && <div className="space-y-4"><KV items={[
      { k: L("الاسم","Name"), v: rolesUser.name ?? "—" }, { k: L("البريد الإلكتروني","Email"), v: <span dir="ltr">{rolesUser.email ?? "—"}</span> }, { k: L("الموبايل","Mobile"), v: <span dir="ltr">{rolesUser.phone ?? "—"}</span> }, { k: L("الدور الأساسي","Base role"), v: appRoleLabel(rolesUser.role, L) }, { k: L("حالة الحساب","Account status"), v: accountStatusLabel(rolesUser.status, L) }, { k: L("مزود الخدمة","Provider profile"), v: rolesUser.provider ? <span><Num>{rolesUser.provider.id}</Num> · <StatusBadge kind="verif" status={rolesUser.provider.v} /></span> : L("لا يوجد ملف مزود","No provider profile") },
    ]} /><div className="space-y-2"><h3 className="text-sm font-semibold">{L("سجلات الأدوار","Role records")}</h3>{!rolesUser.roles.length ? <p className="text-sm text-muted-foreground">{L("لا توجد أدوار إضافية مسجلة.","No additional role records.")}</p> : rolesUser.roles.map((role) => <div key={`${role.role}-${role.orgId ?? "platform"}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"><Tag tone={STAFF_ROLES.includes(role.role as StaffRole) ? "teal" : "neutral"}>{appRoleLabel(role.role, L)}</Tag><span className="text-xs text-muted-foreground">{L("المنظمة:","Organization:")} <Num>{role.orgId ?? L("منصة","Platform")}</Num> · {role.status === "active" ? L("نشط","Active") : L("موقوف","Suspended")}</span></div>)}</div></div>}<DialogFooter><Button variant="outline" onClick={() => setRolesUser(null)} disabled={statusBusy}>{t("a.close")}</Button></DialogFooter></DialogContent></Dialog>
    <ReasonDialog open={Boolean(statusUser)} onOpenChange={(open) => { if (!open && !setStatusMutation.isPending) setStatusUser(null); }} title={L("تغيير حالة الحساب","Change account status")} description={statusUser ? <>{statusUser.name ?? L("مستخدم بدون اسم","Unnamed user")} · <Num>{statusUser.id}</Num></> : ""} reason={reason} setReason={setReason} pending={setStatusMutation.isPending} destructive={nextStatus !== "active"} disabledReason={targetRoleDisabled ? L("يلزم دور مدير منصة لتغيير حالة حساب admin.","A platform-admin role is required to change a legacy admin account's status.") : statusUser?.id === me.data?.user.id ? L("لا يمكنك تغيير حالة حسابك.","You cannot change your own account status.") : undefined} onConfirm={() => { if (!statusUser || setStatusMutation.isPending || reason.trim().length < 3 || targetRoleDisabled || statusUser.id === me.data?.user.id) return; setStatusMutation.mutate({ userId: statusUser.id, status: nextStatus as "active" | "suspended" | "closed", reason: reason.trim() }); }}>
      <SimpleSelect value={nextStatus} onChange={setNextStatus} disabled={setStatusMutation.isPending} options={["active", "suspended", "closed"].map((value) => ({ value, label: accountStatusLabel(value, L) }))} ariaLabel={L("الحالة الجديدة","New status")} />
      <Note tone="warn">{L("الإيقاف يوقف ملف المزود أيضاً. الإغلاق قرار حساس؛ راجع سبب القرار قبل الحفظ. يُرسل إشعار أمني للمستخدم.","Suspension also suspends the provider profile. Closing is a sensitive decision; review the reason before saving. The user receives a security notification.")}</Note>
    </ReasonDialog>
    <ReasonDialog open={Boolean(staffDialog)} onOpenChange={(open) => { if (!open && !grantMutation.isPending) setStaffDialog(null); }} title={staffDialog?.grant ? L("منح دور موظفي","Grant staff role") : L("إيقاف دور موظفي","Revoke staff role")} description={staffDialog ? <>{staffDialog.user.name ?? L("مستخدم بدون اسم","Unnamed user")} · <Num>{staffDialog.user.id}</Num></> : ""} reason={reason} setReason={setReason} min={3} max={400} pending={grantMutation.isPending} destructive={staffDialog?.grant === false} disabledReason={!platformAdmin ? L("مدير المنصة فقط يمكنه تغيير أدوار الموظفين.","Only a platform admin can change staff roles.") : staffDialog?.user.id === me.data?.user.id ? L("لا يمكنك تغيير دورك الموظفي.","You cannot change your own staff role.") : undefined} onConfirm={() => { if (!staffDialog || !platformAdmin || staffDialog.user.id === me.data?.user.id || reason.trim().length < 3 || grantMutation.isPending) return; grantMutation.mutate({ userId: staffDialog.user.id, role: staffRole, grant: staffDialog.grant, reason: reason.trim() }); }}>
      <SimpleSelect value={staffRole} onChange={(value) => setStaffRole(value as StaffRole)} disabled={grantMutation.isPending} options={STAFF_ROLES.map((role) => ({ value: role, label: appRoleLabel(role, L) }))} ariaLabel={L("دور الموظف","Staff role")} />
      <SimpleSelect value={staffDialog?.grant ? "grant" : "revoke"} onChange={(value) => setStaffDialog((current) => current ? { ...current, grant: value === "grant" } : current)} disabled={grantMutation.isPending} options={[{ value: "grant", label: L("منح أو إعادة تفعيل","Grant or reactivate") }, { value: "revoke", label: L("إيقاف الدور","Revoke role") }]} ariaLabel={L("إجراء الدور","Role action")} />
      <Note tone="warn">{L("دعم: التذاكر فقط. مشرف: التوثيق والنزاعات والإشراف والدعم والتدقيق والتقارير. مدير منصة: كل الصلاحيات الإدارية. لا تمنح دوراً يتجاوز الاحتياج.","Support: tickets only. Supervisor: verification, disputes, moderation, support, audit, and reports. Super admin: all administrative capabilities. Grant only the access actually needed.")}</Note>
    </ReasonDialog>
  </div>;
}

export default function Users() {
  return <CapGate cap="users.manage"><UserDirectory /></CapGate>;
}
