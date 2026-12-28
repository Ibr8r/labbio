import { useRouter } from "expo-router";
import type { Tabs } from "expo-router/js-tabs";
import type { ComponentProps } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { newRequestPath } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { Icon, T, type IconName } from "./kit";
import { useTheme } from "./theme";

type BarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];
const BAR = { bg: "#0c243e", on: "#007f80", plus: "#009a9a", text: "#ffffff" };

/** The floating bar: two tabs, the main action in the middle, two tabs. */
export function TabBar({ state, emitter, navigateToTab, waiting }: Pick<BarProps, "state" | "emitter" | "navigateToTab"> & { waiting: number }) {
  const { c } = useTheme();
  const { L } = useI18n();
  const { account } = useAccount();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const open = useOpen();
  const buys = account.kind === "buyer" || account.kind === "company";
  const create = newRequestPath(account);
  const look: Record<string, [string, IconName, IconName]> = {
    "app/index": [L("الرئيسية", "Home"), "home-outline", "home"],
    requests: buys ? [L("طلباتي", "Requests"), "clipboard-outline", "clipboard"] : [L("الفرص", "Leads"), "search-outline", "search"],
    offers: buys ? [L("العروض", "Offers"), "pricetag-outline", "pricetag"] : [L("عروضي", "My offers"), "pricetag-outline", "pricetag"],
    more: [L("حسابي", "Account"), "person-outline", "person"],
  };
  const tab = (name: string) => {
    const route = state.routes.find((r) => r.name === name);
    if (!route) return null;
    const on = state.routes[state.index]?.key === route.key;
    const [label, icon, full] = look[name];
    return (
      <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={label}
        onPress={() => { const e = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true }); if (!on && !e.defaultPrevented) navigateToTab(route.key); }}
        style={({ pressed }) => ({ flex: 1, minHeight: 62, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: on ? BAR.on : "transparent", opacity: pressed ? 0.75 : 1 })}>
        <Icon name={on ? full : icon} size={24} color={BAR.text} />
        <T size={12} weight="semi" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: BAR.text }}>{label}</T>
      </Pressable>
    );
  };
  const middle = create ? L("طلب جديد", "New request") : L("بانتظارك", "Waiting");
  return (
    <View style={{ backgroundColor: c.bg, paddingHorizontal: 12, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 10) }}>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", alignItems: "center", gap: 2, padding: 7, borderRadius: 26, backgroundColor: BAR.bg, boxShadow: "0 6px 16px rgba(12,36,62,0.18)" }}>
        {tab("app/index")}
        {tab("requests")}
        <Pressable accessibilityRole="button" accessibilityLabel={!create && waiting ? `${middle} (${waiting})` : middle} onPress={() => (create ? open(create) : router.push("/pending" as never))} style={({ pressed }) => ({ flex: 1.15, minHeight: 62, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.75 : 1 })}>
          <View style={{ width: 50, height: 38, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: BAR.plus }}>
            <Icon name={create ? "add" : "notifications-outline"} size={create ? 30 : 23} color={BAR.text} />
            {!create && waiting ? <View style={{ position: "absolute", top: -5, end: -7, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 4, alignItems: "center", justifyContent: "center", backgroundColor: "#f5b942" }}><T size={11} weight="bold" style={{ color: "#0c243e", lineHeight: 20 }}>{waiting}</T></View> : null}
          </View>
          <T size={12} weight="semi" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: BAR.text }}>{middle}</T>
        </Pressable>
        {tab("offers")}
        {tab("more")}
      </View>
    </View>
  );
}
