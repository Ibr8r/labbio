import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, BackHandler, Linking, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { API_URL } from "@/api/config";
import { requestHeaders, session } from "@/api/session";
import { queryClient, trpcClient } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { useAccount } from "@/lib/account";
import { bootScript, isSignInPage, readSave, verdict } from "@/lib/site";
import { Button, Empty, Loading } from "@/ui/kit";
import { useTheme } from "@/ui/theme";
import { openSiteFile, shareData } from "./files";

/** A page of the site inside the app, signed in with the app's own session. Other sites open in the phone's browser. */
export function SitePage({ to }: { to: string }) {
  const { L, locale } = useI18n();
  const { c, isDark } = useTheme();
  const { me, account } = useAccount();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const web = useRef<WebView<object>>(null);
  const canGoBack = useRef(false);
  const [title, setTitle] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // the session goes only to our own server's address, which answers with the page and its cookie
  const source = useMemo(() => ({ uri: `${API_URL}/api/app/open?to=${encodeURIComponent(to)}`, headers: requestHeaders() }), [to]);
  const boot = useMemo(() => bootScript({ locale, dark: isDark, userId: me.user.id, account }), [locale, isDark, me.user.id, account]);

  // what was done on the page shows in the app's own lists
  useEffect(() => () => { void queryClient.invalidateQueries(); }, []);
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBack.current) return false;
      web.current?.goBack();
      return true;
    });
    return () => sub.remove();
  }, []));

  const tell = (e: unknown) => Alert.alert(L("تعذر فتح الملف", "The file could not be opened"), errorText(e, locale));
  // the page asks for sign-in: signed out there, or the session ended
  const leave = async () => {
    const user = await trpcClient.auth.me.query().catch(() => undefined);
    if (user === null) session.expired();
    else if (router.canGoBack()) router.back();
  };

  if (failed) {
    return <Empty icon="cloud-offline-outline" title={L("تعذر فتح الصفحة", "The page could not be opened")} hint={L("تحقق من الاتصال ثم أعد المحاولة.", "Check your connection, then try again.")}
      action={<Button kind="outline" icon="refresh" label={L("إعادة المحاولة", "Try again")} onPress={() => { setFailed(false); setAttempt((n) => n + 1); }} />} />;
  }
  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingBottom: insets.bottom }}>
      <Stack.Screen options={{ title }} />
      <WebView<object>
        key={attempt}
        ref={web}
        source={source}
        style={{ flex: 1, backgroundColor: c.bg }}
        injectedJavaScriptBeforeContentLoaded={boot}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(r) => {
          if (r.isTopFrame === false) return true;
          const v = verdict(r.url, API_URL);
          if (v === "file") openSiteFile(r.url).catch(tell);
          else if (v === "outside") Linking.openURL(r.url).catch(() => undefined);
          return v === "page";
        }}
        onNavigationStateChange={(n) => {
          canGoBack.current = n.canGoBack;
          if (n.title && !/^https?:|^\S+\/api\//.test(n.title)) setTitle(n.title.split(/ \| | — /)[0]);
          if (isSignInPage(n.url, API_URL)) void leave();
        }}
        onMessage={(e) => {
          const f = readSave(e.nativeEvent.data);
          if (f && verdict(e.nativeEvent.url, API_URL) === "page") shareData(f).catch(tell);
        }}
        onHttpError={(e) => { if (e.nativeEvent.url.startsWith(`${API_URL}/api/app/open`)) { if (e.nativeEvent.statusCode === 401) void leave(); else setFailed(true); } }}
        onError={() => setFailed(true)}
        onRenderProcessGone={() => setAttempt((n) => n + 1)}
        onContentProcessDidTerminate={() => setAttempt((n) => n + 1)}
        startInLoadingState
        renderLoading={() => <View style={{ position: "absolute", inset: 0, backgroundColor: c.bg }}><Loading /></View>}
        domStorageEnabled
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        mixedContentMode="never"
        thirdPartyCookiesEnabled={false}
        pullToRefreshEnabled
        allowsBackForwardNavigationGestures={Platform.OS === "ios"}
      />
    </View>
  );
}
