/** Renders the state machines in statemachine.ts as Markdown tables, for docs/state-machines.md (R5-5). */
import path from "node:path";
import * as M from "./statemachine";

export const STATE_DOC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../docs/state-machines.md");
const START = "<!-- generated:state-machines:start -->";
const END = "<!-- generated:state-machines:end -->";

/** table name and the service that moves it, in the order of a transaction's life */
const MACHINES: Array<[string, M.SM<string>, string]> = [
  ["REQUEST_SM", M.REQUEST_SM, "service_requests.status — requests, quotes (award), deals, admin (`followRequest` for system moves)"],
  ["QUOTE_SM", M.QUOTE_SM, "quotations.status — quotes, auction, requests (award, cancel)"],
  ["CONTRACT_SM", M.CONTRACT_SM, "contracts.status — deals (signing, award cancel)"],
  ["PROJECT_SM", M.PROJECT_SM, "projects.status — deals (`setProjectStatus`), disputes"],
  ["MILESTONE_SM", M.MILESTONE_SM, "milestones.status — deals"],
  ["CHANGE_ORDER_SM", M.CHANGE_ORDER_SM, "change_orders.status — deals"],
  ["DELIVERY_RECEIPT_SM", M.DELIVERY_RECEIPT_SM, "delivery_receipts.status — deals"],
  ["PAYMENT_STAGE_SM", M.PAYMENT_STAGE_SM, "payment_stages.status — paymentStages"],
  ["INVOICE_SM", M.INVOICE_SM, "invoices.status — billing"],
  ["PAYMENT_SM", M.PAYMENT_SM, "payments.status — billing"],
  ["REFUND_SM", M.REFUND_SM, "refunds.status — billing"],
  ["DISPUTE_SM", M.DISPUTE_SM, "disputes.status — disputes"],
  ["WARRANTY_CLAIM_SM", M.WARRANTY_CLAIM_SM, "warranty_claims.status — warranty"],
  ["SUPPLIER_RETURN_SM", M.SUPPLIER_RETURN_SM, "supplier_returns.status — supplier"],
  ["MAINTENANCE_PLAN_SM", M.MAINTENANCE_PLAN_SM, "maintenance_plans.status — maintenance"],
  ["MAINTENANCE_VISIT_SM", M.MAINTENANCE_VISIT_SM, "maintenance_visits.status — maintenance"],
  ["AUCTION_QUOTE_SM", M.AUCTION_QUOTE_SM, "quotations.status of an auction offer — auction (a new bid after an approved withdrawal)"],
  ["BID_SM", M.BID_SM, "bids.status — auction (new bid, approved withdrawal)"],
  ["AUCTION_WITHDRAWAL_SM", M.AUCTION_WITHDRAWAL_SM, "auction_withdrawals.status — auction (staff decision)"],
  ["APPROVAL_REQUEST_SM", M.APPROVAL_REQUEST_SM, "approval_requests.status — requests (internal approvals)"],
];

export function renderStateMachinesSection(): string {
  const out = [START, "", "## Machines in code (generated)", "",
    "Generated from `server/domain/statemachine.ts` by `scripts/gen-state-machines-doc.ts`; a unit test fails when this section is behind the code.",
    "Every status write listed here goes through `moveStatus` / `moveAll` (`server/services/transitions.ts`): it checks the move, updates only `WHERE status = from` (a lost race is a CONFLICT) and writes an `<entity>.status` audit entry. `system` may take any listed move; the API checks who the caller is before it acts as system.", ""];
  for (const [name, sm, where] of MACHINES) {
    out.push(`### ${name}`, "", `Column and services: ${where}.`, "", "| From | To | By |", "|---|---|---|");
    for (const [from, r] of Object.entries(sm)) out.push(`| \`${from}\` | ${r.to.length ? r.to.map((t) => `\`${t}\``).join(", ") : "— (final)"} | ${r.by.length ? r.by.join(", ") : "—"} |`);
    out.push("");
  }
  out.push(END);
  return out.join("\n");
}

export function spliceSection(doc: string, section: string): string {
  const a = doc.indexOf(START), b = doc.indexOf(END);
  if (a >= 0 && b > a) return doc.slice(0, a) + section + doc.slice(b + END.length);
  const at = doc.indexOf("\n## Request lifecycle");
  return at >= 0 ? `${doc.slice(0, at)}\n${section}\n${doc.slice(at)}` : `${doc.trimEnd()}\n\n${section}\n`;
}
