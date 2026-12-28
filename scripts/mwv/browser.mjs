// MWV browser suite: a real browser, separate accounts, against a LOCAL server on an isolated database.
//   1. a database made for it (never the demo, never production):  CREATE DATABASE labbio_mwv_ui; migrate; pnpm seed; pnpm seed:demo
//   2. the server on it:  APP_ENV=development LABBIO_ENABLE_DEMO_LOGIN=true DATABASE_URL=… PORT=3100 tsx server/_core/index.ts
//   3. BASE=http://localhost:3100 DATABASE_URL=… OUT=/some/dir node scripts/mwv/browser.mjs
// Cases (server/mwv/cases.ts, section BR):
//   BR-CYCLE      the whole UI cycle from six accounts (scripts/e2e/full-cycle.mjs)
//   BR-CROSS      after every stage of a deal: each party's pages show the record, the losing provider's and an
//                 outsider's direct links do not, the bell equals the unread rows, «waiting for you» lists what the
//                 engine says, no duplicate rows in the database, no page error and no 5xx
//   BR-UX         4 accounts × pages × desktop/mobile × AR/EN × light/dark: direction, language, theme, no sideways
//                 scroll, no page error, no 5xx, load time; screenshots
//   BR-DOUBLE     double click, cut network and reload on «publish» in the real request flow: one request at most
//   BR-SLOW       slow network (every API answer 1.5 s late, then a 400 kb/s line): the page still loads, no error
//   BR-TWO-TABS   the same award from two tabs at once, and two accounts acting at once: one result, no partial write
//   SEC-HTTP      raw HTTP to the API with another account's cookie, with none, and to the private pages by link
// Writes results as JSON lines to $OUT/results-browser.jsonl (id, ok, actual, evidence).
import { createRequire } from "node:module";
import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");
const mysql = require("mysql2/promise");

const BASE = process.env.BASE ?? "http://localhost:3100";
const OUT = process.env.OUT ?? "/tmp/mwv-browser";
const DBURL = process.env.DATABASE_URL ?? "";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("local servers only: " + BASE);
// it writes requests, offers, contracts, invoices and payments: an isolated database only
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\/labbio_(mwv|it|ui)[a-z0-9_]*$/.test(DBURL)) throw new Error("DATABASE_URL must be a local labbio_mwv*/labbio_it*/labbio_ui* database");
mkdirSync(`${OUT}/shots`, { recursive: true });
const RES = `${OUT}/results-browser.jsonl`;
writeFileSync(RES, "");
const record = (id, ok, actual, evidence = {}) => { appendFileSync(RES, JSON.stringify({ id, ok, actual, evidence }) + "\n"); console.log(ok ? "PASS" : "FAIL", id, "—", actual.slice(0, 400)); };
const sql = await mysql.createConnection(DBURL);
const q1 = async (s, p = []) => (await sql.query(s, p))[0];
const one = async (s, p = []) => (await q1(s, p))[0];

const b = await chromium.launch();
const tag = Array.from(Date.now().toString(36).slice(-5), (c) => String.fromCharCode(97 + (parseInt(c, 36) % 26))).join("");

/** a signed-in browser for one account; every page error and every 5xx is kept on the page */
async function session(email, o = {}) {
  const ctx = await b.newContext({ baseURL: BASE, ...(o.device ?? { viewport: { width: 1366, height: 900 } }) });
  await ctx.addInitScript(([l, th]) => { localStorage.setItem("labbio-locale", l); localStorage.setItem("labbio-theme", th); localStorage.setItem("theme", th); }, [o.lang ?? "en", o.theme ?? "light"]);
  const p = await ctx.newPage();
  p.errs = [];
  p.on("pageerror", (e) => p.errs.push("pageerror " + e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) p.errs.push(`${r.status()} ${r.url().replace(BASE, "").slice(0, 100)}`); });
  if (email) {
    await p.goto("/dev/demo", { waitUntil: "domcontentloaded" });
    const ok = await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email);
    if (!ok) throw new Error("demo sign-in failed for " + email);
  }
  p.email = email;
  return p;
}
/** a tRPC call from inside the page (its own cookie), as the app makes it */
async function api(p, path, input, type = "mutation") {
  return p.evaluate(async ([path, input, type]) => {
    const enc = encodeURIComponent(JSON.stringify({ json: input ?? null }));
    const r = type === "query" ? await fetch(`/api/trpc/${path}?input=${enc}`, { credentials: "include" }) : await fetch(`/api/trpc/${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: input ?? null }) });
    const j = await r.json().catch(() => null);
    if (j?.result) return { ok: true, status: r.status, data: j.result.data?.json };
    return { ok: false, status: r.status, code: j?.error?.json?.data?.code ?? String(r.status), message: j?.error?.json?.message ?? "" };
  }, [path, input, type]);
}
const must = async (p, path, input, type) => { const r = await api(p, path, input, type); if (!r.ok) throw new Error(`${p.email} ${path}: ${r.code} ${r.message}`); return r.data; };
async function visit(p, url) {
  const t0 = Date.now();
  const before = p.errs.length;
  await p.goto(url, { waitUntil: "networkidle", timeout: 45000 }).catch((e) => p.errs.push("goto " + e.message.slice(0, 80)));
  await p.waitForTimeout(300);
  const text = await p.locator("body").innerText().catch(() => "");
  return { url, ms: Date.now() - t0, text, errs: p.errs.slice(before) };
}
const count = (hay, needle) => (needle ? hay.split(needle).length - 1 : 0);
const bellBadge = async (p) => {
  const t = await p.locator("header button:has(svg.lucide-bell) span.num").first().textContent({ timeout: 1500 }).catch(() => null);
  return t ? Number(t.replace("+", "")) : 0;
};
const userId = async (email) => (await one("SELECT id FROM users WHERE openId=?", [`demo:${email}`]))?.id;
const unreadRows = async (email, scope) => Number((await one("SELECT COUNT(*) n FROM notifications WHERE userId=? AND readAt IS NULL AND (scope IN (?, 'all') OR scope IS NULL)", [await userId(email), scope])).n);

// ---------------------------------------------------------------- BR-CYCLE: the UI cycle from six accounts
if (process.env.MWV_SKIP_CYCLE === "1") record("BR-CYCLE", false, "NOT RUN (MWV_SKIP_CYCLE=1)");
else try {
  const log = execFileSync("node", ["scripts/e2e/full-cycle.mjs"], { env: { ...process.env, BASE, SHOTS: `${OUT}/shots` }, encoding: "utf8", timeout: 900_000, stdio: ["ignore", "pipe", "pipe"] });
  const ok = /E2E OK/.test(log);
  record("BR-CYCLE", ok, log.split("\n").filter((l) => /published|offers on the board|awarded|contract status|project status|invoice paid|page errors|E2E OK/.test(l)).join(" · ").slice(0, 1500));
} catch (e) { record("BR-CYCLE", false, "FAILED: " + String(e.stdout ?? e.message).split("\n").slice(-6).join(" · ")); }

// ---------------------------------------------------------------- BR-CROSS + SEC-HTTP on one deal
const BUYER = "maryam.buyer@demo.labbio.test", WIN = "owner.frostline@demo.labbio.test", LOSE = "owner.desertbreeze@demo.labbio.test";
/** demo accounts with no company that are not one of the deal's parties: the outsider, then the account that becomes the merchant.
 *  The seeds name them differently (buyer3/buyer4 on the test seed, people's names on the demo seed), so they are looked up. */
const spare = (await q1("SELECT u.email FROM users u WHERE u.loginMethod='demo' AND u.role='user' AND u.email NOT IN (?, ?, ?) AND NOT EXISTS (SELECT 1 FROM organization_members m WHERE m.userId=u.id) ORDER BY u.email='buyer3@demo.labbio.test' DESC, u.email='buyer4@demo.labbio.test' DESC, u.email", [BUYER, WIN, LOSE])).map((r) => r.email);
const OUTSIDER = spare[0];
// the outsider's refusals are part of BR-CROSS and SEC-HTTP: without one, those cases cannot pass
if (!OUTSIDER) throw new Error("no demo account outside the deal for the outsider checks");
// the category the UI cycle just used (its providers quote there); otherwise the AC category by its slug
const cat = (await one("SELECT categoryId id FROM service_requests WHERE title LIKE 'E2E %' ORDER BY createdAt DESC LIMIT 1")) ?? (await one("SELECT id FROM categories WHERE slug IN ('air-conditioning-installation','air-conditioning-and-refrigeration') LIMIT 1"));
if (!cat) throw new Error("no AC category on this database");
const pb = await session(BUYER), pw = await session(WIN), pl = await session(LOSE);
const po = await session(OUTSIDER);
const cross = { stages: [], problems: [] };
const ids = {};
const refs = {};
async function dbDuplicates() {
  const rq = ids.req;
  const r = await one(`SELECT
    (SELECT COUNT(*) FROM quotations WHERE requestId=? GROUP BY providerUserId ORDER BY COUNT(*) DESC LIMIT 1) maxQuotesPerProvider,
    (SELECT COUNT(*) FROM awards WHERE requestId=? AND status<>'cancelled') awards,
    (SELECT COUNT(*) FROM contracts WHERE requestId=?) contracts,
    (SELECT COUNT(*) FROM projects WHERE requestId=?) projects,
    (SELECT COUNT(*) FROM invoices i JOIN projects p ON p.id=i.projectId WHERE p.requestId=? AND i.type='invoice') invoices,
    (SELECT COUNT(*) FROM payments y JOIN invoices i ON i.id=y.invoiceId JOIN projects p ON p.id=i.projectId WHERE p.requestId=?) payments`, [rq, rq, rq, rq, rq, rq]);
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v ?? 0)]));
}
/** what each account must and must not see at this stage */
async function checkStage(stage, expectDb) {
  const pages = {
    buyer: [`/app/requests/${ids.req}`, "/app/transactions?tab=all", "/app/pending"].concat(ids.contract ? [`/app/contracts/${ids.contract}`, `/app/projects/${ids.project}`] : []).concat(ids.invoice ? [`/app/invoices/${ids.invoice}`] : []),
    winner: ["/provider/quotes", "/provider/transactions?tab=all", "/provider/pending"].concat(ids.contract ? [`/provider/contracts/${ids.contract}`, `/provider/projects/${ids.project}`] : []).concat(ids.invoice ? [`/provider/invoices/${ids.invoice}`] : []),
  };
  const need = { buyer: [refs.req, refs.contract, refs.invoice].filter(Boolean), winner: [refs.req, refs.contract, refs.invoice].filter(Boolean) };
  const st = { stage, pages: 0, errs: [], missing: [], leaked: [], bell: {}, pending: {}, db: await dbDuplicates() };
  for (const [who, p] of [["buyer", pb], ["winner", pw]]) {
    const seen = new Set();
    for (const u of pages[who]) {
      const v = await visit(p, u);
      st.pages++;
      st.errs.push(...v.errs.map((e) => `${who} ${u}: ${e}`));
      for (const r of need[who]) if (v.text.includes(r)) seen.add(r);
    }
    for (const r of need[who]) if (!seen.has(r)) st.missing.push(`${who} never shows ${r}`);
    // the bell, on the page just opened, against the unread rows of this account
    const scope = who === "buyer" ? "buyer" : "provider";
    await p.reload({ waitUntil: "networkidle" });
    await p.waitForTimeout(500);
    st.bell[who] = { shown: await bellBadge(p), rows: await unreadRows(p.email, scope) };
    if (st.bell[who].shown !== Math.min(st.bell[who].rows, 99)) st.missing.push(`${who} bell ${st.bell[who].shown} ≠ ${st.bell[who].rows} unread rows`);
    // «waiting for you»: every item the engine lists for this deal is on the page
    const pend = await must(p, "pending.list", undefined, "query");
    const mine = (pend.items ?? []).filter((i) => [refs.req, refs.contract, refs.invoice, refs.project].includes(i.ref) || (i.title ?? "").includes(TITLE));
    const pv = await visit(p, who === "buyer" ? "/app/pending" : "/provider/pending");
    st.pending[who] = mine.map((i) => i.kind);
    for (const i of mine) if (!pv.text.includes(i.ref ?? "") && !pv.text.includes(TITLE)) st.missing.push(`${who} pending ${i.kind} not on the page`);
  }
  // the losing provider and an outsider open the private records by link: nothing of them shows
  const privateUrls = [ids.contract && [`/provider/contracts/${ids.contract}`, refs.contract], ids.project && [`/provider/projects/${ids.project}`, refs.contract], ids.invoice && [`/provider/invoices/${ids.invoice}`, refs.invoice]].filter(Boolean);
  for (const [who, p] of [["loser", pl], ...(po ? [["outsider", po]] : [])]) {
    for (const [u, ref] of privateUrls) {
      const url = who === "outsider" ? u.replace("/provider/", "/app/") : u;
      const v = await visit(p, url);
      st.pages++;
      if (ref && v.text.includes(ref)) st.leaked.push(`${who} sees ${ref} at ${url}`);
      st.errs.push(...v.errs.filter((e) => !/^4\d\d/.test(e)).map((e) => `${who} ${url}: ${e}`));
    }
  }
  for (const [k, v] of Object.entries(expectDb)) if (st.db[k] !== v) st.missing.push(`db ${k}=${st.db[k]}, expected ${v}`);
  cross.stages.push(st);
  cross.problems.push(...st.errs, ...st.missing, ...st.leaked);
  await pb.screenshot({ path: `${OUT}/shots/cross-${stage}-buyer.png` }).catch(() => {});
}
const TITLE = `MWV browser ${tag} split AC supply and install`;
try {
  const r = await must(pb, "request.publish", {
    title: TITLE, description: "MWV browser acceptance: supply and install two split AC units in a villa, with copper piping and a test run.",
    categoryId: cat.id, requestType: "service", competitionMode: "rfq", currency: "AED", budget: "9000", budgetVisible: false, emirateCode: "DXB", city: "Dubai", area: "Jumeirah",
    privateAddress: { line1: "Villa 7, Al Wasl Road", notes: "MWV" }, executionMode: "onsite", urgency: "normal", quotesDeadline: new Date(Date.now() + 3 * 86400_000).toISOString(),
    warrantyMonths: 12, paymentTerms: "On acceptance", siteVisitRequired: false, allowPartialAward: false, visibility: "public",
    items: [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }, { description: "Copper piping 5 metre run", quantity: "1", unit: "lot", alternativesAllowed: true, isMandatory: true, sortOrder: 1 }],
    fieldValues: [], invitedUserIds: [], attachmentIds: [], contact: { name: "MWV Contact", phone: "+971 50 000 0000", email: "mwv.contact@labbio.test" },
  });
  ids.req = r.id;
  refs.req = (await one("SELECT requestNo FROM service_requests WHERE id=?", [ids.req])).requestNo;
  const items = await q1("SELECT id, description, quantity FROM request_items WHERE requestId=? ORDER BY sortOrder", [ids.req]);
  const quote = async (p, price) => { const d = await must(p, "quote.saveDraft", { requestId: ids.req, pricingModel: "fixed", taxInclusive: false, items: items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: price, requestItemId: i.id })) }); await must(p, "quote.submit", { quotationId: d.id, confirmAccuracy: true }); return d.id; };
  ids.qWin = await quote(pw, "1450"); ids.qLose = await quote(pl, "1390");
  await checkStage("offers", { maxQuotesPerProvider: 1, awards: 0, contracts: 0 });
  const a = await must(pb, "award.accept", { quotationId: ids.qWin, confirm: true });
  Object.assign(ids, { contract: a.contractId, project: a.projectId });
  refs.contract = (await one("SELECT contractNo FROM contracts WHERE id=?", [ids.contract])).contractNo;
  refs.project = (await one("SELECT projectNo FROM projects WHERE id=?", [ids.project]))?.projectNo;
  await checkStage("awarded", { maxQuotesPerProvider: 1, awards: 1, contracts: 1, projects: 1 });
  await must(pb, "contract.sign", { id: ids.contract, confirmRead: true, typedName: "Maryam Buyer" });
  await must(pw, "contract.sign", { id: ids.contract, confirmRead: true, typedName: "Frost Line Owner" });
  await must(pw, "project.start", { id: ids.project });
  await checkStage("started", { awards: 1, contracts: 1, projects: 1, invoices: 0 });
  const pj = await must(pw, "project.get", { id: ids.project }, "query");
  for (const m of pj.milestones) { await must(pw, "project.completeMilestone", { projectId: ids.project, milestoneId: m.id }); await must(pb, "project.decideMilestone", { milestoneId: m.id, accept: true }); }
  const rc = await must(pw, "project.submitDelivery", { projectId: ids.project, type: "service_receipt" });
  await must(pb, "project.decideDelivery", { receiptId: rc.receiptId, accept: true });
  const inv = await must(pw, "billing.createInvoice", { projectId: ids.project, type: "invoice", dueInDays: 14 });
  ids.invoice = inv.id; refs.invoice = inv.invoiceNo ?? (await one("SELECT invoiceNo FROM invoices WHERE id=?", [ids.invoice])).invoiceNo;
  await checkStage("invoiced", { awards: 1, contracts: 1, projects: 1, invoices: 1, payments: 0 });
  const pay = await must(pb, "billing.reportPayment", { invoiceId: ids.invoice, amount: String(inv.total), method: "bank_transfer", idempotencyKey: `mwvb-${tag}` });
  await must(pw, "billing.confirmPayment", { paymentId: pay.id, accept: true });
  await checkStage("paid", { awards: 1, contracts: 1, projects: 1, invoices: 1, payments: 1 });
  const st = await one("SELECT status, amountPaid, total FROM invoices WHERE id=?", [ids.invoice]);
  if (st.status !== "paid" || Number(st.amountPaid) !== Number(st.total)) cross.problems.push(`invoice ${st.status} ${st.amountPaid}/${st.total}`);
  record("BR-CROSS", cross.problems.length === 0, `${cross.stages.length} stages × buyer, winner, loser${po ? ", outsider" : ""}: ${cross.stages.reduce((n, s) => n + s.pages, 0)} page loads; bells ${JSON.stringify(cross.stages.map((s) => s.bell))}; waiting-for-you ${JSON.stringify(cross.stages.map((s) => s.pending))}; db ${JSON.stringify(cross.stages.at(-1).db)}; problems: ${cross.problems.slice(0, 10).join(" | ") || "none"}`, { ids, refs, stages: cross.stages.map(({ stage, bell, pending, db, missing, leaked, errs }) => ({ stage, bell, pending, db, missing, leaked, errs })) });
} catch (e) { record("BR-CROSS", false, "FAILED: " + e.message.slice(0, 600), { ids, refs, cross }); }

// ---------------------------------------------------------------- SEC-HTTP: raw HTTP
try {
  const out = [];
  const raw = async (cookieFrom, path, input) => {
    const cookie = cookieFrom ? (await cookieFrom.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ") : "";
    const r = await fetch(`${BASE}/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`, { headers: cookie ? { cookie } : {} });
    const j = await r.json().catch(() => null);
    return { status: r.status, code: j?.error?.json?.data?.code ?? (j?.result ? "OK" : "?"), body: JSON.stringify(j ?? "").slice(0, 4000) };
  };
  const probes = [["contract.get", { id: ids.contract }, refs.contract], ["project.get", { id: ids.project }, refs.contract], ["billing.get", { id: ids.invoice }, refs.invoice], ["project.finance", { id: ids.project }, refs.invoice], ["hub.documents", { id: ids.project }, refs.invoice]];
  for (const [path, input, ref] of probes) {
    const anon = await raw(null, path, input);
    if (anon.code !== "UNAUTHORIZED" || anon.status !== 401) out.push(`anonymous ${path} → ${anon.status} ${anon.code}`);
    for (const [who, p] of [["loser", pl], ...(po ? [["outsider", po]] : [])]) {
      const x = await raw(p, path, input);
      if (x.code === "OK" && ref && x.body.includes(ref)) out.push(`${who} ${path} → OK with ${ref}`);
      else if (x.code === "OK") out.push(`${who} ${path} → answered (no private reference)`);
    }
    const own = await raw(pb, path, input);
    if (own.code !== "OK") out.push(`buyer ${path} → ${own.code} (the party must read it)`);
  }
  // a forged session cookie is refused, and the response headers keep the page out of frames
  const forged = await fetch(`${BASE}/api/trpc/auth.me?input=${encodeURIComponent(JSON.stringify({ json: null }))}`, { headers: { cookie: "webdev_app_session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.forged" } });
  const fj = await forged.json().catch(() => null);
  if (fj?.result?.data?.json) out.push("forged cookie signed in");
  const home = await fetch(`${BASE}/`);
  const xfo = home.headers.get("x-frame-options"), csp = home.headers.get("content-security-policy") ?? "";
  if (!xfo || !/frame-ancestors/.test(csp)) out.push(`frame headers missing: XFO=${xfo} CSP=${csp.slice(0, 60)}`);
  const ck = (await pb.context().cookies()).find((c) => /session/i.test(c.name));
  if (ck && (!ck.httpOnly || !["Lax", "Strict"].includes(ck.sameSite))) out.push(`session cookie httpOnly=${ck.httpOnly} sameSite=${ck.sameSite}`);
  record("SEC-HTTP", out.length === 0, out.length ? out.join(" | ") : `${probes.length} private procedures by raw HTTP: anonymous 401 UNAUTHORIZED, losing provider${po ? " and outsider" : ""} refused, the buyer reads them; forged cookie refused; X-Frame-Options ${xfo}, CSP frame-ancestors; session cookie httpOnly ${ck?.httpOnly} sameSite ${ck?.sameSite}`);
} catch (e) { record("SEC-HTTP", false, "FAILED: " + e.message.slice(0, 500)); }

// ---------------------------------------------------------------- BR-TWO-TABS: same award from two tabs, two accounts at once
try {
  const notes = [];
  const r = await must(pb, "request.publish", { title: `MWV two tabs ${tag}`, description: "MWV browser acceptance: two tabs award the same request at the same moment.", categoryId: cat.id, requestType: "service", competitionMode: "rfq", currency: "AED", budget: "5000", budgetVisible: false, emirateCode: "DXB", city: "Dubai", area: "Jumeirah", privateAddress: { line1: "Villa 9", notes: "MWV" }, executionMode: "onsite", urgency: "normal", quotesDeadline: new Date(Date.now() + 3 * 86400_000).toISOString(), siteVisitRequired: false, allowPartialAward: false, visibility: "public", items: [{ description: "AC service visit", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }], fieldValues: [], invitedUserIds: [], attachmentIds: [], contact: { name: "MWV", phone: "+971 50 000 0000", email: "mwv.contact@labbio.test" } });
  const it = await q1("SELECT id, description, quantity FROM request_items WHERE requestId=?", [r.id]);
  const qd = async (p, price) => { const d = await must(p, "quote.saveDraft", { requestId: r.id, pricingModel: "fixed", taxInclusive: false, items: it.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: price, requestItemId: i.id })) }); await must(p, "quote.submit", { quotationId: d.id, confirmAccuracy: true }); return d.id; };
  const qa = await qd(pw, "800"), qb = await qd(pl, "750");
  const tab2 = await pb.context().newPage();
  await tab2.goto("/app", { waitUntil: "domcontentloaded" });
  const res = await Promise.all([api(pb, "award.accept", { quotationId: qa, confirm: true }), api(tab2, "award.accept", { quotationId: qb, confirm: true })]);
  const aw = await one("SELECT COUNT(*) n FROM awards WHERE requestId=? AND status<>'cancelled'", [r.id]);
  const ct = await one("SELECT COUNT(*) n FROM contracts WHERE requestId=?", [r.id]);
  notes.push(`two tabs award two offers: ${res.map((x) => (x.ok ? "ok" : x.code)).join("/")} → ${aw.n} award, ${ct.n} contract`);
  const okTabs = Number(aw.n) === 1 && Number(ct.n) === 1 && res.filter((x) => x.ok).length === 1;
  // two accounts at once: the buyer cancels a request while a provider submits an offer on it
  const r2 = await must(pb, "request.publish", { title: `MWV race ${tag}`, description: "MWV browser acceptance: cancel while an offer is being sent.", categoryId: cat.id, requestType: "service", competitionMode: "rfq", currency: "AED", budget: "5000", budgetVisible: false, emirateCode: "DXB", city: "Dubai", area: "Jumeirah", privateAddress: { line1: "Villa 9", notes: "MWV" }, executionMode: "onsite", urgency: "normal", quotesDeadline: new Date(Date.now() + 3 * 86400_000).toISOString(), siteVisitRequired: false, allowPartialAward: false, visibility: "public", items: [{ description: "AC service visit", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }], fieldValues: [], invitedUserIds: [], attachmentIds: [], contact: { name: "MWV", phone: "+971 50 000 0000", email: "mwv.contact@labbio.test" } });
  const it2 = await q1("SELECT id, description, quantity FROM request_items WHERE requestId=?", [r2.id]);
  const dr = await must(pw, "quote.saveDraft", { requestId: r2.id, pricingModel: "fixed", taxInclusive: false, items: it2.map((i) => ({ description: i.description, quantity: "1", unitPrice: "640", requestItemId: i.id })) });
  const race = await Promise.all([api(pb, "request.cancel", { id: r2.id, reason: "No longer needed (race test)" }), api(pw, "quote.submit", { quotationId: dr.id, confirmAccuracy: true })]);
  const rs = await one("SELECT status FROM service_requests WHERE id=?", [r2.id]);
  const qs = await one("SELECT status FROM quotations WHERE id=?", [dr.id]);
  notes.push(`cancel ‖ submit: ${race.map((x) => (x.ok ? "ok" : x.code)).join("/")} → request ${rs.status}, offer ${qs.status}`);
  // after the dust settles the two agree: a cancelled request holds no live offer the buyer could still award
  const awardAfter = rs.status === "cancelled" ? await api(pb, "award.accept", { quotationId: dr.id, confirm: true }) : { ok: false };
  notes.push(`award on the cancelled request: ${awardAfter.ok ? "ACCEPTED" : awardAfter.code ?? "refused"}`);
  record("BR-TWO-TABS", okTabs && !awardAfter.ok, notes.join(" · "));
} catch (e) { record("BR-TWO-TABS", false, "FAILED: " + e.message.slice(0, 500)); }

// ---------------------------------------------------------------- BR-DOUBLE: the real publish button
async function toReview(p, title) {
  await p.goto("/request?for=me", { waitUntil: "networkidle" });
  await p.getByTestId("type-service").click();
  await p.locator("main textarea").first().fill(`${title}. Supply and install in a small office in Business Bay, Dubai, with copper piping, insulation and a test run; old units removed.`);
  await p.getByRole("button", { name: "Start your request" }).click();
  await p.getByRole("button", { name: /^Air Conditioning( Installation| & Refrigeration)/ }).first().click();
  await p.getByRole("button", { name: "One-off service", exact: true }).click();
  await p.getByRole("textbox", { name: "Quantity" }).or(p.getByRole("spinbutton", { name: "Quantity" })).first().fill("4").catch(() => {});
  await p.getByRole("button", { name: /^(Continue|Quick optional questions)$/ }).first().click();
  await p.waitForTimeout(800);
  const nums = p.locator("main input[type=number]");
  for (let i = 0; i < (await nums.count()); i++) await nums.nth(i).fill("4");
  for (const chip of ["Split", "1.5 tons"]) await p.getByRole("button", { name: chip, exact: true }).click().catch(() => {});
  await p.getByRole("button", { name: "Review the request" }).click();
  await p.waitForTimeout(800);
}
const reqCount = async (title) => Number((await one("SELECT COUNT(*) n FROM service_requests WHERE title LIKE ?", [`${title}%`])).n);
const letters = (s) => Array.from(s, (c) => String.fromCharCode(97 + (c.charCodeAt(0) % 26))).join("");
try {
  const notes = [];
  // double click on publish, then on the confirmation
  const t1 = `MWV dbl ${letters(tag + "a")} AC installation for an office`;
  await toReview(pb, t1);
  await pb.getByRole("button", { name: "Publish my request" }).dblclick();
  await pb.getByRole("button", { name: /^Confirm publish/ }).dblclick({ timeout: 3000 }).catch(() => {});
  await pb.waitForURL(/\/app\/requests\/[0-9A-Z]{26}/, { timeout: 20000 }).catch(() => {});
  await pb.waitForTimeout(1500);
  const n1 = await reqCount(t1);
  notes.push(`double click → ${n1} request(s)`);
  // the network drops before publish: an error is shown, nothing is written; back online, one click publishes once
  const t2 = `MWV off ${letters(tag + "b")} AC installation for an office`;
  await toReview(pb, t2);
  await pb.context().setOffline(true);
  await pb.getByRole("button", { name: "Publish my request" }).click();
  await pb.getByRole("button", { name: /^Confirm publish/ }).click({ timeout: 3000 }).catch(() => {});
  await pb.waitForTimeout(2500);
  const offlineText = await pb.locator("body").innerText();
  await pb.screenshot({ path: `${OUT}/shots/double-offline.png` }).catch(() => {});
  const n2a = await reqCount(t2);
  await pb.context().setOffline(false);
  const shownError = /network|connection|offline|try again|اتصال|الشبكة/i.test(offlineText);
  await pb.getByRole("button", { name: "Publish my request" }).click().catch(() => {});
  await pb.getByRole("button", { name: /^Confirm publish/ }).click({ timeout: 3000 }).catch(() => {});
  await pb.waitForURL(/\/app\/requests\/[0-9A-Z]{26}/, { timeout: 20000 }).catch(() => {});
  await pb.waitForTimeout(1500);
  const n2b = await reqCount(t2);
  // the app pauses the call while offline (the button keeps spinning) and sends it once the line is back
  notes.push(`offline click → ${n2a} written; message to the person: ${shownError ? "yes" : "none (button keeps spinning) — MWV-U1"}; back online → ${n2b} (sent once, no duplicate)`);
  // reload right after publish: at most one, and the page after the reload is a valid page
  const t3 = `MWV rel ${letters(tag + "c")} AC installation for an office`;
  await toReview(pb, t3);
  await pb.getByRole("button", { name: "Publish my request" }).click();
  await pb.getByRole("button", { name: /^Confirm publish/ }).click({ timeout: 3000 }).catch(() => {});
  await pb.reload({ waitUntil: "networkidle" }).catch(() => {});
  await pb.waitForTimeout(2000);
  const n3 = await reqCount(t3);
  notes.push(`reload during publish → ${n3} request(s), page errors ${pb.errs.length}`);
  await pb.screenshot({ path: `${OUT}/shots/double-after-reload.png` }).catch(() => {});
  record("BR-DOUBLE", n1 === 1 && n2a === 0 && n2b === 1 && n3 <= 1, notes.join(" · "));
} catch (e) { record("BR-DOUBLE", false, "FAILED: " + e.message.slice(0, 500)); }

// ---------------------------------------------------------------- BR-SLOW
try {
  const p = await session(BUYER, { device: devices["Pixel 7"] });
  await p.route("**/api/trpc/**", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  const v1 = await visit(p, "/app/transactions?tab=all");
  await p.unroute("**/api/trpc/**");
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: 50_000, uploadThroughput: 25_000 });
  const v2 = await visit(p, "/app");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const okSlow = v1.errs.length === 0 && v2.errs.length === 0 && v1.text.length > 200 && v2.text.length > 200;
  await p.screenshot({ path: `${OUT}/shots/slow-mobile-app.png` }).catch(() => {});
  record("BR-SLOW", okSlow, `every API answer +1.5 s: transactions loaded in ${v1.ms} ms, errors ${v1.errs.length}; 400 kb/s + 300 ms latency: dashboard in ${v2.ms} ms, errors ${v2.errs.length}`);
} catch (e) { record("BR-SLOW", false, "FAILED: " + e.message.slice(0, 500)); }

// ---------------------------------------------------------------- BR-UX matrix
/** the merchant account, made the way a person makes one: company first, approved by staff, then the merchant profile */
async function ensureMerchant() {
  const have = (await one("SELECT u.email FROM users u JOIN organization_members m ON m.userId=u.id JOIN organizations o ON o.id=m.orgId WHERE o.type='supplier' AND u.loginMethod='demo' LIMIT 1"))?.email;
  if (have) return have;
  const email = spare[1];
  if (!email) throw new Error("no spare demo account to become the merchant");
  const pm = await session(email), ps = await session("admin.staff@demo.labbio.test");
  const lic = `MWV-TL-${tag.toUpperCase()}`;
  const org = await must(pm, "org.create", { type: "buyer_company", countryCode: "AE", name: "MWV Gulf AC Supplies", nameAr: "الخليج لمواد التكييف (اختبار)", nameEn: "MWV Gulf AC Supplies", licenseNo: lic, licenseAuthority: "Test authority", licenseExpiresAt: new Date(Date.now() + 300 * 86400_000).toISOString(), emirateCode: "SHJ" });
  await must(ps, "admin.setOrganizationStatus", { orgId: org.id, decision: "approve", reason: "MWV browser test account", licenseExpiresAt: new Date(Date.now() + 300 * 86400_000).toISOString() });
  const cats = [cat.id];
  await must(pm, "supplier.register", { fromOrgId: org.id, categoryIds: cats, emirateCodes: ["SHJ", "DXB"] });
  await pm.context().close(); await ps.context().close();
  return email;
}
try {
  let merchantNote = "";
  const made = await ensureMerchant().catch((e) => { merchantNote = `; merchant account could not be made: ${e.message.slice(0, 160)}`; return null; });
  const merchant = (await one("SELECT u.email FROM users u JOIN organization_members m ON m.userId=u.id JOIN organizations o ON o.id=m.orgId WHERE o.type='supplier' AND u.loginMethod='demo' LIMIT 1"))?.email;
  const accounts = [
    ["individual", BUYER, ["/app", "/app/transactions", "/app/pending", "/app/notifications", ids.req && `/app/requests/${ids.req}`, ids.invoice && `/app/invoices/${ids.invoice}`]],
    ["company", "khalid.approver@demo.labbio.test", ["/company", "/company/transactions", "/company/approvals", "/company/requests"]],
    ["provider", WIN, ["/provider", "/provider/opportunities", "/provider/transactions", "/provider/quotes", ids.project && `/provider/projects/${ids.project}`]],
    ...(merchant ? [["merchant", merchant, ["/supplier", "/supplier/opportunities", "/supplier/catalog", "/supplier/transactions"]]] : []),
  ];
  const combos = [];
  for (const dev of ["desktop", "mobile"]) for (const lang of ["ar", "en"]) for (const theme of ["light", "dark"]) combos.push({ dev, lang, theme });
  const bad = [];
  let loads = 0, slowest = 0;
  for (const [kind, email, urls] of accounts) {
    for (const c of combos) {
      const p = await session(email, { lang: c.lang, theme: c.theme, device: c.dev === "mobile" ? devices["iPhone 14"] : { viewport: { width: 1366, height: 900 } } });
      for (const u of urls.filter(Boolean)) {
        const v = await visit(p, u);
        loads++; slowest = Math.max(slowest, v.ms);
        const m = await p.evaluate(() => ({ dir: document.documentElement.dir || getComputedStyle(document.documentElement).direction, lang: document.documentElement.lang, dark: document.documentElement.classList.contains("dark"), over: document.documentElement.scrollWidth - window.innerWidth }));
        const where = `${kind} ${c.dev}/${c.lang}/${c.theme} ${u}`;
        if ((c.lang === "ar") !== (m.dir === "rtl")) bad.push(`${where}: dir=${m.dir}`);
        if (!m.lang.startsWith(c.lang)) bad.push(`${where}: lang=${m.lang}`);
        if ((c.theme === "dark") !== m.dark) bad.push(`${where}: dark=${m.dark}`);
        if (m.over > 2) bad.push(`${where}: scrolls sideways by ${m.over}px`);
        for (const e of v.errs) bad.push(`${where}: ${e}`);
        if (u === urls[0] && c.theme === "light" || (u === urls[0] && c.lang === "ar")) await p.screenshot({ path: `${OUT}/shots/ux-${kind}-${c.dev}-${c.lang}-${c.theme}.png` }).catch(() => {});
      }
      await p.context().close();
    }
  }
  record("BR-UX", bad.length === 0, `${accounts.length} accounts (${accounts.map((a) => a[0]).join(", ")}${merchant ? "" : "; no merchant account"}${merchantNote}) × 8 combinations: ${loads} page loads, slowest ${slowest} ms; problems ${bad.length}: ${bad.slice(0, 12).join(" | ") || "none"}`, { bad });
} catch (e) { record("BR-UX", false, "FAILED: " + e.message.slice(0, 500)); }

await b.close();
await sql.end();
