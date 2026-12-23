import { useInfiniteQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { useMemo } from "react";
import { FlatList, Pressable, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { trpc, type Outputs } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate } from "@/lib/format";
import { AccountSwitcher } from "@/ui/AccountSwitcher";
import { Card, Empty, Failed, Icon, Loading, Notice, StatusTag, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

const PAGE = 20;

export default function Home() {
  const { L } = useI18n();
  const router = useRouter();
  const { account, me } = useAccount();
  const buys = account.kind === "buyer" || account.kind === "company";
  return (
    <>
      <Stack.Screen options={{ headerRight: () => <Pressable hitSlop={12} accessibilityRole="button" accessibilityLabel={L("الإعدادات", "Settings")} onPress={() => router.push("/settings")}><Icon name="settings-outline" /></Pressable> }} />
      {/* a new list per account: no row of the previous one is ever shown */}
      {buys ? <Requests key={account.key} account={account.key} header={<Header terms={me.pendingTerms.length > 0} />} /> : <Work key={account.key} header={<Header terms={me.pendingTerms.length > 0} />} />}
    </>
  );
}

function Header({ terms }: { terms: boolean }) {
  const { L } = useI18n();
  return (
    <View style={{ gap: 12, paddingBottom: 4 }}>
      <AccountSwitcher />
      {terms ? <Notice tone="warn">{L("توجد شروط بانتظار موافقتك. راجعها على الموقع؛ ستضاف إلى التطبيق في مرحلة لاحقة.", "There are terms waiting for your consent. Review them on the website; the app gets this in a later phase.")}</Notice> : null}
    </View>
  );
}

function List<R extends { id: string; title: string; requestNo: string; status: string }>({ q, header, title, empty, meta, onOpen }: {
  q: { data?: { pages: { items: R[]; total: number }[] }; isLoading: boolean; error: unknown; refetch: () => unknown; isRefetching: boolean; hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown };
  header: React.ReactElement; title: string; empty: { title: string; hint: string }; meta: (r: R) => string; onOpen?: (r: R) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  // a row that moved between pages while loading is shown once
  const rows = useMemo(() => [...new Map((q.data?.pages ?? []).flatMap((p) => p.items).map((r) => [r.id, r])).values()], [q.data]);
  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.id}
      contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 12, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
      ListHeaderComponent={<View style={{ gap: 8 }}>{header}{rows.length ? <T size={18} weight="bold" accessibilityRole="header">{`${title} (${q.data!.pages[0].total})`}</T> : null}</View>}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : <Empty icon="document-text-outline" title={empty.title} hint={empty.hint} />}
      ListFooterComponent={q.isFetchingNextPage ? <Loading /> : undefined}
      renderItem={({ item }) => (
        <Card onPress={onOpen ? () => onOpen(item) : undefined}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <T size={13} tone="muted">{`\u2066${item.requestNo}\u2069`}</T>
            <StatusTag status={item.status} />
          </View>
          <T weight="semi" size={16} numberOfLines={2}>{item.title}</T>
          <T size={13} tone="muted">{meta(item)}</T>
        </Card>
      )}
    />
  );
}

type Page<R> = { items: R[]; total: number; page: number };
function usePaged<R>(key: string[], load: (page: number) => Promise<Page<R>>) {
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => load(pageParam),
    initialPageParam: 1,
    getNextPageParam: (last: Page<R>) => (last.page * PAGE < last.total ? last.page + 1 : undefined),
  });
}

function Requests({ account, header }: { account: string; header: React.ReactElement }) {
  const { L } = useI18n();
  const router = useRouter();
  const { client } = trpc.useUtils();
  const q = usePaged<Outputs["request"]["mine"]["items"][number]>(["requests", account], (page) => client.request.mine.query({ page, pageSize: PAGE, account }));
  return (
    <List
      q={q}
      header={header}
      title={L("طلباتي", "My requests")}
      empty={{ title: L("لا طلبات بعد", "No requests yet"), hint: L("إنشاء الطلبات من التطبيق يأتي في المرحلة التالية.", "Creating requests in the app comes in the next phase.") }}
      meta={(r) => L(`العروض: ${r.offersReceived}`, `Offers: ${r.offersReceived}`)}
      onOpen={(r) => router.push({ pathname: "/app/requests/[id]", params: { id: r.id } })}
    />
  );
}

function Work({ header }: { header: React.ReactElement }) {
  const { L, locale } = useI18n();
  const { account } = useAccount();
  const { client } = trpc.useUtils();
  const q = usePaged<Outputs["request"]["opportunities"]["items"][number]>(["opportunities", account.key], (page) => client.request.opportunities.query({ page, pageSize: PAGE }));
  return (
    <List
      q={q}
      header={header}
      title={L("الفرص", "Opportunities")}
      empty={{ title: L("لا فرص مفتوحة الآن", "No open opportunities now"), hint: L("تظهر هنا الطلبات المطابقة لخدماتك.", "Requests that match your services show here.") }}
      meta={(r) => (r.quotesDeadline ? L(`آخر موعد للعروض: ${formatDate(r.quotesDeadline, locale)}`, `Offers close: ${formatDate(r.quotesDeadline, locale)}`) : "")}
    />
  );
}
