import { FlatList, RefreshControl, View } from "react-native";
import { PENDING_TEXT } from "@labbio/pending-text";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate, groupDigits } from "@/lib/format";
import { BASE } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { AccountSwitcher } from "@/ui/AccountSwitcher";
import { Card, Empty, Failed, Loading, Notice, T } from "@/ui/kit";
import { useTheme } from "@/ui/theme";

export default function Pending() {
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const { account, accounts } = useAccount();
  const open = useOpen();
  const q = trpc.pending.list.useQuery();
  const items = (q.data?.items ?? []).filter((i) => i.account === account.key);
  const elsewhere = accounts.filter((a) => a.key !== account.key).reduce((n, a) => n + (q.data?.byAccount[a.key] ?? 0), 0);
  return (
    <FlatList
      data={items}
      keyExtractor={(i) => i.key}
      contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      ListHeaderComponent={<View style={{ gap: 12 }}><AccountSwitcher />{elsewhere ? <Notice>{L(`في حساباتك الأخرى أيضاً ما ينتظرك: ${elsewhere}`, `Also waiting in your other accounts: ${elsewhere}`)}</Notice> : null}</View>}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : <Empty icon="checkmark-circle-outline" title={L("لا شيء بانتظارك", "Nothing waiting for you")} hint={L("تظهر هنا العروض والعقود والتسليمات والفواتير التي تحتاج قرارك.", "Offers, contracts, deliveries and invoices that need your decision show here.")} />}
      renderItem={({ item: i }) => {
        const text = PENDING_TEXT[i.kind];
        const late = i.dueAt && i.dueAt.getTime() < Date.now();
        return (
          <Card onPress={() => open(i.href ?? `${BASE[account.kind]}/${i.path}`)}>
            <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
              <T weight="semi" size={16} style={{ flex: 1 }}>{text.label(L, i as never)}</T>
              {i.priority === "high" ? <View style={{ backgroundColor: c.warn[0], borderRadius: 99, paddingHorizontal: 10, alignSelf: "flex-start" }}><T size={12} weight="semi" style={{ color: c.warn[1] }}>{L("عاجل", "Urgent")}</T></View> : null}
            </View>
            <T size={13} tone="muted" numberOfLines={2}>{i.title}</T>
            {i.dueAt ? <T size={13} tone={late ? "danger" : "muted"}>{`${late ? L("كان موعده", "Was due") : L("الموعد", "Due")} ${formatDate(i.dueAt, locale)}`}</T> : null}
            {i.meta?.amount != null ? <T weight="bold">{`\u2066${String(i.meta.currency ?? "AED")} ${groupDigits(String(i.meta.amount))}\u2069`}</T> : null}
            <T weight="semi" size={14} tone="link">{text.action(L, i as never)}</T>
          </Card>
        );
      }}
    />
  );
}
