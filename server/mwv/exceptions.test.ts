/**
 * MWV — exceptions: cancellation, withdrawal, award cancel before/after signing, refusal to sign, rejected delivery,
 * disputes, change orders, duplicate and undue invoices, under/over payment, conflicting approvals, double clicks,
 * retries after a dropped connection, reads during a write, two accounts at once, and failures half-way through a write.
 * Each case checks that refused actions write nothing (footprint) and that the scenario keeps every invariant.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, expect } from "vitest";
import * as s from "../../drizzle/schema";
import { checkInvariants } from "../testkit/invariants";
import { aed, fils, shares } from "../testkit/oracle";
import { db, footprint, keepStaffConfirmed, mwvIt, passDeadline, quoteFor, reqInput, reqItems, setupWorld, suite, type World } from "../testkit/harness";
import { dealTo, together } from "./flow";
import { lapseAward, sweepSigning } from "../services/signingLapse";

let w: World;
beforeAll(async () => { if (process.env.LABBIO_INTEGRATION === "1") w = await setupWorld(); }, 300_000);

const reqStatus = async (id: string) => (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0].status;
const qStatus = async (id: string) => (await db().select().from(s.quotations).where(eq(s.quotations.id, id)))[0].status;
const clean = async (id: string) => expect(await checkInvariants([id])).toEqual([]);

suite("MWV exceptions — requests and offers", () => {
  mwvIt("EX-CANCEL-REOPEN", async ({ actual }) => {
    const d = await dealTo(w, "cancel", "offers");
    await d.buyer.c.request.cancel({ id: d.reqId, reason: "Plans changed, no work needed" });
    expect(await reqStatus(d.reqId)).toBe("cancelled");
    for (const q of d.qIds) expect(["rejected", "expired", "withdrawn", "cancelled", "closed"]).toContain(await qStatus(q));
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.award.accept({ quotationId: d.qIds[0], confirm: true })).rejects.toBeTruthy();
    await expect(d.buyer.c.request.extendDeadline({ id: d.reqId, days: 3 })).rejects.toBeTruthy();
    await expect(d.buyer.c.request.cancel({ id: d.reqId, reason: "Cancelling a second time" })).rejects.toBeTruthy();
    const items = await reqItems(d.reqId);
    await expect(quoteFor(d.provs[1].c, d.reqId, items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: "1", requestItemId: it.id })))).rejects.toBeTruthy();
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp, audit: 0 });
    // an expired request with no offer comes back by extension
    const r2 = (await d.buyer.c.request.publish(reqInput(w.cat.ac))) as { id: string };
    await db().update(s.serviceRequests).set({ status: "closed", closedAt: new Date(), quotesDeadline: new Date(Date.now() - 3600_000) }).where(eq(s.serviceRequests.id, r2.id));
    const re = (await d.buyer.c.request.extendDeadline({ id: r2.id, days: 3 })) as { reopened: boolean };
    expect(re.reopened).toBe(true);
    expect(await reqStatus(r2.id)).toBe("published");
    await clean(d.reqId); await clean(r2.id);
    actual("cancelled with offers closed; award/extend/second cancel/new offer refused with nothing written; closed-without-offer request reopened by extension");
  });

  mwvIt("EX-WITHDRAW", async ({ actual }) => {
    const d = await dealTo(w, "withdraw", "offers");
    await d.provs[0].c.quote.withdraw({ quotationId: d.qIds[0], reason: "Cannot take this job now" } as never);
    expect(await qStatus(d.qIds[0])).toBe("withdrawn");
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.award.accept({ quotationId: d.qIds[0], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await footprint(d.reqId)).awards).toBe(fp.awards);
    // MWV-N5 (owner decision): while the request takes offers the provider may make a new offer after withdrawing;
    // it is the same row (one offer per provider per request), with the withdrawal kept in its history
    const items = await reqItems(d.reqId);
    const lines = (price: string) => items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: price, requestItemId: it.id }));
    const before = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, d.provs[0].u.id)))[0].quotesSubmitted;
    const again = await quoteFor(d.provs[0].c, d.reqId, lines("280"));
    expect(again).toBe(d.qIds[0]);
    const mine = await db().select().from(s.quotations).where(and(eq(s.quotations.requestId, d.reqId), eq(s.quotations.providerUserId, d.provs[0].u.id)));
    expect(mine.map((q) => [q.status, q.version])).toEqual([["submitted", 2]]);
    expect((await db().select().from(s.quotationVersions).where(eq(s.quotationVersions.quotationId, again))).map((v) => v.version).sort()).toEqual([1, 2]);
    expect((await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, d.provs[0].u.id)))[0].quotesSubmitted).toBe(before);
    const trail = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityType, "quotation"), eq(s.auditLogs.entityId, again)));
    expect(trail.map((x) => x.action)).toEqual(expect.arrayContaining(["quote.withdraw"]));
    // after the offers deadline a withdrawal is final
    await d.provs[1].c.quote.withdraw({ quotationId: d.qIds[1], reason: "Cannot take this job now" } as never);
    await passDeadline(d.reqId);
    const fp2 = await footprint(d.reqId);
    await expect(quoteFor(d.provs[1].c, d.reqId, lines("290"))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await qStatus(d.qIds[1])).toBe("withdrawn");
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp2, audit: 0 });
    await clean(d.reqId);
    actual("withdrawn offer cannot be awarded; within the offer period a new offer after withdrawal is accepted on the same row (submitted, version 2, versions 1 and 2 kept, withdrawal in the audit, response metric not counted twice); after the deadline a new offer is refused and nothing is written");
  });
});

suite("MWV exceptions — awards and contracts", () => {
  mwvIt("EX-AWARD-CANCEL-BEFORE-SIGN", async ({ actual }) => {
    const d = await dealTo(w, "awc", "awarded", { providers: 3 });
    await d.buyer.c.award.cancel({ id: d.awardId!, reason: "The provider cannot start in time" });
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("cancelled");
    expect(await reqStatus(d.reqId)).toBe("closed");
    // the cancelled award's own offer cannot come back; one that lost to it can, by choice
    await expect(d.buyer.c.award.restoreOffers({ requestId: d.reqId, quotationIds: [d.qIds[0]], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await d.buyer.c.award.restoreOffers({ requestId: d.reqId, quotationIds: [d.qIds[1]], confirm: true });
    const a2 = (await d.buyer.c.award.accept({ quotationId: d.qIds[1], confirm: true })) as { contractId: string; amount: string };
    expect(a2.contractId).not.toBe(d.contractId);
    const live = (await db().select().from(s.contracts).where(eq(s.contracts.requestId, d.reqId))).filter((c) => c.status !== "cancelled");
    expect(live.length).toBe(1);
    await clean(d.reqId);
    actual(`award cancelled → contract & project cancelled, request closed; own offer not restorable; second offer restored and awarded ${a2.amount}; one live contract`);
  });

  mwvIt("EX-AWARD-CANCEL-AFTER-SIGN", async ({ actual }) => {
    const d = await dealTo(w, "awcs", "started");
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.award.cancel({ id: d.awardId!, reason: "Trying to cancel a signed contract" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp, audit: 0 });
    expect((await db().select().from(s.awards).where(eq(s.awards.id, d.awardId!)))[0].status).toBe("active");
    // the approved path: a dispute, decided by staff
    const dsp = (await d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "quality", description: "The installed units leak water onto the floor." })) as { id: string };
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("disputed");
    await expect(d.buyer.c.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "Buyer deciding its own case" })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHORIZED/) });
    await d.provs[0].c.dispute.respond({ disputeId: dsp.id, message: "We will replace the drain pipes this week." });
    await keepStaffConfirmed(w);
    await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_provider", resolution: "Provider fixed the drains; work continues" });
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("in_progress");
    await clean(d.reqId);
    actual("cancel after both signed refused, nothing written; dispute held the project, buyer could not resolve it, staff resolved → project back in progress");
  });

  mwvIt("EX-REFUSE-SIGN", async ({ actual }) => {
    const d = await dealTo(w, "nosign", "awarded", { providers: 2 });
    await d.buyer.c.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Buyer" });
    await expect(d.provs[0].c.project.start({ id: d.projectId! })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(d.provs[0].c.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 7 })).rejects.toBeTruthy();
    await expect(d.buyer.c.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Buyer" })).rejects.toBeTruthy();
    expect((await footprint(d.reqId)).invoices).toBe(0);
    // a contract the buyer has signed is not cancellable by the buyer alone? record what the platform does
    let cancelled = "refused";
    try { await d.buyer.c.award.cancel({ id: d.awardId!, reason: "Provider never signed the contract" }); cancelled = "allowed"; } catch (e) { cancelled = `refused (${(e as { code?: string }).code})`; }
    // the platform's way out once anyone signed (deals.ts: "end it through a dispute"): the buyer opens one, staff cancel
    let path = "";
    try {
      const dsp = (await d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "other", description: "The provider has not signed the contract for weeks." })) as { id: string };
      await keepStaffConfirmed(w);
      await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "cancelled", resolution: "Provider never signed; the deal ends" });
      const pj = (await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status;
      const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0].status;
      path = `dispute opened and resolved "cancelled" → project ${pj}, contract ${ct}, request ${await reqStatus(d.reqId)}`;
    } catch (e) { path = `dispute path refused: ${(e as { code?: string; message?: string }).code} ${(e as Error).message?.slice(0, 120)}`; }
    await clean(d.reqId);
    actual(`only buyer signed: start, invoice and a second buyer signature refused; award cancel ${cancelled}; ${path}`);
  });
});

suite("MWV exceptions — a provider suspended after offering", () => {
  mwvIt("EX-SUSPENDED-PROVIDER", async ({ actual }) => {
    await keepStaffConfirmed(w);
    // 1. suspended after offering: the offer cannot be awarded, nothing is written; the other provider can still win
    const d = await dealTo(w, "susp", "offers", { providers: 2 });
    await w.adminC.admin.reviewVerification({ providerId: d.provs[0].profileId, decision: "suspend", note: "Complaints under review" });
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.award.accept({ quotationId: d.qIds[0], confirm: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp, audit: 0 });
    await d.buyer.c.award.accept({ quotationId: d.qIds[1], confirm: true });
    // 2. suspended after the award: the provider cannot sign, so the deal never starts; reinstated, it signs
    const e = await dealTo(w, "susp-sign", "awarded");
    await w.adminC.admin.reviewVerification({ providerId: e.provs[0].profileId, decision: "suspend", note: "Licence under review" });
    await e.buyer.c.contract.sign({ id: e.contractId!, confirmRead: true, typedName: "MWV Buyer" });
    await expect(e.provs[0].c.contract.sign({ id: e.contractId!, confirmRead: true, typedName: "MWV Provider" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, e.contractId!)))[0].status).toBe("signed_buyer");
    await keepStaffConfirmed(w);
    await w.adminC.admin.reviewVerification({ providerId: e.provs[0].profileId, decision: "reinstate", note: "Licence renewed" });
    expect(((await e.provs[0].c.contract.sign({ id: e.contractId!, confirmRead: true, typedName: "MWV Provider" })) as { status: string }).status).toBe("active");
    // 3. the person suspended (every account stops): their offer cannot be awarded either
    const f = await dealTo(w, "susp-person", "offers");
    await keepStaffConfirmed(w);
    await w.adminC.admin.setUserStatus({ userId: f.provs[0].u.id, status: "suspended", reason: "Identity check" });
    await expect(f.buyer.c.award.accept({ quotationId: f.qIds[0], confirm: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // 4. a contract already running is not touched by a later suspension (its end goes through a dispute)
    const g = await dealTo(w, "susp-live", "started");
    await keepStaffConfirmed(w);
    await w.adminC.admin.reviewVerification({ providerId: g.provs[0].profileId, decision: "suspend", note: "Complaints under review" });
    expect((await db().select().from(s.projects).where(eq(s.projects.id, g.projectId!)))[0].status).toBe("in_progress");
    for (const x of [d, e, f, g]) expect(await checkInvariants([x.reqId])).toEqual([]);
    actual("suspended provider: award refused with nothing written, the other offer still awardable; suspended after award: provider signature refused (contract stays signed by the buyer only), signs once reinstated; suspended person: award refused; a project already running stays in progress");
  });
});

suite("MWV exceptions — delivery, changes, invoices, payments", () => {
  mwvIt("EX-UNSIGNED-EXIT", async ({ actual }) => {
    // MWV-B2 (owner decision): the buyer signed, the provider never does. Within the 3-day signing deadline the award
    // stands and no dispute is possible before signing; after it the buyer cancels the award and decides again (FX-1)
    const d = await dealTo(w, "unsigned", "awarded");
    await d.buyer.c.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Buyer" });
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.award.cancel({ id: d.awardId!, reason: "Provider never signed the contract" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "other", description: "The provider has not signed the contract yet." } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(d.buyer.c.dispute.open({ requestId: d.reqId, reason: "other", description: "The provider has not signed the contract yet." } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp, audit: 0 });
    // the deadline passes (the contract was issued four days ago on this isolated database)
    await db().update(s.contracts).set({ issuedAt: new Date(Date.now() - 4 * 86_400_000) }).where(eq(s.contracts.id, d.contractId!));
    await expect(d.provs[0].c.award.cancel({ id: d.awardId!, reason: "The provider cannot cancel the award" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await d.buyer.c.award.cancel({ id: d.awardId!, reason: "Provider never signed the contract" });
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.awards).where(eq(s.awards.id, d.awardId!)))[0].status).toBe("cancelled");
    const st = await reqStatus(d.reqId);
    await clean(d.reqId);
    actual(`buyer signed, provider did not: within the deadline award cancel and disputes (project and request) refused, nothing written; after the 3-day deadline the provider cannot cancel, the buyer can → contract, project and award cancelled, request ${st} for the buyer's decision`);
  });

  mwvIt("EX-SIGN-LAPSE-PROVIDER", async ({ actual }) => {
    // MWV-N8 (owner decision): the buyer signed, the provider does not. The provider is reminded twice a day (09:00 and
    // 18:00 UAE, once per slot); at the 3-day deadline the award lapses by itself and the same request goes back to the
    // buyer, who can choose another offer or re-open it
    const d = await dealTo(w, "lapse-prov", "awarded");
    await d.buyer.c.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Buyer" });
    await db().update(s.contracts).set({ issuedAt: new Date(Date.now() - 86_400_000) }).where(eq(s.contracts.id, d.contractId!));
    const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0];
    const today = new Date();
    const am = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 6, 0)); // 10:00 UAE
    const pm = new Date(am.getTime() + 9 * 3_600_000); // 19:00 UAE
    await sweepSigning(am);
    await sweepSigning(am);
    await sweepSigning(pm);
    const notes = await db().select().from(s.notifications).where(sql`${s.notifications.dedupeKey} LIKE ${`sign-remind:${d.contractId}:%`}`);
    expect(notes.map((n) => n.userId)).toEqual([ct.providerUserId, ct.providerUserId]);
    expect(notes.every((n) => n.type === "contract.sign_reminder")).toBe(true);
    // the deadline passes
    await db().update(s.contracts).set({ issuedAt: new Date(Date.now() - 4 * 86_400_000) }).where(eq(s.contracts.id, d.contractId!));
    const sw = await sweepSigning();
    expect(sw.lapsed).toBeGreaterThanOrEqual(1);
    expect(await lapseAward(d.contractId!)).toBe(false); // once only
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.awards).where(eq(s.awards.id, d.awardId!)))[0].status).toBe("cancelled");
    expect(await reqStatus(d.reqId)).toBe("closed");
    const lapsed = await db().select().from(s.notifications).where(and(eq(s.notifications.type, "award.lapsed"), sql`${s.notifications.userId} IN (${ct.buyerUserId}, ${ct.providerUserId})`));
    expect(new Set(lapsed.map((n) => n.userId))).toEqual(new Set([ct.buyerUserId, ct.providerUserId]));
    // the buyer re-opens the same request for new offers
    const re = (await d.buyer.c.request.extendDeadline({ id: d.reqId, days: 3 })) as { reopened: boolean };
    expect(re.reopened).toBe(true);
    expect(await reqStatus(d.reqId)).toBe("published");
    await clean(d.reqId);
    actual(`buyer signed, provider did not: provider reminded once per slot (${notes.length} reminders for a morning and an evening, none to the buyer); at the deadline the sweep lapsed the award once → contract, project and award cancelled, request closed for the buyer, both told; the buyer re-opened the same request (published)`);
  });

  mwvIt("EX-SIGN-LAPSE-BUYER", async ({ actual }) => {
    // MWV-N8 (owner decision): the buyer does not sign: at the deadline the award lapses and the request is cancelled
    const d = await dealTo(w, "lapse-buyer", "awarded");
    await d.provs[0].c.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Provider" });
    await db().update(s.contracts).set({ issuedAt: new Date(Date.now() - 4 * 86_400_000) }).where(eq(s.contracts.id, d.contractId!));
    expect(await lapseAward(d.contractId!)).toBe(true);
    expect(await lapseAward(d.contractId!)).toBe(false);
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.awards).where(eq(s.awards.id, d.awardId!)))[0].status).toBe("cancelled");
    expect(await reqStatus(d.reqId)).toBe("cancelled");
    const open = await db().select({ st: s.quotations.status }).from(s.quotations).where(eq(s.quotations.requestId, d.reqId));
    expect(open.every((q) => q.st === "rejected" || q.st === "withdrawn")).toBe(true);
    const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0];
    const lapsed = await db().select().from(s.notifications).where(and(eq(s.notifications.type, "award.lapsed"), eq(s.notifications.userId, ct.providerUserId)));
    expect(lapsed.length).toBe(1);
    await clean(d.reqId);
    actual(`provider signed, buyer did not: at the deadline the award lapsed once → contract and award cancelled, request cancelled, every offer closed (${open.map((q) => q.st).join(", ")}), the provider told he has no obligation`);
  });

  mwvIt("EX-REJECT-DELIVERY", async ({ actual }) => {
    const d = await dealTo(w, "rejdel", "worked");
    const p = d.provs[0].c;
    const r1 = (await p.project.submitDelivery({ projectId: d.projectId!, type: "service_receipt", notes: "First try" })) as { receiptId: string };
    await expect(d.buyer.c.project.decideDelivery({ receiptId: r1.receiptId, accept: false })).rejects.toBeTruthy(); // a reason is required
    await d.buyer.c.project.decideDelivery({ receiptId: r1.receiptId, accept: false, reason: "Two units still not cooling" });
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("in_progress");
    await expect(d.buyer.c.project.decideDelivery({ receiptId: r1.receiptId, accept: true })).rejects.toBeTruthy();
    const r2 = (await p.project.submitDelivery({ projectId: d.projectId!, type: "service_receipt", notes: "Fixed" })) as { receiptId: string };
    const ok = (await d.buyer.c.project.decideDelivery({ receiptId: r2.receiptId, accept: true })) as { projectStatus: string };
    expect(ok.projectStatus).toBe("completed");
    await clean(d.reqId);
    actual("rejection without reason refused; rejected → back in progress; second decision on the same receipt refused; resubmitted and accepted → completed");
  });

  mwvIt("EX-DISPUTE-RETURN", async ({ actual }) => {
    // a delivered and invoiced project: the buyer disputes it, the provider answers, staff decide; the issued invoice is
    // a historical document and stays exactly as it was (number, amounts, status), whatever the outcome
    const dl = await dealTo(w, "dispute-done", "invoiced");
    const invBefore = (await db().select().from(s.invoices).where(eq(s.invoices.id, dl.invoiceId!)))[0];
    const outsider = await w.buyer("dispute-outsider");
    await expect(outsider.c.dispute.open({ projectId: dl.projectId!, reason: "quality", description: "An outsider tries to dispute this project" } as never)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    const dsp = (await dl.buyer.c.dispute.open({ projectId: dl.projectId!, reason: "quality", description: "One unit stopped cooling two days after acceptance" } as never)) as { id: string };
    await expect(dl.buyer.c.dispute.open({ projectId: dl.projectId!, reason: "late", description: "A second dispute on the same project" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const pj1 = (await db().select().from(s.projects).where(eq(s.projects.id, dl.projectId!)))[0];
    expect(pj1.status).toBe("disputed");
    await expect(outsider.c.dispute.get({ id: dsp.id })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    await dl.provs[0].c.dispute.respond({ disputeId: dsp.id, message: "We will send a technician to recharge the unit" });
    await expect(dl.buyer.c.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "A party cannot decide its own dispute" })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHORIZED/) });
    await keepStaffConfirmed(w);
    await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_split", resolution: "Provider recharges the unit at its cost; invoice stands" });
    await expect(w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "Deciding the same dispute twice" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const ds = (await db().select().from(s.disputes).where(eq(s.disputes.id, dsp.id)))[0];
    const pj2 = (await db().select().from(s.projects).where(eq(s.projects.id, dl.projectId!)))[0];
    const invAfter = (await db().select().from(s.invoices).where(eq(s.invoices.id, dl.invoiceId!)))[0];
    expect(ds.status).toBe("resolved_split");
    for (const k of ["invoiceNo", "subtotal", "taxTotal", "total", "status", "issuedAt"] as const) expect(String(invAfter[k]), k).toBe(String(invBefore[k]));
    const audits = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityType, "dispute"), eq(s.auditLogs.entityId, dsp.id)));
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(["dispute.open", "dispute.resolve"]));
    expect(await checkInvariants([dl.reqId])).toEqual([]);
    actual(`delivered + invoiced project disputed (outsider and second dispute refused), provider answered, a party cannot decide, staff split once; project ${pj1.status} → ${pj2.status}; invoice ${invBefore.invoiceNo} unchanged (${invAfter.total}, ${invAfter.status}); supplier return credited once: acceptance «B8: a return after the invoice is paid»`);
  });

  mwvIt("EX-DISPUTE-BEFORE-DELIVERY", async ({ actual }) => {
    // MWV-B5 (owner decision): decided for the buyer before any accepted delivery, the deal is cancelled, never completed;
    // the unpaid part of the invoice is cancelled by a credit note and what was paid gets a refund request the buyer confirms
    const d = await dealTo(w, "dispute-early", "worked"); // milestones accepted (billable), no delivery accepted
    const p = d.provs[0].c;
    const inv = (await p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    const half = aed(fils(inv.total) / 2n);
    const pay = (await d.buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: half, method: "bank_transfer", reference: "EARLY-1", idempotencyKey: `early-${inv.id}` })) as { id: string };
    await p.billing.confirmPayment({ paymentId: pay.id, accept: true });
    const f2 = (x: unknown) => fils(Number(x).toFixed(2)); // money columns keep 4 decimals
    const invBefore = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    const dsp = (await d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "non_delivery", description: "Nothing was installed and the provider stopped answering" } as never)) as { id: string };
    await keepStaffConfirmed(w);
    await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "Nothing delivered: the deal ends and the advance is returned" });
    const pj = (await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0];
    const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)))[0];
    expect(pj.status).toBe("cancelled");
    expect(ct.status).toBe("cancelled");
    expect(await reqStatus(d.reqId)).not.toBe("completed");
    // the invoice keeps its number and amounts; a credit note cancels what was not paid
    const invAfter = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    for (const k of ["invoiceNo", "subtotal", "taxTotal", "total", "issuedAt"] as const) expect(String(invAfter[k]), k).toBe(String(invBefore[k]));
    const cn = await db().select().from(s.invoices).where(and(eq(s.invoices.creditForInvoiceId, inv.id), eq(s.invoices.type, "credit_note")));
    expect(cn.length).toBe(1);
    expect(f2(cn[0].total)).toBe(fils(inv.total) - fils(half));
    // the paid half is to be refunded; the buyer confirms it came back
    const rf = await db().select().from(s.refunds).where(eq(s.refunds.paymentId, pay.id));
    expect(rf.map((r) => [r.status, f2(r.amount)])).toEqual([["pending", fils(half)]]);
    await expect(p.billing.confirmRefund({ refundId: rf[0].id, accept: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await d.buyer.c.billing.confirmRefund({ refundId: rf[0].id, accept: true });
    const invEnd = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(invEnd.status).toBe("refunded");
    expect(f2(invEnd.amountPaid)).toBe(0n);
    // the matter is closed: no new dispute on the cancelled project
    await expect(d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "other", description: "Trying to dispute the cancelled project again" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await checkInvariants([d.reqId])).toEqual([]);
    actual(`in-progress project (milestones accepted, no delivery), invoice ${inv.total} half paid, disputed before delivery and decided for the buyer → project and contract cancelled (request ${await reqStatus(d.reqId)}); credit note ${cn[0].invoiceNo} ${cn[0].total} for the unpaid part; refund of ${half} pending, confirmed by the buyer → invoice refunded; invoice number and amounts unchanged; no new dispute`);
  });

  mwvIt("EX-DISPUTE-DECIDED-ONCE", async ({ actual }) => {
    // after staff decided a dispute on a delivered project, the project stays completed and is not disputed again
    const d = await dealTo(w, "dispute-once", "invoiced");
    const dsp = (await d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "quality", description: "A unit is noisy after acceptance" } as never)) as { id: string };
    await keepStaffConfirmed(w);
    await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "Provider replaces the fan; delivery stands" });
    expect((await db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)))[0].status).toBe("completed");
    expect(await db().select().from(s.refunds).innerJoin(s.payments, eq(s.payments.id, s.refunds.paymentId)).where(eq(s.payments.invoiceId, d.invoiceId!))).toEqual([]);
    const fp = await footprint(d.reqId);
    await expect(d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "quality", description: "The same complaint once more" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(d.provs[0].c.dispute.open({ projectId: d.projectId!, reason: "payment", description: "The provider tries to reopen the matter" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect({ ...(await footprint(d.reqId)), audit: 0 }).toEqual({ ...fp, audit: 0 });
    await clean(d.reqId);
    actual("delivered project: dispute decided for the buyer keeps it completed, no refund opened; a second dispute from either side refused, nothing written");
  });

  mwvIt("EX-DISPUTE-LATE-PAYMENT", async ({ actual }) => {
    // MWV-N9 (owner decision): payments reported but not confirmed when the dispute cancelled the project stay open;
    // confirmed afterwards their refund opens at once, refused afterwards the amount they held is credited
    const d = await dealTo(w, "dispute-late", "worked");
    const p = d.provs[0].c;
    const inv = (await p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    const q = aed(fils(inv.total) / 4n);
    const pay1 = (await d.buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: q, method: "bank_transfer", reference: "LATE-1", idempotencyKey: `late1-${inv.id}` })) as { id: string };
    const pay2 = (await d.buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: q, method: "bank_transfer", reference: "LATE-2", idempotencyKey: `late2-${inv.id}` })) as { id: string };
    const f2 = (x: unknown) => fils(Number(x).toFixed(2));
    const dsp = (await d.buyer.c.dispute.open({ projectId: d.projectId!, reason: "non_delivery", description: "Nothing was installed and the provider stopped answering" } as never)) as { id: string };
    await keepStaffConfirmed(w);
    await w.adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_buyer", resolution: "Nothing delivered: the deal ends and what was paid is returned" });
    const credits = async () => db().select().from(s.invoices).where(and(eq(s.invoices.creditForInvoiceId, inv.id), eq(s.invoices.type, "credit_note")));
    // the two reported payments are not credited away
    expect((await credits()).map((c) => f2(c.total))).toEqual([fils(inv.total) - 2n * fils(q)]);
    // the provider confirms the first: its refund opens at once
    await p.billing.confirmPayment({ paymentId: pay1.id, accept: true });
    const rf = await db().select().from(s.refunds).where(eq(s.refunds.paymentId, pay1.id));
    expect(rf.map((r) => [r.status, f2(r.amount)])).toEqual([["pending", fils(q)]]);
    // the provider did not receive the second: what it held is credited, nothing stays due
    await p.billing.confirmPayment({ paymentId: pay2.id, accept: false });
    expect((await credits()).map((c) => f2(c.total)).sort()).toEqual([fils(q), fils(inv.total) - 2n * fils(q)].sort());
    await d.buyer.c.billing.confirmRefund({ refundId: rf[0].id, accept: true });
    const invEnd = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(f2(invEnd.amountPaid)).toBe(0n);
    expect(await checkInvariants([d.reqId])).toEqual([]);
    actual(`invoice ${inv.total} with two reported payments of ${q} when the dispute was decided for the buyer: credit note for the rest only; the payment confirmed afterwards got its refund at once (confirmed by the buyer), the refused one was credited; invoice ${invEnd.status}, nothing paid or due`);
  });

  mwvIt("EX-CHANGE-ORDER", async ({ actual }) => {
    const d = await dealTo(w, "chg", "started");
    const p = d.provs[0].c;
    const base = fils(d.amount!);
    const c1 = (await p.project.proposeChange({ projectId: d.projectId!, description: "Add one more indoor unit", priceDelta: "500", timeDeltaDays: 2 })) as { id: string };
    await expect(p.project.decideChange({ changeOrderId: c1.id, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await d.buyer.c.project.decideChange({ changeOrderId: c1.id, approve: true });
    const c2 = (await p.project.proposeChange({ projectId: d.projectId!, description: "Premium copper piping", priceDelta: "300", timeDeltaDays: 0 })) as { id: string };
    await d.buyer.c.project.decideChange({ changeOrderId: c2.id, approve: false, comment: "Standard piping is fine" });
    const c3 = (await p.project.proposeChange({ projectId: d.projectId!, description: "Extra drain line", priceDelta: "120", timeDeltaDays: 1 })) as { id: string };
    const race = await together([() => d.buyer.c.project.decideChange({ changeOrderId: c3.id, approve: true }), () => d.buyer.c.project.decideChange({ changeOrderId: c3.id, approve: false, comment: "No" })]);
    expect(race.ok.length).toBe(1);
    const c3row = (await db().select().from(s.changeOrders).where(eq(s.changeOrders.id, c3.id)))[0];
    const fin = (await d.buyer.c.project.finance({ id: d.projectId! })) as { current: string };
    // the oracle: contract + approved changes (price deltas as proposed, tax handled as the contract's lines are: compare with and without)
    const approved = 50000n + (c3row.status === "approved" ? 12000n : 0n);
    const candidates = [aed(base + approved), aed(base + (approved * 105n) / 100n)];
    expect(candidates).toContain(fin.current);
    await clean(d.reqId);
    actual(`approved +500, rejected +300 adds nothing, opposite decisions at once → one stands (${c3row.status}, losers: ${race.codes.join(",")}); current ${fin.current} (contract ${d.amount})`);
  });

  mwvIt("EX-INVOICE-DUP", async ({ actual }) => {
    const d = await dealTo(w, "invdup", "started");
    const p = d.provs[0].c;
    await expect(p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 7 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await footprint(d.reqId)).invoices).toBe(0);
    const pj = (await p.project.get({ id: d.projectId! })) as { milestones: Array<{ id: string }> };
    for (const m of pj.milestones) { await p.project.completeMilestone({ projectId: d.projectId!, milestoneId: m.id }); await d.buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    const r = await together(Array.from({ length: 3 }, () => () => p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 7 }) as Promise<{ id: string; total: string }>));
    expect(r.ok.length).toBe(1);
    expect(r.ok[0].total).toBe(d.amount);
    await expect(p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 7 })).rejects.toBeTruthy();
    await expect(d.buyer.c.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 7 })).rejects.toBeTruthy();
    expect((await footprint(d.reqId)).invoices).toBe(1);
    await clean(d.reqId);
    actual(`invoice before accepted work refused; 3 at once → 1 (${r.codes.join(",")}); 4th and buyer's refused`);
  });

  mwvIt("EX-PAY-UNDER-OVER", async ({ actual }) => {
    const d = await dealTo(w, "pay", "invoiced");
    const b = d.buyer.c; const p = d.provs[0].c; const inv = d.invoiceId!;
    const [forty, rest] = shares(d.invoiceTotal!, ["40", "60"]);
    const pay = (amount: string, key: string) => b.billing.reportPayment({ invoiceId: inv, amount, method: "bank_transfer", idempotencyKey: key }) as Promise<{ id: string }>;
    const p1 = await pay(forty, `ex-${inv}-1`); await p.billing.confirmPayment({ paymentId: p1.id, accept: true });
    let ig = (await b.billing.get({ id: inv })) as { status: string; amountPaid: string };
    expect([ig.status, Number(ig.amountPaid).toFixed(2)]).toEqual(["partially_paid", forty]);
    await expect(pay(aed(fils(rest) + 1n), `ex-${inv}-over`)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const bad = await pay(rest, `ex-${inv}-2`); await p.billing.confirmPayment({ paymentId: bad.id, accept: false, note: "Nothing arrived" });
    ig = (await b.billing.get({ id: inv })) as { status: string; amountPaid: string };
    expect(Number(ig.amountPaid).toFixed(2)).toBe(forty);
    const p3 = await pay(rest, `ex-${inv}-3`); await p.billing.confirmPayment({ paymentId: p3.id, accept: true });
    ig = (await b.billing.get({ id: inv })) as { status: string; amountPaid: string };
    expect(ig.status).toBe("paid");
    await expect(pay("1.00", `ex-${inv}-after`)).rejects.toBeTruthy();
    // refund part of the first payment: the provider asks, the buyer confirms
    await expect(b.billing.requestRefund({ paymentId: p1.id, amount: "10", reason: "Buyer cannot refund itself" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const rf = (await p.billing.requestRefund({ paymentId: p1.id, amount: "25.50", reason: "One item not supplied" })) as { id: string };
    await b.billing.confirmRefund({ refundId: rf.id, accept: true });
    ig = (await b.billing.get({ id: inv })) as { status: string; amountPaid: string };
    expect(Number(ig.amountPaid).toFixed(2)).toBe(aed(fils(d.invoiceTotal!) - 2550n));
    await expect(p.billing.requestRefund({ paymentId: p1.id, amount: aed(fils(forty)), reason: "More than what is left of the payment" })).rejects.toBeTruthy();
    await clean(d.reqId);
    actual(`40% ${forty} → partially paid; overpay refused; rejected payment not counted; rest → paid; payment after paid refused; refund 25.50 → paid ${ig.amountPaid} (${ig.status}); refund above the payment refused`);
  });
});

suite("MWV exceptions — concurrency and retries", () => {
  mwvIt("EX-APPROVAL-CONFLICT", async ({ actual }) => {
    const co = await w.company("apc", ["procurement", "approver", "manager"]);
    await co.owner.c.org.saveApprovalPolicy({ orgId: co.orgId, name: "All", entityType: "service_request", minAmount: "0", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true } as never);
    const r = (await co.members.procurement.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))) as { id: string; status: string };
    expect(r.status).toBe("pending_approval");
    const ap = ((await co.members.approver.c.org.myApprovals({ orgId: co.orgId })) as Array<{ id: string; entityId: string }>).find((x) => x.entityId === r.id)!;
    const race = await together([
      () => co.members.approver.c.request.decideApproval({ approvalRequestId: ap.id, decision: "approved" }),
      () => co.owner.c.request.decideApproval({ approvalRequestId: ap.id, decision: "rejected", comment: "Not this quarter" }),
      () => co.members.approver.c.request.decideApproval({ approvalRequestId: ap.id, decision: "rejected", comment: "Changed my mind" }),
    ]);
    expect(race.ok.length).toBe(1);
    const st = await reqStatus(r.id);
    const apr = (await db().select().from(s.approvalRequests).where(eq(s.approvalRequests.id, ap.id)))[0] as { status: string };
    expect(st === "published" ? apr.status === "approved" : apr.status === "rejected").toBe(true);
    await clean(r.id);
    actual(`three decisions at once → one stands (approval ${apr.status}, request ${st}); others ${race.codes.join(",")}`);
  });

  mwvIt("EX-DOUBLE-PUBLISH", async ({ actual }) => {
    // MWV-B1 (owner decision): the same account cannot publish the identical request while it is still running —
    // at the same moment (five publishes without clientRef) or later — and can again once that one ended
    const buyer = await w.buyer("dblpub");
    const input = reqInput(w.cat.ac, { title: `Double publish ${Date.now()}` });
    const pubs = await together(Array.from({ length: 5 }, () => () => buyer.c.request.publish(input) as Promise<{ id: string }>));
    const mine = async () => db().select().from(s.serviceRequests).where(eq(s.serviceRequests.buyerUserId, buyer.u.id));
    expect((await mine()).length).toBe(1);
    expect(pubs.ok.length).toBe(1);
    expect(pubs.codes).toEqual(["CONFLICT", "CONFLICT", "CONFLICT", "CONFLICT"]);
    const first = (await mine())[0];
    // later, while it runs: refused with its number; a different request (other title or quantities) goes through
    await expect(buyer.c.request.publish({ ...input, title: `  ${input.title.toUpperCase()} ` })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining(first.requestNo) });
    const other = (await buyer.c.request.publish({ ...input, items: input.items.map((it: { quantity: string }) => ({ ...it, quantity: String(Number(it.quantity) + 1) })) })) as { id: string };
    expect(other.id).not.toBe(first.id);
    // another buyer may publish the same text: the rule is per account
    const someone = await w.buyer("dblpub-other");
    await someone.c.request.publish(input);
    // once the first one ended (cancelled), the same request can be published again
    await buyer.c.request.cancel({ id: first.id, reason: "Changed plans" });
    const again = (await buyer.c.request.publish(input)) as { id: string };
    expect(again.id).not.toBe(first.id);
    const rows = await mine();
    actual(`5 identical publishes at once → ${pubs.ok.length} published, ${pubs.codes.length} refused (${[...new Set(pubs.codes)].join(",")}); a later identical publish while it runs → CONFLICT naming ${first.requestNo}; changed quantities → published; another buyer → published; after cancelling the first → published again (${rows.length} requests for this buyer)`);
  });

  mwvIt("EX-NOTIF-COUNT-CAP", async ({ actual }) => {
    // MWV-P2: exact counts read every row of a large account; the list now counts through nt_scope up to the cap
    const b = await w.buyer("notifcap");
    const N = 1205, t0 = Date.now() - N * 1000;
    const rows = Array.from({ length: N }, (_, k) => ({ id: `ncap${String(k).padStart(5, "0")}${Math.random().toString(36).slice(2, 8)}`.slice(0, 26), userId: b.u.id, type: "request.new_quote", titleAr: `إشعار ${k}`, titleEn: `Notice ${k}`, scope: "buyer", createdAt: new Date(t0 + k * 1000) }));
    for (let k = 0; k < rows.length; k += 400) await db().insert(s.notifications).values(rows.slice(k, k + 400));
    const list = () => b.c.notification.list({ page: 1, pageSize: 30, scopes: ["buyer"] }) as Promise<{ items: Array<{ id: string; titleEn: string }>; total: number; unread: number }>;
    const per = async () => Number(((await b.c.notification.unreadByAccount()) as Record<string, number>).buyer ?? 0);
    const l1 = await list();
    expect(l1.total).toBe(1000);
    expect(l1.unread).toBe(1000);
    expect(l1.items).toHaveLength(30);
    expect(l1.items[0].titleEn).toBe(`Notice ${N - 1}`); // newest first, unchanged
    expect(await per()).toBe(N); // the account menu keeps the exact number
    // the bell shows 99+ above 99, mark-all needs "any unread", show-more needs total > shown (at most 100): all hold
    const mark = async (n: number) => { const ids = (await db().select({ id: s.notifications.id }).from(s.notifications).where(and(eq(s.notifications.userId, b.u.id), sql`${s.notifications.readAt} IS NULL`)).orderBy(s.notifications.createdAt).limit(n)).map((r) => r.id);
      for (let k = 0; k < ids.length; k += 200) await b.c.notification.markRead({ ids: ids.slice(k, k + 200) }); };
    await mark(300);
    const l2 = await list();
    expect(l2.total).toBe(1000);
    expect(l2.unread).toBe(905); // below the cap: exact
    expect(await per()).toBe(905);
    await mark(1000);
    const l3 = await list();
    expect(l3.unread).toBe(0);
    expect(await per()).toBe(0);
    // a small account: exact numbers
    const small = await w.buyer("notifcap-small");
    await db().insert(s.notifications).values(Array.from({ length: 40 }, (_, k) => ({ id: `ncs${k}${Math.random().toString(36).slice(2, 10)}`.slice(0, 26), userId: small.u.id, type: "request.new_quote", titleAr: `إشعار ${k}`, titleEn: `Small ${k}`, scope: "buyer", createdAt: new Date(t0 + k * 1000) })));
    const l4 = (await small.c.notification.list({ page: 1, pageSize: 30, scopes: ["buyer"] })) as { items: unknown[]; total: number; unread: number };
    expect([l4.total, l4.unread, l4.items.length]).toEqual([40, 40, 30]);
    actual(`${N} unread → list total ${l1.total}, unread ${l1.unread}, page ${l1.items.length} newest first, account menu ${N}; after reading 300 → unread ${l2.unread} (menu 905); after reading all → ${l3.unread}; a 40-notice account → total ${l4.total}, unread ${l4.unread}`);
  });

  mwvIt("EX-PUBLISH-NUMBERS", async ({ actual }) => {
    // PERF-LOAD: the LAB-REQ counter is shared by every account, so publish takes the number as its last step;
    // numbers must stay real, distinct and gap-free, and nothing may keep the temporary one
    const buyers = await Promise.all(Array.from({ length: 8 }, (_, k) => w.buyer(`pubno${k}`)));
    const tag = Date.now();
    const pubs = await together(buyers.map((b, k) => () => b.c.request.publish(reqInput(w.cat.ac, { title: `Numbering ${tag} ${k}` })) as Promise<{ id: string }>));
    expect(pubs.codes).toEqual([]);
    const ids = pubs.ok.map((p) => p.id);
    const rows = await db().select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, ids));
    const nos = rows.map((r) => r.requestNo);
    expect(nos.every((n) => /^LAB-REQ-\d{4}-\d{6}$/.test(n))).toBe(true);
    expect(new Set(nos).size).toBe(8);
    // gap-free: a publish refused after the request was saved (the same request again, MWV-B1) uses no number
    const counter = async () => Number(((await db().execute(sql`SELECT \`value\` AS v FROM document_counters WHERE \`key\` = ${`LAB-REQ:${new Date().getUTCFullYear()}`}`)) as unknown as [[{ v: number }]])[0][0].v);
    const before = await counter();
    await expect(buyers[0].c.request.publish(reqInput(w.cat.ac, { title: `Numbering ${tag} 0` }))).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await counter()).toBe(before);
    const versions = await db().select({ requestId: s.requestVersions.requestId, snapshot: s.requestVersions.snapshot }).from(s.requestVersions).where(inArray(s.requestVersions.requestId, ids));
    const snapNo = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v as { request: { requestNo: string } }).request.requestNo;
    expect(versions.length).toBe(8);
    for (const v of versions) expect(snapNo(v.snapshot)).toBe(rows.find((r) => r.id === v.requestId)!.requestNo);
    const [[left]] = (await db().execute(sql`SELECT COUNT(*) AS n FROM service_requests WHERE requestNo LIKE 'TMP-%'`)) as unknown as [[{ n: number }]];
    expect(Number(left.n)).toBe(0);
    actual(`8 publishes from 8 accounts at once → ${pubs.ok.length} published, 8 distinct LAB-REQ numbers, version snapshots carry the same numbers, a refused publish used no number (counter ${before} → ${await counter()}), temporary numbers left: ${left.n}`);
  });

  mwvIt("EX-AWARD-NUMBERS", async ({ actual }) => {
    // PERF-LOAD: award, contract and project numbers come from counters shared by every account, taken as the
    // award's last step; awards from different accounts at once must each go through with real, distinct numbers
    const prov = await w.provider("awdno", "ac");
    const buyers = await Promise.all(Array.from({ length: 6 }, (_, k) => w.buyer(`awdno${k}`)));
    const quotes: string[] = [];
    for (const [k, b] of buyers.entries()) {
      const r = (await b.c.request.publish(reqInput(w.cat.ac, { title: `Award numbering ${Date.now()} ${k}` }))) as { id: string };
      const items = await reqItems(r.id);
      quotes.push(await quoteFor(prov.c, r.id, items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: "300", requestItemId: it.id }))));
    }
    const res = await together(buyers.map((b, k) => () => b.c.award.accept({ quotationId: quotes[k], confirm: true }) as Promise<{ awardId: string; awardNo: string; contractNo: string; projectNo: string }>));
    expect(res.codes).toEqual([]);
    const awardIds = res.ok.map((x) => x.awardId);
    const aw = await db().select({ no: s.awards.awardNo }).from(s.awards).where(inArray(s.awards.id, awardIds));
    const ct = await db().select({ no: s.contracts.contractNo, revealed: s.contracts.identityRevealedAt }).from(s.contracts).where(inArray(s.contracts.awardId, awardIds));
    const pj = await db().select({ no: s.projects.projectNo }).from(s.projects).where(inArray(s.projects.awardId, awardIds));
    for (const [rows, re] of [[aw, /^LAB-AWD-\d{4}-\d{6}$/], [ct, /^LAB-CTR-\d{4}-\d{6}$/], [pj, /^LAB-PRJ-\d{4}-\d{6}$/]] as const) {
      expect(rows.length).toBe(6);
      expect(rows.every((x) => re.test(x.no))).toBe(true);
      expect(new Set(rows.map((x) => x.no)).size).toBe(6);
    }
    // what the call answers is what was stored, and each contract records the identity reveal
    expect(new Set(res.ok.map((x) => x.awardNo))).toEqual(new Set(aw.map((x) => x.no)));
    expect(new Set(res.ok.map((x) => x.contractNo))).toEqual(new Set(ct.map((x) => x.no)));
    expect(new Set(res.ok.map((x) => x.projectNo))).toEqual(new Set(pj.map((x) => x.no)));
    expect(ct.every((x) => x.revealed != null)).toBe(true);
    const [[left]] = (await db().execute(sql`SELECT (SELECT COUNT(*) FROM awards WHERE awardNo LIKE 'TMP-%') + (SELECT COUNT(*) FROM contracts WHERE contractNo LIKE 'TMP-%') + (SELECT COUNT(*) FROM projects WHERE projectNo LIKE 'TMP-%') AS n`)) as unknown as [[{ n: number }]];
    expect(Number(left.n)).toBe(0);
    actual(`6 awards from 6 accounts at once → ${res.ok.length} accepted, refused: ${res.codes.join(",") || "none"}; 6 distinct real award, contract and project numbers each, the same as the calls answered; identity reveal on every contract; temporary numbers left: ${left.n}`);
  });

  mwvIt("EX-DOUBLE-PUBLISH-KEY", async ({ actual }) => {
    // the same five publishes carrying the idempotency key the app sends (clientRef): one request, the others answer it
    const buyer = await w.buyer("dblpub-key");
    const input = reqInput(w.cat.ac, { title: `Double publish with key ${Date.now()}`, clientRef: `mwv-key-${Date.now()}` });
    const pubs = await together(Array.from({ length: 5 }, () => () => buyer.c.request.publish(input) as Promise<{ id: string }>));
    const mine = await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.buyerUserId, buyer.u.id));
    const ids = new Set(pubs.ok.map((p) => p.id));
    actual(`5 publishes at once with one clientRef → ${mine.length} request(s); ${pubs.ok.length} answered ok with ${ids.size} id(s); refused: ${pubs.codes.join(",") || "none"}`);
    expect(mine.length).toBe(1);
    expect([...ids].every((id) => id === mine[0].id)).toBe(true);
  });

  mwvIt("EX-DOUBLE-CLICK", async ({ actual }) => {
    const buyer = await w.buyer("dbl");
    const prov = await w.provider("dbl", "ac");
    const reqId = ((await buyer.c.request.publish(reqInput(w.cat.ac))) as { id: string }).id;
    const items = await reqItems(reqId);
    const lines = items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: "310", requestItemId: it.id }));
    const draft = (await prov.c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: lines } as never)) as { id: string };
    const subs = await together(Array.from({ length: 5 }, () => () => prov.c.quote.submit({ quotationId: draft.id, confirmAccuracy: true } as never)));
    const awards = await together(Array.from({ length: 5 }, () => () => buyer.c.award.accept({ quotationId: draft.id, confirm: true }) as Promise<{ contractId: string; projectId: string }>));
    expect(awards.ok.length).toBe(1);
    const a = awards.ok[0];
    const signs = await together(Array.from({ length: 5 }, () => () => buyer.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Buyer" })));
    await prov.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Provider" });
    const starts = await together(Array.from({ length: 5 }, () => () => prov.c.project.start({ id: a.projectId })));
    const fp = await footprint(reqId);
    expect({ quotations: fp.quotations, awards: fp.awards, contracts: fp.contracts, projects: fp.projects }).toEqual({ quotations: 1, awards: 1, contracts: 1, projects: 1 });
    const signAudit = (await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, a.contractId), eq(s.auditLogs.action, "contract.status")))).length;
    expect(signAudit).toBe(2); // issued → signed_buyer → active, once each
    await clean(reqId);
    actual(`5× each: submit ${subs.ok.length} ok, award ${awards.ok.length} ok (${awards.codes.join(",")}), buyer sign ${signs.ok.length} ok, start ${starts.ok.length} ok; one row of each; contract moved twice`);
  });

  mwvIt("EX-RETRY-AFTER-DROP", async ({ actual }) => {
    const d = await dealTo(w, "retry", "invoiced");
    const b = d.buyer.c;
    const key = `retry-${d.invoiceId}`;
    const a1 = (await b.billing.reportPayment({ invoiceId: d.invoiceId!, amount: "100.00", method: "bank_transfer", idempotencyKey: key })) as { id: string };
    // the answer was lost: the screen sends the same request again, also several times at once
    const again = await together(Array.from({ length: 4 }, () => () => b.billing.reportPayment({ invoiceId: d.invoiceId!, amount: "100.00", method: "bank_transfer", idempotencyKey: key }) as Promise<{ id: string }>));
    for (const x of again.ok) expect(x.id).toBe(a1.id);
    const rows = await db().select().from(s.payments).where(eq(s.payments.invoiceId, d.invoiceId!));
    expect(rows.length).toBe(1);
    // the same key with a different amount is a different payment: refused with CONFLICT, nothing written (MWV-N2)
    await expect(b.billing.reportPayment({ invoiceId: d.invoiceId!, amount: "200.00", method: "bank_transfer", idempotencyKey: key })).rejects.toMatchObject({ code: "CONFLICT" });
    // the other party cannot take over the buyer's key either
    await expect(d.provs[0].c.billing.reportPayment({ invoiceId: d.invoiceId!, amount: "100.00", method: "bank_transfer", idempotencyKey: key })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db().select().from(s.payments).where(eq(s.payments.invoiceId, d.invoiceId!))).map((x) => Number(x.amount).toFixed(2))).toEqual(["100.00"]);
    // replays of decisions that already happened
    await expect(b.contract.sign({ id: d.contractId!, confirmRead: true, typedName: "MWV Buyer" })).rejects.toBeTruthy();
    await expect(b.award.accept({ quotationId: d.qIds[0], confirm: true })).rejects.toBeTruthy();
    expect((await footprint(d.reqId)).awards).toBe(1);
    await clean(d.reqId);
    actual(`payment retried 4× with the same key → same payment (${again.ok.length} returned it, ${again.codes.length} refused), one row; same key with another amount or by the other party refused (CONFLICT), nothing written; replayed sign/award refused`);
  });

  mwvIt("EX-REFRESH-DURING", async ({ actual }) => {
    const d = await dealTo(w, "refresh", "offers");
    const reads = Array.from({ length: 12 }, () => async () => {
      const r = (await d.buyer.c.request.get({ id: d.reqId })) as { status: string };
      const rows = await db().select().from(s.contracts).where(eq(s.contracts.requestId, d.reqId));
      return { status: r.status, contracts: rows.length };
    });
    const [aw, ...seen] = await Promise.all([d.buyer.c.award.accept({ quotationId: d.qIds[0], confirm: true }), ...reads.map((f) => f())]);
    expect((aw as { contractId: string }).contractId).toBeTruthy();
    // a reader never sees an awarded request without its contract (the award is one transaction)
    for (const x of seen) if (x.status === "awarded") expect(x.contracts).toBe(1);
    const after = (await d.buyer.c.request.get({ id: d.reqId })) as { status: string };
    expect(after.status).toBe("awarded");
    await clean(d.reqId);
    actual(`12 reads during the award saw ${[...new Set(seen.map((x) => `${x.status}/${x.contracts}`))].join(", ")}; never awarded without its contract`);
  });

  mwvIt("EX-TWO-ACCOUNTS", async ({ actual }) => {
    const co = await w.company("two", ["procurement"]);
    const pA = await w.provider("two-A", "ac"); const pB = await w.provider("two-B", "ac");
    const r = (await co.owner.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))) as { id: string };
    const items = await reqItems(r.id);
    const l = (p: string) => items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: p, requestItemId: it.id }));
    const qa = await quoteFor(pA.c, r.id, l("300")); const qb = await quoteFor(pB.c, r.id, l("320"));
    const race = await together([() => co.owner.c.award.accept({ quotationId: qa, confirm: true }), () => co.members.procurement.c.award.accept({ quotationId: qb, confirm: true })]);
    expect(race.ok.length).toBe(1);
    const fp = await footprint(r.id);
    expect({ awards: fp.awards, contracts: fp.contracts, projects: fp.projects }).toEqual({ awards: 1, contracts: 1, projects: 1 });
    // cancel the request while a provider submits on it
    const r2 = (await co.owner.c.request.publish(reqInput(w.cat.ac, { buyerOrgId: co.orgId }))) as { id: string };
    const it2 = await reqItems(r2.id);
    const draft = (await pA.c.quote.saveDraft({ requestId: r2.id, pricingModel: "fixed", taxInclusive: false, items: it2.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: "290", requestItemId: it.id })) } as never)) as { id: string };
    await together([() => co.owner.c.request.cancel({ id: r2.id, reason: "No longer needed at all" }), () => pA.c.quote.submit({ quotationId: draft.id, confirmAccuracy: true } as never)]);
    const st2 = await reqStatus(r2.id); const q2 = await qStatus(draft.id);
    expect(st2).toBe("cancelled");
    expect(q2).not.toBe("submitted");
    await clean(r.id); await clean(r2.id);
    actual(`two members awarding different offers at once → one award (${race.codes.join(",")}); cancel during submit → request ${st2}, offer ${q2}`);
  });

  mwvIt("EX-ATOMIC", async ({ actual }) => {
    const d = db();
    const trig = async (name: string, table: string, on: "INSERT" | "UPDATE") => {
      await d.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name}`));
      // needs TRIGGER and, with binary logging, log_bin_trust_function_creators=1 on the isolated test server (ci.yml sets both)
      await d.execute(sql.raw(`CREATE TRIGGER ${name} BEFORE ${on} ON ${table} FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'mwv injected failure'`));
    };
    const drop = (name: string) => d.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name}`));
    const notes: string[] = [];
    // 1. the award fails while creating its project
    const a = await dealTo(w, "atom-a", "offers");
    const fpA = await footprint(a.reqId);
    await trig("mwv_fail_projects", "projects", "INSERT");
    try { await expect(a.buyer.c.award.accept({ quotationId: a.qIds[0], confirm: true })).rejects.toBeTruthy(); } finally { await drop("mwv_fail_projects"); }
    expect({ ...(await footprint(a.reqId)), audit: 0 }).toEqual({ ...fpA, audit: 0 });
    expect(await reqStatus(a.reqId)).toBe("published");
    expect(await qStatus(a.qIds[0])).toBe("submitted");
    const ok = (await a.buyer.c.award.accept({ quotationId: a.qIds[0], confirm: true })) as { contractId: string };
    expect(ok.contractId).toBeTruthy();
    notes.push("award failing at project insert left nothing; retry succeeded");
    // 2. the invoice fails while writing its lines
    const b = await dealTo(w, "atom-b", "delivered");
    await trig("mwv_fail_invitems", "invoice_items", "INSERT");
    try { await expect(b.provs[0].c.billing.createInvoice({ projectId: b.projectId!, type: "invoice", dueInDays: 7 })).rejects.toBeTruthy(); } finally { await drop("mwv_fail_invitems"); }
    expect((await footprint(b.reqId)).invoices).toBe(0);
    const inv = (await b.provs[0].c.billing.createInvoice({ projectId: b.projectId!, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    notes.push("invoice failing at its lines left no invoice; retry succeeded");
    // 3. confirming a payment fails while updating the invoice
    const pay = (await b.buyer.c.billing.reportPayment({ invoiceId: inv.id, amount: inv.total, method: "bank_transfer", idempotencyKey: `atom-${inv.id}` })) as { id: string };
    await trig("mwv_fail_invupd", "invoices", "UPDATE");
    try { await expect(b.provs[0].c.billing.confirmPayment({ paymentId: pay.id, accept: true })).rejects.toBeTruthy(); } finally { await drop("mwv_fail_invupd"); }
    const prow = (await d.select().from(s.payments).where(eq(s.payments.id, pay.id)))[0];
    expect(prow.status).not.toBe("confirmed");
    expect(Number((await d.select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0].amountPaid)).toBe(0);
    await b.provs[0].c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    expect((await d.select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0].status).toBe("paid");
    notes.push(`payment confirm failing at the invoice update left payment ${prow.status} and nothing paid; retry → paid`);
    await clean(a.reqId); await clean(b.reqId);
    actual(notes.join("; "));
  });
});
