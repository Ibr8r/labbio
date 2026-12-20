import { useEffect, useRef, useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { ArrowRight, Mail, MessageSquareText, Pencil, Smartphone } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Spinner } from "@/components/app/ui";

type Mode = "login" | "link";
type Step = { kind: "phone" } | { kind: "code"; challengeId: string; masked: string } | { kind: "name" };

/** Server messages are English; show the person's language for the ones this flow can produce. */
function usePhoneError() {
  const { L, t } = useI18n();
  return (e: unknown): string => {
    const m = e instanceof TRPCClientError ? String(e.message) : "";
    const wait = /^Please wait (\d+) seconds/.exec(m);
    if (wait) return L(`انتظر ${wait[1]} ثانية قبل طلب رمز جديد.`, `Please wait ${wait[1]} seconds before requesting another code.`);
    const left = /^Incorrect code\. (\d+) attempt/.exec(m);
    if (left) return L(`الرمز غير صحيح. بقي ${left[1]} محاولات.`, `Incorrect code. ${left[1]} attempt(s) left.`);
    const known: Array<[RegExp, string, string]> = [
      [/^Enter a valid email address/, "أدخل بريداً إلكترونياً صحيحاً.", "Enter a valid email address."],
      [/^Too many codes were requested for this address/, "طُلبت رموز كثيرة لهذا البريد. حاول لاحقاً.", "Too many codes were requested for this address. Try again later."],
      [/^We could not send the code\. Check the address/, "تعذر إرسال الرمز. تأكد من البريد وحاول مرة أخرى.", "We could not send the code. Check the address and try again."],
      [/^Email codes are temporarily unavailable/, "رموز البريد غير متاحة مؤقتاً. حاول لاحقاً.", "Email codes are temporarily unavailable. Please try again later."],
      [/^Email sign-in is not available/, "الدخول بالبريد الإلكتروني غير متاح حالياً.", "Email sign-in is not available yet."],
      [/^Enter a UAE mobile number/, "أدخل رقم موبايل إماراتي، مثل 050 123 4567.", "Enter a UAE mobile number, for example 050 123 4567."],
      [/^Enter the 6-digit code/, "أدخل الرمز المكوّن من 6 أرقام.", "Enter the 6-digit code."],
      [/^Incorrect code\. Request a new code/, "الرمز غير صحيح. اطلب رمزاً جديداً.", "Incorrect code. Request a new code."],
      [/^This code has expired/, "انتهت صلاحية الرمز أو تجاوزت عدد المحاولات. اطلب رمزاً جديداً.", "This code has expired or was tried too many times. Request a new code."],
      [/^Too many codes were requested for this number/, "طُلبت رموز كثيرة لهذا الرقم. حاول لاحقاً.", "Too many codes were requested for this number. Try again later."],
      [/^Too many codes were requested from this network/, "طُلبت رموز كثيرة من هذه الشبكة. حاول لاحقاً.", "Too many codes were requested from this network. Try again later."],
      [/^We could not send the code/, "تعذر إرسال الرمز. تأكد من الرقم وحاول مرة أخرى.", "We could not send the code. Check the number and try again."],
      [/^Phone codes are temporarily unavailable/, "رموز الموبايل غير متاحة مؤقتاً. حاول لاحقاً.", "Phone codes are temporarily unavailable. Please try again later."],
      [/^Phone sign-in is not available/, "الدخول برقم الموبايل غير متاح حالياً.", "Phone sign-in is not available yet."],
      [/^This account is suspended or closed/, "هذا الحساب موقوف أو مغلق. تواصل مع الدعم.", "This account is suspended or closed. Contact support."],
      [/^This number is already used by another/, "هذا الرقم مستخدم في حساب labbio آخر.", "This number is already used by another labbio account."],
      [/^This number is already verified/, "هذا الرقم موثّق في حسابك مسبقاً.", "This number is already verified on your account."],
    ];
    for (const [re, ar, en] of known) if (re.test(m)) return L(ar, en);
    return errMsg(e, t);
  };
}

/** Android Chrome: fill the code from the SMS automatically (the SMS ends with "@host #code"). */
function useWebOtp(active: boolean, onCode: (code: string) => void) {
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    if (!active || typeof window === "undefined" || !("OTPCredential" in window)) return;
    const ac = new AbortController();
    (navigator.credentials.get({ otp: { transport: ["sms"] }, signal: ac.signal } as CredentialRequestOptions) as Promise<(Credential & { code?: string }) | null>)
      .then((c) => { if (c?.code) cb.current(c.code); })
      .catch(() => { /* aborted or unsupported: the person types the code */ });
    return () => ac.abort();
  }, [active]);
}

/** Sign-in with a one-time code sent by SMS (channel "sms") or by email (channel "email", sign-in only). */
export function PhoneSignIn({ mode, onDone, onStepChange, initialPhone = "", channel = "sms" }: { mode: Mode; onDone: (r: { isNew: boolean }) => void; onStepChange?: (step: Step["kind"]) => void; initialPhone?: string; channel?: "sms" | "email" }) {
  const byEmail = channel === "email";
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const phoneError = usePhoneError();
  const [step, setStep] = useState<Step>({ kind: "phone" });
  const [phone, setPhone] = useState(initialPhone);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [isNew, setIsNew] = useState(false);

  const stepCb = useRef(onStepChange);
  stepCb.current = onStepChange;
  useEffect(() => { stepCb.current?.(step.kind); }, [step.kind]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((v) => v - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const start = trpc.auth.phone.start.useMutation();
  const verify = trpc.auth.phone.verify.useMutation();
  const startLink = trpc.auth.phone.startLink.useMutation();
  const verifyLink = trpc.auth.phone.verifyLink.useMutation();
  const setNameM = trpc.auth.phone.setName.useMutation();
  const emailStart = trpc.auth.email.start.useMutation();
  const emailVerify = trpc.auth.email.verify.useMutation();
  const busy = start.isPending || verify.isPending || startLink.isPending || verifyLink.isPending || setNameM.isPending || emailStart.isPending || emailVerify.isPending;

  async function sendCode() {
    setError("");
    try {
      const lang = locale === "en" ? "en" as const : "ar" as const;
      if (byEmail) {
        const r = await emailStart.mutateAsync({ email: phone, locale: lang });
        setCode("");
        setResendIn(r.resendInSec);
        setStep({ kind: "code", challengeId: r.challengeId, masked: r.emailMasked });
        return;
      }
      const input = { phone, locale: lang };
      const r = mode === "login" ? await start.mutateAsync(input) : await startLink.mutateAsync(input);
      setCode("");
      setResendIn(r.resendInSec);
      setStep({ kind: "code", challengeId: r.challengeId, masked: r.phoneMasked });
    } catch (e) {
      setError(phoneError(e));
    }
  }

  async function submitCode(value = code) {
    if (step.kind !== "code" || value.length !== 6 || busy) return;
    setError("");
    try {
      if (mode === "login") {
        const r = byEmail ? await emailVerify.mutateAsync({ challengeId: step.challengeId, code: value }) : await verify.mutateAsync({ challengeId: step.challengeId, code: value });
        setIsNew(r.isNew);
        // Refresh the signed-in user only at the end: pages that switch on auth.me would unmount this flow mid-way.
        if (r.needsProfile) { setStep({ kind: "name" }); return; }
        await utils.auth.me.invalidate();
        onDone({ isNew: r.isNew });
      } else {
        await verifyLink.mutateAsync({ challengeId: step.challengeId, code: value });
        await utils.auth.phone.mine.invalidate();
        onDone({ isNew: false });
      }
    } catch (e) {
      setCode("");
      setError(phoneError(e));
    }
  }

  async function saveName() {
    setError("");
    try {
      await setNameM.mutateAsync({ name });
      await utils.auth.me.invalidate();
      onDone({ isNew });
    } catch (e) {
      setError(phoneError(e));
    }
  }

  useWebOtp(step.kind === "code" && !byEmail, (c) => { setCode(c); void submitCode(c); });

  if (step.kind === "name") {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
        <p className="text-sm font-semibold text-foreground">{byEmail ? L("تم التحقق من بريدك ✓", "Your email is verified ✓") : L("تم التحقق من رقمك ✓", "Your number is verified ✓")}</p>
        <div className="space-y-1.5">
          <Label htmlFor={`${channel}-name`}>{L("ما اسمك؟", "What's your name?")}</Label>
          <Input id={`${channel}-name`} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required minLength={2} autoFocus />
          <p className="text-xs text-muted-foreground">{L("يظهر اسمك لمزودي الخدمة بعد الترسية فقط.", "Providers see your name only after an award.")}</p>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy || name.trim().length < 2}>{busy ? <Spinner /> : null}{L("متابعة", "Continue")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>
      </form>
    );
  }

  if (step.kind === "code") {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submitCode(); }}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {byEmail ? <Mail className="size-4 text-teal" aria-hidden /> : <MessageSquareText className="size-4 text-teal" aria-hidden />}
          <span>{L("أرسلنا رمزاً من 6 أرقام إلى", "We sent a 6-digit code to")}</span>
          <span dir="ltr" className="font-semibold text-foreground">{step.masked}</span>
          <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-teal hover:underline" onClick={() => { setStep({ kind: "phone" }); setError(""); }}><Pencil className="size-3" aria-hidden />{byEmail ? L("تغيير البريد", "Change email") : L("تغيير الرقم", "Change number")}</button>
        </div>
        <Label htmlFor={`${channel}-code`} className="sr-only">{L("رمز التحقق", "Verification code")}</Label>
        <div dir="ltr" className="flex justify-start rtl:justify-end">
          <InputOTP id={`${channel}-code`} maxLength={6} value={code} onChange={(v) => { const d = v.replace(/\D/g, ""); setCode(d); if (d.length === 6) void submitCode(d); }} autoComplete="one-time-code" inputMode="numeric" pattern="^[0-9]*$" autoFocus disabled={busy} aria-invalid={Boolean(error)}>
            <InputOTPGroup>{[0, 1, 2, 3, 4, 5].map((i) => <InputOTPSlot key={i} index={i} className="h-11 w-11 text-base" />)}</InputOTPGroup>
          </InputOTP>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="lg" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : null}{mode === "login" ? L("تأكيد الدخول", "Sign in") : L("تأكيد الرقم", "Verify number")}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy || resendIn > 0} onClick={() => void sendCode()}>
            {resendIn > 0 ? L(`إعادة الإرسال بعد ${resendIn} ث`, `Resend in ${resendIn}s`) : L("إعادة إرسال الرمز", "Resend code")}
          </Button>
        </div>
      </form>
    );
  }

  if (byEmail) {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void sendCode(); }}>
        <div className="space-y-1.5">
          <Label htmlFor="email-address">{L("البريد الإلكتروني", "Email address")}</Label>
          <div dir="ltr" className="flex max-w-sm items-stretch overflow-hidden rounded-md border border-input bg-background focus-within:ring-[3px] focus-within:ring-ring/50">
            <span className="flex items-center border-r border-input bg-muted/40 px-3 text-muted-foreground"><Mail className="size-4" aria-hidden /></span>
            <input id="email-address" type="email" inputMode="email" autoComplete="email" placeholder="name@company.ae" className="h-11 min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-muted-foreground/70" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={254} required disabled={busy} aria-invalid={Boolean(error)} aria-describedby="email-hint" />
          </div>
          <p id="email-hint" className="text-xs text-muted-foreground">{L("سنرسل رمز دخول من 6 أرقام إلى بريدك. لا حاجة لكلمة مرور.", "We'll email you a 6-digit sign-in code. No password needed.")}</p>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(phone.trim())}>{busy ? <Spinner /> : null}{L("أرسل رمز الدخول", "Email me a code")}</Button>
      </form>
    );
  }

  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void sendCode(); }}>
      <div className="space-y-1.5">
        <Label htmlFor="phone-number">{L("رقم الموبايل", "Mobile number")}</Label>
        <div dir="ltr" className="flex max-w-sm items-stretch overflow-hidden rounded-md border border-input bg-background focus-within:ring-[3px] focus-within:ring-ring/50">
          <span className="flex items-center gap-1.5 border-r border-input bg-muted/40 px-3 text-sm text-muted-foreground"><Smartphone className="size-4" aria-hidden />+971</span>
          <input id="phone-number" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="50 123 4567" className="h-11 min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-muted-foreground/70" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} required disabled={busy} aria-invalid={Boolean(error)} aria-describedby="phone-hint" />
        </div>
        <p id="phone-hint" className="text-xs text-muted-foreground">{L("أرقام الموبايل الإماراتية فقط. سنرسل رمز تحقق برسالة SMS.", "UAE mobile numbers only. We'll text you a verification code.")}</p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy || phone.trim().length < 7}>{busy ? <Spinner /> : null}{L("أرسل رمز التحقق", "Send code")}</Button>
    </form>
  );
}
