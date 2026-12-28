// Phase 3 step 6: a tour of the main pages of the four accounts and the admin, in Arabic on desktop and in English on mobile,
// with a screenshot of each page for a person to look at.
// Run: local server on an isolated labbio_(mwv|it|ui)* database seeded with the demo data (after scripts/mwv/browser.mjs), then
//   BASE=http://localhost:3111 DATABASE_URL=… OUT=… node scripts/mwv/browser-tour.mjs
// Per page it records: page errors and 5xx answers, a page that shows an error box or is empty, sideways scrolling, and load time.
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
const one = async (s, p = []) => (await sql.query(s, p))[0][0];
const merchant = (await one("SELECT u.email FROM users u JOIN organization_members m ON m.userId=u.id JOIN organizations o ON o.id=m.orgId WHERE o.type='supplier' AND u.loginMethod='demo' LIMIT 1"))?.email;
const admin = (await one("SELECT email FROM users WHERE role IN ('admin','super_admin') AND loginMethod='demo' ORDER BY role='super_admin' DESC LIMIT 1"))?.email;
if (!merchant || !admin) throw new Error("demo merchant or admin account missing: run scripts/mwv/browser.mjs on this database first");

const ACCOUNTS = [
  ["individual", process.env.BUYER || "maryam.buyer@demo.labbio.test", ["/app", "/app/requests", "/app/projects", "/app/contracts", "/app/invoices", "/app/transactions", "/app/pending", "/app/messages", "/app/notifications", "/app/warranties", "/app/sites", "/app/support"]],
  ["company", "khalid.approver@demo.labbio.test", ["/company", "/company/requests", "/company/tenders", "/company/approvals", "/company/projects", "/company/contracts", "/company/invoices", "/company/transactions", "/company/members", "/company/branches", "/company/reports", "/company/settings"]],
  ["provider", process.env.PROVIDER || "owner.arcticpro@demo.labbio.test", ["/provider", "/provider/opportunities", "/provider/auctions", "/provider/quotes", "/provider/packages", "/provider/projects", "/provider/contracts", "/provider/invoices", "/provider/transactions", "/provider/sourcing", "/provider/profile", "/provider/verification"]],
  ["merchant", merchant, ["/supplier", "/supplier/opportunities", "/supplier/auctions", "/supplier/quotes", "/supplier/orders", "/supplier/catalog", "/supplier/inventory", "/supplier/returns", "/supplier/invoices", "/supplier/transactions", "/supplier/reports", "/supplier/staff"]],
  ["admin", admin, ["/admin", "/admin/users", "/admin/accounts", "/admin/organizations", "/admin/verification", "/admin/requests", "/admin/disputes", "/admin/tickets", "/admin/operations", "/admin/catalog", "/admin/flags", "/admin/security", "/admin/audit", "/admin/errors"]],
];
const VIEWS = [{ name: "ar-desktop", lang: "ar", viewport: { width: 1366, height: 900 } }, { name: "en-mobile", lang: "en", viewport: { width: 390, height: 844 }, mobile: true }];

const b = await chromium.launch();
const out = { pages: [], problems: [] };
for (const [label, email, paths] of ACCOUNTS) for (const v of VIEWS) {
  const ctx = await b.newContext({ baseURL: BASE, viewport: v.viewport, deviceScaleFactor: 1, isMobile: !!v.mobile, hasTouch: !!v.mobile });
  await ctx.addInitScript((l) => localStorage.setItem("labbio-locale", l), v.lang);
  const p = await ctx.newPage();
  let errs = [];
  p.on("pageerror", (e) => errs.push("pageerror " + e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) errs.push(`${r.status()} ${r.url().split("?")[0].slice(-70)}`); });
  await p.goto("/dev/demo", { waitUntil: "domcontentloaded" });
  const ok = await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email);
  if (!ok) throw new Error(`demo sign-in failed for ${label}`);
  for (const path of paths) {
    errs = [];
    const t0 = Date.now();
    await p.goto(path, { waitUntil: "domcontentloaded" });
    await p.waitForLoadState("networkidle").catch(() => {});
    await p.waitForTimeout(300);
    // the terms bar covers the bottom of every page until accepted: accept it once, as a person would
    const terms = p.locator('[data-testid="terms-accept"]');
    if (await terms.isVisible().catch(() => false)) { await terms.click(); await p.waitForTimeout(500); }
    const ms = Date.now() - t0;
    const state = await p.evaluate(() => {
      const main = document.querySelector("main");
      const text = (main?.innerText ?? "").trim();
      return {
        landed: location.pathname,
        sideways: document.documentElement.scrollWidth > window.innerWidth + 2,
        empty: text.length < 40,
        errorBox: /Something went wrong|حدث خطأ غير متوقع|Could not load|تعذر تحميل|Unknown category/i.test(text),
        h1: document.querySelector("main h1")?.textContent?.trim()?.slice(0, 60) ?? "",
      };
    });
    const shot = `shots/${label}-${v.name}-${path.replace(/\//g, "_").replace(/^_/, "") || "home"}.jpg`;
    await p.screenshot({ path: `${OUT}/${shot}`, type: "jpeg", quality: 70 });
    const row = { account: label, view: v.name, path, ms, ...state, errs: [...errs], shot };
    out.pages.push(row);
    const why = [state.landed !== path && !state.landed.startsWith(path) ? `redirected to ${state.landed}` : "", state.sideways ? "sideways scroll" : "", state.empty ? "empty page" : "", state.errorBox ? "error box" : "", errs.length ? errs.join(" | ") : "", ms > 5000 ? `slow ${ms} ms` : ""].filter(Boolean);
    if (why.length) out.problems.push(`${label} ${v.name} ${path}: ${why.join("; ")}`);
  }
  await ctx.close();
}
writeFileSync(`${OUT}/result.json`, JSON.stringify(out, null, 1));
await b.close(); await sql.end();
const slow = out.pages.reduce((a, r) => (r.ms > a.ms ? r : a), { ms: 0 });
console.log(`${out.pages.length} pages, slowest ${slow.ms} ms (${slow.account} ${slow.path})`);
console.log(out.problems.length ? `PROBLEMS ${out.problems.length}:\n- ${out.problems.join("\n- ")}` : "PASS: no errors, empty pages, error boxes or sideways scrolling");
