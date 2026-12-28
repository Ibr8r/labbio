/**
 * MWV — security sweeps over every procedure of the API (docs/review/mwv/inventory.json lists them):
 * - SEC-ANON: every procedure that needs a sign-in refuses an anonymous caller;
 * - SEC-STAFF: every staff procedure refuses a signed-in customer;
 * - SEC-IDOR: every procedure taking an id, called by an outsider, by a losing competitor and by another company's
 *   owner with the victim's ids, is refused, or succeeds without returning the victim's private data and without
 *   changing any of the victim's rows;
 * - SEC-COMPANY: the reader role and another company see nothing of a company's deal they are not party to.
 * The inputs are generated from each procedure's zod schema (server/testkit/probe.ts). A call that the input check
 * refuses did not reach the access check: it is counted apart and reported as not covered, never as a pass.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, expect } from "vitest";
import * as s from "../../drizzle/schema";
import { appRouter } from "../routers";
import { checkInvariants } from "../testkit/invariants";
import { call, probeInput, procedures, type ProcInfo } from "../testkit/probe";
import { caller, db, keepStaffConfirmed, mkUser, mwvIt, setupWorld, suite, type World } from "../testkit/harness";
import { dealTo, type Deal } from "./flow";

type Inv = { procedures: Array<{ path: string; type: string; gate: "public" | "signed_in" | "staff"; idKeys: string[] }> };
const INV = JSON.parse(readFileSync(join(__dirname, "../../docs/review/mwv/inventory.json"), "utf8")) as Inv;
const gate = new Map(INV.procedures.map((p) => [p.path, p]));
const ALL = procedures(appRouter);
const tag = Date.now().toString(36);
const OUT = process.env.MWV_SECURITY_FILE;

let w: World;
let V: { deal: Deal; orgId: string; ids: Record<string, string>; markers: string[] };

/** the victim: a company deal through change orders, invoice, payment, refund and an open dispute */
async function victim(w: World) {
  const co = await w.company(`victim-${tag}`, ["reader"]);
  const d = await dealTo(w, `victim-${tag}`, "started", { buyer: co.owner, over: { buyerOrgId: co.orgId, title: `MWV victim request ${tag}` } });
  const p = d.provs[0].c, b = d.buyer.c;
  const c1 = (await p.project.proposeChange({ projectId: d.projectId!, description: `MWV secret change ${tag} approved`, priceDelta: "100", timeDeltaDays: 1 })) as { id: string };
  await b.project.decideChange({ changeOrderId: c1.id, approve: true });
  const c2 = (await p.project.proposeChange({ projectId: d.projectId!, description: `MWV secret change ${tag} pending`, priceDelta: "50", timeDeltaDays: 0 })) as { id: string };
  const pj = (await p.project.get({ id: d.projectId! })) as { milestones: Array<{ id: string }> };
  for (const m of pj.milestones) { await p.project.completeMilestone({ projectId: d.projectId!, milestoneId: m.id }); await b.project.decideMilestone({ milestoneId: m.id, accept: true }); }
  const rc = (await p.project.submitDelivery({ projectId: d.projectId!, type: "service_receipt", notes: `MWV secret delivery ${tag}` })) as { receiptId: string };
  await b.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
  const inv = (await p.billing.createInvoice({ projectId: d.projectId!, type: "invoice", dueInDays: 14, notes: `MWV secret invoice note ${tag}` })) as { id: string; invoiceNo: string; total: string };
  const pay = (await b.billing.reportPayment({ invoiceId: inv.id, amount: "200.00", method: "bank_transfer", reference: `MWV-SECRET-REF-${tag}`, idempotencyKey: `victim-${tag}` })) as { id: string };
  await p.billing.confirmPayment({ paymentId: pay.id, accept: true });
  const rf = (await p.billing.requestRefund({ paymentId: pay.id, amount: "10.00", reason: `MWV secret refund ${tag}` })) as { id: string };
  const dsp = (await b.dispute.open({ projectId: d.projectId!, reason: "quality", description: `MWV secret dispute ${tag}: water damage in the kitchen` })) as { id: string };
  const one = async <T,>(q: Promise<T[]>) => (await q)[0] as Record<string, unknown>;
  const ctr = await one(db().select().from(s.contracts).where(eq(s.contracts.id, d.contractId!)));
  const pr = await one(db().select().from(s.projects).where(eq(s.projects.id, d.projectId!)));
  const payRow = await one(db().select().from(s.payments).where(eq(s.payments.id, pay.id)));
  const ms = await db().select().from(s.milestones).where(eq(s.milestones.projectId, d.projectId!));
  const buyerEmail = (await one(db().select().from(s.users).where(eq(s.users.id, d.buyer.u.id)))).email as string;
  const ids: Record<string, string> = {
    requestId: d.reqId, quotationId: d.qIds[0], awardId: d.awardId!, contractId: d.contractId!, projectId: d.projectId!, invoiceId: inv.id,
    paymentId: pay.id, refundId: rf.id, changeOrderId: c2.id, disputeId: dsp.id, receiptId: rc.receiptId, milestoneId: ms[0]?.id ?? "", orgId: co.orgId,
  };
  const markers = [inv.invoiceNo, String(ctr.contractNo ?? ""), String(pr.projectNo ?? ""), String(payRow.paymentNo ?? ""), `MWV-SECRET-REF-${tag}`, `MWV secret dispute ${tag}`, `MWV secret change ${tag}`, `MWV secret refund ${tag}`, `MWV secret invoice note ${tag}`, buyerEmail].filter((x) => x && x.length > 5);
  return { deal: d, orgId: co.orgId, ids, markers, reader: co.members.reader };
}

/** which victim id a field gets: its own name, or for a bare `id` the kind the router is about */
const ROUTER_ID: Record<string, string> = { request: "requestId", quote: "quotationId", award: "awardId", contract: "contractId", project: "projectId", billing: "invoiceId", invoice: "invoiceId", payment: "paymentId", dispute: "disputeId", org: "orgId", hub: "projectId", transaction: "requestId", finalOffer: "requestId", auction: "requestId", milestone: "milestoneId", review: "projectId", warranty: "projectId", returns: "projectId", credit: "invoiceId" };
const picker = (ids: Record<string, string>) => (key: string, path: string) => {
  if (key === "id") return ids[ROUTER_ID[path.split(".")[0]] ?? "requestId"];
  return ids[key] ?? (key.endsWith("Id") ? ids[`${key.slice(0, -2).replace(/^.*([A-Z][a-z]+)$/, (_, x: string) => x.toLowerCase())}Id`] : undefined);
};

/** everything of the victim's that a write could change */
async function snapshot(ids: Record<string, string>) {
  const d = db();
  const st = async (t: { id: unknown; status: unknown }, id: string) => id ? ((await d.select({ status: t.status as never }).from(t as never).where(eq(t.id as never, id)))[0] as { status?: string } | undefined)?.status ?? "∅" : "∅";
  const counts = async (t: { requestId?: unknown; projectId?: unknown }, col: "requestId" | "projectId", v: string) => (await d.select().from(t as never).where(eq((t as Record<string, unknown>)[col] as never, v))).length;
  const inv = (await d.select().from(s.invoices).where(eq(s.invoices.id, ids.invoiceId)))[0];
  const org = (await d.select().from(s.organizationMembers).where(eq(s.organizationMembers.orgId, ids.orgId))).map((m) => `${m.userId}:${m.role}:${m.status ?? ""}`).sort();
  return JSON.stringify({
    request: await st(s.serviceRequests, ids.requestId), quote: await st(s.quotations, ids.quotationId), award: await st(s.awards, ids.awardId), contract: await st(s.contracts, ids.contractId),
    project: await st(s.projects, ids.projectId), invoice: inv?.status, paid: inv?.amountPaid, total: inv?.total, payment: await st(s.payments, ids.paymentId), refund: await st(s.refunds, ids.refundId),
    change: await st(s.changeOrders, ids.changeOrderId), dispute: await st(s.disputes, ids.disputeId), receipt: await st(s.deliveryReceipts, ids.receiptId), milestone: await st(s.milestones, ids.milestoneId),
    quotes: await counts(s.quotations, "requestId", ids.requestId), invoices: await counts(s.invoices, "projectId", ids.projectId), changes: await counts(s.changeOrders, "projectId", ids.projectId),
    disputes: await counts(s.disputes, "projectId", ids.projectId), payments: (await d.select().from(s.payments).where(eq(s.payments.invoiceId, ids.invoiceId))).length,
    // the victim's own threads (request, project, dispute); a third party's support ticket about the request is theirs
    messages: await (async () => { const cv = (await d.select({ id: s.conversations.id }).from(s.conversations).where(and(eq(s.conversations.requestId, ids.requestId), inArray(s.conversations.type, ["request", "project", "dispute"])))).map((x) => x.id); return cv.length ? (await d.select({ id: s.messages.id }).from(s.messages).where(inArray(s.messages.conversationId, cv))).length : 0; })(),
    conversations: (await d.select().from(s.conversations).where(and(eq(s.conversations.requestId, ids.requestId), inArray(s.conversations.type, ["request", "project", "dispute"])))).length, org,
  });
}

/** procedures whose success for an outsider is legitimate (reviewed): what they return is the caller's own or public */
const ALLOWED_OUTSIDER: Record<string, string> = {
  "favorites.remove": "removes the caller's own favourite; with another id it removes nothing (the victim's rows are unchanged)",
  "support.create": "opens the caller's own ticket; a provider who can see the request may name it (deals.ts S1); its thread stays between the author and support (SEC-TICKET-THREAD)",
};

type Row = { path: string; type: string; attacker: string; outcome: "refused" | "input_refused" | "allowed" | "LEAK" | "CHANGED"; code?: string; note?: string };
const rows: Row[] = [];

beforeAll(async () => {
  if (process.env.LABBIO_INTEGRATION !== "1") return;
  w = await setupWorld();
  V = await victim(w) as never;
}, 600_000);

suite("MWV security sweeps", () => {
  mwvIt("SEC-ANON", async ({ actual }) => {
    const anon = caller(null);
    const bad: string[] = [];
    let n = 0;
    for (const pr of ALL) {
      const g = gate.get(pr.path)?.gate;
      if (!g || g === "public" || pr.type === "subscription") continue;
      n++;
      const r = await call(anon, pr.path, probeInput(pr, picker(V.ids)));
      rows.push({ path: pr.path, type: pr.type, attacker: "anonymous", outcome: r.ok ? "allowed" : "refused", code: r.ok ? undefined : r.code });
      if (r.ok || r.code !== "UNAUTHORIZED") bad.push(`${pr.path}: ${r.ok ? "answered" : r.code}`);
    }
    actual(`${n} signed-in/staff procedures called anonymously; ${n - bad.length} UNAUTHORIZED; other: ${bad.slice(0, 8).join(", ") || "none"}`);
    expect(bad).toEqual([]);
  }, 300_000);

  mwvIt("SEC-STAFF", async ({ actual }) => {
    const u = await mkUser(`MWV staff probe ${tag}`);
    const cu = caller(u);
    const before = await snapshot(V.ids);
    const bad: string[] = [];
    let n = 0;
    for (const pr of ALL) {
      if (gate.get(pr.path)?.gate !== "staff" || pr.type === "subscription") continue;
      n++;
      const r = await call(cu, pr.path, probeInput(pr, picker(V.ids)));
      rows.push({ path: pr.path, type: pr.type, attacker: "customer→staff", outcome: r.ok ? "allowed" : "refused", code: r.ok ? undefined : r.code });
      if (r.ok || r.code !== "FORBIDDEN") bad.push(`${pr.path}: ${r.ok ? "answered" : r.code}`);
    }
    expect(await snapshot(V.ids)).toBe(before);
    actual(`${n} staff procedures called by a customer; ${n - bad.length} FORBIDDEN; other: ${bad.slice(0, 8).join(", ") || "none"}`);
    expect(bad).toEqual([]);
  }, 300_000);

  mwvIt("SEC-IDOR", async ({ actual }) => {
    const outsider = caller(await mkUser(`MWV outsider ${tag}`));
    const competitor = V.deal.provs[1].c;
    const other = await w.company(`other-${tag}`, []);
    const attackers: Array<[string, unknown]> = [["outsider", outsider], ["competitor", competitor], ["other company owner", other.owner.c]];
    const problems: string[] = [];
    const summary: Record<string, Record<string, number>> = {};
    for (const [who, c] of attackers) {
      summary[who] = { refused: 0, input_refused: 0, allowed: 0, LEAK: 0, CHANGED: 0 };
      for (const pr of ALL as ProcInfo[]) {
        const info = gate.get(pr.path);
        if (!info || info.gate !== "signed_in" || !info.idKeys.length || pr.type === "subscription") continue;
        const before = pr.type === "mutation" ? await snapshot(V.ids) : "";
        const r = await call(c, pr.path, probeInput(pr, picker(V.ids)));
        let outcome: Row["outcome"] = r.ok ? "allowed" : r.zod ? "input_refused" : "refused";
        let note = "";
        if (r.ok) {
          const text = JSON.stringify(r.data ?? null);
          const leaked = V.markers.filter((m) => text.includes(m));
          if (leaked.length) { outcome = "LEAK"; note = leaked.join(" | "); }
        }
        if (pr.type === "mutation") {
          const after = await snapshot(V.ids);
          if (after !== before) { outcome = "CHANGED"; note = `${note} ${before} → ${after}`.trim(); }
        }
        summary[who][outcome]++;
        rows.push({ path: pr.path, type: pr.type, attacker: who, outcome, code: r.ok ? undefined : r.code, note: note || (r.ok ? "" : r.message.slice(0, 100)) });
        if (outcome === "LEAK" || outcome === "CHANGED") problems.push(`${who} ${pr.path} ${outcome}: ${note.slice(0, 300)}`);
        if (outcome === "allowed" && pr.type === "mutation" && !ALLOWED_OUTSIDER[pr.path]) problems.push(`${who} ${pr.path} mutation succeeded (nothing of the victim changed; review)`);
      }
    }
    expect(await checkInvariants([V.deal.reqId])).toEqual([]);
    if (OUT) writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 1));
    actual(Object.entries(summary).map(([k, v]) => `${k}: ${Object.entries(v).map(([a, b]) => `${a} ${b}`).join(", ")}`).join("; "));
    expect(problems).toEqual([]);
  }, 900_000);

  mwvIt("SEC-TICKET-THREAD", async ({ actual }) => {
    // a provider who can see the request opens a support ticket about it, then writes again in the ticket's thread
    const d = await dealTo(w, `tkt-${tag}`, "offers");
    const prov = d.provs[1];
    const t = (await prov.c.support.create({ subject: "Question about this request", message: "MWV ticket first message to support only", requestId: d.reqId })) as { id: string };
    const conv = (await db().select().from(s.conversations).where(eq(s.conversations.subject, `ticket:${t.id}`)))[0];
    expect(conv.type).toBe("support");
    const sent = await call(prov.c, "messaging.send", { conversationId: conv.id, body: `MWV ticket follow-up ${tag} for support only` });
    // staff answer in the same thread
    await keepStaffConfirmed(w);
    const opened = await call(w.adminC, "messaging.open", { ticketId: t.id });
    const staff = opened.ok ? await call(w.adminC, "messaging.send", { conversationId: (opened.data as { id?: string; conversationId?: string }).id ?? (opened.data as { conversationId?: string }).conversationId ?? conv.id, body: `MWV support answer ${tag}` }) : opened;
    const allMsgs = await db().select().from(s.messages).where(inArray(s.messages.conversationId, (await db().select({ id: s.conversations.id }).from(s.conversations).where(eq(s.conversations.requestId, d.reqId))).map((x) => x.id)));
    const where = (needle: string) => allMsgs.filter((m) => m.body.includes(needle)).map((m) => m.conversationId === conv.id ? "ticket thread" : "ANOTHER thread");
    const buyerView = JSON.stringify(await call(d.buyer.c, "messaging.list", { page: 1, pageSize: 50 })) + JSON.stringify(await call(d.buyer.c, "notification.list", { page: 1, pageSize: 100, unreadOnly: false }));
    const res = { providerReply: sent.ok ? where(`MWV ticket follow-up ${tag}`) : [`refused ${(sent as { code: string }).code}`], staffReply: staff.ok ? where(`MWV support answer ${tag}`) : [`refused ${(staff as { code: string; message: string }).code} ${(staff as { message: string }).message.slice(0, 80)}`], buyerSeesTicket: buyerView.includes(`MWV ticket follow-up ${tag}`) || buyerView.includes(`MWV support answer ${tag}`) };
    actual(JSON.stringify(res));
    expect(res.buyerSeesTicket).toBe(false);
    expect(res.providerReply).toEqual(["ticket thread"]);
    expect(res.staffReply).toEqual(["ticket thread"]);
  });

  mwvIt("SEC-COMPANY", async ({ actual }) => {
    const other = await w.company(`iso-${tag}`, ["finance"]);
    const reads: Array<[string, unknown]> = [["request.get", { id: V.ids.requestId }], ["contract.get", { id: V.ids.contractId }], ["project.get", { id: V.ids.projectId }], ["billing.get", { id: V.ids.invoiceId }], ["project.finance", { id: V.ids.projectId }], ["hub.documents", { id: V.ids.projectId }], ["hub.timeline", { id: V.ids.projectId }], ["dispute.get", { id: V.ids.disputeId }], ["org.get", { id: V.ids.orgId }]];
    const out: string[] = [];
    for (const [who, c] of [["other owner", other.owner.c], ["other finance", other.members.finance.c]] as Array<[string, unknown]>) {
      for (const [p, i] of reads) {
        const r = await call(c, p, i);
        if (r.ok && V.markers.some((m) => JSON.stringify(r.data).includes(m))) out.push(`${who} ${p} leaked`);
        else if (r.ok && p !== "request.get") out.push(`${who} ${p} answered`);
      }
      // the company's own list views show nothing of the victim
      const listed = [await call(c, "transaction.list", { account: `company:${other.orgId}`, tab: "all", page: 1, pageSize: 50 }), await call(c, "billing.list", { account: `company:${other.orgId}`, page: 1, pageSize: 50 }), await call(c, "transaction.list", { account: "buyer", tab: "all", page: 1, pageSize: 50 })];
      // a list the input check refuses proves nothing: it must answer
      listed.forEach((x, i) => { if (!x.ok) out.push(`${who} list ${i} not reached: ${(x as { message: string }).message.slice(0, 120)}`); });
      const lists = JSON.stringify(listed);
      if (V.markers.some((m) => lists.includes(m)) || lists.includes(V.ids.requestId)) out.push(`${who} lists show the victim`);
    }
    // the victim's own reader sees the deal but cannot touch money or decisions
    const reader = (V as unknown as { reader: { c: unknown } }).reader.c;
    for (const [p, i] of [["billing.reportPayment", { invoiceId: V.ids.invoiceId, amount: "1.00", method: "bank_transfer", idempotencyKey: `rd-${tag}-x1` }], ["project.decideChange", { changeOrderId: V.ids.changeOrderId, approve: true }], ["billing.confirmRefund", { refundId: V.ids.refundId, accept: true }], ["award.cancel", { id: V.ids.awardId, reason: "Reader tries to cancel" }], ["dispute.respond", { disputeId: V.ids.disputeId, message: "Reader writes in the dispute" }]] as Array<[string, unknown]>) {
      const r = await call(reader, p, i);
      if (r.ok) out.push(`reader ${p} succeeded`);
    }
    await keepStaffConfirmed(w);
    actual(out.length ? out.join("; ") : "another company's owner and finance: every read refused or empty, lists empty; the victim's reader refused on payment, change, refund, award cancel and dispute");
    expect(out).toEqual([]);
  }, 300_000);
});
