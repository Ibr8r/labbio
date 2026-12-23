import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Command as Cmdk } from "cmdk";
import { ClipboardList, CornerDownLeft, FileSignature, FolderKanban, PenLine, Receipt, Search, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import type { Workspace } from "@/lib/me";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useCurrentAccount } from "./HeaderMenus";
import { StatusBadge } from "./ui";

export type SearchPage = { to: string; label: string; icon: LucideIcon };
type Hit = { kind: "request" | "quote" | "project" | "contract" | "invoice"; id: string; ref: string | null; title: string; status: string };

const KIND_ICON: Record<Hit["kind"], LucideIcon> = { request: ClipboardList, quote: PenLine, project: FolderKanban, contract: FileSignature, invoice: Receipt };
const BASE: Record<Exclude<Workspace, "admin">, string> = { buyer: "/app", company: "/company", provider: "/provider", supplier: "/supplier" };
const STATUS_KIND: Partial<Record<Hit["kind"], "request" | "quote" | "project">> = { request: "request", quote: "quote", project: "project" };

/** Where a result opens, in the account it was found in. */
function hrefFor(h: Hit, ws: Exclude<Workspace, "admin">, orgId?: string) {
  const base = BASE[ws];
  const path = h.kind === "request" ? `${base}/requests/${h.id}` : h.kind === "quote" ? `${base}/quotes` : `${base}/${h.kind}s/${h.id}`;
  const q = new URLSearchParams();
  if (orgId && (ws === "company" || ws === "supplier")) q.set("org", orgId);
  if (h.kind === "quote") q.set("quote", h.id);
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}

/**
 * Ctrl+K (⌘K on Mac) from any page: the account's pages, and its records by number or words
 * (requests, offers, projects, contracts, invoices). Results come from the account in use only.
 */
export function QuickSearch({ ws, pages }: { ws: Workspace; pages: SearchPage[] }) {
  const { L } = useI18n();
  const [, nav] = useLocation();
  const cur = useCurrentAccount(ws);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  useEffect(() => { if (!open) { setQ(""); setDebounced(""); } }, [open]);

  const enabled = open && ws !== "admin" && Boolean(cur) && debounced.length >= 2;
  const res = trpc.search.quick.useQuery({ q: debounced, account: cur?.key }, { enabled, staleTime: 15_000, retry: false });
  const needle = q.trim().toLowerCase();
  const pageHits = useMemo(() => (needle ? pages.filter((p) => p.label.toLowerCase().includes(needle)) : pages).slice(0, needle ? 6 : 8), [pages, needle]);
  const hits = (enabled ? res.data?.items : undefined) ?? [];
  const go = (to: string) => { setOpen(false); nav(to); };
  const kindLabel = (k: Hit["kind"]) => ({ request: L("الطلبات", "Requests"), quote: L("العروض", "Offers"), project: L("المشاريع", "Projects"), contract: L("العقود", "Contracts"), invoice: L("الفواتير", "Invoices") })[k];
  const groups = (["request", "quote", "project", "contract", "invoice"] as const).map((k) => ({ k, rows: hits.filter((h) => h.kind === k) })).filter((g) => g.rows.length);
  if (ws === "admin") return null;
  const wsKey = ws as Exclude<Workspace, "admin">;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="quick-search-open"
        aria-label={L("بحث سريع", "Quick search")} aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
        className="inline-flex h-9 items-center gap-2 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:w-56 md:border md:border-border md:bg-card md:px-3">
        <Search className="size-4.5 shrink-0" aria-hidden />
        <span className="hidden flex-1 text-start md:inline">{L("بحث…", "Search…")}</span>
        <kbd className="hidden rounded border border-border bg-muted px-1.5 font-sans text-[11px] md:inline" dir="ltr">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="top-[12%] translate-y-0 overflow-hidden p-0 sm:max-w-xl" showCloseButton={false} data-testid="quick-search">
          <DialogTitle className="sr-only">{L("بحث سريع", "Quick search")}</DialogTitle>
          <DialogDescription className="sr-only">{L("ابحث برقم أو كلمات في سجلات هذا الحساب، أو انتقل إلى صفحة.", "Search this account's records by number or words, or go to a page.")}</DialogDescription>
          <Cmdk shouldFilter={false} loop className="flex flex-col" label={L("بحث سريع", "Quick search")}>
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
              <Cmdk.Input value={q} onValueChange={setQ} autoFocus data-testid="quick-search-input"
                placeholder={L("رقم طلب أو عرض أو فاتورة، أو كلمات…", "A request, offer or invoice number, or words…")}
                className="h-12 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
              <kbd className="hidden rounded border border-border bg-muted px-1.5 text-[11px] text-muted-foreground sm:inline">Esc</kbd>
            </div>
            <Cmdk.List className="max-h-[60vh] overflow-y-auto p-2">
              {pageHits.length > 0 && (
                <Cmdk.Group heading={L("الصفحات", "Pages")} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
                  {pageHits.map((p) => { const I = p.icon; return (
                    <Cmdk.Item key={p.to} value={`page:${p.to}`} onSelect={() => go(p.to)} className={itemCls}>
                      <I className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="flex-1 truncate">{p.label}</span>
                    </Cmdk.Item>
                  ); })}
                </Cmdk.Group>
              )}
              {groups.map((g) => (
                <Cmdk.Group key={g.k} heading={kindLabel(g.k)} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
                  {g.rows.map((h) => { const I = KIND_ICON[h.kind]; const sk = STATUS_KIND[h.kind]; return (
                    <Cmdk.Item key={`${h.kind}:${h.id}`} value={`${h.kind}:${h.id}`} onSelect={() => go(hrefFor(h, wsKey, cur?.orgId))} className={itemCls} data-testid="quick-search-hit">
                      <I className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1"><span className="block truncate">{h.title}</span>{h.ref && <span className="num block text-xs text-muted-foreground">{h.ref}</span>}</span>
                      {sk && <StatusBadge kind={sk} status={h.status} />}
                    </Cmdk.Item>
                  ); })}
                </Cmdk.Group>
              ))}
              {enabled && res.isFetching && !hits.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{L("جاري البحث…", "Searching…")}</p>}
              {enabled && !res.isFetching && !hits.length && !pageHits.length && <p className="px-3 py-6 text-center text-sm text-muted-foreground" data-testid="quick-search-empty">{L("لا نتائج في هذا الحساب.", "No results in this account.")}</p>}
              {enabled && !res.isFetching && !hits.length && pageHits.length > 0 && <p className="px-3 pb-2 pt-3 text-xs text-muted-foreground">{L("لا سجلات بهذا الرقم أو الكلمات في هذا الحساب.", "No records with that number or words in this account.")}</p>}
              {res.error && <p className="px-3 py-4 text-sm text-destructive">{res.error.message}</p>}
            </Cmdk.List>
            <div className="flex items-center gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1"><CornerDownLeft className="size-3" aria-hidden />{L("فتح", "Open")}</span>
              <span dir="ltr">↑ ↓</span><span>{L("تنقّل", "Move")}</span>
              <span className="ms-auto truncate">{cur?.title}</span>
            </div>
          </Cmdk>
        </DialogContent>
      </Dialog>
    </>
  );
}

const itemCls = cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground");
