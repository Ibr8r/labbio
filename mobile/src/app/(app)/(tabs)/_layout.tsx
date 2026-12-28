import { useRouter } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { Pressable, View } from "react-native";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { Icon, T, type IconName } from "@/ui/kit";
import { TabBar } from "@/ui/TabBar";
import { useTheme } from "@/ui/theme";

export default function TabsLayout() {
  const { c } = useTheme();
  const { L } = useI18n();
  const { account } = useAccount();
  const router = useRouter();
  const poll = { refetchInterval: 60_000 };
  const pending = trpc.pending.list.useQuery(undefined, poll);
  const chats = trpc.messaging.list.useQuery({ page: 1, pageSize: 30, account: account.key }, poll);
  const news = trpc.notification.unreadByAccount.useQuery(undefined, poll);
  const unread = (chats.data?.items ?? []).filter((x) => x.unread > 0).length;
  const buys = account.kind === "buyer" || account.kind === "company";
  const button = (icon: IconName, label: string, n: number, to: string) => (
    <Pressable hitSlop={6} accessibilityRole="button" accessibilityLabel={n ? `${label} (${n})` : label} onPress={() => router.push(to as never)} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
      <Icon name={icon} size={25} color={c.heading} />
      {n ? <View style={{ position: "absolute", top: 3, end: 1, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: "center", justifyContent: "center", backgroundColor: c.primary }}><T size={10} weight="bold" style={{ color: c.onPrimary, lineHeight: 18 }}>{n > 99 ? "99+" : n}</T></View> : null}
    </Pressable>
  );
  return (
    <Tabs
      tabBar={(p) => <TabBar state={p.state} emitter={p.emitter} navigateToTab={p.navigateToTab} waiting={pending.data?.byAccount[account.key] ?? 0} />}
      screenOptions={{
        headerStyle: { backgroundColor: c.bg },
        headerTitleStyle: { fontFamily: "Cairo-Bold", color: c.heading },
        headerTitleAlign: "left",
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: c.bg },
        headerRight: () => (
          <View style={{ flexDirection: "row", paddingEnd: 8 }}>
            {button("chatbubbles-outline", L("الرسائل", "Messages"), unread, "/messages")}
            {button("notifications-outline", L("الإشعارات", "Notifications"), news.data?.[account.key] ?? 0, "/notifications")}
          </View>
        ),
      }}
    >
      <Tabs.Screen name="app/index" options={{ title: L("لبيبد", "LabiBid") }} />
      <Tabs.Screen name="requests" options={{ title: buys ? L("طلباتي", "My requests") : L("الفرص", "Opportunities") }} />
      <Tabs.Screen name="offers" options={{ title: buys ? L("العروض", "Offers") : L("عروضي", "My offers") }} />
      <Tabs.Screen name="more" options={{ title: L("حسابي", "Account") }} />
    </Tabs>
  );
}
