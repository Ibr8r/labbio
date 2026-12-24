/**
 * Urgent requests: a leak, a broken AC in summer… The client asks for offers within a few hours; the request goes at
 * once to providers in its emirate who are not «busy» and who keep urgent alerts on (provider setting). Everything else
 * is an ordinary request: same offers, comparison and award.
 */
import { badRequest } from "./core";

export const EMERGENCY_HOURS = [2, 4, 6] as const;
const MIN_MS = 60 * 60_000; // at least one hour left to answer
const MAX_MS = 6 * 60 * 60_000 + 10 * 60_000; // six hours (and a little slack for the time the form stays open)

type Urgent = { competitionMode: string; requestType: string; executionMode: string; emirateCode?: string | null; quotesDeadline: Date; visibility: string; sourcingProjectId?: string | null };

/** The rules an urgent request must meet to be published. */
export function assertEmergencyRequest(r: Urgent, now = Date.now()) {
  if (r.competitionMode !== "rfq") throw badRequest("An urgent request takes ordinary offers (no auction or sealed bids)");
  if (r.sourcingProjectId) throw badRequest("A request for your own project cannot be urgent");
  if (!["service", "recurring"].includes(r.requestType)) throw badRequest("Only a service request can be urgent");
  if (r.executionMode === "remote") throw badRequest("An urgent request is for work on site");
  if (!r.emirateCode) throw badRequest("Choose the emirate of an urgent request");
  if (r.visibility !== "public") throw badRequest("An urgent request goes to every available provider in the emirate");
  const left = r.quotesDeadline.getTime() - now;
  if (left < MIN_MS || left > MAX_MS) throw badRequest("An urgent request takes offers within 2 to 6 hours");
}
