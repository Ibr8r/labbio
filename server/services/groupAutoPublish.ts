/**
 * Group requests that publish by themselves: the organizer chose how long to wait for neighbours (24h, 48h or
 * 3 days). When the wait ends the request is published as the organizer prepared it: as a group when at least one
 * neighbour joined, otherwise as the organizer's own ordinary request. A failure never loses the draft: the
 * automatic publish is switched off and the organizer is told to publish it by hand.
 */
import { and, eq, isNotNull, lte } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { audit, db, loadActor, newId, notify } from "./core";
import { finalizePublish, requestCopyInput, saveInto, snapshotRequest } from "./requests";
import { joinedMembers } from "./groupRequests";

const DAY = 86_400_000;

/** Publish one due group request. Returns true when it was published now. */
export async function autoPublishGroup(requestId: string, now = new Date()): Promise<boolean> {
  const d = db();
  const head = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
  if (!head || head.status !== "draft" || !head.groupCode || !head.groupAutoPublishAt || head.groupAutoPublishAt > now) return false;
  const user = (await d.select().from(s.users).where(eq(s.users.id, head.buyerUserId)).limit(1))[0];
  if (!user || user.status !== "active") {
    await d.update(s.serviceRequests).set({ groupAutoPublishAt: null }).where(eq(s.serviceRequests.id, requestId));
    return false;
  }
  const actor = await loadActor(user);
  return d.transaction(async (tx) => {
    const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).for("update"))[0];
    if (!r || r.status !== "draft" || !r.groupCode || !r.groupAutoPublishAt || r.groupAutoPublishAt > now) return false;
    const others = (await joinedMembers(tx, r.id)).filter((m) => m.userId !== r.buyerUserId);
    const alone = others.length === 0;
    if (alone) {
      // nobody joined: the organizer's own request, as an ordinary one
      await tx.update(s.serviceRequests).set({ groupCode: null }).where(eq(s.serviceRequests.id, r.id));
      await tx.update(s.requestGroupMembers).set({ status: "left", leftAt: now }).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, r.buyerUserId)));
    }
    const fresh = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.id)))[0];
    const copy = await requestCopyInput(tx, fresh);
    const invites = await tx.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, r.id));
    // the offers period the organizer chose still applies; if it is nearly over, a fresh week
    const deadline = r.quotesDeadline.getTime() - now.getTime() >= DAY ? r.quotesDeadline : new Date(now.getTime() + 7 * DAY);
    await saveInto(tx, actor, { ...copy, id: r.id, sourceTemplateId: r.sourceTemplateId ?? undefined, startDate: copy.startDate, quotesDeadline: deadline, invitedUserIds: invites.map((x) => x.u), attachmentIds: [] }, "published", "update");
    const after = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.id)))[0];
    await tx.insert(s.requestVersions).values({ id: newId(), requestId: r.id, version: after.version, snapshot: (await snapshotRequest(tx, r.id)) ?? {}, changedByUserId: r.buyerUserId, changeSummary: "Initial version", isMaterial: true });
    await finalizePublish(tx, actor, r.id, after.visibility);
    await tx.update(s.serviceRequests).set({ groupAutoPublishAt: null }).where(eq(s.serviceRequests.id, r.id));
    await notify(tx, [r.buyerUserId], alone
      ? { type: "group.autoPublished", titleAr: "نُشر طلبك بعد انتهاء مدة الانتظار", titleEn: "Your request was published after the wait", bodyAr: `لم ينضم أحد من الجيران، فنُشر «${r.title.slice(0, 80)}» طلباً خاصاً بك.`, bodyEn: `No neighbour joined, so «${r.title.slice(0, 80)}» was published as your own request.`, link: `/app/requests/${r.id}`, dedupeKey: `group-auto:${r.id}` }
      : { type: "group.autoPublished", titleAr: "نُشر الطلب الجماعي", titleEn: "The group request was published", bodyAr: `انتهت مدة الانتظار ونُشر «${r.title.slice(0, 80)}» باسم ${others.length + 1} مشاركين.`, bodyEn: `The wait ended and «${r.title.slice(0, 80)}» was published for ${others.length + 1} members.`, link: `/app/requests/${r.id}`, dedupeKey: `group-auto:${r.id}` });
    if (!alone) await notify(tx, others.map((m) => m.userId), { type: "group.published", titleAr: "نُشر الطلب الجماعي الذي انضممت إليه", titleEn: "The group request you joined was published", bodyAr: r.title.slice(0, 120), bodyEn: r.title.slice(0, 120), link: `/app/requests`, dedupeKey: `group-pub:${r.id}` });
    await audit(tx, { actorUserId: r.buyerUserId, actorRole: "system", action: "group.autoPublish", entityType: "service_request", entityId: r.id, requestId: r.id, after: { members: others.length + 1, alone } });
    return true;
  });
}

/** Sweeper step: every group whose wait has ended. Idempotent (guarded by status, code and time). */
export async function sweepGroupAutoPublish(now = new Date()): Promise<number> {
  const d = db();
  const due = await d.select({ id: s.serviceRequests.id, buyerUserId: s.serviceRequests.buyerUserId, title: s.serviceRequests.title }).from(s.serviceRequests)
    .where(and(eq(s.serviceRequests.status, "draft"), isNotNull(s.serviceRequests.groupCode), isNotNull(s.serviceRequests.groupAutoPublishAt), lte(s.serviceRequests.groupAutoPublishAt, now))).limit(50);
  let n = 0;
  for (const r of due) {
    try {
      if (await autoPublishGroup(r.id, now)) n++;
    } catch (e) {
      // the draft stays as it is; the organizer publishes it by hand
      await d.update(s.serviceRequests).set({ groupAutoPublishAt: null }).where(eq(s.serviceRequests.id, r.id));
      await notify(d, [r.buyerUserId], { type: "group.autoPublishFailed", priority: "high", titleAr: "تعذّر نشر الطلب الجماعي تلقائياً", titleEn: "The group request could not publish by itself", bodyAr: `راجع «${r.title.slice(0, 80)}» وانشره بنفسك.`, bodyEn: `Review «${r.title.slice(0, 80)}» and publish it yourself.`, link: `/app/requests/${r.id}`, dedupeKey: `group-auto-fail:${r.id}` });
      console.warn("[group auto-publish]", r.id, (e as Error).message);
    }
  }
  return n;
}
