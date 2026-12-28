/**
 * MWV test kit: one world for the Master Workflow Validation suites (server/mwv/*.test.ts).
 * It WRITES data, so it runs only with LABBIO_INTEGRATION=1 and APP_ENV=test on an isolated database (the seed refuses
 * otherwise); elsewhere every MWV suite is skipped. Helpers mirror the acceptance suite's, so both drive the same API.
 */
import { execSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { describe, it } from "vitest";
import * as s from "../../drizzle/schema";
import type { User } from "../../drizzle/schema";
import { getDb } from "../db";
import { appRouter } from "../routers";
import { invalidateMatchCache } from "../services/requests";
import { COOKIE_NAME } from "@shared/const";
import { CASES, type MwvCase } from "../mwv/cases";

export const ISOLATED = process.env.LABBIO_INTEGRATION === "1";
export const suite = ISOLATED ? describe : describe.skip;

export type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
let _db: Db | null = null;
export const db = () => _db as Db;
/** opens the database without seeding (for checks that only read, such as DB-GLOBAL) */
export async function openDb() { _db = (await getDb()) as Db; return _db; }
export const caller = (user: User | null) => appRouter.createCaller({ user, req: { headers: {} } as never, res: {} as never });
export type Caller = ReturnType<typeof caller>;

export const day = 86_400_000;
export const inDays = (n: number) => new Date(Date.now() + n * day);
export const agoSec = (n: number) => new Date(Date.now() - n * 1000);
export const inSec = (n: number) => new Date(Date.now() + n * 1000);
export const money = (v: unknown) => Number(v).toFixed(2);
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

let seq = 0;
export async function mkUser(label: string, role: "user" | "admin" = "user"): Promise<User> {
  seq++;
  const openId = `mwv-${process.pid}-${Date.now()}-${seq}`;
  await db().insert(s.users).values({ openId, name: label, email: `${openId}@labbio.test`, loginMethod: "test", role, status: "active" });
  return (await db().select().from(s.users).where(eq(s.users.openId, openId)))[0];
}

/** A caller on a real session confirmed just now (sensitive actions ask for a recent confirmation). */
export async function freshSession(u: User) {
  const set: string[] = [];
  const { startSession } = await import("../services/auth/sessions");
  const sid = await startSession({ req: { headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0" } } as never, res: { cookie: (_n: string, v: string) => set.push(v) } as never, user: u, method: "email_otp" as never });
  const { createContext } = await import("../_core/context");
  const ctx = await createContext({ req: { headers: { cookie: `${COOKIE_NAME}=${set[0]}` }, path: "/api/trpc" } as never, res: { cookie: () => undefined, clearCookie: () => undefined } as never, info: {} as never });
  return { c: appRouter.createCaller(ctx), sid };
}

export const biz = (en = `MWV Business ${tag()}`) => ({ nameAr: "منشأة اختبار القبول", nameEn: en, licenseNo: `TL-MWV-${tag()}`, licenseAuthority: "DED Dubai", licenseExpiresAt: inDays(365), emirateCode: "DXB" });

export type Prov = { u: User; c: Caller; profileId: string; displayName: string };
export type World = {
  admin: User; adminC: Caller; adminSid: string; cat: Record<string, string>;
  provider: (label: string, catKey: string, emirates?: string[]) => Promise<Prov>;
  buyer: (label: string) => Promise<{ u: User; c: Caller }>;
  company: (label: string, roles: Array<"approver" | "finance" | "procurement" | "project_manager" | "reader" | "employee" | "manager">) => Promise<{ orgId: string; owner: { u: User; c: Caller }; members: Record<string, { u: User; c: Caller }> }>;
};

/** Seeds the test catalogue and staff once, then hands out fresh, verified accounts per scenario. */
export async function setupWorld(): Promise<World> {
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "mwv-test-secret-0123456789abcdef";
  process.env.LABBIO_APP_ID = process.env.LABBIO_APP_ID || "mwv";
  _db = (await getDb()) as Db;
  execSync("pnpm seed:test", { env: { ...process.env, APP_ENV: "test" }, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
  const cats = await db().select({ id: s.categories.id, slug: s.categories.slug }).from(s.categories);
  const want: Record<string, string> = { ac: "split-ac-repair", scaffold: "facade-scaffolding", it: "software-and-digital-services-it-support", clean: "ac-cleaning" };
  const cat: Record<string, string> = {};
  for (const [k, slug] of Object.entries(want)) {
    const c = cats.find((x) => x.slug === slug);
    if (!c) throw new Error(`seed category missing: ${slug}`);
    cat[k] = c.id;
  }
  const admin = (await db().select().from(s.users).where(eq(s.users.openId, "seed-test-admin")))[0];
  if (!admin) throw new Error("test staff were not seeded");
  const sess = await freshSession(admin);
  const world: World = {
    admin, adminC: sess.c, adminSid: sess.sid, cat,
    async provider(label, catKey, emirates = ["DXB", "AUH", "SHJ"]) {
      const u = await mkUser(`MWV Prov ${label}`);
      const c = caller(u);
      const displayName = `MWV ${label} ${tag()}`;
      await c.provider.saveProfile({ displayName, legalName: `${displayName} LLC`, businessType: "independent", licenseNo: `LIC-MWV-${tag()}`, licenseAuthority: "Dubai DED", experienceYears: 5, headline: "Acceptance-test provider", categoryIds: [cat[catKey]], emirateCodes: emirates } as never);
      const p = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, u.id)))[0];
      await keepStaffConfirmed(world);
      await world.adminC.admin.reviewVerification({ providerId: p.id, decision: "approve", note: "MWV acceptance approval", validMonths: 12 });
      invalidateMatchCache();
      return { u, c, profileId: p.id, displayName };
    },
    async buyer(label) { const u = await mkUser(`MWV Buyer ${label}`); return { u, c: caller(u) }; },
    async company(label, roles) {
      const ou = await mkUser(`MWV Owner ${label}`);
      const oc = caller(ou);
      const orgId = (await oc.org.create({ ...biz(`MWV ${label} LLC ${tag()}`), name: `MWV ${label} LLC`, type: "buyer_company", countryCode: "AE" } as never) as { id: string }).id;
      const members: Record<string, { u: User; c: Caller }> = {};
      for (const role of roles) {
        const mu = await mkUser(`MWV ${role} ${label}`);
        const inv = await oc.org.invite({ orgId, email: mu.email!, orgRole: role } as never) as { inviteUrl: string };
        await caller(mu).org.acceptInvite({ token: inv.inviteUrl.split("/invite/")[1] });
        members[role] = { u: mu, c: caller(mu) };
      }
      return { orgId, owner: { u: ou, c: oc }, members };
    },
  };
  return world;
}

/** Sensitive staff actions need a device confirmed in the last minutes. */
export async function keepStaffConfirmed(w: World) {
  await db().update(s.userSessions).set({ reauthAt: new Date() }).where(eq(s.userSessions.id, w.adminSid));
}

/** A request input the API accepts; each case overrides what it tests. */
export function reqInput(catId: string, over: Record<string, unknown> = {}) {
  return {
    title: `MWV acceptance request ${tag()}`,
    description: "Acceptance test request: supply and install split AC units in a villa, with piping and a test run.",
    categoryId: catId, requestType: "service", competitionMode: "rfq", currency: "AED", budget: "9000", budgetVisible: false,
    emirateCode: "DXB", city: "Dubai", area: "Jumeirah", privateAddress: { line1: "Villa 7, Al Wasl Road", notes: "Test" },
    executionMode: "onsite", urgency: "normal", quotesDeadline: inDays(3), warrantyMonths: 12, paymentTerms: "On acceptance",
    siteVisitRequired: false, allowPartialAward: false, visibility: "public",
    items: [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
      { description: "Copper piping 5 metre run", quantity: "1", unit: "lot", alternativesAllowed: true, isMandatory: true, sortOrder: 1 },
    ],
    fieldValues: [], invitedUserIds: [], attachmentIds: [],
    contact: { name: "MWV Contact", phone: "+971 50 000 0000", email: "mwv.contact@labbio.test" },
    ...over,
  } as never;
}

export async function reqItems(requestId: string) {
  return db().select().from(s.requestItems).where(eq(s.requestItems.requestId, requestId)).orderBy(s.requestItems.sortOrder);
}
export async function quoteFor(c: Caller, requestId: string, lines: Array<{ description: string; quantity: string; unitPrice: string; requestItemId?: string }>, extra: Record<string, unknown> = {}) {
  const d = (await c.quote.saveDraft({ requestId, pricingModel: "fixed", taxInclusive: false, items: lines.map((l) => ({ ...l, taxRatePct: undefined })), ...extra } as never)) as { id: string };
  await c.quote.submit({ quotationId: d.id, confirmAccuracy: true } as never);
  return d.id;
}
/** Moves a request's offers deadline into the past (sealed offers open, auctions end) the way time would. */
export async function passDeadline(requestId: string) {
  await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(2) }).where(eq(s.serviceRequests.id, requestId));
  await db().update(s.auctions).set({ endAt: agoSec(2) }).where(eq(s.auctions.requestId, requestId));
}

/** How many rows each document table holds for one request: compared before and after an operation that must not write. */
export async function footprint(requestId: string) {
  const q = async (t: string, col = "requestId") => Number(((await db().execute(sql.raw(`SELECT COUNT(*) n FROM \`${t}\` WHERE \`${col}\` = '${requestId.replace(/[^0-9A-Z]/g, "")}'`))) as unknown as [Array<{ n: number }>])[0][0].n);
  const projIds = `(SELECT id FROM projects WHERE requestId = '${requestId.replace(/[^0-9A-Z]/g, "")}')`;
  const sub = async (t: string) => Number(((await db().execute(sql.raw(`SELECT COUNT(*) n FROM \`${t}\` WHERE projectId IN ${projIds}`))) as unknown as [Array<{ n: number }>])[0][0].n);
  return {
    quotations: await q("quotations"), awards: await q("awards"), contracts: await q("contracts"), projects: await q("projects"), bids: await q("bids"),
    milestones: await sub("milestones"), invoices: await sub("invoices"), changeOrders: await sub("change_orders"), receipts: await sub("delivery_receipts"),
    payments: Number(((await db().execute(sql.raw(`SELECT COUNT(*) n FROM payments WHERE invoiceId IN (SELECT id FROM invoices WHERE projectId IN ${projIds})`))) as unknown as [Array<{ n: number }>])[0][0].n),
    audit: await q("audit_logs"),
  };
}

/* ---------------------------------------------- cases and their recorded results ---------------------------------------------- */

const resultsFile = process.env.MWV_RESULTS_FILE;
function record(ev: Record<string, unknown>) {
  if (resultsFile) try { appendFileSync(resultsFile, JSON.stringify(ev) + "\n"); } catch { /* never fails a test */ }
}
const byId = new Map(CASES.map((c) => [c.id, c]));

/** One catalogued case: the test's name starts with its id, so the report finds its result; `actual` notes what happened. */
export function mwvIt(id: string, fn: (ctx: { actual: (text: string) => void }) => Promise<void>, timeout = 120_000) {
  const c = byId.get(id);
  if (!c) throw new Error(`MWV case ${id} is not in server/mwv/cases.ts`);
  if (c.gap) return it.todo(`${id} ${c.title} — GAP: ${c.gap}`);
  // a known, documented bug: the case must fail today (it.fails); once the bug is fixed it passes, vitest then reports
  // the it.fails as failing, and the `bug` note must be removed from cases.ts — the case can never quietly turn green
  const run = c.bug ? it.fails : it;
  return run(`${id} ${c.title}${c.bug ? ` — KNOWN BUG ${c.bug}` : ""}`, async () => {
    const notes: string[] = [];
    try {
      await fn({ actual: (t) => notes.push(t) });
      record({ id, ok: true, actual: notes.join(" · ") });
    } catch (e) {
      record({ id, ok: false, actual: [...notes, `FAILED: ${String((e as Error).message).slice(0, 400)}`].join(" · ") });
      throw e;
    }
  }, timeout);
}
export type { MwvCase };
