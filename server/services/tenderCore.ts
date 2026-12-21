/**
 * Tender rules other modules apply (request save/publish, quoting, offer views, award). Kept free of
 * imports from requests/quotes so those modules can use it without import cycles.
 */
import { and, eq, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { badRequest, forbidden, orgMembership, type Actor, type DbOrTx } from "./core";
import { criteriaValid, DEFAULT_TECHNICAL_CRITERIA, tenderStage, type TenderCriterion } from "../../shared/tender";
import { orgCan } from "../domain/permissions";

export type TenderRow = typeof s.tenders.$inferSelect;
type RequestRow = typeof s.serviceRequests.$inferSelect;

export async function tenderFor(d: DbOrTx, requestId: string): Promise<TenderRow | null> {
  return (await d.select().from(s.tenders).where(eq(s.tenders.requestId, requestId)).limit(1))[0] ?? null;
}

export function criteriaOf(t: TenderRow): TenderCriterion[] {
  const c = t.technicalCriteria as TenderCriterion[] | null;
  return c && c.length ? c : DEFAULT_TECHNICAL_CRITERIA;
}

export type TechnicalResults = Record<string, { score: number | null; passed: boolean }>;
export function technicalResultsOf(t: TenderRow): TechnicalResults {
  return (t.technicalResults as TechnicalResults | null) ?? {};
}

/** Only a company (buyer company organization, active) can run a tender. */
export async function assertTenderCompany(d: DbOrTx, orgId: string | null | undefined) {
  if (!orgId) throw badRequest("Only company accounts can create tenders. Switch to your company account first");
  const org = (await d.select().from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0];
  if (!org || org.type !== "buyer_company") throw badRequest("Only company accounts can create tenders");
  if (org.status !== "active") throw forbidden("This company account is suspended");
  if (org.pausedAt) throw forbidden("This account is paused by its owner. Resume it from its settings to continue.");
  return org;
}

/** Checks that apply when a tender request leaves draft (publish or submit for approval). */
export async function assertTenderPublishable(d: DbOrTx, t: TenderRow, input: { quotesDeadline: Date; invitedUserIds: number[] }) {
  await assertTenderCompany(d, t.orgId);
  if (t.participation === "prequal") {
    if (!t.prequalDeadline) throw badRequest("Set the prequalification deadline");
    if (t.prequalDeadline.getTime() <= Date.now()) throw badRequest("The prequalification deadline must be in the future");
    if (t.prequalDeadline.getTime() >= input.quotesDeadline.getTime()) throw badRequest("The prequalification deadline must come before the offers deadline");
  }
  if (t.participation === "invite" && input.invitedUserIds.length === 0) throw badRequest("Add at least one invited provider");
  if (!criteriaValid(criteriaOf(t))) throw badRequest("Check the technical evaluation criteria and their weights");
  if (t.bidBondRequired && !(Number(t.bidBondAmount ?? 0) > 0)) throw badRequest("Set the bid bond amount");
}

/** Providers a company may invite to a tender besides its contract partners: those it approved in its earlier tenders. */
export async function tenderQualifiedProviders(d: DbOrTx, orgId: string): Promise<number[]> {
  const ts = await d.select({ id: s.tenders.id }).from(s.tenders).where(eq(s.tenders.orgId, orgId));
  if (!ts.length) return [];
  const rows = await d.selectDistinct({ u: s.tenderApplications.providerUserId }).from(s.tenderApplications).where(and(inArray(s.tenderApplications.tenderId, ts.map((x) => x.id)), eq(s.tenderApplications.status, "approved")));
  return rows.map((r) => r.u);
}

/** Quoting (draft or submit) on a tender needs an approved participation record. */
export async function assertTenderMayQuote(d: DbOrTx, a: Actor, r: RequestRow, submitting: boolean) {
  const t = await tenderFor(d, r.id);
  if (!t) return;
  if (t.cancelledAt) throw badRequest("This tender was cancelled");
  const app = (await d.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.providerUserId, a.user.id))).limit(1))[0];
  if (!app || app.status !== "approved") {
    throw forbidden(t.participation === "prequal" ? "You must be prequalified by the company before you can bid on this tender" : "Confirm that you meet the tender requirements before you bid");
  }
  if (!submitting) return;
  const addenda = await d.select({ id: s.tenderAddenda.id }).from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id));
  if (addenda.length) {
    const acks = await d.select({ id: s.tenderAddendumAcks.addendumId }).from(s.tenderAddendumAcks).where(and(eq(s.tenderAddendumAcks.tenderId, t.id), eq(s.tenderAddendumAcks.providerUserId, a.user.id)));
    const acked = new Set(acks.map((x) => x.id));
    if (addenda.some((x) => !acked.has(x.id))) throw badRequest("Acknowledge every addendum to this tender before you submit");
  }
  if (t.bidBondRequired) {
    const bond = (await d.select().from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, t.id), eq(s.tenderBidBonds.providerUserId, a.user.id))).limit(1))[0];
    if (!bond || bond.status === "rejected" || bond.status === "released") throw badRequest("Add your bid bond (bank guarantee) details before you submit");
  }
}

/**
 * Who on the company side may read offers of a tender. With a committee, only its members (and observers)
 * who declared no conflict of interest; without one, anyone allowed by the request rules, after a declaration
 * when declarations are required.
 */
export async function assertTenderViewer(d: DbOrTx, a: Actor, r: RequestRow) {
  const t = await tenderFor(d, r.id);
  if (!t) return null;
  if (!t.committeeEnabled && !t.coiRequired) return t;
  const m = (await d.select().from(s.tenderCommittee).where(and(eq(s.tenderCommittee.tenderId, t.id), eq(s.tenderCommittee.userId, a.user.id))).limit(1))[0];
  if (!m) {
    if (t.committeeEnabled) throw forbidden("TENDER_COMMITTEE_ONLY: only the evaluation committee can view the offers of this tender");
    throw forbidden("TENDER_COI_REQUIRED: declare any conflict of interest before viewing the offers");
  }
  if (m.coiStatus === "pending") throw forbidden("TENDER_COI_REQUIRED: declare any conflict of interest before viewing the offers");
  if (m.coiStatus === "conflict") throw forbidden("TENDER_COI_CONFLICT: you declared a conflict of interest and cannot view the offers");
  return t;
}

/** Price masking for two-envelope tenders: prices stay closed until the technical evaluation is closed, and for offers that failed it. */
export function tenderHidesPrice(t: TenderRow | null, quotationId: string): boolean {
  if (!t || !t.twoEnvelope) return false;
  if (!t.technicalClosedAt) return true;
  return !technicalResultsOf(t)[quotationId]?.passed;
}

/** Extra award rules for tenders. */
export async function assertTenderAwardable(d: DbOrTx, a: Actor, r: RequestRow, quotationId: string, providerUserId: number) {
  const t = await assertTenderViewer(d, a, r);
  if (!t) return;
  if (t.cancelledAt) throw badRequest("This tender was cancelled");
  if (t.twoEnvelope) {
    if (!t.technicalClosedAt) throw badRequest("Close the technical evaluation before awarding");
    if (!technicalResultsOf(t)[quotationId]?.passed) throw badRequest("This offer did not pass the technical evaluation");
  }
  if (t.bidBondRequired) {
    const bond = (await d.select().from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, t.id), eq(s.tenderBidBonds.providerUserId, providerUserId))).limit(1))[0];
    if (!bond || bond.status !== "accepted") throw badRequest("Accept this provider's bid bond before awarding");
  }
}

/** Company member who may manage the tender (settings, applications, addenda, committee, closing stages). */
export function canManageTender(a: Actor, t: { orgId: string }) {
  const m = orgMembership(a, t.orgId);
  return Boolean(m && orgCan(m.role, "quote.decide"));
}

export function stageOf(t: TenderRow, r: RequestRow, now = new Date()) {
  return tenderStage(t, r, now);
}
