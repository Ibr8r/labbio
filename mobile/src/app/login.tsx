import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { demoSignIn, demoUsers } from "@/api/demo";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { useSession } from "@/lib/session";
import { Button, Card, Failed, Field, Loading, Logo, Notice, Row, T } from "@/ui/kit";

type Channel = "phone" | "email";
const RESEND_S = 60;

export default function Login() {
  const { L, t, locale, setLocale } = useI18n();
  const { signIn, ended } = useSession();
  const insets = useSafeAreaInsets();
  const phone = trpc.auth.phone.available.useQuery();
  const email = trpc.auth.email.available.useQuery();
  const demo = useQuery({ queryKey: ["demo-users"], queryFn: demoUsers });
  const channels: Channel[] = [...(phone.data?.enabled ? ["phone" as const] : []), ...(email.data?.enabled ? ["email" as const] : [])];
  const [picked, setPicked] = useState<Channel | null>(null);
  const channel = picked ?? channels[0];

  const phoneStart = trpc.auth.phone.start.useMutation();
  const emailStart = trpc.auth.email.start.useMutation();
  const phoneVerify = trpc.auth.phone.verify.useMutation();
  const emailVerify = trpc.auth.email.verify.useMutation();
  const [to, setTo] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const run = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError("");
    try { await fn(); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(null); }
  };
  const send = () => run("send", async () => {
    const r = channel === "phone" ? await phoneStart.mutateAsync({ phone: to, locale }) : await emailStart.mutateAsync({ email: to.trim(), locale });
    setCode("");
    setChallenge(r.challengeId);
    setWait(RESEND_S);
  });
  const verify = () => run("verify", async () => {
    const input = { challengeId: challenge!, code: code.trim(), client: "mobile" as const };
    const r = channel === "phone" ? await phoneVerify.mutateAsync(input) : await emailVerify.mutateAsync(input);
    if (!r.sessionToken) throw new Error("SERVER_TOO_OLD");
    await signIn(r.sessionToken);
  });

  if (phone.isLoading || email.isLoading) return <Loading />;
  if (phone.isError || email.isError) return <Failed error={phone.error ?? email.error} retry={() => { void phone.refetch(); void email.refetch(); void demo.refetch(); }} />;
  const users = demo.data ?? [];

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 24, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, gap: 16 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Logo size={64} />
          <Button kind="outline" label={locale === "ar" ? "English" : "العربية"} onPress={() => void setLocale(locale === "ar" ? "en" : "ar")} />
        </View>
        <T size={24} weight="bold" accessibilityRole="header">{t("auth.title")}</T>
        <T tone="muted">{t("app.tagline")}</T>
        {ended ? <Notice tone="warn">{L("انتهت جلستك على هذا الجهاز. سجّل الدخول من جديد.", "Your session on this device has ended. Sign in again.")}</Notice> : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}

        {!channels.length ? <Notice tone="warn">{L("الدخول برمز الهاتف أو البريد غير مفعّل على هذا الخادم.", "Phone and email codes are not enabled on this server.")}</Notice> : challenge ? (
          <>
            <T>{L("أرسلنا رمزاً إلى", "We sent a code to")} <T weight="semi" style={{ writingDirection: "ltr" }}>{`\u2066${to}\u2069`}</T></T>
            <Field label={L("رمز التحقق", "Verification code")} value={code} onChangeText={setCode} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete={Platform.OS === "android" ? "sms-otp" : "one-time-code"} maxLength={6} autoFocus style={{ textAlign: "center", fontSize: 24, letterSpacing: 6 }} />
            <Button label={L("دخول", "Sign in")} busy={busy === "verify"} disabled={code.trim().length < 6 || !!busy} onPress={() => void verify()} />
            <Button kind="outline" label={wait > 0 ? L(`إعادة الإرسال بعد ${wait} ث`, `Resend in ${wait}s`) : L("إعادة إرسال الرمز", "Resend the code")} disabled={wait > 0 || !!busy} busy={busy === "send"} onPress={() => void send()} />
            <Button kind="outline" label={channel === "phone" ? L("تغيير الرقم", "Change number") : L("تغيير البريد", "Change email")} disabled={!!busy} onPress={() => { setChallenge(null); setError(""); }} />
          </>
        ) : (
          <>
            {channel === "phone" ? (
              <Field key="phone" label={L("رقم الجوال", "Mobile number")} hint={L("أرقام الإمارات حالياً.", "UAE numbers for now.")} value={to} onChangeText={setTo} placeholder="050 123 4567" keyboardType="phone-pad" textContentType="telephoneNumber" autoComplete="tel" style={{ textAlign: "left", writingDirection: "ltr" }} />
            ) : (
              <Field key="email" label={L("البريد الإلكتروني", "Email")} value={to} onChangeText={setTo} placeholder="name@example.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} textContentType="emailAddress" autoComplete="email" style={{ textAlign: "left", writingDirection: "ltr" }} />
            )}
            <Button label={L("أرسل الرمز", "Send the code")} busy={busy === "send"} disabled={to.trim().length < 7 || !!busy} onPress={() => void send()} />
            {channels.length > 1 ? <Button kind="outline" label={channel === "phone" ? L("استخدم البريد بدلاً منه", "Use email instead") : L("استخدم رقم الجوال بدلاً منه", "Use mobile number instead")} onPress={() => { setPicked(channel === "phone" ? "email" : "phone"); setTo(""); setError(""); }} /> : null}
          </>
        )}

        {users.length && !challenge ? (
          <Card>
            <T weight="bold">{L("حسابات تجريبية", "Demo accounts")}</T>
            <T size={13} tone="muted">{L("تظهر على خادم التجربة فقط.", "Shown on a demo server only.")}</T>
            {users.map((u) => (
              <Row key={u.email} icon="person-circle-outline" title={u.name || u.email} sub={u.email} onPress={busy ? undefined : () => void run(u.email, async () => signIn(await demoSignIn(u.email)))} />
            ))}
          </Card>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
