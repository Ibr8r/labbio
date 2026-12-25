/**
 * Who may open an uploaded file (attachments): the one rule used by /api/files and by the transaction's documents
 * center, so a file is listed only to the people who can open it. Moved here unchanged from http/app.ts.
 */
import { and, eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { db, isStaffFor, orgMembership, type Actor } from "./core";
import { staffCan } from "../domain/permissions";
import { sealedBidsOpen } from "../domain/privacy";
import { matchProviders } from "./requests";
import { assertTenderViewer } from "./tenderCore";

export type Att = typeof s.attachments.$inferSelect;

export async function isBuyerOf(a: Actor, buyerUserId: number, buyerOrgId: string | null) {
  // a company's files follow membership (the creator who left the company no longer opens them), as partyAccess does
  if (buyerOrgId) return Boolean(orgMembership(a, buyerOrgId));
  return buyerUserId === a.user.id;
}
export async function isProviderOf(a: Actor, providerUserId: number, providerOrgId: string | null) {
  if (providerUserId === a.user.id) return true;
  return Boolean(providerOrgId && orgMembership(a, providerOrgId));
}
export async function isConversationMember(a: Actor, conversationId: string) {
  const m = await db().select({ id: s.conversationMembers.id }).from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, conversationId), eq(s.conversationMembers.userId, a.user.id))).limit(1);
  return m.length > 0;
}

export async function canReadAttachment(a: Actor, att: Att): Promise<"ok" | "owner" | "denied"> {
  if (att.ownerUserId === a.user.id) return "owner";
  if (att.context === "verification") return a.staff && (a.platformAdmin || staffCan(a.roles.map((r) => r.role), "verification.review")) ? "ok" : "denied";
  if (att.context === "dispute") {
    if (isStaffFor(a, "disputes.manage")) return "ok";
    if (!att.disputeId) return "denied";
    const d = await db().select().from(s.disputes).where(eq(s.disputes.id, att.disputeId)).limit(1);
    return d[0] && (d[0].openedByUserId === a.user.id || d[0].againstUserId === a.user.id) ? "ok" : "denied";
  }
  if (att.context === "message" && att.messageId) {
    const m = await db().select().from(s.messages).where(eq(s.messages.id, att.messageId)).limit(1);
    if (!m[0]) return "denied";
    // staff read private messages only to moderate them (capability-gated and audited on download)
    return (await isConversationMember(a, m[0].conversationId)) || isStaffFor(a, "moderation.manage") ? "ok" : "denied";
  }
  if (att.context === "request" && att.requestId) {
    const r = await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, att.requestId)).limit(1);
    if (!r[0]) return "denied";
    if (await isBuyerOf(a, r[0].buyerUserId, r[0].buyerOrgId)) return "ok";
    // tender qualification documents and bid bond copies: the provider who uploaded them and the company only
    if (att.visibility === "buyer_only") return "denied";
    if (a.staff) return "denied"; // staff have no implicit access to commercial documents
    const q = await db().select({ id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.requestId, r[0].id), eq(s.quotations.providerUserId, a.user.id))).limit(1);
    if (q.length) return "ok";
    if (!a.provider) return "denied";
    const inv = await db().select({ id: s.requestInvitations.id }).from(s.requestInvitations).where(and(eq(s.requestInvitations.requestId, r[0].id), eq(s.requestInvitations.providerUserId, a.user.id))).limit(1);
    if (inv.length) return "ok";
    if (r[0].status === "published") {
      const matches = await matchProviders(db(), r[0]);
      if (matches.some((m) => m.userId === a.user.id)) return "ok";
    }
    return "denied";
  }
  if (att.context === "quotation" && att.quotationId) {
    const q = await db().select().from(s.quotations).where(eq(s.quotations.id, att.quotationId)).limit(1);
    if (!q[0]) return "denied";
    if (q[0].providerUserId === a.user.id) return "ok";
    if (q[0].status === "draft") return "denied";
    const r = await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q[0].requestId)).limit(1);
    if (!r[0] || !(await isBuyerOf(a, r[0].buyerUserId, r[0].buyerOrgId))) return "denied";
    if (!sealedBidsOpen(r[0])) return "denied";
    // tender offers: only the committee (or declared viewers) read them
    try { await assertTenderViewer(db(), a, r[0]); } catch { return "denied"; }
    return "ok";
  }
  if (att.context === "delivery" && att.projectId) {
    // a draft (not yet attached to a milestone or warranty claim) is the uploader's alone
    if (!att.milestoneId && !att.warrantyClaimId && att.ownerUserId !== a.user.id) return "denied";
    const p = await db().select().from(s.projects).where(eq(s.projects.id, att.projectId)).limit(1);
    if (!p[0]) return "denied";
    return (await isBuyerOf(a, p[0].buyerUserId, p[0].buyerOrgId)) || (await isProviderOf(a, p[0].providerUserId, p[0].providerOrgId)) ? "ok" : "denied";
  }
  if (att.context === "delivery" && att.requestId) {
    const p = await db().select().from(s.projects).where(eq(s.projects.requestId, att.requestId)).limit(1);
    if (!p[0]) return "denied";
    return (await isBuyerOf(a, p[0].buyerUserId, p[0].buyerOrgId)) || (await isProviderOf(a, p[0].providerUserId, p[0].providerOrgId)) ? "ok" : "denied";
  }
  return "denied";
}

