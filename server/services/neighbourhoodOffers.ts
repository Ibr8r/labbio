/**
 * «حارتي» — a provider's neighbourhood offer (item 3 of the owner's «حارتي» list).
 *
 * A provider takes one of its fixed-price packages to one area or compound on a visit day: «AC cleaning in Al Barsha
 * on Saturday — 15% off once 5 homes book». Neighbours book with their own number of units; a booking is not an order
 * and costs nothing. Once the minimum number of homes has booked, each neighbour confirms their own order at the
 * discounted price: an ordinary package order (request, offer, contract, project, invoice, warranty, review), in their
 * own name and with their own private address. Neighbours never see each other; the provider sees how many homes booked
 * and, after a neighbour confirms, that neighbour's order as with any package order.
 *
 * Only an approximate point (~100 m) of the area is kept, as for group requests.
 */
import { and, asc, between, desc, eq, gt, inArray, like, or } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, rateLimit, requireOrgCap, type Actor, type DbOrTx } from "./core";
import { D, round2 } from "../domain/money";
import { UAE_EMIRATES } from "../domain/constants";
import { distanceBucket, distanceKm, roundCoord, sameCommunity } from "../../shared/nearby";
import { point, pointInput } from "./groupRequests";
import { orderPackageTx, publicPackage, servedEmirates } from "./packages";
import { isBusy } from "./requests";
import { publicWhere } from "./providerPages";

const DAY = 86_400_000;
type Offer = typeof s.neighbourhoodOffers.$inferSelect;

/** The provider account that owns neighbourhood offers (as for packages). */
function offerOwner(a: Actor) {
  const p = a.serviceProvider;
  if (!p) throw forbidden("Neighbourhood offers belong to a service provider account");
  if (p.orgId) requireOrgCap(a, p.orgId, "org.manage");
  return p;
}

/** The discounted unit price: package price less the offer's discount, to the fils. */
export const offerUnitPrice = (price: string, discountPct: string | number) => round2(D(price).mul(D(100).minus(D(discountPct))).div(100));

/** Bookings that still count (booked or already ordered). */
async function liveBookings(d: DbOrTx, offerIds: string[]) {
  if (!offerIds.length) return [];
  return d.select({ offerId: s.neighbourhoodOfferBookings.offerId, userId: s.neighbourhoodOfferBookings.userId, units: s.neighbourhoodOfferBookings.units, status: s.neighbourhoodOfferBookings.status, requestId: s.neighbourhoodOfferBookings.requestId })
    .from(s.neighbourhoodOfferBookings).where(and(inArray(s.neighbourhoodOfferBookings.offerId, offerIds), inArray(s.neighbourhoodOfferBookings.status, ["booked", "ordered"])));
}

const bookable = (o: Offer, now = Date.now()) => o.status === "open" && new Date(o.bookBy).getTime() > now;
/** Confirming stays possible until the visit day itself. */
const confirmable = (o: Offer, now = Date.now()) => o.status === "open" && new Date(o.visitDate).getTime() + DAY > now;

const offerInput = z.object({
  id: z.string().max(26).optional(),
  packageId: z.string().max(26),
  emirateCode: z.string().max(8),
  area: z.string().trim().max(200).optional(),
  community: z.string().trim().max(120).optional(),
  near: pointInput,
  visitDate: z.coerce.date(),
  bookBy: z.coerce.date(),
  minHomes: z.number().int().min(2).max(50),
  maxHomes: z.number().int().min(2).max(100),
  discountPct: z.number().min(1).max(50),
  notes: z.string().trim().max(1000).optional(),
});

export const neighbourhoodOfferRouter = router({
  /* ------------------------------------------------------------ provider */

  /** Provider: my neighbourhood offers with how many homes booked. */
  mine: actorProcedure.query(async ({ ctx }) => {
    const p = ctx.actor.serviceProvider;
    if (!p) return [];
    const d = db();
    const rows = await d.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.providerProfileId, p.id)).orderBy(desc(s.neighbourhoodOffers.visitDate)).limit(100);
    if (!rows.length) return [];
    const [pkgs, books] = await Promise.all([
      d.select().from(s.servicePackages).where(inArray(s.servicePackages.id, [...new Set(rows.map((r) => r.packageId))])),
      liveBookings(d, rows.map((r) => r.id)),
    ]);
    const now = Date.now();
    return rows.map((o) => {
      const pkg = pkgs.find((x) => x.id === o.packageId);
      const bs = books.filter((b) => b.offerId === o.id);
      return {
        id: o.id, packageId: o.packageId, packageTitle: pkg?.title ?? null, price: pkg ? round2(pkg.price) : null, unitPrice: pkg ? offerUnitPrice(pkg.price, o.discountPct) : null, unitLabel: pkg?.unitLabel ?? null,
        emirateCode: o.emirateCode, area: o.area, communityName: o.communityName, hasPoint: o.nearLat != null,
        visitDate: o.visitDate, bookBy: o.bookBy, minHomes: o.minHomes, maxHomes: o.maxHomes, discountPct: Number(o.discountPct), notes: o.notes,
        status: o.status, bookingOpen: bookable(o, now), homes: bs.length, units: bs.reduce((acc, b) => acc + b.units, 0), ordered: bs.filter((b) => b.status === "ordered").length,
        reached: bs.length >= o.minHomes,
      };
    });
  }),

  /** Provider: offer one of my packages to an area on a visit day (or change an offer nobody has booked yet). */
  save: actorProcedure.input(offerInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = offerOwner(a);
    rateLimit(`hood-offer-save:${a.user.id}`, 30, 3600_000);
    if (p.verificationStatus !== "verified") throw badRequest("Only a verified provider can offer a neighbourhood visit");
    const now = Date.now();
    if (input.maxHomes < input.minHomes) throw badRequest("The most homes must be at least the minimum");
    if (input.bookBy.getTime() <= now) throw badRequest("Bookings must close in the future");
    if (input.visitDate.getTime() < input.bookBy.getTime()) throw badRequest("The visit day must come after bookings close");
    if (input.visitDate.getTime() > now + 60 * DAY) throw badRequest("The visit day must be within 60 days");
    if (!UAE_EMIRATES.some((e) => e.code === input.emirateCode)) throw badRequest("This package is not offered in your emirate");
    const near = point(input.near);
    if (!near && !input.area && !input.community) throw badRequest("Name the area or compound, or add its approximate location");
    const d = db();
    return d.transaction(async (tx) => {
      const pkg = (await tx.select().from(s.servicePackages).where(eq(s.servicePackages.id, input.packageId)).limit(1))[0];
      if (!pkg || pkg.providerProfileId !== p.id) throw notFound("Package");
      if (pkg.status !== "active") throw badRequest("Only an active package can be offered to a neighbourhood");
      if (!(await servedEmirates(tx, pkg)).includes(input.emirateCode)) throw badRequest("This package is not offered in your emirate");
      const values = {
        packageId: pkg.id, emirateCode: input.emirateCode, area: input.area || null, communityName: input.community || null,
        nearLat: near ? String(near.lat) : null, nearLng: near ? String(near.lng) : null,
        visitDate: input.visitDate, bookBy: input.bookBy, minHomes: input.minHomes, maxHomes: input.maxHomes, discountPct: String(input.discountPct), notes: input.notes || null,
      };
      if (input.id) {
        const o = (await tx.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.id, input.id)).for("update"))[0];
        if (!o || o.providerProfileId !== p.id) throw notFound("Neighbourhood offer");
        if (o.status !== "open") throw badRequest("This neighbourhood offer was cancelled");
        if ((await liveBookings(tx, [o.id])).length) throw badRequest("Neighbours have booked this offer; cancel it and make a new one to change it");
        await tx.update(s.neighbourhoodOffers).set(values).where(eq(s.neighbourhoodOffers.id, o.id));
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.update", entityType: "neighbourhood_offer", entityId: o.id, after: values });
        return { id: o.id };
      }
      const open = await tx.select({ id: s.neighbourhoodOffers.id }).from(s.neighbourhoodOffers).where(and(eq(s.neighbourhoodOffers.providerProfileId, p.id), eq(s.neighbourhoodOffers.status, "open"), gt(s.neighbourhoodOffers.visitDate, new Date(now - DAY))));
      if (open.length >= 20) throw badRequest("You have 20 open neighbourhood offers; cancel one first");
      const id = newId();
      await tx.insert(s.neighbourhoodOffers).values({ id, providerProfileId: p.id, providerUserId: a.user.id, ...values });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.create", entityType: "neighbourhood_offer", entityId: id, after: values });
      return { id };
    });
  }),

  /** Provider: cancel an offer; neighbours who booked (and did not order yet) are told. Orders already made stay. */
  cancel: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = offerOwner(a);
    return db().transaction(async (tx) => {
      const o = (await tx.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.id, input.id)).for("update"))[0];
      if (!o || o.providerProfileId !== p.id) throw notFound("Neighbourhood offer");
      if (o.status === "cancelled") return { ok: true };
      await tx.update(s.neighbourhoodOffers).set({ status: "cancelled" }).where(eq(s.neighbourhoodOffers.id, o.id));
      const booked = await tx.select({ userId: s.neighbourhoodOfferBookings.userId }).from(s.neighbourhoodOfferBookings).where(and(eq(s.neighbourhoodOfferBookings.offerId, o.id), eq(s.neighbourhoodOfferBookings.status, "booked")));
      await tx.update(s.neighbourhoodOfferBookings).set({ status: "cancelled" }).where(and(eq(s.neighbourhoodOfferBookings.offerId, o.id), eq(s.neighbourhoodOfferBookings.status, "booked")));
      await notify(tx, booked.map((b) => b.userId), { type: "hood.offerCancelled", titleAr: "أُلغي عرض الحارة الذي حجزت فيه", titleEn: "A neighbourhood offer you booked was cancelled", bodyAr: "ألغى المزوّد زيارته للحارة. لم يُسجَّل عليك أي طلب أو مبلغ.", bodyEn: "The provider cancelled the neighbourhood visit. No order or charge was made.", link: "/app/neighbourhood?tab=offers", scope: "buyer" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.cancel", entityType: "neighbourhood_offer", entityId: o.id, after: { notified: booked.length } });
      return { ok: true };
    });
  }),

  /* ------------------------------------------------------------ neighbours */

  /** Open neighbourhood offers near me (by approximate point, compound name, or emirate and area). */
  nearby: actorProcedure.input(z.object({
    near: pointInput, radiusKm: z.union([z.literal(1), z.literal(2), z.literal(5)]).default(2),
    emirateCode: z.string().max(8).optional(), area: z.string().trim().max(120).optional(), community: z.string().trim().max(120).optional(),
  })).query(async ({ ctx, input }) => {
    rateLimit(`hood-offers:${ctx.actor.user.id}`, 120, 600_000);
    const d = db();
    const p = point(input.near);
    if (!p && !input.emirateCode && !input.community) return [];
    const now = new Date();
    const conds = [eq(s.neighbourhoodOffers.status, "open"), gt(s.neighbourhoodOffers.bookBy, now)];
    const word = (input.community ?? "").trim().split(/\s+/)[0]?.replace(/[%_]/g, "") ?? "";
    const byName = word.length >= 4 ? like(s.neighbourhoodOffers.communityName, `%${word}%`) : null;
    if (p) {
      const dLat = input.radiusKm / 111, dLng = input.radiusKm / (111 * Math.cos((p.lat * Math.PI) / 180));
      const box = and(between(s.neighbourhoodOffers.nearLat, String(roundCoord(p.lat - dLat - 0.001)), String(roundCoord(p.lat + dLat + 0.001))), between(s.neighbourhoodOffers.nearLng, String(roundCoord(p.lng - dLng - 0.001)), String(roundCoord(p.lng + dLng + 0.001))))!;
      // an offer named for my area (without a point) counts too, in my emirate
      const area = input.emirateCode && input.area ? and(eq(s.neighbourhoodOffers.emirateCode, input.emirateCode), like(s.neighbourhoodOffers.area, `%${input.area.replace(/[%_]/g, "")}%`)) : null;
      conds.push(or(...[box, byName, area].filter((x): x is NonNullable<typeof x> => Boolean(x)))!);
    } else if (input.emirateCode) {
      if (!UAE_EMIRATES.some((e) => e.code === input.emirateCode)) return [];
      const inEmirate = and(eq(s.neighbourhoodOffers.emirateCode, input.emirateCode), input.area ? like(s.neighbourhoodOffers.area, `%${input.area.replace(/[%_]/g, "")}%`) : undefined)!;
      conds.push(byName ? or(inEmirate, byName)! : inEmirate);
    } else if (byName) conds.push(byName);
    const rows = await d.select({ o: s.neighbourhoodOffers, pkg: s.servicePackages, prov: { id: s.providerProfiles.id, displayName: s.providerProfiles.displayName, ratingSum: s.providerProfiles.ratingSum, reviewCount: s.providerProfiles.reviewCount, busyUntil: s.providerProfiles.busyUntil, userId: s.providerProfiles.userId } })
      .from(s.neighbourhoodOffers)
      .innerJoin(s.servicePackages, eq(s.servicePackages.id, s.neighbourhoodOffers.packageId))
      .innerJoin(s.providerProfiles, eq(s.providerProfiles.id, s.neighbourhoodOffers.providerProfileId))
      .where(and(...conds, eq(s.servicePackages.status, "active"), publicWhere())).orderBy(asc(s.neighbourhoodOffers.visitDate)).limit(100);
    const live = rows.filter((r) => !isBusy(r.prov.busyUntil) && r.prov.userId !== ctx.actor.user.id);
    if (!live.length) return [];
    const [books, cats] = await Promise.all([
      liveBookings(d, live.map((r) => r.o.id)),
      d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, [...new Set(live.map((r) => r.pkg.categoryId))])),
    ]);
    const me = ctx.actor.user.id;
    const list = live.map(({ o, pkg, prov }) => {
      const km = p && o.nearLat != null && o.nearLng != null ? distanceKm(p, { lat: Number(o.nearLat), lng: Number(o.nearLng) }) : null;
      const same = sameCommunity(input.community, o.communityName);
      const bs = books.filter((b) => b.offerId === o.id);
      const mine = bs.find((b) => b.userId === me) ?? null;
      return {
        id: o.id, package: publicPackage(pkg), category: cats.find((c) => c.id === pkg.categoryId) ?? null,
        provider: { id: prov.id, name: prov.displayName, rating: prov.reviewCount ? Math.round((prov.ratingSum / prov.reviewCount) * 10) / 10 : null, reviewCount: prov.reviewCount },
        unitPrice: offerUnitPrice(pkg.price, o.discountPct), discountPct: Number(o.discountPct),
        emirateCode: o.emirateCode, area: o.area, communityName: o.communityName,
        distance: distanceBucket(km, same), km: km == null ? null : Math.round(km * 10) / 10,
        visitDate: o.visitDate, bookBy: o.bookBy, minHomes: o.minHomes, maxHomes: o.maxHomes, notes: o.notes,
        homes: bs.length, reached: bs.length >= o.minHomes, full: bs.length >= o.maxHomes,
        myBooking: mine ? { units: mine.units, status: mine.status, requestId: mine.requestId } : null,
      };
    });
    // the box is a square: keep what is within the radius, in my compound, or matched by area name (no point)
    return list.filter((x) => p == null || x.km == null || x.km <= input.radiusKm || x.distance === "same").slice(0, 50);
  }),

  /** My bookings (any area), newest visit first — so a booking stays visible after I change my area. */
  myBookings: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const mine = await d.select().from(s.neighbourhoodOfferBookings).where(and(eq(s.neighbourhoodOfferBookings.userId, ctx.actor.user.id), inArray(s.neighbourhoodOfferBookings.status, ["booked", "ordered"]))).limit(50);
    if (!mine.length) return [];
    const offers = await d.select({ o: s.neighbourhoodOffers, pkg: s.servicePackages }).from(s.neighbourhoodOffers).innerJoin(s.servicePackages, eq(s.servicePackages.id, s.neighbourhoodOffers.packageId)).where(inArray(s.neighbourhoodOffers.id, mine.map((b) => b.offerId)));
    const books = await liveBookings(d, offers.map((x) => x.o.id));
    return offers.map(({ o, pkg }) => {
      const b = mine.find((x) => x.offerId === o.id)!;
      const homes = books.filter((x) => x.offerId === o.id).length;
      return {
        offerId: o.id, title: pkg.title, unitLabel: pkg.unitLabel, unitPrice: offerUnitPrice(pkg.price, o.discountPct), discountPct: Number(o.discountPct),
        emirateCode: o.emirateCode, area: o.area, communityName: o.communityName, visitDate: o.visitDate, bookBy: o.bookBy,
        minHomes: o.minHomes, homes, reached: homes >= o.minHomes, offerStatus: o.status, canConfirm: b.status === "booked" && homes >= o.minHomes && confirmable(o),
        units: b.units, status: b.status, requestId: b.requestId,
      };
    }).sort((x, y) => new Date(y.visitDate).getTime() - new Date(x.visitDate).getTime());
  }),

  /** Book my home on a neighbourhood offer (no order and no charge yet). Booking again changes my units. */
  book: actorProcedure.input(z.object({ offerId: z.string().max(26), units: z.number().int().min(1).max(100) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-book:${a.user.id}`, 30, 3600_000);
    return db().transaction(async (tx) => {
      const o = (await tx.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.id, input.offerId)).for("update"))[0];
      if (!o) throw notFound("Neighbourhood offer");
      if (!bookable(o)) throw badRequest("Bookings for this neighbourhood offer are closed");
      if (o.providerUserId === a.user.id) throw badRequest("You cannot book your own neighbourhood offer");
      const pkg = (await tx.select().from(s.servicePackages).where(eq(s.servicePackages.id, o.packageId)).limit(1))[0];
      if (!pkg || pkg.status !== "active") throw badRequest("Bookings for this neighbourhood offer are closed");
      if (input.units > pkg.maxUnits) throw badRequest(`This package can be ordered for up to ${pkg.maxUnits} units`);
      const books = await liveBookings(tx, [o.id]);
      const mine = (await tx.select().from(s.neighbourhoodOfferBookings).where(and(eq(s.neighbourhoodOfferBookings.offerId, o.id), eq(s.neighbourhoodOfferBookings.userId, a.user.id))).limit(1))[0];
      if (mine?.status === "ordered") throw badRequest("You already confirmed your order for this offer");
      const wasLive = mine?.status === "booked";
      if (!wasLive && books.length >= o.maxHomes) throw badRequest("This neighbourhood offer is full");
      if (mine) await tx.update(s.neighbourhoodOfferBookings).set({ units: input.units, status: "booked" }).where(eq(s.neighbourhoodOfferBookings.id, mine.id));
      else await tx.insert(s.neighbourhoodOfferBookings).values({ id: newId(), offerId: o.id, userId: a.user.id, units: input.units });
      const homes = wasLive ? books.length : books.length + 1;
      if (!wasLive) {
        await notify(tx, [o.providerUserId], { type: "hood.booked", titleAr: "حجز جار جديد في عرض الحارة", titleEn: "A neighbour booked your neighbourhood offer", bodyAr: `${homes} من ${o.minHomes} منازل على الأقل: ${pkg.title.slice(0, 80)}.`, bodyEn: `${homes} of at least ${o.minHomes} homes: ${pkg.title.slice(0, 80)}.`, link: "/provider/neighbourhood", dedupeKey: `hood-booked:${o.id}:${homes}` });
        // the minimum is reached now: everyone who booked can confirm their order
        if (homes === o.minHomes) {
          const all = [...books.map((b) => b.userId), a.user.id];
          await notify(tx, all, { type: "hood.reached", titleAr: "اكتمل عدد المنازل في عرض الحارة", titleEn: "The neighbourhood offer reached its minimum", bodyAr: `يمكنك الآن تأكيد طلبك بخصم ${Number(o.discountPct)}٪: ${pkg.title.slice(0, 80)}.`, bodyEn: `You can now confirm your order at ${Number(o.discountPct)}% off: ${pkg.title.slice(0, 80)}.`, link: "/app/neighbourhood?tab=offers", scope: "buyer", dedupeKey: `hood-reached:${o.id}` });
          await notify(tx, [o.providerUserId], { type: "hood.reached", titleAr: "اكتمل الحد الأدنى في عرض الحارة", titleEn: "Your neighbourhood offer reached its minimum", bodyAr: `حجز ${homes} منازل. يؤكد كل جار طلبه، فيصلك طلب باقة عادي لكل واحد.`, bodyEn: `${homes} homes booked. Each neighbour confirms their own order, which reaches you as a package order.`, link: "/provider/neighbourhood", dedupeKey: `hood-reached-p:${o.id}` });
        }
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.book", entityType: "neighbourhood_offer", entityId: o.id, after: { units: input.units, homes } });
      return { homes, reached: homes >= o.minHomes };
    });
  }),

  /** Withdraw my booking (before I confirm an order). */
  cancelBooking: actorProcedure.input(z.object({ offerId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const o = (await tx.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.id, input.offerId)).for("update"))[0];
      if (!o) throw notFound("Neighbourhood offer");
      const mine = (await tx.select().from(s.neighbourhoodOfferBookings).where(and(eq(s.neighbourhoodOfferBookings.offerId, o.id), eq(s.neighbourhoodOfferBookings.userId, a.user.id))).limit(1))[0];
      if (!mine || mine.status === "cancelled") return { ok: true };
      if (mine.status === "ordered") throw badRequest("You already confirmed your order for this offer");
      await tx.update(s.neighbourhoodOfferBookings).set({ status: "cancelled" }).where(eq(s.neighbourhoodOfferBookings.id, mine.id));
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.unbook", entityType: "neighbourhood_offer", entityId: o.id });
      return { ok: true };
    });
  }),

  /**
   * Confirm my order once the minimum is reached: an ordinary package order in my own name, at the discounted price,
   * for my booked units, starting on the visit day. My address stays private to me and, after the order, to the provider.
   */
  confirm: actorProcedure.input(z.object({
    offerId: z.string().max(26),
    area: z.string().trim().max(200).optional(),
    addressLine: z.string().trim().min(3).max(300),
    notes: z.string().trim().max(1000).optional(),
    clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-confirm:${a.user.id}`, 20, 3600_000);
    return db().transaction(async (tx) => {
      const o = (await tx.select().from(s.neighbourhoodOffers).where(eq(s.neighbourhoodOffers.id, input.offerId)).for("update"))[0];
      if (!o) throw notFound("Neighbourhood offer");
      const mine = (await tx.select().from(s.neighbourhoodOfferBookings).where(and(eq(s.neighbourhoodOfferBookings.offerId, o.id), eq(s.neighbourhoodOfferBookings.userId, a.user.id))).for("update"))[0];
      if (!mine || mine.status === "cancelled") throw badRequest("Book this neighbourhood offer first");
      if (mine.status === "ordered" && mine.requestId) return { requestId: mine.requestId, projectId: null, pendingApproval: false, duplicate: true };
      if (!confirmable(o)) throw badRequest("This neighbourhood offer is closed");
      const homes = (await liveBookings(tx, [o.id])).length;
      if (homes < o.minHomes) throw badRequest(`The discount starts once ${o.minHomes} homes book; ${homes} so far`);
      const pkg = (await tx.select().from(s.servicePackages).where(eq(s.servicePackages.id, o.packageId)).limit(1))[0];
      if (!pkg) throw notFound("Package");
      const res = await orderPackageTx(tx, a, {
        packageId: pkg.id, units: mine.units, emirateCode: o.emirateCode, area: input.area || o.area || undefined, addressLine: input.addressLine,
        startDate: new Date(o.visitDate), notes: input.notes, clientRef: input.clientRef,
      }, { unitPrice: offerUnitPrice(pkg.price, o.discountPct), note: `Neighbourhood offer: ${Number(o.discountPct)}% off package ${pkg.packageNo}` });
      await tx.update(s.neighbourhoodOfferBookings).set({ status: "ordered", requestId: res.requestId }).where(eq(s.neighbourhoodOfferBookings.id, mine.id));
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hoodOffer.confirm", entityType: "neighbourhood_offer", entityId: o.id, requestId: res.requestId, after: { units: mine.units } });
      return res;
    });
  }),
});
