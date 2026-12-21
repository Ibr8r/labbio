import type React from "react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, LockKeyhole, LogIn, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { manusLoginConfigured, startLogin } from "@/const";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, PageSkeleton, Spinner, Tag, Wordmark } from "@/components/app/ui";
import { safeNext } from "./_shared";
import { PhoneSignIn } from "@/components/app/PhoneSignIn";

type DemoAvailability = "loading" | "available" | "unavailable" | "error";
const NEXT_KEY = "labbio-login-next";

export default function Login() {
  const { t, L } = useI18n();
  const search = useSearch();
  const nextParam = new URLSearchParams(search).get("next");
  const next = nextParam ? safeNext(nextParam, "") : "";
  const me = trpc.auth.me.useQuery(undefined, { retry: false });
  const phoneAvail = trpc.auth.phone.available.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const phoneOn = phoneAvail.data?.enabled === true;
  const emailAvail = trpc.auth.email.available.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const emailOn = emailAvail.data?.enabled === true;
  const [emailStep, setEmailStep] = useState<"phone" | "code" | "name">("phone");
  const [, navigate] = useLocation();
  // Phone sign-up sets the session cookie before the name step; keep the flow on screen until it finishes.
  const [phoneStep, setPhoneStep] = useState<"phone" | "code" | "name">("phone");
  const signedIn = Boolean(me.data) && phoneStep !== "name" && emailStep !== "name";
  // once a code flow has started, the other sign-in options step aside
  const flow: "sms" | "email" | null = phoneStep !== "phone" ? "sms" : emailStep !== "phone" ? "email" : null;
  const [demo, setDemo] = useState<DemoAvailability>("loading");
  const [demoError, setDemoError] = useState("");
  const [retry, setRetry] = useState(0);
  const [loginError, setLoginError] = useState("");
  const manusOn = manusLoginConfigured();
  // already signed in (e.g. back from Manus or the demo) with a saved destination: go there
  useEffect(() => {
    if (me.data && next && phoneStep !== "name" && emailStep !== "name") navigate(next, { replace: true });
  }, [me.data, next, phoneStep, emailStep, navigate]);
  useEffect(() => {
    if (next) { try { sessionStorage.setItem(NEXT_KEY, next); } catch { /* Storage can be unavailable; the visible continuation link still works. */ } }
  }, [next]);
  useEffect(() => {
    const controller = new AbortController();
    setDemo("loading"); setDemoError("");
    void (async () => {
      try {
        const response = await fetch("/api/dev/demo-users", { credentials: "include", cache: "no-store", signal: controller.signal });
        if (response.status === 404) { setDemo("unavailable"); return; }
        if (!response.ok) throw new Error(L("تعذر التحقق من توفر الدخول التجريبي. حاول مرة أخرى لاحقاً.", "Could not check demo sign-in availability. Please try again later."));
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("users" in body) || !Array.isArray(body.users)) throw new Error(L("استجابة الدخول التجريبي غير صالحة.", "The demo sign-in response is invalid."));
        setDemo("available");
      } catch (error) {
        if (controller.signal.aborted) return;
        setDemo("error"); setDemoError(errMsg(error, t));
      }
    })();
    return () => controller.abort();
  }, [L, t, retry]);
  function signIn() {
    setLoginError("");
    try { startLogin(next || "/app"); } catch (error) { const message = errMsg(error, t); setLoginError(message); toast.error(message); }
  }
  const unavailable = [L("كلمة المرور", "Password"), ...(emailOn ? [] : [L("رمز عبر البريد", "Email code")]), ...(phoneOn ? [] : ["SMS"]), L("التحقق الثنائي (2FA)", "Two-factor authentication (2FA)"), "Google", "Apple", "UAE PASS"];
  if (me.isLoading) return <div className="container max-w-3xl py-12"><PageSkeleton /></div>;
  if (me.isError) return <div className="container max-w-3xl py-12"><ErrorState error={me.error} onRetry={() => void me.refetch()} /></div>;
  return (
    <div className="container max-w-5xl py-10 sm:py-16">
      <div className="surface grid overflow-hidden lg:grid-cols-[1.15fr_0.85fr]">
        <section className="p-6 sm:p-10 lg:p-12">
          <Wordmark className="mb-8" />
          <p className="kicker mb-3 text-teal">{L("مرحباً بك في labbio", "Welcome to labbio")}</p>
          <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{signedIn ? L("حسابك جاهز", "Your account is ready") : t("auth.title")}</h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-muted-foreground">{signedIn ? L("أنت مسجّل الدخول بالفعل. تابع إلى لوحة التحكم أو إلى الوجهة المحفوظة.", "You are already signed in. Continue to your dashboard or saved destination.") : (emailOn || phoneOn) ? L(`هوية واحدة، ومساحات حسب حسابك: مشترٍ، مزود خدمة، شركة أو فريق الإدارة. ادخل ${emailOn && phoneOn ? "ببريدك الإلكتروني أو برقم موبايلك" : emailOn ? "ببريدك الإلكتروني" : "برقم موبايلك"} برمز لمرة واحدة، دون كلمة مرور.`, `One identity with access based on your account: buyer, provider, company or staff. Sign in with a one-time code sent to your ${emailOn && phoneOn ? "email or mobile" : emailOn ? "email" : "mobile"} — no password.`) : manusOn ? L("هوية واحدة، ومساحات حسب حسابك: مشترٍ، مزود خدمة، شركة أو فريق الإدارة. في هذه النسخة يتم تسجيل الدخول عبر Manus فقط.", "One identity with access based on your account: buyer, provider, company or staff. This release uses Manus sign-in only.") : L("هوية واحدة، ومساحات حسب حسابك: مشترٍ، مزود خدمة، شركة أو فريق الإدارة.", "One identity with access based on your account: buyer, provider, company or staff.")}</p>
          {next && !signedIn && <Note className="my-6" tone="info" title={L("سنعيدك إلى حيث كنت", "We'll bring you back")}><p>{L("بعد تسجيل الدخول تعود مباشرة إلى الصفحة التي طلبتها مع اختياراتك (مثل التصنيف).", "After signing in you go straight back to the page you asked for, with your choices (such as the category).")}</p></Note>}
          {signedIn ? <div className="mt-7 flex flex-wrap gap-3"><Button asChild size="lg"><Link href="/app">{t("nav.dashboard")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>{next && <Button asChild variant="outline" size="lg"><Link href={next}>{L("المتابعة إلى وجهتك", "Continue to your destination")}</Link></Button>}</div> : <div className="mt-7 space-y-3">{(() => {
            const or = (k: string) => <div key={k} className="flex items-center gap-3 py-2 text-xs text-muted-foreground" aria-hidden><span className="h-px flex-1 bg-border" />{L("أو", "or")}<span className="h-px flex-1 bg-border" /></div>;
            const parts: Array<{ key: string; node: React.ReactNode }> = [];
            const done = (r: { isNew: boolean }) => navigate(r.isNew ? (next ? next : "/account/types?new=1") : next || "/app");
            if (emailOn && flow !== "sms") parts.push({ key: "email", node: <PhoneSignIn key="email" channel="email" mode="login" onStepChange={setEmailStep} onDone={done} /> });
            if (phoneOn && flow !== "email") parts.push({ key: "sms", node: <PhoneSignIn key="sms" mode="login" onStepChange={setPhoneStep} onDone={done} /> });
            if (manusOn && !flow) parts.push({ key: "manus", node: <div key="manus" className="space-y-3"><Button size="lg" variant={emailOn || phoneOn ? "outline" : "default"} className="w-full sm:w-auto" onClick={signIn}><LogIn className="size-4" aria-hidden />{L("الدخول عبر Manus", "Continue with Manus")}</Button><p className="text-xs leading-relaxed text-muted-foreground">{L("قد تحتاج إلى تأكيد الدخول مع مزود الهوية. تُحفظ الجلسة في ملف ارتباط HttpOnly آمن.", "You may need to confirm sign-in with the identity provider. Your session uses a secure HttpOnly cookie.")}</p>{loginError && <p role="alert" className="text-sm text-destructive">{loginError}</p>}</div> });
            if (!parts.length) return <Note tone="warn" title={L("تسجيل الدخول غير مُهيأ في هذه البيئة", "Sign-in is not configured in this environment")}><p>{L("يتطلب الدخول إعداد إرسال البريد (SMTP) لرموز الدخول بالبريد، أو تفعيل الدخول برقم الموبايل مع مزود رسائل SMS، أو مزود هوية Manus. لم تُضبط هذه الإعدادات هنا.", "Sign-in needs email sending (SMTP) for email codes, mobile sign-in with an SMS provider, or the Manus identity provider. These are not set up here.")}{demo === "available" ? " " + L("يمكنك تجربة المنصة بالحسابات التجريبية أدناه.", "You can try the platform with the demo accounts below.") : ""}</p></Note>;
            return parts.flatMap((p, i) => (i ? [or(`or-${p.key}`), p.node] : [p.node]));
          })()}</div>}
          <div className="mt-8 border-t border-border pt-6"><p className="mb-3 text-sm font-semibold text-foreground">{L("الخيارات غير المتاحة في هذه النسخة", "Options unavailable in this release")}</p><ul className="grid gap-2 sm:grid-cols-2">{unavailable.map((item) => <li key={item} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"><span>{item}</span><Tag>{t("flags.off")}</Tag></li>)}</ul><p className="mt-3 text-xs leading-relaxed text-muted-foreground">{phoneOn ? L("هذه الخيارات تتطلب تكاملات خارجية ومفاتيح لم تُهيأ. لا توجد حسابات بكلمة مرور في هذه النسخة.", "These options require external integrations and keys that are not configured. Password accounts are not available in this release.") : L("هذه الخيارات تتطلب تكاملات خارجية ومفاتيح لم تُهيأ. لا توجد حسابات بكلمة مرور أو رمز SMS في هذه النسخة.", "These options require external integrations and keys that are not configured. Password accounts and SMS codes are not available in this release.")}</p></div>
          <div className="mt-6 border-t border-border pt-5">{demo === "available" && <Link href={next ? `/dev/demo?next=${encodeURIComponent(next)}` : "/dev/demo"} className="text-sm font-semibold text-teal hover:underline">{t("auth.demo")}</Link>}{demo === "loading" && <span role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground"><Spinner />{t("a.loading")}</span>}{demo === "error" && <div role="alert" className="space-y-2 text-xs text-muted-foreground"><p>{demoError}</p><Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>{t("a.retry")}</Button></div>}</div>
        </section>
        <aside className="ink-gradient grain relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"><div className="pointer-events-none absolute -end-20 -top-16 size-64 rounded-full border border-teal/25" aria-hidden /><div className="relative"><ShieldCheck className="mb-6 size-8 text-teal-300" aria-hidden /><h2 className="text-2xl font-bold leading-relaxed">{t("app.tagline")}</h2><p className="mt-5 text-sm leading-relaxed text-slate-300">{L("مقارنة منظمة، وهوية محمية، وقرار يعود إليك. تعمل labbio كوسيط رقمي ولا تحتفظ بأموال التعاملات.", "Organized comparison, protected identities and a decision that remains yours. labbio is a digital intermediary and holds no transaction funds.")}</p></div><div className="relative mt-10 border-t border-white/10 pt-6"><LockKeyhole className="mb-3 size-5 text-teal-300" aria-hidden /><p className="text-sm text-slate-200">{manusOn && !emailOn && !phoneOn ? L("تسجيل الدخول عبر مزود هوية Manus", "Sign-in through the Manus identity provider") : L("دخول برمز لمرة واحدة، دون كلمات مرور تُحفظ لدينا", "One-time code sign-in — we store no passwords")}</p><Link href="/page/privacy" className="mt-4 inline-block text-xs text-slate-400 underline underline-offset-4 hover:text-white">{L("اقرأ سياسة الخصوصية المبدئية", "Read the initial privacy policy")}</Link></div></aside>
      </div>
      <p className="mt-6 text-center text-xs text-muted-foreground"><Link href="/" className="hover:text-teal">{L("العودة إلى الصفحة الرئيسية", "Return to the home page")}</Link></p>
    </div>
  );
}
