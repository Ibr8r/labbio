import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { PENDING_TEXT } from "@labbio/pending-text";
import { trpc } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate } from "@/lib/format";
import { isCurrent, offersCount, requestIcon } from "@/lib/requestLook";
import { BASE } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { AccountSwitcher } from "@/ui/AccountSwitcher";
import { Button, Empty, Failed, Loading, Notice, T } from "@/ui/kit";
import { LineCard, RequestCard } from "@/ui/RequestCard";
import { useTheme } from "@/ui/theme";

const SHOWN = 5;

export default function Home() {
  const { L, locale } = useI18n();
  const { c } = useTheme();
  const router = useRouter();
  const open = useOpen();
  const { account, me } = useAccount();
  const buys = account.kind === "buyer" || account.kind === "company";
  const pending = trpc.pending.list.useQuery();
  const mine = trpc.request.mine.useQuery({ page: 1, pageSize: 20, account: account.key }, { enabled: buys });
  const leads = trpc.request.opportunities.useQuery({ page: 1, pageSize: SHOWN }, { enabled: !buys });
  const list = buys ? mine : leads;
  const waiting = (pending.data?.items ?? []).filter((i) => i.account === account.key);
  const current = (mine.data?.items ?? []).filter((r) => isCurrent(r.status)).slice(0, SHOWN);

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 18, flexGrow: 1 }} refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => { void list.refetch(); void pending.refetch(); }} tintColor={c.primary} />}>
      <AccountSwitcher />
      {me.pendingTerms.length > 0 ? <View style={{ gap: 8 }}><Notice tone="warn">{L("حدّثنا الشروط. راجعها ووافق عليها للمتابعة.", "We updated our terms. Review and accept them to continue.")}</Notice><Button kind="outline" label={L("مراجعة الشروط", "Review the terms")} onPress={() => open(BASE[account.kind])} /></View> : null}
      {waiting.length ? (
        <Section title={L("بانتظارك", "Waiting for you")} all={waiting.length > 2 ? () => router.push("/pending" as never) : undefined}>
          {waiting.slice(0, 2).map((i) => <LineCard key={i.key} icon={i.priority === "high" ? "alert-circle-outline" : "clock-outline"} title={PENDING_TEXT[i.kind].label(L, i as never)} sub={i.title} onPress={() => open(i.href ?? `${BASE[account.kind]}/${i.path}`)} />)}
        </Section>
      ) : null}
      <Section title={buys ? L("طلباتي الحالية", "My current requests") : L("فرص مناسبة لك", "Opportunities for you")} all={(buys ? current : leads.data?.items ?? []).length ? () => router.navigate("/requests" as never) : undefined}>
        {list.isLoading ? <Loading /> : list.error ? <Failed error={list.error} retry={() => void list.refetch()} />
          : buys ? (current.length ? current.map((r) => <RequestCard key={r.id} r={r} sub={offersCount(r.offersReceived, L)} onPress={() => router.push({ pathname: "/app/requests/[id]", params: { id: r.id } })} />)
            : <Empty icon="document-text-outline" title={L("لا طلبات حالية", "No current requests")} hint={L("اضغط «طلب جديد» بالأسفل، واستقبل عروض المزودين.", "Press “New request” below and receive offers from providers.")} />)
          : leads.data?.items.length ? leads.data.items.map((r) => <LineCard key={r.id} icon={requestIcon(r)} title={r.title} sub={r.quotesDeadline ? L(`آخر موعد: ${formatDate(r.quotesDeadline, locale)}`, `Closes: ${formatDate(r.quotesDeadline, locale)}`) : undefined} onPress={() => open(`${BASE[account.kind]}/opportunities/${r.id}`)} />)
            : <Empty icon="search-outline" title={L("لا فرص مفتوحة الآن", "No open opportunities now")} hint={L("تظهر هنا الطلبات المطابقة لخدماتك.", "Requests that match your services show here.")} />}
      </Section>
    </ScrollView>
  );
}

function Section({ title, all, children }: { title: string; all?: () => void; children: ReactNode }) {
  const { L } = useI18n();
  const { c } = useTheme();
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T size={20} weight="bold" accessibilityRole="header" style={{ color: c.heading }}>{title}</T>
        {all ? <Pressable hitSlop={12} accessibilityRole="button" onPress={all}><T weight="semi" tone="link">{L("عرض الكل", "See all")}</T></Pressable> : null}
      </View>
      {children}
    </View>
  );
}
