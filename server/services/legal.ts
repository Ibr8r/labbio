/**
 * Consent to the terms and the privacy policy, by version. Each published page in ACCEPT_SLUGS has an
 * `acceptVersion`; a signed-in person who has not accepted the current version is asked to before going on
 * (the app shows a blocking dialog from me.bootstrap.pendingTerms). Acceptances are kept as rows, never edited.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, newId, type DbOrTx } from "./core";
import { clientIp } from "./auth/phoneOtp";
import { maskIp } from "./auth/sessions";

export const ACCEPT_SLUGS = ["terms", "privacy"] as const;

export type PendingTerm = { slug: string; version: number; titleAr: string; titleEn: string };

/** The terms pages this person still has to accept (current versions they have not accepted). */
export async function pendingTerms(d: DbOrTx, userId: number): Promise<PendingTerm[]> {
  const pages = await d.select({ slug: s.cmsPages.slug, version: s.cmsPages.acceptVersion, titleAr: s.cmsPages.titleAr, titleEn: s.cmsPages.titleEn })
    .from(s.cmsPages).where(and(inArray(s.cmsPages.slug, [...ACCEPT_SLUGS]), eq(s.cmsPages.isPublished, true)));
  if (!pages.length) return [];
  const done = await d.select({ slug: s.termsAcceptances.slug, version: s.termsAcceptances.version }).from(s.termsAcceptances)
    .where(and(eq(s.termsAcceptances.userId, userId), inArray(s.termsAcceptances.slug, pages.map((p) => p.slug))));
  const has = new Set(done.map((x) => `${x.slug}:${x.version}`));
  return pages.filter((p) => !has.has(`${p.slug}:${p.version}`)).sort((a, b) => ACCEPT_SLUGS.indexOf(a.slug as never) - ACCEPT_SLUGS.indexOf(b.slug as never));
}

export const legalRouter = router({
  /** Records consent to the versions the person was shown. A version that changed meanwhile is refused, so they read the new one. */
  accept: actorProcedure.input(z.object({ items: z.array(z.object({ slug: z.enum(ACCEPT_SLUGS), version: z.number().int().positive() })).min(1).max(5) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const userId = ctx.actor.user.id;
    const current = await d.select({ slug: s.cmsPages.slug, version: s.cmsPages.acceptVersion }).from(s.cmsPages).where(inArray(s.cmsPages.slug, input.items.map((i) => i.slug)));
    for (const item of input.items) {
      const page = current.find((p) => p.slug === item.slug);
      if (!page || page.version !== item.version) throw badRequest("The terms were updated: read the new version and accept again");
    }
    const ip = maskIp(clientIp(ctx.req as never));
    for (const item of input.items) {
      const exists = await d.select({ id: s.termsAcceptances.id }).from(s.termsAcceptances)
        .where(and(eq(s.termsAcceptances.userId, userId), eq(s.termsAcceptances.slug, item.slug), eq(s.termsAcceptances.version, item.version))).limit(1);
      if (!exists.length) await d.insert(s.termsAcceptances).values({ id: newId(), userId, slug: item.slug, version: item.version, ipMasked: ip });
    }
    await audit(d, { actorUserId: userId, actorRole: actorLabel(ctx.actor), action: "terms.accept", entityType: "user", entityId: String(userId), after: { items: input.items } });
    return { ok: true as const, pending: await pendingTerms(d, userId) };
  }),

  /** What this person accepted (for the account's privacy page). */
  mine: actorProcedure.query(async ({ ctx }) =>
    db().select({ slug: s.termsAcceptances.slug, version: s.termsAcceptances.version, acceptedAt: s.termsAcceptances.acceptedAt }).from(s.termsAcceptances)
      .where(eq(s.termsAcceptances.userId, ctx.actor.user.id)).orderBy(s.termsAcceptances.acceptedAt)),
});
