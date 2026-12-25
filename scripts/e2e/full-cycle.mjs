// Full buyer↔provider cycle in a real browser, against a dev server with demo data and demo sign-in:
//   APP_ENV=development pnpm seed && pnpm seed:demo   (local database only)
//   LABBIO_ENABLE_DEMO_LOGIN=true pnpm dev
//   BASE=http://localhost:3000 SHOTS=/tmp/shots VIDEO=/tmp/video node scripts/e2e/full-cycle.mjs
// Steps: quick request from the form → 5 offers from 5 providers → private clarification → offers board →
// award (best value, not cheapest) → contract signed by both → milestone → delivery → project completed →
// invoice → payment reported and confirmed (records only; no money moves) → review → final states per side.
// It creates a new request each run, so never point it at production.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const BASE = process.env.BASE ?? "http://localhost:3000";
// it writes requests, offers, contracts and invoices: local or demo servers only
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && process.env.E2E_ALLOW_REMOTE_DEMO !== "1") throw new Error("Refusing to run against " + BASE + " (set E2E_ALLOW_REMOTE_DEMO=1 for a demo deployment, never production)");
async function session(b, email, lang = "ar", opts = {}) {
  const ctx = await b.newContext({ baseURL: BASE, viewport: opts.viewport ?? { width: 1366, height: 900 }, ...(opts.video ? { recordVideo: { dir: opts.video, size: { width: 1366, height: 900 } } } : {}) });
  await ctx.addInitScript((l) => localStorage.setItem("labbio-locale", l), lang);
  const p = await ctx.newPage();
  p.errs = [];
  p.on("pageerror", (e) => p.errs.push(e.message.slice(0, 160)));
  p.on("response", (r) => { if (r.status() >= 500 && r.url().includes("/api/")) p.errs.push(`${r.status()} ${r.url().replace(BASE, "").slice(0, 100)}`); });
  await p.goto("/dev/demo", { waitUntil: "networkidle" });
  const ok = await p.evaluate(async (e) => (await fetch("/api/dev/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e }) })).ok, email);
  if (!ok) throw new Error("login failed " + email);
  return p;
}

const b = await chromium.launch();
const VIDEO = process.env.VIDEO ? { video: process.env.VIDEO } : {};
const SHOTS = process.env.SHOTS;
const shot = (p, n) => (SHOTS ? p.screenshot({ path: `${SHOTS}/${n}.png` }) : Promise.resolve());
const buyer = await session(b, "maryam.buyer@demo.labbio.test", "en", VIDEO);
await buyer.goto("/app/requests/new", { waitUntil: "networkidle" });
await buyer.getByRole("button", { name: "Start a quick request" }).click();
await buyer.waitForTimeout(800);
await buyer.getByRole("textbox", { name: "Search categories" }).fill("air conditioning installation");
await buyer.waitForTimeout(600);
await buyer.getByRole("button", { name: /^Air Conditioning Installation/ }).first().click();
await buyer.waitForTimeout(600);
const TAG = Date.now().toString(36).slice(-5);
const TITLE = `E2E ${TAG} — AC installation for an office, 4 split units`;
await buyer.getByRole("textbox", { name: "Number of units" }).fill("4");
async function pickName(p, name, opt) { await p.getByRole("combobox", { name }).click(); await p.waitForTimeout(250); await p.getByRole("option", { name: opt }).first().click(); await p.waitForTimeout(300); }
async function pick(p, name, nth = 1) { const c = p.getByRole("combobox", { name }); if (await c.evaluate((e) => e.tagName === "SELECT")) await c.selectOption({ index: nth }); else { await c.click(); await p.waitForTimeout(250); await p.getByRole("option").nth(nth).click(); } await p.waitForTimeout(250); }
await pick(buyer, "Type");
await pick(buyer, "Capacity");
await buyer.getByRole("textbox", { name: "Location" }).fill("Business Bay office, 12th floor");
await buyer.getByRole("textbox", { name: "Title" }).fill(TITLE);
await buyer.getByRole("textbox", { name: "Description" }).fill("Supply and install four 1.5-ton inverter split units in a small office in Business Bay, with copper piping, insulation and a test run. Old units must be removed.");
await buyer.getByRole("button", { name: "Next" }).click();
await buyer.waitForTimeout(800);
await pickName(buyer, "Emirate", /^Dubai/);
const city = buyer.getByRole("combobox", { name: "City" });
if (await city.evaluate((e) => e.tagName === "INPUT")) await city.fill("Dubai"); else await pickName(buyer, "City", /Dubai/);
await buyer.getByRole("textbox", { name: "Public area" }).fill("Business Bay");
await buyer.getByRole("textbox", { name: /Private address/ }).fill("Office 1204, Bay Tower");
await buyer.getByRole("spinbutton", { name: "Warranty (months)" }).fill("12");
await buyer.getByRole("button", { name: "Next" }).click();
await buyer.waitForTimeout(800);
await shot(buyer, "01-review");
await buyer.getByRole("button", { name: "Publish request" }).click();
await buyer.getByRole("button", { name: "Confirm publish" }).click();
await buyer.waitForURL(/\/app\/requests\/[0-9A-Z]{26}/, { timeout: 20000 });
const REQ = buyer.url().match(/[0-9A-Z]{26}/)[0];
console.log("published", REQ, TITLE);
await buyer.getByRole("dialog").waitFor({ state: "hidden" }).catch(() => {});
await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(800); await shot(buyer, "02-published");
const PROVS = ["frostline", "desertbreeze", "arcticpro", "oasisair", "coastalhvac"].map((x) => `owner.${x}@demo.labbio.test`);
const pv = [];
for (const e of PROVS) pv.push(await session(b, e, "en", VIDEO));
const p0 = pv[0];
const OFFERS = [
  { price: 3400, install: 600, days: 5, warranty: 24 },
  { price: 2950, install: 400, days: 9, warranty: 12, excl: "Removal of old units" },
  { price: 3900, install: 0, days: 3, warranty: 36, incl: "Supply, installation, piping, insulation, test run, removal of old units" },
  { price: 3100, install: 500, days: 7, warranty: 18 },
  { price: 2800, install: 450, days: 12, warranty: 12, terms: "100% on handover" },
];
async function fillOffer(p, o) {
  await p.getByRole("textbox", { name: "Unit price" }).first().fill(String(o.price));
  await p.getByRole("textbox", { name: "Installation", exact: true }).fill(String(o.install ?? 0));
  await p.getByRole("textbox", { name: "Delivery timeline (days)" }).fill(String(o.days));
  await p.getByRole("textbox", { name: "Warranty (months)" }).fill(String(o.warranty));
  await p.getByRole("textbox", { name: "Payment terms", exact: true }).fill(o.terms ?? "50% on start, 50% on handover");
  await p.getByRole("textbox", { name: "Inclusions" }).fill(o.incl ?? "Supply, installation, copper piping, insulation, test run");
  if (o.excl) await p.getByRole("textbox", { name: "Exclusions" }).fill(o.excl);
}
for (let i = 0; i < pv.length; i++) {
  const p = pv[i];
  await p.goto("/provider/opportunities", { waitUntil: "networkidle" });
  await p.getByRole("link", { name: TITLE }).click();
  await p.getByRole("link", { name: "Submit your offer" }).click();
  await p.getByRole("textbox", { name: "Unit price" }).first().waitFor();
  await fillOffer(p, OFFERS[i]);
  if (i === 0) await shot(p, "03-offer-form");
  await p.getByRole("button", { name: "Submit your offer" }).click();
  await p.getByRole("dialog", { name: "Confirm offer submission" }).getByRole("button", { name: "Submit", exact: true }).click();
  await p.getByRole("dialog").waitFor({ state: "hidden" });
  await p.waitForLoadState("networkidle"); await p.waitForTimeout(600);
  console.log("offer", i + 1, "submitted ->", p.url().replace(/^https?:\/\/[^/]+/, ""));
}
await shot(pv[0], "04-offer-submitted");
// clarification: provider 2 asks privately, the buyer answers
const asker = pv[1];
await asker.goto(`/provider/opportunities/${REQ}`, { waitUntil: "networkidle" });
await asker.getByTestId("ask-buyer").click();
await asker.waitForURL(/\/provider\/messages\/[0-9A-Z]{26}/);
await asker.waitForLoadState("networkidle"); await asker.waitForTimeout(600);
const Q = "Is there an existing drain point near each indoor unit, or should we include condensate pumps?";
const A = "Drain points exist for two units only. Please include condensate pumps for the other two.";
await asker.getByRole("textbox", { name: "Your message" }).fill(Q);
await asker.getByRole("button", { name: "Send" }).click();
await asker.getByText(Q).first().waitFor();
const askTitle = await asker.locator("main h2").nth(1).textContent();
if (/r:\d+/.test(askTitle ?? "")) throw new Error("internal conversation key shown: " + askTitle);
await shot(asker, "05-provider-question");
await buyer.goto("/app/messages", { waitUntil: "networkidle" });
await buyer.getByRole("link", { name: new RegExp(TITLE.slice(0, 10)) }).first().click();
await buyer.getByText(Q).first().waitFor();
await buyer.getByRole("textbox", { name: "Your message" }).fill(A);
await buyer.getByRole("button", { name: "Send" }).click();
await buyer.getByText(A).first().waitFor();
await shot(buyer, "06-buyer-answer");
await asker.reload({ waitUntil: "networkidle" });
await asker.getByText(A).first().waitFor();
// another provider must not see this private thread
await pv[2].goto("/provider/messages", { waitUntil: "networkidle" });
if (await pv[2].getByText(Q).count()) throw new Error("clarification leaked to another provider");
console.log("clarification: asked, answered, private");
await buyer.goto(`/app/requests/${REQ}`, { waitUntil: "networkidle" });
await buyer.getByRole("tab", { name: /Offers/ }).click();
await buyer.getByTestId("offers-board").waitFor();
await buyer.waitForTimeout(800);
const cards = await buyer.getByTestId("offer-card").count();
console.log("offers on the board:", cards);
if (cards !== 5) throw new Error("expected 5 offers, got " + cards);
await buyer.getByTestId("offers-board").scrollIntoViewIfNeeded();
await shot(buyer, "07-offers-board");
const items = await buyer.getByTestId("offer-card").first().textContent();
if (!/Transport & installation/.test(items ?? "")) throw new Error("fees line missing on offer card");
const winner = buyer.getByRole("article", { name: "Provider C" });
await winner.getByRole("button", { name: "Choose & award this offer" }).click();
await buyer.waitForTimeout(600);
await shot(buyer, "08-award-confirm");
await buyer.getByRole("textbox", { name: /Award note/ }).fill("Chosen for the 3-day timeline and 36-month warranty.");
await buyer.getByRole("dialog").getByRole("button", { name: "Award offer" }).click();
await buyer.getByRole("dialog").waitFor({ state: "hidden" });
await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(1000);
console.log("awarded ->", buyer.url().replace(/^https?:\/\/[^/]+/, ""));
await shot(buyer, "09-awarded");
const PRJ = buyer.url().match(/[0-9A-Z]{26}/)[0];
const prov = pv[2];
if (!/Arctic Pro/.test(await buyer.locator("main").textContent())) throw new Error("winner identity not shown to buyer after award");
for (const loser of [pv[0], pv[1], pv[3], pv[4]]) {
  const r = await loser.evaluate(async (id) => (await fetch(`/api/trpc/project.get?input=${encodeURIComponent(JSON.stringify({ json: { id } }))}`)).status, PRJ);
  if (r === 200) throw new Error("a losing provider can open the project");
}
await buyer.locator("main").getByRole("link", { name: "Contract", exact: true }).click();
await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(800);
const ctrText = await buyer.locator("main").textContent();
if (!ctrText.includes(TITLE)) throw new Error("contract page does not show the request title");
const warrantyShown = await buyer.locator("main h3", { hasText: "Warranty (months)" }).locator("xpath=following-sibling::*[1]").textContent();
if (warrantyShown?.trim() !== "36") throw new Error("contract warranty should be the offer's 36 months, got " + warrantyShown);
const CTR = buyer.url().match(/[0-9A-Z]{26}/)[0];
await shot(buyer, "10-contract");
async function sign(p, name) {
  await p.getByRole("button", { name: "Sign", exact: true }).click();
  const dlg = p.getByRole("dialog", { name: "Electronic contract signature" });
  await dlg.getByRole("textbox").fill(name);
  await dlg.getByRole("checkbox").check();
  await dlg.getByRole("button", { name: "Sign", exact: true }).click();
  await dlg.waitFor({ state: "hidden" });
  await p.waitForLoadState("networkidle"); await p.waitForTimeout(600);
}
await sign(buyer, "Maryam Al Hammadi");
await prov.goto(`/provider/contracts/${CTR}`, { waitUntil: "networkidle" });
await sign(prov, "Arctic Pro Technical Services LLC");
await buyer.reload({ waitUntil: "networkidle" }); await buyer.waitForTimeout(600);
const sigs = await buyer.locator("main").textContent();
console.log("contract status:", (sigs.match(/LAB-CTR-\d{4}-\d+\s*(\w+)/) || [])[1], "| buyer signed:", /Client · Signed/.test(sigs), "| provider signed:", /Provider · Signed/.test(sigs));
await shot(buyer, "11-contract-signed");
await prov.goto(`/provider/projects/${PRJ}`, { waitUntil: "networkidle" }); await prov.waitForTimeout(600);
await prov.getByRole("button", { name: "Start work" }).click();
await prov.waitForTimeout(400);
if (await prov.getByRole("dialog").count()) await prov.getByRole("dialog").getByRole("button").filter({ hasText: /Start|Confirm/ }).last().click();
await prov.waitForLoadState("networkidle"); await prov.waitForTimeout(600);
await prov.locator('[data-testid="hub-card-milestones"]').click(); await prov.waitForTimeout(400);
async function confirmIfDialog(p, re = /Confirm|Accept|Submit|Send|Report|Yes|Start/) { await p.waitForTimeout(400); const d = p.getByRole("dialog"); if (await d.count()) { const tb = d.getByRole("textbox"); if (await tb.count()) await tb.first().fill("Work done as agreed; four units installed and tested."); await d.getByRole("button").filter({ hasText: re }).last().click(); await d.waitFor({ state: "hidden" }); } await p.waitForLoadState("networkidle"); await p.waitForTimeout(500); }
await prov.getByRole("button", { name: "Report complete" }).click();
await confirmIfDialog(prov);
await buyer.goto(`/app/projects/${PRJ}`, { waitUntil: "networkidle" });
await buyer.locator('[data-testid="hub-card-milestones"]').click(); await buyer.waitForTimeout(400);
await buyer.getByRole("button", { name: "Review milestone" }).click();
await buyer.getByRole("dialog").getByRole("button", { name: "Accept milestone" }).click();
await buyer.getByRole("dialog").waitFor({ state: "hidden" }); await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(500);
await shot(buyer, "12-milestone-accepted");
await prov.reload({ waitUntil: "networkidle" });
await prov.locator('[data-testid="hub-card-deliveries"], [data-testid="hub-card-changes"]').first().click(); await prov.waitForTimeout(400);
await prov.getByRole("button", { name: "Submit delivery document" }).click();
await prov.getByRole("dialog").getByRole("textbox", { name: "Delivery notes" }).fill("Four split units installed, piping insulated, old units removed, test run passed.");
await prov.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
await prov.getByRole("dialog").waitFor({ state: "hidden" }); await prov.waitForLoadState("networkidle"); await prov.waitForTimeout(500);
await buyer.reload({ waitUntil: "networkidle" });
await buyer.locator('[data-testid="hub-card-deliveries"], [data-testid="hub-card-changes"]').first().click(); await buyer.waitForTimeout(500);
if (await buyer.getByRole("button", { name: "Submit delivery document" }).count()) throw new Error("buyer sees the provider's delivery button");
await buyer.getByRole("button", { name: "Accept / reject" }).click();
await buyer.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
await buyer.getByRole("dialog").waitFor({ state: "hidden" }); await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(700);
const prjStatus = (await buyer.locator("main").textContent()).match(/LAB-PRJ-\d{4}-\d+\s*([A-Za-z ]+?)E2E/)?.[1]?.trim();
console.log("project status after delivery acceptance:", prjStatus);
await shot(buyer, "13-project-completed");
// provider invoices the contract value (labbio records it; no money moves)
await prov.reload({ waitUntil: "networkidle" });
await prov.getByRole("button", { name: "Create invoice" }).click();
await prov.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
await prov.getByRole("dialog").waitFor({ state: "hidden" }); await prov.waitForLoadState("networkidle"); await prov.waitForTimeout(700);
console.log("after invoice ->", prov.url().replace(/^https?:\/\/[^/]+/, ""));
const INV = prov.url().match(/[0-9A-Z]{26}/)[0];
await buyer.goto("/app/invoices", { waitUntil: "networkidle" }); await buyer.waitForTimeout(500);
await buyer.getByRole("row", { name: /LAB-INV/ }).first().click(); await buyer.waitForTimeout(800);
console.log("invoice row opens ->", buyer.url().replace(/^https?:\/\/[^/]+/, ""));
if (!buyer.url().includes(INV)) await buyer.goto(`/app/invoices/${INV}`, { waitUntil: "networkidle" });
await buyer.waitForTimeout(500);
await buyer.getByRole("button", { name: "Report a payment" }).click(); await buyer.waitForTimeout(500);
{ const d = buyer.getByRole("dialog"); await d.getByRole("textbox", { name: /reference/ }).fill("TRX-E2E-0001"); await d.getByRole("button", { name: "Confirm" }).click(); await d.waitFor({ state: "hidden" }); }
await buyer.waitForLoadState("networkidle"); await buyer.waitForTimeout(500);
await prov.goto(`/provider/invoices/${INV}`, { waitUntil: "networkidle" }); await prov.waitForTimeout(600);
if (await prov.getByRole("button", { name: "Report a payment" }).count()) throw new Error("provider sees the buyer's report-payment button");
await prov.getByRole("button", { name: "Confirm / reject" }).click(); await prov.waitForTimeout(500);
{ const d = prov.getByRole("dialog"); await d.getByRole("button", { name: "Confirm" }).click(); await d.waitFor({ state: "hidden" }); }
await prov.waitForLoadState("networkidle"); await prov.waitForTimeout(500);
const invTxt = await prov.locator("main").textContent();
console.log("invoice paid:", /Paid/.test(invTxt), "| payment confirmed:", /Confirmed/.test(invTxt));
await shot(prov, "14-invoice-paid");
await buyer.goto(`/app/projects/${PRJ}`, { waitUntil: "networkidle" });
await buyer.locator('[data-testid="hub-card-invoices"], [data-testid="hub-card-reviews"]').first().click(); await buyer.waitForTimeout(500);
async function review(p, stars, comment) {
  await p.locator('[data-testid="hub-card-invoices"], [data-testid="hub-card-reviews"]').first().click(); await p.waitForTimeout(300);
  await p.getByRole("button", { name: "Leave a review" }).click();
  const d = p.getByRole("dialog", { name: "Leave a review" });
  await d.getByRole("button", { name: `${stars} out of 5` }).click();
  await d.getByRole("textbox", { name: /Comment/ }).fill(comment);
  await d.getByRole("button", { name: "Confirm" }).click(); await d.waitFor({ state: "hidden" });
  await p.waitForLoadState("networkidle"); await p.waitForTimeout(500);
}
await buyer.keyboard.press("Escape"); await buyer.waitForTimeout(300);
await review(buyer, 5, "Fast, clean installation and clear communication.");
await prov.goto(`/provider/projects/${PRJ}`, { waitUntil: "networkidle" });
const provHasReview = await prov.getByRole("button", { name: "Leave a review" }).count();
if (provHasReview) await review(prov, 5, "Clear scope and prompt payment.");
await shot(buyer, "15-reviewed");
// closing state, as each side sees it
await buyer.goto(`/app/requests/${REQ}`, { waitUntil: "networkidle" }); await buyer.waitForTimeout(500);
const reqHead = (await buyer.locator("main").textContent()).slice(0, 400);
const loserView = [];
for (const i of [0, 1, 3, 4]) {
  await pv[i].goto("/provider/quotes", { waitUntil: "networkidle" }); await pv[i].waitForTimeout(400);
  const row = pv[i].getByRole("row", { name: new RegExp(TAG) }).first();
  loserView.push((await row.textContent()).match(/(Submitted|Not selected|Rejected|Lost|Closed|Awarded|Expired|Unsuccessful)[^A]*/)?.[0] ?? (await row.textContent()).slice(0, 120));
}
await prov.goto("/provider/quotes", { waitUntil: "networkidle" }); await prov.waitForTimeout(400);
const winnerView = (await prov.getByRole("row", { name: new RegExp(TAG) }).first().textContent()).slice(0, 160);
console.log("request page head:", reqHead.replace(/\s+/g, " ").slice(0, 200));
console.log("losing providers see:", JSON.stringify(loserView));
console.log("winner sees:", winnerView);
console.log("provider could review the buyer:", provHasReview > 0);
const errs = [buyer, ...pv].flatMap((p) => p.errs);
console.log("page errors / 5xx during the run:", errs.length, JSON.stringify(errs.slice(0, 5)));
console.log("E2E OK");
await b.close();
