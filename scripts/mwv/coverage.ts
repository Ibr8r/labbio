/**
 * MWV: real coverage, measured from what the test runs recorded (server/_core/testObserver.ts), against the inventory.
 *   pnpm exec tsx scripts/mwv/coverage.ts <run1.jsonl> [run2.jsonl …] [--out=docs/review/mwv/coverage.json]
 * Counted, per section:
 *   procedures  called at all · completed at least once · refused at least once (a negative test)
 *   id-taking   refused for a signed-in non-staff caller (FORBIDDEN / NOT_FOUND): someone else's id was tried
 *   staff-only  refused for a signed-in non-staff caller
 *   machines    allowed moves taken (ok) · forbidden moves attempted and refused · per machine
 * Nothing here is estimated: a move or a procedure is covered only if a test run did it.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Proc = { path: string; type: string; gate: string; idKeys: string[] };
type Machine = { name: string; table: string | null; states: string[]; allowed: Array<{ from: string; to: string; by: string[] }>; forbidden: Array<{ from: string; to: string }> };
type Ev = { k: "proc"; path: string; type: string; ok: boolean; code: string | null; signedIn: boolean; admin: boolean; test: string | null } | { k: "sm"; sm: string; from: string; to: string; by: string; ok: boolean; test: string | null };

const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "docs/review/mwv/coverage.json";
const files = args.filter((a) => !a.startsWith("--"));
const inv = JSON.parse(readFileSync("docs/review/mwv/inventory.json", "utf8")) as { procedures: Proc[]; stateMachines: Machine[] };

const evs: Ev[] = [];
for (const f of files) for (const line of readFileSync(f, "utf8").split("\n")) if (line.trim()) try { evs.push(JSON.parse(line)); } catch { /* partial line */ }

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 100);
const procEv = evs.filter((e): e is Extract<Ev, { k: "proc" }> => e.k === "proc");
const smEv = evs.filter((e): e is Extract<Ev, { k: "sm" }> => e.k === "sm");

const byPath = new Map<string, Array<Extract<Ev, { k: "proc" }>>>();
for (const e of procEv) (byPath.get(e.path) ?? byPath.set(e.path, []).get(e.path)!).push(e);
const procRows = inv.procedures.map((p) => {
  const es = byPath.get(p.path) ?? [];
  const tests = [...new Set(es.map((e) => e.test).filter(Boolean))] as string[];
  return {
    path: p.path, type: p.type, gate: p.gate, idKeys: p.idKeys,
    called: es.length > 0, ok: es.some((e) => e.ok), refused: es.some((e) => !e.ok),
    crossAccountRefused: es.some((e) => !e.ok && e.signedIn && !e.admin && (e.code === "FORBIDDEN" || e.code === "NOT_FOUND")),
    nonStaffRefused: es.some((e) => !e.ok && e.signedIn && !e.admin && e.code === "FORBIDDEN"),
    anonRefused: es.some((e) => !e.ok && !e.signedIn && e.code === "UNAUTHORIZED"),
    calls: es.length, tests: tests.slice(0, 8), testCount: tests.length,
  };
});
const section = (rows: typeof procRows) => ({
  total: rows.length,
  called: rows.filter((r) => r.called).length, calledPct: pct(rows.filter((r) => r.called).length, rows.length),
  completed: rows.filter((r) => r.ok).length, completedPct: pct(rows.filter((r) => r.ok).length, rows.length),
  negative: rows.filter((r) => r.refused).length, negativePct: pct(rows.filter((r) => r.refused).length, rows.length),
});
const routers = [...new Set(procRows.map((r) => r.path.split(".")[0]))].sort();
const perRouter = Object.fromEntries(routers.map((k) => [k, section(procRows.filter((r) => r.path.split(".")[0] === k))]));
const idTaking = procRows.filter((r) => r.idKeys.length && r.gate === "signed_in");
const staffOnly = procRows.filter((r) => r.gate === "staff");
const signedIn = procRows.filter((r) => r.gate !== "public");

// SM-* tests sweep the machines directly (unit level): they prove the rules, not that a service moves a record that
// way. Moves are reported twice: every run, and through the services only (integration scenarios, SM-* left out).
const unitSweep = (e: { test: string | null }) => /(^|> )SM-/.test(e.test ?? "");
const machinesOf = (events: typeof smEv) => inv.stateMachines.map((m) => {
  const es = events.filter((e) => e.sm === m.name);
  const took = (from: string, to: string) => es.some((e) => e.from === from && e.to === to && e.ok);
  const refusedMove = (from: string, to: string) => es.some((e) => e.from === from && e.to === to && !e.ok);
  const allowed = m.allowed.map((a) => ({ ...a, covered: took(a.from, a.to), refusedForWrongActor: refusedMove(a.from, a.to) }));
  const forbidden = m.forbidden.map((f) => ({ ...f, triedAndRefused: refusedMove(f.from, f.to) }));
  const statesSeen = new Set(es.filter((e) => e.ok).flatMap((e) => [e.from, e.to]));
  return {
    name: m.name, table: m.table,
    states: m.states.length, statesReached: m.states.filter((x) => statesSeen.has(x)).length,
    allowed: allowed.length, allowedCovered: allowed.filter((a) => a.covered).length, allowedPct: pct(allowed.filter((a) => a.covered).length, allowed.length),
    forbidden: forbidden.length, forbiddenTried: forbidden.filter((f) => f.triedAndRefused).length, forbiddenPct: pct(forbidden.filter((f) => f.triedAndRefused).length, forbidden.length),
    missingAllowed: allowed.filter((a) => !a.covered).map((a) => `${a.from}→${a.to}`),
  };
});
type MRow = ReturnType<typeof machinesOf>[number];
const totals = (ms: MRow[]) => {
  const sum = (k: "allowed" | "allowedCovered" | "forbidden" | "forbiddenTried" | "states" | "statesReached") => ms.reduce((n, m) => n + m[k], 0);
  return {
    states: sum("states"), statesReached: sum("statesReached"), statesPct: pct(sum("statesReached"), sum("states")),
    allowed: sum("allowed"), allowedCovered: sum("allowedCovered"), allowedPct: pct(sum("allowedCovered"), sum("allowed")),
    forbidden: sum("forbidden"), forbiddenTried: sum("forbiddenTried"), forbiddenPct: pct(sum("forbiddenTried"), sum("forbidden")),
  };
};
const machines = machinesOf(smEv);
const serviceMachines = machinesOf(smEv.filter((e) => !unitSweep(e)));

const report = {
  runs: files.length, events: evs.length,
  procedures: { ...section(procRows), perRouter },
  security: {
    idTaking: { total: idTaking.length, crossAccountRefused: idTaking.filter((r) => r.crossAccountRefused).length, pct: pct(idTaking.filter((r) => r.crossAccountRefused).length, idTaking.length), untested: idTaking.filter((r) => !r.crossAccountRefused).map((r) => r.path) },
    staffOnly: { total: staffOnly.length, nonStaffRefused: staffOnly.filter((r) => r.nonStaffRefused).length, pct: pct(staffOnly.filter((r) => r.nonStaffRefused).length, staffOnly.length), untested: staffOnly.filter((r) => !r.nonStaffRefused).map((r) => r.path) },
    signedIn: { total: signedIn.length, anonRefused: signedIn.filter((r) => r.anonRefused).length, pct: pct(signedIn.filter((r) => r.anonRefused).length, signedIn.length) },
  },
  stateMachines: { ...totals(machines), machines, throughServices: { ...totals(serviceMachines), machines: serviceMachines } },
  procedureRows: procRows,
};
writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
console.log(JSON.stringify({
  procedures: section(procRows), idTaking: report.security.idTaking.pct, staffOnly: report.security.staffOnly.pct, anon: report.security.signedIn.pct,
  sm: { states: report.stateMachines.statesPct, allowed: report.stateMachines.allowedPct, forbidden: report.stateMachines.forbiddenPct },
  smThroughServices: { states: report.stateMachines.throughServices.statesPct, allowed: report.stateMachines.throughServices.allowedPct, forbidden: report.stateMachines.throughServices.forbiddenPct },
}));
