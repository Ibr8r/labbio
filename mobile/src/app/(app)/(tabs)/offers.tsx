import { useQuery } from "@tanstack/react-query";
import { FlatList, RefreshControl } from "react-native";
import { trpc, type Outputs } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { groupDigits } from "@/lib/format";
import { offersCount } from "@/lib/requestLook";
import { BASE } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { Empty, Failed, Loading } from "@/ui/kit";
import { PAGE, PagedList } from "@/ui/PagedList";
import { Chip, LineCard, RequestCard } from "@/ui/RequestCard";
import { useTheme } from "@/ui/theme";

const money = (currency: string, v: string) => `\u2066${currency} ${groupDigits(v)}\u2069`;

/** Buyers: requests that have offers to compare. Accounts that sell: the offers they made. */
export default function Offers() {
  const { account } = useAccount();
  return account.kind === "buyer" || account.kind === "company" ? <ToCompare key={account.key} account={account.key} /> : <Made key={account.key} />;
}

function ToCompare({ account }: { account: string }) {
  const { L } = useI18n();
  const { c } = useTheme();
  const { account: a } = useAccount();
  const open = useOpen();
  const { client } = trpc.useUtils();
  const q = useQuery({
    queryKey: ["offers-to-compare", account],
    queryFn: async () => {
      // what waits for a choice first, then what still receives offers
      const [decide, open] = await Promise.all((["evaluating", "receiving"] as const).map((group) => client.request.mine.query({ page: 1, pageSize: 50, account, group })));
      return [...decide.items, ...open.items].filter((r) => r.quotesCount > 0);
    },
  });
  return (
    <FlatList
      data={q.data ?? []}
      keyExtractor={(r) => r.id}
      contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : <Empty icon="pricetags-outline" title={L("لا عروض للمقارنة الآن", "No offers to compare now")} hint={L("تظهر هنا طلباتك التي وصلتها عروض.", "Your requests that have offers show here.")} />}
      renderItem={({ item: r }) => <RequestCard r={r} sub={`${offersCount(r.quotesCount, L)}${r.lowestOffer ? L(` · أقلها ${money(r.currency, r.lowestOffer)}`, ` · lowest ${money(r.currency, r.lowestOffer)}`) : ""}`} onPress={() => open(`${BASE[a.kind]}/requests/${r.id}?tab=offers`)} />}
    />
  );
}

function Made() {
  const { L, t } = useI18n();
  const { account } = useAccount();
  const open = useOpen();
  const { client } = trpc.useUtils();
  return (
    <PagedList<Outputs["quote"]["mine"]["items"][number]>
      name={["my-offers", account.key]}
      load={(page) => client.quote.mine.query({ page, pageSize: PAGE })}
      empty={<Empty icon="pricetags-outline" title={L("لم تقدّم عروضاً بعد", "No offers yet")} hint={L("افتح «الفرص» واختر طلباً لتقدّم عرضك.", "Open “Leads” and pick a request to make an offer.")} />}
      row={(r) => <LineCard icon="tag-text-outline" title={r.requestTitle} sub={money(r.currency, String(r.grandTotal))} chip={<Chip text={t(`st.quote.${r.status}`)} tone={r.status === "accepted" ? "mint" : r.status === "submitted" || r.status === "revised" || r.status === "shortlisted" ? "warn" : "neutral"} />} onPress={() => open(`${BASE[account.kind]}/quotes?quote=${r.id}`)} />}
    />
  );
}
