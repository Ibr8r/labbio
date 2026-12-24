import { Link } from "wouter";
import { toast } from "sonner";
import { PiggyBank, Star, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, Money, Num, Tag, EmptyState } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";

/** Savings from real awards (personal, or one company when orgId is given). Hidden until there is at least one award. */
export function SavingsCard({ orgId }: { orgId?: string }) {
  const { L } = useI18n();
  const q = trpc.favorites.savings.useQuery({ orgId }, { retry: 1 });
  if (q.isLoading || q.error || !q.data) return null;
  const s = q.data;
  // nothing to show until the first award (the dashboard stays short)
  if (!s.awards) return null;
  const pct = (saved: number, base: number) => (base > 0 ? Math.round((saved / base) * 1000) / 10 : 0);
  return <div data-testid="savings-card"><Section title={<span className="inline-flex items-center gap-2"><PiggyBank className="size-5 text-teal" aria-hidden />{L("التوفير من المنافسة", "Savings from competition")}</span>} description={L("محسوب من الترسيات الفعلية بالدرهم: مقارنة بالميزانية التي حددتها وبمتوسط العروض المستلمة.", "Calculated from actual awards in AED: against the budget you set and the average of the offers received.")}>
    {!s.awards ? <EmptyState title={L("لا توجد ترسيات بعد", "No awards yet")} hint={L("يظهر التوفير بعد ترسية أول طلب.", "Savings appear after your first award.")} /> :
      <div className="grid gap-3 sm:grid-cols-3" data-testid="savings-figures">
        <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">{L("إجمالي الترسيات", "Total awarded")}</p><p className="mt-1 text-lg font-bold"><Money value={s.awardedTotal} /></p><p className="mt-1 text-xs text-muted-foreground"><Num>{s.awards}</Num> {L("طلب", "requests")} · <Num>{s.offersPerRequest}</Num> {L("عرض لكل طلب", "offers per request")}</p></div>
        {s.withBudget > 0 && <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">{L("وفّرت مقارنة بالميزانية", "Saved against budget")}</p><p className="mt-1 text-lg font-bold text-teal"><Money value={s.savedVsBudget} /></p><p className="mt-1 text-xs text-muted-foreground">{s.withBudget ? <><Num>{pct(s.savedVsBudget, s.budgetTotal)}%</Num> · <Num>{s.withBudget}</Num> {L("طلب بميزانية", "with a budget")}</> : null}</p></div>}
        <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">{L("وفّرت مقارنة بمتوسط العروض", "Saved against average offer")}</p><p className="mt-1 text-lg font-bold text-teal"><Money value={s.savedVsAverage} /></p><p className="mt-1 text-xs text-muted-foreground">{s.withCompetition ? <><Num>{pct(s.savedVsAverage, s.averageOfferTotal)}%</Num> · <Num>{s.withCompetition}</Num> {L("طلب بعرضين أو أكثر", "with 2+ offers")}</> : L("يحتاج طلباً بعرضين أو أكثر", "Needs a request with 2+ offers")}</p></div>
      </div>}
  </Section></div>;
}

/** Providers you have contracted with and saved: invite them directly when you post a request. */
export function FavoritesCard({ newRequestHref = "/request?for=me" }: { newRequestHref?: string }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.favorites.list.useQuery(undefined, { retry: 1 });
  const remove = trpc.favorites.remove.useMutation({ onSuccess: () => { void utils.favorites.invalidate(); toast.success(L("أُزيل من المفضلة", "Removed from favourites")); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (q.error) return null;
  const rows = q.data ?? [];
  // no empty box: the card shows once there is a favourite
  if (!q.isLoading && !rows.length) return null;
  return <div data-testid="favorites-card"><Section title={<span className="inline-flex items-center gap-2"><Star className="size-5 text-amber-500" aria-hidden />{L("المزودون المفضلون", "Favourite providers")}</span>} description={L("مزودون تعاملت معهم بعقد. ادعُهم مباشرة عند نشر طلب جديد.", "Providers you have had a contract with. Invite them directly when you post a request.")} actions={rows.length ? <Button size="sm" variant="outline" asChild><Link href={`${newRequestHref}${newRequestHref.includes("?") ? "&" : "?"}invite=favorites`}>{L("طلب بدعوة", "Invite-only request")}</Link></Button> : undefined}>
    {q.isLoading ? <p className="py-4 text-center text-sm text-muted-foreground">{t("a.loading")}</p> : !rows.length ? <p className="text-sm text-muted-foreground">{L("لا يوجد مفضلون بعد. افتح أي عقد واضغط «أضف للمفضلة».", "No favourites yet. Open any contract and press “Add to favourites”.")}</p> :
      <ul className="divide-y divide-border">{rows.map((f) => <li key={f.id} className="flex items-center justify-between gap-2 py-2">
        <div className="min-w-0"><p className="truncate font-medium">{f.name ?? L("مزود خدمة", "Service provider")}</p><p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">{f.verified && <Tag tone="green"><ShieldCheck className="size-3" aria-hidden />{L("موثّق", "Verified")}</Tag>}{f.rating != null && <span>★ <Num>{f.rating}</Num></span>}<span><Num>{f.contractsWithYou}</Num> {L("عقد معك", "contracts with you")}</span></p></div>
        <Button size="icon" variant="ghost" aria-label={L("إزالة من المفضلة", "Remove from favourites")} disabled={remove.isPending} onClick={() => remove.mutate({ providerUserId: f.providerUserId })}><Trash2 className="size-4" aria-hidden /></Button>
      </li>)}</ul>}
  </Section></div>;
}
