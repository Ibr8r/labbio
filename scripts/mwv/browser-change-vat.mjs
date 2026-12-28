// Run: local server on labbio_mwv_ui (see scripts/mwv/browser.mjs header), then DATABASE_URL=… OUT=docs/review/mwv/browser/change-vat node scripts/mwv/browser-change-vat.mjs
// Browser check for MWV-N6: a change-order amount is labelled as including VAT in the decision window and the contract's changes tab.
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
const r1 = await api(pb, "request.publish", req(`UI check change VAT ${tag}`));
const q1 = await quote(pw, r1.id, "1500");
const aw = await api(pb, "award.accept", { quotationId: q1, confirm: true });
await api(pb, "contract.sign", { id: aw.contractId, confirmRead: true, typedName: "Maryam Buyer" });
await api(pw, "contract.sign", { id: aw.contractId, confirmRead: true, typedName: "Frost Line Owner" });
const proj = await one("SELECT id FROM projects WHERE contractId=?", [aw.contractId]);
if (!proj) throw new Error("no project after both signatures");
await api(pw, "project.start", { id: proj.id });
await api(pw, "project.proposeChange", { projectId: proj.id, description: "Add a third indoor unit in the guest room", priceDelta: "315", timeDeltaDays: 2 });
const LABEL = { ar: "تغيير القيمة (شامل الضريبة)", en: "Price change (incl. VAT)" };
for (const [lang, vp] of [["ar", { width: 1366, height: 900 }], ["en", { width: 1366, height: 900 }], ["ar", { width: 390, height: 844 }]]) {
  const p = await session(BUYER, lang, vp);
  const sfx = `${lang}${vp.width < 500 ? "-mobile" : ""}`;
  // the change orders table sits in the project's delivery tab (opened from the link)
  await p.goto(`/app/projects/${proj.id}?tab=delivery`, { waitUntil: "networkidle", timeout: 45000 });
  const review = p.getByRole("button", { name: lang === "ar" ? "مراجعة القرار" : "Review decision" }).first();
  await review.waitFor({ state: "visible", timeout: 20000 });
  const shown = async () => (await p.locator(`text="${LABEL[lang]}" >> visible=true`).count()) > 0; // the desktop table and the mobile cards both hold the label; only the visible one counts
  const tableLabel = await shown();
  await review.click(); await p.waitForTimeout(500);
  const dialog = p.getByRole("dialog");
  const dialogText = await dialog.innerText();
  await p.screenshot({ path: `${OUT}/project-change-dialog-${sfx}.png` });
  await p.keyboard.press("Escape");
  await p.goto(`/app/contracts/${aw.contractId}`, { waitUntil: "networkidle", timeout: 45000 });
  await p.getByRole("tab", { name: lang === "ar" ? "التغييرات" : "Changes" }).click(); await p.waitForTimeout(400);
  const contractLabel = await shown();
  await p.screenshot({ path: `${OUT}/contract-changes-${sfx}.png` });
  out.push({ step: `change order amount label (${sfx})`, projectTable: tableLabel, dialog: dialogText.includes(LABEL[lang]), contractTab: contractLabel, errs: p.errs, sideways: await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) });
}
writeFileSync(`${OUT}/result.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
await b.close(); await sql.end();
