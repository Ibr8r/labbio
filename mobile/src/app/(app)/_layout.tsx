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
        <Stack.Screen name="app/index" options={{ title: "labbio" }} />
        <Stack.Screen name="app/requests/[id]" options={{ title: L("تفاصيل الطلب", "Request details") }} />
        <Stack.Screen name="settings" options={{ title: L("الإعدادات", "Settings") }} />
      </Stack>
    </AccountProvider>
  );
}
