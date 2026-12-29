/**
 * The sections of the project page. Every section has one key of its own, so exactly one entry of the list is ever
 * selected (V4) and it opens its own content (V5, V12). Addresses written before (notifications, bookmarks) used
 * shared tabs: they are read here.
 */
export const HUB_SECTIONS = [
  "overview", "request", "offer", "contract", "parts",
  "milestones", "deliveries", "changes", "materials", "returns", "warranty", "maintenance",
  "invoices", "stages",
  "documents", "messages", "disputes", "reviews", "approvals", "timeline",
] as const;
export type HubSection = (typeof HUB_SECTIONS)[number];

const OLD: Record<string, HubSection> = { delivery: "deliveries", billing: "invoices", payments: "stages", discussion: "messages" };

/** The section an address names, or null when it names none of them. */
export function hubSection(tab: string | null | undefined): HubSection | null {
  if (!tab) return null;
  if (OLD[tab]) return OLD[tab];
  return (HUB_SECTIONS as readonly string[]).includes(tab) ? (tab as HubSection) : null;
}

export type HubTarget = { section: HubSection; doc?: string };
export type HubRecords = { projectId: string; requestId: string; contractId: string; invoiceIds: string[]; disputeIds: string[]; conversationIds: string[] };

/**
 * Where a link opens inside the project page, or null when it leads to something that is not part of this project
 * (another project, the lists, another account area): those links keep working as links.
 */
export function hubTarget(href: string, base: string, r: HubRecords): HubTarget | null {
  const [path, query] = href.split("#")[0].split("?");
  if (!path.startsWith(`${base}/`)) return null;
  const [kind, id, ...rest] = path.slice(base.length + 1).split("/");
  if (!id || rest.length) return null;
  const params = new URLSearchParams(query ?? "");
  switch (kind) {
    case "projects": return id === r.projectId ? { section: hubSection(params.get("tab")) ?? "overview", doc: params.get("doc") ?? undefined } : null;
    // the request's own page with a chosen tab (its offers, its questions) stays a page
    case "requests": return id === r.requestId && !params.has("tab") ? { section: "request" } : null;
    case "contracts": return id === r.contractId ? { section: "contract" } : null;
    case "invoices": return r.invoiceIds.includes(id) ? { section: "invoices", doc: id } : null;
    case "disputes": return r.disputeIds.includes(id) ? { section: "disputes", doc: id } : null;
    case "messages": return r.conversationIds.includes(id) ? { section: "messages", doc: id } : null;
    default: return null;
  }
}
