/**
 * Asks a staff device for its authenticator code before any admin page, when the staff member has two-step
 * verification on (or sends them to set it up when the platform made it compulsory). Server: auth/totp.ts.
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/app/ui";
import { errMsg } from "@/lib/format";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

export function CodeForm({ onSubmit, pending, label, allowRecovery }: { onSubmit: (code: string) => void; pending: boolean; label: string; allowRecovery?: boolean }) {
  const { L } = useI18n();
  const [code, setCode] = useState("");
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) onSubmit(code.trim()); }}>
    <label className="grid gap-1 text-sm"><span>{label}</span>
      <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode={allowRecovery ? "text" : "numeric"} autoComplete="one-time-code" dir="ltr" maxLength={12} className="w-44 text-center font-mono tracking-widest" placeholder={allowRecovery ? "123456 / ABCD-EFGH" : "123456"} />
    </label>
    <Button type="submit" disabled={pending || code.trim().length < 6}>{L("تأكيد","Confirm")}</Button>
  </form>;
}

/** Wraps the admin area: a device of a staff member with verification on must enter a code first. */
export function StaffSecondStepGate({ children }: { children: ReactNode }) {
  const { L } = useI18n();
  const status = trpc.auth.totp.status.useQuery(undefined, { retry: false, staleTime: 30_000 });
  const utils = trpc.useUtils();
  const verify = trpc.auth.totp.verify.useMutation({
    onSuccess: async (r) => { if (r.recoveryUsed) toast.warning(L("استُخدم رمز استرداد. أنشئ رموزاً جديدة بإعادة الإعداد عند توفر هاتفك.","A recovery code was used. Set up again to get new codes when you have your phone.")); await utils.invalidate(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const onSecurityPage = typeof window !== "undefined" && window.location.pathname.startsWith("/admin/security");
  const d = status.data;
  if (!d) return <>{children}</>; // not staff or still loading: the pages show their own state
  if (d.enabled && !d.thisDeviceVerified) {
    return <div className="mx-auto max-w-md py-10">
      <Section title={L("التحقق بخطوتين","Two-step verification")}>
        <div className="mb-4 flex items-start gap-3"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-teal" /><p className="text-sm">{L("أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة على هاتفك لفتح لوحة الإدارة على هذا الجهاز. يمكنك استخدام رمز استرداد إن فقدت هاتفك.","Enter the 6-digit code from the authenticator app on your phone to open the admin panel on this device. You can use a recovery code if you lost your phone.")}</p></div>
        <CodeForm label={L("الرمز","Code")} pending={verify.isPending} allowRecovery onSubmit={(code) => verify.mutate({ code })} />
      </Section>
    </div>;
  }
  if (d.required && !d.enabled && !onSecurityPage) {
    return <div className="mx-auto max-w-md py-10">
      <Section title={L("التحقق بخطوتين مطلوب","Two-step verification required")}>
        <p className="mb-4 text-sm">{L("جعلت إدارة المنصة التحقق بخطوتين إلزامياً لجميع الموظفين. فعّله أولاً ثم تابع عملك.","The platform made two-step verification compulsory for all staff. Turn it on first, then continue.")}</p>
        <Button asChild><a href="/admin/security">{L("إعداد التحقق بخطوتين","Set up two-step verification")}</a></Button>
      </Section>
    </div>;
  }
  return <>{children}</>;
}

