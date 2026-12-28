// MWV BR-LARGE: the pages of the largest accounts, in a real browser, on a large isolated database.
//   The database is a local rehearsal copy at volume (labbio_rehearsal_perf* / labbio_perf*), never the demo or production.
//   Signing in writes a session row; nothing else is written (the server runs with DISABLE_WORKERS=1).
//   BASE=http://localhost:3101 DATABASE_URL=… OUT=/some/dir node scripts/mwv/browser-large.mjs
//   Budget: a page is "usable" when its content is shown within BUDGET_MS (default 10 s) with no 5xx and no page error.
import { mkdirSync, appendFileSync } from "node:fs";
import mysql from "mysql2/promise";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const BASE = process.env.BASE ?? "http://localhost:3101";
const DBURL = process.env.DATABASE_URL ?? "";
const OUT = process.env.OUT ?? "/tmp/mwv-browser-large";
const BUDGET = Number(process.env.BUDGET_MS ?? 10_000);
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("local servers only: " + BASE);
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\/labbio_(rehearsal_perf|perf)[a-z0-9_]*$/.test(DBURL)) throw new Error("DATABASE_URL must be a local labbio_rehearsal_perf*/labbio_perf* database");
mkdirSync(`${OUT}/shots`, { recursive: true });
const RESULTS = process.env.MWV_RESULTS_FILE ?? `${OUT}/results-browser-large.jsonl`;
const record = (id, ok, actual) => { appendFileSync(RESULTS, JSON.stringify({ id, ok, actual }) + "\n"); console.log(ok ? "PASS" : "FAIL", id, actual); };

const conn = await mysql.createConnection(DBURL);
const one = async (q, p = []) => (await conn.query(q, p))[0][0];
// the largest buyer (by requests) and the largest provider owner (by projects)
const buyer = await one("SELECT u.email, COUNT(*) n FROM service_requests r JOIN users u ON u.id=r.buyerUserId WHERE u.loginMethod='demo' GROUP BY u.id ORDER BY n DESC LIMIT 1");
const provider = await one("SELECT u.email, COUNT(*) n FROM projects p JOIN users u ON u.id=p.providerUserId WHERE u.loginMethod='demo' GROUP BY u.id ORDER BY n DESC LIMIT 1");
const lastReq = await one("SELECT r.id FROM service_requests r JOIN users u ON u.id=r.buyerUserId WHERE u.email=? ORDER BY r.createdAt DESC LIMIT 1", [buyer.email]);
const lastProj = await one("SELECT p.id FROM projects p JOIN users u ON u.id=p.providerUserId WHERE u.email=? ORDER BY p.createdAt DESC LIMIT 1", [provider.email]);
const notes = await one("SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id=n.userId WHERE u.email=?", [buyer.email]);

const b = await chromium.launch();
async function session(email, device) {
  const ctx = await b.newContext({ baseURL: BASE, ...(device ?? { viewport: { width: 1366, height: 900 } }) });
  await ctx.addInitScript(() => { localStorage.setItem("labbio-locale", "ar"); localStorage.setItem("labbio-theme", "light"); });
  const p = await ctx.newPage();
  p.errs = [];
  p.on("pageerror", (e) => p.errs.push("pageerror " + e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) p.errs.push(`${r.status()} ${r.url().replace(BASE, "").slice(0, 90)}`); });
  await p.goto("/dev/demo", { waitUntil: "domcontentloaded" });
  const ok = await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email);
  if (!ok) throw new Error("demo sign-in failed for " + email);
  return p;
}
/** time until the page's own content is shown: the network is quiet and no loading skeleton is left */
async function visit(p, url, shot) {
  const t0 = Date.now();
  const before = p.errs.length;
  let timedOut = false;
  await p.goto(url, { waitUntil: "networkidle", timeout: 60_000 }).catch(() => { timedOut = true; });
  await p.waitForFunction(() => !document.querySelector("[data-skeleton], .animate-pulse"), null, { timeout: Math.max(1000, 60_000 - (Date.now() - t0)) }).catch(() => { timedOut = true; });
  const ms = Date.now() - t0;
  const sideways = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2).catch(() => false);
  await p.screenshot({ path: `${OUT}/shots/${shot}.png` }).catch(() => {});
  return { url, ms, timedOut, sideways, errs: p.errs.slice(before) };
}

const rows = [];
for (const [label, device] of [["desktop", null], ["mobile", devices["iPhone 13"]]]) {
  const pb = await session(buyer.email, device);
  for (const u of ["/app", "/app/transactions", "/app/pending", "/app/notifications", `/app/requests/${lastReq.id}`]) rows.push({ who: "buyer", device: label, ...(await visit(pb, u, `buyer-${label}-${u.split("/").slice(2, 3).join("") || "home"}`)) });
  await pb.context().close();
  const pp = await session(provider.email, device);
  for (const u of ["/provider", "/provider/opportunities", "/provider/transactions", "/provider/quotes", `/provider/projects/${lastProj.id}`]) rows.push({ who: "provider", device: label, ...(await visit(pp, u, `provider-${label}-${u.split("/").slice(2, 3).join("") || "home"}`)) });
  await pp.context().close();
}
await b.close();
await conn.end();

const slow = rows.filter((r) => r.ms > BUDGET || r.timedOut);
const bad = rows.filter((r) => r.errs.length || r.sideways);
for (const r of rows) console.log(`${r.who} ${r.device} ${r.url.replace(/[0-9A-Z]{20,}/, ":id")} ${r.ms} ms${r.timedOut ? " (not settled in 60 s)" : ""}${r.errs.length ? " " + r.errs.join("; ") : ""}${r.sideways ? " SIDEWAYS" : ""}`);
const fmt = (r) => `${r.who}/${r.device} ${r.url.replace(/[0-9A-Z]{20,}/, ":id")} ${(r.ms / 1000).toFixed(1)} s${r.timedOut ? "+" : ""}`;
record("BR-LARGE", slow.length === 0 && bad.length === 0,
  `largest buyer ${buyer.n} requests, ${notes.n} notifications; largest provider ${provider.n} projects; ${rows.length} page loads (desktop + mobile, AR); budget ${BUDGET / 1000} s; over budget ${slow.length}: ${slow.map(fmt).join(", ") || "none"}; errors/sideways ${bad.length}${bad.length ? ": " + bad.map((r) => `${fmt(r)} ${r.errs.join("; ")}${r.sideways ? " sideways" : ""}`).join(" | ") : ""}; within budget: ${rows.filter((r) => !slow.includes(r)).map(fmt).join(", ") || "none"}`);
