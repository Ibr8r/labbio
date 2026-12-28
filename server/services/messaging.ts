import { SCOPE_ALL, backfillScopes, inScopes } from "./notifyScope";
import { accountInput, accountSide, buyerSideFilter, parseAccount, partyFilter, providerSideFilter, type AccountScope } from "./accountScope";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { EMAIL_CATEGORIES, isMandatory } from "./email/categories";
import { readEmailPrefs, setEmailCategory } from "./email/prefs";
import { channelReady, DAILY_CAP as TEXT_DAILY_CAP, TEXT_EVENTS, textChannelOf, withTextChannel } from "./textAlerts";
import { emailSendingConfigured } from "./email/send";
import { FLAGS } from "../domain/constants";
import { actorProcedure, audit, actorLabel, badRequest, db, flagEnabled, forbidden, newId, notFound, notify, pageInput, paged, rateLimit, type Actor, type Db, type DbOrTx } from "./core";
import { filterContactInfo, aliasLabel } from "../domain/privacy";

type ConvTarget = { conversationId?: string | null; hoodListingId?: string | null; requestId?: string | null; projectId?: string | null; quotationId?: string | null; disputeId?: string | null; ticketId?: string | null; subject?: string | null };

async function one<T>(p: Promise<T[]>): Promise<T | null> {
  return (await p)[0] ?? null;
}
function must<T>(v: T | null | undefined, what: string): T {
  if (!v) throw notFound(what);
  return v;
}

/** Whether the buyer↔provider pair of this conversation may still see real contact details (post-award). */
async function pairRevealed(tx: DbOrTx, conv: typeof s.conversations.$inferSelect, senderUserId: number, recipientUserIds: number[]): Promise<boolean> {
  const partner = recipientUserIds.find((u) => u !== senderUserId);
  if (!partner) return true;
  if (conv.projectId) return true;
  const r = await one(tx.select({ id: s.identityReveals.id }).from(s.identityReveals).where(and(eq(s.identityReveals.requestId, conv.requestId ?? "_"), eq(s.identityReveals.revealedUserId, partner), eq(s.identityReveals.revealedToUserId, senderUserId))));
  return Boolean(r);
}

async function resolveMembers(tx: DbOrTx, t: ConvTarget, actorUserId: number): Promise<{ type: "request" | "project" | "support" | "dispute"; memberIds: Array<{ userId: number; role: "buyer" | "provider" | "support" }>; requestId: string | null; projectId: string | null; subject?: string }> {
  if (t.hoodListingId) {
    // «سوق الحارة»: one private thread per neighbour and listing; the owner answers in the threads neighbours start
    const l = must(await one(tx.select().from(s.hoodListings).where(eq(s.hoodListings.id, t.hoodListingId))), "Listing");
    if (l.userId === actorUserId) throw badRequest("This is your own listing");
    if (!["active", "reserved"].includes(l.status) || l.expiresAt < new Date()) throw badRequest("This listing is no longer available");
    return { type: "request", requestId: null, projectId: null, subject: l.title, memberIds: [{ userId: l.userId, role: "buyer" }, { userId: actorUserId, role: "buyer" }] };
  }
  if (t.projectId) {
    const p = must(await one(tx.select().from(s.projects).where(eq(s.projects.id, t.projectId))), "Project");
    return { type: "project", requestId: p.requestId, projectId: p.id, memberIds: [{ userId: p.buyerUserId, role: "buyer" }, { userId: p.providerUserId, role: "provider" }] };
  }
  if (t.disputeId) {
    const x = must(await one(tx.select().from(s.disputes).where(eq(s.disputes.id, t.disputeId))), "Dispute");
    return { type: "dispute", requestId: x.requestId, projectId: x.projectId, memberIds: [{ userId: x.openedByUserId, role: "buyer" }, { userId: x.againstUserId, role: "provider" }] };
  }
  if (t.ticketId) {
    const x = must(await one(tx.select().from(s.supportTickets).where(eq(s.supportTickets.id, t.ticketId))), "Ticket");
    return { type: "support", requestId: x.requestId, projectId: null, memberIds: [{ userId: x.userId, role: "buyer" }] };
  }
  const r = must(await one(tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, t.requestId ?? "_"))), "Request");
  // Request conversations are PRIVATE threads between the buyer and ONE provider. A provider never joins a
  // conversation that another provider started (competitors must not see each other's messages), so when no
  // quotation is named the thread is keyed by the provider's own user id (stored as the subject).
  const memberIds: Array<{ userId: number; role: "buyer" | "provider" }> = [{ userId: r.buyerUserId, role: "buyer" }];
  if (actorUserId === r.buyerUserId) {
    if (!t.quotationId) throw badRequest("Choose a provider's offer to message them, or wait for a provider to contact you");
    const q = must(await one(tx.select().from(s.quotations).where(and(eq(s.quotations.id, t.quotationId), eq(s.quotations.requestId, r.id)))), "Quotation");
    memberIds.push({ userId: q.providerUserId, role: "provider" });
    return { type: "request", requestId: r.id, projectId: null, memberIds };
  }
  // the other side must be an eligible, verified provider for this request (or already quoted)
  const quoted = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.providerUserId, actorUserId)));
  if (!quoted.length) {
    const { matchProviders } = await import("./requests");
    const ok = r.status === "published" ? (await matchProviders(tx, r)).some((m) => m.userId === actorUserId) : false;
    if (!ok) throw forbidden("You are not eligible to contact this buyer about the request");
  }
  memberIds.push({ userId: actorUserId, role: "provider" });
  if (t.quotationId) {
    const q = must(await one(tx.select().from(s.quotations).where(and(eq(s.quotations.id, t.quotationId), eq(s.quotations.requestId, r.id)))), "Quotation");
    if (q.providerUserId !== actorUserId) throw forbidden("You are not a participant in this conversation");
  }
  return { type: "request", requestId: r.id, projectId: null, memberIds, subject: `r:${actorUserId}` };
}

async function findConversation(tx: DbOrTx, t: ConvTarget, actorUserId: number) {
  const conds = [];
  if (t.hoodListingId) {
    // a reply goes to the exact thread it was written in (a listing owner has one thread per neighbour)
    if (t.conversationId) return one(tx.select().from(s.conversations).where(and(eq(s.conversations.id, t.conversationId), eq(s.conversations.hoodListingId, t.hoodListingId))).limit(1));
    const mine = await tx.select({ id: s.conversationMembers.conversationId }).from(s.conversationMembers).where(eq(s.conversationMembers.userId, actorUserId));
    const ids = mine.map((m) => m.id);
    if (!ids.length) return null;
    return one(tx.select().from(s.conversations).where(and(eq(s.conversations.hoodListingId, t.hoodListingId), inArray(s.conversations.id, ids))).orderBy(asc(s.conversations.createdAt)).limit(1));
  }
  if (t.projectId) conds.push(eq(s.conversations.projectId, t.projectId));
  else if (t.requestId && t.quotationId) conds.push(and(eq(s.conversations.requestId, t.requestId), eq(s.conversations.quotationId, t.quotationId)));
  else if (t.requestId) {
    // private buyer↔provider thread: the one THIS user is a member of (never another provider's thread)
    const mine = await tx.select({ id: s.conversationMembers.conversationId }).from(s.conversationMembers).where(eq(s.conversationMembers.userId, actorUserId));
    const ids = mine.map((m) => m.id);
    const all = await tx.select({ id: s.conversations.id, subject: s.conversations.subject }).from(s.conversations).where(and(eq(s.conversations.requestId, t.requestId), sql`${s.conversations.quotationId} IS NULL`)).orderBy(asc(s.conversations.createdAt));
    const pick = all.find((c) => ids.includes(c.id));
    if (pick) return pick;
    return null;
  }
  if (t.disputeId || t.ticketId) {
    // dispute/support conversations have no dedicated column: identify them by subject prefix
    const rows = await tx.select().from(s.conversations).where(eq(s.conversations.type, t.disputeId ? "dispute" : "support")).orderBy(desc(s.conversations.createdAt)).limit(200);
    return rows.find((r) => r.subject?.startsWith(t.disputeId ? `dispute:${t.disputeId}` : `ticket:${t.ticketId}`)) ?? null;
  }
  if (!conds.length) return null;
  return one(tx.select().from(s.conversations).where(and(...conds)).limit(1));
}

export async function openConversation(tx: DbOrTx, actor: Actor, t: ConvTarget): Promise<string> {
  const found = await findConversation(tx, t, actor.user.id);
  if (found) {
    const m = await one(tx.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, found.id), eq(s.conversationMembers.userId, actor.user.id))));
    if (!m && !actor.staff) throw forbidden("You are not a participant in this conversation");
    if (!m && actor.staff) {
      await tx.insert(s.conversationMembers).values({ id: newId(), conversationId: found.id, userId: actor.user.id, role: "support" });
      await audit(tx, { actorUserId: actor.user.id, actorRole: actorLabel(actor), action: "conversation.join", entityType: "conversation", entityId: found.id });
    }
    return found.id;
  }
  const meta = await resolveMembers(tx, t, actor.user.id);
  if (!meta.memberIds.some((m) => m.userId === actor.user.id)) throw forbidden("You are not a participant in this conversation");
  const id = newId();
  const subject = t.disputeId ? `dispute:${t.disputeId}` : t.ticketId ? `ticket:${t.ticketId}` : (meta.subject ?? t.subject ?? null);
  await tx.insert(s.conversations).values({ id, hoodListingId: t.hoodListingId ?? null, requestId: meta.requestId, projectId: meta.projectId, quotationId: meta.type === "request" && meta.requestId ? (t.quotationId ?? null) : null, type: meta.type, subject: subject?.slice(0, 300) ?? null });
  const seen = new Set<number>();
  for (const m of meta.memberIds) {
    if (seen.has(m.userId)) continue;
    seen.add(m.userId);
    await tx.insert(s.conversationMembers).values({ id: newId(), conversationId: id, userId: m.userId, role: m.role, lastReadAt: m.userId === actor.user.id ? new Date() : null });
  }
  return id;
}

/** Send a message into a conversation identified by its targets. Applies the pre-award contact filter. */
export async function sendMessage(tx: DbOrTx, actor: Actor, target: ConvTarget, bodyRaw: string, messageType: "text" | "clarification" | "attachment" | "system" = "text") {
  const convId = await openConversation(tx, actor, target);
  const conv = must(await one(tx.select().from(s.conversations).where(eq(s.conversations.id, convId))), "Conversation");
  const members = await tx.select().from(s.conversationMembers).where(eq(s.conversationMembers.conversationId, convId));
  const me = members.find((m) => m.userId === actor.user.id);
  if (!me) throw forbidden("You are not a participant");
  if (me.blocked) throw forbidden("You have blocked this conversation");
  const recipients = members.filter((m) => m.userId !== actor.user.id && !m.blocked).map((m) => m.userId);
  const body = bodyRaw.trim();
  if (!body) throw badRequest("Message is empty");
  const revealed = await pairRevealed(tx, conv, actor.user.id, members.map((m) => m.userId));
  let clean = body;
  let blocked = false;
  let reasons: string[] = [];
  if (!revealed) {
    const f = filterContactInfo(body);
    clean = f.clean;
    blocked = f.blocked;
    reasons = f.reasons;
  }
  const id = newId();
  await tx.insert(s.messages).values({ id, conversationId: convId, senderUserId: actor.user.id, body: clean.slice(0, 4000), messageType, contactBlocked: blocked, blockReason: blocked ? `Removed pre-award: ${reasons.join(",")}`.slice(0, 200) : null });
  await tx.update(s.conversations).set({ lastMessageAt: new Date(), lastMessagePreview: clean.slice(0, 200) }).where(eq(s.conversations.id, convId));
  // each recipient gets a link that exists in their own workspace
  const ticketId = conv.subject?.replace("ticket:", "") ?? "";
  const disputeId = conv.subject?.replace("dispute:", "") ?? "";
  const linkFor = (role: "buyer" | "provider" | "support") => {
    if (conv.type === "support") return role === "support" ? `/admin/tickets/${ticketId}` : role === "provider" ? `/provider/support/${ticketId}` : `/app/support/${ticketId}`;
    if (conv.type === "dispute") return role === "support" ? `/admin/disputes/${disputeId}` : role === "provider" ? `/provider/disputes/${disputeId}` : `/app/disputes/${disputeId}`;
    return role === "provider" ? `/provider/messages/${convId}` : `/app/messages/${convId}`;
  };
  const byLink = new Map<string, number[]>();
  for (const m of members) {
    if (!recipients.includes(m.userId)) continue;
    const l = linkFor(m.role);
    byLink.set(l, [...(byLink.get(l) ?? []), m.userId]);
  }
  for (const [link, ids] of byLink) await notify(tx, ids, { type: "message.new", titleEn: "New message", titleAr: "رسالة جديدة", bodyEn: clean.slice(0, 160), bodyAr: clean.slice(0, 160), link, dedupeKey: `msg:${id}` });
  if (blocked) await audit(tx, { actorUserId: actor.user.id, actorRole: actorLabel(actor), action: "message.contact_blocked", entityType: "conversation", entityId: convId, reason: reasons.join(","), after: { reasons } });
  return { id, conversationId: convId, blocked };
}

/** "r:<userId>" is an internal key for a buyer↔provider request thread: it names the provider's account, so it never leaves the server. */
const shownSubject = (subject: string | null) => (subject?.startsWith("r:") ? null : subject);

/**
 * The conversations of one account: request and project threads follow the record's company or merchant,
 * in the role the account plays (buyer or provider). Support and dispute threads are personal and stay in every account.
 */
async function conversationsOfAccount(d: Db, a: Actor, scope: AccountScope, mems: Array<typeof s.conversationMembers.$inferSelect>) {
  const side = accountSide(scope);
  const ids = mems.map((m) => m.conversationId);
  const convs = await d.select({ id: s.conversations.id, type: s.conversations.type, requestId: s.conversations.requestId, projectId: s.conversations.projectId }).from(s.conversations).where(inArray(s.conversations.id, ids));
  const projIds = [...new Set(convs.map((c) => c.projectId).filter(Boolean))] as string[];
  const reqIds = [...new Set(convs.filter((c) => !c.projectId).map((c) => c.requestId).filter(Boolean))] as string[];
  const okProjects = new Set(projIds.length ? (await d.select({ id: s.projects.id }).from(s.projects).where(and(inArray(s.projects.id, projIds), partyFilter(a, scope, s.projects)))).map((r) => r.id) : []);
  let okRequests = new Set<string>();
  if (reqIds.length) {
    const bf = buyerSideFilter(a, scope, s.serviceRequests);
    if (bf) okRequests = new Set((await d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(inArray(s.serviceRequests.id, reqIds), bf))).map((r) => r.id));
    else {
      const pf = providerSideFilter(a, scope, s.quotations);
      if (pf) okRequests = new Set((await d.select({ id: s.quotations.requestId }).from(s.quotations).where(and(inArray(s.quotations.requestId, reqIds), pf))).map((r) => r.id));
    }
  }
  const roleOf = new Map(mems.map((m) => [m.conversationId, m.role]));
  return convs
    .filter((c) => {
      if (c.type === "support" || c.type === "dispute") return true;
      const role = roleOf.get(c.id);
      if (role !== "buyer" && role !== "provider") return true;
      if (role !== side) return false;
      if (c.projectId) return okProjects.has(c.projectId);
      return c.requestId ? okRequests.has(c.requestId) : true;
    })
    .map((c) => c.id);
}

export const messagingRouter = router({
  open: actorProcedure.input(z.object({ requestId: z.string().max(26).optional(), quotationId: z.string().max(26).optional(), projectId: z.string().max(26).optional(), disputeId: z.string().max(26).optional(), ticketId: z.string().max(26).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!input.requestId && !input.projectId && !input.disputeId && !input.ticketId) throw badRequest("Nothing to open");
    const d = db();
    return { id: await openConversation(d, a, input) };
  }),

  list: actorProcedure.input(z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(30), account: accountInput })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const mems = await d.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.userId, a.user.id), eq(s.conversationMembers.blocked, false)));
    let ids = mems.map((m) => m.conversationId);
    const scope = parseAccount(a, input.account);
    if (scope && ids.length) ids = await conversationsOfAccount(d, a, scope, mems);
    if (!ids.length) return paged([], 0, { ...input, dir: "desc" });
    const total = ids.length;
    const convs = await d.select().from(s.conversations).where(inArray(s.conversations.id, ids)).orderBy(desc(s.conversations.lastMessageAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const cids = convs.map((c) => c.id);
    const others = cids.length ? await d.select().from(s.conversationMembers).where(inArray(s.conversationMembers.conversationId, cids)) : [];
    const reqIds = [...new Set(convs.map((c) => c.requestId).filter(Boolean))] as string[];
    const reqs = reqIds.length ? await d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [];
    const items = [];
    for (const c of convs) {
      const mem = others.filter((m) => m.conversationId === c.id);
      const mine = mem.find((m) => m.userId === a.user.id);
      const unreadReal = await d.execute(sql`SELECT COUNT(*) as c FROM messages WHERE conversationId = ${c.id} AND createdAt > ${mine?.lastReadAt ?? new Date(0)} AND (senderUserId IS NULL OR senderUserId <> ${a.user.id})`);
      const unreadCount = Number(((unreadReal as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0));
      const revealed = c.type !== "request" && c.type !== "support";
      const partnerIds = mem.filter((m) => m.userId !== a.user.id).map((m) => m.userId);
      const provs = partnerIds.length && !revealed ? await d.select({ alias: s.quotations.alias, requestId: s.quotations.requestId }).from(s.quotations).where(and(inArray(s.quotations.providerUserId, partnerIds), eq(s.quotations.requestId, c.requestId ?? "_"))) : [];
      items.push({ id: c.id, type: c.hoodListingId ? ("hood" as const) : c.type, subject: shownSubject(c.subject), lastMessageAt: c.lastMessageAt, lastMessagePreview: c.lastMessagePreview, requestId: c.requestId, projectId: c.projectId, request: reqs.find((r) => r.id === c.requestId) ?? null, unread: unreadCount, partnerLabels: revealed ? [] : provs.map((p) => aliasLabel(p.alias, "en")), revealed, blocked: mine?.blocked ?? false });
    }
    return paged(items, total, { ...input, dir: "desc" });
  }),

  messages: actorProcedure.input(z.object({ conversationId: z.string().max(26), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(50) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const m = await one(d.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, input.conversationId), eq(s.conversationMembers.userId, a.user.id))));
    if (!m) throw notFound("Conversation");
    const conv = must(await one(d.select().from(s.conversations).where(eq(s.conversations.id, input.conversationId))), "Conversation");
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM messages WHERE conversationId = ${conv.id}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.messages).where(eq(s.messages.conversationId, conv.id)).orderBy(desc(s.messages.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    await d.update(s.conversationMembers).set({ lastReadAt: new Date() }).where(eq(s.conversationMembers.id, m.id));
    const revealed = conv.type !== "request" || Boolean(await one(d.select({ id: s.identityReveals.id }).from(s.identityReveals).where(and(eq(s.identityReveals.requestId, conv.requestId ?? "_"), eq(s.identityReveals.revealedToUserId, a.user.id)))));
    const mids = rows.map((r) => r.id);
    const atts = mids.length
      ? await d.select({ id: s.attachments.id, messageId: s.attachments.messageId, name: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size, scanStatus: s.attachments.scanStatus }).from(s.attachments).where(and(inArray(s.attachments.messageId, mids), sql`${s.attachments.scanStatus} <> 'rejected'`))
      : [];
    return { conversation: { id: conv.id, type: conv.hoodListingId ? ("hood" as const) : conv.type, requestId: conv.requestId, projectId: conv.projectId, revealed, blocked: m.blocked, subject: shownSubject(conv.subject) }, items: rows.reverse().map((r) => ({ id: r.id, senderUserId: r.senderUserId, mine: r.senderUserId === a.user.id, body: r.body, type: r.messageType, contactBlocked: r.contactBlocked, createdAt: r.createdAt, attachments: atts.filter((x) => x.messageId === r.id).map(({ messageId: _m, ...rest }) => rest) })), total, page: input.page, pageSize: input.pageSize };
  }),

  send: actorProcedure.input(z.object({ conversationId: z.string().max(26), body: z.string().max(4000).default(""), attachmentIds: z.array(z.string().max(26)).max(10).default([]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`msg:${a.user.id}`, 60, 60_000);
    const d = db();
    const conv = must(await one(d.select().from(s.conversations).where(eq(s.conversations.id, input.conversationId))), "Conversation");
    const mem = await one(d.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, conv.id), eq(s.conversationMembers.userId, a.user.id))));
    if (!mem) throw notFound("Conversation");
    if (conv.type === "support") {
      // support threads: staff may reply; the user may reply to open tickets
      const tid = conv.subject?.replace("ticket:", "");
      const t = tid ? await one(d.select().from(s.supportTickets).where(eq(s.supportTickets.id, tid))) : null;
      if (t && t.userId === a.user.id && ["resolved", "closed"].includes(t.status)) throw badRequest("This ticket is closed");
      if (t && a.staff && t.userId !== a.user.id) await d.update(s.supportTickets).set({ status: t.status === "open" ? "in_progress" : t.status, assignedToUserId: t.assignedToUserId ?? a.user.id }).where(eq(s.supportTickets.id, t.id));
    }
    if (conv.type === "dispute") {
      const did = conv.subject?.replace("dispute:", "");
      const x = did ? await one(d.select().from(s.disputes).where(eq(s.disputes.id, did))) : null;
      if (x && ["cancelled", "resolved_buyer", "resolved_provider", "resolved_split"].includes(x.status)) throw badRequest("This dispute is closed");
    }
    const body = input.body.trim();
    const ids = [...new Set(input.attachmentIds)];
    if (!body && !ids.length) throw badRequest("Write a message or attach a file");
    const target: ConvTarget = conv.hoodListingId ? { hoodListingId: conv.hoodListingId, conversationId: conv.id } : conv.projectId ? { projectId: conv.projectId } : conv.requestId ? { requestId: conv.requestId, quotationId: conv.quotationId } : conv.type === "dispute" ? { disputeId: conv.subject?.replace("dispute:", "") ?? "_" } : { ticketId: conv.subject?.replace("ticket:", "") ?? "_" };
    const r = await d.transaction(async (tx) => {
      const members = await tx.select().from(s.conversationMembers).where(eq(s.conversationMembers.conversationId, conv.id));
      const drafts = ids.length
        ? await tx.select().from(s.attachments).where(and(inArray(s.attachments.id, ids), eq(s.attachments.ownerUserId, a.user.id), eq(s.attachments.conversationId, conv.id), sql`${s.attachments.messageId} IS NULL`))
        : [];
      if (drafts.length !== ids.length) throw badRequest("One or more attachments are invalid or were already sent");
      const revealed = await pairRevealed(tx, conv, a.user.id, members.map((m) => m.userId));
      if (!revealed) {
        // contact details must not leak through file names before identity reveal
        for (const f of drafts) {
          const flt = filterContactInfo(f.displayName);
          if (flt.blocked) throw badRequest("Attachment file name contains contact details. Rename the file before award.");
        }
      }
      const text = body || drafts.map((f) => f.displayName).join(", ").slice(0, 4000);
      const msg = await sendMessage(tx, a, target, text, drafts.length ? "attachment" : "text");
      if (drafts.length) await tx.update(s.attachments).set({ messageId: msg.id }).where(inArray(s.attachments.id, drafts.map((f) => f.id)));
      return msg;
    });
    return r;
  }),

  /** Block/unblock the conversation for the caller (they stop receiving messages/notifications). */
  setBlocked: actorProcedure.input(z.object({ conversationId: z.string().max(26), blocked: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const m = await one(d.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, input.conversationId), eq(s.conversationMembers.userId, a.user.id))));
    if (!m) throw notFound("Conversation");
    await d.update(s.conversationMembers).set({ blocked: input.blocked }).where(eq(s.conversationMembers.id, m.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.blocked ? "conversation.block" : "conversation.unblock", entityType: "conversation", entityId: m.conversationId });
    return { ok: true };
  }),

  reportMessage: actorProcedure.input(z.object({ messageId: z.string().max(26), reason: z.string().min(3).max(120), details: z.string().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const msg = must(await one(d.select().from(s.messages).where(eq(s.messages.id, input.messageId))), "Message");
    const mem = await one(d.select().from(s.conversationMembers).where(and(eq(s.conversationMembers.conversationId, msg.conversationId), eq(s.conversationMembers.userId, a.user.id))));
    if (!mem) throw notFound("Message");
    await d.insert(s.moderationReports).values({ id: newId(), reporterUserId: a.user.id, targetType: "message", targetId: msg.id, reason: input.reason, details: input.details ?? null });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "moderation.report", entityType: "message", entityId: msg.id, reason: input.reason });
    return { ok: true };
  }),
});

/** Notification type prefixes behind each tab of the notifications page. */
export const NOTIFICATION_GROUPS: Record<"offers" | "deals" | "messages", string[]> = {
  offers: ["request.", "quote.", "auction.", "tender.", "award.", "group.", "visit.", "final_offer.", "rfi."],
  deals: ["contract.", "invoice.", "payment", "delivery.", "milestone.", "project.", "warranty.", "maintenance.", "refund.", "change.", "return.", "credit."],
  messages: ["message.", "ticket.", "dispute.", "review."],
};

/**
 * `total` and `unread` stop at NOTIFICATION_COUNT_CAP: every screen needs only "any unread", the bell's number (shown
 * as 99+ above 99) and whether there is more to show (at most 100 rows), and an exact count read every row of a large
 * account (MWV-P2: 4.9 s and 2.0 s for 850k notifications; capped through nt_scope, 10 ms).
 */
export const NOTIFICATION_COUNT_CAP = 1000;
async function cappedCount(d: ReturnType<typeof db>, where: SQL | undefined): Promise<number> {
  const [rows] = (await d.execute(sql`SELECT COUNT(*) AS c FROM (SELECT 1 FROM notifications FORCE INDEX (nt_scope) WHERE ${where} LIMIT ${NOTIFICATION_COUNT_CAP}) capped`)) as unknown as [Array<{ c: number }>];
  return Number(rows[0]?.c ?? 0);
}

export const notificationRouter = router({
  /**
   * Notifications of the account in use: `scopes` are its keys ("buyer", "provider", "company:<id>", ...); notices
   * for every account ("all") are always included. Without scopes, everything (older clients).
   */
  list: actorProcedure.input(z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(30), unreadOnly: z.boolean().default(false), scopes: z.array(z.string().max(40)).max(8).optional(), group: z.enum(["offers", "deals", "messages"]).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    await backfillScopes(d, a.user.id);
    const mine = and(eq(s.notifications.userId, a.user.id), inScopes(input.scopes ?? []));
    const conds = [mine];
    if (input.unreadOnly) conds.push(sql`${s.notifications.readAt} IS NULL`);
    // the notifications page tabs: offers and requests · contracts, work and payments · messages, support and disputes
    if (input.group) conds.push(sql`(${sql.join(NOTIFICATION_GROUPS[input.group].map((p) => sql`${s.notifications.type} LIKE ${`${p}%`}`), sql` OR `)})`);
    const where = and(...conds);
    const total = await cappedCount(d, where);
    const rows = await d.select().from(s.notifications).where(where).orderBy(desc(s.notifications.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const unread = await cappedCount(d, sql`${mine} AND readAt IS NULL`);
    return { items: rows, total, unread, page: input.page, pageSize: input.pageSize };
  }),

  /** Unread count of each account, so the account menu can say where something is waiting. */
  unreadByAccount: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    await backfillScopes(d, ctx.actor.user.id);
    const rows = (await d.execute(sql`SELECT scope, COUNT(*) as c FROM notifications WHERE userId = ${ctx.actor.user.id} AND readAt IS NULL GROUP BY scope`)) as unknown as [Array<{ scope: string | null; c: number }>];
    return Object.fromEntries(rows[0].map((r) => [r.scope ?? SCOPE_ALL, Number(r.c)])) as Record<string, number>;
  }),

  markRead: actorProcedure.input(z.object({ ids: z.array(z.string().max(26)).max(200) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!input.ids.length) return { ok: true };
    await db().update(s.notifications).set({ readAt: new Date() }).where(and(eq(s.notifications.userId, a.user.id), inArray(s.notifications.id, input.ids)));
    return { ok: true };
  }),

  /** Mark read in the account in use only (with `scopes`), so another account's unread items stay visible there. */
  markAllRead: actorProcedure.input(z.object({ scopes: z.array(z.string().max(40)).max(8).optional() }).optional()).mutation(async ({ ctx, input }) => {
    await db().update(s.notifications).set({ readAt: new Date() }).where(and(eq(s.notifications.userId, ctx.actor.user.id), sql`${s.notifications.readAt} IS NULL`, inScopes(input?.scopes ?? [])));
    return { ok: true };
  }),

  /** Email notification preferences by category, plus whether the platform currently sends email at all. */
  emailPrefs: actorProcedure.query(async ({ ctx }) => {
    const row = (await db().select().from(s.userSettings).where(eq(s.userSettings.userId, ctx.actor.user.id)).limit(1))[0];
    const flagOn = await flagEnabled(FLAGS.emailProvider);
    return { emailActive: flagOn && emailSendingConfigured(), email: ctx.actor.user.email ?? null, categories: readEmailPrefs(row?.notifPrefs) };
  }),

  setEmailPref: actorProcedure.input(z.object({ category: z.enum(EMAIL_CATEGORIES), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    if (isMandatory(input.category) && !input.enabled) throw badRequest("Account and security emails cannot be turned off");
    await setEmailCategory(ctx.actor.user.id, input.category, input.enabled);
    return { ok: true };
  }),

  /** «التنبيه بالرسائل»: important events by SMS or WhatsApp (services/textAlerts). */
  textPrefs: actorProcedure.query(async ({ ctx }) => {
    const row = (await db().select().from(s.userSettings).where(eq(s.userSettings.userId, ctx.actor.user.id)).limit(1))[0];
    const u = ctx.actor.user;
    return {
      channel: textChannelOf(row?.notifPrefs),
      phone: u.phone && u.phoneVerifiedAt ? u.phone : null,
      ready: { sms: channelReady("sms"), whatsapp: channelReady("whatsapp") },
      events: Object.entries(TEXT_EVENTS).map(([type, l]) => ({ type, ar: l.ar, en: l.en })),
      dailyCap: TEXT_DAILY_CAP,
    };
  }),

  setTextChannel: actorProcedure.input(z.object({ channel: z.enum(["sms", "whatsapp"]).nullable() })).mutation(async ({ ctx, input }) => {
    const u = ctx.actor.user;
    if (input.channel && !(u.phone && u.phoneVerifiedAt)) throw badRequest("Add and verify your phone number first");
    const d = db();
    const row = (await d.select().from(s.userSettings).where(eq(s.userSettings.userId, u.id)).limit(1))[0];
    const notifPrefs = withTextChannel(row?.notifPrefs, input.channel);
    if (row) await d.update(s.userSettings).set({ notifPrefs }).where(eq(s.userSettings.userId, u.id));
    else await d.insert(s.userSettings).values({ userId: u.id, notifPrefs });
    return { ok: true };
  }),

  unreadCount: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const n = await d.execute(sql`SELECT COUNT(*) as c FROM notifications WHERE userId = ${ctx.actor.user.id} AND readAt IS NULL`);
    return { count: Number(((n as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0)) };
  }),
});
