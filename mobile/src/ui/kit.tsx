import Ionicons from "@expo/vector-icons/Ionicons";
import type { ComponentProps, ReactNode } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type TextProps } from "react-native";
import { errorCode } from "@/api/trpc";
import { errorText } from "@/i18n/errors";
import { useI18n } from "@/i18n";
import { useTheme } from "./theme";

export type IconName = ComponentProps<typeof Ionicons>["name"];
const FONT = { regular: "Cairo-Regular", semi: "Cairo-SemiBold", bold: "Cairo-Bold" };

export function T({ size = 15, weight = "regular", tone = "text", center, style, ...p }: TextProps & { size?: number; weight?: keyof typeof FONT; tone?: "text" | "muted" | "link" | "danger"; center?: boolean }) {
  const { c } = useTheme();
  const { locale } = useI18n();
  const color = { text: c.text, muted: c.mutedText, link: c.link, danger: c.danger }[tone];
  return <Text {...p} style={[{ fontFamily: FONT[weight], fontSize: size, lineHeight: Math.round(size * 1.65), color, writingDirection: locale === "ar" ? "rtl" : "ltr" }, center && { textAlign: "center" }, style]} />;
}

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
  const { c } = useTheme();
  return <Ionicons name={name} size={size} color={color ?? c.mutedText} accessibilityElementsHidden importantForAccessibility="no" />;
}

export function Logo({ size = 88 }: { size?: number }) {
  return <Image source={require("../../assets/images/logo.png")} style={{ width: size, height: size, borderRadius: size / 5 }} accessibilityLabel="labbio" />;
}

export function Button({ label, onPress, busy, disabled, kind = "primary", icon }: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; kind?: "primary" | "outline" | "danger"; icon?: IconName }) {
  const { c } = useTheme();
  const off = busy || disabled;
  const fg = kind === "primary" ? c.onPrimary : kind === "danger" ? c.danger : c.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={({ pressed }) => [s.button, kind === "primary" ? { backgroundColor: c.primary } : { borderWidth: 1, borderColor: c.input, backgroundColor: c.card }, { opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={20} color={fg} /> : null}
      <T weight="semi" style={{ color: fg, flexShrink: 1 }}>{label}</T>
    </Pressable>
  );
}

export function Field({ label, hint, ...p }: TextInputProps & { label: string; hint?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <T weight="semi" size={14}>{label}</T>
      <TextInput placeholderTextColor={c.mutedText} accessibilityLabel={label} {...p} style={[s.input, { borderColor: c.input, backgroundColor: c.card, color: c.text }, p.style]} />
      {hint ? <T size={13} tone="muted">{hint}</T> : null}
    </View>
  );
}

export function Card({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  const { c } = useTheme();
  const style = [s.card, { backgroundColor: c.card, borderColor: c.border }];
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [style, pressed && { opacity: 0.8 }]}>{children}</Pressable> : <View style={style}>{children}</View>;
}

/** A tappable row with an icon at the start and an optional trailing part. */
export function Row({ icon, iconColor, title, sub, trailing, onPress, role = "button", selected }: { icon: IconName; iconColor?: string; title: string; sub?: string; trailing?: ReactNode; onPress?: () => void; role?: "button" | "radio"; selected?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? role : undefined} accessibilityState={role === "radio" ? { checked: !!selected } : undefined} style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}>
      <Icon name={icon} color={iconColor} />
      <View style={{ flex: 1 }}>
        <T weight="semi" numberOfLines={2}>{title}</T>
        {sub ? <T size={13} tone="muted" numberOfLines={2}>{sub}</T> : null}
      </View>
      {trailing}
    </Pressable>
  );
}

const TONE: Record<string, "neutral" | "info" | "run" | "done" | "warn" | "bad"> = {
  draft: "neutral", pending_approval: "warn", published: "info", closed: "neutral", awarded: "done", partially_awarded: "done", no_award: "neutral",
  in_progress: "run", completed: "done", cancelled: "neutral", expired: "neutral", disputed: "bad",
};
export function StatusTag({ status }: { status: string }) {
  const { c } = useTheme();
  const { t } = useI18n();
  const [bg, fg] = c[TONE[status] ?? "neutral"];
  return <View style={[s.tag, { backgroundColor: bg }]}><T size={12} weight="semi" style={{ color: fg }}>{t(`st.request.${status}`)}</T></View>;
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "bad"; children: ReactNode }) {
  const { c } = useTheme();
  const [bg, fg] = c[tone];
  return <View accessibilityRole={tone === "info" ? undefined : "alert"} style={[s.notice, { backgroundColor: bg }]}><T size={14} style={{ color: fg }}>{children}</T></View>;
}

export function Loading() {
  const { c } = useTheme();
  const { L } = useI18n();
  return <View style={s.center}><ActivityIndicator size="large" color={c.primary} accessibilityLabel={L("جارٍ التحميل", "Loading")} /></View>;
}

export function Empty({ icon, title, hint, action }: { icon: IconName; title: string; hint?: string; action?: ReactNode }) {
  return <View style={s.center}><Icon name={icon} size={40} /><T weight="bold" size={17} center>{title}</T>{hint ? <T tone="muted" center>{hint}</T> : null}{action}</View>;
}

export function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  const { t, L, locale } = useI18n();
  // the server answered "no": trying again would not change that
  if (errorCode(error) === "FORBIDDEN") return <Empty icon="lock-closed-outline" title={errorText(error, locale)} />;
  return <Empty icon="cloud-offline-outline" title={t("e.loadFailed")} hint={errorText(error, locale)} action={<Button label={L("إعادة المحاولة", "Try again")} onPress={retry} kind="outline" icon="refresh" />} />;
}

const s = StyleSheet.create({
  button: { minHeight: 50, borderRadius: 12, paddingHorizontal: 18, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  input: { minHeight: 50, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, fontFamily: FONT.regular, fontSize: 16 },
  card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 6 },
  tag: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 1, alignSelf: "flex-start" },
  notice: { borderRadius: 12, padding: 12 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
});
