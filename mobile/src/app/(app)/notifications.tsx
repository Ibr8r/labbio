import { FlatList, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate } from "@/lib/format";
import { useOpen } from "@/lib/useOpen";
import { Button, Card, Empty, Failed, Loading, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

export default function Notifications() {
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const { account } = useAccount();
  const insets = useSafeAreaInsets();
  const open = useOpen();
  const utils = trpc.useUtils();
  const scopes = [account.key];
  const q = trpc.notification.list.useQuery({ page: 1, pageSize: 100, scopes });
  const refresh = () => { void utils.notification.invalidate(); };
  const read = trpc.notification.markRead.useMutation({ onSuccess: refresh });
  const all = trpc.notification.markAllRead.useMutation({ onSuccess: refresh });
  return (
    <FlatList
      data={q.data?.items ?? []}
      keyExtractor={(n) => n.id}
      contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 16, gap: 10, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      ListHeaderComponent={q.data?.unread ? <Button kind="outline" icon="checkmark-done" label={L("تعليم الكل كمقروء", "Mark all as read")} busy={all.isPending} onPress={() => all.mutate({ scopes })} /> : undefined}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : <Empty icon="notifications-off-outline" title={L("لا إشعارات", "No notifications")} />}
      renderItem={({ item: n }) => (
        <Card onPress={() => { if (!n.readAt) read.mutate({ ids: [n.id] }); if (n.link?.startsWith("/")) open(n.link); }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            {n.readAt ? null : <View accessibilityLabel={L("غير مقروء", "Unread")} style={{ width: 9, height: 9, borderRadius: 9, backgroundColor: c.primary }} />}
            <T weight="semi" style={{ flex: 1 }}>{locale === "ar" ? n.titleAr : n.titleEn}</T>
          </View>
          <T size={14} tone="muted">{(locale === "ar" ? n.bodyAr : n.bodyEn) ?? ""}</T>
          <T size={12} tone="muted">{formatDate(n.createdAt, locale)}</T>
        </Card>
      )}
    />
  );
}
