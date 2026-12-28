import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { errorText } from "@/i18n/errors";
import { formatDate, formatSize, groupDigits } from "@/lib/format";
import { BASE } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { useAccount } from "@/lib/account";
import { openPrivateFile, pick, uploadRequestFile } from "@/native/files";
import { Button, Card, Empty, Failed, Icon, Loading, Notice, Row, StatusTag, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

export default function RequestDetail() {
  const id = String(useLocalSearchParams<{ id: string }>().id ?? "");
  const { L, t, locale } = useI18n();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { account } = useAccount();
  const open = useOpen();
  const q = trpc.request.get.useQuery({ id });
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");

  if (q.isLoading) return <Loading />;
  if (q.isError) return <Failed error={q.error} retry={() => void q.refetch()} />;
  const r = q.data;
  if (!r) return <Empty icon="lock-closed-outline" title={L("هذا الطلب غير متاح لحسابك", "This request is not available to your account")} />;

  const act = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError("");
    try { await fn(); } catch (e) { setError(errorText(e, locale)); } finally { setBusy(null); }
  };
  const add = (from: "camera" | "photos" | "files") => act(from, async () => {
    setProgress(0);
    const f = await pick(from);
    if (f === "denied") return setError(L("اسمح للتطبيق باستخدام الكاميرا من إعدادات الهاتف.", "Allow camera access for the app in your phone's settings."));
    if (!f) return;
    await uploadRequestFile(r.id, f, setProgress);
    await q.refetch();
  });
  const uploading = busy === "camera" || busy === "photos" || busy === "files";
  const facts: [string, string][] = [
    [L("طريقة المنافسة", "Competition"), t(`mode.${r.competitionMode}`)],
    ...(r.budget ? [[L("الميزانية", "Budget"), `\u2066AED ${groupDigits(String(r.budget))}\u2069`] as [string, string]] : []),
    ...(r.quotesDeadline ? [[L("آخر موعد للعروض", "Offers close"), formatDate(r.quotesDeadline, locale)] as [string, string]] : []),
    ...(r.city || r.area ? [[L("الموقع", "Location"), [r.city, r.area].filter(Boolean).join(locale === "ar" ? "، " : ", ")] as [string, string]] : []),
  ];

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 12 }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}>
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <T size={13} tone="muted" selectable>{`\u2066${r.requestNo}\u2069`}</T>
          <StatusTag status={r.status} />
        </View>
        <T size={20} weight="bold" accessibilityRole="header">{r.title}</T>
        {r.description ? <T>{r.description}</T> : null}
        <Button icon="git-compare-outline" label={L("العروض والمقارنة والاختيار", "Offers, compare and choose")} onPress={() => open(`${BASE[account.kind]}/requests/${r.id}?tab=offers`)} />
        <Button kind="outline" icon="open-outline" label={L("صفحة الطلب كاملة", "Full request page")} onPress={() => open(`${BASE[account.kind]}/requests/${r.id}`)} />
      </Card>
      <Card>
        {facts.map(([k, v]) => (
          <View key={k} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
            <T tone="muted">{k}</T>
            <T weight="semi" style={{ flexShrink: 1 }}>{v}</T>
          </View>
        ))}
      </Card>
      {r.items.length ? (
        <Card>
          <T weight="bold">{L("البنود", "Items")}</T>
          {r.items.map((i) => (
            <View key={i.id} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
              <T style={{ flex: 1 }}>{i.description}</T>
              <T tone="muted">{`${groupDigits(String(i.quantity))} ${i.unit}`}</T>
            </View>
          ))}
        </Card>
      ) : null}
      <Card>
        <T weight="bold">{L("المرفقات", "Attachments")}</T>
        {r.attachments.length ? r.attachments.map((a) => (
          <Row key={a.id} icon={a.mime.startsWith("image/") ? "image-outline" : "document-outline"} title={a.displayName} sub={busy === a.id ? L("جارٍ التنزيل…", "Downloading…") : `\u2066${formatSize(a.size)}\u2069`}
            trailing={<Icon name="download-outline" />} onPress={busy ? undefined : () => void act(a.id, () => openPrivateFile(a.id, a.displayName, a.mime))} />
        )) : <T tone="muted">{L("لا مرفقات بعد.", "No attachments yet.")}</T>}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {uploading && progress > 0 ? <T tone="muted" accessibilityLiveRegion="polite">{L(`جارٍ الرفع ${Math.round(progress * 100)}%`, `Uploading ${Math.round(progress * 100)}%`)}</T> : null}
        <Button kind="outline" icon="camera-outline" label={L("التقاط صورة", "Take a photo")} busy={busy === "camera"} disabled={!!busy} onPress={() => void add("camera")} />
        <Button kind="outline" icon="images-outline" label={L("اختيار من الصور", "Choose from photos")} busy={busy === "photos"} disabled={!!busy} onPress={() => void add("photos")} />
        <Button kind="outline" icon="document-attach-outline" label={L("إرفاق ملف", "Attach a file")} busy={busy === "files"} disabled={!!busy} onPress={() => void add("files")} />
        <T size={13} tone="muted">{L("حتى 10 ميغابايت للملف: صور وPDF وWord وExcel وPowerPoint.", "Up to 10 MB per file: photos, PDF, Word, Excel, PowerPoint.")}</T>
      </Card>
    </ScrollView>
  );
}
