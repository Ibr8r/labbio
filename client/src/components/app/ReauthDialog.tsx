import { useEffect, useRef, useState } from "react";
import { Mail, ShieldCheck, Smartphone } from "lucide-react";
import { announceSignOut } from "@/lib/authSync";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { onReauthRequest } from "@/lib/reauth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type Channel = "email" | "sms";

/**
 * One dialog for the whole app: shown when a sensitive action (download my data, account deletion, signing out the
 * other devices, changing a verified mobile, changing a team member's role) needs a fresh confirmation.
 * A code goes to the person's own verified email or mobile; on the demo site a demo sign-in confirms with a button.
 */
export function ReauthDialog() {
  const { L, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const done = useRef<((ok: boolean) => void) | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [challenge, setChallenge] = useState<{ id: string; sentTo: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => onReauthRequest((fn) => {
    done.current = fn;
    setChannel(null); setChallenge(null); setCode(""); setError(null);
    setOpen(true);
  }), []);

  const status = trpc.auth.reauth.status.useQuery(undefined, { enabled: open, staleTime: 0 });
  const finish = (ok: boolean) => { const fn = done.current; done.current = null; setOpen(false); fn?.(ok); };
  const start = trpc.auth.reauth.start.useMutation({
    onSuccess: (r) => { setChallenge({ id: r.challengeId, sentTo: r.sentTo }); setError(null); },
    onError: (e) => setError(e.message),
  });
  const verify = trpc.auth.reauth.verify.useMutation({ onSuccess: () => finish(true), onError: (e) => setError(e.message) });
  const demo = trpc.auth.reauth.confirmDemo.useMutation({ onSuccess: () => finish(true), onError: (e) => setError(e.message) });
  const logout = trpc.auth.logout.useMutation({ onSettled: () => { announceSignOut(); window.location.href = "/login"; } });

  const st = status.data;
  const send = (c: Channel) => { setChannel(c); start.mutate({ channel: c, locale }); };
  const none = st && !st.email && !st.phone && !st.demo;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) finish(false); }}>
      <DialogContent className="sm:max-w-md" data-testid="reauth-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-[var(--st-info-fg)]" aria-hidden />{L("أكّد أنك أنت", "Confirm it's you")}</DialogTitle>
          <DialogDescription>{L("هذه خطوة حساسة، فنطلب تأكيداً سريعاً لحماية حسابك. بعد التأكيد تكمل الخطوة تلقائياً، ولا نسألك مرة أخرى لمدة 10 دقائق على هذا الجهاز.", "This is a sensitive step, so we ask for a quick confirmation to protect your account. Once confirmed the step carries on by itself, and we won't ask again for 10 minutes on this device.")}</DialogDescription>
        </DialogHeader>

        {status.isLoading && <p className="py-4 text-sm text-muted-foreground">{L("لحظة…", "One moment…")}</p>}

        {st && !challenge && (
          <div className="space-y-2">
            {st.email && (
              <Button variant="outline" className="h-auto w-full justify-start gap-3 py-3" disabled={start.isPending} onClick={() => send("email")} data-testid="reauth-email">
                <Mail className="size-4.5 shrink-0" aria-hidden />
                <span className="text-start"><span className="block text-sm">{L("أرسل رمزاً إلى بريدي", "Send a code to my email")}</span><span className="block text-xs text-muted-foreground" dir="ltr">{st.email}</span></span>
              </Button>
            )}
            {st.phone && (
              <Button variant="outline" className="h-auto w-full justify-start gap-3 py-3" disabled={start.isPending} onClick={() => send("sms")} data-testid="reauth-sms">
                <Smartphone className="size-4.5 shrink-0" aria-hidden />
                <span className="text-start"><span className="block text-sm">{L("أرسل رمزاً برسالة نصية", "Text me a code")}</span><span className="num block text-xs text-muted-foreground" dir="ltr">{st.phone}</span></span>
              </Button>
            )}
            {st.demo && (
              <div className="rounded-lg border border-dashed border-[var(--st-warn-dot)] bg-[var(--st-warn-bg)] p-3 text-[var(--st-warn-fg)]">
                <p className="mb-2 text-xs">{L("نسخة تجريبية: الحسابات التجريبية ليس لها بريد أو جوال يستقبل رمزاً، فالتأكيد هنا بزر. في الموقع الحقيقي يُطلب رمز.", "Demo site: demo accounts have no email or mobile to receive a code, so here you confirm with a button. The real site asks for a code.")}</p>
                <Button size="sm" disabled={demo.isPending} onClick={() => demo.mutate()} data-testid="reauth-demo">{L("تأكيد (حساب تجريبي)", "Confirm (demo account)")}</Button>
              </div>
            )}
            {none && (
              <div className="space-y-3 text-sm">
                <p>{L("لا يوجد بريد أو جوال موثّق نرسل إليه رمزاً. سجّل الخروج ثم ادخل من جديد، وأعد الخطوة خلال 10 دقائق.", "There is no verified email or mobile to send a code to. Sign out, sign in again, then repeat the step within 10 minutes.")}</p>
                <Button size="sm" variant="outline" onClick={() => logout.mutate()} data-testid="reauth-relogin">{L("تسجيل الخروج والدخول من جديد", "Sign out and sign in again")}</Button>
              </div>
            )}
          </div>
        )}

        {challenge && channel && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); verify.mutate({ channel, challengeId: challenge.id, code }); }}>
            <p className="text-sm">{L("أرسلنا رمزاً إلى", "We sent a code to")} <span dir="ltr" className="num font-medium">{challenge.sentTo}</span></p>
            <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus dir="ltr"
              className="num h-11 text-center text-lg tracking-[0.4em]" aria-label={L("الرمز", "Code")} data-testid="reauth-code" />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={code.length < 6 || verify.isPending} data-testid="reauth-verify">{L("تأكيد", "Confirm")}</Button>
              <Button type="button" variant="ghost" disabled={start.isPending} onClick={() => send(channel)}>{L("إعادة الإرسال", "Send again")}</Button>
            </div>
          </form>
        )}

        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter><Button variant="ghost" onClick={() => finish(false)}>{L("إلغاء", "Cancel")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
