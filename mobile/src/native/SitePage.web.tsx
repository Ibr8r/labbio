import { Linking } from "react-native";
import { API_URL } from "@/api/config";
import { useI18n } from "@/i18n";
import { Button, Empty } from "@/ui/kit";

/** The browser preview has no in-app pages: it links to the site. */
export function SitePage({ to }: { to: string }) {
  const { L } = useI18n();
  return <Empty icon="globe-outline" title={L("تفتح هذه الصفحة داخل التطبيق على الهاتف", "This page opens inside the app on a phone")} hint={`\u2066${to}\u2069`} action={<Button label={L("فتح الموقع", "Open the site")} onPress={() => void Linking.openURL(API_URL + to)} />} />;
}
