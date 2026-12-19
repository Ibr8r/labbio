import { useState } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { Link, useLocation } from "wouter";
import { ArrowLeft, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Num, SimpleSelect, Spinner } from "@/components/app/ui";
import { useI18n } from "@/i18n";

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

export function BackLink({ href, label }: { href: string; label: string }) {
  return <Link href={href} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{label}</Link>;
}

export function StatusFilter({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) {
  const { L } = useI18n();
  return <div className="sm:w-52"><SimpleSelect value={value} onChange={onChange} options={options} placeholder={L("كل الحالات","All statuses")} ariaLabel={L("تصفية حسب الحالة","Filter by status")} /></div>;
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
