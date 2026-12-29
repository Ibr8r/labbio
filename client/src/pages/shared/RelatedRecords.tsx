import { Link, useLocation } from "wouter";
import { ChevronDown, FileStack, FileText, Gavel, Layers, Package, ScrollText, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { workspaceOf } from "@/lib/me";
import { cn } from "@/lib/utils";
import { useAccountKey } from "@/components/app/HeaderMenus";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Outputs } from "./common";
import { ClosingLevels, keepCurrentInView, TransactionStageBar } from "./TransactionStageBar";

type View = Outputs["transaction"]["state"];
type Part = View["parts"][number];
export type RecordKind = "transaction" | "request" | "offers" | "contract" | "project" | "documents" | "invoice";

const baseOf = (path: string) => {
  const ws = workspaceOf(path);
  return ws === "company" ? "/company" : ws === "provider" ? "/provider" : ws === "supplier" ? "/supplier" : "/app";
};

/**
 * WF-3: the records of one transaction side by side — the transaction in «معاملاتي», the original request (or the
 * opportunity and one's own offer), the competition with its offers and awards, then each permitted part's
 * contract, project and documents. One link per place (no two buttons open the same page), only what
 * transaction.state shows this person (the same permission rules as everywhere else), read only.
 */
export function RelatedRecords({ requestId, projectId, current, currentId, closingOnly }: {
  requestId?: string | null; projectId?: string | null; current: RecordKind;
  /** the part the page shows (a project or a contract), so that link is marked as the current page */
  currentId?: string | null;
  /** the project page has its own list of these records: only the closing levels are shown there */
  closingOnly?: boolean;
}) {
  const { L } = useI18n();
  const [path] = useLocation();
  const account = useAccountKey();
  const input = requestId ? { requestId, account: account! } : { projectId: projectId ?? "", account: account! };
  const q = trpc.transaction.state.useQuery(input as never, { enabled: Boolean(account) && Boolean(requestId || projectId), retry: false, staleTime: 60_000 });
  const v = q.data;
  if (!v) return null;
  const base = baseOf(path);
  const buyer = v.viewer === "buyer";
  const parts = v.parts.filter((p) => p.stage !== "cancelled" || p.projectId === currentId);
  const requestHref = buyer ? `${base}/requests/${v.requestId}` : v.viewer === "provider" ? `${base}/opportunities/${v.requestId}` : v.groupCode ? `/group/${v.groupCode}` : `${base}/requests/${v.requestId}`;
  const offersLabel = v.method === "auction" ? L("المزاد والترسية", "Auction & award") : v.method === "tender" ? L("المناقصة والترسية", "Tender & award") : L("العروض والترسية", "Offers & award");
  const contractLabel = (p?: Part) => (p?.contractType === "purchase_order" || p?.contractType === "lpo" ? L("أمر الشراء", "Purchase order") : L("العقد", "Contract"));
  const partHref = (kind: "contract" | "project" | "documents", p: Part) =>
    kind === "contract" ? `${base}/contracts/${p.contractId}` : kind === "project" ? `${base}/projects/${p.projectId}` : `${base}/projects/${p.projectId}?tab=documents`;
  const partNo = (kind: "contract" | "project" | "documents", p: Part) => (kind === "contract" ? p.contractNo ?? p.projectNo : p.projectNo);

  const steps: Array<{ kind: RecordKind; icon: LucideIcon; label: string; href?: string; parts?: "contract" | "project" | "documents" }> = [
    { kind: "transaction", icon: Layers, label: L("المعاملة", "Transaction"), href: `${base}/transactions?tab=all&q=${encodeURIComponent(v.requestNo)}` },
    { kind: "request", icon: FileText, label: buyer || v.viewer === "member" ? L("الطلب الأصلي", "Original request") : L("الفرصة وعرضي", "Opportunity & my offer"), href: requestHref },
    // the competition, its offers and the awards are one page of the request for the buyer side
    ...(buyer ? [{ kind: "offers" as const, icon: Gavel, label: offersLabel, href: `${base}/requests/${v.requestId}?tab=offers` }] : []),
    ...(parts.length ? [
      { kind: "contract" as const, icon: ScrollText, label: contractLabel(parts[0]), parts: "contract" as const },
      { kind: "project" as const, icon: Package, label: L("المشروع", "Project"), parts: "project" as const },
      { kind: "documents" as const, icon: FileStack, label: L("المستندات", "Documents"), parts: "documents" as const },
    ] : []),
  ];
  const chip = "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors";
  const idle = "border-border text-muted-foreground hover:border-[var(--acc)] hover:text-foreground";
  const here = "border-[var(--acc)] bg-accent text-foreground";

  // the part this page shows (a project, its contract or one of its invoices), for the stage bar of its type
  const focus = v.parts.find((p) => p.projectId === projectId || p.projectId === currentId || p.contractId === currentId) ?? null;
  if (closingOnly) return focus ? <ClosingLevels part={focus} /> : null;
  return (<div className="space-y-2">
    <nav aria-label={L("سجلات هذه المعاملة", "Records of this transaction")} className="scroll-x no-scrollbar fade-x -mx-1 px-1 sm:overflow-visible" data-testid="related-records" ref={keepCurrentInView}>
      <ol className="flex w-max items-center gap-1 sm:w-auto sm:flex-wrap sm:gap-y-1.5">
        {steps.map((s, i) => {
          const I = s.icon;
          const sep = i > 0 ? <span aria-hidden className="text-muted-foreground/50">›</span> : null;
          if (s.parts) {
            const kind = s.parts;
            const isHere = current === kind && parts.some((p) => p.projectId === currentId || p.contractId === currentId);
            if (parts.length === 1) {
              const p = parts[0];
              const on = isHere;
              return <li key={s.kind} className="flex items-center gap-1">{sep}
                {on ? <span aria-current="page" className={cn(chip, here)} data-rel={s.kind}><I className="size-3.5" aria-hidden />{s.label}<span dir="ltr" className="num text-[11px] text-muted-foreground">{partNo(kind, p)}</span></span>
                  : <Link href={partHref(kind, p)} className={cn(chip, idle)} data-rel={s.kind}><I className="size-3.5" aria-hidden />{s.label}<span dir="ltr" className="num text-[11px] text-muted-foreground">{partNo(kind, p)}</span></Link>}
              </li>;
            }
            // several parts (partial award, several providers, group shares): one entry that lists the parts this person may open
            return <li key={s.kind} className="flex items-center gap-1">{sep}
              <DropdownMenu>
                <DropdownMenuTrigger className={cn(chip, isHere ? here : idle)} data-rel={s.kind}>
                  <I className="size-3.5" aria-hidden />{s.label}<span className="num text-[11px] text-muted-foreground">{parts.length}</span><ChevronDown className="size-3" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {parts.map((p) => <DropdownMenuItem key={p.projectId} asChild>
                    <Link href={partHref(kind, p)} aria-current={(p.projectId === currentId || p.contractId === currentId) && current === kind ? "page" : undefined}>
                      <span dir="ltr" className="num">{partNo(kind, p)}</span>
                    </Link>
                  </DropdownMenuItem>)}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>;
          }
          const on = current === s.kind;
          return <li key={s.kind} className="flex items-center gap-1">{sep}
            {on ? <span aria-current="page" className={cn(chip, here)} data-rel={s.kind}><I className="size-3.5" aria-hidden />{s.label}{s.kind === "request" && <span dir="ltr" className="num text-[11px] text-muted-foreground">{v.requestNo}</span>}</span>
              : <Link href={s.href!} className={cn(chip, idle)} data-rel={s.kind}><I className="size-3.5" aria-hidden />{s.label}{s.kind === "request" && <span dir="ltr" className="num text-[11px] text-muted-foreground">{v.requestNo}</span>}</Link>}
          </li>;
        })}
      </ol>
    </nav>
    <TransactionStageBar v={v} focus={current === "request" || current === "offers" ? null : focus} onProject={current === "project"} />
  </div>);
}
