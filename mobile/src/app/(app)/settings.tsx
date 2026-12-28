import Constants from "expo-constants";
import { useState } from "react";
import { Platform, ScrollView, Switch } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { useAccount } from "@/lib/account";
import { useSession } from "@/lib/session";
import { Button, Card, Icon, Notice, Row, T } from "@/ui/kit";
import { useTheme, type Mode } from "@/ui/theme";

export default function Settings() {
  const { L, locale, setLocale } = useI18n();
  const { c, mode, setMode } = useTheme();
  const { me } = useAccount();
  const { signOut, biometric, setBiometric } = useSession();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const check = (on: boolean) => <Icon name={on ? "radio-button-on" : "radio-button-off"} color={on ? c.primary : undefined} />;
  const modes: [Mode, string][] = [["system", L("حسب الهاتف", "Same as the phone")], ["light", L("فاتح", "Light")], ["dark", L("داكن", "Dark")]];

  const toggle = async (on: boolean) => {
    setError("");
    const r = await setBiometric(on, on ? L("فعّل القفل", "Turn on the lock") : L("أوقف القفل", "Turn off the lock"));
    if (r === "unavailable") setError(L("فعّل البصمة أو الوجه أو رمز القفل في إعدادات هاتفك أولاً.", "Set up a fingerprint, face or passcode in your phone's settings first."));
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 12 }}>
      <Card>
        <Row icon="person-circle-outline" title={me.user.name || L("بدون اسم", "No name")} sub={me.user.email || me.user.phone || undefined} />
      </Card>
      {Platform.OS === "web" ? null : (
        <Card>
          <Row icon="finger-print" title={L("القفل بالبصمة أو الوجه", "Fingerprint or face lock")} sub={L("يُطلب عند فتح التطبيق وبعد دقيقتين خارجه.", "Asked when the app opens and after two minutes away.")}
            trailing={<Switch value={biometric} onValueChange={(v) => void toggle(v)} trackColor={{ true: c.primary }} accessibilityLabel={L("القفل بالبصمة أو الوجه", "Fingerprint or face lock")} />} />
        </Card>
      )}
      <Card>
        <T weight="bold">{L("اللغة", "Language")}</T>
        <Row role="radio" selected={locale === "ar"} icon="language" title="العربية" trailing={check(locale === "ar")} onPress={() => void setLocale("ar")} />
        <Row role="radio" selected={locale === "en"} icon="language" title="English" trailing={check(locale === "en")} onPress={() => void setLocale("en")} />
      </Card>
      <Card>
        <T weight="bold">{L("المظهر", "Appearance")}</T>
        {modes.map(([m, label]) => <Row key={m} role="radio" selected={mode === m} icon={m === "dark" ? "moon-outline" : m === "light" ? "sunny-outline" : "phone-portrait-outline"} title={label} trailing={check(mode === m)} onPress={() => setMode(m)} />)}
      </Card>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <Button kind="danger" icon="log-out-outline" label={L("تسجيل الخروج", "Log out")} busy={busy} onPress={() => { setBusy(true); setError(""); signOut().catch((e) => { setError(errorText(e, locale)); setBusy(false); }); }} />
      <T size={12} tone="muted" center>{`LabiBid ${Constants.expoConfig?.version ?? ""}`}</T>
    </ScrollView>
  );
}
