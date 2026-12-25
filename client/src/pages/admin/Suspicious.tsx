import { Link } from "wouter";
import { ShieldAlert } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, RefNo, Section, StatusBadge, Tag } from "@/components/app/ui";
import { CapGate } from "./_shared";

type Kind = "licence" | "tax" | "provider_licence" | "phone" | "network";

/** Accounts that share what should be unique (licence, tax number, phone), or many sign-ups from one network. A hint to review, never a verdict. */
function SuspiciousContent() {
  const { L } = useI18n();
  const q = trpc.adminTools.suspicious.useQuery();
  const kindText: Record<Kind, { t: string; hint: string }> = {
    licence: { t: L("رخصة تجارية واحدة لشركات بمالكين مختلفين", "One trade licence on companies with different owners"), hint: L("قد تكون شركة سجّلها أكثر من شخص، أو استخداماً لرخصة الغير.", "May be one company registered by several people, or someone else's licence.") },
    tax: { t: L("رقم ضريبي واحد لشركات بمالكين مختلفين", "One tax number on companies with different owners"), hint: L("الرقم الضريبي يخص منشأة واحدة.", "A tax number belongs to one business.") },
    provider_licence: { t: L("رخصة واحدة لمزودين أفراد مختلفين", "One licence on different individual providers"), hint: L("مزودون مستقلون يستخدمون نفس الرخصة.", "Independent providers using the same licence.") },
    phone: { t: L("رقم هاتف واحد لعدة حسابات", "One phone number on several accounts"), hint: L("الرقم معروض مخفياً جزئياً.", "The number is shown partly hidden.") },
    network: { t: L("حسابات كثيرة جديدة من شبكة واحدة (7 أيام)", "Many new accounts from one network (7 days)"), hint: L("4 حسابات أو أكثر بدأت أول دخول من نفس العنوان المخفي جزئياً. قد تكون شبكة مكتب أو شركة.", "4 or more accounts whose first sign-in came from the same partly hidden address. May be an office network.") },
  };
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const groups = q.data?.groups ?? [];
  const kinds = (Object.keys(kindText) as Kind[]).filter((k) => groups.some((g) => g.kind === k));
  return (
    <div className="space-y-6">
      <PageHeader title={L("حسابات تحتاج نظرة", "Accounts to look at")} subtitle={L("حسابات تتشارك ما يُفترض أن يكون فريداً. هذه إشارة للمراجعة وليست حكماً؛ لا يُتخذ أي إجراء تلقائي.", "Accounts sharing what should be unique. A hint to review, not a verdict; nothing is done automatically.")} badge={<ShieldAlert className="size-5 text-teal" />} />
      {!groups.length && <Note tone="success" title={L("لا شيء يستدعي الانتباه", "Nothing to look at")}>{L("لم نجد حسابات تتشارك رخصة أو رقماً ضريبياً أو هاتفاً، ولا تسجيلات كثيرة من شبكة واحدة.", "No accounts share a licence, tax number or phone, and no burst of sign-ups from one network.")}</Note>}
      {kinds.map((k) => (
        <Section key={k} title={kindText[k].t} description={kindText[k].hint}>
          <ul className="divide-y" data-testid={`suspicious-${k}`}>
            {groups.filter((g) => g.kind === k).map((g, i) => (
              <li key={`${g.value}-${i}`} className="space-y-2 py-3">
                <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-mono" dir="ltr">{g.value}</span><Tag tone="amber"><Num>{g.count}</Num> {L("حسابات", "accounts")}</Tag></p>
                <ul className="flex flex-wrap gap-2">
                  {g.orgs.map((o) => o && <li key={o.id}><Link href={`/admin/verification/org/${o.id}`} className="inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs hover:bg-muted">{o.name}{o.orgNo && <RefNo no={o.orgNo} />}<StatusBadge kind="verif" status={o.verificationStatus} /></Link></li>)}
                  {g.users.map((u) => u && <li key={u.id}><Link href={`/admin/users?q=${encodeURIComponent(u.accountNo ?? String(u.id))}`} className="inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs hover:bg-muted">{u.name ?? "—"}{u.accountNo && <RefNo no={u.accountNo} />}{u.status !== "active" && <Tag tone="neutral">{u.status}</Tag>}</Link></li>)}
                </ul>
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}

export default function Suspicious() {
  return <CapGate cap="verification.review"><SuspiciousContent /></CapGate>;
}
