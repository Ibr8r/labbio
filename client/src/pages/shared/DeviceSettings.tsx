import { useState } from "react";
import { toast } from "sonner";
import { Laptop, LogOut, Smartphone, Tablet } from "lucide-react";
import { ErrorState, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useI18n } from "@/i18n";
import { errMsg, fmtDateTime, fmtRel } from "@/lib/format";
import { trpc } from "@/lib/trpc";

/** Signed-in devices: where the account is open, and signing a device out (a lost phone, a shared computer). */
export default function DeviceSettings() {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.auth.sessions.list.useQuery();
  const [confirm, setConfirm] = useState<{ id: string; name: string } | "others" | null>(null);
  const done = () => { setConfirm(null); void utils.auth.sessions.list.invalidate(); };
  const revoke = trpc.auth.sessions.revoke.useMutation({ onSuccess: () => { toast.success(L("سُجّل خروج الجهاز", "The device was signed out")); done(); }, onError: (e) => toast.error(errMsg(e)) });
  const others = trpc.auth.sessions.revokeOthers.useMutation({
    onSuccess: (r) => { toast.success(r.count ? L(`سُجّل خروج ${r.count === 1 ? "جهاز واحد" : r.count === 2 ? "جهازين" : `${r.count} أجهزة`}`, `Signed out of ${r.count} device${r.count === 1 ? "" : "s"}`) : L("لا أجهزة أخرى", "No other devices")); done(); },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (q.isLoading) return <PageSkeleton />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const rows = q.data;
  const otherCount = rows.filter((r) => !r.current).length;
  const method = (m: string) => ({ email_otp: L("رمز البريد", "Email code"), phone_otp: L("رمز SMS", "SMS code"), oauth: L("طريقة الدخول السابقة", "Previous sign-in"), demo: L("دخول تجريبي", "Demo sign-in"), upgraded: L("دخول سابق", "Earlier sign-in") }[m] ?? m);
  const kindName = (k: string) => ({ phone: L("موبايل", "Phone"), tablet: L("جهاز لوحي", "Tablet"), desktop: L("كمبيوتر", "Computer") }[k] ?? k);
  const name = (r: (typeof rows)[number]) => [r.device.browser, r.device.os].filter(Boolean).join(" · ") || kindName(r.device.kind);

  return (
    <div className="space-y-5">
      <PageHeader title={L("الأجهزة المسجّلة", "Signed-in devices")} subtitle={L("الأجهزة التي حسابك مفتوح عليها الآن. سجّل خروج أي جهاز لا تعرفه أو لم تعد تستخدمه.", "The devices your account is open on now. Sign out any device you do not recognise or no longer use.")} />
      <Section
        title={L("أجهزتك", "Your devices")}
        actions={otherCount > 0 ? <Button variant="outline" size="sm" data-testid="revoke-others" disabled={others.isPending} onClick={() => setConfirm("others")}><LogOut className="size-4 rtl:rotate-180" aria-hidden />{L("خروج من كل الأجهزة الأخرى", "Sign out of all other devices")}</Button> : undefined}
      >
        <ul className="divide-y divide-border" data-testid="device-list">
          {rows.map((r) => {
            const Icon = r.device.kind === "phone" ? Smartphone : r.device.kind === "tablet" ? Tablet : Laptop;
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-3" data-testid={r.current ? "device-current" : "device-row"}>
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon className="size-5 text-muted-foreground" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span dir="ltr">{name(r)}</span>
                    {r.current && <Badge variant="secondary">{L("هذا الجهاز", "This device")}</Badge>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.current ? L("نشط الآن", "Active now") : `${L("آخر نشاط", "Last active")} ${fmtRel(r.lastSeenAt, locale)}`}
                    {" · "}{L("دخل", "Signed in")} {fmtDateTime(r.createdAt, locale)} {L("عبر", "with")} {method(r.method)}
                    {r.ipMasked && <> · <span dir="ltr">{r.ipMasked}</span></>}
                  </p>
                </div>
                {!r.current && <Button variant="ghost" size="sm" data-testid="revoke-device" disabled={revoke.isPending} onClick={() => setConfirm({ id: r.id, name: name(r) })}>{L("تسجيل خروج", "Sign out")}</Button>}
              </li>
            );
          })}
        </ul>
        {otherCount === 0 && <p className="pt-2 text-sm text-muted-foreground">{L("حسابك مفتوح على هذا الجهاز فقط.", "Your account is open on this device only.")}</p>}
      </Section>
      <Note tone="info">{L("عند الدخول من جهاز جديد يصلك إشعار. للخروج من هذا الجهاز استخدم «تسجيل الخروج» من القائمة.", "You get a notification when a new device signs in. To sign out of this device, use “Log out” in the menu.")}</Note>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => { if (!o && !revoke.isPending && !others.isPending) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "others" ? L("الخروج من كل الأجهزة الأخرى؟", "Sign out of all other devices?") : L("تسجيل خروج هذا الجهاز؟", "Sign this device out?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "others"
                ? L("سيحتاج كل جهاز آخر إلى الدخول من جديد. يبقى هذا الجهاز مفتوحاً.", "Every other device will need to sign in again. This device stays signed in.")
                : <>{L("سيحتاج", "")} <span dir="ltr">{confirm?.name}</span> {L("إلى الدخول من جديد.", "will need to sign in again.")}</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{L("إلغاء", "Cancel")}</AlertDialogCancel>
            <AlertDialogAction data-testid="confirm-revoke" onClick={(e) => { e.preventDefault(); if (confirm === "others") others.mutate(); else if (confirm) revoke.mutate({ id: confirm.id }); }}>{L("تسجيل خروج", "Sign out")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
