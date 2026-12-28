/**
 * MWV — state machines, without a database (runs with the unit tests):
 * - SM-GUARD: every move a machine does not list, and every listed move by a side the state does not allow, is refused
 *   by canTransition/assertTransition and by moveStatus before any UPDATE is sent;
 * - SM-CAS: moveStatus on a row that left the expected state fails with CONFLICT and writes no audit entry;
 * - SM-RULES: business rules written here by hand, independently of the machines' definitions;
 * - SM-DIRECT-WRITES: no new code writes a guarded status column directly, outside the state-machine layer.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as SMS from "../domain/statemachine";
import { actorsFor, assertTransition, canTransition, NOT_ENTERED, TransitionError, type Actor, type SM } from "../domain/statemachine";
import { moveStatus } from "../services/transitions";
import { directStatusWrites } from "../testkit/directWrites";

const ACTORS: Actor[] = ["buyer", "provider", "admin", "system"];
const machines = Object.entries(SMS).filter(([k, v]) => k.endsWith("_SM") && v && typeof v === "object") as Array<[string, SM<string>]>;
const states = (sm: SM<string>) => Object.keys(sm);

describe("SM-GUARD every move a machine forbids, and every allowed move by the wrong side, is refused without writing", () => {
  it("SM-GUARD canTransition and assertTransition refuse all unlisted moves and wrong sides", () => {
    let forbidden = 0, wrongSide = 0, allowed = 0;
    const leaks: string[] = [];
    for (const [name, sm] of machines) {
      for (const from of states(sm)) for (const to of states(sm)) {
        if (from === to) continue;
        const listed = sm[from].to.includes(to);
        for (const by of ACTORS) {
          const ok = canTransition(sm, from, to, by);
          const should = listed && (actorsFor(sm, from, to).includes(by) || by === "system");
          if (ok !== should) leaks.push(`${name} ${from}→${to} as ${by}: ${ok}`);
          if (!should) {
            expect(() => assertTransition(sm, from, to, by)).toThrow(TransitionError);
            if (listed) wrongSide++; else forbidden++;
          } else allowed++;
        }
      }
      // a state that is not in the machine at all is refused too
      expect(canTransition(sm, "not_a_state", states(sm)[0], "admin")).toBe(false);
    }
    expect(leaks).toEqual([]);
    expect(machines.length).toBeGreaterThanOrEqual(20);
    expect(forbidden + wrongSide).toBeGreaterThan(1000);
    expect(allowed).toBeGreaterThan(0);
  });

  it("SM-GUARD moveStatus refuses a forbidden move with BAD_REQUEST before any UPDATE", async () => {
    let updates = 0;
    const tx = { update: () => { updates++; return { set: () => ({ where: async () => [{ affectedRows: 1 }] }) }; }, insert: () => ({ values: async () => undefined }) };
    const table = { id: { name: "id" }, status: { name: "status" } } as never;
    for (const [name, sm] of machines) {
      const from = states(sm).find((f) => states(sm).some((t) => t !== f && !sm[f].to.includes(t)));
      if (!from) continue;
      const to = states(sm).find((t) => t !== from && !sm[from].to.includes(t))!;
      await expect(moveStatus(tx as never, { sm, table, entityType: name, id: "x", from, to, by: "admin" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(updates).toBe(0);
  });
});

describe("SM-CAS a move from a state the row has left fails with CONFLICT", () => {
  it("SM-CAS moveStatus with 0 matched rows → CONFLICT and no audit entry", async () => {
    let audits = 0;
    const tx = { update: () => ({ set: () => ({ where: async () => [{ affectedRows: 0 }] }) }), insert: () => { audits++; return { values: async () => undefined }; } };
    const table = { id: { name: "id" }, status: { name: "status" } } as never;
    await expect(moveStatus(tx as never, { sm: SMS.CONTRACT_SM, table, entityType: "contract", id: "x", from: "issued", to: "signed_buyer", by: "buyer" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(audits).toBe(0);
  });
});

/**
 * Business rules, written from what the platform promises its users (not from the machines). `known` would mark a rule the
 * machines break (a documented bug); MWV-B4 fixed the last ones, and the second test keeps the list empty.
 */
type Rule = { id: string; text: string; check: () => string[]; known?: string };
const m = SMS as unknown as Record<string, SM<string>>;
const movesFrom = (sm: string, from: string) => (m[sm][from]?.to ?? []);
const never = (sm: string, from: string, tos: string[]) => () => movesFrom(sm, from).filter((t) => tos.includes(t)).map((t) => `${sm} ${from}→${t}`);
const terminal = (sm: string, st: string) => () => movesFrom(sm, st).map((t) => `${sm} ${st}→${t}`);
const onlyTo = (sm: string, from: string, allowed: string[]) => () => movesFrom(sm, from).filter((t) => !allowed.includes(t)).map((t) => `${sm} ${from}→${t}`);
const onlyBy = (sm: string, from: string, to: string, by: Actor[]) => () => ACTORS.filter((a) => a !== "system" && !by.includes(a) && canTransition(m[sm], from, to, a)).map((a) => `${sm} ${from}→${to} as ${a}`);

const RULES: Rule[] = [
  { id: "R01", text: "a cancelled request never comes back", check: terminal("REQUEST_SM", "cancelled") },
  { id: "R02", text: "a completed request only goes to a dispute", check: onlyTo("REQUEST_SM", "completed", ["disputed"]) },
  // MWV-N5 (owner decision, 28 Dec 2026): a withdrawn offer may come back only as its provider's new draft
  { id: "R03", text: "a withdrawn offer comes back only as its provider's new draft", check: () => [...onlyTo("QUOTE_SM", "withdrawn", ["draft"])(), ...onlyBy("QUOTE_SM", "withdrawn", "draft", ["provider"])()] },
  // MWV-N5 applies to auctions too: a provider who withdrew may bid again while the auction runs (its offer is revised)
  { id: "R04", text: "a withdrawn auction offer comes back only as its provider's new bid", check: () => [...onlyTo("AUCTION_QUOTE_SM", "withdrawn", ["revised"])(), ...onlyBy("AUCTION_QUOTE_SM", "withdrawn", "revised", ["provider"])()] },
  { id: "R05", text: "an active contract never goes back to unsigned", check: never("CONTRACT_SM", "active", ["draft", "issued", "signed_buyer", "signed_provider"]) },
  { id: "R06", text: "a cancelled contract, project, invoice or award stage stays cancelled", check: () => [...terminal("CONTRACT_SM", "cancelled")(), ...terminal("PROJECT_SM", "cancelled")(), ...terminal("INVOICE_SM", "cancelled")(), ...terminal("PAYMENT_STAGE_SM", "cancelled")()] },
  { id: "R07", text: "a completed project only goes to a dispute", check: onlyTo("PROJECT_SM", "completed", ["disputed"]) },
  { id: "R08", text: "work does not start before both signatures (no awaiting_confirmation → in_progress)", check: never("PROJECT_SM", "awaiting_confirmation", ["in_progress", "awaiting_acceptance", "completed"]) },
  { id: "R09", text: "a confirmed payment is only ever refunded", check: onlyTo("PAYMENT_SM", "confirmed", ["refunded"]) },
  { id: "R10", text: "a decided dispute stays decided", check: () => ["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"].flatMap((st) => terminal("DISPUTE_SM", st)()) },
  { id: "R11", text: "only staff decide a dispute", check: () => ["open", "under_review", "awaiting_response", "escalated"].flatMap((f) => ["resolved_buyer", "resolved_provider", "resolved_split"].flatMap((t) => onlyBy("DISPUTE_SM", f, t, ["admin"])())) },
  { id: "R12", text: "a decided change order stays decided", check: () => ["approved", "rejected", "cancelled"].flatMap((st) => terminal("CHANGE_ORDER_SM", st)()) },
  { id: "R13", text: "a paid invoice never goes back to draft", check: never("INVOICE_SM", "paid", ["draft", "pending"]) },
  { id: "R14", text: "a paid invoice does not become overdue (overdue is about money not yet paid)", check: never("INVOICE_SM", "paid", ["overdue"]) },
  { id: "R15", text: "an accepted delivery is undone only by staff (a dispute), not by the buyer alone", check: onlyBy("DELIVERY_RECEIPT_SM", "accepted", "rejected", ["admin"]) },
  { id: "R16", text: "an accepted milestone is undone only by staff, not by the buyer alone", check: onlyBy("MILESTONE_SM", "accepted", "rejected", ["admin"]) },
  { id: "R17", text: "a decided approval stays decided", check: () => ["approved", "rejected", "cancelled"].flatMap((st) => terminal("APPROVAL_REQUEST_SM", st)()) },
  { id: "R18", text: "a processed or rejected refund stays so", check: () => ["processed", "rejected"].flatMap((st) => terminal("REFUND_SM", st)()) },
  { id: "R19", text: "a withdrawn or invalid bid stays so", check: () => ["withdrawn", "invalid"].flatMap((st) => terminal("BID_SM", st)()) },
  { id: "R20", text: "a provider never moves a request", check: () => states(m.REQUEST_SM).filter((f) => f !== "completed").flatMap((f) => movesFrom("REQUEST_SM", f).filter((t) => canTransition(m.REQUEST_SM, f, t, "provider")).map((t) => `REQUEST_SM ${f}→${t} as provider`)) },
  { id: "R21", text: "every state can be reached from the first state, and every dead end is a declared end", check: () => machines.flatMap(([name, sm]) => {
    const st = states(sm); const seen = new Set([st[0]]); const q = [st[0]];
    while (q.length) for (const t of sm[q.shift()!].to) if (!seen.has(t)) { seen.add(t); q.push(t); }
    return st.filter((x) => !seen.has(x) && !(NOT_ENTERED[name] ?? []).includes(x)).map((x) => `${name} ${x} unreachable`);
  }) },
  { id: "R22", text: "a deal one side signed can still end (the signed_buyer/signed_provider contract has a way to cancelled)", check: () => ["signed_buyer", "signed_provider"].flatMap((f) => {
    const sm = m.CONTRACT_SM; const seen = new Set([f]); const q = [f];
    while (q.length) for (const t of sm[q.shift()!].to) if (!seen.has(t)) { seen.add(t); q.push(t); }
    return seen.has("cancelled") ? [] : [`CONTRACT_SM ${f} cannot reach cancelled`];
  }) },
];

describe("SM-RULES business rules written independently of the machines", () => {
  it("SM-RULES every rule the platform keeps today holds", () => {
    const broken = RULES.filter((r) => !r.known).map((r) => ({ id: r.id, text: r.text, breaks: r.check() })).filter((r) => r.breaks.length);
    expect(broken).toEqual([]);
  });
  it("SM-RULES no rule is left marked as a known break (MWV-B4 fixed)", () => {
    expect(RULES.filter((r) => r.known).map((r) => r.id)).toEqual([]);
  });
});

/** files and lines that already wrote a guarded status column directly when MWV started (docs/review/mwv/direct-status-writes.json) */
const BASELINE = JSON.parse(readFileSync(join(__dirname, "../../docs/review/mwv/direct-status-writes.json"), "utf8")) as { tables: string[]; known: string[] };

describe("SM-DIRECT-WRITES no new direct status write outside the state-machine layer", () => {
  it("SM-DIRECT-WRITES the direct status writes are exactly the known ones (new ones fail; removed ones shrink the list)", () => {
    const now = directStatusWrites(join(__dirname, "../.."), BASELINE.tables);
    const added = now.filter((x) => !BASELINE.known.includes(x));
    expect(added).toEqual([]);
    const gone = BASELINE.known.filter((x) => !now.includes(x));
    expect(gone).toEqual([]); // a fixed write: remove it from direct-status-writes.json so the list only shrinks
  });
});
