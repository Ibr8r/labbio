/**
 * Staff security: two-step verification with an authenticator app (set up, turn off, recovery codes), who among
 * the staff has it on, the platform admin's reset for a lost phone, and the "compulsory for all staff" switch.
 * Also exports the gate that asks a staff device for its code before any admin page (StaffSecondStepGate).
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { KeyRound, ShieldCheck, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable } from "@/components/app/DataTable";
import { EmptyState, Note, PageHeader, PageSkeleton, Section, Tag } from "@/components/app/ui";
import { errMsg, fmtDateTime } from "@/lib/format";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { ReasonDialog, roleListLabel } from "./_shared";
import { CodeForm } from "./StaffSecondStepGate";

export default function StaffSecurity() {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const status = trpc.auth.totp.status.useQuery();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const start = trpc.auth.totp.startSetup.useMutation({ onSuccess: (r) => setSetup(r), onError: (e) => toast.error(errMsg(e)) });
  const confirm = trpc.auth.totp.confirmSetup.useMutation({ onSuccess: async (r) => { setSetup(null); setCodes(r.recoveryCodes); await utils.invalidate(); toast.success(L("فُعّل التحقق بخطوتين","Two-step verification is on")); }, onError: (e) => toast.error(errMsg(e)) });
  const disable = trpc.auth.totp.disable.useMutation({ onSuccess: async () => { await utils.invalidate(); toast.success(L("أوقِف التحقق بخطوتين","Two-step verification is off")); }, onError: (e) => toast.error(errMsg(e)) });
  if (status.isLoading) return <PageSkeleton />;
  const d = status.data;
  return <>
    <PageHeader title={L("أمان حساب الموظف","Staff account security")} subtitle={L("التحقق بخطوتين بتطبيق مصادقة على الهاتف. لا تحتاج أي خدمة مدفوعة.","Two-step verification with an authenticator app on your phone. No paid service is needed.")} />
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title={L("التحقق بخطوتين","Two-step verification")}>
        {d?.enabled ? <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm"><ShieldCheck className="size-5 text-emerald-600" />{L("مفعّل منذ","On since")} {d.enabledAt ? fmtDateTime(d.enabledAt, locale) : "—"}</p>
          <p className="text-sm text-muted-foreground">{L("رموز الاسترداد المتبقية:","Recovery codes left:")} {d.recoveryLeft}</p>
          {d.required ? <Note tone="info">{L("التحقق بخطوتين إلزامي للموظفين، فلا يمكن إيقافه.","It is compulsory for staff, so it cannot be turned off.")}</Note>
            : <div><p className="mb-2 text-sm">{L("لإيقافه أدخل رمزاً حالياً من التطبيق:","To turn it off, enter a current code from the app:")}</p><CodeForm label={L("الرمز","Code")} pending={disable.isPending} onSubmit={(code) => disable.mutate({ code })} /></div>}
        </div> : setup ? <div className="space-y-4">
          <ol className="list-decimal space-y-1 ps-5 text-sm"><li>{L("افتح تطبيق المصادقة (مثل Google Authenticator أو Microsoft Authenticator).","Open an authenticator app (such as Google Authenticator or Microsoft Authenticator).")}</li><li>{L("امسح الرمز أو أدخل المفتاح يدوياً.","Scan the code or type the key.")}</li><li>{L("أدخل الرمز الظاهر في التطبيق.","Enter the code the app shows.")}</li></ol>
          <img src={setup.qr} alt={L("رمز QR لتطبيق المصادقة","QR code for the authenticator app")} className="size-44 rounded border border-border bg-white p-1" />
          <p className="break-all font-mono text-xs" dir="ltr">{setup.secret}</p>
          <CodeForm label={L("الرمز من التطبيق","Code from the app")} pending={confirm.isPending} onSubmit={(code) => confirm.mutate({ code })} />
        </div> : <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm"><ShieldAlert className="size-5 text-amber-600" />{L("غير مفعّل. ننصح به لكل موظف لأن لوحة الإدارة تصل إلى بيانات المستخدمين.","Off. Recommended for every staff member: the admin panel reaches user data.")}</p>
          <Button onClick={() => start.mutate()} disabled={start.isPending}><KeyRound className="size-4" />{L("بدء الإعداد","Start set-up")}</Button>
        </div>}
        {codes && <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:bg-amber-950/30">
          <p className="mb-2 text-sm font-semibold">{L("رموز الاسترداد — احفظها الآن، لن تظهر مرة أخرى. كل رمز يعمل مرة واحدة.","Recovery codes — save them now, they will not be shown again. Each works once.")}</p>
          <ul className="grid grid-cols-2 gap-1 font-mono text-sm" dir="ltr">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => { void navigator.clipboard?.writeText(codes.join("\n")); toast.success(L("نُسخت","Copied")); }}>{L("نسخ","Copy")}</Button>
        </div>}
      </Section>
      <RequireSwitch enabled={Boolean(d?.enabled)} required={Boolean(d?.required)} />
    </div>
    <StaffList />
  </>;
}

function RequireSwitch({ enabled, required }: { enabled: boolean; required: boolean }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const m = trpc.admin.setStaffTotpRequired.useMutation({ onSuccess: async () => { setOpen(false); setReason(""); await utils.invalidate(); toast.success(L("حُفظ","Saved")); }, onError: (e) => toast.error(errMsg(e)) });
  return <Section title={L("إلزام جميع الموظفين","Compulsory for all staff")}>
    <p className="mb-3 text-sm">{required ? L("مفعّل: لا يستطيع أي موظف استخدام لوحة الإدارة قبل إعداد التحقق بخطوتين.","On: no staff member can use the admin panel before setting up two-step verification.") : L("غير مفعّل: التحقق بخطوتين اختياري لكل موظف.","Off: two-step verification is optional for each staff member.")}</p>
    {!enabled && !required && <Note tone="info" className="mb-3">{L("فعّل التحقق لحسابك أولاً حتى تستطيع إلزام الآخرين.","Turn it on for your own account first to make it compulsory.")}</Note>}
    <Button variant={required ? "outline" : "default"} disabled={!required && !enabled} onClick={() => setOpen(true)}>{required ? L("إلغاء الإلزام","Make optional") : L("جعله إلزامياً","Make compulsory")}</Button>
    <ReasonDialog open={open} onOpenChange={setOpen} title={required ? L("إلغاء إلزام التحقق بخطوتين","Make two-step verification optional") : L("إلزام التحقق بخطوتين لجميع الموظفين","Make two-step verification compulsory")} reason={reason} setReason={setReason} pending={m.isPending} destructive={required} onConfirm={() => m.mutate({ required: !required, reason: reason.trim() })} />
  </Section>;
}

function StaffList() {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.admin.staffSecurity.useQuery(undefined, { retry: false });
  const [target, setTarget] = useState<{ id: number; name: string | null } | null>(null);
  const [reason, setReason] = useState("");
  const reset = trpc.admin.resetStaffTotp.useMutation({ onSuccess: async () => { setTarget(null); setReason(""); await utils.admin.staffSecurity.invalidate(); toast.success(L("أُعيد ضبط التحقق بخطوتين","Two-step verification was reset")); }, onError: (e) => toast.error(errMsg(e)) });
  if (q.error) return null; // only staff who manage users see the list
  const rows = q.data?.staff ?? [];
  type Row = (typeof rows)[number];
  return <Section title={L("الموظفون والتحقق بخطوتين","Staff and two-step verification")} className="mt-5">
    {rows.length === 0 ? <EmptyState title={L("لا يوجد موظفون","No staff")} /> : <DataTable data={rows} rowKey={(r: Row) => String(r.id)} mobileCards columns={[
      { key: "name", header: L("الموظف","Staff member"), cell: (r: Row) => <div><p className="font-medium">{r.name || "—"}</p><p className="text-xs text-muted-foreground" dir="ltr">{r.accountNo}</p></div> },
      { key: "roles", header: L("الدور","Role"), cell: (r: Row) => roleListLabel(r.staffRoles.join(","), L) },
      { key: "totp", header: L("التحقق بخطوتين","Two-step"), cell: (r: Row) => r.totp ? <Tag tone="green">{L("مفعّل","On")}</Tag> : <Tag tone="amber">{L("غير مفعّل","Off")}</Tag> },
      { key: "last", header: L("آخر دخول","Last sign-in"), cell: (r: Row) => r.lastSignedIn ? fmtDateTime(r.lastSignedIn, locale) : "—" },
      { key: "act", header: "", cell: (r: Row) => r.totp ? <Button size="sm" variant="outline" onClick={() => setTarget({ id: r.id, name: r.name })}>{L("إعادة ضبط (هاتف مفقود)","Reset (lost phone)")}</Button> : null },
    ]} />}
    <ReasonDialog open={Boolean(target)} onOpenChange={(o) => { if (!o) setTarget(null); }} title={L("إعادة ضبط التحقق بخطوتين","Reset two-step verification")} description={target?.name ?? undefined} reason={reason} setReason={setReason} pending={reset.isPending} destructive onConfirm={() => { if (target) reset.mutate({ userId: target.id, reason: reason.trim() }); }} />
  </Section>;
}
