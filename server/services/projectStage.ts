/**
 * Where a project stands, worked out from what actually happened (contract signatures, materials requests,
 * milestones, delivery, warranty) — never set by hand, so it cannot disagree with the record. No status is stored:
 * the project's own status stays the source of truth and this only reads it alongside its neighbours.
 *
 * Materials sourcing is the provider's own business: the provider's client never sees it (see sourcing.ts), so the
 * "sourcing" stage and the materials flag are only worked out for the provider side.
 */
import { and, inArray, notInArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { db as dbFn } from "./core";
import { warrantyOf } from "./warranty";
import { groupBy, indexBy, rowsOf } from "../../shared/collections";

type Db = ReturnType<typeof dbFn>;
export const STAGES = ["award", "contract", "sourcing", "execution", "delivery", "warranty", "done", "cancelled"] as const;
export type Stage = (typeof STAGES)[number];
export type Materials = "requesting" | "ordered" | "received";
export type StageInfo = {
  stage: Stage;
  /** The steps that apply to this project, in order (sourcing only when the provider sources materials, warranty only when one was agreed). */
  steps: Stage[];
  /** Milestones past their due date and not yet reported done. */
  overdue: number;
  disputed: boolean;
  /** Contract active, work not started yet. */
  waitingStart: boolean;
  /** Provider side only: the state of the materials bought for this project. */
  materials: Materials | null;
};
type ProjectLike = Pick<typeof s.projects.$inferSelect, "id" | "status" | "contractId" | "warrantyMonths" | "warrantyEndsAt" | "endDate">;

const OPEN_REQUEST = ["pending_approval", "published", "closed"];
const MS_OPEN = ["pending", "in_progress", "rejected"] as const;

/** Worst state first: anything still being requested holds the project at "sourcing" more than an order on its way. */
export function materialsOf(reqs: Array<{ id: string; status: string }>, orders: Array<{ requestId: string; status: string }> | Map<string, Array<{ requestId: string; status: string }>>): Materials | null {
  let out: Materials | null = null;
  const rank = { received: 1, ordered: 2, requesting: 3 } as const;
  for (const r of reqs) {
    const os = (orders instanceof Map ? rowsOf(orders, r.id) : orders.filter((o) => o.requestId === r.id)).filter((o) => o.status !== "cancelled");
    const st: Materials | null = OPEN_REQUEST.includes(r.status) ? "requesting"
      : os.length ? (os.every((o) => o.status === "completed") ? "received" : "ordered")
      : r.status === "completed" ? "received" : null;
    if (st && (!out || rank[st] > rank[out])) out = st;
  }
  return out;
}

/** Stage of each project. `providerSide` lists the projects the caller sees as the provider. */
export async function stagesFor(d: Db, projects: ProjectLike[], providerSide: Set<string>, now = new Date(), known: { contracts?: Array<{ id: string; status: string; snapshot: unknown }> } = {}): Promise<Map<string, StageInfo>> {
  const out = new Map<string, StageInfo>();
  if (!projects.length) return out;
  const ids = projects.map((p) => p.id);
  const provIds = ids.filter((id) => providerSide.has(id));
  const [contracts, overdueRows, reqs] = await Promise.all([
    // a caller that already read these contracts passes them (WF-N7)
    known.contracts ? Promise.resolve(known.contracts) : d.select({ id: s.contracts.id, status: s.contracts.status, snapshot: s.contracts.snapshot }).from(s.contracts).where(inArray(s.contracts.id, [...new Set(projects.map((p) => p.contractId))])),
    d.select({ projectId: s.milestones.projectId, dueDate: s.milestones.dueDate }).from(s.milestones).where(and(inArray(s.milestones.projectId, ids), inArray(s.milestones.status, [...MS_OPEN]))),
    provIds.length
      ? d.select({ id: s.serviceRequests.id, status: s.serviceRequests.status, projectId: s.serviceRequests.sourcingProjectId }).from(s.serviceRequests)
          .where(and(inArray(s.serviceRequests.sourcingProjectId, provIds), notInArray(s.serviceRequests.status, ["draft", "cancelled", "expired", "no_award"])))
      : Promise.resolve([] as Array<{ id: string; status: string; projectId: string | null }>),
  ]);
  const orders = reqs.length ? await d.select({ requestId: s.projects.requestId, status: s.projects.status }).from(s.projects).where(inArray(s.projects.requestId, reqs.map((r) => r.id))) : [];
  const contractOf = indexBy(contracts, (x) => x.id);
  const reqsOf = groupBy(reqs, (r) => r.projectId);
  const ordersOf = groupBy(orders, (o) => o.requestId);
  const overdueOf = groupBy(overdueRows, (m) => m.projectId);
  for (const p of projects) {
    const c = contractOf.get(p.contractId);
    const isProv = providerSide.has(p.id);
    const materials = isProv ? materialsOf([...rowsOf(reqsOf, p.id)], ordersOf) : null;
    const w = warrantyOf(p, c?.snapshot ?? null, now);
    const live = !["completed", "cancelled"].includes(p.status);
    const overdue = live ? rowsOf(overdueOf, p.id).filter((m) => m.dueDate && m.dueDate.getTime() < now.getTime()).length : 0;
    const contractActive = c?.status === "active" || c?.status === "completed" || c?.status === "disputed";
    let stage: Stage;
    if (p.status === "cancelled") stage = "cancelled";
    else if (p.status === "completed") stage = w.active ? "warranty" : "done";
    else if (p.status === "awaiting_acceptance") stage = "delivery";
    else if (p.status === "in_progress" || p.status === "disputed") stage = "execution";
    else if (!contractActive) stage = "contract";
    else if (materials === "requesting" || materials === "ordered") stage = "sourcing";
    else stage = "execution";
    const steps: Stage[] = ["award", "contract", ...(materials ? (["sourcing"] as Stage[]) : []), "execution", "delivery", ...(w.months ? (["warranty"] as Stage[]) : []), "done"];
    out.set(p.id, {
      stage, steps, overdue, disputed: p.status === "disputed",
      waitingStart: stage === "execution" && (p.status === "scheduled" || p.status === "awaiting_confirmation"),
      materials,
    });
  }
  return out;
}
