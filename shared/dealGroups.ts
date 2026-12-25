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
