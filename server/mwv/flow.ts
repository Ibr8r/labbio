/** MWV: takes one ordinary service deal to a chosen point, through the real API, for the exception and finance suites. */
import { eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { db, quoteFor, reqInput, reqItems, type Caller, type Prov, type World } from "../testkit/harness";

export type Stage = "offers" | "awarded" | "signed" | "started" | "worked" | "delivered" | "invoiced";
const ORDER: Stage[] = ["offers", "awarded", "signed", "started", "worked", "delivered", "invoiced"];
export type Deal = {
  buyer: { c: Caller; u: { id: number } }; provs: Prov[]; reqId: string; qIds: string[];
  awardId?: string; contractId?: string; projectId?: string; invoiceId?: string; invoiceTotal?: string; amount?: string;
};

export async function dealTo(w: World, label: string, stage: Stage, o: { providers?: number; prices?: string[]; over?: Record<string, unknown>; buyer?: { c: Caller; u: { id: number } } } = {}): Promise<Deal> {
  const at = (x: Stage) => ORDER.indexOf(stage) >= ORDER.indexOf(x);
  const buyer = o.buyer ?? (await w.buyer(label));
  const n = o.providers ?? 2;
  const provs: Prov[] = [];
  for (let i = 0; i < n; i++) provs.push(await w.provider(`${label}-${i}`, "ac"));
  const r = (await buyer.c.request.publish(reqInput(w.cat.ac, o.over ?? {}))) as { id: string };
  const items = await reqItems(r.id);
  const prices = o.prices ?? provs.map((_, i) => String(300 + i * 50));
  const qIds: string[] = [];
  for (let i = 0; i < n; i++) qIds.push(await quoteFor(provs[i].c, r.id, items.map((it) => ({ description: it.description, quantity: String(it.quantity), unitPrice: prices[i], requestItemId: it.id }))));
  const d: Deal = { buyer, provs, reqId: r.id, qIds };
  if (!at("awarded")) return d;
  const a = (await buyer.c.award.accept({ quotationId: qIds[0], confirm: true })) as { awardId?: string; contractId: string; projectId: string; amount: string };
  Object.assign(d, { contractId: a.contractId, projectId: a.projectId, amount: a.amount });
  d.awardId = a.awardId ?? (await db().select().from(s.awards).where(eq(s.awards.quotationId, qIds[0])))[0].id;
  if (!at("signed")) return d;
  const p = provs[0].c;
  await buyer.c.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Buyer" });
  await p.contract.sign({ id: a.contractId, confirmRead: true, typedName: "MWV Provider" });
  if (!at("started")) return d;
  await p.project.start({ id: a.projectId });
  if (!at("worked")) return d;
  const pj = (await p.project.get({ id: a.projectId })) as { milestones: Array<{ id: string }> };
  for (const m of pj.milestones) {
    await p.project.completeMilestone({ projectId: a.projectId, milestoneId: m.id });
    await buyer.c.project.decideMilestone({ milestoneId: m.id, accept: true });
  }
  if (!at("delivered")) return d;
  const rc = (await p.project.submitDelivery({ projectId: a.projectId, type: "service_receipt" })) as { receiptId: string };
  await buyer.c.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
  if (!at("invoiced")) return d;
  const inv = (await p.billing.createInvoice({ projectId: a.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
  Object.assign(d, { invoiceId: inv.id, invoiceTotal: inv.total });
  return d;
}

/** settle N calls at once; returns fulfilled values and rejection codes */
export async function together<T>(fns: Array<() => Promise<T>>) {
  const r = await Promise.allSettled(fns.map((f) => f()));
  return {
    ok: r.filter((x): x is PromiseFulfilledResult<Awaited<T>> => x.status === "fulfilled").map((x) => x.value),
    codes: r.filter((x): x is PromiseRejectedResult => x.status === "rejected").map((x) => (x.reason as { code?: string })?.code ?? String(x.reason)),
  };
}
