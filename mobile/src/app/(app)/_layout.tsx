import { Stack } from "expo-router";
import { useI18n } from "@/i18n";
import { AccountProvider } from "@/lib/account";
import { Failed, Loading } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

export default function AppLayout() {
  const { c } = useTheme();
  const { L } = useI18n();
  return (
    <AccountProvider loading={<Loading />} failed={(error, retry) => <Failed error={error} retry={retry} />}>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: c.card },
          headerTintColor: c.link,
          headerTitleStyle: { fontFamily: "Cairo-Bold", color: c.text },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: "minimal",
          contentStyle: { backgroundColor: c.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: L("لبيبد", "LabiBid") }} />
        <Stack.Screen name="site" options={{ title: "" }} />
        <Stack.Screen name="pending" options={{ title: L("بانتظارك", "Waiting for you") }} />
        <Stack.Screen name="messages/index" options={{ title: L("الرسائل", "Messages") }} />
        <Stack.Screen name="messages/[id]" options={{ title: L("محادثة", "Conversation") }} />
        <Stack.Screen name="notifications" options={{ title: L("الإشعارات", "Notifications") }} />
        <Stack.Screen name="app/requests/[id]" options={{ title: L("تفاصيل الطلب", "Request details") }} />
        <Stack.Screen name="settings" options={{ title: L("الإعدادات", "Settings") }} />
      </Stack>
    </AccountProvider>
  );
}
