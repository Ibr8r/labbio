/**
 * Company request templates: a company saves the details of one of its requests under a name, and any member who
 * may create requests starts a new draft from it. The copy uses the same rules as «request again»
 * (requestCopyInput) and the same save (saveInto), so a template can never create anything a normal draft could not.
 * Dates, invitations and files are chosen afresh each time. Templates are archived, never deleted.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, newId, notFound, orgMembership, requireOrgCap, type Actor } from "./core";
import { requestCopyInput, saveInto, type SaveRequestInput } from "./requests";

export const MAX_TEMPLATES = 100;
const DROP = ["quotesDeadline", "startDate", "invitedUserIds", "attachmentIds", "sourceTemplateId"] as const;
type Payload = Omit<SaveRequestInput, (typeof DROP)[number]>;

function member(a: Actor, orgId: string) {
  const m = orgMembership(a, orgId);
  if (!m) throw notFound("Organization");
  return m;
}
/** the person who saved it, or the company's owner/manager */
const canManage = (a: Actor, t: { orgId: string; createdByUserId: number }) => t.createdByUserId === a.user.id || ["owner", "manager"].includes(orgMembership(a, t.orgId)?.role ?? "");

async function loadTemplate(a: Actor, id: string) {
  const t = (await db().select().from(s.requestTemplates).where(eq(s.requestTemplates.id, id)).limit(1))[0];
  if (!t || !orgMembership(a, t.orgId)) throw notFound("Template");
  return t;
}
const nameInput = z.string().trim().min(3).max(120);

async function nameTaken(orgId: string, name: string, exceptId?: string) {
  const rows = await db().select({ id: s.requestTemplates.id }).from(s.requestTemplates)
    .where(and(eq(s.requestTemplates.orgId, orgId), isNull(s.requestTemplates.archivedAt), eq(s.requestTemplates.name, name)));
  return rows.some((r) => r.id !== exceptId);
}

export const requestTemplateRouter = router({
  list: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    member(ctx.actor, input.orgId);
    const d = db();
    const rows = await d.select().from(s.requestTemplates).where(and(eq(s.requestTemplates.orgId, input.orgId), isNull(s.requestTemplates.archivedAt)))
      .orderBy(desc(s.requestTemplates.lastUsedAt), desc(s.requestTemplates.createdAt)).limit(MAX_TEMPLATES);
    const payloads = rows.map((r) => r.payload as Payload);
    const catIds = [...new Set(payloads.map((p) => p.categoryId).filter(Boolean))];
    const cats = catIds.length ? await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, catIds)) : [];
    const userIds = [...new Set(rows.map((r) => r.createdByUserId))];
    const users = userIds.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, userIds)) : [];
    return rows.map((r, i) => {
      const p = payloads[i];
      const c = cats.find((x) => x.id === p.categoryId);
      return {
        id: r.id, name: r.name, title: p.title, itemsCount: p.items?.length ?? 0, category: c ? { nameAr: c.nameAr, nameEn: c.nameEn } : null,
        emirateCode: p.emirateCode ?? null, useCount: r.useCount, lastUsedAt: r.lastUsedAt, createdAt: r.createdAt,
        createdBy: users.find((u) => u.id === r.createdByUserId)?.name ?? null, canManage: canManage(ctx.actor, r),
      };
    });
  }),

  /** Save one of the company's requests as a template. */
  saveFromRequest: actorProcedure.input(z.object({ requestId: z.string().max(26), name: nameInput })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
    if (!r || !r.buyerOrgId || !orgMembership(a, r.buyerOrgId)) throw notFound("Request");
    requireOrgCap(a, r.buyerOrgId, "request.create");
    const count = Number((await d.select({ n: sql<number>`count(*)` }).from(s.requestTemplates).where(and(eq(s.requestTemplates.orgId, r.buyerOrgId), isNull(s.requestTemplates.archivedAt))))[0]?.n ?? 0);
    if (count >= MAX_TEMPLATES) throw badRequest(`A company can keep up to ${MAX_TEMPLATES} templates. Archive one first`);
    if (await nameTaken(r.buyerOrgId, input.name)) throw badRequest("A template with this name already exists");
    const full = await requestCopyInput(d, r);
    const payload: Record<string, unknown> = { ...full };
    for (const k of DROP) delete payload[k];
    const id = newId();
    await d.insert(s.requestTemplates).values({ id, orgId: r.buyerOrgId, name: input.name, sourceRequestId: r.id, payload, createdByUserId: a.user.id });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request_template.create", entityType: "request_template", entityId: id, after: { name: input.name, sourceRequestId: r.id } });
    return { id };
  }),

  /** Start a new draft from a template (offers close in 7 days until the person changes it). */
  use: actorProcedure.input(z.object({ templateId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const t = await loadTemplate(a, input.templateId);
    if (t.archivedAt) throw badRequest("This template is archived");
    requireOrgCap(a, t.orgId, "request.create");
    const draft: SaveRequestInput = { ...(t.payload as Payload), buyerOrgId: t.orgId, quotesDeadline: new Date(Date.now() + 7 * 86400_000), invitedUserIds: [], attachmentIds: [], sourceTemplateId: t.id };
    const d = db();
    const saved = await d.transaction(async (tx) => {
      const res = await saveInto(tx, a, draft, "draft", "create");
      await tx.update(s.requestTemplates).set({ useCount: sql`${s.requestTemplates.useCount} + 1`, lastUsedAt: new Date() }).where(eq(s.requestTemplates.id, t.id));
      return res;
    });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request_template.use", entityType: "request_template", entityId: t.id, after: { requestId: saved.id } });
    return saved;
  }),

  rename: actorProcedure.input(z.object({ templateId: z.string().max(26), name: nameInput })).mutation(async ({ ctx, input }) => {
    const t = await loadTemplate(ctx.actor, input.templateId);
    if (!canManage(ctx.actor, t)) throw badRequest("Only the person who saved the template or a company manager can change it");
    if (t.archivedAt) throw badRequest("This template is archived");
    if (await nameTaken(t.orgId, input.name, t.id)) throw badRequest("A template with this name already exists");
    await db().update(s.requestTemplates).set({ name: input.name }).where(eq(s.requestTemplates.id, t.id));
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "request_template.rename", entityType: "request_template", entityId: t.id, before: { name: t.name }, after: { name: input.name } });
    return { ok: true };
  }),

  archive: actorProcedure.input(z.object({ templateId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const t = await loadTemplate(ctx.actor, input.templateId);
    if (!canManage(ctx.actor, t)) throw badRequest("Only the person who saved the template or a company manager can change it");
    if (t.archivedAt) return { ok: true };
    await db().update(s.requestTemplates).set({ archivedAt: new Date() }).where(eq(s.requestTemplates.id, t.id));
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "request_template.archive", entityType: "request_template", entityId: t.id });
    return { ok: true };
  }),
});
