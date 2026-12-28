/**
 * MWV — workflow matrix: every choosable request type × every competition mode, from publishing to settlement, through
 * the real API as separate accounts. After each step it checks what each side sees (request, offers board, engine
 * stage, project page and its next actions, «waiting for you», notifications, documents, money against the independent
 * oracle) and, at the end, the scenario's database invariants and that nothing was written twice.
 * Runs only on an isolated database: LABBIO_INTEGRATION=1 APP_ENV=test (see server/testkit/harness.ts).
 */
import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, expect } from "vitest";
import * as s from "../../drizzle/schema";
import { checkInvariants } from "../testkit/invariants";
import { quote as oracleQuote, shares, fils, aed } from "../testkit/oracle";
import { agoSec, caller, db, footprint, inSec, money, mwvIt, passDeadline, quoteFor, reqInput, reqItems, setupWorld, suite, type Caller, type Prov, type World } from "../testkit/harness";

let w: World;
beforeAll(async () => { if (process.env.LABBIO_INTEGRATION === "1") w = await setupWorld(); }, 300_000);

type Kind = "service" | "supply" | "rental" | "recurring";
type Mode = "rfq" | "auction" | "sealed";
const CONTRACT: Record<Kind, string> = { service: "service_contract", recurring: "service_contract", supply: "purchase_order", rental: "rental_agreement" };
const CAT: Record<Kind, string> = { service: "ac", supply: "ac", rental: "scaffold", recurring: "clean" };

/** the request each cell publishes: two lines (one for an auction, which races on one price) */
function inputFor(kind: Kind, mode: Mode, catId: string) {
  const rental = kind === "rental";
  const items = mode === "auction"
    ? [{ description: `MWV ${kind} auction lot`, quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0, ...(rental ? { rentalPeriodValue: 3, rentalPeriodUnit: "month" } : {}) }]
    : [
      { description: `MWV ${kind} line 1`, quantity: "2", unit: rental ? "month" : "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0, ...(rental ? { rentalPeriodValue: 2, rentalPeriodUnit: "month" } : {}) },
      { description: `MWV ${kind} line 2`, quantity: "1", unit: "lot", alternativesAllowed: true, isMandatory: true, sortOrder: 1, ...(rental ? { rentalPeriodValue: 1, rentalPeriodUnit: "month" } : {}) },
    ];
  const over: Record<string, unknown> = { requestType: kind, competitionMode: mode, items, title: `MWV ${kind} by ${mode} ${Date.now().toString(36)}` };
  if (mode === "auction") {
    over.quotesDeadline = inSec(600);
    over.auction = { startAt: agoSec(30), endAt: inSec(600), decrementType: "amount", decrementValue: "10", minBid: "500", maxBid: "9000", antiSnipeEnabled: false, antiSnipeWindowSec: 120, antiSnipeExtendSec: 120, maxExtensions: 0, showBestPrice: true, rulesText: "Decreases of at least AED 10." };
  }
  return reqInput(catId, over);
}

const countNotes = async (c: Caller) => ((await c.notification.list({ page: 1, pageSize: 100, unreadOnly: false } as never)) as { total?: number; items: unknown[] }).total ?? 0;
const pendingKeys = async (c: Caller) => ((await c.pending.list()) as { items: Array<{ key: string; kind: string; path?: string; projectId?: string }> }).items;

/** one full cycle; returns notes for the report */
async function cycle(kind: Kind, mode: Mode, actual: (t: string) => void) {
  const catId = w.cat[CAT[kind]];
  const buyer = await w.buyer(`${kind}-${mode}`);
  const provs: Prov[] = [];
  for (const l of ["A", "B", "C"]) provs.push(await w.provider(`${kind}-${mode}-${l}`, CAT[kind]));
  const pricing = kind === "rental" ? "unit_rental" : "fixed";

  // 1. publish
  const pub = (await buyer.c.request.publish(inputFor(kind, mode, catId))) as { id: string; status: string };
  const reqId = pub.id;
  expect(pub.status).toBe("published");
  const items = await reqItems(reqId);
  // every provider in the category sees it among its opportunities, the request's private address is not in its view
  const opp = (await provs[0].c.request.opportunities({ page: 1, pageSize: 50, dir: "desc" } as never)) as { items: Array<{ id: string }> };
  expect(opp.items.some((x) => x.id === reqId)).toBe(true);
  expect(JSON.stringify(await provs[0].c.request.providerView({ id: reqId }))).not.toContain("Villa 7");
  actual(`published ${reqId.slice(-6)}; seen by providers`);

  // 2. offers / bids — the prices are chosen here, the expected totals come from the oracle
  const prices = [["500.00", "100.00"], ["480.00", "150.00"], ["520.00", "90.00"]];
  const expected = prices.map((p) => oracleQuote([{ qty: items[0].quantity as string, unit: p[0] }, ...(items[1] ? [{ qty: items[1].quantity as string, unit: p[1] }] : [])]));
  const qIds: string[] = [];
  let winner = 0;
  let winningAmount = "";
  if (mode === "auction") {
    const bid = (i: number, amount: string, key: string) => provs[i].c.auction.bid({ requestId: reqId, amount, idempotencyKey: key, confirm: true });
    await bid(0, "3000", `mwv-${reqId}-a0`); await bid(1, "2900", `mwv-${reqId}-b0`); await bid(2, "2950", `mwv-${reqId}-c0`);
    await bid(0, "2800", `mwv-${reqId}-a1`);
    // a replay of the same key returns the first bid and adds nothing
    const again = (await bid(0, "2800", `mwv-${reqId}-a1`)) as { duplicate: boolean };
    expect(again.duplicate).toBe(true);
    const st = (await provs[1].c.auction.state({ requestId: reqId })) as { myRank: number; bestPrice: string };
    expect(Number(st.bestPrice)).toBe(2800);
    expect(st.myRank).toBe(2);
    expect(JSON.stringify(st)).not.toContain(provs[0].displayName);
    winningAmount = "2800.00";
    await passDeadline(reqId);
    await expect(bid(1, "2700", `mwv-${reqId}-late`)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    for (const p of provs) qIds.push((await db().select().from(s.quotations).where(and(eq(s.quotations.requestId, reqId), eq(s.quotations.providerUserId, p.u.id))))[0].id);
    actual("bids 3000/2900/2950 then 2800; replay kept one bid; late bid refused");
  } else {
    for (let i = 0; i < 3; i++) {
      qIds.push(await quoteFor(provs[i].c, reqId, items.map((it, k) => ({ description: it.description, quantity: String(it.quantity), unitPrice: prices[i][k], requestItemId: it.id })), { pricingModel: pricing }));
    }
    // each stored offer equals the oracle
    for (let i = 0; i < 3; i++) {
      const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, qIds[i])))[0];
      expect(money(q.grandTotal)).toBe(expected[i].total);
      expect(money(q.taxTotal)).toBe(expected[i].tax);
    }
    winner = expected.reduce((b, e, i) => (e.totalFils < expected[b].totalFils ? i : b), 0);
    winningAmount = expected[winner].total;
    if (mode === "sealed") {
      const cmp = (await buyer.c.quote.compare({ requestId: reqId })) as { sealed: boolean; count: number };
      expect(cmp.sealed).toBe(true);
      expect(cmp.count).toBe(3);
      for (const e of expected) expect(JSON.stringify(cmp)).not.toContain(e.total);
      await expect(buyer.c.award.accept({ quotationId: qIds[winner], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await passDeadline(reqId);
      expect(((await buyer.c.quote.compare({ requestId: reqId })) as { sealed: boolean }).sealed).toBe(false);
      actual("sealed: count only before the deadline, award refused; opened after");
    }
    // a competitor never sees another provider's price
    const compView = JSON.stringify(await provs[1].c.request.providerView({ id: reqId }));
    expect(compView).not.toContain(expected[0].total);
    actual(`3 offers ${expected.map((e) => e.total).join("/")} = oracle`);
  }

  // 3. award
  const before = { win: await countNotes(provs[winner].c), lose: await countNotes(provs[(winner + 1) % 3].c) };
  const award = (await buyer.c.award.accept({ quotationId: qIds[winner], confirm: true })) as { contractId: string; projectId: string; amount: string; requestStatus: string };
  expect(award.amount).toBe(winningAmount);
  expect(award.requestStatus).toBe("awarded");
  const others = await db().select().from(s.quotations).where(inArray(s.quotations.id, qIds.filter((_, i) => i !== winner)));
  expect(others.every((q) => q.status === "rejected")).toBe(true);
  const ctr = (await buyer.c.contract.get({ id: award.contractId })) as { type: string; total: string; status: string };
  expect(ctr.type).toBe(CONTRACT[kind]);
  expect(money(ctr.total)).toBe(winningAmount);
  expect(ctr.status).toBe("issued");
  expect(await countNotes(provs[winner].c)).toBeGreaterThan(before.win);
  expect(await countNotes(provs[(winner + 1) % 3].c)).toBeGreaterThan(before.lose);
  // both sides are asked to sign («waiting for you») and the project shows the sign action to each
  const pb = (await buyer.c.project.get({ id: award.projectId })) as { status: string; actions: Array<{ key: string }> };
  expect(pb.status).toBe("awaiting_confirmation");
  expect(pb.actions.map((a) => a.key)).toContain("contract.sign");
  expect(((await provs[winner].c.project.get({ id: award.projectId })) as { actions: Array<{ key: string }> }).actions.map((a) => a.key)).toContain("contract.sign");
  expect((await pendingKeys(buyer.c)).some((i) => JSON.stringify(i).includes(award.contractId) || JSON.stringify(i).includes(award.projectId))).toBe(true);
  // the losing provider cannot read the contract or the project
  await expect(provs[(winner + 1) % 3].c.contract.get({ id: award.contractId })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
  await expect(provs[(winner + 1) % 3].c.project.get({ id: award.projectId })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
  actual(`awarded ${winningAmount} (${CONTRACT[kind]}); losers rejected and notified; both asked to sign`);

  // 4. sign, start, milestones, delivery
  const prov = provs[winner];
  await expect(prov.c.project.start({ id: award.projectId })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect((await buyer.c.contract.sign({ id: award.contractId, confirmRead: true, typedName: "MWV Buyer" })).status).toBe("signed_buyer");
  expect((await prov.c.contract.sign({ id: award.contractId, confirmRead: true, typedName: "MWV Provider" })).status).toBe("active");
  await expect(buyer.c.project.start({ id: award.projectId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await prov.c.project.start({ id: award.projectId });
  let pj = (await prov.c.project.get({ id: award.projectId })) as { status: string; milestones: Array<{ id: string; status: string }>; actions: Array<{ key: string }> };
  expect(pj.status).toBe("in_progress");
  for (const m of pj.milestones) {
    await prov.c.project.completeMilestone({ projectId: award.projectId, milestoneId: m.id });
    await buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true });
  }
  const deliveryType = kind === "supply" ? "delivery_note" : "service_receipt";
  const rc = (await prov.c.project.submitDelivery({ projectId: award.projectId, type: deliveryType, notes: "MWV delivered" })) as { receiptId: string };
  const acc = (await buyer.c.project.decideDelivery({ receiptId: rc.receiptId, accept: true })) as { projectStatus: string; requestCompleted: boolean };
  expect(acc.projectStatus).toBe("completed");
  expect(acc.requestCompleted).toBe(true);
  expect(((await buyer.c.request.get({ id: reqId })) as { status: string }).status).toBe("completed");
  actual(`signed both, started, ${pj.milestones.length} milestone(s) accepted, ${deliveryType} accepted → project completed, request completed`);

  // 5. invoice and payments (40% then the rest), with an overpayment refused
  const inv = (await prov.c.billing.createInvoice({ projectId: award.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
  expect(money(inv.total)).toBe(winningAmount);
  await expect(prov.c.billing.createInvoice({ projectId: award.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const [part1, part2] = shares(winningAmount, ["40", "60"]);
  await expect(buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: aed(fils(winningAmount) + 100n), method: "bank_transfer", idempotencyKey: `mwv-over-${reqId}` })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const p1 = (await buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: part1, method: "bank_transfer", reference: "MWV-1", idempotencyKey: `mwv-p1-${reqId}` })) as { id: string };
  await prov.c.billing.confirmPayment({ paymentId: p1.id, accept: true });
  let ig = (await buyer.c.billing.get({ id: inv.id })) as { status: string; amountPaid: string };
  expect(ig.status).toBe("partially_paid");
  expect(money(ig.amountPaid)).toBe(part1);
  const p2 = (await buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: part2, method: "bank_transfer", reference: "MWV-2", idempotencyKey: `mwv-p2-${reqId}` })) as { id: string };
  await prov.c.billing.confirmPayment({ paymentId: p2.id, accept: true });
  ig = (await buyer.c.billing.get({ id: inv.id })) as { status: string; amountPaid: string };
  expect(ig.status).toBe("paid");
  const fin = (await buyer.c.project.finance({ id: award.projectId })) as { current: string; paid: string; remaining: string; owed: string };
  expect(fin.current).toBe(winningAmount);
  expect(fin.paid).toBe(winningAmount);
  expect(fin.remaining).toBe("0.00");
  actual(`invoice ${inv.total}; payments ${part1} + ${part2} confirmed → paid; overpay and second invoice refused`);

  // 6. reviews both ways, once each
  await buyer.c.review.create({ projectId: award.projectId, rating: 5, comment: "MWV good work" });
  await prov.c.review.create({ projectId: award.projectId, rating: 5, comment: "MWV good client" });
  await expect(buyer.c.review.create({ projectId: award.projectId, rating: 4 })).rejects.toBeTruthy();

  // 7. what is left: engine stage, documents, timeline, audit trail, footprint, invariants
  const stB = (await buyer.c.transaction.state({ requestId: reqId } as never)) as Record<string, unknown>;
  const stP = (await prov.c.transaction.state({ requestId: reqId } as never)) as Record<string, unknown>;
  const stageOf = (x: Record<string, unknown>) => JSON.stringify(x).match(/"(phase|stage)":"([a-z_]+)"/)?.[2] ?? "?";
  expect(stageOf(stB)).toBe(stageOf(stP));
  const docs = JSON.stringify(await buyer.c.hub.documents({ id: award.projectId }));
  for (const needle of [award.contractId, inv.id]) expect(docs).toContain(needle);
  const fp = await footprint(reqId);
  expect(fp).toMatchObject({ quotations: 3, awards: 1, contracts: 1, projects: 1, invoices: 1, payments: 2, receipts: 1 });
  if (mode === "auction") expect(fp.bids).toBe(4);
  const moves = await db().select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.requestId, reqId));
  for (const a of ["service_request.status", "contract.status", "project.status", "invoice.status"]) expect(moves.some((m) => m.action === a)).toBe(true);
  expect(await checkInvariants([reqId])).toEqual([]);
  actual(`engine stage ${stageOf(stB)} same for both; documents listed; footprint ${JSON.stringify(fp)}; invariants clean`);
  return { reqId, award, inv };
}

for (const kind of ["service", "supply", "rental", "recurring"] as const) {
  suite(`MWV workflows — ${kind}`, () => {
    for (const mode of ["rfq", "auction", "sealed"] as const) {
      mwvIt(`WF-${kind.toUpperCase()}-${mode.toUpperCase()}`, async ({ actual }) => { await cycle(kind, mode, actual); }, 180_000);
    }
  });
}

suite("MWV workflows — features", () => {
  mwvIt("WF-MULTI-PROVIDER", async ({ actual }) => {
    const buyer = await w.buyer("multi");
    const [pa, pb] = [await w.provider("multi-A", "ac"), await w.provider("multi-B", "ac")];
    const r = (await buyer.c.request.publish(reqInput(w.cat.ac, {
      allowPartialAward: true,
      items: [
        { description: "Line 1 indoor units", quantity: "3", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
        { description: "Line 2 piping", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
        { description: "Line 3 electrical", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
      ],
    }))) as { id: string };
    const it = await reqItems(r.id);
    const lines = (p: string[]) => it.map((x, i) => ({ description: x.description, quantity: String(x.quantity), unitPrice: p[i], requestItemId: x.id }));
    const qa = await quoteFor(pa.c, r.id, lines(["400.00", "300.00", "900.00"]));
    const qb = await quoteFor(pb.c, r.id, lines(["420.00", "350.00", "600.00"]));
    const a1 = (await buyer.c.award.accept({ quotationId: qa, itemIds: [it[0].id, it[1].id], confirm: true })) as { amount: string; requestStatus: string; contractId: string; projectId: string };
    expect(a1.amount).toBe(oracleQuote([{ qty: "3", unit: "400" }, { qty: "1", unit: "300" }]).total);
    expect(a1.requestStatus).toBe("partially_awarded");
    // the same line cannot be awarded twice
    await expect(buyer.c.award.accept({ quotationId: qb, itemIds: [it[1].id], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const a2 = (await buyer.c.award.accept({ quotationId: qb, itemIds: [it[2].id], confirm: true })) as { amount: string; requestStatus: string; contractId: string; projectId: string };
    expect(a2.amount).toBe(oracleQuote([{ qty: "1", unit: "600" }]).total);
    expect(a2.requestStatus).toBe("awarded");
    for (const [p, a] of [[pa, a1], [pb, a2]] as const) {
      await buyer.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Buyer" });
      await p.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Prov" });
      await p.c.project.start({ id: a.projectId });
      const pj = (await p.c.project.get({ id: a.projectId })) as { milestones: Array<{ id: string }> };
      for (const m of pj.milestones) { await p.c.project.completeMilestone({ projectId: a.projectId, milestoneId: m.id }); await buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true }); }
      const rc = (await p.c.project.submitDelivery({ projectId: a.projectId, type: "service_receipt" })) as { receiptId: string };
      const d = (await buyer.c.project.decideDelivery({ receiptId: rc.receiptId, accept: true })) as { requestCompleted: boolean };
      if (a === a1) expect(d.requestCompleted).toBe(false);
      else expect(d.requestCompleted).toBe(true);
      // each provider sees only its own project
      const other = a === a1 ? a2 : a1;
      await expect(p.c.project.get({ id: other.projectId })).rejects.toBeTruthy();
    }
    expect(((await buyer.c.request.get({ id: r.id })) as { status: string }).status).toBe("completed");
    expect(await footprint(r.id)).toMatchObject({ awards: 2, contracts: 2, projects: 2 });
    expect(await checkInvariants([r.id])).toEqual([]);
    actual(`lines 1-2 → A ${a1.amount}, line 3 → B ${a2.amount}; double award of a line refused; completed after both`);
  });

  mwvIt("WF-SUPPLY-INSTALL", async ({ actual }) => {
    const buyer = await w.buyer("supinst");
    const p = await w.provider("supinst", "ac");
    const r = (await buyer.c.request.publish(reqInput(w.cat.ac, { requestType: "supply", items: [
      { description: "AC unit 2 ton", quantity: "3", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
      { description: "Copper pipe, metre", quantity: "12.5", unit: "m", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    ] }))) as { id: string };
    const it = await reqItems(r.id);
    const d = (await p.c.quote.saveDraft({ requestId: r.id, pricingModel: "fixed", taxInclusive: false, transportFee: "120.40", installationFee: "350.00", transportTaxRatePct: "5", installationTaxRatePct: "5",
      items: [{ description: it[0].description, quantity: "3", unitPrice: "2333.33", discountPct: "7.5", requestItemId: it[0].id }, { description: it[1].description, quantity: "12.5", unitPrice: "18.99", requestItemId: it[1].id }] } as never)) as { id: string };
    await p.c.quote.submit({ quotationId: d.id, confirmAccuracy: true } as never);
    const exp = oracleQuote([{ qty: "3", unit: "2333.33", discountPct: "7.5" }, { qty: "12.5", unit: "18.99" }], { transport: "120.40", installation: "350.00" });
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, d.id)))[0];
    expect({ sub: money(q.subtotal), tax: money(q.taxTotal), total: money(q.grandTotal) }).toEqual({ sub: exp.subtotal, tax: exp.tax, total: exp.total });
    // the same offer through the API without fee rates: fees take the offer's rate, like the screen (MWV-N1)
    const p2 = await w.provider("supinst-api", "ac");
    const d2 = (await p2.c.quote.saveDraft({ requestId: r.id, pricingModel: "fixed", taxInclusive: false, transportFee: "120.40", installationFee: "350.00",
      items: [{ description: it[0].description, quantity: "3", unitPrice: "2333.33", discountPct: "7.5", requestItemId: it[0].id }, { description: it[1].description, quantity: "12.5", unitPrice: "18.99", requestItemId: it[1].id }] } as never)) as { id: string };
    const q2 = (await db().select().from(s.quotations).where(eq(s.quotations.id, d2.id)))[0];
    expect({ tax: money(q2.taxTotal), total: money(q2.grandTotal) }).toEqual({ tax: exp.tax, total: exp.total });
    const a = (await buyer.c.award.accept({ quotationId: d.id, confirm: true })) as { amount: string; contractId: string; projectId: string };
    expect(a.amount).toBe(exp.total);
    expect(money(((await buyer.c.contract.get({ id: a.contractId })) as { total: string }).total)).toBe(exp.total);
    await buyer.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "B Signer" });
    await p.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "P Signer" });
    await p.c.project.start({ id: a.projectId });
    const pj = (await p.c.project.get({ id: a.projectId })) as { milestones: Array<{ id: string }> };
    for (const m of pj.milestones) { await p.c.project.completeMilestone({ projectId: a.projectId, milestoneId: m.id }); await buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    const inv = (await p.c.billing.createInvoice({ projectId: a.projectId, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    expect(money(inv.total)).toBe(exp.total);
    const ig = (await buyer.c.billing.get({ id: inv.id })) as { taxTotal?: string; subtotal?: string };
    if (ig.taxTotal != null) expect(money(ig.taxTotal)).toBe(exp.tax);
    expect(await checkInvariants([r.id])).toEqual([]);
    actual(`fees at 5% from the screen and with no fee rate from the API price alike; oracle sub ${exp.subtotal} tax ${exp.tax} total ${exp.total} = offer = award = contract = invoice`);
  });

  mwvIt("WF-URGENT", async ({ actual }) => {
    const buyer = await w.buyer("urgent");
    const p = await w.provider("urgent", "ac");
    await expect(buyer.c.request.publish(reqInput(w.cat.ac, { emergency: true, competitionMode: "sealed" }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const n0 = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.buyerUserId, buyer.u.id))).length;
    expect(n0).toBe(0);
    const r = (await buyer.c.request.publish(reqInput(w.cat.ac, { emergency: true, quotesDeadline: inSec(6 * 3600) }))) as { id: string; status: string };
    expect(r.status).toBe("published");
    const it = await reqItems(r.id);
    const q = await quoteFor(p.c, r.id, it.map((x) => ({ description: x.description, quantity: String(x.quantity), unitPrice: "200.00", requestItemId: x.id })));
    const a = (await buyer.c.award.accept({ quotationId: q, confirm: true })) as { contractId: string };
    expect(a.contractId).toBeTruthy();
    expect(await checkInvariants([r.id])).toEqual([]);
    actual("sealed urgent refused with nothing written; rfq urgent published, offered, awarded");
  });

  mwvIt("WF-COMPANY-ROLES", async ({ actual }) => {
    const co = await w.company("roles", ["procurement", "approver", "finance", "reader"]);
    const p = await w.provider("roles", "ac");
    await co.owner.c.org.saveApprovalPolicy({ orgId: co.orgId, name: "All requests", entityType: "service_request", minAmount: "0", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true } as never);
    await expect(co.members.reader.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(co.members.finance.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const r = (await co.members.procurement.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))) as { id: string; status: string };
    expect(r.status).toBe("pending_approval");
    const ap = ((await co.members.approver.c.org.myApprovals({ orgId: co.orgId })) as Array<{ id: string; entityId: string }>).find((x) => x.entityId === r.id)!;
    await expect(co.members.procurement.c.request.decideApproval({ approvalRequestId: ap.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await co.members.approver.c.request.decideApproval({ approvalRequestId: ap.id, decision: "approved", comment: "ok" });
    expect(((await co.owner.c.request.get({ id: r.id })) as { status: string }).status).toBe("published");
    const it = await reqItems(r.id);
    const q = await quoteFor(p.c, r.id, it.map((x) => ({ description: x.description, quantity: String(x.quantity), unitPrice: "300.00", requestItemId: x.id })));
    await expect(co.members.reader.c.award.accept({ quotationId: q, confirm: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(co.members.finance.c.award.accept({ quotationId: q, confirm: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const a = (await co.owner.c.award.accept({ quotationId: q, confirm: true })) as { contractId: string; projectId: string };
    await expect(co.members.reader.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "Reader Member" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await co.owner.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "Owner" });
    await p.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "P Signer" });
    await p.c.project.start({ id: a.projectId });
    const pj = (await p.c.project.get({ id: a.projectId })) as { milestones: Array<{ id: string }> };
    for (const m of pj.milestones) { await p.c.project.completeMilestone({ projectId: a.projectId, milestoneId: m.id }); await co.owner.c.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    const inv = (await p.c.billing.createInvoice({ projectId: a.projectId, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    await expect(co.members.reader.c.billing.reportPayment({ invoiceId: inv.id, amount: inv.total, method: "bank_transfer", idempotencyKey: `mwv-rd-${r.id}` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const pay = (await co.members.finance.c.billing.reportPayment({ invoiceId: inv.id, amount: inv.total, method: "bank_transfer", idempotencyKey: `mwv-fin-${r.id}` })) as { id: string };
    await p.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    // by design (server/domain/permissions.ts) a reader holds quote.view and reports.view only: invoices are not theirs to open
    await expect(co.members.reader.c.billing.get({ id: inv.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(((await co.members.finance.c.billing.get({ id: inv.id })) as { status: string }).status).toBe("paid");
    expect(await checkInvariants([r.id])).toEqual([]);
    actual("reader/finance cannot publish or award; procurement → pending_approval; self-approval refused; approver approves; owner awards & signs; finance pays and sees the invoice paid; reader refused on invoices (quote.view/reports.view only)");
  });
});

/**
 * Request kinds: what the buyer says they want (purchase, purchase with installation, integrated project, …). Each runs on
 * one of the four request types: the server sets the type from the kind, whatever type the client sent, keeps the kind, and
 * the award gives that type's contract. Kinds with installation add it to what matching looks for.
 */
suite("MWV request kinds", () => {
  mwvIt("WF-KINDS", async ({ actual }) => {
    const { REQUEST_KINDS, typeForKind } = await import("../../shared/requestTypes");
    const notes: string[] = [];
    for (const kind of REQUEST_KINDS) {
      const type = typeForKind(kind) as Kind;
      const buyer = await w.buyer(`kind-${kind}`);
      const prov = await w.provider(`kind-${kind}`, CAT[type]);
      const rental = type === "rental";
      // the client sends a type that does not fit the kind: the kind decides
      const wrong = type === "service" ? "supply" : "service";
      const items = [{ description: `MWV ${kind} line`, quantity: "2", unit: rental ? "month" : "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0, ...(rental ? { rentalPeriodValue: 2, rentalPeriodUnit: "month" } : {}) }];
      const pub = (await buyer.c.request.publish(reqInput(w.cat[CAT[type]], { requestType: wrong, requestKind: kind, items, title: `MWV kind ${kind} ${Date.now().toString(36)}` }))) as { id: string; status: string };
      expect(pub.status).toBe("published");
      const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, pub.id)))[0];
      expect(row.requestType).toBe(type);
      expect(row.requestKind).toBe(kind);
      // the provider in the type's category sees it, and the buyer's view keeps the kind
      const opp = (await prov.c.request.opportunities({ page: 1, pageSize: 50, dir: "desc" } as never)) as { items: Array<{ id: string }> };
      expect(opp.items.some((x) => x.id === pub.id)).toBe(true);
      expect(((await buyer.c.request.get({ id: pub.id })) as { requestKind: string | null }).requestKind).toBe(kind);
      const it = await reqItems(pub.id);
      const q = await quoteFor(prov.c, pub.id, it.map((x) => ({ description: x.description, quantity: String(x.quantity), unitPrice: "250.00", requestItemId: x.id })), { pricingModel: rental ? "unit_rental" : "fixed" });
      const a = (await buyer.c.award.accept({ quotationId: q, confirm: true })) as { contractId: string };
      const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, a.contractId)))[0];
      expect(ct.type).toBe(CONTRACT[type]);
      expect(await checkInvariants([pub.id])).toEqual([]);
      notes.push(`${kind}→${type}/${ct.type}`);
    }
    actual(`${REQUEST_KINDS.length} kinds published with a mismatched type: the server set the kind's type, kept the kind, matched a provider of that type, awarded the right contract: ${notes.join(", ")}; invariants clean`);
  }, 300_000);
});

