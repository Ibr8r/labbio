import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { Icon, type IconName } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

export default function TabsLayout() {
  const { c } = useTheme();
  const { L } = useI18n();
  const { account } = useAccount();
  const insets = useSafeAreaInsets();
  const pending = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  const chats = trpc.messaging.list.useQuery({ page: 1, pageSize: 30, account: account.key }, { refetchInterval: 60_000 });
  const waiting = pending.data?.byAccount[account.key] ?? 0;
  const unread = (chats.data?.items ?? []).filter((x) => x.unread > 0).length;
  const icon = (name: IconName, on: IconName) => ({ focused, color }: { focused: boolean; color: unknown }) => <Icon name={focused ? on : name} color={color as string} size={23} />;
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.card },
        headerTitleStyle: { fontFamily: "Cairo-Bold", color: c.text },
        headerTintColor: c.link,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: c.bg },
        tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border, height: 62 + insets.bottom, paddingTop: 4 },
        tabBarLabelStyle: { fontFamily: "Cairo-SemiBold", fontSize: 11, lineHeight: 20 },
        tabBarActiveTintColor: c.link,
        tabBarInactiveTintColor: c.mutedText,
        tabBarBadgeStyle: { backgroundColor: c[account.kind], color: "#ffffff", fontFamily: "Cairo-SemiBold", fontSize: 11 },
      }}
    >
      <Tabs.Screen name="app/index" options={{ title: L("الرئيسية", "Home"), headerTitle: L("لبيبد", "LabiBid"), tabBarIcon: icon("home-outline", "home") }} />
      <Tabs.Screen name="pending" options={{ title: L("بانتظارك", "Waiting"), tabBarBadge: waiting || undefined, tabBarIcon: icon("notifications-outline", "notifications") }} />
      <Tabs.Screen name="messages" options={{ title: L("الرسائل", "Messages"), tabBarBadge: unread || undefined, tabBarIcon: icon("chatbubbles-outline", "chatbubbles") }} />
      <Tabs.Screen name="more" options={{ title: L("المزيد", "More"), tabBarIcon: icon("menu-outline", "menu") }} />
    </Tabs>
  );
}
