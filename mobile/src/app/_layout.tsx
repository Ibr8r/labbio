import { QueryClientProvider } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { apiUrlProblem } from "@/api/config";
import { queryClient, trpc, trpcClient } from "@/api/trpc";
import { applyDirection, I18nProvider, initialLocale, type Locale } from "@/i18n";
import { SessionProvider, useSession } from "@/lib/session";
import { prefs } from "@/native/storage";
import { Empty } from "@/ui/kit";
import { Unlock } from "@/ui/Unlock";
import { isMode, ThemeProvider, useTheme, type Mode } from "@/ui/theme";

void SplashScreen.preventAutoHideAsync();

export default function Root() {
  const [fontsReady, fontError] = useFonts({
    "Cairo-Regular": require("../../assets/fonts/Cairo-Regular.ttf"),
    "Cairo-SemiBold": require("../../assets/fonts/Cairo-SemiBold.ttf"),
    "Cairo-Bold": require("../../assets/fonts/Cairo-Bold.ttf"),
  });
  const [locale, setLocale] = useState<Locale | null>(null);
  const [mode, setMode] = useState<Mode>("system");
  useEffect(() => {
    void (async () => {
      const [l, m] = await Promise.all([initialLocale(), prefs.get("theme")]);
      if (isMode(m)) setMode(m);
      if (!(await applyDirection(l))) setLocale(l);
    })();
  }, []);
  if (!locale || !(fontsReady || fontError)) return null;
  return (
    <SafeAreaProvider>
      <I18nProvider locale={locale} onChange={setLocale}>
        <ThemeProvider initial={mode}>
          <trpc.Provider client={trpcClient} queryClient={queryClient}>
            <QueryClientProvider client={queryClient}>
              <SessionProvider>
                <Routes />
              </SessionProvider>
            </QueryClientProvider>
          </trpc.Provider>
        </ThemeProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}

function Routes() {
  const { status } = useSession();
  const { c, isDark } = useTheme();
  const router = useRouter();
  const before = useRef(status);
  const [opened, setOpened] = useState(false);
  if (status !== "loading" && status !== "locked" && !opened) setOpened(true);
  useEffect(() => {
    if (status !== "loading") SplashScreen.hide();
    // after signing in or out; an unlock keeps the page (or the link) the person was on
    if (before.current === "signedOut" && status === "signedIn") router.replace("/app");
    else if (status === "signedOut" && before.current !== "loading") router.replace("/login");
    before.current = status;
  }, [status, router]);
  if (status === "loading") return null;
  const locked = status === "locked";
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style={isDark ? "light" : "dark"} />
      {apiUrlProblem ? (
        <Empty icon="settings-outline" title={apiUrlProblem === "missing" ? "EXPO_PUBLIC_API_URL is not set" : "EXPO_PUBLIC_API_URL must use https"} hint="See mobile/README.md" />
      ) : (
        <>
          {/* nothing is loaded or drawn before the first unlock; later locks only hide the open page, so typed text is kept */}
          {opened ? (
            <View style={{ flex: 1, display: locked ? "none" : "flex" }}>
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
                <Stack.Protected guard={status !== "signedOut"}><Stack.Screen name="(app)" /></Stack.Protected>
                <Stack.Protected guard={status === "signedOut"}><Stack.Screen name="login" /></Stack.Protected>
              </Stack>
            </View>
          ) : null}
          {locked ? <Unlock /> : null}
        </>
      )}
    </View>
  );
}
