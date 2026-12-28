// Phase 3 step 5: how a request shows in every tab, and whether its full page is reachable from each one.
// Run: local server on an isolated labbio_(mwv|it|ui)* database seeded with the demo data and after scripts/mwv/browser.mjs
// (which takes a request through its whole cycle), then
//   BASE=http://localhost:3111 DATABASE_URL=… OUT=… node scripts/mwv/browser-tabs.mjs
// For each account and each list (requests, projects, contracts, invoices, transactions, quotes…) it opens every tab,
// notes which of the account's record numbers it shows, takes a screenshot, then follows the record's link from the tab
// it is in and checks that the full request page can be reached from where it lands.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/user/labbio/package.json");
const { chromium } = require("playwright");
const mysql = require("mysql2/promise");
const BASE = process.env.BASE || "http://localhost:3111", OUT = process.env.OUT, DBURL = process.env.DATABASE_URL;
if (!OUT || !DBURL) throw new Error("OUT and DATABASE_URL are required");
if (!/\/labbio_(mwv|it|ui)[a-z0-9_]*$/.test(DBURL)) throw new Error("isolated labbio_(mwv|it|ui)* databases only");
mkdirSync(`${OUT}/shots`, { recursive: true });
const sql = await mysql.createConnection(DBURL);
const rows = async (s, p = []) => (await sql.query(s, p))[0];

const BUYER = process.env.BUYER || "maryam.buyer@demo.labbio.test";
// every record number of the buyer's requests: request, project, contract, invoice
const recs = await rows(`SELECT r.id, r.requestNo, r.status, p.projectNo, c.contractNo, i.invoiceNo, c.providerUserId
  FROM service_requests r JOIN users u ON u.id=r.buyerUserId LEFT JOIN projects p ON p.requestId=r.id
  LEFT JOIN contracts c ON c.requestId=r.id LEFT JOIN invoices i ON i.requestId=r.id WHERE u.email=? ORDER BY r.requestNo`, [BUYER]);
if (!recs.length) throw new Error(`no requests for ${BUYER}`);
const deal = recs.find((r) => r.invoiceNo) ?? recs.find((r) => r.contractNo);
if (!deal) throw new Error("run scripts/mwv/browser.mjs first: no request of the buyer reached a contract");
const PROVIDER = (await rows("SELECT email FROM users WHERE id=?", [deal.providerUserId]))[0].email;
const provRecs = recs.filter((r) => r.providerUserId === deal.providerUserId);

const b = await chromium.launch();
async function session(email) {
  const ctx = await b.newContext({ baseURL: BASE, viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => localStorage.setItem("labbio-locale", "en"));
  const p = await ctx.newPage(); p.errs = [];
  p.on("pageerror", (e) => p.errs.push("pageerror " + e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) p.errs.push(`${r.status()} ${r.url().slice(-80)}`); });
  await p.goto("/dev/demo", { waitUntil: "domcontentloaded" });
  const ok = await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email);
  if (!ok) throw new Error("demo sign-in failed for " + email);
  return p;
}
const settle = async (p) => { await p.waitForLoadState("networkidle").catch(() => {}); await p.waitForTimeout(400); };
const slug = (s) => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();

/** The link that opens the record whose number is shown: the nearest link around it, or the only one in its card. */
const linkFor = (p, no) => p.evaluate((no) => {
  const walker = document.createTreeWalker(document.querySelector("main") ?? document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    if (!n.textContent.includes(no)) continue;
    let el = n.parentElement;
    for (let d = 0; el && d < 8; d++, el = el.parentElement) {
      if (el.tagName === "A" && el.getAttribute("href")) return el.getAttribute("href");
      const hrefs = [...new Set([...el.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")).filter((h) => h.startsWith("/")))];
      if (hrefs.length === 1) return hrefs[0];
      if (hrefs.length > 1) return hrefs.find((h) => /\/(requests|projects|contracts|invoices|opportunities|quotes)\//.test(h)) ?? hrefs[0];
    }
  }
  return null;
}, no);

const REQ_PAGE = /\/(app|company)\/requests\/[0-9A-Z]{26}|\/provider\/opportunities\/[0-9A-Z]{26}|\/provider\/quotes\/[0-9A-Z]{26}/;
/** From where a list link lands: is the full request page this page, or one click away? */
async function reachRequest(p, href, r) {
  href = href.replace("#row-click", "");
  await p.goto(href, { waitUntil: "domcontentloaded" }); await settle(p);
  const landed = new URL(p.url()).pathname;
  if (REQ_PAGE.test(landed) && (await p.locator("main").innerText()).includes(r.requestNo)) return { landed, request: "here" };
  const to = await p.evaluate((src) => {
    const re = new RegExp(src);
    return [...document.querySelectorAll("main a[href]")].map((a) => a.getAttribute("href")).find((h) => re.test(h)) ?? null;
  }, REQ_PAGE.source);
  if (!to) return { landed, request: "no link to the request page" };
  await p.goto(to, { waitUntil: "domcontentloaded" }); await settle(p);
  const shows = (await p.locator("main").innerText()).includes(r.requestNo);
  return { landed, request: shows ? `one click (${to.replace(/[0-9A-Z]{26}/, ":id")})` : `link ${to} does not show ${r.requestNo}` };
}

const out = { buyer: BUYER, provider: PROVIDER, records: recs.map(({ requestNo, status, projectNo, contractNo, invoiceNo }) => ({ requestNo, status, projectNo, contractNo, invoiceNo })), lists: [], problems: [] };

async function sweep(email, label, lists, mine) {
  const p = await session(email);
  for (const [name, path] of lists) {
    await p.goto(path, { waitUntil: "domcontentloaded" }); await settle(p);
    const tabs = await p.locator('main [role="tab"][data-testid]').evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-testid"), text: e.textContent.trim() })));
    const list = { account: label, name, path, tabs: [] };
    const seen = new Map(); // number → tabs it showed in (not counting «all»)
    for (const t of tabs.length ? tabs : [{ id: null, text: "(no tabs)" }]) {
      if (t.id) { await p.locator(`[data-testid="${t.id}"]`).click(); await settle(p); }
      const text = await p.locator("main").innerText();
      const found = [];
      for (const r of mine) for (const no of [r.requestNo, r.projectNo, r.contractNo, r.invoiceNo].filter(Boolean)) if (text.includes(no)) found.push(no);
      // «all» and «waiting for me» cut across the other tabs by design: a record shows there and in its own tab
      const isAll = /-(all|waiting)$/.test(t.id ?? "");
      if (!isAll) for (const no of found) seen.set(no, [...(seen.get(no) ?? []), t.text]);
      const shot = `shots/${slug(label)}-${slug(name)}-${slug(t.id ?? "page")}.jpg`;
      await p.screenshot({ path: `${OUT}/${shot}`, type: "jpeg", quality: 72 });
      list.tabs.push({ tab: t.text, found: [...new Set(found)], shot });
    }
    // each record in exactly one tab (besides «all»)
    for (const [no, where] of seen) if (where.length > 1) out.problems.push(`${label} ${name}: ${no} shows in ${where.length} tabs (${where.join(" | ")})`);
    // follow the deal's record from the tab it is in
    const follow = [];
    for (const r of mine.filter((x) => x.contractNo)) {
      const no = [r.invoiceNo, r.contractNo, r.projectNo, r.requestNo].find((n) => n && seen.has(n));
      if (!no) continue;
      const tab = seen.get(no)[0];
      const t = tabs.find((x) => x.text === tab);
      await p.goto(path, { waitUntil: "domcontentloaded" }); await settle(p);
      if (t?.id) { await p.locator(`[data-testid="${t.id}"]`).click(); await settle(p); }
      let href = await linkFor(p, no);
      if (!href) {
        // tables that open a record by clicking its row (no <a>): click the row and take where it lands
        const row = p.locator("main tr", { hasText: no }).first();
        if (await row.count()) { const before = p.url(); await row.click(); await settle(p); if (p.url() !== before) href = new URL(p.url()).pathname + "#row-click"; }
      }
      if (!href) { out.problems.push(`${label} ${name}: ${no} has no link in tab ${tab}`); follow.push({ no, tab, href: null }); continue; }
      const reach = await reachRequest(p, href, r);
      if (!/^(here|one click)/.test(reach.request)) out.problems.push(`${label} ${name}: from ${no} (${tab}) → ${reach.landed}: ${reach.request}`);
      follow.push({ no, tab, href: href.replace(/[0-9A-Z]{26}/g, ":id"), ...reach });
    }
    list.follow = follow;
    list.missing = mine.flatMap((r) => [r.requestNo, r.projectNo, r.contractNo, r.invoiceNo].filter(Boolean)).filter((no) => !seen.has(no) && list.tabs.every((x) => !x.found.includes(no)));
    out.lists.push(list);
    console.log(`${label} ${name}: ${list.tabs.length} tabs; ${[...seen].map(([n, w]) => `${n}→${w.join("/")}`).join(", ") || "none of the records"}`);
  }
  if (p.errs.length) out.problems.push(`${label}: page errors ${p.errs.slice(0, 5).join(" | ")}`);
  await p.context().close();
}

await sweep(BUYER, "buyer", [["requests", "/app/requests"], ["projects", "/app/projects"], ["contracts", "/app/contracts"], ["invoices", "/app/invoices"], ["transactions", "/app/transactions"], ["pending", "/app/pending"]], recs);
await sweep(PROVIDER, "provider", [["quotes", "/provider/quotes"], ["projects", "/provider/projects"], ["contracts", "/provider/contracts"], ["invoices", "/provider/invoices"], ["transactions", "/provider/transactions"], ["pending", "/provider/pending"]], provRecs);

writeFileSync(`${OUT}/result.json`, JSON.stringify(out, null, 1));
await b.close(); await sql.end();
console.log(out.problems.length ? `PROBLEMS ${out.problems.length}:\n- ${out.problems.join("\n- ")}` : "PASS: every record in one tab per list, the request page reachable from each");
