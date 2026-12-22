import { Link } from "wouter";
import { useI18n } from "@/i18n";
import { Note, RefNo } from "@/components/app/ui";

type Shared = { kind: string; no: string | null; name: string; href: string };

/** Other accounts on the same licence: one owner may run a service provider and a merchant on it, if it covers both activities. */
export function SharedLicence({ items }: { items: Shared[] | undefined }) {
  const { L } = useI18n();
  if (!items?.length) return null;
  const kind = (k: string) => k === "supplier" ? L("تاجر ومورّد", "Merchant & supplier") : k === "provider_company" ? L("شركة خدمات", "Provider company") : k === "buyer_company" ? L("شركة مشترية", "Buyer company") : L("مزوّد مستقل", "Independent provider");
  return (
    <Note tone="warn" title={L("الرخصة نفسها مسجّلة لحساب آخر", "The same licence is registered to another account")} data-testid="shared-licence">
      <p className="mb-2">{L("تأكد أن أنشطة الرخصة تشمل نشاط كل حساب (مثلاً التجارة والمقاولات) قبل الاعتماد.", "Check the licence activities cover each account's activity (e.g. trading and contracting) before approving.")}</p>
      <ul className="space-y-1">{items.map((x) => <li key={x.href}><Link href={x.href} className="text-teal underline">{x.name}</Link> · {kind(x.kind)}{x.no ? <> · <RefNo no={x.no} /></> : null}</li>)}</ul>
    </Note>
  );
}

/** An account opened from a company: it is verified through that company, so staff review the company, not this account. */
export function FollowsCompany({ source }: { source: { id: string; orgNo: string | null; name: string; nameAr: string | null; nameEn: string | null; verificationStatus: string } | null | undefined }) {
  const { L } = useI18n();
  if (!source) return null;
  return (
    <Note tone="info" title={L("يتبع توثيق شركته", "Follows its company's verification")} data-testid="follows-company">
      {L("فُتح هذا الحساب من شركة صاحبه وبنفس رخصتها، فيأخذ حالة توثيقها تلقائياً. راجِع الشركة بدلاً منه (يمكن إيقاف هذا الحساب وحده).", "This account was opened from its owner's company, on the same licence, and takes its verification automatically. Review the company instead (this account alone can still be suspended).")}{" "}
      <Link href={`/admin/verification/org/${source.id}`} className="font-medium text-teal underline">{L(source.nameAr || source.name, source.nameEn || source.name)}</Link>
      {source.orgNo ? <> · <RefNo no={source.orgNo} /></> : null}
    </Note>
  );
}
