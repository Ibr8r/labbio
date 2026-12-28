import { useRouter } from "expo-router";
import { trpc, type Outputs } from "@/api/trpc";
import { useI18n } from "@/i18n";
import { useAccount } from "@/lib/account";
import { formatDate } from "@/lib/format";
import { offersCount, requestIcon } from "@/lib/requestLook";
import { BASE } from "@/lib/site";
import { useOpen } from "@/lib/useOpen";
import { Empty } from "@/ui/kit";
import { PAGE, PagedList } from "@/ui/PagedList";
import { Chip, LineCard, RequestCard } from "@/ui/RequestCard";

/** Buyers: every request. Accounts that sell: the opportunities that match them. */
export default function Requests() {
  const { account } = useAccount();
  // a new list per account: no row of the previous one is ever shown
  return account.kind === "buyer" || account.kind === "company" ? <Mine key={account.key} account={account.key} /> : <Leads key={account.key} />;
}

function Mine({ account }: { account: string }) {
  const { L } = useI18n();
  const router = useRouter();
  const { client } = trpc.useUtils();
  return (
    <PagedList<Outputs["request"]["mine"]["items"][number]>
      name={["requests", account]}
      load={(page) => client.request.mine.query({ page, pageSize: PAGE, account })}
      empty={<Empty icon="document-text-outline" title={L("لا طلبات بعد", "No requests yet")} hint={L("اضغط «طلب جديد» بالأسفل لتبدأ طلبك الأول.", "Press “New request” below to start your first one.")} />}
      row={(r) => <RequestCard r={r} sub={r.status === "draft" ? `\u2066${r.requestNo}\u2069` : offersCount(r.offersReceived, L)} onPress={() => router.push({ pathname: "/app/requests/[id]", params: { id: r.id } })} />}
    />
  );
}

function Leads() {
  const { L, locale } = useI18n();
  const { account } = useAccount();
  const open = useOpen();
  const { client } = trpc.useUtils();
  return (
    <PagedList<Outputs["request"]["opportunities"]["items"][number]>
      name={["opportunities", account.key]}
      load={(page) => client.request.opportunities.query({ page, pageSize: PAGE })}
      empty={<Empty icon="search-outline" title={L("لا فرص مفتوحة الآن", "No open opportunities now")} hint={L("تظهر هنا الطلبات المطابقة لخدماتك.", "Requests that match your services show here.")} />}
      row={(r) => <LineCard icon={requestIcon(r)} title={r.title} sub={r.quotesDeadline ? L(`آخر موعد: ${formatDate(r.quotesDeadline, locale)}`, `Closes: ${formatDate(r.quotesDeadline, locale)}`) : undefined}
        chip={r.myQuoteStatus && r.myQuoteStatus !== "draft" ? <Chip tone="mint" text={L("قدّمت عرضاً", "You made an offer")} /> : r.invited ? <Chip tone="warn" text={L("مدعو إليه", "You are invited")} /> : undefined}
        onPress={() => open(`${BASE[account.kind]}/opportunities/${r.id}`)} />}
    />
  );
}
