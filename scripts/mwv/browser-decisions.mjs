// Run: local server on labbio_mwv_ui (see scripts/mwv/browser.mjs header), then DATABASE_URL=… OUT=docs/review/mwv/browser/decisions node scripts/mwv/browser-decisions.mjs
// Browser check for the owner decisions B2 (signing deadline on the contract page) and N5 (new offer after withdrawal).
// Local server on the isolated labbio_mwv_ui database only.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire("/home/user/labbio/package.json");
const { chromium } = require("playwright");
const mysql = require("mysql2/promise");
const BASE = "http://localhost:3100", OUT = process.env.OUT, DBURL = process.env.DATABASE_URL;
if (!/\/labbio_mwv_ui$/.test(DBURL)) throw new Error("isolated labbio_mwv_ui only");
mkdirSync(OUT, { recursive: true });
const sql = await mysql.createConnection(DBURL);
const one = async (s, p = []) => (await sql.query(s, p))[0][0];
const rows = async (s, p = []) => (await sql.query(s, p))[0];
const b = await chromium.launch();
const out = [];
async function session(email, lang = "en", viewport = { width: 1366, height: 900 }) {
  const ctx = await b.newContext({ baseURL: BASE, viewport, deviceScaleFactor: 1 });
  await ctx.addInitScript((l) => localStorage.setItem("labbio-locale", l), lang);
  const p = await ctx.newPage(); p.errs = [];
  p.on("pageerror", (e) => p.errs.push("pageerror " + e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) p.errs.push(`${r.status()} ${r.url().slice(-80)}`); });
  await p.goto("/dev/demo", { waitUntil: "domcontentloaded" });
  if (!(await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email))) throw new Error("login " + email);
  return p;
}
const api = (p, path, input) => p.evaluate(async ([path, input]) => { const r = await fetch(`/api/trpc/${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: input }) }); const j = await r.json(); if (j.error) throw new Error(path + ": " + j.error.json.message); return j.result.data.json; }, [path, input]);
async function look(p, url, name) { await p.goto(url, { waitUntil: "networkidle", timeout: 45000 }); await p.waitForTimeout(500); await p.screenshot({ path: `${OUT}/${name}.png`, fullPage: true }); return p.locator("body").innerText(); }
const BUYER = "maryam.buyer@demo.labbio.test", PROV = "owner.frostline@demo.labbio.test", PROV2 = "owner.desertbreeze@demo.labbio.test";
const cat = await one("SELECT id FROM categories WHERE slug IN ('air-conditioning-installation','air-conditioning-and-refrigeration') LIMIT 1");
const tag = Date.now().toString(36);
const pb = await session(BUYER), pw = await session(PROV), pl = await session(PROV2);
const req = (title) => ({ title, description: "Browser check of the owner decisions: supply and install two split AC units with piping.", categoryId: cat.id, requestType: "service", competitionMode: "rfq", currency: "AED", budget: "9000", budgetVisible: false, emirateCode: "DXB", city: "Dubai", area: "Jumeirah", privateAddress: { line1: "Villa 7", notes: "UI" }, executionMode: "onsite", urgency: "normal", quotesDeadline: new Date(Date.now() + 3 * 86400_000).toISOString(), warrantyMonths: 12, paymentTerms: "On acceptance", siteVisitRequired: false, allowPartialAward: false, visibility: "public", items: [{ description: "Split AC unit 1.5 ton", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }], fieldValues: [], invitedUserIds: [], attachmentIds: [] });
const quote = async (p, rid, price) => { const it = await rows("SELECT id, description, quantity FROM request_items WHERE requestId=?", [rid]); const d = await api(p, "quote.saveDraft", { requestId: rid, pricingModel: "fixed", taxInclusive: false, items: it.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: price, requestItemId: i.id })) }); await api(p, "quote.submit", { quotationId: d.id, confirmAccuracy: true }); return d.id; };

// B2: the buyer signed, the provider did not
const r1 = await api(pb, "request.publish", req(`UI check signing ${tag}`));
const q1 = await quote(pw, r1.id, "1500");
const aw = await api(pb, "award.accept", { quotationId: q1, confirm: true });
await api(pb, "contract.sign", { id: aw.contractId, confirmRead: true, typedName: "Maryam Buyer" });
const curl = `/app/contracts/${aw.contractId}`;
for (const lang of ["ar", "en"]) {
  const p = lang === "en" ? pb : await session(BUYER, "ar");
  const t = await look(p, curl, `contract-before-${lang}`);
  out.push({ step: `contract before deadline (${lang})`, deadlineShown: lang === "en" ? /Sign by/.test(t) : /آخر موعد للتوقيع/.test(t), cancelButton: await p.getByRole("button", { name: lang === "en" ? /^Cancel$/ : /^إلغاء$/ }).isEnabled().catch((e) => "missing"), errs: p.errs });
}
await sql.query("UPDATE contracts SET issuedAt = DATE_SUB(NOW(), INTERVAL 4 DAY) WHERE id=?", [aw.contractId]);
for (const lang of ["ar", "en"]) {
  const p = await session(BUYER, lang);
  const t = await look(p, curl, `contract-after-${lang}`);
  out.push({ step: `contract after deadline (${lang})`, overdueShown: lang === "en" ? /signing deadline passed/.test(t) : /انتهت مهلة التوقيع/.test(t), cancelButton: await p.getByRole("button", { name: lang === "en" ? /^Cancel$/ : /^إلغاء$/ }).isEnabled().catch((e) => "missing"), errs: p.errs });
}
const pm = await session(BUYER, "ar", { width: 390, height: 844 });
await look(pm, curl, "contract-after-ar-mobile"); out.push({ step: "contract after deadline (ar, mobile)", errs: pm.errs, sideways: await pm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });

// N5: a provider withdraws and makes a new offer
const r2 = await api(pb, "request.publish", req(`UI check re-offer ${tag}`));
const q2 = await quote(pl, r2.id, "1600");
await api(pl, "quote.withdraw", { quotationId: q2, reason: "Cannot take this job now" });
for (const lang of ["ar", "en"]) {
  const p = lang === "en" ? pl : await session(PROV2, "ar");
  const t = await look(p, `/provider/quote/${r2.id}`, `reoffer-${lang}`);
  const submit = p.getByRole("button", { name: lang === "en" ? /Submit|Send/i : /قدّم|أرسل|إرسال|تقديم/ }).last();
  out.push({ step: `quote editor after withdrawal (${lang})`, title: lang === "en" ? /Make a new offer after withdrawing/.test(t) : /قدّم عرضاً جديداً بعد السحب/.test(t), prefilled: await p.locator("input[inputmode=decimal], input[type=number]").evaluateAll((els) => els.some((e) => e.value === "1600")).catch(() => null), note: lang === "en" ? /You withdrew your previous offer/.test(t) : /سحبت عرضك السابق/.test(t), submitEnabled: await submit.isEnabled().catch(() => null), errs: p.errs });
}
writeFileSync(`${OUT}/result.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await b.close(); await sql.end();
