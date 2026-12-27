/**
 * R5 (A4): the helpers every part of the deal cycle shares — access to a deal (partyAccess), loading its rows,
 * the input shapes and the billing amounts — so awards, contracts, projects, billing, reviews and disputes can live in
 * their own files (deals.ts, billing.ts, reviews.ts, disputes.ts) without importing each other.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { forbidden, notFound, orgMembership, type Actor, type DbOrTx } from "./core";
import { orgCan, type OrgCapability } from "../domain/permissions";
import { D, round2, contractTaxBasis, splitByTaxShare } from "../domain/money";
import { standardTaxRate } from "./quotes";

export const dec = z.string().regex(/^\d+(\.\d+)?$/).max(24);
export const idIn = z.object({ id: z.string().min(6).max(26) });

export function must<T>(v: T | undefined | null, what = "Resource"): T {
  if (v === undefined || v === null) throw notFound(what);
  return v;
}
export const first = async <T>(p: Promise<T[]>): Promise<T | null> => (await p)[0] ?? null;
export async function selectForUpdate<T>(tx: DbOrTx, q: ReturnType<typeof sql>): Promise<T[]> {
  const [rows] = (await tx.execute(q)) as unknown as [T[]];
  return rows;
}
export const lock = <T>(rows: T[], what: string) => must(rows[0], what);

/* ------------------------------------------------------------------ access */

/** Whether this person sees a deal's invoices and payment claims: the parties themselves, or company members with invoice.view. */
export function canViewInvoices(a: Actor, x: DealParties): boolean {
  try { partyAccess(a, x, "either", "invoice.view"); return true; } catch { return false; }
}

/** The payment plan without its invoices or payment state, for a company role that may not see invoices. */
export function restrictStages<T extends { state: string; invoice: unknown }>(stages: T[] | null, restricted: boolean): T[] | null {
  if (!stages || !restricted) return stages;
  return stages.map((st) => ({ ...st, invoice: null, state: st.state === "waiting" ? "waiting" : "due" }));
}

export type DealParties = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId?: string | null };

/** Buyers: owner, or a buyer-org member with the capability. Providers: the provider user or provider-org member. */
export function partyAccess(a: Actor, x: DealParties, side: "buyer" | "provider" | "either", cap?: OrgCapability): "buyer" | "provider" {
  // a company's deal is decided by the person's role in that company, the request's creator included (and a member who
  // left the company keeps no access); only a personal deal belongs to the person alone
  const buyerOk = () => {
    if (!x.buyerOrgId && x.buyerUserId === a.user.id) return true;
    if (x.buyerOrgId) {
      const m = orgMembership(a, x.buyerOrgId);
      if (m) {
        if (!cap || orgCan(m.role, cap)) return true;
        throw forbidden(`Your role (${m.role}) cannot perform this action`);
      }
    }
    return false;
  };
  const providerOk = () => {
    if (x.providerOrgId) {
      const m = orgMembership(a, x.providerOrgId);
      if (m) {
        if (!cap || orgCan(m.role, cap)) return true;
        throw forbidden(`Your role (${m.role}) cannot perform this action`);
      }
    }
    return x.providerUserId === a.user.id;
  };
  if (side === "buyer" && buyerOk()) return "buyer";
  if (side === "provider" && providerOk()) return "provider";
  if (side === "either") {
    if (buyerOk()) return "buyer";
    if (providerOk()) return "provider";
  }
  // a party of this deal asking for the other side's action: say whose action it is (outsiders still get "not found")
  const onSide = (userId: number, orgId: string | null | undefined) => userId === a.user.id || Boolean(orgId && orgMembership(a, orgId));
  if (side === "buyer" && onSide(x.providerUserId, x.providerOrgId)) throw forbidden("Only the client can do this");
  if (side === "provider" && onSide(x.buyerUserId, x.buyerOrgId)) throw forbidden("Only the provider can do this");
  throw notFound("Resource");
}

export async function loadRequest(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id))), "Request");
}
export async function loadProject(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.projects).where(eq(s.projects.id, id))), "Project");
}
export async function loadContract(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.contracts).where(eq(s.contracts.id, id))), "Contract");
}

export function partyIds(...parts: Array<number | null | undefined>) {
  return parts.filter((x): x is number => typeof x === "number");
}

/** Recipients of a reveal: the user plus active members of the related organization. */
export async function orgUserIds(tx: DbOrTx, orgId: string | null | undefined) {
  if (!orgId) return [] as number[];
  const rows = await tx.select({ u: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.status, "active")));
  return rows.map((r) => r.u).filter((x): x is number => x !== null);
}

/** Project states the project machine lets move to "disputed" (PROJECT_SM). */
export const DISPUTABLE_PROJECT: string[] = ["in_progress", "awaiting_acceptance", "completed"];
export const PROJECT_SIDE_CAP = { update: "project.update" as OrgCapability, accept: "project.accept" as OrgCapability };

export async function projectParties(p: typeof s.projects.$inferSelect): Promise<DealParties> {
  return { buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId };
}

/** Which side of the project a person is on: the party account or a member of that side's company. */
export async function partySideOf(tx: DbOrTx, p: typeof s.projects.$inferSelect, userId: number): Promise<"buyer" | "provider" | null> {
  if (userId === p.buyerUserId) return "buyer";
  if (userId === p.providerUserId) return "provider";
  const orgs = await tx.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, userId));
  if (p.buyerOrgId && orgs.some((o) => o.orgId === p.buyerOrgId)) return "buyer";
  if (p.providerOrgId && orgs.some((o) => o.orgId === p.providerOrgId)) return "provider";
  return null;
}

/** Money the provider holds on an invoice: confirmed payments (fully refunded ones included) less processed refunds. */
export async function netPaid(tx: DbOrTx, invoiceId: string) {
  const pays = await tx.select({ id: s.payments.id, a: s.payments.amount }).from(s.payments).where(and(eq(s.payments.invoiceId, invoiceId), inArray(s.payments.status, ["confirmed", "refunded"])));
  if (!pays.length) return D(0);
  const back = await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(inArray(s.refunds.paymentId, pays.map((p) => p.id)), eq(s.refunds.status, "processed")));
  const v = pays.reduce((acc, x) => acc.plus(x.a), D(0)).minus(back.reduce((acc, x) => acc.plus(x.a), D(0)));
  return v.lt(0) ? D(0) : v;
}

/**
 * How much of a billed amount is VAT, from the contract itself (shared/money: contractTaxBasis):
 * - contracts awarded after F1 carry snapshot.money; older ones use their awarded lines;
 * - an auction contract (bid before VAT, no rate collected) is "undetermined": no VAT is assumed;
 * - a legacy contract with no breakdown at all keeps the previous rule (offer rate, else the standard rate),
 *   recorded as "assumed" on the invoice so it can be reviewed.
 */
export async function invoiceTaxSplit(tx: DbOrTx, c: { snapshot: unknown }, requestId: string, gross: ReturnType<typeof D>) {
  let basis = contractTaxBasis(c.snapshot);
  if (basis && basis.source === "items") {
    const mode = (await first(tx.select({ m: s.serviceRequests.competitionMode }).from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId))))?.m;
    if (mode === "auction") basis = { ratio: D(0), undetermined: true, source: "items" };
  }
  if (basis) {
    const sp = splitByTaxShare(gross, basis.ratio);
    return { net: sp.net, taxAmt: sp.tax, r: sp.effectiveRatePct, taxBasis: basis.undetermined ? "undetermined" : basis.source === "money" ? "contract" : "contract_lines" };
  }
  const snap = (c.snapshot as { quotation?: { taxSnapshot?: { rate?: string } } } | null)?.quotation?.taxSnapshot;
  const r = D(snap?.rate ?? "0").gt(0) ? D(snap!.rate!) : D((await standardTaxRate(tx)).rate);
  const net = r.gt(0) ? D(round2(gross.div(D(1).plus(r.div(100))))) : gross;
  return { net, taxAmt: D(round2(gross.minus(net))), r, taxBasis: "assumed" };
}
