import { useCallback, useEffect, useState } from "react";
import { ScrollView } from "react-native";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { useSession } from "@/lib/session";
import { Button, Logo, Notice, T } from "./kit";

export function Unlock() {
  const { L, locale } = useI18n();
  const { unlock, signOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = useCallback(() => void unlock(L("افتح جلستك المحفوظة", "Open your saved session")), [unlock, L]);
  useEffect(open, []); // ask once on arrival; the button asks again
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", alignItems: "stretch", padding: 32, gap: 16 }}>
      <Logo />
      <T size={22} weight="bold">{L("التطبيق مقفل", "The app is locked")}</T>
      <T tone="muted">{L("افتحه ببصمتك أو وجهك أو رمز الهاتف.", "Open it with your fingerprint, face or phone passcode.")}</T>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <Button label={L("فتح", "Unlock")} icon="finger-print" onPress={open} />
      <Button label={L("تسجيل الخروج", "Log out")} kind="outline" busy={busy} onPress={() => { setBusy(true); signOut().catch((e) => { setError(errorText(e, locale)); setBusy(false); }); }} />
    </ScrollView>
  );
}
