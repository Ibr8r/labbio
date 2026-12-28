import { useRouter } from "expo-router";
import { ScrollView } from "react-native";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { sectionsOf } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { AccountSwitcher } from "@/ui/AccountSwitcher";
import { Card, Icon, Row, type IconName } from "@/ui/kit";

/** Every other section of the account. They open as pages of the site, inside the app. */
export default function More() {
  const { t, L, locale } = useI18n();
  const { account } = useAccount();
  const router = useRouter();
  const open = useOpen();
  const unread = trpc.notification.unreadByAccount.useQuery();
  const arrow = <Icon name={locale === "ar" ? "chevron-back" : "chevron-forward"} size={18} />;
  const n = (unread.data?.[account.key] ?? 0);
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
      <AccountSwitcher />
      <Card>
        <Row icon="hourglass-outline" title={L("بانتظارك", "Waiting for you")} trailing={arrow} onPress={() => router.push("/pending" as never)} />
        <Row icon="chatbubbles-outline" title={L("الرسائل", "Messages")} trailing={arrow} onPress={() => router.push("/messages" as never)} />
        <Row icon="notifications-outline" title={L("الإشعارات", "Notifications")} sub={n ? L(`غير مقروءة: ${n}`, `Unread: ${n}`) : undefined} trailing={arrow} onPress={() => router.push("/notifications")} />
        {sectionsOf(account.kind).map((s) => <Row key={s.path} icon={s.icon as IconName} title={t(s.label)} trailing={arrow} onPress={() => open(s.path)} />)}
      </Card>
      <Card>
        <Row icon="phone-portrait-outline" title={L("إعدادات التطبيق", "App settings")} sub={L("اللغة والمظهر وقفل البصمة وتسجيل الخروج", "Language, appearance, lock and log out")} trailing={arrow} onPress={() => router.push("/settings")} />
      </Card>
    </ScrollView>
  );
}
