/**
 * WF-N6: the one rule for a request's stored status once something has been awarded.
 *
 * The request's status follows its competition only (published → closed → partially_awarded / awarded); each awarded
 * part keeps its own state on its project and contract. A move on one part (start, dispute, delivery, cancel) never
 * closes the competition on lines that are still open. The request summary statuses `in_progress` / `completed` /
 * `disputed` stay as they were for lists and reports, but only once every mandatory line is settled.
 *
 * Pure: no database. `settleRequestStatus` (services/transitions.ts) loads the inputs and writes the move through
 * REQUEST_SM. It never returns `published`: an ended competition reopens only through the buyer's explicit action.
 */
import Decimal from "decimal.js";

/** The statuses this rule may read and write: after the first award. Anything else is left alone. */
export const SETTLED_STATES = ["partially_awarded", "awarded", "in_progress", "completed", "closed", "disputed"] as const;
export type SettledStatus = (typeof SETTLED_STATES)[number] | "cancelled";

export type SettleItem = { quantity: string; awardedQuantity: string; isMandatory: boolean; closedWithoutAward: boolean };
export type SettleInput = {
  status: string;
  allowPartialAward: boolean;
  items: SettleItem[];
  /** active awards on the request */
  liveAwards: number;
  /** stored status of each project of an active award */
  parts: string[];
};

/** Lines still open for award: mandatory, not fully awarded, not ended without award. */
export function openItems(i: Pick<SettleInput, "items" | "allowPartialAward" | "liveAwards">): number {
  // WF-N8: no partial award on this request, so a live award is the whole request (award.accept allows nothing else),
  // even when its offer priced the work on free-form lines that link no request line (awardedQuantity stays 0 there)
  if (!i.allowPartialAward && i.liveAwards > 0) return 0;
  return i.items.filter((x) => x.isMandatory && !x.closedWithoutAward && new Decimal(x.awardedQuantity).lt(new Decimal(x.quantity))).length;
}

const STARTED = new Set(["in_progress", "awaiting_acceptance", "completed", "disputed"]);

/** The status the request should have, or null when the rule does not apply (before any award, or already final). */
export function requestSettledStatus(i: SettleInput): SettledStatus | null {
  // a published request reaches this rule only through its first award (award.accept); before that it is the competition's
  const first = i.status === "published" && i.liveAwards > 0;
  if (!first && !(SETTLED_STATES as readonly string[]).includes(i.status)) return null;
  if (i.liveAwards === 0) return "closed"; // nothing awarded any more: the decision is the buyer's again
  const live = i.parts.filter((p) => p !== "cancelled");
  if (openItems(i) > 0) return "partially_awarded"; // lines left to award: the competition on them stays open
  if (live.length === 0) return i.status === "disputed" ? "cancelled" : "closed"; // every part cancelled (single-part dispute keeps its old outcome)
  if (live.length === 1 && live[0] === "disputed") return "disputed"; // one part, held by its dispute: as before
  if (live.every((p) => p === "completed")) return "completed";
  if (live.some((p) => STARTED.has(p))) return "in_progress";
  return "awarded";
}
