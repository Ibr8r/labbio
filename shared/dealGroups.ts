/**
 * Tabs of the contracts and invoices lists: each tab is a fixed set of the existing statuses
 * (no new state). The server filters and counts by these sets; the client only names them.
 */
export const CONTRACT_GROUPS = {
  sign: ["draft", "issued", "signed_buyer", "signed_provider"],
  active: ["active", "disputed"],
  done: ["completed"],
  ended: ["cancelled"],
} as const;
export type ContractGroup = keyof typeof CONTRACT_GROUPS;

export const INVOICE_GROUPS = {
  overdue: ["overdue"],
  due: ["issued", "pending", "partially_paid"],
  paid: ["paid"],
  drafts: ["draft"],
  ended: ["cancelled", "refunded", "failed"],
} as const;
export type InvoiceGroup = keyof typeof INVOICE_GROUPS;

/**
 * R3: the tabs of «طلباتي» and «المشاريع». Each tab is computed from the existing statuses (and, for projects, the
 * contract and invoices); no status is stored or changed to fill a tab. The server filters and counts; the client names.
 * Requests: an awarded request leaves the requests cycle for the projects list (it is shown under «ended»), but a
 * partially awarded one stays under «evaluating» while part of it is still to award.
 */
export const REQUEST_TABS = ["drafts", "published", "receiving", "evaluating", "ended"] as const;
export type RequestTab = (typeof REQUEST_TABS)[number];
/** Older links (?tab=decide|open|progress) keep working. */
export const LEGACY_REQUEST_TAB: Record<string, RequestTab> = { decide: "evaluating", open: "published", progress: "ended" };

export const PROJECT_TABS = ["sign", "start", "progress", "acceptance", "complete", "closed", "held"] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

/** «Issued within»: the last 30, 90 or 365 days. */
export const DEAL_PERIODS = ["30", "90", "365"] as const;

/** Counts per tab from one GROUP BY status, plus «all». */
export function groupCounts<G extends string>(groups: Record<G, readonly string[]>, byStatus: Array<{ status: string; c: number | string }>): Record<G | "all", number> {
  const out = { all: 0 } as Record<G | "all", number>;
  for (const g of Object.keys(groups) as G[]) out[g] = 0;
  for (const r of byStatus) {
    const n = Number(r.c);
    out.all += n;
    for (const g of Object.keys(groups) as G[]) if ((groups[g] as readonly string[]).includes(r.status)) out[g] += n;
  }
  return out;
}
