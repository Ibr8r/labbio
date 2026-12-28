import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "@/i18n";
import { offerStage, requestIcon } from "@/lib/requestLook";
import { Icon, StatusTag, T } from "./kit";
import { useTheme } from "./theme";

type Glyph = ComponentProps<typeof MaterialCommunityIcons>["name"];

export function Chip({ text, tone }: { text: string; tone: "neutral" | "mint" | "warn" }) {
  const { c } = useTheme();
  const [bg, fg] = c[tone];
  return <View style={{ backgroundColor: bg, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 3 }}><T size={12} weight="semi" style={{ color: fg }}>{text}</T></View>;
}

/** Icon · title and one line below · where it stands · arrow. */
export function LineCard({ icon, title, sub, chip, onPress }: { icon: string; title: string; sub?: string; chip?: ReactNode; onPress?: () => void }) {
  const { c } = useTheme();
  const { locale } = useI18n();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.card, opacity: pressed ? 0.8 : 1 })}>
      <View style={{ width: 54, height: 54, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: c.muted }}>
        <MaterialCommunityIcons name={icon as Glyph} size={29} color={c.heading} accessibilityElementsHidden importantForAccessibility="no" />
      </View>
      <View style={{ flex: 1, gap: 2, alignItems: "flex-start" }}>
        <T weight="bold" size={16} numberOfLines={2} style={{ color: c.heading }}>{title}</T>
        {/* status beside the count; it moves below when the two do not fit, and never squeezes the title */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", alignSelf: "stretch", columnGap: 8, rowGap: 4 }}>
          {sub ? <T size={13} tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>{sub}</T> : null}
          {chip}
        </View>
      </View>
      <Icon name={locale === "ar" ? "chevron-back" : "chevron-forward"} size={20} />
    </Pressable>
  );
}

export function RequestCard({ r, sub, onPress }: { r: { title: string; requestType?: string | null; status: string; quotesCount: number }; sub: string; onPress: () => void }) {
  const { L } = useI18n();
  const stage = offerStage(r, L);
  return <LineCard icon={requestIcon(r)} title={r.title} sub={sub} onPress={onPress} chip={stage ? <Chip {...stage} /> : <StatusTag status={r.status} />} />;
}
