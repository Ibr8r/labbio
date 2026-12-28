/**
 * MWV — SM-SERVICE: forbidden transitions through the real services.
 *
 * The machine-level sweep (SM-GUARD) proves the rules; this proves the services keep them. Deals are taken through the
 * real API to every stage (offers … invoiced, then paid). Then every state-changing procedure of the deal routers is
 * called, by each party (buyer, winning provider, losing provider, staff), with inputs generated from its zod schema
 * and the deal's own ids, in every state the deal is in at that moment. Before and after each call the status of every
 * row of the deal is read from the database.
 *  - a row whose status changed must have taken a move its state machine lists (from → to); any other move is a breach;
 *  - after the sweep the whole deal still passes the database invariants (no orphan, no double count, money consistent).
 * A call refused by the input check never reached the service: it is counted apart, never as a refusal.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { beforeAll, expect } from "vitest";
import * as SMS from "../domain/statemachine";
import type { SM } from "../domain/statemachine";
import { appRouter } from "../routers";
import { checkInvariants } from "../testkit/invariants";
import { call, probeInput, procedures, type ProcInfo } from "../testkit/probe";
import { db, keepStaffConfirmed, mwvIt, setupWorld, suite, type Caller, type World } from "../testkit/harness";
import { dealTo, type Deal, type Stage } from "./flow";

type Inv = { procedures: Array<{ path: string; type: string; gate: string; idKeys: string[] }>; stateMachines: Array<{ name: string; table: string | null }> };
const INV = JSON.parse(readFileSync(join(__dirname, "../../docs/review/mwv/inventory.json"), "utf8")) as Inv;
const OUT = process.env.MWV_TRANSITIONS_FILE;
const tag = Date.now().toString(36);

/** the routers that move a deal's rows; account, admin, messaging and settings routers are out of scope here */
const DEAL_ROUTERS = new Set(["request", "quote", "award", "contract", "project", "billing", "dispute", "finalOffer", "auction", "warranty", "maintenance", "review", "credit", "returns", "milestone"]);
const info = new Map(INV.procedures.map((p) => [p.path, p]));
const MUTATIONS = (procedures(appRouter) as ProcInfo[]).filter((p) => p.type === "mutation" && DEAL_ROUTERS.has(p.path.split(".")[0]) && (info.get(p.path)?.idKeys.length ?? 0) > 0 && info.get(p.path)?.gate !== "public").sort((a, b) => a.path.localeCompare(b.path));

/** table → its machine(s); quotations have one machine per competition mode */
const MACHINES = Object.fromEntries(Object.entries(SMS).filter(([k, v]) => k.endsWith("_SM") && v && typeof v === "object")) as Record<string, SM<string>>;
const byTable = new Map<string, string[]>();
for (const m of INV.stateMachines) if (m.table) byTable.set(m.table, [...(byTable.get(m.table) ?? []), m.name]);
const machineFor = (table: string, mode: string) => {
  const names = byTable.get(table) ?? [];
  if (table === "quotations") return names.find((n) => (mode === "auction") === n.startsWith("AUCTION_")) ?? names[0];
  return names[0];
};

/** every row of one deal that has a guarded status, keyed table:id */
async function rowsOf(reqId: string) {
  const q = async (text: string) => ((await db().execute(sql.raw(text))) as unknown as [Array<{ id: string | number; status: string }>])[0];
  const lit = (v: string | number) => `'${String(v).replace(/'/g, "''")}'`;
  const inList = (xs: Array<string | number>) => xs.length ? xs.map(lit).join(",") : "NULL";
  const out = new Map<string, string>();
  const add = (t: string, rs: Array<{ id: string | number; status: string }>) => { for (const r of rs) out.set(`${t}:${r.id}`, String(r.status)); return rs.map((r) => r.id); };
  add("service_requests", await q(`SELECT id,status FROM service_requests WHERE id=${lit(reqId)}`));
  for (const t of ["quotations", "contracts", "disputes", "bids"]) add(t, await q(`SELECT id,status FROM ${t} WHERE requestId=${lit(reqId)}`));
  const pj = add("projects", await q(`SELECT id,status FROM projects WHERE requestId=${lit(reqId)}`));
  const inv = add("invoices", await q(`SELECT id,status FROM invoices WHERE requestId=${lit(reqId)} OR projectId IN (${inList(pj)})`));
  for (const t of ["milestones", "delivery_receipts", "change_orders", "supplier_returns", "warranty_claims", "payment_stages"]) add(t, await q(`SELECT id,status FROM ${t} WHERE projectId IN (${inList(pj)})`));
  const plans = add("maintenance_plans", await q(`SELECT id,status FROM maintenance_plans WHERE projectId IN (${inList(pj)})`));
  add("maintenance_visits", await q(`SELECT id,status FROM maintenance_visits WHERE planId IN (${inList(plans)})`));
  const pays = add("payments", await q(`SELECT id,status FROM payments WHERE invoiceId IN (${inList(inv)})`));
  add("refunds", await q(`SELECT id,status FROM refunds WHERE paymentId IN (${inList(pays)})`));
  add("approval_requests", await q(`SELECT id,status FROM approval_requests WHERE entityId=${lit(reqId)}`));
  return out;
}

/** the ids a generated input gets: the deal's latest row of each kind, and the caller's own quote for a provider */
const KEY: Record<string, string> = { service_requests: "requestId", quotations: "quotationId", contracts: "contractId", projects: "projectId", invoices: "invoiceId", payments: "paymentId", refunds: "refundId", milestones: "milestoneId", delivery_receipts: "receiptId", change_orders: "changeOrderId", disputes: "disputeId", maintenance_plans: "planId", maintenance_visits: "visitId", warranty_claims: "claimId", supplier_returns: "returnId", payment_stages: "stageId", bids: "bidId" };
const ROUTER_ID: Record<string, string> = { request: "requestId", quote: "quotationId", award: "awardId", contract: "contractId", project: "projectId", billing: "invoiceId", dispute: "disputeId", finalOffer: "requestId", auction: "requestId", milestone: "milestoneId", review: "projectId", warranty: "projectId", returns: "projectId", credit: "invoiceId", maintenance: "planId" };
function idsFor(d: Deal, rows: Map<string, string>, ownQuote?: string) {
  const ids: Record<string, string> = { requestId: d.reqId, awardId: d.awardId ?? "" };
  for (const k of rows.keys()) { const [t, id] = k.split(":"); if (KEY[t]) ids[KEY[t]] = id; }
  if (ownQuote) ids.quotationId = ownQuote;
  return ids;
}
const picker = (ids: Record<string, string>) => (key: string, path: string) => {
  if (key === "id") return ids[ROUTER_ID[path.split(".")[0]] ?? "requestId"];
  return ids[key] ?? (key.endsWith("Id") ? ids[`${key.slice(0, -2).replace(/^.*([A-Z][a-z]+)$/, (_, x: string) => x.toLowerCase())}Id`] : undefined);
};

type Row = { stage: string; who: string; path: string; outcome: "moved" | "no_change" | "refused" | "input_refused"; code?: string; moves?: string[] };
let w: World;

suite("MWV SM-SERVICE: forbidden transitions through the services", () => {
  beforeAll(async () => { w = await setupWorld(); await keepStaffConfirmed(w); }, 300_000);

  mwvIt("SM-SERVICE", async ({ actual }) => {
    const r = await sweep();
    actual(r.text);
    expect(r.breaches).toEqual([]);
    expect(r.summary.statesTimesActions).toBeGreaterThan(100);
  }, 1_800_000);

  mwvIt("DB-SWEEP", async ({ actual }) => {
    const r = await sweep();
    actual(`database invariants over the ${r.reqIds.length} swept deals: ${r.inv.length ? r.inv.map((b) => `${b.name} (${b.ids.length})`).join("; ") : "no breach"}`);
    expect(r.inv).toEqual([]);
  }, 1_800_000);
});

let swept: Promise<Awaited<ReturnType<typeof runSweep>>> | undefined;
const sweep = () => (swept ??= runSweep());
async function runSweep() {

  const stages: Array<Stage | "paid"> = ["offers", "awarded", "signed", "started", "worked", "delivered", "invoiced", "paid"];
  const rows: Row[] = [];
  const breaches: string[] = [];
  const taken = new Set<string>();
  const pairsTried = new Set<string>();
  const reqIds: string[] = [];
  for (const st of stages) {
    const d = await dealTo(w, `sms-${st}-${tag}`, st === "paid" ? "invoiced" : st);
    if (st === "paid") {
      const pay = (await d.buyer.c.billing.reportPayment({ invoiceId: d.invoiceId!, amount: d.invoiceTotal!, method: "bank_transfer", reference: `SMS-${tag}`, idempotencyKey: `sms-paid-${tag}` })) as { id: string };
      await d.provs[0].c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    }
    reqIds.push(d.reqId);
    const mode = String(((await db().execute(sql.raw(`SELECT competitionMode m FROM service_requests WHERE id='${d.reqId}'`))) as unknown as [Array<{ m: string }>])[0][0]?.m ?? "rfq");
    const parties: Array<[string, Caller, string | undefined]> = [["buyer", d.buyer.c, undefined], ["winner", d.provs[0].c, d.qIds[0]], ["loser", d.provs[1].c, d.qIds[1]], ["staff", w.adminC, undefined]];
    // two passes in opposite orders, so that an early cancel does not hide every later action
    for (const order of [MUTATIONS, [...MUTATIONS].reverse()]) for (const [who, c, own] of parties) for (const pr of order) {
      const before = await rowsOf(d.reqId);
      const r = await call(c, pr.path, probeInput(pr, picker(idsFor(d, before, own))));
      const after = await rowsOf(d.reqId);
      const moves: string[] = [];
      for (const [k, from] of before) {
        const to = after.get(k);
        if (to === undefined || to === from) continue;
        const table = k.split(":")[0];
        const name = machineFor(table, mode);
        const sm = name ? MACHINES[name] : undefined;
        const ok = !sm || Boolean(sm[from]?.to.includes(to));
        moves.push(`${name ?? table} ${from}→${to}`);
        if (sm) taken.add(`${name} ${from}→${to}`);
        if (!ok) breaches.push(`${st} · ${who} · ${pr.path}: ${name} ${from}→${to} is not a listed move`);
      }
      // the state the deal's main rows were in when the action was tried
      const state = ["service_requests", "projects", "contracts", "invoices"].map((t) => [...before].filter(([k]) => k.startsWith(`${t}:`)).map(([, v]) => v).join("+") || "∅").join("/");
      const outcome: Row["outcome"] = !r.ok ? (r.zod ? "input_refused" : "refused") : moves.length ? "moved" : "no_change";
      // a pair counts only when the call reached the state checks: not refused for input, for access (NOT_FOUND) or for rate
      if (outcome === "moved" || outcome === "no_change" || (!r.ok && !r.zod && ["BAD_REQUEST", "CONFLICT", "FORBIDDEN", "PRECONDITION_FAILED"].includes(r.code))) pairsTried.add(`${state} | ${pr.path}`);
      rows.push({ stage: st, who, path: pr.path, outcome, code: r.ok ? undefined : r.code, moves: moves.length ? moves : undefined });
    }
  }
  const inv = await checkInvariants(reqIds);
  const count = (o: Row["outcome"]) => rows.filter((x) => x.outcome === o).length;
  const summary = { procedures: MUTATIONS.length, calls: rows.length, refused: count("refused"), inputRefused: count("input_refused"), moved: count("moved"), noChange: count("no_change"), statesTimesActions: pairsTried.size, distinctMovesTaken: taken.size, breaches: breaches.length, invariantBreaches: inv.length };
  if (OUT) writeFileSync(OUT, JSON.stringify({ summary, taken: [...taken].sort(), breaches, invariants: inv, rows }, null, 1));
  const codes = Object.entries(rows.filter((x) => x.outcome === "refused").reduce<Record<string, number>>((m, x) => ((m[x.code ?? "?"] = (m[x.code ?? "?"] ?? 0) + 1), m), {})).map(([k, v]) => `${k} ${v}`).join(", ");
  const text = `${summary.procedures} state-changing procedures × 4 parties × ${stages.length} stages, 2 orders: ${summary.calls} calls — refused by the service ${summary.refused} (${codes}), refused by the input check ${summary.inputRefused} (not counted), moved ${summary.moved}, no change ${summary.noChange}; ${summary.statesTimesActions} state×action pairs reached the state checks; ${summary.distinctMovesTaken} distinct moves taken; moves outside the machines: ${breaches.length}`;
  return { summary, breaches, inv, reqIds, text };
}

