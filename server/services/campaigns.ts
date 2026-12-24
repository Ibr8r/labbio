/**
 * «حارتي» seasonal campaigns: the platform team creates one (a service, emirates, dates); people see it in
 * «My neighbourhood» with the open group requests nearby in that service and start a group request with the service
 * already chosen. Campaigns promise no price or discount: providers still compete with offers.
 */
import { and, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, newId, notFound, staffProcedure } from "./core";
import { UAE_EMIRATES } from "../domain/constants";

const codes = UAE_EMIRATES.map((e) => e.code) as [string, ...string[]];
const campaignInput = z.object({
  id: z.string().max(26).optional(),
  titleAr: z.string().trim().min(3).max(160),
  titleEn: z.string().trim().min(3).max(160),
  bodyAr: z.string().trim().max(1000).optional(),
  bodyEn: z.string().trim().max(1000).optional(),
  categoryId: z.string().max(26).nullable().optional(),
  emirates: z.array(z.enum(codes)).max(7).nullable().optional(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  active: z.boolean().default(true),
});

async function categoriesOf(ids: Array<string | null>) {
  const list = ids.filter((x): x is string => Boolean(x));
  if (!list.length) return [];
  return db().select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, slug: s.categories.slug }).from(s.categories).where(inArray(s.categories.id, [...new Set(list)]));
}

export const campaignRouter = router({
  /** People: the campaigns running now (in my emirate, or in all emirates), newest first. */
  active: actorProcedure.input(z.object({ emirateCode: z.string().max(8).optional() }).optional()).query(async ({ input }) => {
    const now = new Date();
    const rows = await db().select().from(s.neighbourhoodCampaigns)
      .where(and(eq(s.neighbourhoodCampaigns.active, true), lte(s.neighbourhoodCampaigns.startsAt, now), gte(s.neighbourhoodCampaigns.endsAt, now)))
      .orderBy(desc(s.neighbourhoodCampaigns.startsAt)).limit(20);
    const em = input?.emirateCode;
    const shown = rows.filter((c) => !em || !c.emirates?.length || c.emirates.includes(em)).slice(0, 5);
    const cats = await categoriesOf(shown.map((c) => c.categoryId));
    return shown.map((c) => ({ id: c.id, titleAr: c.titleAr, titleEn: c.titleEn, bodyAr: c.bodyAr, bodyEn: c.bodyEn, emirates: c.emirates, endsAt: c.endsAt, category: cats.find((x) => x.id === c.categoryId) ?? null }));
  }),

  /** Platform team: every campaign, newest first. */
  list: staffProcedure("settings.manage").query(async () => {
    const rows = await db().select().from(s.neighbourhoodCampaigns).orderBy(desc(s.neighbourhoodCampaigns.createdAt)).limit(200);
    const cats = await categoriesOf(rows.map((c) => c.categoryId));
    const now = Date.now();
    return rows.map((c) => ({ ...c, category: cats.find((x) => x.id === c.categoryId) ?? null, running: c.active && c.startsAt.getTime() <= now && c.endsAt.getTime() >= now }));
  }),

  /** Platform team: create or change a campaign. */
  save: staffProcedure("settings.manage").input(campaignInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (input.endsAt <= input.startsAt) throw badRequest("The campaign must end after it starts");
    if (input.endsAt.getTime() - input.startsAt.getTime() > 180 * 86_400_000) throw badRequest("A campaign runs for 6 months at most");
    const d = db();
    if (input.categoryId && !(await d.select({ id: s.categories.id }).from(s.categories).where(eq(s.categories.id, input.categoryId)).limit(1))[0]) throw notFound("Category");
    const vals = {
      titleAr: input.titleAr, titleEn: input.titleEn, bodyAr: input.bodyAr || null, bodyEn: input.bodyEn || null,
      categoryId: input.categoryId ?? null, emirates: input.emirates?.length ? input.emirates : null,
      startsAt: input.startsAt, endsAt: input.endsAt, active: input.active,
    };
    let id = input.id;
    if (id) {
      const before = (await d.select().from(s.neighbourhoodCampaigns).where(eq(s.neighbourhoodCampaigns.id, id)).limit(1))[0];
      if (!before) throw notFound("Campaign");
      await d.update(s.neighbourhoodCampaigns).set(vals).where(eq(s.neighbourhoodCampaigns.id, id));
    } else {
      id = newId();
      await d.insert(s.neighbourhoodCampaigns).values({ id, ...vals, createdBy: a.user.id });
    }
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.id ? "campaign.update" : "campaign.create", entityType: "neighbourhood_campaign", entityId: id, after: vals });
    return { id };
  }),
});
