import { useEffect, useState } from "react";
import { useMe } from "@/lib/me";
import { setActiveOrg, type OrgArea } from "@/lib/activeOrg";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { Link, useLocation } from "wouter";
import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Num, SimpleSelect, Spinner } from "@/components/app/ui";
import { useI18n } from "@/i18n";
import { listHref, restoreScrollOnNextNavigation } from "@/lib/listContext";

export type Scope = "buyer" | "provider";
export type Outputs = inferRouterOutputs<AppRouter>;
export type ProjectData = Outputs["project"]["get"];
export type ContractData = Outputs["contract"]["get"];
export type InvoiceData = Outputs["billing"]["get"];
export type DisputeData = Outputs["dispute"]["get"];
export type TicketData = Outputs["support"]["get"];

export function useScopeBase(scope?: Scope) {
  const [path] = useLocation();
  if (path === "/supplier" || path.startsWith("/supplier/")) return "/supplier";
  if (path === "/company" || path.startsWith("/company/")) return "/company";
  const actual = path.startsWith("/provider/") ? "provider" : path.startsWith("/app/") ? "buyer" : scope;
  return actual === "provider" ? "/provider" : "/app";
}
export function usePageState(initialPageSize = 25) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  return { page, pageSize, setPage, setPageSize };
}

export function ListPager({ page, pageSize, total, onPage, pending }: { page: number; pageSize: number; total: number; onPage: (page: number) => void; pending?: boolean }) {
  const { t, L } = useI18n();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
      <p>{t("a.showing")} <Num>{total ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, total)}</Num> {t("a.of")} <Num>{total}</Num> {t("a.results")}</p>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1 || pending} title={page <= 1 ? L("أنت في الصفحة الأولى.","You are on the first page.") : undefined} onClick={() => onPage(page - 1)}>
          {pending ? <Spinner /> : <ArrowLeft className="size-4 rtl:rotate-180" />}{t("a.prev")}
        </Button>
        <span><Num>{page}</Num> / <Num>{pages}</Num></span>
        <Button variant="outline" size="sm" disabled={page >= pages || pending} title={page >= pages ? L("أنت في الصفحة الأخيرة.","You are on the last page.") : undefined} onClick={() => onPage(page + 1)}>
          {t("a.next")}<ArrowRight className="size-4 rtl:rotate-180" />
        </Button>
      </div>
      <p className="basis-full text-xs">{L("البحث والترتيب وCSV تعمل على السجلات المحمّلة في هذه الصفحة. غيّر الحالة أو رقم الصفحة للوصول إلى سجلات أخرى.","Search, sorting and CSV cover the loaded records on this page. Change the status filter or page to reach other records.")}</p>
    </div>
  );
}

export function QueryErrorRetry({ error, retry }: { error: unknown; retry: () => void }) {
  const { t, L } = useI18n();
  return <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"><p className="text-destructive">{L("تعذر تحديث البيانات: ","Could not refresh data: ")}{String((error as Error)?.message ?? "")}</p><Button size="sm" variant="outline" className="mt-2" onClick={retry}><RefreshCw className="size-3.5" />{t("a.retry")}</Button></div>;
}

/** Back to a list: with the filters and page it was left with, at the same scroll position (WF-3). */
export function BackLink({ href, label }: { href: string; label: string }) {
  return <Link href={listHref(href)} onClick={restoreScrollOnNextNavigation} data-testid="back-to-list" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{label}</Link>;
}

/** The transaction hub remembers its open section per project (this tab only), so a way back reopens it. */
export const hubTabKey = (projectId: string) => `labbio.hubTab.${projectId}`;
export function rememberHubTab(projectId: string, tab: string) { try { sessionStorage.setItem(hubTabKey(projectId), tab); } catch { /* storage off */ } }
function lastHubTab(projectId: string) { try { return sessionStorage.getItem(hubTabKey(projectId)); } catch { return null; } }

/**
 * Way back from a contract, invoice, claim or dispute to its transaction, in the same workspace (base) and to the
 * section that was open; the list link stays beside it.
 */
export function BackLinks({ list, project, base }: { list: { href: string; label: string }; project?: { id: string; projectNo?: string | null } | null; base: string }) {
  const { L } = useI18n();
  if (!project?.id) return <BackLink href={list.href} label={list.label} />;
  const tab = lastHubTab(project.id);
  // the company account in the address stays with the way back (no switch of account on the way)
  const q = new URLSearchParams();
  const org = new URLSearchParams(window.location.search).get("org");
  if (org) q.set("org", org);
  if (tab) q.set("tab", tab);
  const qs = q.toString();
  return <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
    <Link href={`${base}/projects/${project.id}${qs ? `?${qs}` : ""}`} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline" data-testid="back-to-transaction"><ArrowLeft className="size-4 rtl:rotate-180" />{L("العودة إلى المعاملة", "Back to the transaction")}{project.projectNo && <span dir="ltr" className="num text-xs text-muted-foreground">{project.projectNo}</span>}</Link>
    <BackLink href={list.href} label={list.label} />
  </span>;
}

/** «Issued within» filter of the contracts and invoices lists (the last 30, 90 or 365 days). */
export function PeriodField({ value, onChange, label }: { value: "" | "30" | "90" | "365"; onChange: (v: "" | "30" | "90" | "365") => void; label: string }) {
  const { L } = useI18n();
  return <Field label={label}><SimpleSelect value={value} onChange={(v) => onChange(v as "" | "30" | "90" | "365")} ariaLabel={label} options={[{ value: "", label: L("أي وقت", "Any time") }, { value: "30", label: L("آخر 30 يوماً", "Last 30 days") }, { value: "90", label: L("آخر 3 أشهر", "Last 3 months") }, { value: "365", label: L("آخر سنة", "Last year") }]} /></Field>;
}

export function StatusFilter({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) {
  const { L } = useI18n();
  return <div className="sm:w-52"><SimpleSelect value={value} onChange={onChange} options={options.some(o => o.value === "") ? options : [{ value: "", label: L("كل الحالات","All statuses") }, ...options]} placeholder={L("كل الحالات","All statuses")} ariaLabel={L("تصفية حسب الحالة","Filter by status")} /></div>;
}

/** Exact non-negative server decimal format. Never use float arithmetic for a submitted money value. */
export function decimalValid(value: string) { return /^\d+(\.\d+)?$/.test(value); }
export function positiveDecimal(value: string) { return decimalValid(value) && /[1-9]/.test(value); }
export function halfUpCents(value: string) {
  const [whole, fraction = ""] = value.split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt((fraction + "000").slice(0, 2));
  return cents + (fraction.length > 2 && fraction[2] >= "5" ? 1n : 0n);
}
export function positiveMoney(value: string) { return decimalValid(value) && (value.split(".")[1]?.length ?? 0) <= 2 && halfUpCents(value) > 0n; }
export function amountWithin(value: string, maximum: string) { return positiveMoney(value) && decimalValid(maximum) && halfUpCents(value) <= halfUpCents(maximum); }
/** Display-only subtraction of server-returned balances, with fixed two-decimal precision. */
export function remainingMoney(total: string, paid: string) {
  const left = halfUpCents(total);
  const right = halfUpCents(paid);
  const remaining = left > right ? left - right : 0n;
  return `${remaining / 100n}.${String(remaining % 100n).padStart(2, "0")}`;
}
/** What can still be reported on an invoice: the balance less payments already reported and awaiting confirmation (the server applies the same rule). */
export function reportableMoney(inv: Pick<InvoiceData, "total" | "amountPaid" | "balance" | "payments">) {
  const due = inv.balance?.balanceDue ?? remainingMoney(inv.total, inv.amountPaid);
  return inv.payments.filter((p) => p.status === "reported").reduce((left, p) => remainingMoney(left, p.amount), due);
}

/** Where a buyer-side page lives: the company account ("/company") or the personal one ("/app"). */
export function useBuyerBase(): "/app" | "/company" {
  const [path] = useLocation();
  return path === "/company" || path.startsWith("/company/") ? "/company" : "/app";
}

type AreaRecord = { buyerOrgId?: string | null; providerOrgId?: string | null; side?: string | null };

/**
 * Keep a record inside the account it belongs to. A company's request, project, contract or invoice opens in the
 * company account (with that company selected), a personal one in the personal account; on the provider side a
 * merchant's record opens in the merchant account and the provider's own in the provider account. Old links,
 * notifications and bookmarks therefore never show one account's record while the switcher says another.
 */
export function useCanonicalArea(rec: AreaRecord | null | undefined) {
  const [path, nav] = useLocation();
  const me = useMe();
  const mems = me.data?.memberships;
  const userId = me.data?.user.id;
  useEffect(() => {
    if (!rec || !mems) return;
    const m = path.match(/^\/(app|company|provider|supplier)(\/.*)$/);
    if (!m) return;
    const area = m[1];
    const buyerArea = area === "app" || area === "company";
    if (rec.side && rec.side !== (buyerArea ? "buyer" : "provider")) return;
    const orgId = buyerArea ? rec.buyerOrgId : rec.providerOrgId;
    const orgArea: OrgArea = buyerArea ? "company" : "supplier";
    const own = orgId ? mems.find((x) => x.orgId === orgId && x.type === (buyerArea ? "buyer_company" : "supplier")) : undefined;
    const want = own ? orgArea : buyerArea ? "app" : "provider";
    const params = new URLSearchParams(window.location.search);
    const sameOrg = !own || params.get("org") === own.orgId;
    if (want === area && sameOrg) return;
    if (own) {
      params.set("org", own.orgId);
      setActiveOrg(userId, orgArea, own.orgId);
    } else params.delete("org");
    const qs = params.toString();
    nav(`/${want}${m[2]}${qs ? `?${qs}` : ""}`, { replace: true });
  }, [rec, mems, path, nav, userId]);
}
