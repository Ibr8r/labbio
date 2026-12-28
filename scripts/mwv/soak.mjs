// Phase 4: continuous-run test. Keeps a steady load of many signed-in accounts on a local server for HOURS (default 24)
// and writes one reading a minute: requests, failures, response times, the server's memory and CPU, database connections.
// It survives interruptions: the plan and every reading are on disk, and a new start resumes the same run
// (the gaps are counted and reported, never hidden).
//
// Run: local server built and started on an isolated labbio_(mwv|it|ui)* database seeded with the demo data, e.g.
//   NODE_ENV=demo APP_ENV=development LABBIO_ENABLE_DEMO_LOGIN=true PORT=3120 … node dist/index.js
// then
//   BASE=http://localhost:3120 DATABASE_URL=… OUT=… SERVER_PID=<pid of node dist/index.js> HOURS=24 node scripts/mwv/soak.mjs
//   node scripts/mwv/soak.mjs --report OUT=…        summary of the readings so far
//
// Load: every account of the demo data is a virtual person who opens a page about every PAGE_EVERY_S seconds
// (default 30), PEOPLE_PER_ACCOUNT (default 3) at once per account, as if in several tabs: the page itself, then the same API reads a browser sends for it (recorded once with a real browser at
// the start), and about one visit in 20 also makes a small change (marks notifications read).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(path.join(import.meta.dirname, "../../package.json"));

const arg = (k) => process.argv.find((a) => a.startsWith(`${k}=`))?.split("=").slice(1).join("=");
const OUT = arg("OUT") || process.env.OUT;
if (!OUT) throw new Error("OUT is required");
fs.mkdirSync(OUT, { recursive: true });
const SAMPLES = path.join(OUT, "samples.jsonl"), PLAN = path.join(OUT, "plan.json"), URLS = path.join(OUT, "urls.json");

/* ------------------------------------------------------------------ report */
function report() {
  const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
  const rows = fs.existsSync(SAMPLES) ? fs.readFileSync(SAMPLES, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const covered = rows.length; // one reading a minute
  const startedAt = Date.parse(plan.startedAt), endsAt = Date.parse(plan.endsAt);
  const span = Math.min(Date.now(), endsAt) - startedAt;
  const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const max = (k) => rows.reduce((a, r) => Math.max(a, r[k] ?? 0), 0);
  const rss = rows.map((r) => r.rssMB).filter((v) => v != null);
  const firstHour = rss.slice(0, 60), lastHour = rss.slice(-60);
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const p95s = rows.map((r) => r.p95ms).filter((v) => v != null).sort((a, b) => a - b);
  const out = {
    plannedHours: plan.hours, people: plan.people, startedAt: plan.startedAt, endsAt: plan.endsAt,
    minutesElapsed: Math.round(span / 60000), minutesMeasured: covered, gapsMinutes: Math.max(0, Math.round(span / 60000) - covered),
    restarts: plan.restarts ?? 0, serverRestarts: plan.serverRestarts ?? 0,
    requests: sum("requests"), failed: sum("failed"), server5xx: sum("s5xx"), refused429: sum("s429"),
    failureRate: sum("requests") ? +(100 * sum("failed") / sum("requests")).toFixed(3) : 0,
    p95msMedianOfMinutes: p95s.length ? p95s[Math.floor(p95s.length / 2)] : null, p95msWorstMinute: max("p95ms"), maxMs: max("maxms"),
    rssMB: { firstHourAvg: avg(firstHour), lastHourAvg: avg(lastHour), max: rss.length ? Math.max(...rss) : null },
    cpuPctMax: max("cpuPct"), dbConnectionsMax: max("dbConn"),
    lastReading: rows.at(-1) ?? null,
  };
  return out;
}
if (process.argv.includes("--report")) { console.log(JSON.stringify(report(), null, 1)); process.exit(0); }

/* -------------------------------------------------------------------- run */
const BASE = process.env.BASE || "http://localhost:3120", DBURL = process.env.DATABASE_URL;
if (!DBURL || !/\/labbio_(mwv|it|ui)[a-z0-9_]*$/.test(DBURL)) throw new Error("isolated labbio_(mwv|it|ui)* databases only");
const HOURS = Number(process.env.HOURS || 24), PAGE_EVERY_S = Number(process.env.PAGE_EVERY_S || 30), PER_ACCOUNT = Number(process.env.PEOPLE_PER_ACCOUNT || 3);
const mysql = require("mysql2/promise");
const sql = await mysql.createConnection(DBURL);
const plan = fs.existsSync(PLAN) ? JSON.parse(fs.readFileSync(PLAN, "utf8")) : { hours: HOURS, startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + HOURS * 3_600_000).toISOString(), restarts: -1, serverRestarts: 0 };
plan.restarts = (plan.restarts ?? -1) + 1;
fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1));
const endsAt = Date.parse(plan.endsAt);
if (Date.now() >= endsAt) { console.log("[soak] the planned run is over"); console.log(JSON.stringify(report(), null, 1)); process.exit(0); }

const accounts = (await sql.query("SELECT u.email, u.role FROM users u WHERE u.loginMethod='demo' AND u.status='active' ORDER BY u.id"))[0];
if (accounts.length < 5) throw new Error("demo accounts missing: run the demo seed first");

// the API reads a real browser sends for each account's main pages (recorded once, then reused on resume)
const PAGES = { user: ["/app", "/app/requests", "/app/transactions", "/app/pending", "/app/notifications"], provider: ["/provider", "/provider/opportunities", "/provider/quotes", "/provider/transactions"], admin: ["/admin", "/admin/users", "/admin/requests"] };
if (!fs.existsSync(URLS)) {
  const { chromium } = require("playwright");
  const b = await chromium.launch();
  const rec = {};
  const sample = { user: "maryam.buyer@demo.labbio.test", provider: accounts.find((a) => /^owner\./.test(a.email))?.email, admin: accounts.find((a) => a.role === "admin")?.email };
  for (const [kind, email] of Object.entries(sample)) {
    if (!email) continue;
    const ctx = await b.newContext({ baseURL: BASE });
    const p = await ctx.newPage();
    await p.goto("/dev/demo");
    await p.evaluate(async (e) => fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) }), email);
    for (const page of PAGES[kind]) {
      const seen = new Set();
      const on = (r) => { const u = r.url(); if (u.includes("/api/trpc/") && r.method() === "GET") seen.add(u.replace(BASE, "")); };
      p.on("request", on);
      await p.goto(page, { waitUntil: "networkidle" }).catch(() => {});
      await p.waitForTimeout(500);
      p.off("request", on);
      rec[page] = [...seen];
    }
    await ctx.close();
  }
  await b.close();
  fs.writeFileSync(URLS, JSON.stringify(rec, null, 1));
}
const recorded = JSON.parse(fs.readFileSync(URLS, "utf8"));

/* virtual people */
async function signIn(email) {
  const r = await fetch(`${BASE}/api/dev/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  if (!r.ok) throw new Error(`sign-in ${r.status}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
let win = { requests: 0, failed: 0, s5xx: 0, s429: 0, times: [] , fails: {} };
async function hit(url, cookie, init = {}) {
  const t0 = performance.now();
  try {
    const r = await fetch(BASE + url, { ...init, headers: { ...(init.headers || {}), cookie }, signal: AbortSignal.timeout(30_000) });
    await r.arrayBuffer();
    win.times.push(performance.now() - t0);
    win.requests++;
    if (r.status === 429) win.s429++;
    if (r.status >= 500) win.s5xx++;
    if (!r.ok) { win.failed++; const k = `${r.status} ${url.split("?")[0].slice(0, 80)}`; win.fails[k] = (win.fails[k] || 0) + 1; }
    return r.status;
  } catch (e) {
    win.requests++; win.failed++;
    const k = `ERR ${e.name} ${url.split("?")[0].slice(0, 60)}`; win.fails[k] = (win.fails[k] || 0) + 1;
    return 0;
  }
}
const kindOf = (a) => (a.role === "admin" ? "admin" : /^owner\./.test(a.email) ? "provider" : "user");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stopping = false;
async function person(a, i) {
  await sleep((i * 997) % (PAGE_EVERY_S * 1000)); // spread the start
  let cookie = null;
  while (!stopping && Date.now() < endsAt) {
    try {
      if (!cookie) cookie = await signIn(a.email);
      const kind = kindOf(a);
      const pages = PAGES[kind];
      const page = pages[Math.floor(Math.random() * pages.length)];
      const st = await hit(page, cookie);
      for (const u of recorded[page] ?? []) {
        const s = await hit(u, cookie);
        if (s === 401) cookie = null;
      }
      if (st === 0) cookie = null;
      if (Math.random() < 0.05) await hit("/api/trpc/notification.markAllRead", cookie, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: {} }) });
    } catch { cookie = null; }
    await sleep(PAGE_EVERY_S * 1000 * (0.7 + Math.random() * 0.6));
  }
}

/* one reading a minute */
const pidFile = process.env.SERVER_PID_FILE;
const serverPid = () => Number(process.env.SERVER_PID || (pidFile && fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8").trim() : 0));
let lastCpu = null, lastPid = plan.serverPid ?? serverPid();
function procStats(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const rssMB = Math.round(Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024);
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
    const ticks = Number(stat[11]) + Number(stat[12]); // utime + stime
    const now = Date.now();
    let cpuPct = null;
    if (lastCpu && lastCpu.pid === pid) cpuPct = +((100 * (ticks - lastCpu.ticks) / 100) / ((now - lastCpu.at) / 1000)).toFixed(1);
    lastCpu = { pid, ticks, at: now };
    return { rssMB, cpuPct };
  } catch { return { rssMB: null, cpuPct: null }; }
}
async function reading() {
  const w = win; win = { requests: 0, failed: 0, s5xx: 0, s429: 0, times: [], fails: {} };
  const t = w.times.sort((a, b) => a - b);
  const q = (p) => (t.length ? Math.round(t[Math.min(t.length - 1, Math.floor(p * t.length))]) : null);
  const pid = serverPid();
  if (pid && pid !== lastPid) { plan.serverRestarts = (plan.serverRestarts ?? 0) + 1; lastPid = pid; }
  // remembered on disk, so a server restart is counted even when this run restarted with it
  if (pid && plan.serverPid !== pid) { plan.serverPid = pid; fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1)); }
  const ps = pid ? procStats(pid) : { rssMB: null, cpuPct: null };
  let dbConn = null, health = null;
  try { dbConn = Number((await sql.query("SHOW STATUS LIKE 'Threads_connected'"))[0][0].Value); } catch { /* recorded as null */ }
  try { const h = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(10_000) }); health = h.status; } catch { health = 0; }
  const row = { at: new Date().toISOString(), requests: w.requests, failed: w.failed, s5xx: w.s5xx, s429: w.s429, p50ms: q(0.5), p95ms: q(0.95), maxms: t.length ? Math.round(t.at(-1)) : null, ...ps, dbConn, health, fails: Object.keys(w.fails).length ? w.fails : undefined };
  fs.appendFileSync(SAMPLES, JSON.stringify(row) + "\n");
}

const people = accounts.flatMap((a) => Array.from({ length: PER_ACCOUNT }, () => a));
plan.people = people.length; fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1));
console.log(`[soak] ${people.length} people (${accounts.length} accounts × ${PER_ACCOUNT}), a page every ~${PAGE_EVERY_S}s each, until ${plan.endsAt} (start #${plan.restarts + 1})`);
const timer = setInterval(() => { reading().catch((e) => console.error("[soak] reading failed", e.message)); }, 60_000);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopping = true; });
await Promise.all(people.map((a, i) => person(a, i)));
clearInterval(timer);
await reading();
await sql.end();
console.log(JSON.stringify(report(), null, 1));
