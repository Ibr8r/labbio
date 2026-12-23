import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { safeNext } from "./_shared";
import { ArrowLeft, FlaskConical, LogIn, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Note, PageHeader, PageSkeleton, Spinner, Tag } from "@/components/app/ui";

type DemoUser = { email: string; name: string | null };
type UsersState = "loading" | "ready" | "disabled" | "error";

export default function DemoLogin() {
  const { t, L } = useI18n();
  const [, navigate] = useLocation();
  // the page the visitor was heading to before sign-in (e.g. a new request with a chosen category)
  const search = useSearch();
  const nextParam = new URLSearchParams(search).get("next") ?? (() => { try { return sessionStorage.getItem("labbio-login-next"); } catch { return null; } })();
  const next = nextParam ? safeNext(nextParam, "") : "";
  const utils = trpc.useUtils();
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [state, setState] = useState<UsersState>("loading");
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [loginError, setLoginError] = useState("");
  const [failedEmail, setFailedEmail] = useState("");
  const roleFor = (email: string) => {
    if (email === "admin.staff@demo.labbio.test") return { key: "staff", label: L("فريق المنصة", "Platform staff") };
    if (email.startsWith("owner.") && email.endsWith("@demo.labbio.test")) return { key: "provider", label: L("مالك مزود خدمة", "Provider owner") };
    if (email === "maryam.buyer@demo.labbio.test") return { key: "buyer", label: L("مشترية", "Buyer") };
    if (email === "khalid.approver@demo.labbio.test") return { key: "approver", label: L("معتمد — فريق الشركة", "Approver — company team") };
    if (email === "sara.finance@demo.labbio.test") return { key: "finance", label: L("مالية — فريق الشركة", "Finance — company team") };
    if (email === "ahmed.school@demo.labbio.test") return { key: "company", label: L("عضو فريق الشركة", "Company team member") };
    if (email.startsWith("company.") && email.endsWith("@demo.labbio.test")) return { key: "company", label: L("مالك شركة مشترية", "Buyer company owner") };
    if (email.startsWith("personal.") && email.endsWith("@demo.labbio.test")) return { key: "buyer", label: L("مشترٍ فرد", "Individual buyer") };
    if (email.startsWith("merchant.") && email.endsWith("@demo.labbio.test")) return { key: "merchant", label: L("تاجر مورد", "Merchant supplier") };
    return { key: "other", label: L("مستخدم تجريبي", "Demo user") };
  };
  const groups = useMemo(() => {
    const ordered = ["buyer", "approver", "finance", "company", "provider", "merchant", "staff", "other"];
    const map = new Map<string, { key: string; label: string; users: DemoUser[] }>();
    for (const user of users) {
      const role = roleFor(user.email);
      const group = map.get(role.key) ?? { ...role, users: [] };
      group.users.push(user); map.set(role.key, group);
    }
    return ordered.flatMap((key) => map.has(key) ? [map.get(key)!] : []);
    // role labels are derived from the current bilingual locale.
  }, [users, L]);
  useEffect(() => {
    const controller = new AbortController();
    setState("loading"); setLoadError("");
    void (async () => {
      try {
        const response = await fetch("/api/dev/demo-users", { credentials: "include", cache: "no-store", signal: controller.signal });
        if (response.status === 404) { setUsers([]); setState("disabled"); return; }
        if (!response.ok) throw new Error(L("تعذر تحميل مستخدمي العرض التوضيحي.", "Could not load demo users."));
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("users" in body) || !Array.isArray(body.users)) throw new Error(L("استجابة مستخدمي العرض التوضيحي غير صالحة.", "The demo users response is invalid."));
        const valid = body.users.filter((user: unknown): user is DemoUser => Boolean(user && typeof user === "object" && "email" in user && typeof user.email === "string" && (!("name" in user) || user.name === null || typeof user.name === "string")));
        setUsers(valid); setState("ready");
      } catch (error) {
        if (controller.signal.aborted) return;
        setState("error"); setLoadError(errMsg(error, t));
      }
    })();
    return () => controller.abort();
  }, [L, t, retry]);
  function destination(email: string): string {
    if (email === "admin.staff@demo.labbio.test") return "/admin";
    if (email.startsWith("owner.") && email.endsWith("@demo.labbio.test")) return "/provider";
    return "/app";
  }
  async function signIn(email: string) {
    if (pendingEmail) return;
    setPendingEmail(email); setLoginError(""); setFailedEmail("");
    try {
      const response = await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
      if (response.status === 404) { setState("disabled"); setUsers([]); throw new Error(L("التسجيل التجريبي غير متاح في هذا الإصدار.", "Demo sign-in is not available in this build.")); }
      if (!response.ok) throw new Error(L("تعذر تسجيل الدخول التجريبي. حاول مرة أخرى.", "Could not sign in to the demo. Please try again."));
      const body: unknown = await response.json();
      if (!body || typeof body !== "object" || !("ok" in body) || body.ok !== true) throw new Error(L("لم يؤكد الخادم تسجيل الدخول. حاول مرة أخرى.", "The server did not confirm sign-in. Please try again."));
      await utils.auth.me.invalidate();
      toast.success(L("تم تسجيل الدخول إلى العرض التوضيحي", "Signed in to the demo"));
      try { sessionStorage.removeItem("labbio-login-next"); } catch { /* storage unavailable */ }
      navigate(next || destination(email));
    } catch (error) {
      const message = errMsg(error, t); setLoginError(message); setFailedEmail(email); toast.error(message);
    } finally { setPendingEmail(null); }
  }
  return (
    <div className="container max-w-5xl py-8 sm:py-12">
      <Link href="/login" className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-teal"><ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />{t("nav.login")}</Link>
      <PageHeader title={L("تسجيل الدخول التجريبي", "Demo sign-in")} subtitle={L("اختر حساباً لتجربة المساحة المناسبة. تُفتح الصفحة بعد تأكيد الجلسة على الخادم.", "Choose an account to explore its workspace. You are redirected after the server confirms your session.")} badge={<Tag tone="amber"><FlaskConical className="size-3.5" aria-hidden />{L("تطوير فقط", "Development only")}</Tag>} />
      <Note tone="warn" className="mb-7" icon={<ShieldAlert className="size-4" aria-hidden />} title={L("بيئة تطوير فقط — بيانات خيالية", "Development only — fictional data")}><p>{L("الحسابات والبيانات أدناه للعرض التجريبي وليست عملاء أو مزودين حقيقيين. هذا المسار معطل في بيئة الإنتاج.", "The accounts and data below are for demo purposes, not real customers or providers. This route is disabled in production.")}</p></Note>
      {state === "loading" && <PageSkeleton />}
      {state === "disabled" && <EmptyState icon={<ShieldAlert className="size-6" />} title={L("التسجيل التجريبي غير متاح", "Demo sign-in is unavailable")} hint={L("نقطة الدخول التجريبية معطلة في هذه البيئة. استخدم تسجيل الدخول عبر Manus من صفحة الدخول.", "The demo endpoint is disabled in this environment. Use Manus sign-in from the login page.")} action={<Button asChild variant="outline"><Link href="/login">{t("nav.login")}</Link></Button>} />}
      {state === "error" && <ErrorState error={loadError} onRetry={() => setRetry((value) => value + 1)} title={L("تعذر تحميل الحسابات التجريبية", "Could not load demo accounts")} />}
      {loginError && state !== "disabled" && <Note tone="warn" className="mb-6"><p role="alert">{loginError}</p>{failedEmail && <Button variant="outline" size="sm" className="mt-3" disabled={pendingEmail !== null} onClick={() => void signIn(failedEmail)}>{t("a.retry")}</Button>}</Note>}
      {state === "ready" && !users.length && <EmptyState title={L("لا توجد حسابات تجريبية مهيأة", "No demo accounts are configured")} hint={L("أضف الحسابات التجريبية في بيئة التطوير أولاً، ثم أعد تحميل القائمة.", "Set up demo accounts in the development environment, then reload the list.")} />}
      {state === "ready" && users.length > 0 && <div className="space-y-8">{groups.map((group) => <section key={group.key} aria-label={group.label}><div className="mb-3 flex items-center gap-3"><h2 className="text-sm font-semibold text-foreground">{group.label}</h2><Tag>{group.users.length}</Tag></div><div className="grid gap-4 sm:grid-cols-2">{group.users.map((user) => <article key={user.email} className="surface flex flex-col p-5"><p className="text-base font-semibold text-foreground">{user.name || L("مستخدم بدون اسم معروض", "User without a displayed name")}</p><p dir="ltr" className="mt-2 break-all text-start font-mono text-xs text-muted-foreground">{user.email}</p><div className="mt-5 flex flex-1 items-end"><Button className="w-full" disabled={pendingEmail !== null} title={pendingEmail ? L("انتظر اكتمال تسجيل الدخول", "Wait for sign-in to complete") : undefined} onClick={() => void signIn(user.email)}>{pendingEmail === user.email ? <><Spinner />{L("جارٍ تسجيل الدخول…", "Signing in…")}</> : <><LogIn className="size-4" aria-hidden />{L("دخول", "Sign in")}</>}</Button></div></article>)}</div></section>)}<p className="text-center text-xs text-muted-foreground">{L("يتم تحويل المشترين وأعضاء الشركات إلى لوحة المشتري، وأصحاب ملفات المزودين إلى مساحة المزود، وفريق المنصة إلى الإدارة.", "Buyers and company members go to the buyer dashboard; provider owners to the provider workspace; platform staff to admin.")}</p></div>}
    </div>
  );
}
