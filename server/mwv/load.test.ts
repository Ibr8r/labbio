/**
 * MWV — PERF-LOAD: real transactions through the API at volume, on an ISOLATED database only.
 * One cycle = request.publish → 2 × (quote.saveDraft + quote.submit) → request.get → award.accept → transaction.list
 * (buyer) → notification.list (provider): 9 API operations, every one a real procedure with its permission, status and
 * money logic. MWV_LOAD_N is the number of operations (1000, 10000, 100000); MWV_LOAD_C the concurrency.
 * Measures: per-procedure p50/p95/p99/max, throughput, error rate by code, Node RSS/heap peak, Node CPU, MySQL CPU,
 * and the time of the buyer's list at the start and at the end (does it slow down as the tables grow).
 * Afterwards every integrity rule runs over the whole database. Skipped unless MWV_LOAD_N is set; not part of CI.
 * MWV_LOAD_MAX_S caps the write run: when the cap stops it first, the result says how many operations it reached and
 * the case fails (a tier is never claimed without its operations).
 * MWV_LOAD_MODE=read (PERF-READ): N read operations of the largest buyer and provider accounts on a volume database
 * that is already there (labbio_perf*, labbio_rehearsal_perf*), at concurrency C; it writes nothing and seeds nothing.
 * Results: MWV_LOAD_OUT (JSON), and the case result in MWV_RESULTS_FILE like every MWV case.
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect } from "vitest";
import { checkInvariants } from "../testkit/invariants";
import { caller, db, mwvIt, openDb, quoteFor, reqInput, reqItems, setupWorld, suite, type Caller, type Prov, type World } from "../testkit/harness";

const N = Number(process.env.MWV_LOAD_N ?? 0);
const C = Number(process.env.MWV_LOAD_C ?? 16);
const OPS_PER_CYCLE = 9;
const MODE = process.env.MWV_LOAD_MODE === "read" ? "read" : "write";
const MAX_S = Number(process.env.MWV_LOAD_MAX_S ?? 0);
const run = N > 0 && MODE === "write" ? suite : describe.skip;
const runRead = N > 0 && MODE === "read" ? suite : describe.skip;

const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 10) / 10; };
const mysqlPid = () => { try { return Number(execSync("pgrep -x mysqld").toString().trim()) || 0; } catch { return 0; } };
const procTicks = (pid: number) => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" "); return Number(f[11]) + Number(f[12]); } catch { return NaN; } };

let w: World;
beforeAll(async () => {
  if (!(N > 0 && process.env.LABBIO_INTEGRATION === "1")) return;
  if (MODE === "write") w = await setupWorld(); else await openDb();
}, 600_000);

run("MWV load", () => {
  mwvIt("PERF-LOAD", async ({ actual }) => {
    if (!/labbio_(perf|it|mwv)[a-z0-9_]*$/i.test(process.env.DATABASE_URL ?? "")) throw new Error("PERF-LOAD runs only on an isolated labbio_perf*/labbio_it*/labbio_mwv* database");
    const cycles = Math.ceil(N / OPS_PER_CYCLE);
    // pools sized to the platform's own per-user limits (request.publish 20 an hour per buyer, quote saves 90 a minute
    // per provider, award.accept 30 a minute): a refusal by those limits is the platform protecting itself, not load
    const nBuyers = Math.max(20, Math.ceil(cycles / 18)), nProv = 60;
    const buyers: Array<{ c: Caller }> = []; for (let i = 0; i < nBuyers; i++) buyers.push(await w.buyer(`load-${i}`));
    const provs: Prov[] = []; for (let i = 0; i < nProv; i++) provs.push(await w.provider(`load-${i}`, "ac"));

    const lat: Record<string, number[]> = {}; const errors: Record<string, number> = {}; const samples: string[] = []; let ops = 0, failedCycles = 0;
    const time = async <T>(name: string, f: () => Promise<T>) => {
      const t = performance.now();
      try { const r = await f(); (lat[name] ??= []).push(performance.now() - t); ops++; return r; }
      catch (e) { (lat[name] ??= []).push(performance.now() - t); ops++; const k = `${name}:${(e as { code?: string }).code ?? "ERR"}`; errors[k] = (errors[k] ?? 0) + 1; if (errors[k] <= 3) samples.push(`${k}: ${(e as Error).message.slice(0, 300)} | ${String((e as { cause?: { message?: string } }).cause?.message ?? "").slice(0, 300)}`); throw e; }
    };
    const listOnce = async (c: Caller) => { const t = performance.now(); await c.transaction.list({ account: "buyer", tab: "all", page: 1, pageSize: 20 } as never); return Math.round(performance.now() - t); };
    const listStart = await listOnce(buyers[0].c);

    let peakRss = 0, peakHeap = 0; const iv = setInterval(() => { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }, 50);
    const myPid = mysqlPid(), my0 = procTicks(myPid), cpu0 = process.cpuUsage(), t0 = performance.now();
    let next = 0, capped = false;
    const worker = async () => {
      for (;;) {
        const k = next++; if (k >= cycles) return;
        if (MAX_S && performance.now() - t0 > MAX_S * 1000) { capped = true; return; }
        const b = buyers[k % nBuyers].c, p1 = provs[k % nProv], p2 = provs[(k + 1) % nProv];
        try {
          const r = (await time("request.publish", () => b.request.publish(reqInput(w.cat.ac, { title: `MWV load ${k}` })))) as { id: string };
          const items = await reqItems(r.id);
          const lines = (price: string) => items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: price, requestItemId: it.id }));
          // quoteFor = quote.saveDraft + quote.submit; time both as one pair and count two operations
          const q1 = await time("quote.saveDraft+submit", () => quoteFor(p1.c, r.id, lines("410"))); ops++;
          await time("quote.saveDraft+submit", () => quoteFor(p2.c, r.id, lines("395"))); ops++;
          await time("request.get", () => b.request.get({ id: r.id }));
          await time("award.accept", () => b.award.accept({ quotationId: q1, confirm: true }));
          await time("transaction.list", () => b.transaction.list({ account: "buyer", tab: "all", page: 1, pageSize: 20 } as never));
          await time("notification.list", () => p1.c.notification.list({ page: 1, pageSize: 30, scopes: ["provider"] }));
        } catch { failedCycles++; }
      }
    };
    await Promise.all(Array.from({ length: C }, worker));
    const wallMs = performance.now() - t0; clearInterval(iv);
    const cpu = process.cpuUsage(cpu0), my1 = procTicks(myPid);
    const listEnd = await listOnce(buyers[0].c);

    const [[vol]] = (await db().execute(sql`SELECT (SELECT COUNT(*) FROM service_requests) req, (SELECT COUNT(*) FROM quotations) q, (SELECT COUNT(*) FROM awards) aw, (SELECT COUNT(*) FROM contracts) ct, (SELECT COUNT(*) FROM projects) pj, (SELECT COUNT(*) FROM notifications) nt, (SELECT COUNT(*) FROM audit_logs) al`)) as unknown as [[Record<string, number>]];
    const tInv = performance.now(); const breaches = await checkInvariants(); const invMs = Math.round(performance.now() - tInv);
    const errCount = Object.values(errors).reduce((a, b) => a + b, 0);
    const result = {
      N, C, cycles, capped, reached: !capped && ops >= N, maxS: MAX_S || null, buyers: nBuyers, providers: nProv, ops, wallS: Math.round(wallMs / 100) / 10, opsPerS: Math.round(ops / (wallMs / 1000)),
      errorRatePct: Math.round((errCount / Math.max(1, ops)) * 10000) / 100, errors, errorSamples: samples, failedCycles,
      latencyMs: Object.fromEntries(Object.entries(lat).map(([k, xs]) => [k, { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: pct(xs, 100) }])),
      node: { rssPeakMB: Math.round(peakRss / 1048576), heapPeakMB: Math.round(peakHeap / 1048576), cpuUserS: Math.round(cpu.user / 1e5) / 10, cpuSysS: Math.round(cpu.system / 1e5) / 10, cpuPctOfOneCore: Math.round(((cpu.user + cpu.system) / 1000 / wallMs) * 100) },
      mysql: { cpuS: Number.isFinite(my1 - my0) ? Math.round((my1 - my0) / 10) / 10 : null, cpuPctOfOneCore: Number.isFinite(my1 - my0) ? Math.round(((my1 - my0) * 10 / wallMs) * 100) : null },
      buyerListMs: { start: listStart, end: listEnd }, volumeAfter: vol, invariants: { breaches: breaches.length, ms: invMs, sample: breaches.slice(0, 3) },
    };
    if (process.env.MWV_LOAD_OUT) writeFileSync(process.env.MWV_LOAD_OUT, JSON.stringify(result, null, 2));
    const l = result.latencyMs;
    actual(`${ops} operations (${cycles} cycles) at concurrency ${C} in ${result.wallS} s = ${result.opsPerS} ops/s; errors ${errCount} (${result.errorRatePct}%), failed cycles ${failedCycles}; publish p95 ${l["request.publish"]?.p95} ms, award p95 ${l["award.accept"]?.p95} ms, list p95 ${l["transaction.list"]?.p95} ms; Node RSS peak ${result.node.rssPeakMB} MB, CPU ${result.node.cpuPctOfOneCore}% of a core, MySQL CPU ${result.mysql.cpuPctOfOneCore}%; buyer list ${listStart}→${listEnd} ms; invariants breaches ${breaches.length}`);
    expect(capped, `stopped by MWV_LOAD_MAX_S after ${ops} of ${N} operations`).toBe(false);
    expect(errCount, JSON.stringify(errors)).toBe(0);
    expect(breaches).toEqual([]);
  }, 4 * 3600_000);
});

runRead("MWV read load at volume", () => {
  mwvIt("PERF-READ", async ({ actual }) => {
    if (!/labbio_(perf|rehearsal_perf)[a-z0-9_]*$/i.test(process.env.DATABASE_URL ?? "")) throw new Error("PERF-READ runs only on an isolated labbio_perf*/labbio_rehearsal_perf* volume database");
    const [[vol]] = (await db().execute(sql`SELECT (SELECT COUNT(*) FROM service_requests) req, (SELECT COUNT(*) FROM quotations) q, (SELECT COUNT(*) FROM projects) pj, (SELECT COUNT(*) FROM invoices) inv, (SELECT COUNT(*) FROM notifications) nt`)) as unknown as [[Record<string, number>]];
    // the largest accounts: the buyer with the most requests, the provider with the most projects
    const [[bRow]] = (await db().execute(sql`SELECT buyerUserId id, COUNT(*) n FROM service_requests GROUP BY buyerUserId ORDER BY n DESC LIMIT 1`)) as unknown as [[{ id: number; n: number }]];
    const [[pRow]] = (await db().execute(sql`SELECT providerUserId id, COUNT(*) n FROM projects GROUP BY providerUserId ORDER BY n DESC LIMIT 1`)) as unknown as [[{ id: number; n: number }]];
    const [[bu]] = (await db().execute(sql`SELECT * FROM users WHERE id = ${bRow.id}`)) as unknown as [[Record<string, unknown>]];
    const [[pu]] = (await db().execute(sql`SELECT * FROM users WHERE id = ${pRow.id}`)) as unknown as [[Record<string, unknown>]];
    const b = caller(bu as never), p = caller(pu as never);
    const [reqIds] = (await db().execute(sql`SELECT id FROM service_requests WHERE buyerUserId = ${bRow.id} ORDER BY createdAt DESC LIMIT 500`)) as unknown as [Array<{ id: string }>];
    const [projIds] = (await db().execute(sql`SELECT id FROM projects WHERE providerUserId = ${pRow.id} ORDER BY createdAt DESC LIMIT 500`)) as unknown as [Array<{ id: string }>];
    const ops: Array<[string, () => Promise<unknown>]> = [
      ["buyer transaction.list all p1", () => b.transaction.list({ account: "buyer", tab: "all", page: 1, pageSize: 20 } as never)],
      ["buyer transaction.list active p3", () => b.transaction.list({ account: "buyer", tab: "active", page: 3, pageSize: 20 } as never)],
      ["buyer transaction.list closed p1", () => b.transaction.list({ account: "buyer", tab: "closed", page: 1, pageSize: 20 } as never)],
      ["buyer pending.list", () => b.pending.list()],
      ["buyer notification.list", () => b.notification.list({ page: 1, pageSize: 30, scopes: ["buyer"] })],
      ["buyer request.get", () => b.request.get({ id: reqIds[Math.floor(Math.random() * reqIds.length)].id })],
      ["provider transaction.list all p1", () => p.transaction.list({ account: "provider", tab: "all", page: 1, pageSize: 20 } as never)],
      ["provider pending.list", () => p.pending.list()],
      ["provider project.get", () => p.project.get({ id: projIds[Math.floor(Math.random() * projIds.length)].id })],
    ];
    const lat: Record<string, number[]> = {}; const errors: Record<string, number> = {}; const samples: string[] = [];
    let peakRss = 0; const iv = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 50);
    const myPid = mysqlPid(), my0 = procTicks(myPid), cpu0 = process.cpuUsage(), t0 = performance.now();
    let next = 0, done = 0, capped = false;
    await Promise.all(Array.from({ length: C }, async () => {
      for (;;) {
        const k = next++; if (k >= N) return;
        if (MAX_S && performance.now() - t0 > MAX_S * 1000) { capped = true; return; }
        const [name, f] = ops[k % ops.length];
        const t = performance.now();
        try { await f(); } catch (e) { const key = `${name}:${(e as { code?: string }).code ?? "ERR"}`; errors[key] = (errors[key] ?? 0) + 1; if (errors[key] <= 2) samples.push(`${key}: ${(e as Error).message.slice(0, 200)}`); }
        (lat[name] ??= []).push(performance.now() - t); done++;
      }
    }));
    const wallMs = performance.now() - t0; clearInterval(iv);
    const cpu = process.cpuUsage(cpu0), my1 = procTicks(myPid);
    const errCount = Object.values(errors).reduce((a, x) => a + x, 0);
    const result = {
      mode: "read", N, C, ops: done, capped, reached: !capped && done >= N, maxS: MAX_S || null, wallS: Math.round(wallMs / 100) / 10, opsPerS: Math.round(done / (wallMs / 1000)), errorRatePct: Math.round((errCount / Math.max(1, done)) * 10000) / 100, errors, errorSamples: samples,
      accounts: { buyerRequests: Number(bRow.n), providerProjects: Number(pRow.n) }, volume: vol,
      latencyMs: Object.fromEntries(Object.entries(lat).map(([k, xs]) => [k, { n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: pct(xs, 100) }])),
      node: { rssPeakMB: Math.round(peakRss / 1048576), cpuPctOfOneCore: Math.round(((cpu.user + cpu.system) / 1000 / wallMs) * 100) },
      mysql: { cpuPctOfOneCore: Number.isFinite(my1 - my0) ? Math.round(((my1 - my0) * 10 / wallMs) * 100) : null },
    };
    if (process.env.MWV_LOAD_OUT) writeFileSync(process.env.MWV_LOAD_OUT, JSON.stringify(result, null, 2));
    const worst = Object.entries(result.latencyMs).sort((x, y) => y[1].p95 - x[1].p95)[0];
    actual(`${capped ? `STOPPED by the ${MAX_S} s cap: ` : ""}${done} of ${N} reads at concurrency ${C} on ${vol.req} requests (buyer with ${bRow.n} requests, provider with ${pRow.n} projects) in ${result.wallS} s = ${result.opsPerS} reads/s; errors ${errCount}; slowest p95 ${worst[0]} ${worst[1].p95} ms; Node RSS ${result.node.rssPeakMB} MB, CPU ${result.node.cpuPctOfOneCore}%, MySQL ${result.mysql.cpuPctOfOneCore}%`);
    expect(capped, `stopped by MWV_LOAD_MAX_S after ${done} of ${N} reads`).toBe(false);
    expect(errCount, JSON.stringify(errors)).toBe(0);
  }, 4 * 3600_000);
});
