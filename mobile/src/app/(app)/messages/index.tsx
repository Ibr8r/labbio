import { useRouter } from "expo-router";
import { FlatList, RefreshControl, View } from "react-native";
import { trpc, type Outputs } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate } from "@/lib/format";
import { AccountSwitcher } from "@/ui/AccountSwitcher";
import { Card, Empty, Failed, Loading, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

type Chat = Outputs["messaging"]["list"]["items"][number];

export default function Messages() {
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const { account } = useAccount();
  const router = useRouter();
  const q = trpc.messaging.list.useQuery({ page: 1, pageSize: 100, account: account.key });
  const partner = (x: Chat) =>
    x.type === "hood" ? L("جار من حارتك", "A neighbour")
      : x.type === "support" ? L("فريق دعم لبيبد", "LabiBid support team")
        : x.type === "dispute" ? L("الطرف الآخر في النزاع", "Other dispute party")
          : x.revealed ? L("طرف الاتفاقية", "Agreement party")
            : x.partnerLabels.map((a) => (a.startsWith("Provider ") ? L(`مقدم خدمة ${a.slice(9)}`, a) : a)).join(L("، ", ", ")) || L("طرف آخر", "Other party");
  return (
    <FlatList
      data={q.data?.items ?? []}
      keyExtractor={(x) => x.id}
      contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      ListHeaderComponent={<AccountSwitcher />}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : <Empty icon="chatbubbles-outline" title={L("لا رسائل بعد", "No messages yet")} hint={L("تظهر هنا محادثات طلباتك ومشاريعك والدعم.", "Chats about your requests, projects and support show here.")} />}
      renderItem={({ item: x }) => (
        <Card onPress={() => router.push({ pathname: "/messages/[id]", params: { id: x.id } })}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {x.unread ? <View accessibilityLabel={L("رسائل غير مقروءة", "Unread messages")} style={{ width: 9, height: 9, borderRadius: 9, backgroundColor: c.primary }} /> : null}
            <T weight="semi" size={16} style={{ flex: 1 }} numberOfLines={1}>{partner(x)}</T>
            {x.lastMessageAt ? <T size={12} tone="muted">{formatDate(x.lastMessageAt, locale)}</T> : null}
          </View>
          {x.request ? <T size={13} tone="muted" numberOfLines={1}>{x.request.title}</T> : null}
          {x.lastMessagePreview ? <T size={14} numberOfLines={2}>{x.lastMessagePreview}</T> : null}
        </Card>
      )}
    />
  );
}
