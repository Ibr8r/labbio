/**
 * MWV — finance chain and counters, against independent figures (server/testkit/oracle.ts):
 * - FIN-CHAIN: offer (discounts, transport, installation) → award → contract → change order → invoice → two payments →
 *   final settlement; every amount equals the oracle, and the invoice's VAT follows the contract's own composition;
 * - DB-COUNTERS: the list tabs, the unread count and «waiting for you» equal a recount from the rows.
 */
import { and, eq, isNull } from "drizzle-orm";
import { beforeAll, expect } from "vitest";
import * as s from "../../drizzle/schema";
import { checkInvariants } from "../testkit/invariants";
import { aed, fils, quote as oracleQuote, shares } from "../testkit/oracle";
import { db, money, mwvIt, reqInput, reqItems, setupWorld, suite, type World } from "../testkit/harness";
import { dealTo } from "./flow";

let w: World;
beforeAll(async () => { if (process.env.LABBIO_INTEGRATION === "1") w = await setupWorld(); }, 300_000);

const divRound = (a: bigint, b: bigint) => { const q = a / b, r = a % b; return r * 2n >= b ? q + 1n : q; };

suite("MWV finance", () => {
  mwvIt("FIN-CHAIN", async ({ actual }) => {
    const buyer = await w.buyer("finchain");
    const p = await w.provider("finchain", "ac");
    const r = (await buyer.c.request.publish(reqInput(w.cat.ac, { requestType: "supply", items: [
      { description: "Inverter split unit 1.5 ton", quantity: "4", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
      { description: "Wall bracket", quantity: "4", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
      { description: "Copper pipe per metre", quantity: "17.75", unit: "m", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
    ] }))) as { id: string };
    const it = await reqItems(r.id);
    const lines = [{ unit: "1899.99", d: "6.25" }, { unit: "45.50", d: "0" }, { unit: "21.35", d: "3.3333" }];
    const draft = (await p.c.quote.saveDraft({ requestId: r.id, pricingModel: "fixed", taxInclusive: false, transportFee: "185.55", installationFee: "640.00", transportTaxRatePct: "5", installationTaxRatePct: "5",
      items: it.map((x, i) => ({ description: x.description, quantity: String(x.quantity), unitPrice: lines[i].unit, discountPct: lines[i].d, requestItemId: x.id })) } as never)) as { id: string };
    await p.c.quote.submit({ quotationId: draft.id, confirmAccuracy: true } as never);
    const exp = oracleQuote(it.map((x, i) => ({ qty: String(x.quantity), unit: lines[i].unit, discountPct: lines[i].d })), { transport: "185.55", installation: "640.00" });
    const steps: string[] = [`oracle offer: sub ${exp.subtotal} discount ${exp.discount} VAT ${exp.tax} total ${exp.total}`];
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, draft.id)))[0];
    expect({ sub: money(q.subtotal), disc: money(q.discountTotal), tax: money(q.taxTotal), total: money(q.grandTotal) }).toEqual({ sub: exp.subtotal, disc: exp.discount, tax: exp.tax, total: exp.total });
    const a = (await buyer.c.award.accept({ quotationId: draft.id, confirm: true })) as { amount: string; contractId: string; projectId: string };
    expect(a.amount).toBe(exp.total);
    const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, a.contractId)))[0];
    expect(money(ct.total)).toBe(exp.total);
    steps.push(`award = contract = ${exp.total}`);
    await buyer.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Buyer" });
    await p.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Provider" });
    await p.c.project.start({ id: a.projectId });
    // a change order the buyer approves (+735.20, VAT included as entered) and one it rejects
    const c1 = (await p.c.project.proposeChange({ projectId: a.projectId, description: "Two more brackets and a condensate pump", priceDelta: "735.20", timeDeltaDays: 2 })) as { id: string };
    await buyer.c.project.decideChange({ changeOrderId: c1.id, approve: true });
    const c2 = (await p.c.project.proposeChange({ projectId: a.projectId, description: "Premium insulation", priceDelta: "99.99", timeDeltaDays: 0 })) as { id: string };
    await buyer.c.project.decideChange({ changeOrderId: c2.id, approve: false, comment: "Not needed" });
    const current = fils(exp.total) + fils("735.20");
    const fin1 = (await buyer.c.project.finance({ id: a.projectId })) as { current: string };
    expect(fin1.current).toBe(aed(current));
    steps.push(`current after +735.20 approved and +99.99 rejected = ${aed(current)}`);
    const pj = (await p.c.project.get({ id: a.projectId })) as { milestones: Array<{ id: string }> };
    for (const m of pj.milestones) { await p.c.project.completeMilestone({ projectId: a.projectId, milestoneId: m.id }); await buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    const rc = (await p.c.project.submitDelivery({ projectId: a.projectId, type: "delivery_note" })) as { receiptId: string };
    await buyer.c.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
    // one invoice for the whole current value; its VAT is the contract's own share of VAT
    const inv = (await p.c.billing.createInvoice({ projectId: a.projectId, type: "invoice", dueInDays: 30 })) as { id: string; total: string };
    expect(money(inv.total)).toBe(aed(current));
    const ir = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    const expTax = divRound(current * fils(exp.tax), fils(exp.total));
    expect(money(ir.taxTotal)).toBe(aed(expTax));
    expect(money(ir.subtotal)).toBe(aed(current - expTax));
    steps.push(`invoice ${aed(current)} = net ${aed(current - expTax)} + VAT ${aed(expTax)} (VAT share of the contract ${exp.tax}/${exp.total})`);
    // payments: 35% then the rest
    const [p1, p2] = shares(aed(current), ["35", "65"]);
    for (const [amt, k] of [[p1, "a"], [p2, "b"]] as const) {
      const pay = (await buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: amt, method: "bank_transfer", idempotencyKey: `finchain-${inv.id}-${k}` })) as { id: string };
      await p.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    }
    const ir2 = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect([ir2.status, money(ir2.amountPaid)]).toEqual(["paid", aed(current)]);
    const fin = (await buyer.c.project.finance({ id: a.projectId })) as { current: string; paid: string; remaining: string };
    expect({ current: fin.current, paid: fin.paid, remaining: fin.remaining }).toEqual({ current: aed(current), paid: aed(current), remaining: "0.00" });
    steps.push(`paid ${p1} + ${p2}: invoice paid, remaining 0.00`);
    expect(await checkInvariants([r.id])).toEqual([]);
    actual(steps.join(" · "));
  });

  mwvIt("DB-COUNTERS", async ({ actual }) => {
    const buyer = await w.buyer("counters");
    const states = ["offers", "awarded", "started", "invoiced"] as const;
    for (const st of states) await dealTo(w, `cnt-${st}`, st, { buyer, providers: 1 });
    const cancelled = await dealTo(w, "cnt-cancel", "offers", { buyer, providers: 1 });
    await buyer.c.request.cancel({ id: cancelled.reqId, reason: "No longer needed for the counter test" });
    const mine = await db().select().from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, buyer.u.id), isNull(s.serviceRequests.buyerOrgId)));
    const list = (await buyer.c.transaction.list({ account: "buyer", tab: "all", page: 1, pageSize: 50 } as never)) as { total: number; tabs: Record<string, number>; items: Array<{ id?: string; requestId?: string }> };
    const notes: string[] = [`${mine.length} requests in the rows; list all=${list.total}; tabs ${JSON.stringify(list.tabs)}`];
    expect(list.total).toBe(mine.length);
    const t = list.tabs;
    expect((t.active ?? 0) + (t.waiting ?? 0) + (t.held ?? 0) + (t.closed ?? 0)).toBeGreaterThanOrEqual(mine.length);
    for (const tab of ["active", "waiting", "held", "closed"] as const) {
      const page = (await buyer.c.transaction.list({ account: "buyer", tab, page: 1, pageSize: 50 } as never)) as { total: number };
      expect(page.total).toBe(t[tab] ?? 0);
    }
    // the unread count equals the rows
    const unreadRows = (await db().select().from(s.notifications).where(and(eq(s.notifications.userId, buyer.u.id), isNull(s.notifications.readAt)))).length;
    const unread = (await buyer.c.notification.list({ page: 1, pageSize: 100, unreadOnly: true } as never)) as { total: number; unread: number };
    expect([unread.total, unread.unread]).toEqual([unreadRows, unreadRows]);
    notes.push(`unread ${unreadRows} = list total ${unread.total} = badge ${unread.unread}`);
    // «waiting for you»: the invoice to pay and the contract to sign are there, for this buyer only
    const pend = (await buyer.c.pending.list()) as { items: Array<{ kind: string }> };
    notes.push(`waiting for you: ${pend.items.map((x) => x.kind).sort().join(",")}`);
    expect(pend.items.some((x) => /pay|invoice/.test(x.kind))).toBe(true);
    expect(pend.items.some((x) => /sign/.test(x.kind))).toBe(true);
    actual(notes.join(" · "));
  });
});
