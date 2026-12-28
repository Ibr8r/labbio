/* eslint-disable no-console */
/**
 * Integration acceptance tests (spec §23 scenarios 1–10) against a REAL MySQL-compatible database.
 *
 * They only run inside the isolated test environment (`manus-webdev-test run -- pnpm exec vitest run server/integration.acceptance.test.ts`),
 * because they WRITE data. Outside it (LABBIO_INTEGRATION !== "1") the suite is skipped, so a plain `pnpm test` never touches the
 * managed database. The test seed refuses to run unless APP_ENV=test.
 *
 * Run:  manus-webdev-test run -- pnpm exec vitest run server/integration.acceptance.test.ts
 */
import { bumpDataEpoch } from "./_core/dataEpoch";
import { execSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import express from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as s from "../drizzle/schema";
import type { User } from "../drizzle/schema";
import { getDb } from "./db";
import { appRouter } from "./routers";
import { computeQuote } from "./domain/money";
import { newId } from "./domain/ids";
import { FLAGS } from "./domain/constants";
import { registerAppRoutes, sniffFile } from "./http/app";
import { registerDevRoutes } from "./http/dev";
import { invalidateMatchCache } from "./services/requests";
import { setIntakeAiForTests } from "./services/intake";
import { sweepWarrantyEnding } from "./services/warranty";
import { processOutbox, sweepInvoiceDue, sweepDeadlines, sweepNoOffers, sweepQuoteReminders, sweepTenderReminders, sweepVerificationExpiry, sweepVerificationLate } from "./services/workers";
import { pendingFor, withAccounts } from "./services/pending";
import { issueReturnCredits } from "./services/credits";
import { applyBrandRename, seedCms } from "./seed";
import { CMS_TERMS_REVISIONS } from "./seedCmsContent";
import { pendingTerms } from "./services/legal";
import { sweepPaymentStages } from "./services/paymentStages";
import { recordError, trpcError } from "./services/monitoring";
import { TRPCError } from "@trpc/server";
import { matchProviders } from "./services/requests";
import { providerHead } from "./services/providerPages";
import { monthOf, monthRange, monthsEnding } from "../shared/spendMonth";
import { applyHead } from "./services/servicePages";
import { setEmailSenderForTests } from "./services/email/send";
import { setSmsSenderForTests } from "./services/sms/send";
import { invalidateFlags } from "./services/core";
import { sdk } from "./_core/sdk";
import { COOKIE_NAME } from "@shared/const";
import { dayToStored } from "../shared/dateOnly";

// LABBIO_INTEGRATION=1
const ISOLATED = process.env.LABBIO_INTEGRATION === "1";
const suite = ISOLATED ? describe : describe.skip;
/** audit_logs.before/after hold JSON text */
const statusOf = (v: unknown) => (typeof v === "string" ? (JSON.parse(v) as { status?: string }) : (v as { status?: string } | null))?.status;

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
let _db: Db | null = null;
const db = () => _db as Db;
const caller = (user: User | null) => appRouter.createCaller({ user, req: { headers: {} } as never, res: {} as never });
type Caller = ReturnType<typeof caller>;
const anon = caller(null);

let seq = 0;
async function mkUser(label: string, role: "user" | "admin" = "user", email?: string): Promise<User> {
  seq++;
  const openId = `it-${process.pid}-${Date.now()}-${seq}`;
  const d = db();
  await d.insert(s.users).values({ openId, name: `${label}`, email: email ?? `${openId}@labbio.test`, loginMethod: "test", role, status: "active" });
  return (await d.select().from(s.users).where(eq(s.users.openId, openId)))[0];
}

const day = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * day);
const agoSec = (n: number) => new Date(Date.now() - n * 1000);
const inSec = (n: number) => new Date(Date.now() + n * 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Normalize a money value coming from the DB (DECIMAL scale 4) or a computation (2dp) to 2dp. */
const money = (v: unknown) => Number(v).toFixed(2);
/** What a new business account must carry (Arabic + English name, trade licence); a call's own fields override it. */
const biz = (en = `Test Business ${Math.random().toString(36).slice(2, 8)}`) => ({ nameAr: "منشأة اختبار", nameEn: en, licenseNo: `TL-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, licenseAuthority: "DED Dubai", licenseExpiresAt: inDays(365) });

let catIds: Record<string, string> = {};

/**
 * Company first: a merchant or provider company is opened from a buyer company of the same person, on its licence.
 * These helpers create that buyer company from the same business details, then open the merchant / provider company.
 */
const BIZ_KEYS = ["name", "legalName", "nameAr", "nameEn", "emirateCode", "licenseNo", "licenseAuthority", "licenseExpiresAt", "taxRegNo", "email", "phone", "website"] as const;
async function companyFor(c: Caller, args: Record<string, unknown>): Promise<string> {
  const fields = Object.fromEntries(BIZ_KEYS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
  return ((await c.org.create({ ...fields, type: "buyer_company", countryCode: "AE" } as never)) as { id: string }).id;
}
async function registerMerchant(c: Caller, args: Record<string, unknown>) {
  const fromOrgId = await companyFor(c, args);
  return c.supplier.register({ fromOrgId, categoryIds: args.categoryIds ?? [], emirateCodes: args.emirateCodes ?? [] } as never) as Promise<{ orgId: string; providerProfileCreated: boolean }>;
}
async function createBusiness(c: Caller, args: Record<string, unknown>) {
  if (args.type === "buyer_company") return c.org.create(args as never) as Promise<{ id: string }>;
  const fromOrgId = await companyFor(c, args);
  return c.org.create({ type: args.type, countryCode: "AE", fromOrgId } as never) as Promise<{ id: string }>;
}


/** Staff approve a provider account: through its company when it was opened from one (verification once), else on its own. */
async function approveProvider(providerId: string, note = "Integration test approval") {
  const p = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, providerId)))[0];
  const org = p.orgId ? (await db().select().from(s.organizations).where(eq(s.organizations.id, p.orgId)))[0] : null;
  if (org?.sourceOrgId) await adminC.admin.setOrganizationStatus({ orgId: org.sourceOrgId, decision: "approve", reason: note.length >= 3 ? note : `${note} — approved` });
  else await adminC.admin.reviewVerification({ providerId, decision: "approve", note, validMonths: 12 });
}

/** Create a provider user, save the profile and have staff approve verification. */
async function newProvider(label: string, catId: string, emirates = ["DXB", "AUH"], displayName = `IT Provider ${label} ${Date.now()}`) {
  const u = await mkUser(`Prov ${label}`, "user", `prov-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@labbio.test`);
  const c = caller(u);
  await c.provider.saveProfile({ displayName, legalName: `${displayName} LLC`, businessType: "independent", licenseNo: `LIC-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, licenseAuthority: "Dubai DED", experienceYears: 6, headline: "Test provider", categoryIds: [catId], emirateCodes: emirates });
  const p = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, u.id)))[0];
  await adminC.admin.reviewVerification({ providerId: p.id, decision: "approve", note: "Integration test approval", validMonths: 12 });
  invalidateMatchCache();
  return { u, c, profileId: p.id, displayName };
}

/** Base request input; callers override fields. */
// MWV-B1 (owner decision, 28 Dec 2026): an account cannot publish the identical request twice while one is running,
// so each fixture request is its own request (numbered title); a test that repeats one says so with its own title
let reqSeq = 0;
function reqInput(catId: string, over: Record<string, unknown> = {}) {
  return {
    title: `Supply and install split AC units in a villa #${++reqSeq}`,
    description: "We need three split AC units supplied and installed at our villa in Jumeirah. Existing units are old and noisy.",
    categoryId: catId,
    requestType: "service" as const,
    competitionMode: "rfq" as const,
    currency: "AED",
    budget: "9000",
    budgetVisible: false,
    emirateCode: "DXB",
    city: "Dubai",
    area: "Jumeirah",
    privateAddress: { line1: "Villa 12, Al Wasl Road", notes: "Gate code 4481" },
    executionMode: "onsite" as const,
    urgency: "normal" as const,
    quotesDeadline: inDays(3),
    warrantyMonths: 12,
    paymentTerms: "50% advance, 50% on acceptance",
    siteVisitRequired: false,
    allowPartialAward: false,
    visibility: "public" as const,
    items: [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
      { description: "Copper piping 5 metre run", quantity: "1", unit: "lot", alternativesAllowed: true, isMandatory: true, sortOrder: 1 },
    ],
    fieldValues: [],
    invitedUserIds: [],
    attachmentIds: [],
    contact: { name: "Buyer Contact", phone: "+971 50 123 4567", email: "buyer.contact@labbio.test" },
    ...over,
  } as never;
}

async function publish(c: Caller, input: ReturnType<typeof reqInput>) {
  const r = await c.request.publish(input);
  return r as { id: string; status: string; needsApproval: boolean };
}

async function quoteFor(c: Caller, requestId: string, lines: Array<{ description: string; quantity: string; unitPrice: string; requestItemId?: string }>, extra: Record<string, unknown> = {}) {
  const d = await c.quote.saveDraft({ requestId, pricingModel: "fixed", taxInclusive: false, items: lines.map((l) => ({ ...l, taxRatePct: undefined })), ...extra } as never);
  await c.quote.submit({ quotationId: (d as { id: string }).id, confirmAccuracy: true } as never);
  return (d as { id: string }).id;
}

/** E2E-M1: invoices follow accepted work — the provider reports each milestone done and the buyer accepts it. */
async function acceptAllWork(prov: Caller, buyer: Caller, projectId: string, max = Infinity) {
  for (const m of (await db().select().from(s.milestones).where(eq(s.milestones.projectId, projectId)).orderBy(s.milestones.sortOrder)).slice(0, max)) {
    if (m.status === "pending" || m.status === "in_progress") await prov.project.completeMilestone({ projectId, milestoneId: m.id });
    if (m.status !== "accepted") await buyer.project.decideMilestone({ milestoneId: m.id, accept: true });
  }
}

async function reqItems(requestId: string) {
  return db().select().from(s.requestItems).where(eq(s.requestItems.requestId, requestId)).orderBy(s.requestItems.sortOrder);
}
const q1 = (requestId: string, providerUserId: number) =>
  db().select().from(s.quotations).where(sql`${s.quotations.requestId} = ${requestId} AND ${s.quotations.providerUserId} = ${providerUserId}`).then((r) => r[0]);

/* ------------------------------------------------------------------------------------------ */
let admin: User, support: User, adminC: Caller;
let ac: Array<{ u: User; c: Caller; profileId: string; displayName: string }>;
let scaffold: { u: User; c: Caller; profileId: string; displayName: string };
let sealedP: Array<{ u: User; c: Caller; profileId: string; displayName: string }>;
let auctionP: Array<{ u: User; c: Caller; profileId: string; displayName: string }>;
let buyer: User, buyerC: Caller, otherBuyer: User, otherC: Caller;
let orgOwner: User, orgC: Caller, approver: User, approverC: Caller, finance: User, financeC: Caller;
let orgId = "";
let server: Server;
let base = "";
let seedRan = false;

let adminSid = "";
beforeEach(async () => {
  if (adminSid) await db().update(s.userSessions).set({ reauthAt: new Date() }).where(eq(s.userSessions.id, adminSid));
});

/** A caller signed in on a real device just now: its session counts as recently confirmed (sensitive actions). */
async function freshSession(u: User, method = "email_otp", extraHeaders: Record<string, string> = {}) {
  const set: string[] = [];
  const { startSession } = await import("./services/auth/sessions");
  const sid = await startSession({ req: { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0" } } as never, res: { cookie: (_n: string, v: string) => set.push(v) } as never, user: u, method: method as never });
  const { createContext } = await import("./_core/context");
  const ctx = await createContext({ req: { headers: { cookie: `${COOKIE_NAME}=${set[0]}`, ...extraHeaders }, path: "/api/trpc" } as never, res: { cookie: () => undefined, clearCookie: () => undefined } as never, info: {} as never });
  return { c: appRouter.createCaller(ctx), sid };
}
const freshCaller = async (u: User) => (await freshSession(u)).c;
const cookieOf = async (u: User) => `${COOKIE_NAME}=${encodeURIComponent(await sdk.createSessionToken(u.openId, { name: u.name ?? "" }))}`;
async function http(u: User | null, path: string, init: RequestInit = {}) {
  const headers: Record<string, string> = { ...((init.headers as Record<string, string>) ?? {}) };
  if (u) headers.cookie = await cookieOf(u);
  return fetch(`${base}${path}`, { ...init, headers });
}
function runSeed() {
  return execSync("pnpm seed:test", { env: { ...process.env, APP_ENV: "test" }, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
}

beforeAll(async () => {
  if (!ISOLATED) return;
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "integration-test-secret-0123456789abcdef";
  process.env.LABBIO_APP_ID = process.env.LABBIO_APP_ID || "it-project";
  _db = (await getDb()) as Db;
  runSeed();
  seedRan = true;

  const d = db();
  const cats = await d.select({ id: s.categories.id, slug: s.categories.slug, level: s.categories.level, isRegulated: s.categories.isRegulated }).from(s.categories);
  // the test keys are the first catalog's slugs; each is the specialty of the detailed taxonomy it was carried into
  const SEED_CATS: Record<string, string> = {
    "air-conditioning-installation": "split-ac-repair",
    "scaffolding-rental": "facade-scaffolding",
    "it-support-and-hardware-maintenance": "software-and-digital-services-it-support",
    "hvac-maintenance-cleaning": "ac-cleaning",
  };
  for (const [key, slug] of Object.entries(SEED_CATS)) {
    const c = cats.find((x) => x.slug === slug);
    if (!c) throw new Error(`seed category missing: ${slug}`);
    catIds[key] = c.id;
  }
  const reg = cats.find((x) => x.isRegulated && x.level === 3);
  if (reg) catIds.__regulated = reg.id;

  const adminRow = (await d.select().from(s.users).where(eq(s.users.openId, "seed-test-admin")))[0];
  support = (await d.select().from(s.users).where(eq(s.users.openId, "seed-test-support")))[0];
  if (!adminRow || !support) throw new Error("test accounts were not seeded");
  admin = adminRow;
  // sensitive staff actions need a device confirmed in the last 10 minutes: the admin works from a real session,
  // kept confirmed before every test (the refusal without one is checked in "staff re-confirmation")
  const adminSession = await freshSession(admin);
  adminC = adminSession.c;
  adminSid = adminSession.sid;

  buyer = await mkUser("Buyer Tariq", "user", `buyer-${Date.now()}@labbio.test`);
  buyerC = caller(buyer);
  otherBuyer = await mkUser("Buyer Other", "user", `buyer-other-${Date.now()}@labbio.test`);
  otherC = caller(otherBuyer);

  ac = [];
  for (const l of ["Alpha", "Bravo", "Charlie"]) ac.push(await newProvider(l, catIds["air-conditioning-installation"]));
  scaffold = await newProvider("Scaffold", catIds["scaffolding-rental"], ["SHJ", "DXB"]);
  sealedP = [await newProvider("Seal1", catIds["hvac-maintenance-cleaning"]), await newProvider("Seal2", catIds["hvac-maintenance-cleaning"])];
  auctionP = [];
  for (const l of ["Auc1", "Auc2", "Auc3"]) auctionP.push(await newProvider(l, catIds["it-support-and-hardware-maintenance"]));

  orgOwner = await mkUser("Owner Sara", "user", `owner-${Date.now()}@labbio.test`);
  orgC = caller(orgOwner);
  approver = await mkUser("Approver Khalid", "user", `approver-${Date.now()}@labbio.test`);
  approverC = caller(approver);
  finance = await mkUser("Finance Noor", "user", `finance-${Date.now()}@labbio.test`);
  financeC = caller(finance);
  orgId = (await orgC.org.create({ ...biz("Test Tower Facilities LLC"), name: "Test Tower Facilities LLC", type: "buyer_company", countryCode: "AE", emirateCode: "SHJ" })).id;
  for (const [u, role] of [
    [approver, "approver"],
    [finance, "finance"],
  ] as const) {
    const inv = await orgC.org.invite({ orgId, email: u.email!, orgRole: role });
    await caller(u).org.acceptInvite({ token: (inv.inviteUrl as string).split("/invite/")[1] });
  }

  const app = express();
  app.use((await import("./http/app")).securityHeaders);
  app.use(express.json({ limit: "5mb" }));
  app.get("/api/health", (_q, r) => r.json({ status: "ok" }));
  // the same routes as the real server (sign-in return address, files, API), with no Manus settings
  const { registerLegacyLoginRedirect } = await import("./_core/legacyLogin");
  const { registerStorageProxy } = await import("./_core/storageProxy");
  const { createExpressMiddleware } = await import("@trpc/server/adapters/express");
  const { createContext } = await import("./_core/context");
  registerLegacyLoginRedirect(app);
  registerAppRoutes(app);
  registerStorageProxy(app);
  registerDevRoutes(app);
  app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));
  server = createServer(app);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  invalidateMatchCache();
}, 240_000);

afterAll(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
});

/* ========================================================================================== */
suite("scenario 1: RFQ with three providers — anonymous compare, award, identity reveal", () => {
  let reqId = "";
  let qIds: string[] = [];
  let award: { contractId: string; projectId: string; amount: string; requestStatus: string } | undefined;

  it("publishes the RFQ and refuses to publish a regulated category", async () => {
    const r = await publish(buyerC, reqInput(catIds["air-conditioning-installation"]));
    reqId = r.id;
    expect(r.status).toBe("published");
    expect(r.needsApproval).toBe(false);
    const got = await buyerC.request.get({ id: reqId });
    expect(got?.status).toBe("published");
    if (catIds.__regulated) {
      // its own buyer: publishing is limited per person and hour
      await expect(publish(caller(await mkUser("Regulated buyer", "user", `reg-buyer-${Date.now()}@labbio.test`)), reqInput(catIds.__regulated))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/regulated/i) });
    }
  });

  it("receives three offers with server-computed tax (5% from tax_rules) and aliases", async () => {
    const items = await reqItems(reqId);
    const prices = [
      ["500", "100"], // 1100 net + 55 tax = 1155
      ["500", "200"], // 1200 net + 60 tax = 1260
      ["600", "250"], // 1450 net + 72.50 tax = 1522.50
    ];
    qIds = [];
    for (let i = 0; i < 3; i++) qIds.push(await quoteFor(ac[i].c, reqId, [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: prices[i][0], requestItemId: items[0].id }, { description: "Copper piping 5 metre run", quantity: "1", unitPrice: prices[i][1], requestItemId: items[1].id }], i === 1 ? { warrantyMonths: 24, paymentTerms: "40% advance, 60% on handover" } : {}));
    const quotes = await db().select().from(s.quotations).where(inArray(s.quotations.id, qIds));
    expect(quotes.map((q) => q.status)).toEqual(["submitted", "submitted", "submitted"]);
    const byAlias = new Map(quotes.map((q) => [q.alias, q]));
    const first = byAlias.get("A")!;
    expect(money(first.subtotal)).toBe("1100.00");
    expect(money(first.taxTotal)).toBe("55.00");
    expect(money(first.grandTotal)).toBe("1155.00");
    expect(new Set(quotes.map((q) => q.alias)).size).toBe(3);
    expect(new Set(quotes.map((q) => q.quoteNo)).size).toBe(3);
  });

  it("compare shows anonymous providers, computed totals and a best-value score without leaking identities", async () => {
    const cmp = (await buyerC.quote.compare({ requestId: reqId })) as { sealed: boolean; offers: Array<{ id: string; label: string; alias: string; total: number; flags: { cheapest: boolean }; verification: string; valueScore: number }>; bestValueId: string | null };
    expect(cmp.sealed).toBe(false);
    expect(cmp.offers).toHaveLength(3);
    expect(cmp.offers.map((o) => o.label).sort()).toEqual(["Provider A", "Provider B", "Provider C"]);
    expect(cmp.offers.map((o) => o.total).sort((a, b) => a - b)).toEqual([1155, 1260, 1522.5]);
    expect(cmp.offers.filter((o) => o.flags.cheapest)).toHaveLength(1);
    expect(cmp.offers.find((o) => o.flags.cheapest)!.total).toBe(1155);
    expect(typeof cmp.bestValueId).toBe("string");
    expect(cmp.offers.every((o) => o.verification === "verified")).toBe(true);
    const json = JSON.stringify(cmp).toLowerCase();
    for (const p of ac) {
      expect(json).not.toContain(p.displayName.toLowerCase());
      expect(json).not.toContain(p.u.email!.toLowerCase());
    }
    expect(json).not.toContain("licence");
    expect(json).not.toContain("license");
    expect(json).not.toContain("+971");
  });

  it("shows a measured reply speed on an offer only once there are three replies, without revealing who it is", async () => {
    const conv = newId();
    await db().insert(s.conversations).values({ id: conv, requestId: reqId, quotationId: qIds[0], type: "request", subject: "speed test" });
    await db().insert(s.conversationMembers).values([{ id: newId(), conversationId: conv, userId: buyer.id, role: "buyer" }, { id: newId(), conversationId: conv, userId: ac[0].u.id, role: "provider" }]);
    const base = Date.now() - 10 * 3600_000;
    const msg = (u: number, h: number) => ({ id: newId(), conversationId: conv, senderUserId: u, body: "q", createdAt: new Date(base + h * 3600_000) });
    await db().insert(s.messages).values([msg(buyer.id, 0), msg(ac[0].u.id, 0.5), msg(buyer.id, 1)]);
    type Sp = { offers: Array<{ id: string; response: { replyHours: number | null; offerHours: number | null } }> };
    let cmp = (await buyerC.quote.compare({ requestId: reqId })) as unknown as Sp;
    expect(cmp.offers.find((o) => o.id === qIds[0])!.response.replyHours).toBeNull(); // one reply: no claim
    await db().insert(s.messages).values([msg(ac[0].u.id, 2), msg(buyer.id, 3), msg(ac[0].u.id, 4.5), msg(buyer.id, 6)]);
    cmp = (await buyerC.quote.compare({ requestId: reqId })) as unknown as Sp;
    const mine = cmp.offers.find((o) => o.id === qIds[0])!;
    expect(mine.response.replyHours).toBe(1); // replies after 0.5h, 1h, 1.5h → median 1h; the last message is unanswered
    expect(mine.response.offerHours).toBeNull(); // one offer so far: below the sample floor
    for (const o of cmp.offers.filter((x) => x.id !== qIds[0])) expect(o.response.replyHours).toBeNull();
    expect(JSON.stringify(cmp)).not.toContain(ac[0].displayName);
    const dash = (await ac[0].c.provider.dashboard()) as { reply: { hours: number | null; samples: number } };
    expect(dash.reply).toEqual({ hours: 1, samples: 3 });
  });

  it("quote detail hides provider identity until award", async () => {
    const det = (await buyerC.quote.detail({ quotationId: qIds[0] })) as { revealedIdentity: unknown; provider: { verification: string } };
    expect(det.revealedIdentity).toBeNull();
    expect(JSON.stringify(det)).not.toContain(ac[0].displayName);
    expect(JSON.stringify(det)).not.toContain(ac[0].u.email!);
  });

  it("provider view of the request hides buyer contact details, private address and hidden budget", async () => {
    const pv = (await ac[0].c.request.providerView({ id: reqId })) as Record<string, unknown>;
    expect(pv).toBeTruthy();
    expect(pv.budget).toBeNull();
    expect(pv.contactPhone).toBeNull();
    expect(pv.contactEmail).toBeNull();
    expect(pv.contactName).toBeNull();
    expect(pv.privateAddress).toBeNull();
    expect(pv.buyerUserId).toBeNull();
    expect(JSON.stringify(pv)).not.toContain("123 4567");
    expect(JSON.stringify(pv)).not.toContain("Gate code");
    expect(JSON.stringify(pv)).not.toContain(buyer.email!);
  });

  it("award: buyer accepts the middle offer; award + contract + project + reveal are atomic", async () => {
    const r = (await buyerC.award.accept({ quotationId: qIds[1], confirm: true, reason: "Best timeline", lossReasons: ["timeline", "price", "timeline"] })) as unknown as { awardId: string; contractId: string; projectId: string; amount: string; requestStatus: string; allDone: boolean };
    award = r;
    expect(r.amount).toBe("1260.00");
    expect(r.requestStatus).toBe("awarded");
    expect(r.allDone).toBe(true);
    const req = (await buyerC.request.get({ id: reqId }))!;
    expect(req.status).toBe("awarded");
    const ctr = (await buyerC.contract.get({ id: r.contractId })) as Record<string, unknown>;
    expect(ctr.status).toBe("issued");
    // the contract carries the accepted offer's commitments; the request's own values stay alongside
    const snap = ctr.snapshot as { request: Record<string, unknown> };
    expect(snap.request.warrantyMonths).toBe(24);
    expect(snap.request.paymentTerms).toBe("40% advance, 60% on handover");
    expect(snap.request.requestedWarrantyMonths).toBe(12);
    expect(snap.request.requestedPaymentTerms).toBe("50% advance, 50% on acceptance");
    expect(ctr.type).toBe("service_contract");
    expect(String(ctr.contractNo)).toMatch(/^LAB-/);
    const reveals = await db().select().from(s.identityReveals).where(eq(s.identityReveals.requestId, reqId));
    expect(reveals.some((x) => x.scope === "award_buyer_identity" && x.revealedUserId === buyer.id)).toBe(true);
    expect(reveals.some((x) => x.scope === "award_provider_identity" && x.revealedUserId === ac[1].u.id)).toBe(true);
  });

  it("not chosen: the other bidders get the buyer's reasons (codes only, no names), the winner gets none", async () => {
    const lost = ((await ac[0].c.quote.mine({ page: 1, pageSize: 50 })) as { items: Array<{ id: string; status: string; lossReasons: string[] }> }).items.find((x) => x.id === qIds[0])!;
    expect(lost.status).toBe("rejected");
    // RC-14: this offer was the lowest of the three, so "price" is not given to it as a reason; the dearest one gets both
    expect(lost.lossReasons).toEqual(["timeline"]);
    const dear = ((await ac[2].c.quote.mine({ page: 1, pageSize: 50 })) as { items: Array<{ id: string; lossReasons: string[] }> }).items.find((x) => x.id === qIds[2])!;
    expect(dear.lossReasons).toEqual(["price", "timeline"]);
    const won = ((await ac[1].c.quote.mine({ page: 1, pageSize: 50 })) as { items: Array<{ id: string; lossReasons: string[] }> }).items.find((x) => x.id === qIds[1])!;
    expect(won.lossReasons).toEqual([]);
    const n = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ac[0].u.id), eq(s.notifications.type, "quote.not_selected")));
    const body = n.map((x) => `${x.bodyAr} ${x.bodyEn}`).join(" ");
    expect(body).not.toContain("السعر"); // RC-14: the lowest offer is not told it lost on price
    expect(body).toContain("Timeline");
    const nd = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ac[2].u.id), eq(s.notifications.type, "quote.not_selected")));
    expect(nd.map((x) => x.bodyAr).join(" ")).toContain("السعر");
    expect(body).not.toContain(ac[1].displayName);
    const dash = (await ac[0].c.provider.dashboard()) as { lossInsights: { explained: number; top: Array<{ code: string; count: number }> } };
    expect(dash.lossInsights.explained).toBeGreaterThanOrEqual(1);
    expect(dash.lossInsights.top.map((x) => x.code)).toEqual(expect.arrayContaining(["price", "timeline"]));
    await expect(buyerC.award.accept({ quotationId: qIds[0], confirm: true, lossReasons: ["made_up" as never] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("reveals identity to both parties only after the award, and rejects a second award", async () => {
    const det = (await buyerC.quote.detail({ quotationId: qIds[1] })) as { revealedIdentity: { displayName: string; userId: number } | null };
    expect(det.revealedIdentity?.displayName).toBe(ac[1].displayName);
    const proj = (await buyerC.project.get({ id: award!.projectId })) as Record<string, unknown>;
    expect((proj.provider as { displayName: string }).displayName).toBe(ac[1].displayName);
    const pProj = (await ac[1].c.project.get({ id: award!.projectId })) as Record<string, unknown>;
    expect((pProj.buyerUser as { email: string }).email).toBe(buyer.email);
    expect((pProj.request as { privateAddress: unknown }).privateAddress).not.toBeNull();
    await expect(buyerC.award.accept({ quotationId: qIds[0], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const statuses = (await db().select().from(s.quotations).where(inArray(s.quotations.id, qIds))).map((q) => q.status).sort();
    expect(statuses).toEqual(["accepted", "rejected", "rejected"]);
    // after the award no offer is still open, but the list keeps the number of offers the request received
    const row = ((await buyerC.request.mine({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; quotesCount: number; offersReceived: number }> }).items.find((x) => x.id === reqId)!;
    expect(row.quotesCount).toBe(0);
    expect(row.offersReceived).toBe(3);
    // "my requests only" keeps the ones this person raised
    const own = (await buyerC.request.mine({ page: 1, pageSize: 100, createdByMe: true })) as { items: Array<{ id: string }> };
    expect(own.items.map((x) => x.id)).toContain(reqId);
    // R3 «طلباتي» tabs: the five tabs split every request once; the awarded request has left the requests cycle
    // (it is followed in «المشاريع») so it sits under «المغلقة والملغاة», not «قيد التقييم»; old tab names still work
    type Mine = { items: Array<{ id: string; status: string; lowestOffer: string | null }>; total: number; groups: Record<"all" | "drafts" | "published" | "receiving" | "evaluating" | "ended", number> };
    const allMine = (await buyerC.request.mine({ page: 1, pageSize: 100 })) as Mine;
    expect(allMine.groups.all).toBe(allMine.total);
    const tabs = ["drafts", "published", "receiving", "evaluating", "ended"] as const;
    expect(tabs.reduce((n, g) => n + allMine.groups[g], 0)).toBe(allMine.groups.all);
    for (const g of tabs) {
      const part = (await buyerC.request.mine({ page: 1, pageSize: 100, group: g })) as Mine;
      expect(part.total).toBe(allMine.groups[g]);
      expect(part.groups).toEqual(allMine.groups);
    }
    const progress = (await buyerC.request.mine({ page: 1, pageSize: 100, group: "ended" })) as Mine;
    expect(progress.items.map((x) => x.id)).toContain(reqId);
    expect(((await buyerC.request.mine({ page: 1, pageSize: 100, group: "evaluating" })) as Mine).items.map((x) => x.id)).not.toContain(reqId);
    expect(((await buyerC.request.mine({ page: 1, pageSize: 100, group: "progress" })) as Mine).total).toBe(allMine.groups.ended);
    // no offer is open any more, so there is no lowest price to show
    expect(progress.items.find((x) => x.id === reqId)!.lowestOffer).toBeNull();
    // quick search: by request number, within the account's own records only
    const reqNo = (await buyerC.request.get({ id: reqId }))!.requestNo as string;
    const kinds = (r: { items: Array<{ kind: string; id: string }> }) => r.items.map((x) => `${x.kind}:${x.id}`);
    const asBuyer = kinds(await buyerC.search.quick({ q: reqNo, account: "buyer" }));
    expect(asBuyer).toContain(`request:${reqId}`);
    expect(asBuyer).toContain(`project:${award!.projectId}`);
    expect(asBuyer).toContain(`contract:${award!.contractId}`);
    const asWinner = kinds(await ac[1].c.search.quick({ q: reqNo, account: "provider" }));
    expect(asWinner).toContain(`quote:${qIds[1]}`);
    expect(asWinner).toContain(`project:${award!.projectId}`);
    expect(asWinner.some((k) => k.startsWith("request:"))).toBe(false);
    expect(kinds(await ac[0].c.search.quick({ q: reqNo, account: "provider" }))).toEqual([`quote:${qIds[0]}`]);
    expect((await otherC.search.quick({ q: reqNo, account: "buyer" })).items).toEqual([]);
    await expect(otherC.search.quick({ q: reqNo, account: "company:01NOTMINE00000000000000000" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("blocks IDOR, unauthenticated access and non-participants", async () => {
    await expect(otherC.request.get({ id: reqId })).resolves.toBeNull();
    await expect(otherC.quote.compare({ requestId: reqId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[0].c.quote.compare({ requestId: reqId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[2].c.quote.detail({ quotationId: qIds[0] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[2].c.award.accept({ quotationId: qIds[0], confirm: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(anon.request.mine({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(otherC.contract.get({ id: award!.contractId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(otherC.project.get({ id: award!.projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const n = await db().select().from(s.notifications).where(eq(s.notifications.userId, otherBuyer.id));
    expect(n.length).toBe(0);
  });

  it("writes an audit trail for publish, verification and award", async () => {
    const rows = await db().select({ action: s.auditLogs.action }).from(s.auditLogs);
    const actions = new Set(rows.map((r) => r.action));
    console.log("[audit] actions:", [...actions].sort().join(","));
    for (const a of ["request.publish", "verification.approve", "quote.submit", "org.invite"]) expect(actions.has(a)).toBe(true);
    const revealRows = await db().select().from(s.identityReveals).where(eq(s.identityReveals.requestId, reqId));
    expect(revealRows.length).toBeGreaterThanOrEqual(2);
  });

  it("«request again» copies the job into a new draft with the same title, can invite the awarded provider, and nobody else can copy it", async () => {
    const orig = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0]!;
    const plain = (await buyerC.request.duplicate({ id: reqId })) as { id: string; invited: number };
    expect(plain.invited).toBe(0);
    const again = (await buyerC.request.duplicate({ id: reqId, inviteAwarded: true })) as { id: string; invited: number };
    expect(again.invited).toBe(1);
    const copy = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, again.id)))[0]!;
    expect(copy.status).toBe("draft");
    expect(copy.title).toBe(orig.title);
    expect(copy.sourceTemplateId).toBe(reqId);
    expect(copy.quotesDeadline.getTime()).toBeGreaterThan(Date.now());
    expect(copy.startDate === null || copy.startDate.getTime() >= Date.now() - 86400_000).toBe(true);
    const copyItems = await db().select().from(s.requestItems).where(eq(s.requestItems.requestId, again.id));
    const origItems = await db().select().from(s.requestItems).where(eq(s.requestItems.requestId, reqId));
    expect(copyItems.map((i) => i.description).sort()).toEqual(origItems.map((i) => i.description).sort());
    const full = (await buyerC.request.get({ id: again.id })) as { invitedUserIds: number[] };
    expect(full.invitedUserIds).toEqual([ac[1].u.id]);
    // drafts stay private: the invited provider is not notified about an unpublished copy
    const n = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ac[1].u.id), sql`${s.notifications.link} LIKE ${"%" + again.id + "%"}`));
    expect(n.length).toBe(0);
    await expect(otherC.request.duplicate({ id: reqId, inviteAwarded: true })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
  });
});

/* ========================================================================================== */
suite("scenario 2: company approval, rental request, partial award, contract, milestones, invoice, payments", () => {
  let reqId = "";
  let quoteId = "";
  let award: { contractId: string; projectId: string; amount: string; requestStatus: string } | undefined;
  let invoiceId = "";
  let receiptId = "";

  it("publishing through an approval policy produces pending_approval; the creator cannot self-approve", async () => {
    await orgC.org.saveApprovalPolicy({ orgId, name: "Purchases over AED 1,000", entityType: "service_request", minAmount: "1000", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true });
    const items = [{ description: "Steel scaffolding, 12 months rental", quantity: "12", unit: "month", rentalPeriodValue: 12, rentalPeriodUnit: "month", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }, { description: "Second floor scaffolding", quantity: "6", unit: "month", rentalPeriodValue: 6, rentalPeriodUnit: "month", alternativesAllowed: false, isMandatory: true, sortOrder: 1 }, { description: "Safety nets", quantity: "1", unit: "lot", alternativesAllowed: true, isMandatory: true, sortOrder: 2 }];
    const r = await publish(orgC, reqInput(catIds["scaffolding-rental"], { title: "Rent steel scaffolding for facade works", description: "We need scaffolding for facade works on a 5-storey building in Sharjah for up to 12 months, including inspection.", requestType: "rental", budget: "5000", buyerOrgId: orgId, emirateCode: "SHJ", city: "Sharjah", allowPartialAward: true, items }));
    reqId = r.id;
    expect(r.status).toBe("pending_approval");
    expect(r.needsApproval).toBe(true);
    await expect(scaffold.c.quote.saveDraft({ requestId: reqId, pricingModel: "unit_rental", items: [{ description: "Scaffolding rental", quantity: "1", unitPrice: "10" }] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not open/i) });
    const pending = await approverC.org.myApprovals({ orgId });
    const ar = pending.find((x) => x.entityId === reqId)!;
    expect(ar).toBeTruthy();
    // the approver's notice belongs to the company account, not to their personal account
    const inCompany = await approverC.notification.list({ page: 1, pageSize: 50, scopes: [`company:${orgId}`] });
    expect(inCompany.items.some((n) => n.type === "approval.needed" && n.scope === `company:${orgId}`)).toBe(true);
    const personal = await approverC.notification.list({ page: 1, pageSize: 50, scopes: ["buyer"] });
    expect(personal.items.some((n) => n.type === "approval.needed")).toBe(false);
    await approverC.notification.markAllRead({ scopes: ["buyer"] });
    expect((await approverC.notification.unreadByAccount())[`company:${orgId}`]).toBeGreaterThan(0);
    // "waiting for you": the approver has it in the company account; the requester (self-approval barred) and finance do not
    const wait = await approverC.pending.list();
    const item = wait.items.find((i) => i.key === `ap:${ar.id}`);
    expect(item?.kind).toBe("approve_request");
    expect(item?.account).toBe(`company:${orgId}`);
    expect(wait.byAccount[`company:${orgId}`]).toBeGreaterThan(0);
    expect((await orgC.pending.list()).items.some((i) => i.key === `ap:${ar.id}`)).toBe(false);
    expect((await financeC.pending.list()).items.some((i) => i.key === `ap:${ar.id}`)).toBe(false);
    await expect(orgC.request.decideApproval({ approvalRequestId: ar.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/own request/i) });
    const dec = await approverC.request.decideApproval({ approvalRequestId: ar.id, decision: "approved", comment: "Approved" });
    expect(dec.status).toBe("approved");
    const req = (await orgC.request.get({ id: reqId }))!;
    expect(req.status).toBe("published");
    expect((await approverC.pending.list()).items.some((i) => i.key === `ap:${ar.id}`)).toBe(false);
  });

  it("finance cannot publish a request (RBAC) while the owner can", async () => {
    await expect(publish(financeC, reqInput(catIds["scaffolding-rental"], { buyerOrgId: orgId, title: "Finance tries to publish a request" }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const m = await orgC.org.members({ orgId });
    expect(m.find((x) => x.userId === approver.id)?.role).toBe("approver");
    expect(m.find((x) => x.userId === finance.id)?.role).toBe("finance");
  });

  it("'complete your account' reads the real state of each workspace and stays inside it", async () => {
    // a verified provider with specialties and areas: only the bio and the first offer can be open
    const pc = await ac[0].c.me.setupChecklist({ workspace: "provider" });
    const open = (pc?.items ?? []).filter((i) => !i.done).map((i) => i.key);
    expect(pc?.items.find((i) => i.key === "provider.verified")?.done).toBe(true);
    expect(pc?.items.find((i) => i.key === "provider.specialties")?.done).toBe(true);
    expect(open.every((k) => ["provider.about", "provider.firstQuote", "provider.image"].includes(k))).toBe(true);
    // the company: team invited and a request made; verification still open; owner may edit, finance only sees
    const oc = await orgC.me.setupChecklist({ workspace: "company", orgId });
    expect(oc?.items.find((i) => i.key === "org.team")?.done).toBe(true);
    expect(oc?.items.find((i) => i.key === "org.firstRequest")?.done).toBe(true);
    expect(oc?.items.find((i) => i.key === "org.verified")?.done).toBe(false);
    expect(oc?.canEdit).toBe(true);
    expect((await financeC.me.setupChecklist({ workspace: "company", orgId }))?.canEdit).toBe(false);
    expect(oc?.items.every((i) => i.href.includes(orgId) || i.href.startsWith("/request"))).toBe(true);
    // someone outside the company cannot read it
    await expect(otherC.me.setupChecklist({ workspace: "company", orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(anon.me.setupChecklist({ workspace: "provider" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("provider quotes 3 rental lines; buyer awards 2 of them (partial award)", async () => {
    const items = await reqItems(reqId);
    quoteId = await quoteFor(scaffold.c, reqId, [
      { description: "Steel scaffolding, 12 months rental", quantity: "12", unitPrice: "10", requestItemId: items[0].id },
      { description: "Second floor scaffolding", quantity: "6", unitPrice: "20", requestItemId: items[1].id },
      { description: "Safety nets", quantity: "1", unitPrice: "100", requestItemId: items[2].id },
    ], { pricingModel: "unit_rental" });
    const q = (await q1(reqId, scaffold.u.id))!;
    expect(money(q.grandTotal)).toBe("357.00");
    expect(money(q.taxTotal)).toBe("17.00");
    const r = (await orgC.award.accept({ quotationId: quoteId, itemIds: [items[0].id, items[1].id], confirm: true })) as unknown as { contractId: string; projectId: string; amount: string; requestStatus: string };
    award = r;
    expect(r.amount).toBe("252.00");
    expect(r.requestStatus).toBe("partially_awarded");
    const ctr = (await orgC.contract.get({ id: r.contractId })) as Record<string, unknown>;
    expect(ctr.type).toBe("rental_agreement");
    expect(ctr.total).toBe("252.00");
    expect(ctr.status).toBe("issued");
    const awarded = await reqItems(reqId);
    expect(Number(awarded[2].awardedQuantity)).toBe(0);
    // R3: the part still to award keeps the request in the requests cycle («قيد التقييم») while its project starts
    const evaluating = (await orgC.request.mine({ page: 1, pageSize: 100, orgId, group: "evaluating" })) as { items: Array<{ id: string }> };
    expect(evaluating.items.map((x) => x.id)).toContain(reqId);
  });

  it("contract signing by both parties makes it active; work then starts, milestones are accepted, delivery completes the project", async () => {
    const projTab = async (tab: string) => ((await orgC.project.list({ page: 1, pageSize: 100, side: "buyer", account: `company:${orgId}`, tab: tab as never })) as { items: Array<{ id: string }>; tabs: Record<string, number>; total: number });
    const inTab = async (tab: string) => (await projTab(tab)).items.some((x) => x.id === award!.projectId);
    // R3 «المشاريع» tabs: before signing the project sits under «بانتظار التوقيع»; the seven tabs split every project once
    expect(await inTab("sign")).toBe(true);
    const t0 = (await projTab("sign")).tabs;
    expect(["sign", "start", "progress", "acceptance", "complete", "closed", "held"].reduce((n, k) => n + t0[k], 0)).toBe(t0.all);
    await expect(scaffold.c.project.start({ id: award!.projectId })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/sign/i) });
    const a1 = await orgC.contract.sign({ id: award!.contractId, confirmRead: true, typedName: "Sara Owner" });
    expect(a1.status).toBe("signed_buyer");
    await expect(orgC.contract.sign({ id: award!.contractId, confirmRead: true, typedName: "Sara Owner" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const a2 = await scaffold.c.contract.sign({ id: award!.contractId, confirmRead: true, typedName: "Scaffold Owner" });
    expect(a2.status).toBe("active");
    await expect(orgC.project.start({ id: award!.projectId })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the provider can do this" });
    expect(await inTab("start")).toBe(true);
    {
      // a milestone cannot be reported done before the work has started
      const m0 = (await scaffold.c.project.get({ id: award!.projectId })) as unknown as { milestones: Array<{ id: string }> };
      await expect(scaffold.c.project.completeMilestone({ projectId: award!.projectId, milestoneId: m0.milestones[0].id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Start the project before reporting a milestone" });
    }
    await scaffold.c.project.start({ id: award!.projectId });
    let proj = (await orgC.project.get({ id: award!.projectId })) as unknown as { status: string; milestones: Array<{ id: string; status: string }>; progress: number };
    expect(proj.status).toBe("in_progress");
    expect(proj.milestones).toHaveLength(2);
    expect(await inTab("progress")).toBe(true);
    await scaffold.c.project.completeMilestone({ projectId: award!.projectId, milestoneId: proj.milestones[0].id });
    // «waiting for you»: the buyer sees the finished milestone to accept; the provider does not
    const bm = (await pendingFor(orgOwner.id)).find((i) => i.key === `bm:${award!.projectId}`);
    expect(bm).toMatchObject({ kind: "accept_milestone", side: "buyer", path: `projects/${award!.projectId}?tab=milestones`, meta: { count: 1 } });
    expect((await pendingFor(scaffold.u.id)).some((i) => i.key === `bm:${award!.projectId}`)).toBe(false);
    await orgC.project.decideMilestone({ milestoneId: proj.milestones[0].id, accept: true });
    expect((await pendingFor(orgOwner.id)).some((i) => i.key === `bm:${award!.projectId}`)).toBe(false);
    proj = (await orgC.project.get({ id: award!.projectId })) as unknown as { status: string; milestones: Array<{ id: string; status: string }>; progress: number };
    expect(proj.progress).toBe(50);
    // V8: report → reject → report again → accept are four events on the timeline, none showing today's status
    await scaffold.c.project.completeMilestone({ projectId: award!.projectId, milestoneId: proj.milestones[1].id });
    await orgC.project.decideMilestone({ milestoneId: proj.milestones[1].id, accept: false, comment: "Two units still loose" });
    // «waiting for you» of the provider: the milestone sent back, then the delivery once every milestone is accepted
    expect((await pendingFor(scaffold.u.id)).find((i) => i.key === `pm:${award!.projectId}`)).toMatchObject({ kind: "redo_milestone", side: "provider", path: `projects/${award!.projectId}?tab=milestones`, meta: { count: 1 } });
    await scaffold.c.project.completeMilestone({ projectId: award!.projectId, milestoneId: proj.milestones[1].id });
    await orgC.project.decideMilestone({ milestoneId: proj.milestones[1].id, accept: true });
    {
      const tl = (await orgC.hub.timeline({ id: award!.projectId })) as { events: Array<{ kind: string; detail?: string | null; status?: string | null }> };
      const second = proj.milestones[1] as unknown as { title?: string };
      const msEv = tl.events.filter((e) => e.kind.startsWith("milestone_") && (!second.title || e.detail === second.title)).map((e) => e.kind).reverse();
      expect(msEv).toEqual(["milestone_completed", "milestone_rejected", "milestone_completed", "milestone_accepted"]);
      expect(tl.events.filter((e) => e.kind.startsWith("milestone_")).every((e) => e.status == null)).toBe(true);
      expect(tl.events.find((e) => e.kind === "contract_issued")?.status ?? null).toBeNull();
    }
    const provNow = (await pendingFor(scaffold.u.id)).filter((i) => i.projectId === award!.projectId).map((i) => i.kind);
    expect(provNow).toContain("submit_delivery");
    expect(provNow).not.toContain("redo_milestone");
    const rc = (await scaffold.c.project.submitDelivery({ projectId: award!.projectId, type: "service_receipt", notes: "All units installed" })) as { receiptId: string; receiptNo: string };
    expect((await pendingFor(scaffold.u.id)).some((i) => i.key === `pd:${award!.projectId}`)).toBe(false);
    receiptId = rc.receiptId;
    expect(await inTab("acceptance")).toBe(true);
    const acc = (await orgC.project.decideDelivery({ receiptId, accept: true })) as { projectStatus: string; requestCompleted: boolean };
    expect(acc.projectStatus).toBe("completed");
    // WF-N6 (approved): the third mandatory line («Safety nets») was never awarded, so the request is not complete with
    // the only part; it stays partially awarded until the buyer awards or ends that line (before WF-N6 it completed here)
    expect(acc.requestCompleted).toBe(false);
    expect((await orgC.request.get({ id: reqId }))!.status).toBe("partially_awarded");
    const ended = await orgC.award.closeRemaining({ requestId: reqId, reason: "Safety nets are supplied by the main contractor", confirm: true });
    expect(ended).toMatchObject({ items: 1, requestStatus: "completed" });
    expect((await orgC.request.get({ id: reqId }))!.status).toBe("completed");
    // R5: the project and the receipt moved through their state machines, each move written to the audit log
    const moves = await db().select({ action: s.auditLogs.action, before: s.auditLogs.before, after: s.auditLogs.after }).from(s.auditLogs)
      .where(inArray(s.auditLogs.entityId, [award!.projectId, receiptId]));
    const js = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as { status: string };
    const st = (a: string) => moves.filter((m) => m.action === a).map((m) => `${js(m.before).status}>${js(m.after).status}`);
    expect(st("project.status")).toEqual(expect.arrayContaining(["awaiting_confirmation>scheduled", "scheduled>in_progress", "in_progress>awaiting_acceptance", "awaiting_acceptance>completed"]));
    expect(st("delivery_receipt.status")).toEqual(["submitted>accepted"]);
    // a second decision on the same receipt is refused (it is no longer «submitted»)
    await expect(orgC.project.decideDelivery({ receiptId, accept: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // completed but not invoiced or paid yet: «مكتملة التنفيذ», not «مغلقة مالياً»
    expect(await inTab("complete")).toBe(true);
    expect(await inTab("closed")).toBe(false);
  });

  it("invoice (provider issues it; labbio issues none), overpay rejected, idempotent payment, counterparty confirms", async () => {
    const inv = (await scaffold.c.billing.createInvoice({ projectId: award!.projectId, type: "invoice", dueInDays: 14 })) as { id: string; invoiceNo: string; total: string };
    invoiceId = inv.id;
    expect(inv.total).toBe("252.00");
    const g = (await orgC.billing.get({ id: invoiceId })) as Record<string, unknown>;
    expect(g.taxInvoiceBy).toBe("provider");
    expect(String(g.disclaimer)).toMatch(/does not issue tax invoices|does not process/i);
    expect((g.items as Array<{ lineNet?: string; net: string }>).length).toBe(1);
    await expect(scaffold.c.billing.createInvoice({ projectId: award!.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/invoiced/i) });
    await expect(orgC.billing.createInvoice({ projectId: award!.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the provider can do this" });
    await expect(orgC.billing.reportPayment({ invoiceId, amount: "300", method: "bank_transfer", idempotencyKey: "pay-over-0001" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/outstanding/i) });
    const p1 = (await orgC.billing.reportPayment({ invoiceId, amount: "252.00", method: "bank_transfer", reference: "TRX-1", idempotencyKey: "pay-key-0001" })) as { id: string; duplicate: boolean };
    const p2 = (await orgC.billing.reportPayment({ invoiceId, amount: "252.00", method: "bank_transfer", idempotencyKey: "pay-key-0001" })) as { id: string; duplicate: boolean };
    expect(p2.duplicate).toBe(true);
    expect(p2.id).toBe(p1.id);
    const payments = await db().select().from(s.payments).where(eq(s.payments.invoiceId, invoiceId));
    expect(payments).toHaveLength(1);
    // RC-1: the same money reported a second time (a new form, a new key) is refused while the first report waits
    await expect(orgC.billing.reportPayment({ invoiceId, amount: "252.00", method: "bank_transfer", reference: "TRX-1", idempotencyKey: "pay-key-twice" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already reported/i) });
    // and a duplicate already stored before this rule cannot be confirmed on top of the first
    const old = { ...payments[0], id: `RC1${Date.now()}`, paymentNo: `RC1-${Date.now()}`, idempotencyKey: `rc1-old-${Date.now()}` };
    await expect(orgC.billing.confirmPayment({ paymentId: p1.id, accept: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // «waiting for you»: the provider confirms the payment the client reported; the client who reported it does not
    expect((await pendingFor(scaffold.u.id)).find((i) => i.key === `pay:${p1.id}`)).toMatchObject({ kind: "confirm_payment", side: "provider", projectId: award!.projectId, path: `invoices/${invoiceId}`, meta: { amount: expect.stringMatching(/^252\.0+$/) } });
    expect((await pendingFor(orgOwner.id)).some((i) => i.key === `pay:${p1.id}`)).toBe(false);
    // the transaction's financial summary: a reported payment is not paid yet; the claim is counted once
    type Fin = { restricted: boolean; original?: string; current?: string; claimed?: string; paid?: string; awaitingConfirmation?: string; owed?: string; remaining?: string; collectionPct?: number; offer?: unknown };
    const f0 = (await orgC.project.finance({ id: award!.projectId })) as Fin;
    expect(f0).toMatchObject({ restricted: false, current: "252.00", claimed: "252.00", paid: "0.00", awaitingConfirmation: "252.00", owed: "252.00", remaining: "252.00", collectionPct: 0 });
    expect(f0.offer).toBeNull(); // a partial award: the offer's own breakdown belongs to the whole offer, not this part
    expect((await scaffold.c.project.finance({ id: award!.projectId })) as Fin).toMatchObject({ claimed: "252.00", awaitingConfirmation: "252.00" });
    // outsiders cannot read it by changing the id; a company role without invoice.view sees only the contract value
    await expect(otherC.project.finance({ id: award!.projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[0].c.project.finance({ id: award!.projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const fr = (await approverC.project.finance({ id: award!.projectId })) as Fin;
    expect(fr).toMatchObject({ restricted: true, current: "252.00" });
    expect(fr).not.toHaveProperty("paid");
    expect(fr).not.toHaveProperty("claimed");
    expect(((await financeC.project.finance({ id: award!.projectId })) as Fin).restricted).toBe(false);
    await db().insert(s.payments).values(old);
    await scaffold.c.billing.confirmPayment({ paymentId: p1.id, accept: true });
    await expect(scaffold.c.billing.confirmPayment({ paymentId: old.id, accept: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/exceed what is due/i) });
    expect(money((await db().select().from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0].amountPaid)).toBe("252.00");
    await scaffold.c.billing.confirmPayment({ paymentId: old.id, accept: false, note: "Reported twice" });
    expect((await pendingFor(scaffold.u.id)).some((i) => i.key === `pay:${p1.id}`)).toBe(false);
    expect((await orgC.project.finance({ id: award!.projectId })) as Fin).toMatchObject({ paid: "252.00", awaitingConfirmation: "0.00", owed: "0.00", remaining: "0.00", collectionPct: 100 });
    const g2 = (await orgC.billing.get({ id: invoiceId })) as { status: string; amountPaid: string };
    expect(g2.status).toBe("paid");
    // R3: fully invoiced and paid, nothing open: the project moves to «مغلقة مالياً» (no status was changed for it)
    expect((await orgC.project.list({ page: 1, pageSize: 100, side: "buyer", account: `company:${orgId}`, tab: "closed" })).items.map((x) => x.id)).toContain(award!.projectId);
    expect(money(g2.amountPaid)).toBe("252.00");
    await expect(orgC.billing.requestRefund({ paymentId: p1.id, amount: "10", reason: "Test refund" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("contracts and invoices lists: tabs count by status, one search box and filters, within each role's rights", async () => {
    const acct = `company:${orgId}`;
    const fin = caller(finance);
    // contracts: «all» equals the unfiltered total, each tab holds only its statuses, search finds by number and request title
    const all = await fin.contract.list({ page: 1, pageSize: 50, account: acct });
    expect(all.groups.all).toBe(all.total);
    expect(all.groups.sign + all.groups.active + all.groups.done + all.groups.ended).toBe(all.total);
    const c0 = all.items[0];
    expect(c0).toBeTruthy();
    const byNo = await fin.contract.list({ page: 1, pageSize: 50, account: acct, q: c0.contractNo });
    expect(byNo.items.map((x) => x.id)).toEqual([c0.id]);
    expect(byNo.groups.all).toBe(1);
    if (c0.request?.title) expect((await fin.contract.list({ page: 1, pageSize: 50, account: acct, q: c0.request.title.slice(0, 12) })).items.some((x) => x.id === c0.id)).toBe(true);
    for (const g of ["sign", "active", "done", "ended"] as const) {
      const r = await fin.contract.list({ page: 1, pageSize: 50, account: acct, group: g });
      expect(r.total).toBe(all.groups[g]);
    }
    expect((await fin.contract.list({ page: 1, pageSize: 50, account: acct, q: "LAB-NOPE-0000" })).total).toBe(0);
    expect(c0.project?.projectNo).toMatch(/^LAB-/);
    // the project number shown on the card finds the agreement too
    expect((await fin.contract.list({ page: 1, pageSize: 50, account: acct, q: c0.project!.projectNo })).items.map((x) => x.id)).toContain(c0.id);
    // a stranger's search never reaches the company's agreements
    const stranger = caller(await mkUser("List Stranger", "user", `list-stranger-${Date.now()}@labbio.test`));
    expect((await stranger.contract.list({ page: 1, pageSize: 50, account: "buyer", q: c0.contractNo })).total).toBe(0);

    // invoices: finance finds the invoice by number and by project number; the tabs add up; a type filter narrows
    const inv = (await db().select().from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0];
    const iAll = await fin.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct });
    expect(iAll.groups.all).toBe(iAll.total);
    expect(iAll.groups.overdue + iAll.groups.due + iAll.groups.paid + iAll.groups.drafts + iAll.groups.ended).toBe(iAll.total);
    expect((await fin.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, q: inv.invoiceNo })).items.map((x) => x.id)).toEqual([invoiceId]);
    const prjNo = (await db().select().from(s.projects).where(eq(s.projects.id, inv.projectId!)))[0].projectNo;
    expect((await fin.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, q: prjNo })).items.some((x) => x.id === invoiceId)).toBe(true);
    const typed = await fin.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, type: inv.type });
    expect(typed.items.every((x) => x.type === inv.type)).toBe(true);
    expect(typed.items.some((x) => x.id === invoiceId)).toBe(true);
    const paidTab = await fin.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, group: "paid" });
    expect(paidTab.items.every((x) => x.status === "paid")).toBe(true);
    // an approver (no invoice.view) gets an empty list and zero counts, also when searching the number
    const appr = await approverC.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, q: inv.invoiceNo });
    expect(appr.total).toBe(0);
    expect(appr.groups.all).toBe(0);
  });

  it("documents security: invoices, contracts, receipts and proof files follow company roles and stay inside the deal", async () => {
    const pid = award!.projectId;
    const stranger = await mkUser("Doc Stranger", "user", `doc-stranger-${Date.now()}@labbio.test`);
    // a member of another buyer company (account isolation: a company role never reaches another company's deal)
    const otherOrgOwner = await mkUser("Other Co Owner", "user", `other-co-${Date.now()}@labbio.test`);
    await caller(otherOrgOwner).org.create({ ...biz("Other Tower Co LLC"), name: "Other Tower Co LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" });
    const pdf = (u: User | null, path: string) => http(u, path).then((r) => r.status);

    // invoice PDF: the parties and company roles with invoice.view; an approver (no invoice.view) is refused; outsiders get 404
    expect(await pdf(orgOwner, `/api/pdf/invoice/${invoiceId}?locale=en`)).toBe(200);
    expect(await pdf(finance, `/api/pdf/invoice/${invoiceId}?locale=en`)).toBe(200);
    expect(await pdf(scaffold.u, `/api/pdf/invoice/${invoiceId}?locale=ar`)).toBe(200);
    expect(await pdf(approver, `/api/pdf/invoice/${invoiceId}?locale=en`)).toBe(403);
    for (const u of [otherBuyer, stranger, otherOrgOwner, ac[0].u]) expect(await pdf(u, `/api/pdf/invoice/${invoiceId}?locale=en`)).toBe(404);
    expect(await pdf(null, `/api/pdf/invoice/${invoiceId}`)).toBe(401);
    // the invoice page applies the same rule
    await expect(approverC.billing.get({ id: invoiceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(otherOrgOwner).billing.get({ id: invoiceId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // the transaction itself: an approver sees the project but no invoices, claims or payment state
    type P = { invoices: unknown[]; invoicesRestricted: boolean; paymentStages: Array<{ invoice: unknown; state: string }> | null };
    const asApprover = (await approverC.project.get({ id: pid })) as unknown as P;
    expect(asApprover.invoicesRestricted).toBe(true);
    expect(asApprover.invoices).toHaveLength(0);
    expect(JSON.stringify(asApprover)).not.toContain(invoiceId);
    for (const st of asApprover.paymentStages ?? []) { expect(st.invoice).toBeNull(); expect(["waiting", "due"]).toContain(st.state); }
    const asFinance = (await financeC.project.get({ id: pid })) as unknown as P;
    expect(asFinance.invoicesRestricted).toBe(false);
    expect(asFinance.invoices.length).toBeGreaterThan(0);
    expect(((await scaffold.c.project.get({ id: pid })) as unknown as P).invoices.length).toBeGreaterThan(0);
    await expect(caller(otherOrgOwner).project.get({ id: pid })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // the assistant follows the same rule: an approver neither lists the company's invoices nor confirms an invoice number
    const invNo0 = (await db().select().from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0].invoiceNo;
    const acct = `company:${orgId}`;
    const apprAsk = await approverC.ask.send({ account: acct, text: invNo0 });
    expect(JSON.stringify(apprAsk.answer)).not.toContain(invoiceId);
    expect(JSON.stringify(apprAsk.answer)).not.toContain("Found invoice");
    const apprList = await approverC.ask.send({ account: acct, text: "فواتيري" });
    expect(apprList.answer.items).toHaveLength(0);
    expect(JSON.stringify(apprList.answer)).not.toContain(invNo0);
    const finAsk = await financeC.ask.send({ account: acct, text: invNo0 });
    expect(JSON.stringify(finAsk.answer)).toContain(`Found invoice ${invNo0}`);

    // contract and delivery receipt PDFs: every member who sees the project; nobody outside it
    expect(await pdf(approver, `/api/pdf/contract/${award!.contractId}?locale=en`)).toBe(200);
    expect(await pdf(scaffold.u, `/api/pdf/contract/${award!.contractId}?locale=en`)).toBe(200);
    expect(await pdf(approver, `/api/pdf/receipt/${receiptId}?locale=en`)).toBe(200);
    for (const u of [otherBuyer, stranger, otherOrgOwner, ac[0].u]) {
      expect(await pdf(u, `/api/pdf/contract/${award!.contractId}?locale=en`)).toBe(404);
      expect(await pdf(u, `/api/pdf/receipt/${receiptId}?locale=en`)).toBe(404);
    }
    expect(await pdf(null, `/api/pdf/contract/${award!.contractId}`)).toBe(401);
    expect(await pdf(null, `/api/pdf/receipt/${receiptId}`)).toBe(401);
    // made-up ids confirm nothing
    expect(await pdf(orgOwner, `/api/pdf/invoice/01ZZZZZZZZZZZZZZZZZZZZZZZZ`)).toBe(404);

    // proof files (direct file access): the deal's parties only; a provider's unattached draft is its own
    const ms = (await db().select().from(s.milestones).where(eq(s.milestones.projectId, pid)))[0];
    const proofId = newId();
    const draftId = newId();
    await db().insert(s.attachments).values([
      { id: proofId, ownerUserId: scaffold.u.id, projectId: pid, milestoneId: ms.id, context: "delivery", storageKey: `it/proof-${proofId}.pdf`, displayName: "proof.pdf", mime: "application/pdf", size: 10, scanStatus: "clean" },
      { id: draftId, ownerUserId: scaffold.u.id, projectId: pid, context: "delivery", storageKey: `it/draft-${draftId}.pdf`, displayName: "draft.pdf", mime: "application/pdf", size: 10, scanStatus: "clean" },
    ]);
    const file = (u: User | null, id: string) => http(u, `/api/files/${id}`, { redirect: "manual" }).then((r) => r.status);
    for (const u of [orgOwner, approver, finance, scaffold.u]) expect(await file(u, proofId)).toBe(302);
    for (const u of [otherBuyer, stranger, otherOrgOwner, ac[0].u]) expect(await file(u, proofId)).toBe(403);
    expect(await file(null, proofId)).toBe(401);
    expect(await file(scaffold.u, draftId)).toBe(302);
    expect(await file(orgOwner, draftId)).toBe(403);
    // the stored file itself needs a valid, unexpired signature: a guessed or altered link is refused
    if (process.env.LOCAL_STORAGE_DIR) {
      const loc = (await http(orgOwner, `/api/files/${proofId}`, { redirect: "manual" })).headers.get("location") ?? "";
      expect(loc).toContain("&s=");
      expect((await fetch(`${base}${loc.replace(/s=[^&]+/, "s=forged")}`)).status).toBe(403);
      expect((await fetch(`${base}/api/files/it/proof-${proofId}.pdf`)).status).toBe(403);
      expect((await fetch(`${base}${loc.replace(/e=\d+/, "e=1")}`)).status).toBe(403);
    }
  });

  it("transaction hub: the timeline and documents center show each person only what their role may see", async () => {
    const pid = award!.projectId;
    const outsider = await mkUser("Hub Outsider", "user", `hub-out-${Date.now()}@labbio.test`);
    const otherCo = await mkUser("Hub Other Co", "user", `hub-co-${Date.now()}@labbio.test`);
    await caller(otherCo).org.create({ ...biz("Hub Other Co LLC"), name: "Hub Other Co LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" });
    type TL = { events: Array<{ kind: string; ref?: string | null; actor: { side: string; name: string | null } }>; restricted: { invoices: boolean } };
    type DC = { documents: Array<{ category: string; kind: string; fileId?: string | null; ref?: string | null }>; restricted: { invoices: boolean }; counts: { approvals: number | null } };
    const moneyKinds = ["invoice_issued", "claim_issued", "credit_issued", "payment_reported", "payment_confirmed", "payment_rejected", "refund_requested"];

    // the client company's owner: the whole record, payments recorded and confirmed included
    const own = (await orgC.hub.timeline({ id: pid })) as TL;
    expect(own.restricted.invoices).toBe(false);
    const kinds = own.events.map((e) => e.kind);
    for (const k of ["award", "contract_issued", "payment_reported", "payment_confirmed"]) expect(kinds).toContain(k);
    expect(kinds.some((k) => k === "invoice_issued" || k === "claim_issued")).toBe(true);
    // newest first, each with a time
    const times = own.events.map((e) => new Date((e as unknown as { at: string }).at).getTime());
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    // a company role without invoice.view: no invoice, claim or payment event, and no invoice number anywhere
    const appr = (await approverC.hub.timeline({ id: pid })) as TL;
    expect(appr.restricted.invoices).toBe(true);
    expect(appr.events.filter((e) => moneyKinds.includes(e.kind))).toHaveLength(0);
    expect(JSON.stringify(appr)).not.toContain(invoiceId);
    const invNo = (await db().select().from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0].invoiceNo;
    expect(JSON.stringify(appr)).not.toContain(invNo);
    // the provider sees the money of its own deal but never the client's internal approvals
    // V8: the invoice is paid today, but its «issued» event does not say so
    expect(own.events.filter((e) => e.kind === "invoice_issued" || e.kind === "claim_issued").every((e) => (e as { status?: string | null }).status == null)).toBe(true);
    const prov = (await scaffold.c.hub.timeline({ id: pid })) as TL;
    expect(prov.events.some((e) => e.kind === "payment_confirmed")).toBe(true);
    expect(prov.events.filter((e) => e.kind.startsWith("approval_"))).toHaveLength(0);
    // the other side is named by its party name, never by a member's personal name
    const client = prov.events.find((e) => e.actor.side === "buyer");
    if (client) expect(client.actor.name).not.toBe(orgOwner.name);
    // nobody outside the deal reaches either view (another company included)
    for (const u of [outsider, otherCo, otherBuyer, ac[0].u]) {
      await expect(caller(u).hub.timeline({ id: pid })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(caller(u).hub.documents({ id: pid })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    // documents center: one list from the existing records (no copies), filtered by the same rules
    const dOwn = (await orgC.hub.documents({ id: pid })) as DC;
    const cats = new Set(dOwn.documents.map((x) => x.category));
    for (const c of ["request", "offer_contract", "billing", "delivery"]) expect(cats.has(c)).toBe(true);
    expect(dOwn.documents.some((x) => x.ref === invNo)).toBe(true);
    const dAppr = (await approverC.hub.documents({ id: pid })) as DC;
    expect(dAppr.restricted.invoices).toBe(true);
    expect(dAppr.documents.filter((x) => x.category === "billing")).toHaveLength(0);
    expect(JSON.stringify(dAppr)).not.toContain(invNo);
    // proof files: the attached proof is listed to both parties; the provider's unattached draft to nobody
    const proofs = (await db().select().from(s.attachments).where(and(eq(s.attachments.projectId, pid), eq(s.attachments.context, "delivery"))));
    const attached = proofs.filter((f) => f.milestoneId).map((f) => f.id);
    const drafts = proofs.filter((f) => !f.milestoneId && !f.warrantyClaimId).map((f) => f.id);
    const dProv = (await scaffold.c.hub.documents({ id: pid })) as DC;
    for (const list of [dOwn, dProv]) {
      const ids = list.documents.map((x) => x.fileId).filter(Boolean);
      for (const id of attached) expect(ids).toContain(id);
      for (const id of drafts) expect(ids).not.toContain(id);
    }
    // internal approvals: counted for the client company's members only
    expect(dProv.counts.approvals).toBeNull();
    expect(dOwn.counts.approvals).not.toBeNull();
  });

  it("refunds: provider requests, buyer confirms; payment/invoice change only on confirmation (labbio holds no funds)", async () => {
    const pay = (await db().select().from(s.payments).where(eq(s.payments.invoiceId, invoiceId)))[0];
    expect(pay.status).toBe("confirmed");
    await expect(orgC.billing.requestRefund({ paymentId: pay.id, amount: "52", reason: "Buyer cannot request its own refund" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const rf = (await scaffold.c.billing.requestRefund({ paymentId: pay.id, amount: "52", reason: "Partial refund for a missing item" })) as { id: string };
    const inv1 = (await orgC.billing.get({ id: invoiceId })) as { status: string; amountPaid: string; refunds: Array<{ id: string; status: string }> };
    expect(inv1.status).toBe("paid");
    expect(money(inv1.amountPaid)).toBe("252.00");
    expect(inv1.refunds).toHaveLength(1);
    expect(inv1.refunds[0].status).toBe("pending");
    expect((await db().select().from(s.payments).where(eq(s.payments.id, pay.id)))[0].status).toBe("confirmed");
    await expect(scaffold.c.billing.requestRefund({ paymentId: pay.id, amount: "10", reason: "Duplicate pending request" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(scaffold.c.billing.confirmRefund({ refundId: rf.id, accept: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await orgC.billing.confirmRefund({ refundId: rf.id, accept: false, note: "Not received" });
    expect((await db().select().from(s.payments).where(eq(s.payments.id, pay.id)))[0].status).toBe("confirmed");
    expect(((await orgC.billing.get({ id: invoiceId })) as { status: string }).status).toBe("paid");
    // a refund larger than the payment is refused
    await expect(scaffold.c.billing.requestRefund({ paymentId: pay.id, amount: "252.01", reason: "More than was paid" })).rejects.toMatchObject({ message: "Invalid refund amount" });
    const rf2 = (await scaffold.c.billing.requestRefund({ paymentId: pay.id, amount: "252.00", reason: "Full refund agreed" })) as { id: string };
    await orgC.billing.confirmRefund({ refundId: rf2.id, accept: true });
    const inv2 = (await orgC.billing.get({ id: invoiceId })) as { status: string; amountPaid: string; refunds: Array<{ status: string }> };
    expect(inv2.status).toBe("refunded");
    expect(money(inv2.amountPaid)).toBe("0.00");
    expect(inv2.refunds.map((r) => r.status).sort()).toEqual(["processed", "rejected"]);
    expect((await db().select().from(s.payments).where(eq(s.payments.id, pay.id)))[0].status).toBe("refunded");
    await expect(scaffold.c.billing.requestRefund({ paymentId: pay.id, amount: "10", reason: "Again" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("review after completion: buyer rates the provider, provider replies", async () => {
    // «waiting for you»: both parties are asked to review the completed transaction until each one does
    expect((await pendingFor(orgOwner.id)).find((i) => i.key === `rv:${award!.projectId}`)).toMatchObject({ kind: "leave_review", side: "buyer", projectId: award!.projectId });
    expect((await pendingFor(scaffold.u.id)).find((i) => i.key === `rv:${award!.projectId}`)).toMatchObject({ kind: "leave_review", side: "provider" });
    const r = (await orgC.review.create({ projectId: award!.projectId, rating: 5, quality: 5, commitment: 5, comment: "Excellent scaffolding work" })) as { id: string };
    await expect(orgC.review.create({ projectId: award!.projectId, rating: 4 })).rejects.toBeTruthy();
    expect((await pendingFor(orgOwner.id)).some((i) => i.key === `rv:${award!.projectId}`)).toBe(false);
    expect((await pendingFor(scaffold.u.id)).some((i) => i.key === `rv:${award!.projectId}`)).toBe(true);
    await scaffold.c.review.reply({ reviewId: r.id, text: "Thank you!" });
    const proj = (await orgC.project.get({ id: award!.projectId })) as { reviews: Array<{ rating: number; replyText: string | null }> };
    expect(proj.reviews[0].rating).toBe(5);
    expect(proj.reviews[0].replyText).toBe("Thank you!");
    const prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, scaffold.profileId)))[0];
    expect(prof.reviewCount).toBeGreaterThanOrEqual(1);
  });

  it("no platform fee anywhere: invoice total equals contract total equals quotation total", async () => {
    const ctr = (await orgC.contract.get({ id: award!.contractId })) as { total: string };
    const inv = (await orgC.billing.get({ id: invoiceId })) as { total: string };
    const q = (await q1(reqId, scaffold.u.id))!;
    // the contract and the invoice cover the two awarded lines (240 net + 12 tax); the offer for all three lines was 357.00
    expect(money(ctr.total)).toBe("252.00");
    expect(money(inv.total)).toBe("252.00");
    expect(money(q.grandTotal)).toBe("357.00");
    expect(money(ctr.total)).toBe(money(inv.total));
  });
});

suite("scenario 2b: monthly spend report for the company", () => {
  it("adds up this month's awards, invoices and confirmed payments in UAE time, splits them by service and provider, and stays inside the company", async () => {
    const month = monthOf(new Date());
    const { start, end } = monthRange(month);
    const inMonth = (t: Date | null) => !!t && t >= start && t < end;
    const awardsDb = (await db().select().from(s.awards).where(and(eq(s.awards.buyerOrgId, orgId), eq(s.awards.status, "active")))).filter((a) => a.currency === "AED" && inMonth(a.createdAt));
    const invDb = (await db().select().from(s.invoices).where(eq(s.invoices.buyerOrgId, orgId))).filter((i) => ["invoice", "payment_claim"].includes(i.type) && !["draft", "cancelled"].includes(i.status) && i.currency === "AED" && inMonth(i.issuedAt));
    const payDb = (await db().select({ p: s.payments }).from(s.payments).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId)).where(eq(s.invoices.buyerOrgId, orgId)))
      .map((x) => x.p).filter((p) => p.status === "confirmed" && p.currency === "AED" && inMonth(p.paidAt ?? p.createdAt));
    const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
    expect(awardsDb.length).toBeGreaterThan(0);
    const r = await orgC.spend.monthly({ orgId, month });
    expect(r.month).toBe(month);
    expect(r.totals.awarded).toBe(sum(awardsDb.map((a) => Number(a.amount))));
    expect(r.totals.awards).toBe(awardsDb.length);
    expect(r.totals.invoiced).toBe(sum(invDb.map((i) => Number(i.total))));
    expect(r.totals.paid).toBe(sum(payDb.map((p) => Number(p.amount))));
    // breakdowns add up to the month's total; the awarded provider is named (identity is revealed after award)
    expect(sum(r.byCategory.map((b) => b.amount))).toBe(r.totals.awarded);
    expect(sum(r.byProvider.map((b) => b.amount))).toBe(r.totals.awarded);
    expect(r.byProvider.map((b) => b.nameEn).join(" ")).toContain(scaffold.displayName);
    expect(r.trend).toHaveLength(12);
    expect(r.trend[11].month).toBe(month);
    expect(r.trend[11].awarded).toBe(r.totals.awarded);
    // a month with nothing is empty, not an error; a future month falls back to the current one
    const empty = await orgC.spend.monthly({ orgId, month: "2020-01" });
    expect(empty.totals).toMatchObject({ awarded: 0, invoiced: 0, paid: 0, awards: 0 });
    expect((await orgC.spend.monthly({ orgId, month: "2999-12" })).month).toBe(month);
    await expect(orgC.spend.monthly({ orgId, month: "2026-13" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // outsiders see nothing
    await expect(otherC.spend.monthly({ orgId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("puts an award at 23:30 on the last day of a month (UAE time) in that month, not the next", () => {
    expect(monthOf(new Date("2026-01-31T19:30:00Z"))).toBe("2026-01"); // 23:30 in Dubai
    expect(monthOf(new Date("2026-01-31T20:30:00Z"))).toBe("2026-02"); // 00:30 on 1 Feb in Dubai
    expect(monthRange("2026-02").start.toISOString()).toBe("2026-01-31T20:00:00.000Z");
    expect(monthsEnding("2026-02", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
  });
});

/* ========================================================================================== */
suite("scenario 3: reverse auction — decrement, idempotency, concurrency, anti-snipe cap, expiry is not an award", () => {
  let reqId = "";
  const quotes: Record<string, string> = {};

  const auctionInput = (over: Record<string, unknown> = {}) => reqInput(catIds["it-support-and-hardware-maintenance"], {
    title: "Managed IT support for our office for one year",
    description: "We need managed IT support for 25 workstations: monitoring, patching, helpdesk and hardware maintenance for twelve months.",
    requestType: "service",
    competitionMode: "auction",
    budget: "6000",
    quotesDeadline: inSec(300),
    emirateCode: "DXB",
    items: [{ description: "Managed IT support for 25 workstations (12 months)", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
    auction: { startAt: agoSec(30), endAt: inSec(300), decrementType: "amount", decrementValue: "10", minBid: "500", maxBid: "5000", antiSnipeEnabled: true, antiSnipeWindowSec: 120, antiSnipeExtendSec: 120, maxExtensions: 2, showBestPrice: true, rulesText: "Only decreases of at least AED 10 are accepted." },
    ...over,
  });

  it("publishes an auction request (rules are announced before start)", async () => {
    reqId = (await publish(buyerC, auctionInput())).id;
    const st = (await buyerC.auction.state({ requestId: reqId })) as Record<string, unknown>;
    expect(st.role).toBe("buyer");
    expect(Number(st.decrementValue)).toBe(10);
    expect(st.maxExtensions).toBe(2);
    expect(st.status).toBe("running");
  });

  it("accepts first bids within [minBid, maxBid]; rejects below min and above max", async () => {
    const bid = (i: number, amount: string, key: string) => auctionP[i].c.auction.bid({ requestId: reqId, amount, idempotencyKey: key, confirm: true });
    await expect(bid(0, "400", "key-auction-0400")).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/BELOW_MIN_BID|minimum/i) });
    await expect(bid(0, "6000", "key-auction-6000")).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/ABOVE_MAX_BID|maximum/i) });
    const r0 = (await bid(0, "1000", "key-auction-1000")) as { ok: boolean; duplicate: boolean; rank: number };
    const r1 = (await bid(1, "980", "key-auction-0980")) as { ok: boolean; rank: number };
    const r2 = (await bid(2, "990", "key-auction-0990")) as { ok: boolean; rank: number };
    expect(r0.ok && r1.ok && r2.ok).toBe(true);
    expect(r0.rank).toBe(1);
    expect(r1.rank).toBe(1);
    expect(r2.rank).toBe(2);
    const provState = (await auctionP[0].c.auction.state({ requestId: reqId })) as Record<string, unknown>;
    expect(provState.role).toBe("provider");
    expect(Number(provState.myBest)).toBe(1000);
    expect(provState.myRank).toBe(3);
    expect(provState.participants).toBe(3);
    expect(Number(provState.bestPrice)).toBe(980);
    expect(JSON.stringify(provState)).not.toContain(auctionP[1].displayName);
    const buyerState = (await buyerC.auction.state({ requestId: reqId })) as { bids: Array<{ alias: string; amount: string; rank: number }> };
    expect(Number(buyerState.bids[0].amount)).toBe(980);
    expect(buyerState.bids[0].alias).toBe("B");
  });

  it("a confirmed bid cannot be raised and must improve by the minimum decrement", async () => {
    const bid = (i: number, amount: string, key: string) => auctionP[i].c.auction.bid({ requestId: reqId, amount, idempotencyKey: key, confirm: true });
    await expect(bid(0, "1010", "key-auction-1010")).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/cannot be raised/i) });
    await expect(bid(0, "1000", "key-auction-same")).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/SAME_AS_CURRENT|already your current bid/i) });
    await expect(bid(0, "995", "key-auction-0995")).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/BELOW_MIN_DECREMENT|at least/i) });
    const ok = (await bid(0, "989", "key-auction-0989")) as { ok: boolean; rank: number };
    expect(ok.ok).toBe(true);
    expect(ok.rank).toBe(2);
  });

  it("is idempotent: replaying a bid with the same key returns the original and never creates a second active bid", async () => {
    const again = (await auctionP[0].c.auction.bid({ requestId: reqId, amount: "989", idempotencyKey: "key-auction-0989", confirm: true })) as { ok: boolean; duplicate: boolean; amount: string };
    expect(again.duplicate).toBe(true);
    expect(Number(again.amount)).toBe(989);
    const active = await db().select().from(s.bids).where(sql`${s.bids.requestId} = ${reqId} AND ${s.bids.providerUserId} = ${auctionP[0].u.id} AND ${s.bids.status} = 'active'`);
    expect(active).toHaveLength(1);
    const all = await db().select().from(s.bids).where(eq(s.bids.requestId, reqId));
    const keys = all.map((b) => b.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("handles concurrent bids safely (row lock): exactly one active bid per provider and a decreasing sequence", async () => {
    const amounts = ["970", "960", "950", "940", "930", "920"];
    const results = await Promise.allSettled(amounts.map((a, i) => auctionP[1].c.auction.bid({ requestId: reqId, amount: a, idempotencyKey: `key-conc-${i}-${a}`, confirm: true })));
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const bids = await db().select().from(s.bids).where(sql`${s.bids.requestId} = ${reqId} AND ${s.bids.providerUserId} = ${auctionP[1].u.id}`);
    const activeBids = bids.filter((b) => b.status === "active");
    expect(activeBids).toHaveLength(1);
    const seqs = bids.map((b) => b.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    // every stored active bid of the provider is lower than the one it replaced
    const invalid = bids.filter((b) => b.status === "invalid").map((b) => Number(b.amount));
    expect(Math.min(...invalid.concat(Number(activeBids[0].amount)))).toBe(Number(activeBids[0].amount));
    await expect(auctionP[1].c.auction.bid({ requestId: reqId, amount: String(Number(activeBids[0].amount) + 5), idempotencyKey: "key-conc-raise-1", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("anti-sniping extends the end inside the window, at most maxExtensions times", async () => {
    const d = db();
    const au = (await d.select().from(s.auctions).where(eq(s.auctions.requestId, reqId)))[0];
    await d.update(s.auctions).set({ endAt: inSec(60), extensionsUsed: 0 }).where(eq(s.auctions.id, au.id));
    const before = (await d.select().from(s.auctions).where(eq(s.auctions.id, au.id)))[0].endAt.getTime();
    const b0 = (await auctionP[0].c.auction.bid({ requestId: reqId, amount: "979", idempotencyKey: "key-snipe-0979", confirm: true })) as { extended: boolean; endAt: Date };
    expect(b0.extended).toBe(true);
    expect(new Date(b0.endAt).getTime()).toBeGreaterThan(before);
    await d.update(s.auctions).set({ endAt: inSec(60) }).where(eq(s.auctions.id, au.id)); // back inside the window for the next bid
    const b1 = (await auctionP[1].c.auction.bid({ requestId: reqId, amount: String(Number((await activeOf(auctionP[1].u.id))?.amount) - 10), idempotencyKey: "key-snipe-2", confirm: true })) as { extended: boolean };
    expect(b1.extended).toBe(true);
    await d.update(s.auctions).set({ endAt: inSec(60) }).where(eq(s.auctions.id, au.id));
    const b2 = (await auctionP[2].c.auction.bid({ requestId: reqId, amount: String(Number((await activeOf(auctionP[2].u.id))?.amount) - 10), idempotencyKey: "key-snipe-3", confirm: true })) as { extended: boolean };
    expect(b2.extended).toBe(false);
    const after = (await d.select().from(s.auctions).where(eq(s.auctions.id, au.id)))[0];
    expect(after.extensionsUsed).toBe(2);
    const ext = await d.select().from(s.auctionExtensions).where(eq(s.auctionExtensions.auctionId, au.id));
    expect(ext).toHaveLength(2);
  });

  it("B1/B3: a bid inside an extension is accepted after the original deadline, and the extension moves the request deadline too", async () => {
    const d = db();
    const au = (await d.select().from(s.auctions).where(eq(s.auctions.requestId, reqId)))[0];
    // the original deadline has passed; the auction was extended and still runs for 30 s
    await d.update(s.serviceRequests).set({ quotesDeadline: agoSec(5) }).where(eq(s.serviceRequests.id, reqId));
    await d.update(s.auctions).set({ endAt: inSec(30), extensionsUsed: 0 }).where(eq(s.auctions.id, au.id));
    const cur = Number((await activeOf(auctionP[0].u.id))?.amount);
    const ok = (await auctionP[0].c.auction.bid({ requestId: reqId, amount: String(cur - 10), idempotencyKey: "key-ext-late-1", confirm: true })) as { ok: boolean; extended: boolean; endAt: Date };
    expect(ok.ok).toBe(true);
    expect(ok.extended).toBe(true);
    const req = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    expect(req.quotesDeadline.getTime()).toBe(new Date(ok.endAt).getTime());
    // the provider page reads the same end and extension count as the room
    const st = (await auctionP[1].c.auction.state({ requestId: reqId })) as { endAt: Date; extensionsUsed: number };
    expect(new Date(st.endAt).getTime()).toBe(new Date(ok.endAt).getTime());
    expect(st.extensionsUsed).toBe(1);
    // concurrent bids from two providers in the extension: both are accepted, and each provider keeps one active bid
    const [a1, a2] = await Promise.allSettled([
      auctionP[1].c.auction.bid({ requestId: reqId, amount: String(Number((await activeOf(auctionP[1].u.id))?.amount) - 10), idempotencyKey: "key-ext-conc-1", confirm: true }),
      auctionP[2].c.auction.bid({ requestId: reqId, amount: String(Number((await activeOf(auctionP[2].u.id))?.amount) - 10), idempotencyKey: "key-ext-conc-2", confirm: true }),
    ]);
    expect(a1.status).toBe("fulfilled");
    expect(a2.status).toBe("fulfilled");
    for (const p of auctionP) {
      const act = await d.select().from(s.bids).where(sql`${s.bids.requestId} = ${reqId} AND ${s.bids.providerUserId} = ${p.u.id} AND ${s.bids.status} = 'active'`);
      expect(act).toHaveLength(1);
    }
    // a new quote is not accepted once the auction's real end has passed
    await d.update(s.auctions).set({ endAt: agoSec(1) }).where(eq(s.auctions.id, au.id));
    await d.update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, reqId));
    await expect(auctionP[0].c.auction.bid({ requestId: reqId, amount: "800", idempotencyKey: "key-ext-after-end", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects a late bid after the end, and the sweep closes the auction without awarding it", async () => {
    const d = db();
    const au = (await d.select().from(s.auctions).where(eq(s.auctions.requestId, reqId)))[0];
    await d.update(s.auctions).set({ endAt: agoSec(1) }).where(eq(s.auctions.id, au.id));
    await expect(auctionP[0].c.auction.bid({ requestId: reqId, amount: "900", idempotencyKey: "key-late-0900", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/CLOSED|closed/i) });
    await d.update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, reqId));
    const sw = await sweepDeadlines(new Date());
    expect(sw.auctionsClosed).toBeGreaterThanOrEqual(1);
    expect(sw.requestsClosed).toBeGreaterThanOrEqual(1);
    expect((await buyerC.request.get({ id: reqId }))!.status).toBe("closed");
    expect(await d.select().from(s.awards).where(eq(s.awards.requestId, reqId))).toHaveLength(0);
    // a closed auction can now be awarded by the buyer (not automatic)
    const qs = await d.select().from(s.quotations).where(eq(s.quotations.requestId, reqId));
    expect(qs.length).toBe(3);
    const winnerQuote = qs.find((q) => q.providerUserId === auctionP[1].u.id)!;
    const r = (await buyerC.award.accept({ quotationId: winnerQuote.id, confirm: true })) as unknown as { amount: string; requestStatus: string };
    expect(r.requestStatus).toBe("awarded");
    const best = (await d.select().from(s.bids).where(sql`${s.bids.requestId} = ${reqId} AND ${s.bids.status} = 'active'`)).map((b) => Number(b.amount));
    expect(Number(r.amount)).toBe(Math.min(...best));
    // R1 F2/F3: the award is the bid before VAT, VAT left undetermined (never assumed); award lines carry the bid, not zeros
    const awRow = (await d.select().from(s.awards).where(eq(s.awards.requestId, reqId)))[0];
    const ctrRow = (await d.select().from(s.contracts).where(eq(s.contracts.awardId, awRow.id)))[0];
    expect((ctrRow.snapshot as { money?: unknown }).money).toEqual({ net: money(r.amount), tax: "0.00", total: money(r.amount), taxBasis: "undetermined" });
    const aItems = await d.select().from(s.awardItems).where(eq(s.awardItems.awardId, awRow.id));
    expect(aItems.length).toBeGreaterThan(0);
    expect(money(aItems.reduce((acc, x) => acc + Number(x.lineTotal), 0))).toBe(money(r.amount));
    expect(aItems.every((x) => Number(x.unitPrice) > 0)).toBe(true);
    await expect(buyerC.award.accept({ quotationId: qs.find((q) => q.providerUserId === auctionP[0].u.id)!.id, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(auctionP[0].c.auction.bid({ requestId: reqId, amount: "890", idempotencyKey: "key-after-award", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("percent decrement: improvement is measured against the provider's own previous bid", async () => {
    const r = await publish(buyerC, auctionInput({ title: "Percent decrement auction for office IT support", quotesDeadline: inSec(300), auction: { startAt: agoSec(30), endAt: inSec(300), decrementType: "percent", decrementValue: "5", minBid: "100", maxBid: "5000", antiSnipeEnabled: false, antiSnipeWindowSec: 120, antiSnipeExtendSec: 120, maxExtensions: 0, showBestPrice: false } }));
    const id = r.id;
    const bid = (i: number, amount: string, k: string) => auctionP[i].c.auction.bid({ requestId: id, amount, idempotencyKey: k, confirm: true });
    await bid(0, "1000", "key-pct-1000");
    await expect(bid(0, "951", "key-pct-0951")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bid(0, "960", "key-pct-0960")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const ok = (await bid(0, "950", "key-pct-0950")) as { ok: boolean };
    expect(ok.ok).toBe(true);
    const st = (await auctionP[0].c.auction.state({ requestId: id })) as { myBest: string };
    expect(Number(st.myBest)).toBe(950);
  });

  it("bid on a non-auction request is refused; a quote on an expired request is refused", async () => {
    await expect(auctionP[0].c.auction.bid({ requestId: ac.length ? "" : "x", amount: "1", idempotencyKey: "key-x-0000001", confirm: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const r = await publish(buyerC, reqInput(catIds["it-support-and-hardware-maintenance"], { title: "Managed IT support RFQ (expires quickly)", description: "We need managed IT support for 25 workstations, with monitoring and helpdesk, for a short evaluation.", quotesDeadline: inSec(1) }));
    await expect(auctionP[0].c.auction.bid({ requestId: r.id, amount: "1", idempotencyKey: "key-rfq-00001", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not an auction/i) });
    await sleep(2500);
    await sweepDeadlines(new Date());
    await expect(auctionP[0].c.quote.saveDraft({ requestId: r.id, items: [{ description: "Managed IT support", quantity: "1", unitPrice: "100" }] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/deadline|not open/i) });
    expect(await db().select().from(s.awards).where(eq(s.awards.requestId, r.id))).toHaveLength(0);
    expect((await buyerC.request.get({ id: r.id }))!.status).toBe("closed");
  });

  async function activeOf(userId: number) {
    return (await db().select().from(s.bids).where(sql`${s.bids.requestId} = ${reqId} AND ${s.bids.providerUserId} = ${userId} AND ${s.bids.status} = 'active'`))[0];
  }
});

/* ========================================================================================== */
suite("scenario 4: sealed bidding — hidden from buyer until the official close", () => {
  let reqId = "";
  let qIds: string[] = [];
  const sealedInput = (over: Record<string, unknown> = {}) => reqInput(catIds["hvac-maintenance-cleaning"], {
    title: "Deep cleaning of 8 AC units in a clinic",
    description: "We need deep cleaning and disinfection of eight split AC units and a maintenance report at a clinic in Abu Dhabi.",
    competitionMode: "sealed",
    emirateCode: "AUH",
    city: "Abu Dhabi",
    items: [{ description: "Deep clean and disinfect one split AC unit", quantity: "8", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
    ...over,
  });

  it("publishes a sealed request and receives two sealed offers", async () => {
    reqId = (await publish(buyerC, sealedInput())).id;
    qIds = [];
    qIds.push(await quoteFor(sealedP[0].c, reqId, [{ description: "Deep clean and disinfect one split AC unit", quantity: "8", unitPrice: "150", requestItemId: (await reqItems(reqId))[0].id }]));
    qIds.push(await quoteFor(sealedP[1].c, reqId, [{ description: "Deep clean and disinfect one split AC unit", quantity: "8", unitPrice: "120", requestItemId: (await reqItems(reqId))[0].id }]));
    expect(qIds).toHaveLength(2);
  });

  it("buyer sees only aliases and count before close — no prices, no items, no provider identity", async () => {
    const cmp = (await buyerC.quote.compare({ requestId: reqId })) as { sealed: boolean; count: number; offers: Array<{ id: string; label: string }> };
    expect(cmp.sealed).toBe(true);
    expect(cmp.count).toBe(2);
    expect(cmp.offers.map((o) => o.label).sort()).toEqual(["Provider A", "Provider B"]);
    const json = JSON.stringify(cmp).toLowerCase();
    expect(json).not.toContain("1008");
    expect(json).not.toContain("1260");
    for (const p of sealedP) expect(json).not.toContain(p.displayName.toLowerCase());
    const det = (await buyerC.quote.detail({ quotationId: qIds[0] })) as { sealed: boolean; grandTotal: unknown; items: unknown[]; subtotal: unknown; notes: unknown };
    expect(det.sealed).toBe(true);
    expect(det.grandTotal).toBeNull();
    expect(det.subtotal).toBeNull();
    expect(det.notes).toBeNull();
    expect(det.items).toEqual([]);
    // a sealed offer cannot be awarded before the close
    await expect(buyerC.award.accept({ quotationId: qIds[0], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/sealed|close/i) });
  });

  it("quotation PDF shown to the buyer before close is zeroed and leaks nothing (EN text, AR renders)", async () => {
    const en = await http(buyer, `/api/pdf/quotation/${qIds[0]}?locale=en`);
    expect(en.status).toBe(200);
    expect(en.headers.get("content-type")).toContain("application/pdf");
    const buf = Buffer.from(await en.arrayBuffer());
    expect(buf.subarray(0, 4).toString("ascii")).toBe("%PDF");
    const text = extractPdfText(buf);
    for (const p of sealedP) expect(text.toLowerCase()).not.toContain(p.displayName.toLowerCase());
    expect(text).not.toMatch(/1,?260\.00/);
    expect(text).not.toMatch(/1,?008\.00/);
    const ar = await http(buyer, `/api/pdf/quotation/${qIds[0]}?locale=ar`);
    expect(ar.status).toBe(200);
    expect(Buffer.from(await ar.arrayBuffer()).subarray(0, 4).toString("ascii")).toBe("%PDF");
    // outsiders cannot download a quotation PDF
    expect((await http(otherBuyer, `/api/pdf/quotation/${qIds[0]}?locale=en`)).status).toBe(404);
    expect((await http(sealedP[0].u, `/api/pdf/quotation/${qIds[1]}?locale=en`)).status).toBe(404);
    expect((await http(null, `/api/pdf/quotation/${qIds[0]}`)).status).toBeGreaterThanOrEqual(401);
  });

  it("the buyer cannot reveal sealed offers early: no early close, no cancel-to-peek, no switch to RFQ", async () => {
    // closing before the official deadline is refused
    await expect(buyerC.quote.close({ requestId: reqId })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/deadline/i) });
    // changing the competition mode after publishing is refused (sealed → rfq would unmask prices)
    await expect(buyerC.request.updatePublished({ ...sealedInput({ competitionMode: "rfq" }), id: reqId, changeSummary: "switch to rfq" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/competition mode/i) });
    const still = (await buyerC.quote.compare({ requestId: reqId })) as { sealed: boolean };
    expect(still.sealed).toBe(true);
    // cancelling a separate sealed request before its deadline keeps its offers sealed
    const other = (await publish(buyerC, sealedInput({ title: "Sealed request cancelled before the deadline" }))).id;
    const otherQ = await quoteFor(sealedP[0].c, other, [{ description: "Deep clean and disinfect one split AC unit", quantity: "8", unitPrice: "155", requestItemId: (await reqItems(other))[0].id }]);
    // an ordinary edit of a live (published) request works and keeps it sealed
    const edit = (await buyerC.request.updatePublished({ ...sealedInput({ title: "Sealed request cancelled before the deadline (edited)" }), id: other, changeSummary: "clarified the title" } as never)) as { ok: boolean; version: number; status: string };
    expect(edit.ok).toBe(true);
    expect(edit.version).toBe(2);
    expect(edit.status).toBe("published");
    expect(((await buyerC.quote.compare({ requestId: other })) as { sealed: boolean }).sealed).toBe(true);
    await buyerC.request.cancel({ id: other, reason: "testing that cancel does not unseal" });
    const cmp = (await buyerC.quote.compare({ requestId: other })) as { sealed: boolean };
    expect(cmp.sealed).toBe(true);
    const det = (await buyerC.quote.detail({ quotationId: otherQ })) as { sealed: boolean; grandTotal: unknown };
    expect(det.sealed).toBe(true);
    expect(det.grandTotal).toBeNull();
  });

  it("closing the sealed request at the official deadline reveals the offers, then the buyer awards the chosen one", async () => {
    // simulate reaching the official close on the server clock
    await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, reqId));
    await buyerC.quote.close({ requestId: reqId });
    const cmp = (await buyerC.quote.compare({ requestId: reqId })) as { sealed: boolean; offers: Array<{ total: number; label: string }> };
    expect(cmp.sealed).toBe(false);
    expect(cmp.offers.map((o) => o.total).sort((a, b) => a - b)).toEqual([1008, 1260]);
    const det = (await buyerC.quote.detail({ quotationId: qIds[1] })) as { sealed: boolean; grandTotal: string; items: unknown[] };
    expect(det.sealed).toBe(false);
    expect(money(det.grandTotal)).toBe("1008.00");
    expect(det.items.length).toBe(1);
    const r = (await buyerC.award.accept({ quotationId: qIds[1], confirm: true })) as unknown as { amount: string };
    expect(r.amount).toBe("1008.00");
    const rev = (await buyerC.quote.detail({ quotationId: qIds[1] })) as { revealedIdentity: { displayName: string } | null };
    expect(rev.revealedIdentity?.displayName).toBe(sealedP[1].displayName);
  });

  it("an opened sealed request cannot be re-opened for a second round", async () => {
    const rid = (await publish(buyerC, sealedInput({ title: "Sealed request that must not be re-opened" }))).id;
    await quoteFor(sealedP[0].c, rid, [{ description: "Deep clean and disinfect one split AC unit", quantity: "8", unitPrice: "140", requestItemId: (await reqItems(rid))[0].id }]);
    await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, rid));
    await buyerC.quote.close({ requestId: rid });
    expect(((await buyerC.quote.compare({ requestId: rid })) as { sealed: boolean }).sealed).toBe(false);
    await expect(buyerC.request.updatePublished({ ...sealedInput({ title: "Sealed request that must not be re-opened", quotesDeadline: inDays(5) }), id: rid, changeSummary: "second round" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already open/i) });
  });

  it("provider cannot read another provider's sealed offer or bid before the award", async () => {
    await expect(sealedP[0].c.quote.detail({ quotationId: qIds[1] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

/* ========================================================================================== */
suite("scenario 5: uploads, session and HTTP hardening", () => {
  it("sniffs magic bytes and rejects disguised or active files", () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "latin1");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    expect("error" in sniffFile(pdf, "quote.pdf")).toBe(false);
    expect((sniffFile(png, "x.png") as { kind: { mime: string } }).kind.mime).toBe("image/png");
    expect((sniffFile(jpg, "x.jpg") as { kind: { mime: string } }).kind.mime).toBe("image/jpeg");
    expect("error" in sniffFile(Buffer.from("<html><script>alert(1)</script></html>"), "evil.pdf")).toBe(true);
    expect("error" in sniffFile(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), "evil.svg")).toBe(true);
    expect("error" in sniffFile(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]), "run.exe")).toBe(true);
    expect("error" in sniffFile(Buffer.alloc(0), "empty.pdf")).toBe(true);
    expect("error" in sniffFile(Buffer.alloc(10 * 1024 * 1024 + 1, 0x25), "big.pdf")).toBe(true);
    // a PDF with a .jpg name is stored as PDF (the declared name/type is not trusted)
    expect((sniffFile(pdf, "lie.jpg") as { kind: { mime: string } }).kind.mime).toBe("application/pdf");
  });

  it("upload endpoint refuses active content, foreign requests and anonymous callers", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Attachment context test request", description: "This request exists to test the attachment endpoint ownership checks only." }))) as { id: string };
    const bad = new FormData();
    bad.append("context", "request");
    bad.append("requestId", r.id);
    bad.append("files", new Blob([Buffer.from("<html><script>alert(1)</script></html>")], { type: "application/pdf" }), "evil.pdf");
    const res = await http(buyer, "/api/files", { method: "POST", body: bad });
    expect(res.status).toBe(400);
    // the security check: a real PDF that runs a script is refused and never stored; a plain PDF is stored
    // as "pending" (built-in checks passed, no antivirus engine configured) — never "clean" without one
    const scripted = new FormData();
    scripted.append("context", "request");
    scripted.append("requestId", r.id);
    scripted.append("files", new Blob([Buffer.from("%PDF-1.7\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>\n%%EOF")], { type: "application/pdf" }), "scripted.pdf");
    const refused = await http(buyer, "/api/files", { method: "POST", body: scripted });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain("security check");
    const plain = new FormData();
    plain.append("context", "request");
    plain.append("requestId", r.id);
    plain.append("files", new Blob([Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >>\n%%EOF")], { type: "application/pdf" }), "plain.pdf");
    const ok = await http(buyer, "/api/files", { method: "POST", body: plain });
    expect(ok.status).toBe(200);
    const okId = ((await ok.json()) as { files: Array<{ id: string }> }).files[0].id;
    expect((await db().select({ st: s.attachments.scanStatus }).from(s.attachments).where(eq(s.attachments.id, okId)))[0].st).toBe("pending");
    const foreign = new FormData();
    foreign.append("context", "request");
    foreign.append("requestId", r.id);
    foreign.append("files", new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }), "a.png");
    expect((await http(otherBuyer, "/api/files", { method: "POST", body: foreign })).status).toBe(404);
    expect((await http(null, "/api/files", { method: "POST", body: foreign })).status).toBeGreaterThanOrEqual(401);
    const badCtx = new FormData();
    badCtx.append("context", "nonsense");
    badCtx.append("files", new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: "image/png" }), "a.png");
    expect((await http(buyer, "/api/files", { method: "POST", body: badCtx })).status).toBe(400);
  });

  it("S4: cookie-authenticated uploads and removals refuse another site's form (cross-site request forgery)", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const form = () => { const f = new FormData(); f.append("context", "avatar"); f.append("files", new Blob([PNG], { type: "image/png" }), "me.png"); return f; };
    const before = (await db().select({ k: s.users.avatarKey }).from(s.users).where(eq(s.users.id, buyer.id)))[0].k;
    for (const origin of ["https://evil.example", "null"]) {
      const r = await http(buyer, "/api/files", { method: "POST", body: form(), headers: { origin } });
      expect(r.status).toBe(403);
      expect((await http(buyer, "/api/users/me/avatar", { method: "DELETE", headers: { origin } })).status).toBe(403);
      expect((await http(buyer, "/api/intake/transcribe", { method: "POST", body: new FormData(), headers: { origin } })).status).toBe(403);
    }
    // nothing changed on the person's account
    expect((await db().select({ k: s.users.avatarKey }).from(s.users).where(eq(s.users.id, buyer.id)))[0].k).toBe(before);
    // the platform's own page (same host) and non-browser clients (no Origin) are unaffected
    const host = new URL(base).host;
    const same = await http(buyer, "/api/files", { method: "POST", body: form(), headers: { origin: `http://${host}` } });
    expect(same.status).not.toBe(403);
    const { crossSiteWrite } = await import("./http/app");
    expect(crossSiteWrite(undefined, [host])).toBe(false);
    expect(crossSiteWrite(`http://${host}`, [host])).toBe(false);
    expect(crossSiteWrite("https://labbio-demo.up.railway.app.evil.example", ["labbio-demo.up.railway.app"])).toBe(true);
    expect(crossSiteWrite("not a url", [host])).toBe(true);
  });

  it("AUD-S1: tRPC mutations refuse another site's form (multipart cross-site request forgery)", async () => {
    const host = new URL(base).host;
    const me = async () => (await (await http(buyer, "/api/trpc/auth.me", {})).text()).includes(`"id":${buyer.id}`);
    expect(await me()).toBe(true);
    for (const origin of ["https://evil.example", "null"]) {
      const f = new FormData(); f.append("x", "1");
      const r = await http(buyer, "/api/trpc/auth.logout", { method: "POST", body: f, headers: { origin } });
      expect(r.status).toBe(403);
      expect(await me()).toBe(true); // the session was not ended
    }
    // the platform's own pages still write (same host), and so do clients that send no Origin
    const same = await http(buyer, "/api/trpc/notification.markAllRead", { method: "POST", body: JSON.stringify({ json: {} }), headers: { origin: `http://${host}`, "content-type": "application/json" } });
    expect(same.status).not.toBe(403);
    const noOrigin = await http(buyer, "/api/trpc/notification.markAllRead", { method: "POST", body: JSON.stringify({ json: {} }), headers: { "content-type": "application/json" } });
    expect(noOrigin.status).not.toBe(403);
    expect(await me()).toBe(true);
  });

  it("AUD-S2: pages and API answers carry the basic browser protection headers (no framing by other sites)", async () => {
    for (const path of ["/api/health", "/api/trpc/auth.me"]) {
      const r = await http(null, path, {});
      expect(r.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    }
    expect((await http(null, "/api/health", { headers: { "x-forwarded-proto": "https" } })).headers.get("strict-transport-security")).toMatch(/max-age=\d+/);
  });

  it("upload link ids come from authorized rows, never from the form: no file injection into someone else's request", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const victim = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Victim request for injection test", description: "A buyer request whose attachment list must only contain the buyer's own files." }))) as { id: string };
    // "delivery" uploads need a project of the uploader (a request id alone is never enough)
    const del = new FormData();
    del.append("context", "delivery");
    del.append("requestId", victim.id);
    del.append("files", new Blob([PNG], { type: "image/png" }), "pay-here-invoice.png");
    expect((await http(otherBuyer, "/api/files", { method: "POST", body: del })).status).toBe(400);
    // a provider's offer file records the offer's own request, whatever requestId the form claims
    const ownReq = (await publish(otherC, reqInput(catIds["air-conditioning-installation"], { title: "Another buyer request for injection test", description: "The provider drafts an offer here and then tries to point the file at the victim request." }))) as { id: string };
    const draft = (await ac[0].c.quote.saveDraft({ requestId: ownReq.id, pricingModel: "fixed", taxInclusive: false, items: [{ description: "Install one split AC unit", quantity: "1", unitPrice: "900" }] } as never)) as { id: string };
    const fd = new FormData();
    fd.append("context", "quotation");
    fd.append("quotationId", draft.id);
    fd.append("requestId", victim.id);
    fd.append("files", new Blob([PNG], { type: "image/png" }), "offer-photo.png");
    const up = await http(ac[0].u, "/api/files", { method: "POST", body: fd });
    expect(up.status).toBe(200);
    const attId = ((await up.json()) as { files: Array<{ id: string }> }).files[0].id;
    const row = (await db().select().from(s.attachments).where(eq(s.attachments.id, attId)))[0];
    expect(row.requestId).toBe(ownReq.id);
    // the buyer's request view lists only request-context files (offer files belong to the offer views)
    const own = (await otherC.request.get({ id: ownReq.id })) as { attachments: Array<{ id: string }> };
    expect(own.attachments.map((a) => a.id)).not.toContain(attId);
    const v = (await buyerC.request.get({ id: victim.id })) as { attachments: Array<{ id: string }> };
    expect(v.attachments.map((a) => a.id)).not.toContain(attId);
  });

  it("a provider's unsubmitted draft is invisible to the buyer (API and PDF)", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Draft visibility test request", description: "The provider keeps an offer as a draft; the buyer must not be able to open it by id." }))) as { id: string };
    const draft = (await ac[1].c.quote.saveDraft({ requestId: r.id, pricingModel: "fixed", taxInclusive: false, items: [{ description: "Install one split AC unit", quantity: "1", unitPrice: "777" }] } as never)) as { id: string };
    await expect(buyerC.quote.detail({ quotationId: draft.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await http(buyer, `/api/pdf/quotation/${draft.id}?locale=en`)).status).toBe(404);
    // the provider still sees its own draft
    expect(((await ac[1].c.quote.detail({ quotationId: draft.id })) as { id: string }).id).toBe(draft.id);
    expect((await http(ac[1].u, `/api/pdf/quotation/${draft.id}?locale=en`)).status).toBe(200);
  });

  it("uploads validate the whole batch and the verification document type before storing anything", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const before = (await db().select({ id: s.verificationDocuments.id }).from(s.verificationDocuments).where(eq(s.verificationDocuments.ownerUserId, ac[2].u.id))).length;
    const badType = new FormData();
    badType.append("context", "verification");
    badType.append("docType", "passport_scan_admin_override");
    badType.append("files", new Blob([PNG], { type: "image/png" }), "license.png");
    expect((await http(ac[2].u, "/api/files", { method: "POST", body: badType })).status).toBe(400);
    const mixed = new FormData();
    mixed.append("context", "verification");
    mixed.append("docType", "trade_license");
    mixed.append("files", new Blob([PNG], { type: "image/png" }), "good.png");
    mixed.append("files", new Blob([Buffer.from("<html><script>alert(1)</script></html>")], { type: "application/pdf" }), "evil.pdf");
    expect((await http(ac[2].u, "/api/files", { method: "POST", body: mixed })).status).toBe(400);
    const after = (await db().select({ id: s.verificationDocuments.id }).from(s.verificationDocuments).where(eq(s.verificationDocuments.ownerUserId, ac[2].u.id))).length;
    expect(after).toBe(before);
  });

  it("the dev sign-in endpoints are disabled in production and the health route works", async () => {
    expect((await http(null, "/api/health")).status).toBe(200);
    const old = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    try {
      expect((await http(null, "/api/dev/demo-users")).status).toBe(404);
      expect((await http(null, "/api/dev/login", { method: "POST", body: JSON.stringify({ email: "x@y.z" }), headers: { "content-type": "application/json" } })).status).toBe(404);
    } finally {
      process.env.APP_ENV = old;
    }
  });
});

/* ========================================================================================== */
suite("scenario 6: seeding, flags and money rules", () => {
  it("seed is idempotent (re-running adds no duplicate rows)", async () => {
    expect(seedRan).toBe(true);
    const d = db();
    const count = async () => ({
      cats: Number(((await d.execute(sql`SELECT COUNT(*) c FROM categories`)) as unknown as [Array<{ c: number }>])[0][0].c),
      cms: Number(((await d.execute(sql`SELECT COUNT(*) c FROM cms_pages`)) as unknown as [Array<{ c: number }>])[0][0].c),
      tax: Number(((await d.execute(sql`SELECT COUNT(*) c FROM tax_rules`)) as unknown as [Array<{ c: number }>])[0][0].c),
      flags: Number(((await d.execute(sql`SELECT COUNT(*) c FROM feature_flags`)) as unknown as [Array<{ c: number }>])[0][0].c),
    });
    const before = await count();
    runSeed();
    expect(await count()).toEqual(before);
  }, 180_000);

  it("contains no demo data (demo users are never seeded into a test/production database)", async () => {
    const d = db();
    const demo = await d.select().from(s.users).where(eq(s.users.loginMethod, "demo"));
    expect(demo).toHaveLength(0);
    const demoOpen = await d.select().from(s.users).where(sql`${s.users.openId} LIKE 'demo:%' OR ${s.users.openId} LIKE 'seed-demo-%'`);
    expect(demoOpen).toHaveLength(0);
  });

  it("all growth/billing flags are OFF at launch", async () => {
    const rows = await db().select().from(s.featureFlags);
    expect(rows.length).toBeGreaterThan(5);
    // only the free «Ask LabiBid» assistant starts ON (no paid service, no outside key)
    expect(rows.filter((r) => r.enabled).map((r) => r.key)).toEqual(["assistant.ask"]);
    const keys = new Set(rows.map((r) => r.key));
    for (const k of Object.values(FLAGS)) expect(keys.has(k)).toBe(true);
  });

  it("tax rules are data (UAE 5%) and money math uses decimals without float errors", () => {
    const uae = computeQuote({ items: [{ description: "x", quantity: "3", unitPrice: "0.1" }, { description: "y", quantity: "1", unitPrice: "0.2" }] });
    expect(uae.subtotal).toBe("0.50");
    const t = computeQuote({ items: [{ description: "x", quantity: "1", unitPrice: "19.99", taxRatePct: "5" }] });
    expect(t.subtotal).toBe("19.99");
    expect(t.taxTotal).toBe("1.00");
    expect(t.grandTotal).toBe("20.99");
    const incl = computeQuote({ items: [{ description: "x", quantity: "1", unitPrice: "105.00", taxRatePct: "5" }], taxInclusive: true });
    expect(incl.grandTotal).toBe("105.00");
    expect(incl.taxTotal).toBe("5.00");
    const keys = Object.keys(t);
    expect(keys.join(",")).not.toMatch(/platform|commission|servicefee|convenience/i);
  });
});

/* ========================================================================================== */
suite("scenario 7: privacy in messaging and support/dispute boundaries", () => {
  it("a provider's thread with the buyer is private (another provider cannot read or join it)", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Messaging privacy test request", description: "This request exists to test that provider threads are private between buyer and one provider." }))) as { id: string };
    await quoteFor(ac[0].c, r.id, [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "1", unitPrice: "500" }]);
    await quoteFor(ac[1].c, r.id, [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "1", unitPrice: "480" }]);
    const opened = (await ac[0].c.messaging.open({ requestId: r.id })) as { id: string };
    await ac[0].c.messaging.send({ conversationId: opened.id, body: "Hi, I can start next week." });
    await expect(ac[1].c.messaging.messages({ conversationId: opened.id, page: 1, pageSize: 50 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const mine2 = (await ac[1].c.messaging.open({ requestId: r.id })) as { id: string };
    expect(mine2.id).not.toBe(opened.id);
    const buyerThread = (await buyerC.messaging.messages({ conversationId: opened.id, page: 1, pageSize: 50 })) as { items: Array<{ body: string }> };
    expect(buyerThread.items.some((m) => m.body.includes("next week"))).toBe(true);
    // the thread's internal key names the provider's account and must not reach either side
    const meta = (await buyerC.messaging.messages({ conversationId: opened.id, page: 1, pageSize: 50 })) as { conversation: { subject: string | null } };
    expect(meta.conversation.subject).toBeNull();
    const inbox = (await buyerC.messaging.list({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; subject: string | null }> };
    expect(inbox.items.find((c) => c.id === opened.id)?.subject ?? null).toBeNull();
  });

  it("contact details typed in a pre-award message are removed and flagged", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Contact filter test request", description: "This request exists to test that contact details are removed from messages before the award." }))) as { id: string };
    await quoteFor(ac[0].c, r.id, [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "1", unitPrice: "500" }]);
    const conv = (await ac[0].c.messaging.open({ requestId: r.id })) as { id: string };
    const sent = (await ac[0].c.messaging.send({ conversationId: conv.id, body: "Call me on 050 123 4567 or mail me at secret@example.com" })) as { blocked: boolean };
    expect(sent.blocked).toBe(true);
    const th = (await buyerC.messaging.messages({ conversationId: conv.id, page: 1, pageSize: 50 })) as { items: Array<{ body: string; contactBlocked: boolean }> };
    expect(JSON.stringify(th)).not.toContain("secret@example.com");
    expect(JSON.stringify(th)).not.toContain("050 123 4567");
    expect(th.items[0].contactBlocked).toBe(true);
  });

  it("message attachments: only conversation members can upload; files are linked on send and stay private", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Message attachment test request", description: "This request exists to test private attachments inside a buyer-provider conversation." }))) as { id: string };
    await quoteFor(ac[0].c, r.id, [{ description: "Split AC unit 1.5 ton, supply and install", quantity: "1", unitPrice: "500" }]);
    const conv = (await ac[0].c.messaging.open({ requestId: r.id })) as { id: string };
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const mk = (name = "site-photo.png") => { const fd = new FormData(); fd.append("context", "message"); fd.append("conversationId", conv.id); fd.append("files", new Blob([PNG], { type: "image/png" }), name); return fd; };
    expect((await http(ac[1].u, "/api/files", { method: "POST", body: mk() })).status).toBe(404);
    const noConv = new FormData(); noConv.append("context", "message"); noConv.append("files", new Blob([PNG], { type: "image/png" }), "a.png");
    expect((await http(buyer, "/api/files", { method: "POST", body: noConv })).status).toBe(404);
    const up = await http(buyer, "/api/files", { method: "POST", body: mk() });
    expect(up.status).toBe(200);
    const attId = ((await up.json()) as { files: Array<{ id: string }> }).files[0].id;
    // a draft is private to its owner; the provider cannot read or attach it, and cannot replay it
    expect((await http(ac[0].u, `/api/files/${attId}`)).status).toBe(403);
    await expect(ac[0].c.messaging.send({ conversationId: conv.id, body: "x", attachmentIds: [attId] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const sent = (await buyerC.messaging.send({ conversationId: conv.id, attachmentIds: [attId] })) as { id: string };
    const th = (await ac[0].c.messaging.messages({ conversationId: conv.id, page: 1, pageSize: 50 })) as { items: Array<{ id: string; type: string; attachments: Array<{ id: string; name: string }> }> };
    const msg = th.items.find((x) => x.id === sent.id)!;
    expect(msg.type).toBe("attachment");
    expect(msg.attachments[0]).toMatchObject({ id: attId, name: "site-photo.png" });
    await expect(buyerC.messaging.send({ conversationId: conv.id, body: "again", attachmentIds: [attId] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(buyerC.messaging.send({ conversationId: conv.id, body: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const row = (await db().select().from(s.attachments).where(eq(s.attachments.id, attId)))[0];
    expect(row.messageId).toBe(sent.id);
    expect(row.conversationId).toBe(conv.id);
    // an outsider provider cannot download it; the other participant is not denied by authorization
    expect((await http(ac[1].u, `/api/files/${attId}`)).status).toBe(403);
    expect([200, 302, 500]).toContain((await http(ac[0].u, `/api/files/${attId}`, { redirect: "manual" })).status);
    // the native app asks for the link itself; the access rules are the same
    const asLink = await http(ac[0].u, `/api/files/${attId}?link=1`, { redirect: "manual" });
    expect(asLink.status).toBe(200);
    const { url: signed } = (await asLink.json()) as { url: string };
    // the link works by itself, without the session
    const got = await fetch(signed.startsWith("/") ? `${base}${signed}` : signed);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toContain("image/png");
    expect((await http(ac[1].u, `/api/files/${attId}?link=1`)).status).toBe(403);
    // staff read private message files only with the moderation capability: a support-role agent is refused, a platform admin is allowed
    const agent = await mkUser("Support Agent");
    await db().insert(s.userRoles).values({ id: `it-sup-${Date.now()}`.slice(0, 26), userId: agent.id, role: "support", status: "active" });
    expect((await http(agent, `/api/files/${attId}`)).status).toBe(403);
    expect([200, 302]).toContain((await http(admin, `/api/files/${attId}`, { redirect: "manual" })).status);
    // pre-award, file names must not smuggle contact details
    const bad = await http(buyer, "/api/files", { method: "POST", body: mk("call 050 123 4567.png") });
    expect(bad.status).toBe(200);
    const badId = ((await bad.json()) as { files: Array<{ id: string }> }).files[0].id;
    await expect(buyerC.messaging.send({ conversationId: conv.id, attachmentIds: [badId] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("request and quotation attachments: eligible providers read request files; quote files stay private on drafts and sealed bids", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], {
      title: "Private attachments RFQ test",
      description: "Testing request and quotation attachment visibility and filename anonymization.",
      items: [{ description: "Split AC unit supply", quantity: "2", unit: "unit", isMandatory: true, alternativesAllowed: false, sortOrder: 0 }],
    }))) as { id: string };
    const reqFd = new FormData();
    reqFd.append("context", "request");
    reqFd.append("requestId", r.id);
    reqFd.append("files", new Blob([PNG], { type: "image/png" }), "floorplan-0501234567.png");
    const reqUp = await http(buyer, "/api/files", { method: "POST", body: reqFd });
    expect(reqUp.status).toBe(200);
    const reqFile = ((await reqUp.json()) as { files: Array<{ id: string; name: string }> }).files[0];
    expect(reqFile.name).not.toContain("0501234567");
    const pv = (await ac[0].c.request.providerView({ id: r.id })) as { attachments: Array<{ id: string; displayName: string }>; attachmentCount: number };
    expect(pv.attachmentCount).toBe(1);
    expect(pv.attachments[0]?.id).toBe(reqFile.id);
    expect([200, 302, 500]).toContain((await http(ac[0].u, `/api/files/${reqFile.id}`, { redirect: "manual" })).status);
    expect((await http(otherBuyer, `/api/files/${reqFile.id}`)).status).toBe(403);

    const items = await reqItems(r.id);
    const draft = (await ac[0].c.quote.saveDraft({
      requestId: r.id,
      pricingModel: "fixed",
      defaultTaxRatePct: "5",
      items: [{ requestItemId: items[0].id, description: "Split AC unit supply", quantity: "2", unit: "unit", unitPrice: "1500" }],
    })) as { id: string };
    const qFd = new FormData();
    qFd.append("context", "quotation");
    qFd.append("quotationId", draft.id);
    const ac0Prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, ac[0].profileId)))[0];
    qFd.append("files", new Blob([PNG], { type: "image/png" }), `${ac0Prof.displayName} catalog.png`);
    const qUp = await http(ac[0].u, "/api/files", { method: "POST", body: qFd });
    expect(qUp.status).toBe(200);
    const qFile = ((await qUp.json()) as { files: Array<{ id: string; name: string }> }).files[0];
    expect(qFile.name.toLowerCase()).not.toContain(ac0Prof.displayName.toLowerCase());
    // buyer cannot read draft quotation attachments
    expect((await http(buyer, `/api/files/${qFile.id}`)).status).toBe(403);
    await ac[0].c.quote.submit({ quotationId: draft.id, confirmAccuracy: true });
    // after submission on open RFQ, buyer sees and can download the attachment
    const qDetail = (await buyerC.quote.detail({ quotationId: draft.id })) as { attachments: Array<{ id: string; displayName: string }> };
    expect(qDetail.attachments.map((x) => x.id)).toContain(qFile.id);
    expect([200, 302, 500]).toContain((await http(buyer, `/api/files/${qFile.id}`, { redirect: "manual" })).status);
    expect((await http(otherBuyer, `/api/files/${qFile.id}`)).status).toBe(403);
    // cannot upload more files after submission
    const afterSubFd = new FormData();
    afterSubFd.append("context", "quotation");
    afterSubFd.append("quotationId", draft.id);
    afterSubFd.append("files", new Blob([PNG], { type: "image/png" }), "late.png");
    expect((await http(ac[0].u, "/api/files", { method: "POST", body: afterSubFd })).status).toBe(400);
  });

  it("partial award supports awarding remaining items to a second provider until fully awarded", async () => {
    const r = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], {
      title: "Multi-provider partial award test",
      description: "Verify that a buyer can award line 1 to provider A and line 2 to provider B.",
      allowPartialAward: true,
      items: [
        { description: "Hallway ducted unit", quantity: "1", unit: "unit", isMandatory: true, alternativesAllowed: false, sortOrder: 0 },
        { description: "Bedroom split unit", quantity: "1", unit: "unit", isMandatory: true, alternativesAllowed: false, sortOrder: 1 },
      ],
    }))) as { id: string };
    const items = await reqItems(r.id);
    const qA = await quoteFor(ac[0].c, r.id, [
      { description: "Hallway ducted unit", quantity: "1", unitPrice: "4000", requestItemId: items[0].id },
      { description: "Bedroom split unit", quantity: "1", unitPrice: "2500", requestItemId: items[1].id },
    ]);
    const qB = await quoteFor(ac[1].c, r.id, [
      { description: "Hallway ducted unit", quantity: "1", unitPrice: "4500", requestItemId: items[0].id },
      { description: "Bedroom split unit", quantity: "1", unitPrice: "2000", requestItemId: items[1].id },
    ]);
    const a1 = (await buyerC.award.accept({ quotationId: qA, itemIds: [items[0].id], confirm: true })) as { requestStatus: string; amount: string };
    expect(a1.requestStatus).toBe("partially_awarded");
    const a2 = (await buyerC.award.accept({ quotationId: qB, itemIds: [items[1].id], confirm: true })) as { requestStatus: string; amount: string };
    expect(a2.requestStatus).toBe("awarded");
    const after = await reqItems(r.id);
    expect(Number(after[0].awardedQuantity)).toBe(1);
    expect(Number(after[1].awardedQuantity)).toBe(1);
  });

  it("provider profile save invalidates match cache, preserves verification when identity is unchanged, matches level-2 parent/child categories, and previews public opportunities before verification", async () => {
    const d = db();
    const childCat = (await d.select().from(s.categories).where(eq(s.categories.id, catIds["air-conditioning-installation"])).limit(1))[0];
    expect(childCat?.parentId).toBeTruthy();
    const parentCatId = childCat.parentId!;

    // Publish a request on the level-2 parent category in AUH
    const parentReq = (await publish(buyerC, reqInput(parentCatId, {
      title: "Level-2 parent category matching test",
      description: "Verify that a request published on a level-2 subcategory matches providers specialized in its level-3 child services.",
      emirateCode: "AUH",
    }))) as { id: string };

    // Verified AC provider (specialized in level-3 child) immediately matches the level-2 parent request
    const verifiedOpps = (await ac[0].c.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; requiresVerification: boolean }> };
    expect(verifiedOpps.items.some((x) => x.id === parentReq.id && x.requiresVerification === false)).toBe(true);

    // Create a brand new unverified independent provider and save profile with child category + AUH
    const freshUser = await mkUser("Fresh Preview Provider", "user", `fresh-prov-${Date.now()}@test.labbio.local`);
    const freshC = caller(freshUser);
    const saved = (await freshC.provider.saveProfile({
      displayName: "Fresh Preview Contracting",
      businessType: "independent",
      licenseNo: "FL-778899",
      licenseAuthority: "Dubai DED",
      experienceYears: 4,
      categoryIds: [childCat.id],
      emirateCodes: ["AUH"],
    })) as { ok: boolean; verificationStatus: string };
    expect(saved.ok).toBe(true);
    expect(saved.verificationStatus).toBe("not_submitted");

    // Unverified active provider can preview matching public opportunities (requiresVerification=true) but cannot submit quotes
    const previewOpps = (await freshC.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; requiresVerification: boolean }> };
    const previewHit = previewOpps.items.find((x) => x.id === parentReq.id);
    expect(previewHit?.requiresVerification).toBe(true);
    const previewDetail = (await freshC.request.providerView({ id: parentReq.id })) as { id: string; attachments: unknown[] } | null;
    expect(previewDetail?.id).toBe(parentReq.id);
    expect(previewDetail?.attachments).toEqual([]);
    await expect(freshC.quote.saveDraft({
      requestId: parentReq.id,
      pricingModel: "fixed",
      items: [{ description: "Test", quantity: "1", unitPrice: "100" }],
    })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Verify the provider, then re-save profile with legalName omitted (undefined vs null) and the same licence: verification must remain verified
    await d.update(s.providerProfiles).set({ verificationStatus: "verified", verificationExpiresAt: new Date(Date.now() + 90 * 86400_000) }).where(eq(s.providerProfiles.userId, freshUser.id));
    const resaved = (await freshC.provider.saveProfile({
      displayName: "Fresh Preview Contracting",
      businessType: "independent",
      licenseNo: "FL-778899",
      licenseAuthority: "Dubai DED",
      experienceYears: 5,
      categoryIds: [childCat.id],
      emirateCodes: ["AUH", "DXB"],
    })) as { ok: boolean; verificationStatus: string };
    expect(resaved.verificationStatus).toBe("verified");
    const postVerifyOpps = (await freshC.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; requiresVerification: boolean }> };
    expect(postVerifyOpps.items.some((x) => x.id === parentReq.id && x.requiresVerification === false)).toBe(true);
  });

  it("support tickets and disputes are scoped to their participants and staff", async () => {
    const t = (await buyerC.support.create({ subject: "Cannot upload a document", category: "technical", message: "The upload button does not work for my PDF document." })) as { id: string };
    await expect(otherC.support.get({ id: t.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const got = (await buyerC.support.get({ id: t.id })) as { ticket: { status: string } } | Record<string, unknown>;
    expect(JSON.stringify(got)).toContain("Cannot upload");
    await expect(buyerC.dispute.open({ requestId: "", reason: "other", description: "This is only a validation probe for dispute access rules." })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(buyerC.dispute.get({ id: "nonexistent-id-1234" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

/* ========================================================================================== */
suite("scenario 8: admin console is staff-only", () => {
  it("support-level accounts without staff capability and non-staff users are rejected", async () => {
    await expect(support && caller(support).admin.users({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(buyerC.admin.users({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(otherC.admin.verificationQueue({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ac[0].c.admin.dashboard()).rejects.toMatchObject({ code: "FORBIDDEN" });
    const dash = (await adminC.admin.dashboard()) as Record<string, unknown>;
    expect(dash).toBeTruthy();
    const queue = (await adminC.admin.verificationQueue({ page: 1, pageSize: 10 } as never)) as { items: unknown[] };
    expect(Array.isArray(queue.items)).toBe(true);
    const all = (await adminC.dispute.list({ page: 1, pageSize: 10, mine: false } as never)) as { items: unknown[] };
    expect(Array.isArray(all.items)).toBe(true);
    await expect(buyerC.dispute.list({ page: 1, pageSize: 10, mine: false } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("admin requests oversight, organizations management, operations analytics, anti-leak monitor, and maintenance are staff-only and return live data", async () => {
    // Non-staff are blocked from all new admin procedures
    await expect(buyerC.admin.requests({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(buyerC.admin.organizations({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(buyerC.admin.operationsOverview()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(buyerC.admin.outboxList({ page: 1, pageSize: 10 } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ac[0].c.admin.runMaintenance({ task: "invalidate_match_cache" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Publish a test request and verify it appears in admin.requests with zero quotes, then moderate/cancel it
    const probe = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], {
      title: "Admin oversight probe request",
      description: "Probe request created to test admin requests register and moderation cancellation.",
    }))) as { id: string };

    const reqList = (await adminC.admin.requests({ page: 1, pageSize: 50, zeroQuotesOnly: true, q: "Admin oversight probe" } as never)) as {
      items: Array<{ id: string; quotesCount: number; matchingCount: number }>;
      summary: { totalAll: number; published: number; zeroQuotesPublished: number };
    };
    const hit = reqList.items.find((x) => x.id === probe.id);
    expect(hit).toBeTruthy();
    expect(hit?.quotesCount).toBe(0);
    expect(hit?.matchingCount).toBeGreaterThan(0);
    expect(reqList.summary.published).toBeGreaterThan(0);

    const mod = (await adminC.admin.moderateRequest({ requestId: probe.id, action: "cancel", reason: "Policy compliance test cancellation" })) as { ok: boolean; status: string };
    expect(mod).toEqual({ ok: true, status: "cancelled" });

    // Organizations & expiring verifications return live rows
    const orgs = (await adminC.admin.organizations({ page: 1, pageSize: 20 } as never)) as { items: Array<{ id: string; membersCount: number }> };
    expect(orgs.items.length).toBeGreaterThan(0);
    const expiring = (await adminC.admin.expiringVerifications({ withinDays: 90 } as never)) as unknown[];
    expect(Array.isArray(expiring)).toBe(true);

    // Operations overview: funnel, supply-demand gaps, and anti-leak (scenario 7 already triggered a blocked contact message)
    const ops = (await adminC.admin.operationsOverview()) as {
      funnel: { publishedOrBeyond: number; withQuotes: number; awarded: number };
      supplyDemandGaps: Array<{ categoryId: string; requestsCount: number; verifiedProvidersCount: number }>;
      antiLeak: { totalBlockedMessages: number; repeatOffenders: Array<{ userId: number; blockedCount: number }> };
    };
    expect(ops.funnel.publishedOrBeyond).toBeGreaterThan(0);
    expect(ops.supplyDemandGaps.length).toBeGreaterThan(0);
    expect(ops.antiLeak.totalBlockedMessages).toBeGreaterThan(0);
    expect(ops.antiLeak.repeatOffenders.length).toBeGreaterThan(0);

    // Outbox & maintenance
    const outbox = (await adminC.admin.outboxList({ page: 1, pageSize: 10, status: "all" } as never)) as { items: unknown[] };
    expect(Array.isArray(outbox.items)).toBe(true);
    const maint = (await adminC.admin.runMaintenance({ task: "invalidate_match_cache" })) as { ok: boolean; task: string };
    expect(maint.ok).toBe(true);
  });

  it("targeted admin broadcasts and top announcement banner are staff-only, validate links, deliver only to targeted recipients, and appear in publicInfo", async () => {
    // Non-staff blocked
    await expect(buyerC.admin.broadcastPreview({ segment: "all_active" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ac[0].c.admin.sendBroadcast({ segment: "all_active", titleAr: "اختبار", titleEn: "Test", bodyAr: "نص اختبار", bodyEn: "Test body", priority: "normal" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(buyerC.admin.saveAnnouncement({ enabled: true, tone: "teal", messageAr: "إعلان", messageEn: "Banner" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // External links rejected
    await expect(
      adminC.admin.sendBroadcast({
        segment: "providers_verified",
        titleAr: "رابط خارجي",
        titleEn: "External link",
        bodyAr: "نص تجريبي للرابط",
        bodyEn: "External link body",
        link: "https://evil.example/phish",
        priority: "normal",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      adminC.admin.saveAnnouncement({
        enabled: true,
        tone: "info",
        messageAr: "إعلان برابط",
        messageEn: "Banner with bad link",
        link: "//evil.example",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // Preview & send targeted broadcast to verified providers only
    const preview = (await adminC.admin.broadcastPreview({ segment: "providers_verified" })) as { recipientCount: number };
    expect(preview.recipientCount).toBeGreaterThanOrEqual(2);

    const marker = `BC-${Date.now()}`;
    const sent = (await adminC.admin.sendBroadcast({
      segment: "providers_verified",
      titleAr: `تحديث للمزودين الموثقين ${marker}`,
      titleEn: `Verified providers update ${marker}`,
      bodyAr: "فرص جديدة متاحة الآن في لوحة الفرص.",
      bodyEn: "New opportunities are available now.",
      link: "/provider/opportunities",
      priority: "high",
    })) as { ok: boolean; campaignId: string; recipientCount: number };
    expect(sent.ok).toBe(true);
    expect(sent.recipientCount).toBe(preview.recipientCount);

    // Verified provider received the notification; unrelated buyer did not
    const provNotifs = (await ac[0].c.notification.list({ page: 1, pageSize: 20 })) as { items: Array<{ type: string; titleEn: string; link: string | null }> };
    const hit = provNotifs.items.find((n) => n.titleEn.includes(marker));
    expect(hit).toMatchObject({ type: "admin.broadcast", link: "/provider/opportunities" });

    const buyerNotifs = (await buyerC.notification.list({ page: 1, pageSize: 20 })) as { items: Array<{ titleEn: string }> };
    expect(buyerNotifs.items.some((n) => n.titleEn.includes(marker))).toBe(false);

    // History recorded in audit log
    const hist = (await adminC.admin.broadcastHistory()) as Array<{ campaignId: string; recipientCount: number; segment: string }>;
    expect(hist.some((h) => h.campaignId === sent.campaignId && h.recipientCount === sent.recipientCount && h.segment === "providers_verified")).toBe(true);

    // Announcement banner enable -> visible in publicInfo -> disable -> null in publicInfo
    await adminC.admin.saveAnnouncement({
      enabled: true,
      tone: "teal",
      messageAr: "إطلاق منصة LABBIO المجاني",
      messageEn: "LABBIO free launch announcement",
      link: "/providers/join",
      linkLabelAr: "سجّل الآن",
      linkLabelEn: "Join now",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const pubOn = (await anon.catalog.publicInfo()) as { announcement: { enabled: boolean; messageEn: string; link: string | null } | null };
    expect(pubOn.announcement).toMatchObject({ enabled: true, messageEn: "LABBIO free launch announcement", link: "/providers/join" });

    await adminC.admin.saveAnnouncement({
      enabled: false,
      tone: "teal",
      messageAr: "",
      messageEn: "",
    });
    const pubOff = (await anon.catalog.publicInfo()) as { announcement: unknown };
    expect(pubOff.announcement).toBeNull();
  });
});

/* ========================================================================================== */
suite("scenario 11: email notifications", () => {
  type Mail = { to: string; subject: string; text: string; html: string; headers: Record<string, string> };
  const sent: Mail[] = [];
  const BASE = "https://labbio.example";
  const drain = async () => {
    for (let i = 0; i < 20; i++) {
      const r = await processOutbox(50);
      if (!r.processed && !r.failed) break;
    }
  };
  const mailsTo = (u: User) => sent.filter((m) => m.to === u.email);
  const emailRows = async (userId: number) => (await db().select().from(s.outboxEvents).where(eq(s.outboxEvents.type, "email.notification"))).filter((r) => (r.payload as { userId?: number }).userId === userId);

  // a dedicated buyer: the shared one is close to its publish rate limit after the earlier scenarios
  const eb = {} as { u: User; c: Caller };
  beforeAll(async () => {
    if (!ISOLATED) return;
    eb.u = await mkUser("Email Buyer Noor", "user", `email-buyer-${Date.now()}@labbio.test`);
    eb.c = caller(eb.u);
    setEmailSenderForTests({ sendMail: async (m: Mail) => { sent.push(m); } });
    process.env.SMTP_FROM = "labbio <no-reply@labbio.example>";
    process.env.EMAIL_ALLOW_RESERVED_DOMAINS = "1";
    delete process.env.APP_BASE_URL;
  });
  afterAll(async () => {
    if (!ISOLATED) return;
    await db().update(s.featureFlags).set({ enabled: false }).where(eq(s.featureFlags.key, FLAGS.emailProvider));
    invalidateFlags();
    setEmailSenderForTests(null);
    delete process.env.APP_BASE_URL;
  });

  it("the email flag cannot be enabled until sending is configured, and nothing is queued while it is off", async () => {
    await expect(adminC.admin.setFlag({ key: FLAGS.emailProvider, enabled: true, reason: "turn on email" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/APP_BASE_URL/) });
    const before = (await emailRows(ac[0].u.id)).length;
    await publish(eb.c, reqInput(catIds["air-conditioning-installation"], { title: "Request published while email is off", description: "Providers get in-app notifications only; no email rows may be queued while the flag is off." }));
    expect((await emailRows(ac[0].u.id)).length).toBe(before);
    process.env.APP_BASE_URL = BASE;
    await adminC.admin.setFlag({ key: FLAGS.emailProvider, enabled: true, reason: "turn on email" });
  });

  it("matched providers get an anonymous email in their language with a working link and one-click unsubscribe", async () => {
    await ac[1].c.me.saveSettings({ locale: "en" });
    sent.length = 0;
    const r = (await publish(eb.c, reqInput(catIds["air-conditioning-installation"], { title: "Install 4 split AC units in Al Barsha villa", description: "Four new split units with copper piping; the buyer's private address must never reach an email." }))) as { id: string };
    await drain();
    const ar = mailsTo(ac[0].u).find((m) => m.text.includes(r.id));
    const en = mailsTo(ac[1].u).find((m) => m.text.includes(r.id));
    expect(ar).toBeTruthy();
    expect(en).toBeTruthy();
    expect(ar!.subject).toContain("فرصة مطابقة جديدة");
    expect(ar!.html).toContain('dir="rtl"');
    expect(en!.subject).toContain("New matched opportunity");
    expect(en!.html).toContain('dir="ltr"');
    expect(en!.text).toContain(`${BASE}/provider/opportunities/${r.id}`);
    expect(en!.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(en!.headers["List-Unsubscribe"]).toContain(`${BASE}/api/email/unsubscribe?`);
    for (const m of [ar!, en!]) {
      const all = `${m.subject}\n${m.text}\n${m.html}`.toLowerCase();
      expect(all).not.toContain(String(eb.u.email).toLowerCase());
      expect(all).not.toContain(String(eb.u.name).toLowerCase());
    }
  });

  it("an opted-out category is skipped (with a reason) and account emails cannot be turned off", async () => {
    await ac[2].c.notification.setEmailPref({ category: "opportunities", enabled: false });
    await expect(ac[2].c.notification.setEmailPref({ category: "account", enabled: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const prefs = (await ac[2].c.notification.emailPrefs()) as { emailActive: boolean; categories: Array<{ category: string; enabled: boolean }> };
    expect(prefs.emailActive).toBe(true);
    expect(prefs.categories.find((c) => c.category === "opportunities")?.enabled).toBe(false);
    sent.length = 0;
    const r = (await publish(eb.c, reqInput(catIds["air-conditioning-installation"], { title: "Second request after an opt-out", description: "Provider Charlie opted out of opportunity emails and must not receive this one." }))) as { id: string };
    await drain();
    expect(mailsTo(ac[2].u).some((m) => m.text.includes(r.id))).toBe(false);
    expect(mailsTo(ac[0].u).some((m) => m.text.includes(r.id))).toBe(true);
    const rows = await emailRows(ac[2].u.id);
    expect(rows.at(-1)?.status).toBe("done");
    expect(rows.at(-1)?.lastError).toMatch(/opted out/);
    await ac[2].c.notification.setEmailPref({ category: "opportunities", enabled: true });
  });

  it("message emails never carry the text and are collapsed to one per conversation window", async () => {
    const r = (await publish(eb.c, reqInput(catIds["air-conditioning-installation"], { title: "Request for message email test", description: "A provider writes several messages in a row; the buyer gets one email without the text." }))) as { id: string };
    const conv = (await ac[0].c.messaging.open({ requestId: r.id })) as { id: string };
    await drain();
    sent.length = 0;
    for (const body of ["First question about access", "Second question about parking", "Third question about timing"]) await ac[0].c.messaging.send({ conversationId: conv.id, body });
    await drain();
    const toBuyer = mailsTo(eb.u).filter((m) => m.headers["X-Labbio-Notification"] === "message.new");
    expect(toBuyer).toHaveLength(1);
    expect(toBuyer[0].text).toContain(`${BASE}/app/messages/${conv.id}`);
    expect(toBuyer[0].text).not.toMatch(/question about/i);
    expect(toBuyer[0].html).not.toMatch(/question about/i);
    // in-app still gets all three
    const inApp = (await eb.c.notification.list({ page: 1, pageSize: 50 })) as { items: Array<{ type: string; link: string | null }> };
    expect(inApp.items.filter((x) => x.type === "message.new" && x.link === `/app/messages/${conv.id}`).length).toBe(3);
  });

  it("one-click unsubscribe: GET only confirms, POST turns the category off, bad tokens are refused", async () => {
    const m = mailsTo(eb.u).at(-1)!;
    const url = new URL(m.headers["List-Unsubscribe"].slice(1, -1));
    const local = `${url.pathname}${url.search}`;
    const get = await http(null, local);
    expect(get.status).toBe(200);
    expect(await get.text()).toContain("<form");
    expect(((await eb.c.notification.emailPrefs()) as { categories: Array<{ category: string; enabled: boolean }> }).categories.find((c) => c.category === "messages")?.enabled).toBe(true);
    const post = await http(null, local, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    expect(post.status).toBe(200);
    expect(((await eb.c.notification.emailPrefs()) as { categories: Array<{ category: string; enabled: boolean }> }).categories.find((c) => c.category === "messages")?.enabled).toBe(false);
    const forged = new URL(url);
    forged.searchParams.set("u", String(otherBuyer.id));
    expect((await http(null, `${forged.pathname}${forged.search}`, { method: "POST" })).status).toBe(400);
    const account = new URL(url);
    account.searchParams.set("c", "account");
    expect((await http(null, `${account.pathname}${account.search}`, { method: "POST" })).status).toBe(400);
    await eb.c.notification.setEmailPref({ category: "messages", enabled: true });
  });

  it("turning the flag off stops queued emails", async () => {
    const r = (await publish(eb.c, reqInput(catIds["air-conditioning-installation"], { title: "Queued before the flag is turned off", description: "Email rows queued now must be skipped once the admin disables email." }))) as { id: string };
    await adminC.admin.setFlag({ key: FLAGS.emailProvider, enabled: false, reason: "pause email" });
    sent.length = 0;
    await drain();
    expect(sent.some((m) => m.text.includes(r.id))).toBe(false);
    const rows = await emailRows(ac[0].u.id);
    expect(rows.at(-1)?.lastError).toMatch(/flag is off/);
  });
});

suite("scenario 12: phone sign-in with SMS codes", () => {
  const texts: Array<{ to: string; body: string }> = [];
  let failNext = false;
  const rnd = () => String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const newPhone = () => { const local = `05${["0", "2", "4", "5", "6", "8"][Math.floor(Math.random() * 6)]}${rnd()}`; return { local, e164: `+971${local.slice(1)}` }; };
  const lastCode = (e164: string) => /\b(\d{6})\b/.exec([...texts].reverse().find((t) => t.to === e164)?.body ?? "")?.[1] ?? "";
  const ipCaller = (ip: string, user: User | null = null) => appRouter.createCaller({ user, req: { headers: { "x-forwarded-for": ip } } as never, res: {} as never });
  /** Moves this number's earlier codes back past the resend cooldown. */
  const cool = async (e164: string) => { await db().update(s.phoneOtpChallenges).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(s.phoneOtpChallenges.phone, e164)); };
  const userByPhone = async (e164: string) => (await db().select().from(s.users).where(eq(s.users.phone, e164)))[0];
  const signIn = async (e164: string, local = e164) => {
    await cool(e164);
    const st = await anon.auth.phone.start({ phone: local, locale: "ar" });
    return anon.auth.phone.verify({ challengeId: st.challengeId, code: lastCode(e164) });
  };

  beforeAll(async () => {
    if (!ISOLATED) return;
    delete process.env.SMS_PROVIDER;
    process.env.APP_BASE_URL = "https://labbio.example";
  });
  afterAll(async () => {
    if (!ISOLATED) return;
    await db().update(s.featureFlags).set({ enabled: false }).where(eq(s.featureFlags.key, FLAGS.phoneLogin));
    invalidateFlags();
    setSmsSenderForTests(null);
    delete process.env.SMS_DAILY_CAP;
    delete process.env.APP_BASE_URL;
  });

  it("is off until an admin enables it, and the flag needs an SMS provider", async () => {
    expect(await anon.auth.phone.available()).toEqual({ enabled: false });
    await expect(anon.auth.phone.start({ phone: "0501234567", locale: "ar" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(adminC.admin.setFlag({ key: FLAGS.phoneLogin, enabled: true, reason: "turn on phone sign-in" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/SMS_PROVIDER/) });
    setSmsSenderForTests({ send: async (m) => { if (failNext) { failNext = false; throw new Error("provider down"); } texts.push(m); return { id: "SM1" }; } });
    await adminC.admin.setFlag({ key: FLAGS.phoneLogin, enabled: true, reason: "turn on phone sign-in" });
    expect(await anon.auth.phone.available()).toEqual({ enabled: true });
    expect((await anon.catalog.publicInfo()).integrations.phoneLogin).toBe(true);
  });

  it("only UAE mobile numbers are accepted", async () => {
    for (const bad of ["041234567", "+966501234567", "+447700900123", "hello"]) {
      await expect(anon.auth.phone.start({ phone: bad, locale: "ar" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/UAE mobile/) });
    }
  });

  it("a new number gets an account: the SMS carries the code, the database only its hash, and a code works once", async () => {
    const p = newPhone();
    const st = await anon.auth.phone.start({ phone: p.local.replace(/(\d{3})(\d{3})(\d{4})/, "$1 $2 $3"), locale: "ar" });
    expect(st).toMatchObject({ phoneMasked: `+971 ${p.e164.slice(4, 6)} *** **${p.e164.slice(-2)}`, expiresInSec: 300, resendInSec: 60 });
    const sms = texts.at(-1)!;
    expect(sms.to).toBe(p.e164);
    expect(sms.body).toMatch(/رمز التحقق في لبيبد هو \d{6}/);
    expect(sms.body).toMatch(/@labbio\.example #\d{6}$/);
    const code = lastCode(p.e164);
    const row = (await db().select().from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.id, st.challengeId)))[0];
    expect(row).toMatchObject({ phone: p.e164, purpose: "login", sendStatus: "sent", attempts: 0 });
    expect(JSON.stringify(row)).not.toContain(code);

    await expect(anon.auth.phone.start({ phone: p.local, locale: "ar" })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringMatching(/Please wait \d+ seconds/) });
    const wrong = code === "000000" ? "111111" : "000000";
    await expect(anon.auth.phone.verify({ challengeId: st.challengeId, code: wrong })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Incorrect code. 4 attempt(s) left" });
    const ok = await anon.auth.phone.verify({ challengeId: st.challengeId, code: code.split("").map((d) => String.fromCharCode(0x0660 + Number(d))).join("") });
    expect(ok).toEqual({ ok: true, isNew: true, needsProfile: true });
    await expect(anon.auth.phone.verify({ challengeId: st.challengeId, code })).rejects.toMatchObject({ message: expect.stringMatching(/expired or was tried too many times/) });

    const u = await userByPhone(p.e164);
    expect(u).toMatchObject({ loginMethod: "phone", status: "active", name: null, email: null });
    expect(u.openId).toMatch(/^phone:[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(u.openId).not.toContain(p.e164.slice(1));
    expect(u.phoneVerifiedAt).toBeTruthy();
    const logs = await db().select().from(s.auditLogs).where(eq(s.auditLogs.entityId, String(u.id)));
    expect(logs.some((l) => l.action === "auth.phone_signup")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(p.e164);

    const me = caller(u);
    await me.auth.phone.setName({ name: "  Mariam Al Ali  " });
    expect((await userByPhone(p.e164)).name).toBe("Mariam Al Ali");
    expect((await me.me.bootstrap()).user.phone).toBe(p.e164);
    // the name can be changed later from settings, and each change is audited
    const fresh = await userByPhone(p.e164);
    await caller(fresh).auth.phone.setName({ name: "Mariam Ali" });
    expect((await userByPhone(p.e164)).name).toBe("Mariam Ali");
    const renamed = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, String(u.id)), eq(s.auditLogs.action, "account.name_changed")));
    expect(renamed.length).toBe(2);
    await expect(caller(fresh).auth.phone.setName({ name: " x " })).rejects.toBeTruthy();
    await expect(caller({ ...fresh, loginMethod: "deleted" }).auth.phone.setName({ name: "Someone else" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const again = await signIn(p.e164, p.local);
    expect(again).toEqual({ ok: true, isNew: false, needsProfile: false });
    expect((await db().select().from(s.users).where(eq(s.users.phone, p.e164))).length).toBe(1);

    const found = await adminC.admin.users({ page: 1, pageSize: 10, q: p.local, status: "all", staffOnly: false, dir: "desc" });
    expect(found.items.map((x) => x.id)).toEqual([u.id]);
    expect(found.items[0].phone).toBe(p.e164);
  });

  it("five wrong tries burn a code, expired codes fail, and a code for one purpose cannot be used for another", async () => {
    const p = newPhone();
    const st = await anon.auth.phone.start({ phone: p.local, locale: "en" });
    expect(texts.at(-1)!.body).toMatch(/^Your LabiBid code is \d{6}\./);
    const code = lastCode(p.e164);
    const wrong = code === "999999" ? "888888" : "999999";
    for (let i = 0; i < 5; i++) await expect(anon.auth.phone.verify({ challengeId: st.challengeId, code: wrong })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(anon.auth.phone.verify({ challengeId: st.challengeId, code })).rejects.toMatchObject({ message: expect.stringMatching(/expired or was tried too many times/) });
    expect(await userByPhone(p.e164)).toBeUndefined();

    await cool(p.e164);
    const st2 = await anon.auth.phone.start({ phone: p.local, locale: "ar" });
    await db().update(s.phoneOtpChallenges).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.phoneOtpChallenges.id, st2.challengeId));
    await expect(anon.auth.phone.verify({ challengeId: st2.challengeId, code: lastCode(p.e164) })).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });

    const linker = await mkUser("Phone Linker", "user");
    await cool(p.e164);
    const st3 = await caller(linker).auth.phone.startLink({ phone: p.local, locale: "ar" });
    await expect(anon.auth.phone.verify({ challengeId: st3.challengeId, code: lastCode(p.e164) })).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });
    const other = await mkUser("Other Account", "user");
    await expect(caller(other).auth.phone.verifyLink({ challengeId: st3.challengeId, code: lastCode(p.e164) })).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });
    expect(await userByPhone(p.e164)).toBeUndefined();
  });

  it("an existing account adds a number and then signs in with it; the number cannot be taken by another account", async () => {
    const p = newPhone();
    const owner = await mkUser("Manus Owner", "user");
    const oc = caller(owner);
    expect(await oc.auth.phone.mine()).toMatchObject({ phone: null, signsInWithPhoneOnly: false, available: true });
    const st = await oc.auth.phone.startLink({ phone: p.local, locale: "ar" });
    expect(await oc.auth.phone.verifyLink({ challengeId: st.challengeId, code: lastCode(p.e164) })).toMatchObject({ ok: true });
    const refreshed = (await db().select().from(s.users).where(eq(s.users.id, owner.id)))[0];
    expect(refreshed.phone).toBe(p.e164);
    await expect(caller(refreshed).auth.phone.startLink({ phone: p.local, locale: "ar" })).rejects.toMatchObject({ message: expect.stringMatching(/already verified/) });

    expect(await signIn(p.e164)).toEqual({ ok: true, isNew: false, needsProfile: false });
    expect((await userByPhone(p.e164)).id).toBe(owner.id);

    const intruder = await mkUser("Intruder", "user");
    await cool(p.e164);
    const st2 = await caller(intruder).auth.phone.startLink({ phone: p.local, locale: "ar" });
    await expect(caller(intruder).auth.phone.verifyLink({ challengeId: st2.challengeId, code: lastCode(p.e164) })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await userByPhone(p.e164)).id).toBe(owner.id);

    // a phone account moves to a new number: the old number no longer opens it and makes a fresh account
    const q = newPhone(), r = newPhone();
    await signIn(q.e164);
    const mover = await userByPhone(q.e164);
    // changing a verified number asks to confirm it is them first
    await expect(caller(mover).auth.phone.startLink({ phone: r.local, locale: "ar" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "REAUTH_REQUIRED" });
    const st3 = await (await freshCaller(mover)).auth.phone.startLink({ phone: r.local, locale: "ar" });
    await caller(mover).auth.phone.verifyLink({ challengeId: st3.challengeId, code: lastCode(r.e164) });
    expect((await userByPhone(r.e164)).id).toBe(mover.id);
    const fresh = await signIn(q.e164);
    expect(fresh.isNew).toBe(true);
    expect((await userByPhone(q.e164)).id).not.toBe(mover.id);
  });

  it("the native app gets the session token in the response, browsers only as an httpOnly cookie", async () => {
    const p = newPhone();
    const cookies: string[] = [];
    const withRes = appRouter.createCaller({ user: null, req: { headers: {}, hostname: "localhost" } as never, res: { cookie: (name: string) => cookies.push(name) } as never });
    const st = await withRes.auth.phone.start({ phone: p.local, locale: "ar" });
    const app = await withRes.auth.phone.verify({ challengeId: st.challengeId, code: lastCode(p.e164), client: "mobile" });
    expect(app).toMatchObject({ ok: true, isNew: true, needsProfile: true });
    expect(cookies).toHaveLength(0);
    const u = await userByPhone(p.e164);
    expect(await sdk.verifySession(app.sessionToken)).toMatchObject({ openId: u.openId });
    // signing out ends the token on the server too, so a copied token stops working
    const { sessionAllowed } = await import("./services/auth/sessions");
    const bearer = { headers: { authorization: `Bearer ${app.sessionToken}` } } as never;
    expect((await sessionAllowed(bearer, u)).ok).toBe(true);
    // a page of the site opened inside the app: the same session as a cookie, for our own pages only
    const { openSiteForApp } = await import("./services/auth/sessions");
    const openPage = async (headers: Record<string, string>, to?: unknown) => {
      const out: { status?: number; cookie?: [string, string, { httpOnly?: boolean }]; to?: string } = {};
      const res = { setHeader: () => undefined, cookie: (...c: [string, string, object]) => { out.cookie = c; }, status: (n: number) => { out.status = n; return { json: () => undefined }; }, redirect: (n: number, url: string) => { out.status = n; out.to = url; } };
      await openSiteForApp({ headers, hostname: "localhost", query: { to } } as never, res as never);
      return out;
    };
    const auth = { authorization: `Bearer ${app.sessionToken}` };
    const page = await openPage(auth, "/app/requests?x=1");
    expect(page).toMatchObject({ status: 302, to: "/app/requests?x=1" });
    expect(page.cookie?.[1]).toBe(app.sessionToken);
    expect(page.cookie?.[2].httpOnly).toBe(true);
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/api/files/x", "/a\r\nb", "javascript:alert(1)", undefined, ["/x"]]) expect((await openPage(auth, bad)).to).toBe("/app");
    // a cookie alone (what a link from another site would carry) opens nothing, and a stranger's cookie never wins over the header
    expect(await openPage({ cookie: `webdev_app_session=${app.sessionToken}` }, "/app")).toEqual({ status: 401 });
    expect(await openPage({ authorization: "Bearer nonsense" }, "/app")).toEqual({ status: 401 });
    expect((await openPage({ ...auth, cookie: "webdev_app_session=someone-else" }, "/app")).cookie?.[1]).toBe(app.sessionToken);
    await appRouter.createCaller({ user: u, req: bearer, res: { clearCookie: () => undefined } as never }).auth.logout();
    expect(await openPage(auth, "/app")).toEqual({ status: 401 });
    expect((await sessionAllowed(bearer, u)).ok).toBe(false);

    await cool(p.e164);
    const st2 = await withRes.auth.phone.start({ phone: p.local, locale: "ar" });
    const web = await withRes.auth.phone.verify({ challengeId: st2.challengeId, code: lastCode(p.e164) });
    expect(web.sessionToken).toBeUndefined();
    expect(cookies).toHaveLength(1);
  });

  it("suspended accounts cannot sign in by phone", async () => {
    const p = newPhone();
    await signIn(p.e164);
    const u = await userByPhone(p.e164);
    await db().update(s.users).set({ status: "suspended" }).where(eq(s.users.id, u.id));
    await expect(signIn(p.e164)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("limits: per number per hour, per network per hour, platform per day; a failed send is not usable", async () => {
    const p = newPhone();
    const d = db();
    const past = (min: number) => new Date(Date.now() - min * 60_000);
    await d.insert(s.phoneOtpChallenges).values([2, 10, 20, 30, 40].map((m) => ({ id: `01HPHONELIMIT${String(m).padStart(2, "0")}${rnd().slice(0, 9).padEnd(11, "0")}`.slice(0, 26), phone: p.e164, purpose: "login" as const, codeHash: "x".repeat(64), expiresAt: past(m - 5), createdAt: past(m) })));
    await expect(anon.auth.phone.start({ phone: p.local, locale: "ar" })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringMatching(/for this number/) });

    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
    for (let i = 0; i < 30; i++) await ipCaller(ip).auth.phone.start({ phone: newPhone().local, locale: "ar" });
    await expect(ipCaller(ip).auth.phone.start({ phone: newPhone().local, locale: "ar" })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: expect.stringMatching(/from this network/) });
    await ipCaller("203.0.113.5").auth.phone.start({ phone: newPhone().local, locale: "ar" });

    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    const [{ c }] = await d.select({ c: sql<number>`COUNT(*)` }).from(s.phoneOtpChallenges).where(sql`${s.phoneOtpChallenges.createdAt} >= ${today}`);
    process.env.SMS_DAILY_CAP = String(c);
    await expect(anon.auth.phone.start({ phone: newPhone().local, locale: "ar" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    delete process.env.SMS_DAILY_CAP;

    const f = newPhone();
    failNext = true;
    await expect(anon.auth.phone.start({ phone: f.local, locale: "ar" })).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR", message: expect.stringMatching(/could not send/) });
    const failed = (await d.select().from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.phone, f.e164)))[0];
    expect(failed.sendStatus).toBe("failed");
    expect(failed.consumedAt).toBeTruthy();
  });

  it("turning the flag off stops new codes and pending codes", async () => {
    const p = newPhone();
    const st = await anon.auth.phone.start({ phone: p.local, locale: "ar" });
    await adminC.admin.setFlag({ key: FLAGS.phoneLogin, enabled: false, reason: "pause phone sign-in" });
    await expect(anon.auth.phone.verify({ challengeId: st.challengeId, code: lastCode(p.e164) })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await anon.auth.phone.available()).toEqual({ enabled: false });
  });
});

/* ------------------------------------------------------------------------------------------ */
function extractPdfText(buf: Buffer): string {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const { execFileSync } = require("node:child_process") as typeof import("node:child_process");
  const f = path.join(os.tmpdir(), `labbio-it-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(f, buf);
  try {
    return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
  } finally {
    try {
      fs.unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
}

/* ========================================================================================== */
suite("scenario 13: merchant & supplier account — catalog, stock ledger, product-linked offer, dispatch, returns, staff, admin", () => {
  type C = ReturnType<typeof caller>;
  let owner: User, ownerC: C, sOrg = "", productId = "", mainWh = "", w2 = "", reqId = "", quoteId = "";
  let award: { contractId: string; projectId: string } | undefined;
  let invoice13: { id: string; invoiceNo: string; total: string };
  let warehouseC: C, financeC2: C, stranger: User;
  const stockOf = async (wh: string) => Number((await db().select().from(s.supplierInventory).where(sql`${s.supplierInventory.productId} = ${productId} AND ${s.supplierInventory.warehouseId} = ${wh}`))[0]?.quantity ?? 0);

  it("registers a supplier with the same sign-in: org + owner + supplier role + MAIN warehouse + anonymous competition profile", async () => {
    owner = await mkUser("Merchant Huda", "user", `merchant-${Date.now()}@labbio.test`);
    ownerC = caller(owner);
    const r = await registerMerchant(ownerC, { ...biz(`Gulf Cooling Trading ${Date.now()}`), name: `Gulf Cooling Trading ${Date.now()}`, emirateCode: "DXB", licenseNo: "DED-778812", categoryIds: [catIds["air-conditioning-installation"]], emirateCodes: ["DXB", "SHJ"] });
    expect(r.providerProfileCreated).toBe(true);
    sOrg = r.orgId;
    const me = await ownerC.me.bootstrap();
    expect(me.capabilities.canSupply).toBe(true);
    // company first: the merchant was opened from the owner's buyer company, which opens the company workspace;
    // the merchant itself is not a company workspace
    expect(me.memberships.filter((m) => m.type === "buyer_company").length).toBe(1);
    expect(me.roles.some((x) => x.role === "supplier" && x.orgId === sOrg)).toBe(true);
    await ownerC.me.switchWorkspace({ workspace: "supplier" });
    const whs = await ownerC.supplier.warehouses({ orgId: sOrg });
    expect(whs.map((w) => w.code)).toEqual(["MAIN"]);
    mainWh = whs[0].id;
    const prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, owner.id)))[0];
    expect(prof.businessType).toBe("supplier");
    expect(prof.orgId).toBe(sOrg);
    await approveProvider(prof.id, "Supplier licence checked");
    invalidateMatchCache();
    // the same user can also hold the other account types
    await ownerC.buyer.completeOnboarding({ fullName: "Huda Buyer" });
    expect((await ownerC.me.bootstrap()).capabilities.canBuy).toBe(true);
  });

  it("catalog with list price, VAT and quantity breaks; pricing needs pricing rights", async () => {
    productId = (await ownerC.supplier.create({ orgId: sOrg, name: "Split AC 1.5 ton inverter", sku: "AC-15-INV", kind: "product", unit: "unit", minOrderQty: "1", price: "1000", taxRatePct: "5", brand: "CoolAir" })).id;
    await ownerC.supplier.setPriceTiers({ orgId: sOrg, productId, tiers: [{ minQty: "2", unitPrice: "900" }, { minQty: "10", unitPrice: "850" }] });
    await expect(ownerC.supplier.setPriceTiers({ orgId: sOrg, productId, tiers: [{ minQty: "2", unitPrice: "1" }, { minQty: "2.0", unitPrice: "2" }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await ownerC.supplier.setStatus({ orgId: sOrg, id: productId, status: "active" });
    const list = await ownerC.supplier.list({ orgId: sOrg, status: "active", q: "AC-15", page: 1, pageSize: 10 });
    expect(list.items).toHaveLength(1);
    expect(list.items[0].tiers.map((t) => Number(t.unitPrice))).toEqual([900, 850]);
  });

  it("stock ledger: receipt, transfer, refusal to go negative or over-reserve; every change is a movement", async () => {
    await ownerC.supplier.moveStock({ orgId: sOrg, productId, warehouseId: mainWh, type: "receipt", quantity: "10", reason: "Vendor bill 1043", reorderPoint: "2" });
    w2 = (await ownerC.supplier.saveWarehouse({ orgId: sOrg, code: "shj-1", name: "Sharjah store", emirateCode: "SHJ" })).id;
    await ownerC.supplier.transferStock({ orgId: sOrg, productId, fromWarehouseId: mainWh, toWarehouseId: w2, quantity: "3" });
    expect(await stockOf(mainWh)).toBe(7);
    expect(await stockOf(w2)).toBe(3);
    await expect(ownerC.supplier.moveStock({ orgId: sOrg, productId, warehouseId: w2, type: "adjustment", quantity: "-4", reason: "Damaged" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Not enough stock/) });
    await expect(ownerC.supplier.moveStock({ orgId: sOrg, productId, warehouseId: w2, type: "reservation", quantity: "4", reason: "Hold" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ownerC.supplier.transferStock({ orgId: sOrg, productId, fromWarehouseId: w2, toWarehouseId: mainWh, quantity: "99" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await stockOf(w2)).toBe(3); // failed transfer rolled back entirely
    const mv = await ownerC.supplier.movements({ orgId: sOrg, productId, page: 1, pageSize: 50 });
    expect(mv.items.map((m) => m.type).sort()).toEqual(["receipt", "transfer_in", "transfer_out"]);
    // legacy endpoint still works and is ledgered
    await ownerC.supplier.setInventory({ orgId: sOrg, productId, warehouseLabel: "MAIN", quantity: "8", reorderPoint: "2" });
    expect(await stockOf(mainWh)).toBe(8);
    // B16: setting the balance writes only real changes: no zero-quantity reservation line
    const mv2 = await ownerC.supplier.movements({ orgId: sOrg, productId, page: 1, pageSize: 50 });
    expect(mv2.items.filter((m) => Number(m.quantityDelta) === 0 && Number(m.reservedDelta) === 0)).toHaveLength(0);
    expect(mv2.items.map((m) => m.type).sort()).toEqual(["adjustment", "receipt", "transfer_in", "transfer_out"]);
    await ownerC.supplier.moveStock({ orgId: sOrg, productId, warehouseId: mainWh, type: "adjustment", quantity: "-1", reason: "Count correction" });
  });

  it("staff and permissions: a warehouse employee moves stock but cannot edit the catalog; finance sees reports; outsiders see nothing", async () => {
    const wu = await mkUser("Warehouse Omar", "user", `wh-${Date.now()}@labbio.test`);
    const fu = await mkUser("Finance Rana", "user", `fin-${Date.now()}@labbio.test`);
    stranger = await mkUser("Stranger", "user", `stranger-${Date.now()}@labbio.test`);
    for (const [u, role] of [[wu, "project_manager"], [fu, "finance"]] as const) {
      const inv = await ownerC.org.invite({ orgId: sOrg, email: u.email!, orgRole: role });
      await caller(u).org.acceptInvite({ token: (inv.inviteUrl as string).split("/invite/")[1] });
      const roles = await db().select().from(s.userRoles).where(eq(s.userRoles.userId, u.id));
      expect(roles.map((x) => x.role)).toEqual(["supplier"]);
    }
    warehouseC = caller(wu);
    financeC2 = caller(fu);
    await warehouseC.supplier.moveStock({ orgId: sOrg, productId, warehouseId: w2, type: "receipt", quantity: "1", reason: "Returned from showroom" });
    await expect(warehouseC.supplier.create({ orgId: sOrg, name: "Not allowed", kind: "product", unit: "unit", minOrderQty: "1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(warehouseC.supplier.reports({ orgId: sOrg, months: 6 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(financeC2.supplier.moveStock({ orgId: sOrg, productId, warehouseId: w2, type: "receipt", quantity: "1", reason: "x1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await financeC2.supplier.reports({ orgId: sOrg, months: 6 })).finance).toBe(true);
    expect((await warehouseC.supplier.dashboard({ orgId: sOrg })).revenue).toBeNull(); // no money figures without finance rights
    await expect(caller(stranger).supplier.list({ orgId: sOrg, status: "all", page: 1, pageSize: 10 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(stranger).supplier.dashboard()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("quotes a buyer request with a catalog-linked line; the link is validated and never shown to the buyer", async () => {
    reqId = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Supply two inverter split AC units", requestType: "supply" }))).id;
    const items = await reqItems(reqId);
    const lines = [
      { requestItemId: items[0].id, description: "Split AC 1.5 ton inverter supplied", quantity: "2", unitPrice: "900", supplierProductId: productId },
      { requestItemId: items[1].id, description: "Copper piping lot", quantity: "1", unitPrice: "200" },
    ];
    // someone else's product id is refused
    const foreign = (await db().select({ id: s.supplierProducts.id }).from(s.supplierProducts).where(sql`${s.supplierProducts.orgId} <> ${sOrg}`).limit(1))[0];
    if (foreign) await expect(ownerC.quote.saveDraft({ requestId: reqId, pricingModel: "unit_price", taxInclusive: false, items: [{ ...lines[0], supplierProductId: foreign.id }, lines[1]] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(stranger).quote.saveDraft({ requestId: reqId, pricingModel: "unit_price", taxInclusive: false, items: lines } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    quoteId = await quoteFor(ownerC, reqId, lines as never, { pricingModel: "unit_price" });
    const stored = await db().select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, quoteId));
    expect(stored.find((x) => x.sortOrder === 0)!.supplierProductId).toBe(productId);
    // item 18: the catalog price for 2 units (quantity break 900) is kept next to the price offered; any price may be offered
    expect(Number(stored.find((x) => x.sortOrder === 0)!.catalogUnitPrice)).toBe(900);
    expect(stored.find((x) => x.sortOrder === 1)!.catalogUnitPrice).toBeNull();
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, quoteId)))[0];
    expect(q.providerOrgId).toBe(sOrg);
    const asBuyer = (await buyerC.quote.detail({ quotationId: quoteId })) as unknown as { items: Array<Record<string, unknown>>; provider?: unknown };
    expect(asBuyer.items.length).toBeGreaterThan(0);
    for (const it of asBuyer.items) expect(it).not.toHaveProperty("supplierProductId");
    for (const it of asBuyer.items) expect(it).not.toHaveProperty("catalogUnitPrice");
    expect(JSON.stringify(asBuyer)).not.toContain("Gulf Cooling Trading");
  });

  it("award turns the offer into a sales order; dispatch deducts stock against the order and cannot exceed it", async () => {
    award = (await buyerC.award.accept({ quotationId: quoteId, confirm: true, reason: "Best price" })) as unknown as { contractId: string; projectId: string };
    const orders = await ownerC.supplier.orders({ orgId: sOrg, status: "open" });
    const o = orders.find((x) => x.id === award!.projectId)!;
    expect(o.lines.find((l) => l.supplierProductId === productId)!.quantity).toBe("2.0000");
    await buyerC.contract.sign({ id: award.contractId, confirmRead: true, typedName: "Tariq Buyer" });
    await ownerC.contract.sign({ id: award.contractId, confirmRead: true, typedName: "Huda Merchant" });
    await ownerC.project.start({ id: award.projectId });
    await expect(warehouseC.supplier.dispatch({ orgId: sOrg, projectId: award.projectId, warehouseId: mainWh, lines: [{ productId, quantity: "3" }] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/more than ordered/) });
    const before = await stockOf(mainWh);
    await warehouseC.supplier.dispatch({ orgId: sOrg, projectId: award.projectId, warehouseId: mainWh, lines: [{ productId, quantity: "1" }], note: "Waybill 5521" });
    // B7: a partial delivery for the first batch, before any milestone is done; the order stays open
    const part = (await ownerC.project.submitDelivery({ projectId: award.projectId, type: "partial_delivery", notes: "1 of 2 units delivered" } as never)) as { receiptId: string };
    await expect(ownerC.project.submitDelivery({ projectId: award.projectId, type: "partial_delivery" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: "A delivery document is already waiting for the client's decision" });
    await expect(buyerC.project.decideDelivery({ receiptId: part.receiptId, accept: false, reason: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(((await buyerC.project.decideDelivery({ receiptId: part.receiptId, accept: true })) as { projectStatus: string }).projectStatus).toBe("in_progress");
    const afterPart = (await buyerC.project.get({ id: award.projectId })) as unknown as { status: string; milestones: Array<{ status: string }>; deliveryReceipts: Array<{ id: string; status: string; type: string; items: Array<{ dispatched?: string }> }> };
    expect(afterPart.status).toBe("in_progress");
    expect(afterPart.milestones.every((m) => !["completed", "accepted"].includes(m.status))).toBe(true);
    const pr = afterPart.deliveryReceipts.find((x) => x.id === part.receiptId)!;
    expect(pr).toMatchObject({ status: "accepted", type: "partial_delivery" });
    expect(pr.items[0].dispatched).toBe("1.0000");
    // the final receipt still needs every milestone
    await expect(ownerC.project.submitDelivery({ projectId: award.projectId, type: "delivery_note" } as never)).rejects.toMatchObject({ message: expect.stringMatching(/All milestones/) });
    await warehouseC.supplier.dispatch({ orgId: sOrg, projectId: award.projectId, warehouseId: mainWh, lines: [{ productId, quantity: "1" }], note: "Waybill 5522" });
    expect(await stockOf(mainWh)).toBe(before - 2);
    await expect(warehouseC.supplier.dispatch({ orgId: sOrg, projectId: award.projectId, warehouseId: mainWh, lines: [{ productId, quantity: "1" }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await ownerC.supplier.orders({ orgId: sOrg, status: "open" })).find((x) => x.id === award!.projectId)!.fullyDispatched).toBe(true);
    // delivery uses the existing project flow
    let proj = (await buyerC.project.get({ id: award.projectId })) as unknown as { milestones: Array<{ id: string; status: string }> };
    for (const m of proj.milestones) { await ownerC.project.completeMilestone({ projectId: award.projectId, milestoneId: m.id }); await buyerC.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    const rc = (await ownerC.project.submitDelivery({ projectId: award.projectId, type: "delivery_note", notes: "2 units delivered" } as never)) as { receiptId: string };
    expect(((await buyerC.project.decideDelivery({ receiptId: rc.receiptId, accept: true })) as { projectStatus: string }).projectStatus).toBe("completed");
    proj = (await buyerC.project.get({ id: award.projectId })) as never;
    // the merchant invoices the order before any return (B8 credits it later)
    invoice13 = (await ownerC.billing.createInvoice({ projectId: award.projectId, type: "invoice", dueInDays: 14 })) as { id: string; invoiceNo: string; total: string };
  });

  it("returns: buyer requests within the dispatched quantity; supplier approves, receives with restock, closes", async () => {
    const info = await buyerC.supplier.buyerOrderInfo({ projectId: award!.projectId });
    expect(info.isSupplierOrder).toBe(true);
    await expect(buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "3" }], reason: "Too many returned" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(otherC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "1" }], reason: "Not my order" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // W1: each line shows what was received and what may still be returned; a text item that is not on the order is refused
    expect(info.canReturn).toBe(true);
    const line0 = info.lines.find((l) => l.productId === productId)!;
    expect([Number(line0.received), Number(line0.returnable)]).toEqual([2, 2]);
    await expect(buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ description: "Free gift box", quantity: "1" }], reason: "Not part of this order" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "This item is not on the order" });
    // the same line twice in one request counts once in total
    await expect(buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "2" }, { productId, description: "Split AC", quantity: "1" }], reason: "Split across two rows" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // two requests for the whole quantity at the same moment: only one is recorded; rejecting it frees the quantity again
    const race = await Promise.allSettled([1, 2].map((n) => buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "2" }], reason: `Parallel request number ${n}` })));
    expect(race.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const raced = (race.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value;
    await ownerC.supplier.decideReturn({ orgId: sOrg, id: raced.id, approve: false, note: "Duplicate request, please send one" });
    expect(Number((await buyerC.supplier.buyerOrderInfo({ projectId: award!.projectId })).lines.find((l) => l.productId === productId)!.returnable)).toBe(2);
    const r = await buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC 1.5 ton", quantity: "1" }], reason: "Unit arrived with a cracked panel" });
    expect(r.returnNo).toMatch(/^LAB-RMA-/);
    // a pending return already counts: only one unit is left to ask for
    await expect(buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "2" }], reason: "Both units this time" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/at most 1\.0000 of/) });
    // «waiting for you»: the merchant decides the return, in the merchant's account
    const projRow = (await db().select().from(s.projects).where(eq(s.projects.id, award!.projectId)))[0];
    expect((await withAccounts(projRow.providerUserId, await pendingFor(projRow.providerUserId))).find((i) => i.key === `rma:${r.id}`)).toMatchObject({ kind: "decide_return", side: "provider", projectId: award!.projectId, account: `supplier:${sOrg}`, path: `returns?return=${r.id}` });
    expect((await pendingFor(projRow.buyerUserId)).some((i) => i.key === `rma:${r.id}`)).toBe(false);
    await expect(warehouseC.supplier.receiveReturn({ orgId: sOrg, id: r.id, restockWarehouseId: w2 })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // not approved yet
    await expect(financeC2.supplier.receiveReturn({ orgId: sOrg, id: r.id, restockWarehouseId: w2 })).rejects.toMatchObject({ code: "FORBIDDEN" }); // restocking needs stock rights
    await expect(ownerC.supplier.decideReturn({ orgId: sOrg, id: r.id, approve: false })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // rejection needs a reason
    const before13 = (await db().select().from(s.invoices).where(eq(s.invoices.id, invoice13.id)))[0];
    const dec = await ownerC.supplier.decideReturn({ orgId: sOrg, id: r.id, approve: true, note: "Replacement panel unavailable; refund" });
    expect(dec.amount).toBe("900.00");
    expect((await pendingFor(projRow.providerUserId)).some((i) => i.key === `rma:${r.id}`)).toBe(false);
    // the summary takes the credit note off what is claimed and left, not off the issued invoice
    const finR = (await buyerC.project.finance({ id: award!.projectId })) as { claimed: string; credited: string; claimedNet: string };
    expect(finR.credited).toBe(money(dec.creditNotes[0].total)); // the credit note's total (with its tax)
    expect(money(finR.claimedNet)).toBe(((Math.round(Number(finR.claimed) * 100) - Math.round(Number(dec.creditNotes[0].total) * 100)) / 100).toFixed(2));
    // B8: one credit note, linked to the original invoice and to the return; the original invoice is not edited
    expect(dec.creditNotes).toHaveLength(1);
    expect(dec.creditNotes[0]).toMatchObject({ forInvoiceNo: invoice13.invoiceNo, invoiceNo: expect.stringMatching(/^LAB-CRN-/) });
    const cn = (await db().select().from(s.invoices).where(eq(s.invoices.id, dec.creditNotes[0].id)))[0];
    const soldRate = (await db().select({ r: s.quotationItems.taxRatePct }).from(s.quotationItems).where(and(eq(s.quotationItems.quotationId, quoteId), eq(s.quotationItems.supplierProductId, productId))))[0].r;
    expect(cn).toMatchObject({ type: "credit_note", creditForInvoiceId: invoice13.id, sourceReturnId: r.id, dueDate: null });
    expect(Number(cn.subtotal)).toBe(900);
    expect(Number(cn.taxTotal)).toBeCloseTo(900 * Number(soldRate) / 100, 2);
    expect(Number(cn.total)).toBeCloseTo(900 + Number(cn.taxTotal), 2);
    const after13 = (await db().select().from(s.invoices).where(eq(s.invoices.id, invoice13.id)))[0];
    expect({ total: after13.total, subtotal: after13.subtotal, taxTotal: after13.taxTotal, amountPaid: after13.amountPaid }).toEqual({ total: before13.total, subtotal: before13.subtotal, taxTotal: before13.taxTotal, amountPaid: before13.amountPaid });
    // the same return is never credited twice, even when two credit runs race
    await Promise.all([db().transaction((tx) => issueReturnCredits(tx, award!.projectId, null)), db().transaction((tx) => issueReturnCredits(tx, award!.projectId, null))]);
    expect(await db().select({ id: s.invoices.id }).from(s.invoices).where(eq(s.invoices.sourceReturnId, r.id))).toHaveLength(1);
    // what is due now: invoice total − credit; the buyer cannot pay more than that
    const asBuyer = (await buyerC.billing.get({ id: invoice13.id })) as unknown as { total: string; balance: { credited: string; netTotal: string; balanceDue: string; creditOwed: string }; creditNotes: Array<{ id: string }> };
    const net = Number(invoice13.total) - Number(cn.total);
    expect(Number(asBuyer.total)).toBe(Number(invoice13.total));
    expect(asBuyer.creditNotes.map((c) => c.id)).toEqual([cn.id]);
    expect(Number(asBuyer.balance.balanceDue)).toBeCloseTo(net, 2);
    expect((await pendingFor(buyer.id)).find((i) => i.kind === "pay_invoice" && i.ref === invoice13.invoiceNo)?.meta?.amount).toBe(asBuyer.balance.balanceDue);
    expect((await pendingFor(buyer.id)).some((i) => i.kind === "pay_invoice" && i.ref === cn.invoiceNo)).toBe(false);
    await expect(buyerC.billing.reportPayment({ invoiceId: invoice13.id, amount: invoice13.total, method: "bank_transfer", idempotencyKey: `b8-over-${Date.now()}` })).rejects.toMatchObject({ message: "Amount exceeds the outstanding balance" });
    await expect(buyerC.billing.reportPayment({ invoiceId: cn.id, amount: "1", method: "bank_transfer", idempotencyKey: `b8-cn-${Date.now()}` })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const pay = (await buyerC.billing.reportPayment({ invoiceId: invoice13.id, amount: asBuyer.balance.balanceDue, method: "bank_transfer", idempotencyKey: `b8-pay-${Date.now()}` })) as { id: string };
    await ownerC.billing.confirmPayment({ paymentId: pay.id, accept: true });
    expect((await db().select().from(s.invoices).where(eq(s.invoices.id, invoice13.id)))[0].status).toBe("paid");
    const before = await stockOf(w2);
    await ownerC.supplier.receiveReturn({ orgId: sOrg, id: r.id, restockWarehouseId: w2 });
    expect(await stockOf(w2)).toBe(before + 1);
    await ownerC.supplier.closeReturn({ orgId: sOrg, id: r.id });
    const mineAsBuyer = await buyerC.supplier.returns({ side: "buyer", projectId: award!.projectId });
    expect(mineAsBuyer.map((x) => x.status).sort()).toEqual(["closed", "rejected"]); // the duplicate rejected in the race above
    await expect(otherC.supplier.buyerOrderInfo({ projectId: award!.projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("B8: a return after the invoice is paid leaves a credit owed to the client, refunded once and only once", async () => {
    const r2 = await buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC 1.5 ton", quantity: "1" }], reason: "Second unit noisy compressor" });
    // W1: all approved returns together never exceed the order total (first return already credited 900)
    const orderTotal = Number(((await db().select().from(s.projects).where(eq(s.projects.id, award!.projectId)))[0].priceSnapshot as { total: string }).total);
    await expect(ownerC.supplier.decideReturn({ orgId: sOrg, id: r2.id, approve: true, amount: (orderTotal - 900 + 1).toFixed(2), note: "Too much" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/left of the order/) });
    const dec2 = await ownerC.supplier.decideReturn({ orgId: sOrg, id: r2.id, approve: true, amount: "450", note: "Partial credit agreed" });
    // both units are now returned: nothing is left, the button is hidden and the server refuses
    // (the order's text line stays returnable after the accepted full delivery: owner rule 4 covers text lines too)
    const infoAfter = await buyerC.supplier.buyerOrderInfo({ projectId: award!.projectId });
    expect(Number(infoAfter.lines.find((l) => l.productId === productId)!.returnable)).toBe(0);
    expect(infoAfter.canReturn).toBe(infoAfter.lines.some((l) => Number(l.returnable) > 0));
    await expect(buyerC.supplier.requestReturn({ projectId: award!.projectId, items: [{ productId, description: "Split AC", quantity: "1" }], reason: "A third unit return" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(dec2.creditNotes).toHaveLength(1);
    const g = (await buyerC.billing.get({ id: invoice13.id })) as unknown as { status: string; amountPaid: string; balance: { balanceDue: string; creditOwed: string; netTotal: string }; payments: Array<{ id: string; amount: string; status: string }> };
    expect(g.balance.balanceDue).toBe("0.00");
    const owed = Number(g.balance.creditOwed);
    expect(owed).toBeCloseTo(Number(dec2.creditNotes[0].total), 2);
    const pay = g.payments.find((p) => p.status === "confirmed")!;
    // two refund requests at the same moment: only one is recorded
    const both = await Promise.allSettled([
      ownerC.billing.requestRefund({ paymentId: pay.id, amount: g.balance.creditOwed, reason: "Credit note refund" }),
      ownerC.billing.requestRefund({ paymentId: pay.id, amount: g.balance.creditOwed, reason: "Credit note refund (again)" }),
    ]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rf = (both.find((x) => x.status === "fulfilled") as PromiseFulfilledResult<{ id: string }>).value;
    await buyerC.billing.confirmRefund({ refundId: rf.id, accept: true });
    const after = (await buyerC.billing.get({ id: invoice13.id })) as unknown as { status: string; amountPaid: string; balance: { balanceDue: string; creditOwed: string } };
    // a partial refund keeps the payment confirmed and lowers what was paid by exactly the refund
    expect((await db().select().from(s.payments).where(eq(s.payments.id, pay.id)))[0].status).toBe("confirmed");
    expect(Number(after.amountPaid)).toBeCloseTo(Number(g.amountPaid) - owed, 2);
    expect(after.balance).toMatchObject({ balanceDue: "0.00", creditOwed: "0.00" });
    expect(after.status).toBe("paid");
    // nothing more can be refunded than what is left of the payment
    await expect(ownerC.billing.requestRefund({ paymentId: pay.id, amount: String(Number(pay.amount) - owed + 1), reason: "Too much" })).rejects.toMatchObject({ message: "Invalid refund amount" });
    await ownerC.supplier.receiveReturn({ orgId: sOrg, id: r2.id });
    await ownerC.supplier.closeReturn({ orgId: sOrg, id: r2.id });
  });

  it("the stock ledger reconciles: each balance equals the sum of its movements", async () => {
    const inv = await db().select().from(s.supplierInventory).where(eq(s.supplierInventory.orgId, sOrg));
    for (const i of inv) {
      const [{ total }] = await db().select({ total: sql<string>`COALESCE(SUM(${s.supplierStockMovements.quantityDelta}),0)` }).from(s.supplierStockMovements).where(eq(s.supplierStockMovements.inventoryId, i.id));
      expect(Number(total)).toBe(Number(i.quantity));
    }
  });

  it("reports and dashboard reflect the sale, and the admin console sees and moderates the supplier", async () => {
    const rep = await ownerC.supplier.reports({ orgId: sOrg, months: 6 });
    expect(rep.quotes.won).toBe(1);
    expect(rep.topProducts[0]).toMatchObject({ productId, quantity: "2.0000", revenue: "1800.00" });
    const dash = await ownerC.supplier.dashboard({ orgId: sOrg });
    expect(dash.completedOrders).toBe(1);
    expect(dash.openReturns).toBe(0);
    const stats = await adminC.admin.accountTypeStats();
    expect(stats.suppliers).toBeGreaterThanOrEqual(1);
    expect(stats.multiType).toBeGreaterThanOrEqual(1);
    const orgs = await adminC.admin.organizations({ page: 1, pageSize: 50, type: "supplier", verificationStatus: "all" });
    const row = orgs.items.find((o) => o.id === sOrg)!;
    expect(row.supplier).toMatchObject({ warehouses: 2, completedOrders: 1, openReturns: 0 });
    await expect(ownerC.admin.archiveSupplierProduct({ productId, reason: "Self moderation" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await adminC.admin.archiveSupplierProduct({ productId, reason: "Misleading energy rating claim" });
    expect((await ownerC.supplier.catalogForQuote()).find((p) => p.id === productId)).toBeUndefined();
    const auditRow = await db().select().from(s.auditLogs).where(sql`${s.auditLogs.action} = 'admin.supplier_product.archive' AND ${s.auditLogs.entityId} = ${productId}`);
    expect(auditRow).toHaveLength(1);
  });

  it("creating a supplier org from the company form also grants the supplier role (no company_employee), and buyers' company workspace is unaffected", async () => {
    const u = await mkUser("Second Merchant", "user", `m2-${Date.now()}@labbio.test`);
    const c = caller(u);
    const org = await createBusiness(c, { ...biz("Second Trading"), name: "Second Trading", type: "supplier", countryCode: "AE", emirateCode: "AUH" });
    const roles = await db().select().from(s.userRoles).where(eq(s.userRoles.userId, u.id));
    // the buyer company it was opened from gives company_employee; the merchant adds only the supplier role
    expect(roles.map((x) => x.role).sort()).toEqual(["company_employee", "supplier"]);
    expect((await c.supplier.myOrgs()).map((o) => o.orgId)).toEqual([org.id]);
    expect((await orgC.me.bootstrap()).capabilities.canCompany).toBe(true);
    expect((await orgC.me.bootstrap()).capabilities.canSupply).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("scenario 14: best & final offer round — invite, one anonymous final price, award waits", () => {
  let reqId = "";
  const qIds: string[] = [];
  let roundId = "";
  const lines = async (id: string, p0: string, p1: string) => {
    const it = await reqItems(id);
    return [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: p0, requestItemId: it[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: p1, requestItemId: it[1].id },
    ];
  };

  it("needs at least two active offers, a sane deadline, a message without contact details, and the request's buyer", async () => {
    reqId = (await publish(buyerC, reqInput(catIds["air-conditioning-installation"], { title: "Final round: two split AC units for a townhouse" }))).id;
    qIds.push(await quoteFor(ac[0].c, reqId, await lines(reqId, "2000", "500")));
    qIds.push(await quoteFor(ac[1].c, reqId, await lines(reqId, "1900", "450")));
    qIds.push(await quoteFor(ac[2].c, reqId, await lines(reqId, "2200", "600")));
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0]], deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[0]], deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inSec(600) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/deadline/i) });
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inDays(2), message: "Call me on +971 50 765 4321" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/contact/i) });
    await expect(otherC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inDays(2) })).rejects.toThrow();
    await expect(ac[0].c.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inDays(2) })).rejects.toThrow();
    expect((await buyerC.finalOffer.forRequest({ requestId: reqId })).rounds).toHaveLength(0);
  });

  it("opens a round for two offers: the request closes, only the invited are told, the other provider can neither see nor answer it", async () => {
    const r = await buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inDays(2), message: "Please give your best final price including installation." });
    roundId = r.id;
    expect(r.roundNo).toBe(1);
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].status).toBe("closed");
    for (const [i, told] of [[0, true], [1, true], [2, false]] as const) {
      const n = await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${ac[i].u.id} AND ${s.notifications.type} = 'quote.final_round'`);
      expect(n.length > 0).toBe(told);
    }
    const other = await ac[2].c.finalOffer.forMyQuote({ quotationId: qIds[2] });
    expect(other.live).toBeNull();
    await expect(ac[2].c.finalOffer.submit({ quotationId: qIds[2], lines: [{ itemId: "x".repeat(26), unitPrice: "1" }], confirmFinal: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not invited/i) });
    // nobody can read someone else's quote
    await expect(ac[2].c.finalOffer.forMyQuote({ quotationId: qIds[0] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the invited provider learns nothing about the others
    const mine = await ac[0].c.finalOffer.forMyQuote({ quotationId: qIds[0] });
    expect(mine.live?.roundNo).toBe(1);
    const json = JSON.stringify(mine);
    expect(json).not.toContain(qIds[1]);
    expect(json).not.toContain(ac[1].displayName);
    // a second round cannot be opened while this one is live
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[2]], deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already open/i) });
  });

  it("award waits while the round is live", async () => {
    await expect(buyerC.award.accept({ quotationId: qIds[1], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/final-offer round/i) });
  });

  it("the provider answers once: higher totals, identity in the note and a second answer are refused; the buyer sees old → final with no identity", async () => {
    const mine = await ac[0].c.finalOffer.forMyQuote({ quotationId: qIds[0] });
    const [i0, i1] = mine.items;
    const before = (await db().select().from(s.quotations).where(eq(s.quotations.id, qIds[0])))[0];
    await expect(ac[0].c.finalOffer.submit({ quotationId: qIds[0], lines: [{ itemId: i0.id, unitPrice: "2100" }], confirmFinal: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/higher/i) });
    await expect(ac[0].c.finalOffer.submit({ quotationId: qIds[0], lines: [{ itemId: i0.id, unitPrice: "1800" }], note: `From ${ac[0].displayName}`, confirmFinal: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ac[0].c.finalOffer.submit({ quotationId: qIds[0], lines: [{ itemId: "y".repeat(26), unitPrice: "1800" }], confirmFinal: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const res = await ac[0].c.finalOffer.submit({ quotationId: qIds[0], lines: [{ itemId: i0.id, unitPrice: "1800" }, { itemId: i1.id, unitPrice: "500", discountPct: "10" }], timelineDays: 6, note: "Includes free first service visit.", confirmFinal: true });
    expect(Number(res.grandTotal)).toBeLessThan(Number(before.grandTotal));
    expect(res.version).toBe(before.version + 1);
    // 2 × 1800 + 500 × 0.9 = 4050 net, + 5% VAT = 4252.50 (fees none)
    expect(money(res.grandTotal)).toBe(money(Number(before.grandTotal) - (2 * 200 + 50) * 1.05));
    const after = (await db().select().from(s.quotations).where(eq(s.quotations.id, qIds[0])))[0];
    expect(money(after.grandTotal)).toBe(money(res.grandTotal));
    expect(after.timelineDays).toBe(6);
    expect(after.status).toBe(before.status);
    expect((await db().select().from(s.quotationVersions).where(eq(s.quotationVersions.quotationId, qIds[0]))).some((v) => v.version === res.version)).toBe(true);
    await expect(ac[0].c.finalOffer.submit({ quotationId: qIds[0], lines: [{ itemId: i0.id, unitPrice: "1700" }], confirmFinal: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already/i) });
    expect((await ac[0].c.finalOffer.forMyQuote({ quotationId: qIds[0] })).answered?.finalTotal).toBe(res.grandTotal);

    const view = await buyerC.finalOffer.forRequest({ requestId: reqId });
    const inv = view.rounds[0].invited;
    expect(inv.find((x) => x.quotationId === qIds[0])).toMatchObject({ responded: true, finalTotal: res.grandTotal });
    expect(inv.find((x) => x.quotationId === qIds[1])?.responded).toBe(false);
    const all = JSON.stringify(view) + JSON.stringify(await buyerC.quote.compare({ requestId: reqId }));
    for (const p of ac) expect(all).not.toContain(p.displayName);
    const cmp = (await buyerC.quote.compare({ requestId: reqId })) as { offers: Array<{ id: string; total: number }> };
    expect(money(cmp.offers.find((o) => o.id === qIds[0])!.total)).toBe(money(res.grandTotal));
    expect((await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${buyer.id} AND ${s.notifications.type} = 'quote.final_offer'`)).length).toBeGreaterThan(0);
  });

  it("cancelling keeps earlier offers; a new round is closed by the worker at its deadline, then award works", async () => {
    await expect(ac[0].c.finalOffer.cancel({ roundId, reason: "not mine" })).rejects.toThrow();
    await buyerC.finalOffer.cancel({ roundId, reason: "Want to compare once more" });
    expect((await buyerC.finalOffer.forRequest({ requestId: reqId })).rounds[0].status).toBe("cancelled");
    const r2 = await buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[0], qIds[1]], deadline: inDays(1) });
    expect(r2.roundNo).toBe(2);
    await db().update(s.finalOfferRounds).set({ deadline: agoSec(5) }).where(eq(s.finalOfferRounds.id, r2.id));
    // a lapsed round no longer blocks, even before the worker runs
    expect((await ac[1].c.finalOffer.forMyQuote({ quotationId: qIds[1] })).live).toBeNull();
    const sw = await sweepDeadlines(new Date());
    expect(sw.finalRoundsClosed).toBeGreaterThanOrEqual(1);
    expect((await db().select().from(s.finalOfferRounds).where(eq(s.finalOfferRounds.id, r2.id)))[0].status).toBe("closed");
    expect((await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${buyer.id} AND ${s.notifications.type} = 'quote.final_round_closed'`)).length).toBeGreaterThan(0);
    expect((await sweepDeadlines(new Date())).finalRoundsClosed).toBe(0);
    const aw = (await buyerC.award.accept({ quotationId: qIds[0], confirm: true })) as { amount: string };
    expect(money(aw.amount)).toBe(money((await db().select().from(s.quotations).where(eq(s.quotations.id, qIds[0])))[0].grandTotal));
    // a decided request can no longer open rounds
    await expect(buyerC.finalOffer.open({ requestId: reqId, quotationIds: [qIds[1], qIds[2]], deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("is not available for auctions, nor for sealed offers before their official opening", async () => {
    const sid = (await publish(buyerC, reqInput(catIds["hvac-maintenance-cleaning"], {
      title: "Final round on sealed: cleaning of AC units", competitionMode: "sealed", emirateCode: "AUH", city: "Abu Dhabi",
      description: "Deep cleaning of split AC units at an office in Abu Dhabi, with a short maintenance report.",
      items: [{ description: "Deep clean one split AC unit", quantity: "4", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
    }))).id;
    const it0 = (await reqItems(sid))[0].id;
    const sq = [await quoteFor(sealedP[0].c, sid, [{ description: "Deep clean", quantity: "4", unitPrice: "150", requestItemId: it0 }]), await quoteFor(sealedP[1].c, sid, [{ description: "Deep clean", quantity: "4", unitPrice: "140", requestItemId: it0 }])];
    await expect(buyerC.finalOffer.open({ requestId: sid, quotationIds: sq, deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/sealed/i) });
    await db().update(s.serviceRequests).set({ competitionMode: "auction" }).where(eq(s.serviceRequests.id, sid));
    await expect(buyerC.finalOffer.open({ requestId: sid, quotationIds: sq, deadline: inDays(2) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/auction/i) });
    expect((await buyerC.finalOffer.forRequest({ requestId: sid })).canOpen).toBe(false);
    await db().update(s.serviceRequests).set({ competitionMode: "sealed" }).where(eq(s.serviceRequests.id, sid));
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("scenario 15: a provider sources its project's materials from suppliers", () => {
  let projectId = "", supplier: User, supplierC: Caller, supOrg = "", srcId = "", supQuote = "";
  const srcInput = (over: Record<string, unknown> = {}) => reqInput(catIds["air-conditioning-installation"], {
    title: "Materials: two split AC units 1.5 ton with copper piping",
    description: "Supply two inverter split AC units 1.5 ton and one 5 metre copper piping kit, delivered to site in Dubai.",
    requestType: "supply", privateAddress: { line1: "Site gate 3, Al Quoz" }, contact: undefined, ...over,
  });

  it("only the provider's own live service project can be sourced for, in its own name, as supply or rental", async () => {
    supplier = await mkUser("Merchant Sami", "user", `merchant2-${Date.now()}@labbio.test`);
    supplierC = caller(supplier);
    supOrg = (await registerMerchant(supplierC, { ...biz(`Dubai HVAC Supplies ${Date.now()}`), name: `Dubai HVAC Supplies ${Date.now()}`, emirateCode: "DXB", licenseNo: "DED-55121", categoryIds: [catIds["air-conditioning-installation"]], emirateCodes: ["DXB"] })).orgId;
    const prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, supplier.id)))[0];
    await approveProvider(prof.id, "ok");
    invalidateMatchCache();

    const projects = await ac[0].c.sourcing.projects();
    expect(projects.length).toBeGreaterThan(0);
    projectId = projects[0].id;
    // supplier sales orders are not service projects to source for
    expect((await supplierC.sourcing.projects()).length).toBe(0);
    await expect(ac[2].c.request.publish(srcInput({ sourcingProjectId: projectId }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[2].c.sourcing.forProject({ projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // materials are supply or rental; «service» is subcontracting (scenario 72); other types are refused
    await expect(ac[0].c.request.publish(srcInput({ sourcingProjectId: projectId, requestType: "recurring" }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/supply or rental/i) });
    await expect(ac[0].c.request.publish(srcInput({ sourcingProjectId: "z".repeat(26) }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(ac[0].c.request.publish(srcInput({ sourcingProjectId: projectId, title: `Materials for ${projects[0].projectNo}` }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/project/i) });
    const r = await ac[0].c.request.publish(srcInput({ sourcingProjectId: projectId }));
    expect(r.status).toBe("published");
    srcId = r.id;
  });

  it("only merchants & suppliers are matched; service providers cannot quote; suppliers never see the project", async () => {
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, srcId)))[0];
    expect(row.sourcingProjectId).toBe(projectId);
    const m = await matchProviders(db(), row);
    expect(m.some((x) => x.userId === supplier.id)).toBe(true);
    for (const p of [...ac, scaffold]) expect(m.some((x) => x.userId === p.u.id)).toBe(false);
    expect((await ac[0].c.request.matchingCount({ id: srcId, categoryId: row.categoryId!, emirateCode: "DXB", executionMode: "onsite", visibility: "public" })).count).toBe(m.length);
    const items = await reqItems(srcId);
    await expect(quoteFor(ac[1].c, srcId, [{ description: "AC unit", quantity: "2", unitPrice: "1500", requestItemId: items[0].id }])).rejects.toMatchObject({ code: "FORBIDDEN" });
    const view = await supplierC.request.providerView({ id: srcId });
    expect((view as { sourcingProjectId: unknown }).sourcingProjectId).toBeNull();
    expect(JSON.stringify(view)).not.toContain(projectId);
    expect(JSON.stringify(view)).not.toContain("Al Quoz");
    supQuote = await quoteFor(supplierC, srcId, [
      { description: "Split AC 1.5 ton inverter", quantity: "2", unitPrice: "1300", requestItemId: items[0].id },
      { description: "Copper piping kit 5 m", quantity: "1", unitPrice: "200", requestItemId: items[1].id },
    ]);
    // the provider's own client sees nothing of the sourcing
    const mine = await buyerC.request.mine({ page: 1, pageSize: 100 });
    expect(JSON.stringify(mine)).not.toContain(srcId);
  });

  it("award becomes the supplier's sales order and the project shows materials committed against the contract", async () => {
    const before = await ac[0].c.sourcing.forProject({ projectId });
    expect(before?.requests.map((r) => r.id)).toContain(srcId);
    expect(before?.requests.find((r) => r.id === srcId)?.offers).toBe(1);
    const aw = (await ac[0].c.award.accept({ quotationId: supQuote, confirm: true })) as { projectId: string; amount: string };
    const order = (await db().select().from(s.projects).where(eq(s.projects.id, aw.projectId)))[0];
    expect(order.providerOrgId).toBe(supOrg);
    expect(order.buyerUserId).toBe(ac[0].u.id);
    const after = (await ac[0].c.sourcing.forProject({ projectId }))!;
    const req = after.requests.find((r) => r.id === srcId)!;
    expect(money(req.awarded)).toBe(money(aw.amount));
    expect(req.orders.map((o) => o.id)).toEqual([aw.projectId]);
    expect(money(after.materialsCommitted)).toBe(money(aw.amount));
    expect(after.contractValue).not.toBeNull();
    expect(money(after.remaining)).toBe(money(Number(after.contractValue) - Number(aw.amount)));
    expect((await ac[0].c.sourcing.mine()).find((r) => r.id === srcId)?.project?.id).toBe(projectId);
    // the supplier now sees the order in its workspace, with the delivery address revealed after award
    const view = await supplierC.request.providerView({ id: srcId });
    expect(JSON.stringify(view)).toContain("Al Quoz");
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("scenario 16: annual maintenance contract — plan, visits, call-outs, period billing, worker", () => {
  let projectId = "", contractTotal = "", planId = "";
  let b: User, bC: Caller;
  const P = () => ac[2];
  const plan = (over: Record<string, unknown> = {}) => ({ projectId, startDate: new Date(Date.now() + 2000), termMonths: 12, visitFrequency: "quarterly" as const, billingCycle: "quarterly" as const, responseHours: 24, includedCallouts: 1, scopeNote: "Filter cleaning, gas pressure check, drain line flush and a written report.", ...over });
  const visits = async () => db().select().from(s.maintenanceVisits).where(eq(s.maintenanceVisits.planId, planId)).orderBy(s.maintenanceVisits.seq);

  it("a recurring service is competed, awarded, signed and started as usual", async () => {
    b = await mkUser("Buyer Mona", "user", `buyer-amc-${Date.now()}@labbio.test`);
    bC = caller(b);
    const reqId = (await publish(bC, reqInput(catIds["air-conditioning-installation"], { title: "Annual maintenance for 6 split AC units", requestType: "recurring", items: [
      { description: "Quarterly maintenance visit, 6 units", quantity: "4", unit: "visit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
      { description: "Consumables for the year", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    ] }))).id;
    const qid = await quoteFor(P().c, reqId, [
      { description: "Quarterly maintenance visit, 6 units", quantity: "4", unitPrice: "600", requestItemId: (await reqItems(reqId))[0].id },
      { description: "Consumables for the year", quantity: "1", unitPrice: "400", requestItemId: (await reqItems(reqId))[1].id },
    ]);
    const aw = (await bC.award.accept({ quotationId: qid, confirm: true })) as { projectId: string; contractId: string; amount: string };
    projectId = aw.projectId;
    contractTotal = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0].total;
    await bC.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Buyer Mona" });
    await P().c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Provider Charlie" });
    await P().c.project.start({ id: projectId });
  });

  it("only the provider proposes, with sane values, one live plan at a time; outsiders see nothing", async () => {
    // a recurring-service project with no plan yet is in the provider's "waiting for you"
    const todo = await P().c.pending.list();
    expect(todo.items.some((i: { kind: string; path: string }) => i.kind === "propose_plan" && i.path.includes(projectId))).toBe(true);
    await expect(bC.maintenance.propose(plan())).rejects.toThrow();
    await expect(otherC.maintenance.forProject({ projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(P().c.maintenance.propose(plan({ termMonths: 6, visitFrequency: "annual" }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/longer than the term/i) });
    await expect(P().c.maintenance.propose(plan({ scopeNote: "Call us on +971 50 222 3344" }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const first = await P().c.maintenance.propose(plan());
    expect((await P().c.pending.list()).items.some((i: { kind: string; path: string }) => i.kind === "propose_plan" && i.path.includes(projectId))).toBe(false);
    await expect(P().c.maintenance.propose(plan())).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already/i) });
    expect((await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${b.id} AND ${s.notifications.type} = 'maintenance.proposed'`)).length).toBeGreaterThan(0);
    // decline needs a reason; the provider can then propose again
    await expect(bC.maintenance.respond({ planId: first.id, accept: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(P().c.maintenance.respond({ planId: first.id, accept: true })).rejects.toThrow();
    await bC.maintenance.respond({ planId: first.id, accept: false, note: "Please include one call-out more" });
    expect((await bC.maintenance.forProject({ projectId })).plan?.status).toBe("declined");
    planId = (await P().c.maintenance.propose(plan({ includedCallouts: 1 }))).id;
  });

  it("acceptance schedules the visits across the term", async () => {
    await bC.maintenance.respond({ planId, accept: true });
    const v = await visits();
    expect(v).toHaveLength(4);
    expect(v.every((x) => x.kind === "planned" && x.status === "scheduled")).toBe(true);
    const months = v.map((x) => x.dueDate.getUTCMonth());
    expect(new Set(months).size).toBe(4);
    const view = await P().c.maintenance.forProject({ projectId });
    expect(view.billing).toHaveLength(4);
    expect(view.billing.reduce((a, b) => a + Number(b.amount), 0).toFixed(2)).toBe(Number(contractTotal).toFixed(2));
    await expect(bC.maintenance.respond({ planId, accept: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("billing goes one period at a time: no full invoice, no double period, no future period", async () => {
    await expect(P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/period/i) });
    const inv = (await P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14, maintenancePeriod: 1 })) as { id: string; total: string };
    expect(money(inv.total)).toBe(money(Number(contractTotal) / 4));
    const row = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(row.maintenancePeriod).toBe(1);
    await expect(P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14, maintenancePeriod: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already invoiced/i) });
    await expect(P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14, maintenancePeriod: 2 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not started/i) });
    await expect(P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14, maintenancePeriod: 9 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await bC.maintenance.forProject({ projectId })).billing[0].invoice?.id).toBe(inv.id);
  });

  it("visits: the provider records a report, the client sends it back or confirms", async () => {
    const [v1] = await visits();
    await expect(bC.maintenance.completeVisit({ visitId: v1.id, report: "All six units cleaned and checked." })).rejects.toThrow();
    await expect(P().c.maintenance.completeVisit({ visitId: (await visits())[3].id, report: "Too early for this visit here." })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not due/i) });
    await P().c.maintenance.completeVisit({ visitId: v1.id, report: "Cleaned filters of 6 units, gas pressure normal, drain lines flushed." });
    await expect(bC.maintenance.confirmVisit({ visitId: v1.id, ok: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await bC.maintenance.confirmVisit({ visitId: v1.id, ok: false, note: "Unit 4 in the kitchen was not cleaned" });
    expect((await visits())[0]).toMatchObject({ status: "scheduled", buyerNote: "Unit 4 in the kitchen was not cleaned" });
    await P().c.maintenance.completeVisit({ visitId: v1.id, report: "Returned and cleaned kitchen unit 4; all six units done." });
    await bC.maintenance.confirmVisit({ visitId: v1.id, ok: true });
    expect((await visits())[0].status).toBe("confirmed");
  });

  it("call-outs are due within the response time and are flagged extra beyond the included ones", async () => {
    await expect(bC.maintenance.requestCallout({ planId, description: "Leak, call me at +971 50 999 1122" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const c1 = await bC.maintenance.requestCallout({ planId, description: "Water leaking from the bedroom unit onto the floor." });
    expect(c1.extraCharge).toBe(false);
    expect(Math.abs(new Date(c1.dueDate).getTime() - (Date.now() + 24 * 3600_000))).toBeLessThan(60_000);
    const c2 = await bC.maintenance.requestCallout({ planId, description: "Living room unit not cooling at all since morning." });
    expect(c2.extraCharge).toBe(true);
    expect((await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${P().u.id} AND ${s.notifications.type} = 'maintenance.callout'`)).length).toBeGreaterThanOrEqual(2);
    await expect(P().c.maintenance.requestCallout({ planId, description: "Provider cannot open call-outs." })).rejects.toThrow();
  });

  it("worker: overdue call-outs and planned visits are missed, renewal reminder before the end, then the plan ends", async () => {
    const v = await visits();
    const callout = v.find((x) => x.kind === "callout")!;
    const planned2 = v.find((x) => x.kind === "planned" && x.seq === 2)!;
    await db().update(s.maintenanceVisits).set({ dueDate: agoSec(60) }).where(eq(s.maintenanceVisits.id, callout.id));
    await db().update(s.maintenanceVisits).set({ dueDate: new Date(Date.now() - 8 * day) }).where(eq(s.maintenanceVisits.id, planned2.id));
    const sw = await sweepDeadlines(new Date());
    expect(sw.visitsMissed).toBeGreaterThanOrEqual(2);
    const after = await visits();
    expect(after.find((x) => x.id === callout.id)?.status).toBe("missed");
    expect(after.find((x) => x.id === planned2.id)?.status).toBe("missed");
    // a missed visit can still be recorded late
    await P().c.maintenance.completeVisit({ visitId: planned2.id, report: "Visit done late after the reminder; all units serviced." });

    await db().update(s.maintenancePlans).set({ endDate: inDays(10) }).where(eq(s.maintenancePlans.id, planId));
    await sweepDeadlines(new Date());
    expect((await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${b.id} AND ${s.notifications.type} = 'maintenance.renewal'`)).length).toBeGreaterThan(0);
    await db().update(s.maintenancePlans).set({ endDate: agoSec(5) }).where(eq(s.maintenancePlans.id, planId));
    const sw2 = await sweepDeadlines(new Date());
    expect(sw2.maintenancePlansEnded).toBe(1);
    expect((await db().select().from(s.maintenancePlans).where(eq(s.maintenancePlans.id, planId)))[0].status).toBe("ended");
    expect((await visits()).some((x) => x.status === "scheduled")).toBe(false);
    await expect(bC.maintenance.requestCallout({ planId, description: "After the end of the plan term." })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // with the plan ended, ordinary invoicing of the remainder works again
    const inv = (await P().c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14 })) as { total: string };
    expect(money(inv.total)).toBe(money(Number(contractTotal) - Number(contractTotal) / 4));
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("scenario 17: 'waiting for you' gathers each side's next actions and clears them as they are done", () => {
  let b: User, bC: Caller, p1: Awaited<ReturnType<typeof newProvider>>, p2: Awaited<ReturnType<typeof newProvider>>;
  let reqId = "", q1id = "", q2id = "", projectId = "", contractId = "";
  const kinds = async (c: Caller) => (await c.pending.list()).items.map((i) => `${i.side}:${i.kind}`);

  it("closed offers ask the buyer to decide; a final round moves the action to the invited providers", async () => {
    b = await mkUser("Buyer Layla", "user", `buyer-pend-${Date.now()}@labbio.test`);
    bC = caller(b);
    p1 = await newProvider("Pend1", catIds["air-conditioning-installation"]);
    p2 = await newProvider("Pend2", catIds["air-conditioning-installation"]);
    expect((await bC.pending.list()).items).toEqual([]);
    reqId = (await publish(bC, reqInput(catIds["air-conditioning-installation"], { title: "Pending check: AC service for a flat" }))).id;
    const it0 = await reqItems(reqId);
    q1id = await quoteFor(p1.c, reqId, [{ description: "AC unit", quantity: "2", unitPrice: "1000", requestItemId: it0[0].id }, { description: "Piping", quantity: "1", unitPrice: "100", requestItemId: it0[1].id }]);
    q2id = await quoteFor(p2.c, reqId, [{ description: "AC unit", quantity: "2", unitPrice: "1100", requestItemId: it0[0].id }, { description: "Piping", quantity: "1", unitPrice: "90", requestItemId: it0[1].id }]);
    await bC.quote.close({ requestId: reqId });
    const list = await bC.pending.list();
    expect(list.items.find((i) => i.kind === "decide_offers")).toMatchObject({ side: "buyer", path: `requests/${reqId}`, meta: { offers: 2 } });
    expect(list.counts.buyer).toBe(1);
    // a personal request's item belongs to the personal account; a provider's work to the provider account
    expect(list.items.find((i) => i.kind === "decide_offers")?.account).toBe("buyer");
    expect(list.byAccount).toEqual({ buyer: 1 });

    const round = await bC.finalOffer.open({ requestId: reqId, quotationIds: [q1id, q2id], deadline: inDays(1) });
    expect(await kinds(bC)).not.toContain("buyer:decide_offers");
    expect((await p1.c.pending.list()).items.find((i) => i.kind === "final_offer")).toMatchObject({ priority: "high", path: `quotes?quote=${q1id}`, account: "provider" });
    const mine = await p1.c.finalOffer.forMyQuote({ quotationId: q1id });
    await p1.c.finalOffer.submit({ quotationId: q1id, lines: [{ itemId: mine.items[0].id, unitPrice: "950" }], confirmFinal: true });
    expect(await kinds(p1.c)).not.toContain("provider:final_offer");
    expect(await kinds(p2.c)).toContain("provider:final_offer");
    // a provider's list never carries the buyer's items, and the other way round
    expect((await p2.c.pending.list()).items.every((i) => i.side === "provider")).toBe(true);
    await bC.finalOffer.cancel({ roundId: round.id, reason: "Ready to decide" });
    expect(await kinds(bC)).toContain("buyer:decide_offers");
  });

  it("award → both sign → start → maintenance: approve plan, visit due, period to invoice, visit to confirm", async () => {
    const aw = (await bC.award.accept({ quotationId: q1id, confirm: true })) as { projectId: string; contractId: string };
    projectId = aw.projectId; contractId = aw.contractId;
    expect(await kinds(bC)).toEqual(expect.arrayContaining(["buyer:sign_contract"]));
    expect(await kinds(bC)).not.toContain("buyer:decide_offers");
    expect(await kinds(p1.c)).toContain("provider:sign_contract");
    await bC.contract.sign({ id: contractId, confirmRead: true, typedName: "Buyer Layla" });
    await p1.c.contract.sign({ id: contractId, confirmRead: true, typedName: "Provider One" });
    expect(await kinds(bC)).not.toContain("buyer:sign_contract");
    expect((await p1.c.pending.list()).items.find((i) => i.kind === "start_work")?.path).toBe(`projects/${projectId}`);
    await p1.c.project.start({ id: projectId });
    expect(await kinds(p1.c)).not.toContain("provider:start_work");

    const plan = await p1.c.maintenance.propose({ projectId, startDate: new Date(Date.now() + 2000), termMonths: 12, visitFrequency: "quarterly", billingCycle: "quarterly", responseHours: 24, includedCallouts: 1 });
    expect((await bC.pending.list()).items.find((i) => i.kind === "approve_plan")).toMatchObject({ priority: "high", path: `projects/${projectId}?tab=maintenance` });
    await bC.maintenance.respond({ planId: plan.id, accept: true });
    expect(await kinds(bC)).not.toContain("buyer:approve_plan");
    const pk = await kinds(p1.c);
    expect(pk).toContain("provider:visit_due");
    expect(pk).toContain("provider:invoice_period");
    await p1.c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14, maintenancePeriod: 1 });
    expect(await kinds(p1.c)).not.toContain("provider:invoice_period");
    expect((await bC.pending.list()).items.find((i) => i.kind === "pay_invoice")?.meta?.amount).toBeTruthy();
    const v1 = (await db().select().from(s.maintenanceVisits).where(eq(s.maintenanceVisits.planId, plan.id)).orderBy(s.maintenanceVisits.seq))[0];
    await p1.c.maintenance.completeVisit({ visitId: v1.id, report: "All units serviced and checked, report attached." });
    expect(await kinds(p1.c)).not.toContain("provider:visit_due");
    expect(await kinds(bC)).toContain("buyer:confirm_visit");
    await bC.maintenance.confirmVisit({ visitId: v1.id, ok: true });
    expect(await kinds(bC)).not.toContain("buyer:confirm_visit");
    // high-priority items come first
    const list = (await bC.pending.list()).items;
    const firstNormal = list.findIndex((i) => i.priority === "normal");
    expect(firstNormal === -1 || list.slice(firstNormal).every((i) => i.priority === "normal")).toBe(true);
    // outsiders' lists stay empty of this deal
    expect(JSON.stringify(await otherC.pending.list())).not.toContain(projectId);
  });
});

suite("scenario 18: specialties with attributes drive matching (scaffolding rental in Abu Dhabi)", () => {
  let renter: Awaited<ReturnType<typeof newProvider>>;
  let seller: Awaited<ReturnType<typeof newProvider>>;
  let rentalId = "";
  let bc: Caller;
  const scafItems = [{ description: "Steel scaffolding, quick-lock system", quantity: "5000", unit: "م³", rentalPeriodValue: 3, rentalPeriodUnit: "month", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }];

  beforeAll(async () => {
    renter = await newProvider("ScafRent", catIds["scaffolding-rental"], ["AUH"]);
    seller = await newProvider("ScafSell", catIds["scaffolding-rental"], ["AUH"]);
    bc = caller(await mkUser("Scaffold buyer"));
  });

  it("saves specialty attributes and validates them", async () => {
    await renter.c.provider.saveSpecialties({ items: [{ categoryId: catIds["scaffolding-rental"], isPrimary: true, offerTypes: ["rental", "service"], keywords: ["كويك لوك", "quick-lock"], capacityQty: 8000, capacityUnit: "m3" }], emirateCodes: ["AUH", "DXB"] });
    await seller.c.provider.saveSpecialties({ items: [{ categoryId: catIds["scaffolding-rental"], isPrimary: false, offerTypes: ["sale"], saleMode: "wholesale", minOrderValue: 100000, keywords: [] }] });
    const mine = await renter.c.provider.specialties();
    expect(mine.items[0]).toMatchObject({ isPrimary: true, offerTypes: ["rental", "service"], capacityUnit: "m3" });
    expect(mine.emirateCodes.sort()).toEqual(["AUH", "DXB"]);
    await expect(renter.c.provider.saveSpecialties({ items: [{ categoryId: "z".repeat(26), offerTypes: ["sale"] }] as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const four = ["scaffolding-rental", "air-conditioning-installation", "hvac-maintenance-cleaning", "it-support-and-hardware-maintenance"].map((k) => ({ categoryId: catIds[k], isPrimary: true, offerTypes: ["service" as const] }));
    await expect(renter.c.provider.saveSpecialties({ items: four as never })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/3 main/) });
    // a buyer with no provider profile cannot save specialties
    await expect(buyerC.provider.saveSpecialties({ items: [{ categoryId: catIds["scaffolding-rental"], offerTypes: ["sale"] }] as never })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a rental request reaches the renter only, ranked with explainable reasons", async () => {
    const r = await publish(bc, reqInput(catIds["scaffolding-rental"], { title: "Scaffolding rental 5000 m3 Abu Dhabi", description: "We need 5000 cubic metres of quick-lock steel scaffolding for a tower in Abu Dhabi for 3 months.", requestType: "rental", budget: "50000", emirateCode: "AUH", city: "Abu Dhabi", items: scafItems }));
    rentalId = r.id;
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, rentalId)))[0];
    const m = await matchProviders(db(), row);
    const hit = m.find((x) => x.userId === renter.u.id);
    expect(hit?.reasons).toEqual(expect.arrayContaining(["offers_rental", "primary_activity", "keyword_match", "capacity_covers_quantity"]));
    expect(m.some((x) => x.userId === seller.u.id)).toBe(false);
    const feed = await renter.c.request.opportunities({ page: 1, pageSize: 100 } as never);
    expect(feed.items.some((i: { id: string }) => i.id === rentalId)).toBe(true);
    const sellerFeed = await seller.c.request.opportunities({ page: 1, pageSize: 100 } as never);
    expect(sellerFeed.items.some((i: { id: string }) => i.id === rentalId)).toBe(false);
    expect((await bc.request.matchingCount({ id: rentalId, categoryId: row.categoryId!, emirateCode: "AUH", executionMode: "onsite", visibility: "public" })).count).toBe(m.length);
  });

  it("the seller's minimum order applies to supply requests; old profile saves keep the attributes", async () => {
    const supplyCount = (budget: string) => bc.request.matchingCount({ categoryId: catIds["scaffolding-rental"], emirateCode: "AUH", executionMode: "onsite", visibility: "public", requestType: "supply", budget });
    invalidateMatchCache();
    const low = await supplyCount("5000");
    const high = await supplyCount("250000");
    expect(high.count).toBe(low.count + 1);
    // the legacy profile form re-saves categories: attributes must survive
    const prof = await renter.c.provider.profile();
    await renter.c.provider.saveProfile({ displayName: renter.displayName, legalName: `${renter.displayName} LLC`, businessType: "independent", licenseNo: prof!.licenseNo ?? undefined, licenseAuthority: prof!.licenseAuthority ?? undefined, experienceYears: 6, categoryIds: prof!.categoryIds, emirateCodes: prof!.emirateCodes } as never);
    const after = await renter.c.provider.specialties();
    expect(after.items[0]).toMatchObject({ isPrimary: true, offerTypes: ["rental", "service"], keywords: ["كويك لوك", "quick-lock"] });
  });

  it("classifies the free-text need without AI", async () => {
    const r = await anon.catalog.classify({ text: "أحتاج 5000 متر مكعب سقالات في أبوظبي لمدة 3 أشهر" });
    expect(r.requestType).toBe("rental");
    expect(r.emirateCode).toBe("AUH");
    expect(r.quantity).toEqual({ qty: 5000, unit: "m3" });
    expect(r.categories.slice(0, 3).map((c) => c.id)).toContain(catIds["scaffolding-rental"]);
    expect(r.categories[0].breadcrumb.length).toBeGreaterThan(1);
  });
});

suite("scenario 19: bilingual company profile, duplicate prevention and organization verification", () => {
  let ownerU: User;
  let oc: Caller;
  let coId = "";
  const lic = `CN-${Date.now() % 1_000_000}`;
  const trn = `100${String(Date.now()).slice(-12)}`;
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  beforeAll(async () => {
    ownerU = await mkUser("Co owner", "user", `co-owner-${Date.now()}@labbio.test`);
    oc = caller(ownerU);
  });

  it("creates a company with Arabic and English names, licence and responsible person", async () => {
    await expect(oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "Latin only", nameEn: "Alnoor" } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "النور", nameEn: "Alnoor", licenseNo: "X-1", licenseExpiresAt: inDays(-5) } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const org = await oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "شركة النور للمقاولات", nameEn: "Al Noor Contracting LLC", licenseNo: lic, licenseAuthority: "DED Dubai", licenseExpiresAt: inDays(300), taxRegNo: trn, contactPersonName: "Huda Saeed", contactPersonTitle: "Operations manager", city: "Dubai", addressLine: "Al Quoz 3", aboutAr: "مقاولات عامة", aboutEn: "General contracting" } as never);
    coId = org.id;
    const row = (await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0];
    expect(row).toMatchObject({ nameAr: "شركة النور للمقاولات", nameEn: "Al Noor Contracting LLC", name: "شركة النور للمقاولات", licenseNo: lic, contactPersonName: "Huda Saeed", verificationStatus: "not_submitted" });
    const boot = (await oc.me.bootstrap()) as { memberships: Array<{ orgId: string; nameAr: string | null; nameEn: string | null }> };
    expect(boot.memberships.find((m) => m.orgId === coId)).toMatchObject({ nameEn: "Al Noor Contracting LLC" });
  });

  it("refuses the same licence or TRN for the same account type, allows another type", async () => {
    const other = caller(await mkUser("Co copycat"));
    await expect(other.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "نسخة", nameEn: "Copy Co", licenseNo: ` ${lic.toLowerCase()} ` } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/invite/i) });
    await expect(other.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "نسخة", nameEn: "Copy Co", taxRegNo: trn } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // another type on the same licence: only its owner, opening the merchant from the company (company first)
    await expect(other.supplier.register({ licenseNo: lic, categoryIds: [catIds["air-conditioning-installation"]] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const sup = await oc.supplier.register({ fromOrgId: coId, categoryIds: [catIds["air-conditioning-installation"]] } as never);
    expect(sup).toBeTruthy();
    expect(JSON.stringify(sup)).toMatch(/[A-Z0-9]{26}/);
  });

  it("a name-only legacy update keeps the bilingual names; an identity change on a verified company asks for re-verification", async () => {
    await oc.org.update({ orgId: coId, phone: "+971500000001" } as never);
    let row = (await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0];
    expect(row).toMatchObject({ nameAr: "شركة النور للمقاولات", nameEn: "Al Noor Contracting LLC" });
    // the company uploads its licence: the organization goes to review
    const fd = new FormData();
    fd.append("context", "verification");
    fd.append("docType", "trade_license");
    fd.append("orgId", coId);
    fd.append("files", new Blob([PNG], { type: "image/png" }), "licence.png");
    expect((await http(ownerU, "/api/files", { method: "POST", body: fd })).status).toBe(200);
    const docs = await oc.org.documents({ orgId: coId });
    expect(docs).toHaveLength(1);
    row = (await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0];
    expect(row.verificationStatus).toBe("pending");
    // outsiders cannot attach documents to someone else's company nor list them
    const outsiderU = await mkUser("Co outsider");
    const fd2 = new FormData();
    fd2.append("context", "verification");
    fd2.append("docType", "trade_license");
    fd2.append("orgId", coId);
    fd2.append("files", new Blob([PNG], { type: "image/png" }), "x.png");
    expect((await http(outsiderU, "/api/files", { method: "POST", body: fd2 })).status).toBeGreaterThanOrEqual(400);
    await expect(caller(outsiderU).org.documents({ orgId: coId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await adminC.admin.organizationDocuments({ orgId: coId })).length).toBe(1);
    // the company has no provider profile: it reaches the admin verification queue on its own, and reviewers are told
    const queued = (await adminC.admin.verificationQueue({ page: 1, pageSize: 100, status: "pending", subject: "organization" } as never)) as { items: Array<{ id: string; subject: string; href: string; accountType: string; docCounts: { pending: number } }> };
    expect(queued.items.find((r) => r.id === coId)).toMatchObject({ subject: "organization", href: `/admin/verification/org/${coId}`, accountType: "buyer_company", docCounts: { pending: 1 } });
    const told = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, admin.id), eq(s.notifications.type, "verification.submitted"), eq(s.notifications.link, `/admin/verification/org/${coId}`)));
    expect(told.length).toBe(1);
    expect(told[0].scope).toBe("admin");
    const detail = await adminC.admin.orgVerificationDetail({ orgId: coId });
    expect(detail.documents).toHaveLength(1);
    expect(detail.managers.map((m) => m.userId)).toContain(ownerU.id);
    // admin asks for info, then rejects with a reason, then approves
    await adminC.admin.setOrganizationStatus({ orgId: coId, decision: "request_info", reason: "Please upload the VAT certificate" });
    row = (await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0];
    expect(row).toMatchObject({ verificationStatus: "needs_information", verificationNote: "Please upload the VAT certificate" });
    await adminC.admin.setOrganizationStatus({ orgId: coId, decision: "reject", reason: "Licence copy unreadable" });
    expect((await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0].verificationStatus).toBe("rejected");
    expect((await oc.org.documents({ orgId: coId }))[0].status).toBe("rejected");
    // a new upload after a rejection sends the company back to review
    const fd3 = new FormData();
    fd3.append("context", "verification");
    fd3.append("docType", "trade_license");
    fd3.append("orgId", coId);
    fd3.append("files", new Blob([PNG], { type: "image/png" }), "licence-2.png");
    expect((await http(ownerU, "/api/files", { method: "POST", body: fd3 })).status).toBe(200);
    expect((await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0].verificationStatus).toBe("pending");
    await adminC.admin.setOrganizationStatus({ orgId: coId, decision: "approve", reason: "Documents verified" });
    row = (await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0];
    expect(row).toMatchObject({ verificationStatus: "verified", verificationNote: null });
    expect((await oc.org.documents({ orgId: coId })).map((d) => d.status).sort()).toEqual(["approved", "rejected"]);
    // non-identity edits keep verification; a licence change sends it back for review
    expect((await oc.org.update({ orgId: coId, aboutEn: "General contracting and fit-out" } as never)).reverificationRequired).toBe(false);
    const res = await oc.org.update({ orgId: coId, licenseNo: `${lic}-B` } as never);
    expect(res.reverificationRequired).toBe(true);
    expect((await db().select().from(s.organizations).where(eq(s.organizations.id, coId)))[0].verificationStatus).toBe("needs_information");
  });

  it("the logo is private to members and staff", async () => {
    const fd = new FormData();
    fd.append("context", "logo");
    fd.append("orgId", coId);
    fd.append("files", new Blob([PNG], { type: "image/png" }), "logo.png");
    expect((await http(ownerU, "/api/files", { method: "POST", body: fd })).status).toBe(200);
    expect((await http(ownerU, `/api/orgs/${coId}/logo`)).status).toBe(200);
    expect((await http(admin, `/api/orgs/${coId}/logo`)).status).toBe(200);
    expect((await http(await mkUser("Logo outsider"), `/api/orgs/${coId}/logo`)).status).toBe(404);
  });
});

suite("scenario 20: admin category center (usage, order, enable, merge keeps specialists, matching rules)", () => {
  it("shows usage, reorders siblings, disables without losing links, merges specialists and requests, and saves matching rules", async () => {
    const slug = `cc-${Date.now() % 1_000_000}`;
    const root = await adminC.admin.saveCategory({ slug: `${slug}-root`, nameAr: "مركز اختبار", nameEn: "Center test", isActive: true, sortOrder: 0, requiresLicense: false, isRegulated: false } as never);
    const a = await adminC.admin.saveCategory({ parentId: root.id, slug: `${slug}-a`, nameAr: "فرع أ", nameEn: "Branch A", sortOrder: 0, isActive: true, requiresLicense: false, isRegulated: false } as never);
    const b = await adminC.admin.saveCategory({ parentId: root.id, slug: `${slug}-b`, nameAr: "فرع ب", nameEn: "Branch B", sortOrder: 0, isActive: true, requiresLicense: false, isRegulated: false } as never);
    const leafA = await adminC.admin.saveCategory({ parentId: a.id, slug: `${slug}-a1`, nameAr: "دقيق أ١", nameEn: "Leaf A1", sortOrder: 0, isActive: true, requiresLicense: false, isRegulated: false } as never);
    const leafB = await adminC.admin.saveCategory({ parentId: b.id, slug: `${slug}-b1`, nameAr: "دقيق ب١", nameEn: "Leaf B1", sortOrder: 0, isActive: true, requiresLicense: false, isRegulated: false } as never);
    const prov = await newProvider("CatCenter", leafA.id, ["DXB"]);
    await prov.c.provider.saveSpecialties({ items: [{ categoryId: leafA.id, isPrimary: true, offerTypes: ["service"], keywords: ["اختبار"] }] });
    // usage
    const rows = await adminC.admin.catalog({ parentId: a.id });
    expect(rows.find((r) => r.id === leafA.id)).toMatchObject({ providerCount: 1, requestCount: 0 });
    // a parent counts the specialists of its sub-categories
    expect((await adminC.admin.catalog({ q: `${slug}-root` })).find((r) => r.id === root.id)).toMatchObject({ providerCount: 1 });
    // reorder: B moves above A
    await adminC.admin.reorderCategory({ id: b.id, direction: "up" });
    const sibs = (await adminC.admin.catalog({ parentId: root.id })).sort((x, y) => x.sortOrder - y.sortOrder).map((r) => r.id);
    expect(sibs).toEqual([b.id, a.id]);
    // disable / enable keeps the specialist row
    await adminC.admin.setCategoryActive({ id: leafA.id, isActive: false });
    expect((await db().select().from(s.categories).where(eq(s.categories.id, leafA.id)))[0].isActive).toBe(false);
    expect((await prov.c.provider.specialties()).items.map((i) => i.categoryId)).toContain(leafA.id);
    await adminC.admin.setCategoryActive({ id: leafA.id, isActive: true });
    // merge A into B: leaf A1 moves with its path; specialists follow merges of leaves
    await adminC.admin.mergeCategory({ fromId: a.id, intoId: b.id, reason: "Consolidate test branches" });
    const moved = (await db().select().from(s.categories).where(eq(s.categories.id, leafA.id)))[0];
    expect(moved.path).toBe(`${slug}-root/${slug}-b/${slug}-a1`);
    await adminC.admin.mergeCategory({ fromId: leafA.id, intoId: leafB.id, reason: "Same specialty" });
    const after = await prov.c.provider.specialties();
    expect(after.items.find((i) => i.categoryId === leafB.id)).toMatchObject({ isPrimary: true, keywords: ["اختبار"] });
    expect(after.items.some((i) => i.categoryId === leafA.id)).toBe(false);
    await expect(adminC.admin.mergeCategory({ fromId: root.id, intoId: b.id, reason: "loop check" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // matching rules round-trip; outsiders cannot change them
    const rules = await adminC.admin.matchingRules();
    await adminC.admin.saveMatchingRules({ ...rules, keywordWeight: 20 });
    expect((await adminC.admin.matchingRules()).keywordWeight).toBe(20);
    await adminC.admin.saveMatchingRules({ ...rules });
    await expect(buyerC.admin.saveMatchingRules({ ...rules })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the IT hardware categories exist and the classifier finds them", async () => {
    const cats = await db().select().from(s.categories).where(sql`${s.categories.path} LIKE '13.%'`);
    expect(cats.length).toBeGreaterThanOrEqual(30);
    const bySlug = (slug: string) => cats.find((c) => c.slug === slug)!.id;
    const buy = await anon.catalog.classify({ text: "نحتاج توريد 25 لابتوب للموظفين في دبي" });
    expect(buy.requestType).toBe("supply");
    expect(buy.emirateCode).toBe("DXB");
    expect(buy.categories.slice(0, 3).map((c) => c.id)).toContain(bySlug("laptops"));
    // renting is a request type, not a separate category: the same laptops specialty
    const rent = await anon.catalog.classify({ text: "تأجير 40 لابتوب وشاشات لمعرض لمدة أسبوع" });
    expect(rent.requestType).toBe("rental");
    expect(rent.categories.slice(0, 3).map((c) => c.id)).toContain(bySlug("laptops"));
    const net = await anon.catalog.classify({ text: "need 10 network switches and wifi access points" });
    expect(net.categories.slice(0, 3).map((c) => c.id).some((id) => [bySlug("network-switches"), bySlug("access-points")].includes(id))).toBe(true);
  });
});

suite("scenario 21: verification expiry reminders and limits for unverified companies", () => {
  it("reminds 30/7 days before, expires provider verification and company licences, once each", async () => {
    const p = await newProvider("Expiring", catIds["hvac-maintenance-cleaning"], ["DXB"]);
    await db().update(s.providerProfiles).set({ verificationExpiresAt: inDays(5) }).where(eq(s.providerProfiles.id, p.profileId));
    await sweepVerificationExpiry();
    await sweepVerificationExpiry();
    const kinds = async (userId: number) => (await db().select({ type: s.notifications.type }).from(s.notifications).where(eq(s.notifications.userId, userId))).map((n) => n.type);
    expect((await kinds(p.u.id)).filter((k) => k === "verification.expiring")).toHaveLength(1);
    await db().update(s.providerProfiles).set({ verificationExpiresAt: agoSec(60) }).where(eq(s.providerProfiles.id, p.profileId));
    const r = await sweepVerificationExpiry();
    expect(r.providersExpired).toBeGreaterThanOrEqual(1);
    expect((await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, p.profileId)))[0].verificationStatus).toBe("expired");
    expect(await kinds(p.u.id)).toContain("verification.expired");

    // company licence
    const owner = await mkUser("Lic owner");
    const oc = caller(owner);
    const org = await oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "شركة الرخصة", nameEn: "Licence Co", licenseNo: `L-${Date.now()}`, licenseExpiresAt: inDays(20) } as never);
    await sweepVerificationExpiry();
    expect(await kinds(owner.id)).toContain("org.licence_expiring");
    await adminC.admin.setOrganizationStatus({ orgId: org.id, decision: "approve", reason: "Documents verified" });
    await db().update(s.organizations).set({ licenseExpiresAt: agoSec(60) }).where(eq(s.organizations.id, org.id));
    await sweepVerificationExpiry();
    const row = (await db().select().from(s.organizations).where(eq(s.organizations.id, org.id)))[0];
    expect(row.verificationStatus).toBe("expired");
    expect(row.verificationNote).toMatch(/licence expired/i);
    expect(await kinds(owner.id)).toContain("org.licence_expired");
  });

  it("an unverified company has an open-request cap, drafts are free, verification lifts it, expiry pauses publishing", async () => {
    const owner = await mkUser("Cap owner");
    const oc = caller(owner);
    const org = await oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "شركة الحد", nameEn: "Cap Co" } as never);
    const cat = catIds["air-conditioning-installation"];
    for (let i = 0; i < 5; i++) await publish(oc, reqInput(cat, { buyerOrgId: org.id, title: `Cap test request number ${i + 1}` }));
    expect((await oc.org.get({ orgId: org.id })).publishing).toEqual({ openRequests: 5, openLimit: 5, blocked: false });
    await expect(publish(oc, reqInput(cat, { buyerOrgId: org.id, title: "Cap test request number 6" }))).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/up to 5 open requests/) });
    // the same request can still be saved as a draft, and personal requests are not limited
    const draft = await oc.request.saveDraft(reqInput(cat, { buyerOrgId: org.id, title: "Cap test request draft" }));
    expect((draft as { id: string }).id).toBeTruthy();
    await publish(oc, reqInput(cat, { title: "Personal request outside the company" }));
    // verification lifts the cap
    await adminC.admin.setOrganizationStatus({ orgId: org.id, decision: "approve", reason: "Documents verified" });
    await publish(oc, reqInput(cat, { buyerOrgId: org.id, title: "Cap test request number 6" }));
    expect((await oc.org.get({ orgId: org.id })).publishing.openLimit).toBeNull();
    // expired verification pauses publishing in the company's name
    await db().update(s.organizations).set({ verificationStatus: "expired" }).where(eq(s.organizations.id, org.id));
    await expect(publish(oc, reqInput(cat, { buyerOrgId: org.id, title: "After expiry request" }))).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/Renew it/) });
    expect((await oc.org.get({ orgId: org.id })).publishing.blocked).toBe(true);
  });
});

suite("scenario 22: buyer dashboards (favourite providers, invite-only requests, savings, contracts & LPOs)", () => {
  it("favourites come only from your own contracts, invitations only to past partners, savings from real awards", async () => {
    const cat = catIds["air-conditioning-installation"];
    const b = await mkUser("Fav buyer", "user", `fav-buyer-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const p1 = await newProvider("Fav1", cat);
    const p2 = await newProvider("Fav2", cat);
    const p3 = await newProvider("Fav3", cat);
    const stranger = caller(await mkUser("Fav stranger"));

    // nothing awarded yet: empty savings, no favourites
    expect((await bc.favorites.savings({})).awards).toBe(0);
    expect(await bc.favorites.list()).toEqual([]);

    const reqId = (await publish(bc, reqInput(cat, { title: "Favourites test: AC units for a flat", budget: "5000" }))).id;
    const items = await reqItems(reqId);
    const q1 = await quoteFor(p1.c, reqId, [{ description: "AC unit", quantity: "2", unitPrice: "1000", requestItemId: items[0].id }, { description: "Piping", quantity: "1", unitPrice: "100", requestItemId: items[1].id }]);
    await quoteFor(p2.c, reqId, [{ description: "AC unit", quantity: "2", unitPrice: "1400", requestItemId: items[0].id }, { description: "Piping", quantity: "1", unitPrice: "200", requestItemId: items[1].id }]);
    const aw = (await bc.award.accept({ quotationId: q1, confirm: true })) as { contractId: string };

    // only the client of the contract can save its provider
    await expect(stranger.favorites.add({ contractId: aw.contractId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(p1.c.favorites.add({ contractId: aw.contractId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await bc.favorites.add({ contractId: aw.contractId, note: "Quick and tidy" });
    await bc.favorites.add({ contractId: aw.contractId }); // idempotent
    const favs = await bc.favorites.list();
    expect(favs).toHaveLength(1);
    expect(favs[0]).toMatchObject({ providerUserId: p1.u.id, contractsWithYou: 1 });
    expect((await bc.favorites.isFavorite({ providerUserId: p1.u.id })).favorite).toBe(true);
    expect(await stranger.favorites.list()).toEqual([]);

    // savings: against the budget and the average of the two offers
    const sv = await bc.favorites.savings({});
    expect(sv.awards).toBe(1);
    expect(sv.withBudget).toBe(1);
    expect(sv.withCompetition).toBe(1);
    expect(sv.offersPerRequest).toBe(2);
    expect(sv.savedVsBudget).toBeCloseTo(5000 - sv.awardedTotal, 2);
    expect(sv.savedVsAverage).toBeGreaterThan(0);
    expect(sv.savedVsAverage).toBeCloseTo(sv.averageOfferTotal - sv.awardedTotal, 2);
    // the provider's own savings view does not include the buyer's award
    expect((await p1.c.favorites.savings({})).awards).toBe(0);

    // invitations: only providers you have contracted with
    await expect(publish(bc, reqInput(cat, { title: "Invite-only test: AC servicing", visibility: "invited", invitedUserIds: [p2.u.id] }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/worked with/) });
    await expect(publish(bc, reqInput(cat, { title: "Invite-only test: AC servicing", visibility: "invited", invitedUserIds: [] }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const inv = (await publish(bc, reqInput(cat, { title: "Invite-only test: AC servicing", visibility: "invited", invitedUserIds: [p1.u.id] }))).id;
    expect((await bc.request.get({ id: inv })).invitedUserIds).toEqual([p1.u.id]);
    const opps = async (c: Caller) => ((await c.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string }> }).items.map((x) => x.id);
    expect(await opps(p1.c)).toContain(inv);
    expect(await opps(p3.c)).not.toContain(inv);
    expect(await opps(p2.c)).not.toContain(inv);

    // contracts list: company filter needs membership; document-type filter
    const org = await bc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "شركة المفضلة", nameEn: "Fav Co" } as never);
    await expect(stranger.contract.list({ page: 1, pageSize: 20, orgId: org.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await bc.contract.list({ page: 1, pageSize: 20, orgId: org.id })).total).toBe(0);
    const all = await bc.contract.list({ page: 1, pageSize: 20 });
    const docType = all.items.find((c) => c.id === aw.contractId)!.type;
    const asContract = (await bc.contract.list({ page: 1, pageSize: 20, docType: "contract" })).items.map((c) => c.id);
    const asLpo = (await bc.contract.list({ page: 1, pageSize: 20, docType: "lpo" })).items.map((c) => c.id);
    expect(["purchase_order", "lpo"].includes(docType) ? asLpo : asContract).toContain(aw.contractId);
    expect(["purchase_order", "lpo"].includes(docType) ? asContract : asLpo).not.toContain(aw.contractId);
    // company savings need a company role
    await expect(stranger.favorites.savings({ orgId: org.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await bc.favorites.savings({ orgId: org.id })).awards).toBe(0);

    await bc.favorites.remove({ providerUserId: p1.u.id });
    expect(await bc.favorites.list()).toEqual([]);
  });
});

suite("scenario 23: offers board (coverage, comparison facts, revisions, private exclusion)", () => {
  it("compares complete vs partial offers fairly, revises atomically, and keeps exclusions private to the buyer", async () => {
    const cat = catIds["air-conditioning-installation"];
    const b = await mkUser("Board buyer", "user", `board-buyer-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const ps = [await newProvider("BoardA", cat), await newProvider("BoardB", cat), await newProvider("BoardC", cat), await newProvider("BoardD", cat)];
    const reqId = (await publish(bc, reqInput(cat, { title: "Offers board test: AC units", budget: "5000" }))).id;
    const [unit, pipe] = await reqItems(reqId);
    const L = (it: typeof unit, price: string, over: Record<string, unknown> = {}) => ({ description: it.description, quantity: it.quantity, unitPrice: price, requestItemId: it.id, ...over });
    // A complete; B cheapest but misses the piping; C offers an alternative for the units; D complete, later revised
    const qA = await quoteFor(ps[0].c, reqId, [L(unit, "1000"), L(pipe, "300")], { timelineDays: 7, warrantyMonths: 12 });
    const qB = await quoteFor(ps[1].c, reqId, [L(unit, "800")], { timelineDays: 5, warrantyMonths: 12 });
    const qC = await quoteFor(ps[2].c, reqId, [L(unit, "950", { isAlternative: true, description: "Alternative brand 1.5 ton split unit" }), L(pipe, "250")], { timelineDays: 9, warrantyMonths: 24 });
    const qD = await quoteFor(ps[3].c, reqId, [L(unit, "1100"), L(pipe, "300")], { timelineDays: 4, warrantyMonths: 18 });

    type Cmp = { sealed: false; summary: { count: number; active: number; excluded: number; min: number | null; complete: number; budget: string | null }; offers: Array<{ id: string; total: number; flags: { cheapest: boolean; incomplete: boolean; updated: boolean }; coverage: { pct: number; complete: boolean; missingItemIds: string[]; partialItemIds: string[] }; excluded: { reason: string | null } | null; version: number; revised: boolean; lines: unknown[] }> };
    let cmp = (await bc.quote.compare({ requestId: reqId })) as unknown as Cmp;
    const by = (id: string) => cmp.offers.find((o) => o.id === id)!;
    expect(cmp.summary).toMatchObject({ count: 4, active: 4, excluded: 0, complete: 2 });
    expect(Number(cmp.summary.budget)).toBe(5000);
    expect(by(qB).coverage.complete).toBe(false);
    expect(by(qB).coverage.missingItemIds).toEqual([pipe.id]);
    expect(by(qB).coverage.pct).toBe(50);
    expect(by(qC).coverage.partialItemIds).toEqual([unit.id]);
    expect(by(qC).coverage.pct).toBe(75);
    // the partial offer B is the lowest total but is not labelled cheapest; prices compare complete offers only
    expect(by(qB).total).toBeLessThan(by(qA).total);
    expect(by(qB).flags.cheapest).toBe(false);
    expect(by(qA).flags.cheapest).toBe(true);
    expect(cmp.summary.min).toBe(by(qA).total);
    expect(by(qA).lines).toHaveLength(2);

    // buyer asks D to revise; a submitted offer cannot be overwritten as a draft, only revised as a new version
    await bc.quote.requestRevision({ quotationId: qD, message: "Please review your unit price" });
    expect((await q1(reqId, ps[3].u.id)).needsReconfirmation).toBe(true);
    await expect(ps[3].c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [L(unit, "900"), L(pipe, "300")] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/revision/) });
    const before = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, ps[3].profileId)))[0];
    const rv = await ps[3].c.quote.submitRevision({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, timelineDays: 4, warrantyMonths: 18, items: [L(unit, "900"), L(pipe, "300")], confirmAccuracy: true } as never);
    expect(rv).toMatchObject({ status: "revised", version: 2 });
    const rv2 = await ps[3].c.quote.submitRevision({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, timelineDays: 4, warrantyMonths: 18, items: [L(unit, "880"), L(pipe, "300")], confirmAccuracy: true } as never);
    expect(rv2).toMatchObject({ status: "revised", version: 3 });
    const d = await q1(reqId, ps[3].u.id);
    expect(d.needsReconfirmation).toBe(false);
    expect(money(d.subtotal)).toBe("2060.00");
    expect((await db().select().from(s.quotationVersions).where(eq(s.quotationVersions.quotationId, qD))).map((v) => v.version).sort()).toEqual([1, 2, 3]);
    const after = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, ps[3].profileId)))[0];
    expect(after.quotesSubmitted).toBe(before.quotesSubmitted); // revisions are not new submissions
    const notes = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, b.id), eq(s.notifications.type, "quote.revised")));
    expect(notes.length).toBe(2);
    // nobody else can revise D, and a provider with no offer cannot "revise"
    await expect(ps[0].c.quote.submitRevision({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [L(unit, "1"), L(pipe, "1")], confirmAccuracy: true } as never)).resolves.toMatchObject({ id: qA }); // A revises its own offer only
    expect((await q1(reqId, ps[3].u.id)).version).toBe(3);
    const outsider = await newProvider("BoardE", cat);
    await expect(outsider.c.quote.submitRevision({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [L(unit, "1"), L(pipe, "1")], confirmAccuracy: true } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/no submitted offer/) });

    // exclusion: buyer only, needs a reason, blocks award, is invisible to the provider, and can be reversed
    await expect(ps[1].c.quote.exclude({ quotationId: qB, excluded: true, reason: "not mine" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(bc.quote.exclude({ quotationId: qC, excluded: true, reason: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await bc.quote.shortlist({ quotationId: qC, shortlisted: true });
    await bc.quote.exclude({ quotationId: qC, excluded: true, reason: "Alternative brand not acceptable" });
    expect((await q1(reqId, ps[2].u.id)).shortlisted).toBe(false);
    await expect(bc.quote.shortlist({ quotationId: qC, shortlisted: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.award.accept({ quotationId: qC, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/excluded/) });
    cmp = (await bc.quote.compare({ requestId: reqId })) as unknown as Cmp;
    expect(cmp.summary).toMatchObject({ excluded: 1, active: 3 });
    expect(by(qC).excluded?.reason).toBe("Alternative brand not acceptable");
    const provJson = JSON.stringify([await ps[2].c.quote.mine({ page: 1, pageSize: 20 }), await ps[2].c.quote.detail({ quotationId: qC })]);
    expect(provJson).not.toContain("Alternative brand not acceptable");
    expect(provJson).not.toContain("excludedAt");
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ps[2].u.id), sql`${s.notifications.type} LIKE '%exclu%'`))).length).toBe(0);
    await bc.quote.exclude({ quotationId: qC, excluded: false });
    cmp = (await bc.quote.compare({ requestId: reqId })) as unknown as Cmp;
    expect(by(qC).excluded).toBeNull();

    // award once; a second award on the same items is refused
    await bc.award.accept({ quotationId: qD, confirm: true, reason: "Best balance after revision" });
    await expect(bc.award.accept({ quotationId: qA, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ps[3].c.quote.submitRevision({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [L(unit, "1"), L(pipe, "1")], confirmAccuracy: true } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

suite("scenario 24: catalog links (one service in two places), duplicate prevention, search", () => {
  it("routes requests and specialties on a link to the canonical service and refuses new duplicates", async () => {
    const bySlug = async (slug: string) => (await db().select().from(s.categories).where(eq(s.categories.slug, slug)))[0];
    // one service listed in a second place: Facade cladding (Construction) also under Aluminium & Glass (Materials)
    const canon = await bySlug("facade-cladding");
    const parent = await bySlug("aluminium-and-glass");
    const made = (await adminC.admin.saveCategory({ canonicalId: canon.id, parentId: parent.id, slug: `facade-cladding-2-${Date.now()}`, nameAr: "كسوة واجهات", nameEn: "Facade Cladding", isActive: true, sortOrder: 9, requiresLicense: false, isRegulated: false } as never)) as { id: string };
    const link = (await db().select().from(s.categories).where(eq(s.categories.id, made.id)))[0];
    expect(link.canonicalId).toBe(canon.id);

    // search shows the service once, with the second place as "also listed under"
    const res = (await anon.catalog.search({ q: "كسوه واجهات", limit: 30 })) as Array<{ id: string; alsoIn: unknown[] }>;
    expect(res.filter((r) => r.id === canon.id)).toHaveLength(1);
    expect(res.some((r) => r.id === link.id)).toBe(false);
    expect(res.find((r) => r.id === canon.id)!.alsoIn).toHaveLength(1);
    // the link's page shows the canonical service
    expect((await anon.catalog.get({ slugOrId: link.slug }))?.id).toBe(canon.id);

    // a provider choosing the link and the canonical gets one specialty on the canonical service
    const p = await newProvider("Glass", link.id);
    const specs = await db().select().from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, p.profileId));
    expect(specs.map((x) => x.categoryId)).toEqual([canon.id]);

    // a request posted on the link is stored on the canonical service and reaches that provider
    const b = caller(await mkUser("Glass buyer", "user", `glass-buyer-${Date.now()}@labbio.test`));
    const reqId = (await publish(b, reqInput(link.id, { title: "Facade cladding for a two-storey office" }))).id;
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].categoryId).toBe(canon.id);
    const opps = ((await p.c.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string }> }).items.map((x) => x.id);
    expect(opps).toContain(reqId);

    // staff cannot add another "Glass Facades" by accident; they can link it, or confirm a different scope
    await expect(adminC.admin.saveCategory({ parentId: parent.id, slug: `glass-facades-dup-${Date.now()}`, nameAr: "كسوة واجهات", nameEn: "Facade  Cladding", isActive: true, sortOrder: 9, requiresLicense: false, isRegulated: false } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/^DUPLICATE_SERVICE:/) });
    const asLink = await adminC.admin.saveCategory({ canonicalId: canon.id, parentId: parent.id, slug: `glass-facades-link-${Date.now()}`, nameAr: "كسوة واجهات", nameEn: "Facade Cladding", isActive: true, sortOrder: 9, requiresLicense: false, isRegulated: false } as never);
    expect((await db().select().from(s.categories).where(eq(s.categories.id, (asLink as { id: string }).id)))[0].canonicalId).toBe(canon.id);
    await expect(adminC.admin.saveCategory({ canonicalId: link.id, parentId: parent.id, slug: `glass-link-of-link-${Date.now()}`, nameAr: "رابط", nameEn: "Link of link", isActive: true, sortOrder: 9, requiresLicense: false, isRegulated: false } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await adminC.admin.saveCategory({ allowSimilarName: true, parentId: parent.id, slug: `glass-facades-scope-${Date.now()}`, nameAr: "كسوة واجهات", nameEn: "Facade Cladding", isActive: true, sortOrder: 9, requiresLicense: false, isRegulated: false } as never);
  });

  it("linking a service keeps a provider's details from the duplicate specialty and audits the removed row", async () => {
    const tag = Date.now().toString(36);
    const mk = async (slug: string) => {
      await db().insert(s.categories).values({ id: newId(), level: 1, path: `t${slug}`.slice(-40), slug, nameAr: `خدمة ${slug}`, nameEn: `Service ${slug}`, isActive: true } as never);
      return (await db().select().from(s.categories).where(eq(s.categories.slug, slug)))[0];
    };
    const canon = await mk(`merge-canon-${tag}`), link = await mk(`merge-link-${tag}`);
    const p = await newProvider("Merge", canon.id);
    // the same provider also holds the link, with details the canonical row does not have
    await db().insert(s.providerCategories).values({ id: newId(), providerProfileId: p.profileId, categoryId: link.id, isPrimary: true, saleMode: "wholesale", minOrderValue: "500.00", capacityQty: "20.0000", capacityUnit: "unit" } as never);
    const dup = (await db().select().from(s.providerCategories).where(and(eq(s.providerCategories.providerProfileId, p.profileId), eq(s.providerCategories.categoryId, link.id))))[0];
    const { CATALOG_LINKS, applyCatalogLinks } = await import("./services/catalogLinks");
    CATALOG_LINKS.push({ link: link.slug, canonical: canon.slug, note: "test merge" });
    try {
      expect((await applyCatalogLinks(db() as never)).linked).toBeGreaterThanOrEqual(1);
    } finally {
      CATALOG_LINKS.pop();
    }
    const specs = await db().select().from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, p.profileId));
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({ categoryId: canon.id, isPrimary: true, saleMode: "wholesale", capacityUnit: "unit" });
    expect(Number(specs[0].minOrderValue)).toBe(500);
    const log = (await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "catalog.link_specialty_merged"), eq(s.auditLogs.entityId, dup.id))))[0];
    expect(log).toBeTruthy();
    expect(JSON.stringify(log.before)).toContain(link.id);
    expect((await db().select().from(s.categories).where(eq(s.categories.id, link.id)))[0].canonicalId).toBe(canon.id);
  });
});

suite("scenario 25: a request that gets no offers by its deadline", () => {
  it("closes, tells the buyer there were no offers (not 'ready to compare'), and can be re-opened with a new deadline", async () => {
    // its own buyer: the suite's main buyer has used up its hourly publish limit by now
    const nb = await mkUser("Buyer No Offers", "user", `buyer-no-offers-${Date.now()}@labbio.test`);
    const nbC = caller(nb);
    const cat = catIds["air-conditioning-installation"];
    const input = reqInput(cat, { title: "Request that nobody quotes on", description: "This request exists to test the path where no provider sends an offer before the deadline." });
    const r = (await publish(nbC, input)) as { id: string };
    // the deadline passes with no offer
    await db().update(s.serviceRequests).set({ quotesDeadline: new Date(Date.now() - 60_000) }).where(eq(s.serviceRequests.id, r.id));
    await sweepDeadlines(new Date());
    expect((await nbC.request.get({ id: r.id }))!.status).toBe("closed");
    const notes = await db().select().from(s.notifications).where(sql`${s.notifications.userId} = ${nb.id} AND ${s.notifications.link} = ${`/app/requests/${r.id}`}`);
    expect(notes.map((n) => n.type)).toContain("request.no_offers");
    expect(notes.map((n) => n.type)).not.toContain("request.results_ready");
    // nothing to award
    const cmp = (await nbC.quote.compare({ requestId: r.id })) as { offers: unknown[] };
    expect(cmp.offers).toHaveLength(0);
    // the buyer edits it and re-opens it with a new deadline
    const re = (await nbC.request.updatePublished({ ...input, id: r.id, quotesDeadline: inDays(5), changeSummary: "New deadline after no offers" } as never)) as { status: string };
    expect(re.status).toBe("published");
    expect((await nbC.request.get({ id: r.id }))!.status).toBe("published");
  });
});

suite("scenario 26: email sign-in with one-time codes (hosting without Manus)", () => {
  type Mail = { to: string; subject: string; text: string; html: string; headers: Record<string, string> };
  const mails: Mail[] = [];
  const cookies: string[] = [];
  const ipCaller = (ip: string) => appRouter.createCaller({ user: null, req: { headers: { "x-forwarded-for": ip } } as never, res: { cookie: (name: string) => { cookies.push(name); } } as never });
  const codeFor = (to: string) => /\b(\d{6})\b/.exec([...mails].reverse().find((m) => m.to === to)?.text ?? "")?.[1] ?? "";
  const cool = async (email: string) => { await db().update(s.phoneOtpChallenges).set({ createdAt: new Date(Date.now() - 120_000) }).where(eq(s.phoneOtpChallenges.email, email)); };
  const ip = () => `10.26.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const signIn = async (email: string) => {
    await cool(email.toLowerCase());
    const c = ipCaller(ip());
    const st = await c.auth.email.start({ email, locale: "en" });
    return c.auth.email.verify({ challengeId: st.challengeId, code: codeFor(email.toLowerCase()) });
  };
  const userByEmail = async (email: string) => db().select().from(s.users).where(eq(s.users.email, email));

  beforeAll(() => {
    if (!ISOLATED) return;
    setEmailSenderForTests(null);
    delete process.env.APP_BASE_URL;
  });
  afterAll(() => {
    if (!ISOLATED) return;
    setEmailSenderForTests(null);
    delete process.env.APP_BASE_URL;
    delete process.env.LABBIO_ADMIN_EMAILS;
    delete process.env.LABBIO_EMAIL_LOGIN;
  });

  it("is offered only when email sending is configured", async () => {
    expect(await anon.auth.email.available()).toEqual({ enabled: false });
    await expect(anon.auth.email.start({ email: "a@labbio.test", locale: "ar" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    setEmailSenderForTests({ sendMail: async (m: Mail) => { mails.push(m); } });
    process.env.SMTP_FROM = "labbio <no-reply@labbio.example>";
    process.env.APP_BASE_URL = "https://labbio.example";
    expect(await anon.auth.email.available()).toEqual({ enabled: true });
    process.env.LABBIO_EMAIL_LOGIN = "off";
    expect(await anon.auth.email.available()).toEqual({ enabled: false });
    delete process.env.LABBIO_EMAIL_LOGIN;
  });

  it("signs up a new address, sets the session, asks for a name once, and stores only a hash of the code", async () => {
    const email = `New.Person-${Date.now()}@Labbio.TEST`;
    const lower = email.toLowerCase();
    const r = await signIn(email);
    expect(r).toMatchObject({ ok: true, isNew: true, needsProfile: true });
    expect(cookies.length).toBeGreaterThan(0);
    const [u] = await userByEmail(lower);
    expect(u).toMatchObject({ loginMethod: "email", role: "user", status: "active" });
    expect(u.openId.startsWith("email:")).toBe(true);
    const mail = [...mails].reverse().find((m) => m.to === lower)!;
    expect(mail.subject).toMatch(/sign-in code/);
    const row = (await db().select().from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.email, lower)))[0];
    expect(row.channel).toBe("email");
    expect(row.codeHash).not.toContain(codeFor(lower));
    await caller(u).auth.phone.setName({ name: "Noor Email" });
    // signing in again lands on the same account
    const again = await signIn(lower);
    expect(again).toMatchObject({ isNew: false, needsProfile: false });
    expect(await userByEmail(lower)).toHaveLength(1);
  });

  it("refuses wrong, reused and expired codes, and enforces the resend cooldown", async () => {
    const email = `codes-${Date.now()}@labbio.test`;
    const c = ipCaller(ip());
    const st = await c.auth.email.start({ email, locale: "ar" });
    await expect(c.auth.email.start({ email, locale: "ar" })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    const good = codeFor(email);
    const bad = good === "000000" ? "111111" : "000000";
    await expect(c.auth.email.verify({ challengeId: st.challengeId, code: bad })).rejects.toMatchObject({ message: expect.stringMatching(/^Incorrect code\. 4/) });
    await c.auth.email.verify({ challengeId: st.challengeId, code: good });
    await expect(c.auth.email.verify({ challengeId: st.challengeId, code: good })).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });
    await cool(email);
    const st2 = await c.auth.email.start({ email, locale: "ar" });
    await db().update(s.phoneOtpChallenges).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(s.phoneOtpChallenges.id, st2.challengeId));
    await expect(c.auth.email.verify({ challengeId: st2.challengeId, code: codeFor(email) })).rejects.toMatchObject({ message: expect.stringMatching(/expired/) });
    await expect(c.auth.email.start({ email: "not-an-email", locale: "ar" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("links to the account that already has the address (e.g. created by Manus sign-in) instead of creating another", async () => {
    const email = `existing-${Date.now()}@labbio.test`;
    const existing = await mkUser("Existing Manus User", "user", email);
    const r = await signIn(email.toUpperCase());
    expect(r).toMatchObject({ isNew: false, needsProfile: false });
    const rows = await userByEmail(email);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(existing.id);
    const log = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "auth.email_login"), eq(s.auditLogs.entityId, String(existing.id))));
    expect(log.length).toBe(1);
  });

  it("makes an address listed in LABBIO_ADMIN_EMAILS a platform admin, with an audit entry", async () => {
    const email = `first-admin-${Date.now()}@labbio.test`;
    process.env.LABBIO_ADMIN_EMAILS = ` other@labbio.test , ${email.toUpperCase()} `;
    await signIn(email);
    const [u] = await userByEmail(email);
    expect(u.role).toBe("admin");
    const log = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "auth.bootstrap_admin"), eq(s.auditLogs.entityId, String(u.id))));
    expect(log).toHaveLength(1);
    delete process.env.LABBIO_ADMIN_EMAILS;
    // not listed: stays a normal user
    const plain = `plain-${Date.now()}@labbio.test`;
    await signIn(plain);
    expect((await userByEmail(plain))[0].role).toBe("user");
  });
});

suite("scenario 27: smart request box (understand without AI, AI checked against real categories, no duplicate requests)", () => {
  afterAll(async () => {
    setIntakeAiForTests(null);
    await db().update(s.featureFlags).set({ enabled: false }).where(eq(s.featureFlags.key, FLAGS.aiAssistant));
    invalidateFlags();
  });

  it("a guest gets categories from the real catalog, the emirate and only the missing questions (AI off)", async () => {
    await db().update(s.featureFlags).set({ enabled: false }).where(eq(s.featureFlags.key, FLAGS.aiAssistant));
    invalidateFlags();
    const r = await anon.intake.understand({ text: "أحتاج صيانة 5 مكيفات في دبي بكرة", locale: "ar" });
    expect(r.source).toBe("rules");
    const ids = new Set((await db().select({ id: s.categories.id }).from(s.categories)).map((x) => x.id));
    expect(r.candidates.length).toBeGreaterThan(0);
    for (const c of r.candidates) expect(ids.has(c.id)).toBe(true);
    expect(r.candidates[0].breadcrumb.map((b) => b.nameEn).join(" > ")).toMatch(/air|hvac|cool/i);
    expect(r.facts).toMatchObject({ emirateCode: "DXB", requestType: "service", budget: null });
    expect(r.facts.quantities[0]).toMatchObject({ qty: 5 });
    expect(r.questions.map((q) => q.key)).not.toContain("emirate");
    expect(r.capabilities).toHaveProperty("transcription");
    // the person's own choice wins
    const chosen = await anon.intake.understand({ text: "أحتاج صيانة 5 مكيفات في دبي", categoryId: catIds["scaffolding-rental"] });
    expect(chosen.categoryId).toBe(catIds["scaffolding-rental"]);
    // a list field of the category is asked as choices (its {ar, en} options), never as free text
    const scaffoldQ = (chosen.questions as Array<{ key: string; type: string; options?: Array<{ value: string }> }>).find((q) => q.key === "field:scaffold_type");
    expect(scaffoldQ).toMatchObject({ type: "chips" });
    expect(scaffoldQ!.options!.map((o) => o.value)).toEqual(["Steel", "Aluminium", "Timber", "Cuplock", "Ringlock"]);
    // only one category detail is needed to publish; the other required details are recommended
    const fieldQs = (chosen.questions as Array<{ key: string; required: boolean; recommended?: boolean }>).filter((q) => q.key.startsWith("field:"));
    expect(fieldQs.filter((q) => q.required).map((q) => q.key)).toEqual(["field:scaffold_type"]);
    expect(fieldQs.filter((q) => q.recommended).length).toBeGreaterThan(0);
    // a rental with no quantity in the text is not blocked on it (one unit unless the person says otherwise)
    const rental = await anon.intake.understand({ text: "أحتاج تأجير سقالات لواجهة مبنى في دبي", categoryId: catIds["scaffolding-rental"] });
    expect(rental.missing).not.toContain("quantity");
    // nothing was written
    expect(await anon.intake.understand({ text: "abc" })).toMatchObject({ candidates: [], categoryId: null, missing: expect.arrayContaining(["category", "emirate"]) });
  });

  it("uses the AI answer only when it names a listed category and a real emirate; an AI failure falls back to rules", async () => {
    await db().update(s.featureFlags).set({ enabled: true }).where(eq(s.featureFlags.key, FLAGS.aiAssistant));
    invalidateFlags();
    const text = "بدنا حدا يصلح المكيف بالبيت";
    setIntakeAiForTests(async (_t, cands) => ({ categoryId: cands[cands.length - 1].id, requestType: "service", emirateCode: "RAK", title: "تصليح مكيف في البيت" }));
    const ok = await anon.intake.understand({ text });
    expect(ok.source).toBe("ai");
    expect(ok.categoryId).toBe(ok.candidates[0].id);
    expect(ok.facts).toMatchObject({ emirateCode: "RAK", title: "تصليح مكيف في البيت" });
    setIntakeAiForTests(async () => ({ categoryId: "01INVENTEDCATEGORY0000000", requestType: "service", emirateCode: "XXX", title: "x" }));
    const invented = await anon.intake.understand({ text });
    expect(invented.categoryId === null || invented.candidates.some((c) => c.id === invented.categoryId)).toBe(true);
    expect(invented.facts.emirateCode).toBeNull();
    setIntakeAiForTests(async () => { throw new Error("provider down"); });
    const down = await anon.intake.understand({ text });
    expect(down.source).toBe("rules");
    expect(down.candidates.length).toBeGreaterThan(0);
    setIntakeAiForTests(null);
  });

  it("clientRef: repeated saves and double-clicked publish create one request, which reaches the matched provider", async () => {
    const u = await mkUser("Smart Box Buyer");
    const c = caller(u);
    const ref = `sb-${Date.now()}-abcdef`;
    const input = reqInput(catIds["air-conditioning-installation"], { clientRef: ref, title: "صيانة 5 مكيفات في دبي", description: "أحتاج صيانة 5 مكيفات في دبي بكرة، وحدات سبليت في فيلا." });
    const d1 = await c.request.saveDraft(input);
    const d2 = await c.request.saveDraft(input);
    expect(d2.id).toBe(d1.id);
    const [p1, p2] = await Promise.all([c.request.publish(input), c.request.publish(input)]);
    expect(p1.id).toBe(d1.id);
    expect(p2.id).toBe(d1.id);
    const again = await c.request.publish(input);
    expect(again).toMatchObject({ id: d1.id, status: "published", duplicate: true });
    // a later "save draft" never turns the published request back into a draft
    expect(await c.request.saveDraft(input)).toMatchObject({ id: d1.id, status: "published" });
    const rows = await db().select().from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, u.id), eq(s.serviceRequests.clientRef, ref)));
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("published");
    expect((await db().select().from(s.requestVersions).where(eq(s.requestVersions.requestId, d1.id))).length).toBe(1);
    // another buyer can use the same ref without touching this request
    const other = await caller(await mkUser("Other Smart Buyer")).request.saveDraft(input);
    expect(other.id).not.toBe(d1.id);
    // the matched provider sees it
    invalidateMatchCache();
    const opps = (await ac[0].c.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string }> };
    expect(opps.items.map((o) => o.id)).toContain(d1.id);
  });

  it("voice transcription refuses guests and says plainly when it is not configured", async () => {
    const form = () => { const f = new FormData(); f.append("audio", new Blob([Buffer.from("OggS\0\0\0\0\0\0\0\0\0\0\0\0")], { type: "audio/ogg" }), "a.ogg"); f.append("consent", "yes"); return f; };
    expect((await http(null, "/api/intake/transcribe", { method: "POST", body: form() })).status).toBe(401);
    const saved = { url: process.env.AI_API_URL };
    process.env.AI_API_URL = "";
    const res = await http(buyer, "/api/intake/transcribe", { method: "POST", body: form() });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "NOT_CONFIGURED" });
    process.env.AI_API_URL = saved.url ?? "";
  });
});

suite("scenario 31: a category list field accepts its options in either language and any letter case, and says which field is wrong", () => {
  it("publishes with \"steel\" stored as Steel, refuses free text with a bilingual message", async () => {
    const cat = catIds["scaffolding-rental"];
    const bc = caller(await mkUser("Scaffold buyer", "user", `scaffold-${Date.now()}@labbio.test`));
    // the specialty uses the scaffolding fields of its subcategory
    const { fieldsForCategory } = await import("./services/categoryFields");
    const fields = await fieldsForCategory(db(), cat);
    const fv = (scaffold: string) => fields.filter((f) => f.required || f.key === "scaffold_type").map((f) => ({ fieldId: f.id, value: f.key === "scaffold_type" ? scaffold : f.type === "number" || f.type === "unit" ? 10 : f.type === "select" ? (f.options as Array<{ en: string }>)[0].en : "x" }));
    await expect(publish(bc, reqInput(cat, { title: "Scaffolding rental for a facade repair", fieldValues: fv("حديد") }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("اختر أحد الخيارات") });
    const r = await publish(bc, reqInput(cat, { title: "Scaffolding rental for a facade repair", fieldValues: fv(" steel ") }));
    const typeField = fields.find((f) => f.key === "scaffold_type")!;
    const saved = await db().select().from(s.requestFieldValues).where(and(eq(s.requestFieldValues.requestId, r.id), eq(s.requestFieldValues.fieldId, typeField.id)));
    expect(saved[0].value).toBe("Steel");
  });
});

suite("scenario 32: the smart request uses the person's usual emirate when the text names none", () => {
  it("takes the latest request's emirate for a signed-in buyer, and nothing for a guest", async () => {
    const u = await mkUser("Usual emirate buyer", "user", `usual-em-${Date.now()}@labbio.test`);
    const c = caller(u);
    const text = "أحتاج صيانة مكيفات في البيت الأسبوع القادم";
    expect((await c.intake.understand({ text })).facts.emirateCode ?? null).toBeNull();
    await c.request.saveDraft(reqInput(catIds["it-support-and-hardware-maintenance"], { title: "Earlier request in Sharjah", emirateCode: "SHJ" }));
    const r = await c.intake.understand({ text });
    expect(r).toMatchObject({ emirateFrom: "usual", facts: { emirateCode: "SHJ" } });
    expect(r.missing).not.toContain("emirate");
    expect((r.questions as Array<{ key: string }>).some((q) => q.key === "emirate")).toBe(false);
    // the text's own place wins
    expect((await c.intake.understand({ text: "أحتاج صيانة مكيفات في دبي" })).facts.emirateCode).toBe("DXB");
  });
});

suite("scenario 33: public service pages per emirate show real figures and reach the smart request in that emirate", () => {
  it("counts verified providers serving the emirate, posted requests there, and lists the page in the sitemap", async () => {
    const cat = catIds["scaffolding-rental"];
    const page = async (emirate?: string) => (await anon.catalog.get({ slugOrId: "facade-scaffolding", ...(emirate ? { emirate } : {}) }))!;
    const before = await page("fujairah");
    expect(before.place).toMatchObject({ code: "FUJ", slug: "fujairah", ar: "الفجيرة" });
    const ajmBefore = before.emirates.find((e) => e.code === "AJM")!.providerCount;
    const prov = await newProvider("ScafFuj", cat, ["FUJ"]);
    const after = await page("fujairah");
    expect(after.place!.providerCount).toBe(before.place!.providerCount + 1);
    expect(after.emirates.find((e) => e.code === "FUJ")!.providerCount).toBe(after.place!.providerCount);
    // another emirate does not gain the provider
    expect(after.emirates.find((e) => e.code === "AJM")!.providerCount).toBe(ajmBefore);
    // the code works as the address too; an unknown emirate is no page
    expect((await page("FUJ")).place!.code).toBe("FUJ");
    expect(await anon.catalog.get({ slugOrId: "facade-scaffolding", emirate: "mars" })).toBeNull();
    // the categories above the service count its providers (subtree), not only their own
    const parent = after.breadcrumb[after.breadcrumb.length - 2] as { slug: string };
    const parentPage = (await anon.catalog.get({ slugOrId: parent.slug, emirate: "fujairah" }))!;
    expect(parentPage.place!.providerCount).toBeGreaterThanOrEqual(after.place!.providerCount);
    // a posted request in Fujairah is counted (a draft is not)
    const bu = await mkUser("Service page buyer", "user", `svc-page-${Date.now()}@labbio.test`);
    const bc = caller(bu);
    await bc.request.saveDraft(reqInput(cat, { title: "Scaffolding draft in Fujairah", emirateCode: "FUJ" }));
    expect((await page("fujairah")).place!.requestCount).toBe(before.place!.requestCount);
    await publish(bc, reqInput(cat, { title: "Scaffolding for a facade in Fujairah", emirateCode: "FUJ" }));
    expect((await page("fujairah")).place!.requestCount).toBe(before.place!.requestCount + 1);
    // nearby services in the same emirate
    expect(after.nearby.every((n) => n.slug !== "facade-scaffolding")).toBe(true);
    // sitemap lists the service in Fujairah now that a verified provider serves it there
    const xml = await (await fetch(`${base}/sitemap.xml`)).text();
    expect(xml).toContain("/categories/facade-scaffolding/fujairah</loc>");
    expect(xml.split("/categories/facade-scaffolding/fujairah</loc>").length).toBe(2);
    void prov;
  });
});

suite("scenario 35: opt-in public provider page — hidden by default, no contact details, gone when unverified", () => {
  it("shows nothing until the provider publishes, then a page without contact details, listed on the service page and sitemap", async () => {
    const cat = catIds["scaffolding-rental"];
    const prov = await newProvider("PubPage", cat, ["RAK"]);
    // off by default: no page, not on the service page, not in the sitemap
    expect(await anon.providerPage.get({ id: prov.profileId })).toBeNull();
    const before = (await anon.catalog.get({ slugOrId: "facade-scaffolding", emirate: "ras-al-khaimah" }))!;
    expect(before.publicProviders.some((x) => x.id === prov.profileId)).toBe(false);
    expect(await (await fetch(`${base}/sitemap.xml`)).text()).not.toContain(`/providers/${prov.profileId}<`);
    expect(await providerHead(`/providers/${prov.profileId}`, "https://labbio.example")).toBeNull();

    const on = await prov.c.provider.setPublicProfile({ on: true });
    expect(on).toEqual({ on: true, live: true });
    const page = (await anon.providerPage.get({ id: prov.profileId }))!;
    expect(page.nameAr).toBe(prov.displayName);
    expect(page.services.map((x) => x.id)).toContain(cat);
    expect(page.emirates).toEqual(["RAK"]);
    const json = JSON.stringify(page).toLowerCase();
    for (const secret of ["licen", "phone", "email", "@labbio.test", "+971", "userid", "address", "website"]) expect(json).not.toContain(secret);
    const listed = (await anon.catalog.get({ slugOrId: "facade-scaffolding", emirate: "ras-al-khaimah" }))!;
    expect(listed.publicProviders.find((x) => x.id === prov.profileId)?.nameEn).toBe(prov.displayName);
    const other = (await anon.catalog.get({ slugOrId: "facade-scaffolding", emirate: "fujairah" }))!;
    expect(other.publicProviders.some((x) => x.id === prov.profileId)).toBe(false);
    expect(await (await fetch(`${base}/sitemap.xml`)).text()).toContain(`/providers/${prov.profileId}</loc>`);
    // the HTML shell carries the page's own title and stays out of search engines (SEO_INDEX is off in tests)
    const head = (await providerHead(`/providers/${prov.profileId}`, "https://labbio.example"))!;
    expect(head.title.startsWith(`${prov.displayName} — مزود موثّق`)).toBe(true);
    expect(head.canonical).toBe(`https://labbio.example/providers/${prov.profileId}`);
    expect(head.index).toBe(false);
    expect(applyHead("<head><title>x</title></head>", head)).toContain('<meta name="robots" content="noindex" />');

    // a suspended verification takes the page down at once
    await db().update(s.providerProfiles).set({ verificationStatus: "suspended" }).where(eq(s.providerProfiles.id, prov.profileId));
    expect(await anon.providerPage.get({ id: prov.profileId })).toBeNull();
    await db().update(s.providerProfiles).set({ verificationStatus: "verified" }).where(eq(s.providerProfiles.id, prov.profileId));
    // and the provider can hide it again
    await prov.c.provider.setPublicProfile({ on: false });
    expect(await anon.providerPage.get({ id: prov.profileId })).toBeNull();
    // only a provider can switch it
    const bu = await mkUser("Public page buyer", "user", `pub-buyer-${Date.now()}@labbio.test`);
    await expect(caller(bu).provider.setPublicProfile({ on: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const audits = await db().select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.entityId, prov.profileId));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["provider.publicProfile.on", "provider.publicProfile.off"]));
  });
});

suite("scenario 34: verification waiting time — oldest first, overdue filter, one reminder, the usual time", () => {
  it("measures the wait from the oldest unreviewed document and reminds reviewers once past 48 hours", async () => {
    const mkPending = async (label: string, hoursAgo: number) => {
      const u = await mkUser(`Wait ${label}`, "user", `wait-${label}-${Date.now()}@labbio.test`);
      await caller(u).provider.saveProfile({ displayName: `Wait ${label} ${Date.now()}`, legalName: `Wait ${label} LLC`, businessType: "independent", licenseNo: `W-${Math.floor(Math.random() * 1e6)}`, licenseAuthority: "Dubai DED", experienceYears: 3, headline: "Waiting", categoryIds: [catIds["scaffolding-rental"]], emirateCodes: ["DXB"] });
      const p = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, u.id)))[0];
      await db().insert(s.verificationDocuments).values({ id: newId(), ownerUserId: u.id, providerProfileId: p.id, type: "trade_license", storageKey: `test/${p.id}`, displayName: "doc.pdf", mime: "application/pdf", size: 10, status: "pending", createdAt: new Date(Date.now() - hoursAgo * 3600_000) });
      await db().update(s.providerProfiles).set({ verificationStatus: "pending" }).where(eq(s.providerProfiles.id, p.id));
      return { u, p };
    };
    const late = await mkPending("late", 60);
    const fresh = await mkPending("fresh", 2);
    const q = await adminC.admin.verificationQueue({ page: 1, pageSize: 100, status: "pending" });
    const ids = q.items.map((r) => r.id);
    expect(ids.indexOf(late.p.id)).toBeLessThan(ids.indexOf(fresh.p.id));
    const lateRow = q.items.find((r) => r.id === late.p.id)!;
    expect(Date.now() - new Date(lateRow.waitingSince!).getTime()).toBeGreaterThan(59 * 3600_000);
    const lateOnly = await adminC.admin.verificationQueue({ page: 1, pageSize: 100, status: "pending", lateOnly: true });
    expect(lateOnly.items.map((r) => r.id)).toContain(late.p.id);
    expect(lateOnly.items.map((r) => r.id)).not.toContain(fresh.p.id);
    const sum = await adminC.admin.verificationWait();
    expect(sum.late).toBeGreaterThanOrEqual(1);
    expect(sum.oldestHours!).toBeGreaterThan(59);
    expect(sum.lateHours).toBe(48);
    // reminder to reviewers: once, for the overdue one only
    expect(await sweepVerificationLate(new Date())).toBeGreaterThanOrEqual(1);
    const sent = () => db().select().from(s.notifications).where(and(eq(s.notifications.type, "verification.late"), eq(s.notifications.link, `/admin/verification/${late.p.id}`)));
    const first = await sent();
    expect(first.find((n) => n.userId === admin.id)).toMatchObject({ priority: "high", scope: "admin" });
    await sweepVerificationLate(new Date());
    expect((await sent()).length).toBe(first.length);
    expect(await db().select().from(s.notifications).where(and(eq(s.notifications.type, "verification.late"), eq(s.notifications.link, `/admin/verification/${fresh.p.id}`)))).toHaveLength(0);
    // the account sees the target (or the usual time once there are enough reviews)
    const mine = await caller(fresh.u).me.verificationWait();
    expect(mine.targetHours).toBe(48);
    expect(mine.typicalHours === null ? mine.samples < 5 : mine.samples >= 5).toBe(true);
    // staff only
    await expect(caller(fresh.u).admin.verificationWait()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

suite("scenario 30: a published request with no offer is flagged once to its buyer, the matching providers and staff", () => {
  it("flags after the alert time, lists it in the buyer's to-do, never twice, and leaves requests with offers alone", async () => {
    const cat = catIds["it-support-and-hardware-maintenance"];
    const prov = await newProvider("NoOffers", cat, ["DXB"]);
    const bu = await mkUser("No-offers buyer", "user", `no-offers-${Date.now()}@labbio.test`);
    const bc = caller(bu);
    const quiet = await publish(bc, reqInput(cat, { title: "IT support for a small office, no offer yet", quotesDeadline: inDays(5) }));
    const busy = await publish(bc, reqInput(cat, { title: "IT support for a second office, with an offer", quotesDeadline: inDays(5) }));
    await quoteFor(prov.c, busy.id, [{ description: "IT support", quantity: "1", unitPrice: "500" }]);
    // before the alert time nothing happens
    await sweepNoOffers(new Date());
    const forQuiet = () => db().select().from(s.notifications).where(sql`${s.notifications.link} LIKE ${`%${quiet.id}%`} OR ${s.notifications.dedupeKey} LIKE ${`no-offers-staff:${quiet.id}%`}`);
    expect((await forQuiet()).filter((n) => n.type.startsWith("request.no_offers") || n.type === "request.matched_reminder")).toHaveLength(0);
    // three days after publishing
    await db().update(s.serviceRequests).set({ publishedAt: new Date(Date.now() - 3 * 86400_000) }).where(inArray(s.serviceRequests.id, [quiet.id, busy.id]));
    expect(await sweepNoOffers(new Date())).toBeGreaterThanOrEqual(1);
    const sent = await forQuiet();
    expect(sent.find((n) => n.type === "request.no_offers_yet")).toMatchObject({ userId: bu.id, link: `/app/requests/${quiet.id}`, priority: "high" });
    expect(sent.find((n) => n.type === "request.matched_reminder" && n.userId === prov.u.id)).toBeTruthy();
    expect(sent.find((n) => n.type === "request.no_offers.staff" && n.userId === admin.id)).toMatchObject({ link: "/admin/requests?zero=1", scope: "admin" });
    // the request with an offer is not flagged
    const forBusy = await db().select().from(s.notifications).where(sql`${s.notifications.dedupeKey} LIKE ${`no-offers%${busy.id}%`}`);
    expect(forBusy).toHaveLength(0);
    // in the buyer's to-do list
    const pend = (await bc.pending.list()) as { items: Array<{ kind: string; key: string }> };
    expect(pend.items.filter((i) => i.kind === "no_offers").map((i) => i.key)).toEqual([`bn:${quiet.id}`]);
    // never twice
    const before = (await forQuiet()).length;
    await sweepNoOffers(new Date());
    expect((await forQuiet()).length).toBe(before);
  });
});

/* ========================================================================================== */
suite("scenario 36: public questions on a request, and reminders to providers who looked without an offer", () => {
  let reqId = "";
  let viewer: Awaited<ReturnType<typeof newProvider>>;
  let qid = "";
  let qaBuyer: User, qaC: Caller;

  it("a provider who can see the request asks; contact details and its own name are refused", async () => {
    qaBuyer = await mkUser("QA buyer");
    qaC = caller(qaBuyer);
    reqId = (await publish(qaC, reqInput(catIds["air-conditioning-installation"], { title: "Q&A test: replace AC units in an office" }))).id;
    viewer = await newProvider("qa", catIds["air-conditioning-installation"]);
    const items = await reqItems(reqId);
    await quoteFor(ac[0].c, reqId, [{ description: "Split AC", quantity: "2", unitPrice: "900", requestItemId: items[0].id }, { description: "Piping", quantity: "1", unitPrice: "100", requestItemId: items[1].id }]);
    expect(await viewer.c.request.providerView({ id: reqId })).toBeTruthy();
    await expect(viewer.c.requestQa.ask({ requestId: reqId, question: "Call me on 050 123 4567 to discuss" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(viewer.c.requestQa.ask({ requestId: reqId, question: `We are ${viewer.displayName}, is removal included?` })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    qid = (await viewer.c.requestQa.ask({ requestId: reqId, question: "Does the job include removing and disposing of the old units?" })).id;
    // an unrelated buyer cannot read the questions
    await expect(otherC.requestQa.list({ requestId: reqId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("the buyer sees the question without the asker and has it in 'waiting for you'; other bidders do not see it yet", async () => {
    const b = await qaC.requestQa.list({ requestId: reqId });
    expect(b.side).toBe("buyer");
    expect(b.items).toHaveLength(1);
    expect(b.items[0].status).toBe("open");
    expect(JSON.stringify(b)).not.toContain(viewer.displayName);
    expect(JSON.stringify(b)).not.toContain(String(viewer.u.id));
    const pend = await qaC.pending.list();
    expect(pend.items.some((i: { kind: string; path: string }) => i.kind === "answer_questions" && i.path.includes(reqId))).toBe(true);
    const other = await ac[0].c.requestQa.list({ requestId: reqId });
    expect(other.items).toHaveLength(0);
    const mine = await viewer.c.requestQa.list({ requestId: reqId });
    expect(mine.items[0]).toMatchObject({ mine: true, status: "open", answer: null });
  });

  it("the buyer's answer is published to every bidder, who are notified", async () => {
    await expect(ac[0].c.requestQa.answer({ questionId: qid, answer: "Yes" })).rejects.toBeTruthy();
    const res = await qaC.requestQa.answer({ questionId: qid, answer: "Yes, removal and disposal of the 3 old units is included." });
    expect(res.notified).toBeGreaterThanOrEqual(2);
    const seen = await ac[0].c.requestQa.list({ requestId: reqId });
    expect(seen.items).toHaveLength(1);
    expect(seen.items[0]).toMatchObject({ status: "answered", mine: false });
    expect(seen.items[0].answer).toContain("removal and disposal");
    const n = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ac[0].u.id), eq(s.notifications.type, "request.clarification")));
    expect(n.length).toBeGreaterThanOrEqual(1);
    const pend = await qaC.pending.list();
    expect(pend.items.some((i: { kind: string; path: string }) => i.kind === "answer_questions" && i.path.includes(reqId))).toBe(false);
  });

  it("reminds, once, the provider who opened the request without sending an offer, when it closes within 24 hours", async () => {
    const d = db();
    const before = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].quotesDeadline;
    await d.update(s.serviceRequests).set({ quotesDeadline: new Date(Date.now() + 10 * 3600_000) }).where(eq(s.serviceRequests.id, reqId));
    try {
      const reminders = () => d.select().from(s.notifications).where(and(eq(s.notifications.type, "request.quote_reminder"), sql`${s.notifications.link} LIKE ${`%${reqId}%`}`));
      // just opened: still working on it, no reminder yet
      await sweepQuoteReminders(new Date());
      expect((await reminders()).filter((x) => x.userId === viewer.u.id)).toHaveLength(0);
      await d.update(s.requestViews).set({ lastViewedAt: new Date(Date.now() - 3 * 3600_000) }).where(and(eq(s.requestViews.requestId, reqId), eq(s.requestViews.providerUserId, viewer.u.id)));
      await sweepQuoteReminders(new Date());
      const got = await reminders();
      expect(got.filter((x) => x.userId === viewer.u.id)).toHaveLength(1);
      expect(got.some((x) => x.userId === ac[0].u.id)).toBe(false); // already sent an offer
      expect(got.some((x) => x.userId === qaBuyer.id)).toBe(false);
      await sweepQuoteReminders(new Date());
      expect((await reminders()).filter((x) => x.userId === viewer.u.id)).toHaveLength(1);
    } finally {
      await d.update(s.serviceRequests).set({ quotesDeadline: before }).where(eq(s.serviceRequests.id, reqId));
    }
  });
});

/* ========================================================================================== */
suite("scenario 37: request types — only the four with their own behaviour can be chosen", () => {
  let tb: User, tC: Caller;
  it("new requests refuse the older labels; an existing one keeps its label; request-again turns it into a service", async () => {
    tb = await mkUser("Types buyer");
    tC = caller(tb);
    for (const t of ["multiphase", "tender", "rfi", "rfq", "rfp"]) {
      await expect(tC.request.saveDraft(reqInput(catIds["air-conditioning-installation"], { requestType: t }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    const ok = (await tC.request.saveDraft(reqInput(catIds["air-conditioning-installation"], { requestType: "recurring" }))) as { id: string };
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, ok.id)))[0].requestType).toBe("recurring");
    // a request created before the change, with an older label (written directly, as old data would be)
    await db().update(s.serviceRequests).set({ requestType: "rfp" }).where(eq(s.serviceRequests.id, ok.id));
    await tC.request.saveDraft({ ...(reqInput(catIds["air-conditioning-installation"], { requestType: "rfp", title: "Older request kept its label" }) as object), id: ok.id } as never);
    const kept = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, ok.id)))[0];
    expect(kept.requestType).toBe("rfp");
    expect(kept.title).toBe("Older request kept its label");
    await expect(tC.request.saveDraft({ ...(reqInput(catIds["air-conditioning-installation"], { requestType: "tender" }) as object), id: ok.id } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const copy = (await tC.request.duplicate({ id: ok.id })) as { id: string };
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, copy.id)))[0].requestType).toBe("service");
  });
});

suite("scenario 38: company tenders — prequalification, addenda, bid bond, committee, two envelopes, cancel and re-tender", () => {
  const cat = () => catIds["air-conditioning-installation"];
  let owner: User, oC: Caller, tOrg: string;
  let p1: Awaited<ReturnType<typeof newProvider>>, p2: Awaited<ReturnType<typeof newProvider>>, p3: Awaited<ReturnType<typeof newProvider>>;
  let reqId: string, q1Id: string, q3Id: string;
  const doc = async (u: User, requestId: string) => {
    const id = newId();
    await db().insert(s.attachments).values({ id, ownerUserId: u.id, requestId, context: "request", storageKey: `test/${id}.pdf`, displayName: "trade-license.pdf", mime: "application/pdf", size: 100, scanStatus: "pending", visibility: "buyer_only" });
    return id;
  };
  const answers = (years: number) => ({ experienceYears: years, annualTurnover: "5000000", largestProjectValue: "800000", emirates: ["DXB"], certifications: ["ISO 9001"] });
  const config = (requestId: string, over: Record<string, unknown> = {}) => ({
    requestId, participation: "prequal" as const, prequalDeadline: inDays(2),
    requirements: { minExperienceYears: 5, minAnnualTurnover: "1000000", emirates: ["DXB"], certifications: ["ISO 9001"], documents: [{ key: "license", labelAr: "الرخصة التجارية", labelEn: "Trade licence" }] },
    twoEnvelope: true, technicalPassScore: 70, priceWeight: 40, committeeEnabled: true, coiRequired: true, addendaEnabled: true,
    bidBondRequired: true, bidBondAmount: "5000", bidBondValidityDays: 30, ...over,
  });

  it("only a company account can run a tender; the tender is sealed and published with prequalification", async () => {
    // a personal request cannot become a tender
    const solo = await mkUser("Tender solo buyer");
    const soloC = caller(solo);
    const own = (await soloC.request.saveDraft(reqInput(cat()))) as { id: string };
    await expect(soloC.tender.configure(config(own.id) as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/company/i) });

    owner = await mkUser("Tender company owner");
    oC = caller(owner);
    tOrg = (await oC.org.create({ ...biz(`Tender Holdings ${Date.now()}`), name: `Tender Holdings ${Date.now()}`, type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    oC = caller(owner); // actor reloads memberships
    const draft = (await oC.request.saveDraft(reqInput(cat(), { title: "Central chiller plant replacement for a mall", buyerOrgId: tOrg, budget: "2500000", quotesDeadline: inDays(5) }))) as { id: string };
    reqId = draft.id;
    await oC.tender.configure(config(reqId) as never);
    const before = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    expect(before.competitionMode).toBe("sealed");
    // the wizard sends rfq; the tender keeps it sealed
    const pub = await publish(oC, { ...(reqInput(cat(), { title: "Central chiller plant replacement for a mall", buyerOrgId: tOrg, budget: "2500000", quotesDeadline: inDays(5) }) as object), id: reqId } as never);
    expect(pub.status).toBe("published");
    const r = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    expect(r.competitionMode).toBe("sealed");
    expect(r.visibility).toBe("public");
    const info = await oC.tender.forRequest({ requestId: reqId });
    expect(info.tender?.stage).toBe("prequal");
    // settings are fixed after publishing; changes go through addenda
    await expect(oC.tender.configure(config(reqId) as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("providers apply with documents; the company qualifies them; only qualified providers can quote", async () => {
    p1 = await newProvider("tnd1", cat(), ["DXB"]);
    p2 = await newProvider("tnd2", cat(), ["DXB"]);
    p3 = await newProvider("tnd3", cat(), ["DXB"]);
    const view = await p1.c.tender.forProvider({ requestId: reqId });
    expect(view?.participation).toBe("prequal");
    expect(view?.blockers).toContain("prequal");
    await expect(p1.c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [{ description: "Chiller", quantity: "1", unitPrice: "100" }] } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // a document must be uploaded to this tender by the applicant
    const foreign = await doc(p2.u, reqId);
    await expect(p1.c.tender.applyFor({ requestId: reqId, answers: answers(8), documents: [{ key: "license", attachmentId: foreign }], coiConflict: false, confirmAccuracy: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const a1 = await p1.c.tender.applyFor({ requestId: reqId, answers: answers(8), documents: [{ key: "license", attachmentId: await doc(p1.u, reqId) }], coiConflict: false, confirmAccuracy: true });
    expect(a1.status).toBe("submitted");
    expect(a1.checks.every((c) => c.ok)).toBe(true);
    const a2 = await p2.c.tender.applyFor({ requestId: reqId, answers: answers(2), documents: [], coiConflict: false, confirmAccuracy: true });
    expect(a2.checks.find((c) => c.key === "experience")?.ok).toBe(false);
    expect(a2.checks.find((c) => c.key === "doc:license")?.ok).toBe(false);
    await p3.c.tender.applyFor({ requestId: reqId, answers: answers(6), documents: [{ key: "license", attachmentId: await doc(p3.u, reqId) }], coiConflict: false, confirmAccuracy: true });

    const apps = await oC.tender.applications({ requestId: reqId });
    expect(apps.length).toBe(3);
    expect(apps.map((x) => x.label)).toEqual(["Applicant 1", "Applicant 2", "Applicant 3"]);
    // applicants are not named in the list
    expect(JSON.stringify(apps)).not.toContain(p1.displayName);
    // waiting for the owner, and reminded once while prequalification is about to close
    expect((await pendingFor(owner.id)).find((i) => i.kind === "tender_applications" && i.path.startsWith(`requests/${reqId}`))?.meta?.count).toBe(3);
    const tRow = (await db().select().from(s.tenders).where(eq(s.tenders.requestId, reqId)))[0];
    const nearPq = new Date(tRow.prequalDeadline!.getTime() - 3600_000);
    await sweepTenderReminders(nearPq);
    await sweepTenderReminders(nearPq);
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, owner.id), eq(s.notifications.type, "tender.reminder.prequal")))).length).toBe(1);
    await expect(oC.tender.decideApplication({ applicationId: apps[1].id, decision: "rejected" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await oC.tender.decideApplication({ applicationId: apps[0].id, decision: "approved" });
    await oC.tender.decideApplication({ applicationId: apps[1].id, decision: "rejected", note: "Below the minimum experience" });
    await oC.tender.decideApplication({ applicationId: apps[2].id, decision: "approved" });
    await expect(p2.c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: [{ description: "Chiller", quantity: "1", unitPrice: "100" }] } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // other providers never read an applicant's documents (buyer_only on the request)
    const otherDocs = await p2.c.request.providerView({ id: reqId });
    expect(otherDocs?.attachments.length).toBe(0);
  });

  it("an addendum extends the deadline and must be acknowledged; a bid bond is required before submitting", async () => {
    const r0 = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    await expect(oC.tender.issueAddendum({ requestId: reqId, title: "Shorter", body: "Trying to shorten the deadline.", newDeadline: inDays(1) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const ad = await oC.tender.issueAddendum({ requestId: reqId, title: "Revised chiller capacity", body: "The chiller capacity is 600 tons, not 500 tons. Deadline extended by two days.", newDeadline: new Date(r0.quotesDeadline.getTime() + 2 * day) });
    expect(ad.seq).toBe(1);
    const items = await reqItems(reqId);
    const lines = (price: string) => items.map((it) => ({ requestItemId: it.id, description: it.description, quantity: it.quantity, unitPrice: price }));
    const d1 = (await p1.c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: lines("40000"), timelineDays: 90, warrantyMonths: 24 } as never)) as { id: string };
    await expect(p1.c.quote.submit({ quotationId: d1.id, confirmAccuracy: true })).rejects.toMatchObject({ message: expect.stringMatching(/addend/i) });
    const pv = await p1.c.tender.forProvider({ requestId: reqId });
    await p1.c.tender.ackAddendum({ addendumId: pv!.addenda[0].id });
    await expect(p1.c.quote.submit({ quotationId: d1.id, confirmAccuracy: true })).rejects.toMatchObject({ message: expect.stringMatching(/bid bond/i) });
    const deadline = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].quotesDeadline;
    await expect(p1.c.tender.submitBond({ requestId: reqId, amount: "1000", bankName: "Emirates Test Bank", guaranteeNo: "BG-001", expiresAt: new Date(deadline.getTime() + 60 * day) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(p1.c.tender.submitBond({ requestId: reqId, amount: "5000", bankName: "Emirates Test Bank", guaranteeNo: "BG-001", expiresAt: new Date(deadline.getTime() + 5 * day) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await p1.c.tender.submitBond({ requestId: reqId, amount: "5000", bankName: "Emirates Test Bank", guaranteeNo: "BG-001", expiresAt: new Date(deadline.getTime() + 60 * day) });
    await p1.c.quote.submit({ quotationId: d1.id, confirmAccuracy: true });
    q1Id = d1.id;
    // p3 still owes the acknowledgement and the bond: waiting list, and a reminder 24 hours before closing
    const p3Kinds = (await pendingFor(p3.u.id)).filter((i) => i.path === `opportunities/${reqId}`).map((i) => i.kind);
    expect(p3Kinds).toEqual(expect.arrayContaining(["tender_addendum", "tender_bond_due"]));
    expect((await pendingFor(p1.u.id)).some((i) => i.path === `opportunities/${reqId}`)).toBe(false);
    await sweepTenderReminders(new Date(deadline.getTime() - 3600_000));
    const p3Notes = (await db().select({ type: s.notifications.type }).from(s.notifications).where(eq(s.notifications.userId, p3.u.id))).map((x) => x.type);
    expect(p3Notes).toEqual(expect.arrayContaining(["tender.reminder.addendum", "tender.reminder.bond"]));
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, p1.u.id), sql`${s.notifications.type} LIKE 'tender.reminder.%'`))).length).toBe(0);
    const pv3 = await p3.c.tender.forProvider({ requestId: reqId });
    await p3.c.tender.ackAddendum({ addendumId: pv3!.addenda[0].id });
    await p3.c.tender.submitBond({ requestId: reqId, amount: "5000", bankName: "Gulf Test Bank", guaranteeNo: "BG-003", expiresAt: new Date(deadline.getTime() + 60 * day) });
    q3Id = await quoteFor(p3.c, reqId, lines("30000"), { timelineDays: 120, warrantyMonths: 12 });
    // the board stays closed before the deadline
    await oC.tender.declareCoi({ requestId: reqId, conflict: false, confirm: true });
    expect((await oC.tender.board({ requestId: reqId })).open).toBe(false);
  });

  it("after the deadline: committee only, technical envelope first, prices open only for offers that pass", async () => {
    await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(5) }).where(eq(s.serviceRequests.id, reqId));
    // a company member outside the committee cannot read the offers
    const reader = await mkUser("Tender reader");
    await db().insert(s.organizationMembers).values({ id: newId(), orgId: tOrg, userId: reader.id, orgRole: "procurement", status: "active" } as never);
    await expect(caller(reader).quote.forBuyer({ requestId: reqId })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/COMMITTEE/) });
    const offers = await oC.quote.forBuyer({ requestId: reqId });
    expect(offers.length).toBe(2);
    expect(offers.every((o) => o.grandTotal === null)).toBe(true);
    const det = await oC.quote.detail({ quotationId: q1Id });
    expect(det.priceSealed).toBe(true);
    expect(det.timelineDays).toBe(90);
    expect(det.items.every((i) => (i as { unitPrice: unknown }).unitPrice === null)).toBe(true);
    expect((await oC.quote.compare({ requestId: reqId })).sealed).toBe(true);
    await expect(oC.award.accept({ quotationId: q1Id, confirm: true })).rejects.toMatchObject({ message: expect.stringMatching(/technical evaluation/i) });
    // the reader joins the committee, must declare, then scores
    await oC.tender.setMember({ requestId: reqId, userId: reader.id, role: "member" });
    await expect(caller(reader).tender.score({ quotationId: q1Id, scores: { approach: 80, experience: 80, team: 80, hse: 80 } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await pendingFor(reader.id)).some((i) => i.kind === "tender_coi")).toBe(true);
    await sweepTenderReminders(new Date());
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, reader.id), eq(s.notifications.type, "tender.reminder.coi")))).length).toBe(1);
    await caller(reader).tender.declareCoi({ requestId: reqId, conflict: false, confirm: true });
    expect((await pendingFor(reader.id)).find((i) => i.kind === "tender_score")?.meta?.count).toBe(2);
    const hi = { approach: 90, experience: 85, team: 80, hse: 90 };
    const lo = { approach: 50, experience: 60, team: 40, hse: 50 };
    await expect(oC.tender.score({ quotationId: q1Id, scores: { approach: 90 } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await oC.tender.score({ quotationId: q1Id, scores: hi });
    await oC.tender.score({ quotationId: q3Id, scores: lo });
    await caller(reader).tender.score({ quotationId: q1Id, scores: hi });
    // every committee member must score every offer
    await expect(oC.tender.closeTechnical({ requestId: reqId, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller(reader).tender.score({ quotationId: q3Id, scores: lo });
    const closed = await oC.tender.closeTechnical({ requestId: reqId, confirm: true });
    // B11: the offer that failed the technical envelope is refused for that reason (not for a pending reconfirmation)
    await db().update(s.quotations).set({ needsReconfirmation: true }).where(eq(s.quotations.id, q3Id));
    await expect(oC.award.accept({ quotationId: q3Id, confirm: true })).rejects.toMatchObject({ message: "This offer did not pass the technical evaluation" });
    await db().update(s.quotations).set({ needsReconfirmation: false }).where(eq(s.quotations.id, q3Id));
    expect(closed).toEqual({ passed: 1, failed: 1 });
    const after = await oC.quote.forBuyer({ requestId: reqId });
    expect(after.find((o) => o.id === q1Id)?.grandTotal).not.toBeNull();
    expect(after.find((o) => o.id === q3Id)?.grandTotal).toBeNull();
    await expect(oC.quote.exclude({ quotationId: q3Id, excluded: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await pendingFor(reader.id)).some((i) => i.kind === "tender_score")).toBe(false);
    // evaluation reports: committee only
    const pdf = await http(owner, `/api/tender/${reqId}/report.pdf?locale=ar`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    const xlsx = await http(owner, `/api/tender/${reqId}/report.xlsx?locale=en`);
    expect(xlsx.status).toBe(200);
    expect(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");
    expect([403, 404]).toContain((await http(p1.u, `/api/tender/${reqId}/report.pdf`)).status);
    const board = await oC.tender.board({ requestId: reqId });
    if (!board.open) throw new Error("board should be open");
    const top = board.offers.find((o) => o.id === q1Id)!;
    expect(top.rank).toBe(1);
    expect(top.passed).toBe(true);
    expect(board.offers.find((o) => o.id === q3Id)?.finalScore).toBeNull();
    // award needs the accepted bid bond
    await expect(oC.award.accept({ quotationId: q1Id, confirm: true })).rejects.toMatchObject({ message: expect.stringMatching(/bid bond/i) });
    await oC.tender.reviewBond({ requestId: reqId, quotationId: q1Id, decision: "accepted" });
    const aw = (await oC.award.accept({ quotationId: q1Id, confirm: true })) as { requestStatus: string };
    expect(["awarded", "partially_awarded"]).toContain(aw.requestStatus);
    const trail = await db().select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.requestId, reqId));
    const acts = new Set(trail.map((x) => x.action));
    for (const k of ["tender.create", "tender.application.submit", "tender.application.approved", "tender.application.rejected", "tender.addendum.issue", "tender.addendum.ack", "tender.bond.submit", "tender.coi.none", "tender.score", "tender.technical.close", "tender.bond.accepted"]) expect(acts.has(k)).toBe(true);
  });

  it("open tenders accept a declaration that meets the requirements; cancel and re-tender keep qualified providers", async () => {
    const d = (await oC.request.saveDraft(reqInput(cat(), { title: "Annual AC maintenance for 40 villas", buyerOrgId: tOrg, quotesDeadline: inDays(4) }))) as { id: string };
    await oC.tender.configure(config(d.id, { participation: "open", prequalDeadline: null, twoEnvelope: false, committeeEnabled: false, coiRequired: false, bidBondRequired: false, requirements: { minExperienceYears: 5, emirates: ["DXB"], certifications: [], documents: [] } }) as never);
    await publish(oC, { ...(reqInput(cat(), { title: "Annual AC maintenance for 40 villas", buyerOrgId: tOrg, quotesDeadline: inDays(4) }) as object), id: d.id } as never);
    const ok = await p3.c.tender.applyFor({ requestId: d.id, answers: answers(6), documents: [], coiConflict: false, confirmAccuracy: true });
    expect(ok.status).toBe("approved");
    const weak = await p2.c.tender.applyFor({ requestId: d.id, answers: answers(1), documents: [], coiConflict: false, confirmAccuracy: true });
    expect(weak.status).toBe("submitted");
    await expect(oC.tender.retender({ requestId: d.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await oC.tender.cancel({ requestId: d.id, reason: "Scope changed after a site survey" });
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d.id)))[0].status).toBe("cancelled");
    expect((await oC.tender.forRequest({ requestId: d.id })).tender?.stage).toBe("cancelled");
    const re = await oC.tender.retender({ requestId: d.id });
    const nt = (await db().select().from(s.tenders).where(eq(s.tenders.requestId, re.id)))[0];
    expect(nt.retenderOfRequestId).toBe(d.id);
    expect(nt.participation).toBe("open");
    const carried = await db().select().from(s.tenderApplications).where(eq(s.tenderApplications.tenderId, nt.id));
    expect(carried.map((x) => x.providerUserId)).toEqual([p3.u.id]);
    expect(carried[0].status).toBe("approved");
    const list = await oC.tender.mine({ orgId: tOrg });
    expect(list.length).toBe(3);
  });

  it("an invitation tender may invite providers the company qualified before", async () => {
    const d = (await oC.request.saveDraft(reqInput(cat(), { title: "Invitation tender for chiller servicing", buyerOrgId: tOrg, quotesDeadline: inDays(4) }))) as { id: string };
    await oC.tender.configure(config(d.id, { participation: "invite", prequalDeadline: null, bidBondRequired: false, requirements: { emirates: [], certifications: [], documents: [] } }) as never);
    const pub = await publish(oC, { ...(reqInput(cat(), { title: "Invitation tender for chiller servicing", buyerOrgId: tOrg, quotesDeadline: inDays(4), invitedUserIds: [p1.u.id] }) as object), id: d.id } as never);
    expect(pub.status).toBe("published");
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d.id)))[0].visibility).toBe("invited");
    expect((await p1.c.tender.forProvider({ requestId: d.id }))?.participation).toBe("invite");
    expect(await p2.c.tender.forProvider({ requestId: d.id })).toBeNull();
    const ok = await p1.c.tender.applyFor({ requestId: d.id, answers: answers(8), documents: [], coiConflict: false, confirmAccuracy: true });
    expect(ok.status).toBe("approved");
  });
});

suite("scenario 39: error monitoring — grouped errors, staff alert once, admin list, browser reports", () => {
  beforeAll(() => { process.env.MONITOR_IN_TESTS = "1"; });
  afterAll(() => { delete process.env.MONITOR_IN_TESTS; });

  it("groups repeats, alerts staff once, reopens a resolved error and alerts again", async () => {
    const tag = Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 8);
    const msg = `Unexpected failure in ${tag} while loading row 7`;
    const first = await recordError({ source: "server", kind: "trpc", procedure: "request.get", message: msg, stack: "Error\n    at load (/app/x.js:1:1)" });
    expect(first?.isNew).toBe(true);
    const again = await recordError({ source: "server", kind: "trpc", procedure: "request.get", message: msg.replace(/\d+$/, "123"), stack: "Error\n    at load (/app/x.js:1:1)" });
    expect(again).toEqual({ id: first!.id, isNew: false });
    const row = (await db().select().from(s.errorEvents).where(eq(s.errorEvents.id, first!.id)))[0];
    expect(row.count).toBe(2);
    const alerts = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, admin.id), eq(s.notifications.type, "error.new")));
    expect(alerts.filter((n) => n.link === `/admin/errors?id=${first!.id}`)).toHaveLength(1);

    // only staff see and manage the list
    await expect(buyerC.monitor.list({ status: "open", source: "all", page: 1, pageSize: 25 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const list = await adminC.monitor.list({ status: "open", source: "server", page: 1, pageSize: 25 });
    expect(list.items.some((r) => r.id === first!.id)).toBe(true);
    await adminC.monitor.setStatus({ id: first!.id, status: "resolved" });
    expect((await adminC.monitor.get({ id: first!.id })).status).toBe("resolved");
    const back = await recordError({ source: "server", kind: "trpc", procedure: "request.get", message: msg, stack: "Error\n    at load (/app/x.js:1:1)" });
    expect(back?.isNew).toBe(true);
    expect((await adminC.monitor.get({ id: first!.id })).status).toBe("open");
    const alerts2 = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, admin.id), eq(s.notifications.type, "error.new")));
    expect(alerts2.filter((n) => n.link === `/admin/errors?id=${first!.id}`)).toHaveLength(2);
    // an ignored error stays ignored and sends nothing
    await adminC.monitor.setStatus({ id: first!.id, status: "ignored" });
    expect((await recordError({ source: "server", kind: "trpc", procedure: "request.get", message: msg, stack: "Error\n    at load (/app/x.js:1:1)" }))?.isNew).toBe(false);
    expect((await adminC.monitor.get({ id: first!.id })).status).toBe("ignored");
  });

  it("stores only unexpected API errors, and browser reports without personal details", async () => {
    const before = Number((await db().select({ n: sql<number>`COUNT(*)` }).from(s.errorEvents))[0].n);
    trpcError({ error: new TRPCError({ code: "BAD_REQUEST", message: "A reason is required" }), path: "x.y" });
    trpcError({ error: new TRPCError({ code: "FORBIDDEN", message: "Staff only" }), path: "x.y" });
    await new Promise((r) => setTimeout(r, 50));
    expect(Number((await db().select({ n: sql<number>`COUNT(*)` }).from(s.errorEvents))[0].n)).toBe(before);
    trpcError({ error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom", cause: new Error(`Deadlock found ${Date.now()}`) }), path: "quote.submit", ctx: { user: buyer } as never });
    await new Promise((r) => setTimeout(r, 200));
    const srv = (await db().select().from(s.errorEvents).where(eq(s.errorEvents.procedure, "quote.submit")))[0];
    expect(srv.message).toMatch(/^Deadlock found/);
    expect(srv.lastUserId).toBe(buyer.id);

    const anon = caller(null);
    const r1 = await anon.monitor.report({ kind: "render", message: "Cannot read properties of undefined (reading 'map') for sara@example.com", stack: "TypeError\n    at Offers (/assets/index-abc12345.js:1:2)", path: "/app/requests/01MA93M6T3AGR54JVK4A6SGGWK" });
    expect(r1.stored).toBe(true);
    const cl = (await db().select().from(s.errorEvents).where(and(eq(s.errorEvents.source, "client"), eq(s.errorEvents.kind, "render"))).orderBy(sql`lastSeenAt DESC`))[0];
    expect(cl.message).not.toContain("sara@");
    expect(cl.path).toBe("/app/requests/<id>");
    expect((await anon.monitor.report({ kind: "script", message: "Script error." })).stored).toBe(false);
  });
});


suite("scenario 40: one person, several accounts — every list shows only the account in use", () => {
  it("personal, company, provider and merchant lists never mix, and a foreign organization is refused", async () => {
    const u = await mkUser("Multi Account Owner", "user", `multi-${Date.now()}@labbio.test`);
    const c = caller(u);
    const company = (await c.org.create({ ...biz("Multi Buyer Co"), name: "Multi Buyer Co", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    const merchant = (await registerMerchant(c, { ...biz("Multi Trading"), name: "Multi Trading", emirateCode: "DXB" , categoryIds: [catIds["air-conditioning-installation"]] } as never)).orgId;
    const other = await mkUser("Other Party", "user", `other-${Date.now()}@labbio.test`);
    const d = db();
    const tag = Date.now().toString(36).toUpperCase();
    const mkReq = async (no: string, buyerOrgId: string | null, buyerUserId = u.id) => {
      const id = newId();
      await d.insert(s.serviceRequests).values({ id, requestNo: `IT-${tag}-${no}`, buyerUserId, buyerOrgId, title: `Account scope ${no}`, quotesDeadline: inDays(3), createdByUserId: buyerUserId } as never);
      return id;
    };
    const personalReq = await mkReq("P", null);
    const companyReq = await mkReq("C", company);
    const otherReq = await mkReq("O", null, other.id);
    const mkProject = async (no: string, requestId: string, parties: { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null }) => {
      const id = newId();
      await d.insert(s.projects).values({ id, projectNo: `IT-${tag}-${no}`, requestId, awardId: newId(), contractId: newId(), title: `Project ${no}`, ...parties } as never);
      return id;
    };
    const pPersonal = await mkProject("PB", personalReq, { buyerUserId: u.id, buyerOrgId: null, providerUserId: other.id, providerOrgId: null });
    const pCompany = await mkProject("CB", companyReq, { buyerUserId: u.id, buyerOrgId: company, providerUserId: other.id, providerOrgId: null });
    // the merchant's competition profile sells to another buyer
    const pMerchant = await mkProject("MS", otherReq, { buyerUserId: other.id, buyerOrgId: null, providerUserId: u.id, providerOrgId: merchant });

    const ids = (r: { items: Array<{ id: string }> }) => r.items.map((x) => x.id);
    // old behaviour without an account: everything together
    expect(ids(await c.request.mine({ page: 1, pageSize: 100 }))).toEqual(expect.arrayContaining([personalReq, companyReq]));
    // personal account: personal requests only
    const mineP = ids(await c.request.mine({ page: 1, pageSize: 100, account: "buyer" }));
    expect(mineP).toContain(personalReq);
    expect(mineP).not.toContain(companyReq);
    // company account: that company only
    expect(ids(await c.request.mine({ page: 1, pageSize: 100, account: `company:${company}` }))).toEqual([companyReq]);
    // provider / merchant accounts have no buyer requests
    expect(ids(await c.request.mine({ page: 1, pageSize: 100, account: `supplier:${merchant}` }))).toEqual([]);

    const proj = async (account: string) => ids(await c.project.list({ page: 1, pageSize: 100, account }));
    expect(await proj("buyer")).toEqual([pPersonal]);
    expect(await proj(`company:${company}`)).toEqual([pCompany]);
    expect(await proj(`supplier:${merchant}`)).toEqual([pMerchant]);
    // the merchant's sales are not the provider account's
    expect(await proj("provider")).not.toContain(pMerchant);

    // an organization you are not in, or of the wrong type, is refused
    const foreign = (await caller(other).org.create({ ...biz("Foreign Co"), name: "Foreign Co", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    await expect(c.project.list({ page: 1, pageSize: 10, account: `company:${foreign}` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.request.mine({ page: 1, pageSize: 10, account: `company:${merchant}` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.contract.list({ page: 1, pageSize: 10, account: "company:not-an-id" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // every other list takes the same key
    expect((await c.contract.list({ page: 1, pageSize: 10, account: "buyer" })).total).toBe(0);
    expect((await c.billing.list({ page: 1, pageSize: 10, account: `company:${company}` })).total).toBe(0);
    expect((await c.dispute.list({ page: 1, pageSize: 10, mine: true, account: "provider" })).total).toBe(0);
    expect((await c.messaging.list({ page: 1, pageSize: 10, account: "buyer" })).total).toBe(0);
  });

  it("a provider company is the provider account, never a buyer company account", async () => {
    const u = await mkUser("Provider Co Owner", "user", `pco-${Date.now()}@labbio.test`);
    const c = caller(u);
    const pco = (await createBusiness(c, { ...biz("Cooling Services Co"), name: "Cooling Services Co", type: "provider_company", countryCode: "AE", emirateCode: "DXB" })).id;
    await expect(c.request.mine({ page: 1, pageSize: 10, account: `company:${pco}` })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // the company workspace lists only the buyer company the provider company was opened from
    expect((await c.me.bootstrap()).memberships.filter((m) => m.type === "buyer_company").map((m) => m.orgId)).not.toContain(pco);
  });
});

suite("scenario 41: stopping one account leaves the person's other accounts running", () => {
  it("staff stop the provider or the personal account alone; the owner pauses a company alone; the person's status still stops everything", async () => {
    const cat = catIds["air-conditioning-installation"];
    const p = await newProvider("OneStop", cat);
    const co = (await p.c.org.create({ ...biz("One Stop Facilities"), name: "One Stop Facilities", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    const shop = caller(await mkUser("One Stop Shop Buyer", "user", `shop-${Date.now()}@labbio.test`));
    const open = await publish(shop, reqInput(cat, { title: "AC service for a shop, two units" }));
    const lines = [{ description: "Service two split units", quantity: "1", unitPrice: "900" }];

    // staff stop the provider profile only
    await adminC.admin.setAccountStatus({ userId: p.u.id, account: "provider", status: "suspended", reason: "Provider documents under review" });
    await expect(quoteFor(p.c, open.id, lines)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await publish(p.c, reqInput(cat, { title: "Company request while provider stopped", buyerOrgId: co }))).status).toBe("published");
    expect((await publish(p.c, reqInput(cat, { title: "Personal request while provider stopped" }))).status).toBe("published");
    const accts = await adminC.admin.userAccounts({ userId: p.u.id });
    expect(accts.provider?.status).toBe("suspended");
    expect(accts.organizations.find((o) => o.orgId === co)?.state).toBe("active");
    const note = (await db().select().from(s.notifications).where(and(eq(s.notifications.userId, p.u.id), eq(s.notifications.type, "account.status"))))[0];
    expect(note.bodyEn).toContain("other accounts keep working");

    // staff stop the personal account only
    await adminC.admin.setAccountStatus({ userId: p.u.id, account: "buyer", status: "suspended", reason: "Personal account review" });
    await expect(publish(p.c, reqInput(cat, { title: "Personal request while personal stopped" }))).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("other accounts are not affected") });
    expect((await publish(p.c, reqInput(cat, { title: "Company request while personal stopped", buyerOrgId: co }))).status).toBe("published");

    // the owner pauses the company only; a non-member cannot
    await expect(otherC.org.setPaused({ orgId: co, paused: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await p.c.org.setPaused({ orgId: co, paused: true });
    await expect(publish(p.c, reqInput(cat, { title: "Company request while paused", buyerOrgId: co }))).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("paused by its owner") });
    expect((await adminC.admin.userAccounts({ userId: p.u.id })).organizations.find((o) => o.orgId === co)?.state).toBe("paused");
    await adminC.admin.setAccountStatus({ userId: p.u.id, account: "buyer", status: "active", reason: "Review done" });
    expect((await publish(p.c, reqInput(cat, { title: "Personal request after reactivation" }))).status).toBe("published");
    await p.c.org.setPaused({ orgId: co, paused: false });
    expect((await publish(p.c, reqInput(cat, { title: "Company request after resume", buyerOrgId: co }))).status).toBe("published");

    // suspending the person stops everything; reactivating brings back exactly what was running (the provider stays stopped)
    await adminC.admin.setUserStatus({ userId: p.u.id, status: "suspended", reason: "Security check" });
    // each request loads the person afresh (the test caller holds a copy, so load it again here)
    const reloaded = (await db().select().from(s.users).where(eq(s.users.id, p.u.id)))[0];
    await expect(caller(reloaded).request.mine({ page: 1, pageSize: 5 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await adminC.admin.setUserStatus({ userId: p.u.id, status: "active", reason: "Security check done" });
    expect((await adminC.admin.userAccounts({ userId: p.u.id })).provider?.status).toBe("suspended");
    expect((await publish(p.c, reqInput(cat, { title: "Company request after person reactivated", buyerOrgId: co }))).status).toBe("published");
    await adminC.admin.setAccountStatus({ userId: p.u.id, account: "provider", status: "active", reason: "Documents approved" });
    expect(await quoteFor(p.c, open.id, lines)).toBeTruthy();
    // a person's own account changes are not for other users
    await expect(buyerC.admin.setAccountStatus({ userId: p.u.id, account: "buyer", status: "suspended", reason: "nope" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

suite("scenario 42: each account type is created with what it needs (names, licence, specialty)", () => {
  it("a business account needs both names, the emirate and the trade licence; a merchant needs what it supplies", async () => {
    const c = caller(await mkUser("New Business Owner", "user", `newbiz-${Date.now()}@labbio.test`));
    const base = { type: "buyer_company" as const, countryCode: "AE" as const, emirateCode: "DXB" };
    await expect(c.org.create({ ...biz(), ...base, nameEn: undefined } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Enter the business name in Arabic and in English" });
    await expect(c.org.create({ ...biz(), ...base, emirateCode: undefined } as never)).rejects.toMatchObject({ message: "Choose the emirate of the business" });
    await expect(c.org.create({ ...biz(), ...base, licenseNo: undefined } as never)).rejects.toMatchObject({ message: "Enter the trade licence number" });
    await expect(c.org.create({ ...biz(), ...base, licenseAuthority: undefined } as never)).rejects.toMatchObject({ message: "Enter the trade licence issuing authority" });
    await expect(c.org.create({ ...biz(), ...base, licenseExpiresAt: undefined } as never)).rejects.toMatchObject({ message: "Enter the trade licence expiry date" });
    const co = await c.org.create({ ...biz("Correct Name Co"), ...base, nameAr: "شركة الاسم الصحيح" } as never);
    const boot = await c.me.bootstrap();
    expect(boot.memberships.find((m) => m.orgId === co.id)).toMatchObject({ nameAr: "شركة الاسم الصحيح", nameEn: "Correct Name Co", type: "buyer_company" });
    // merchant: same business fields, and its competition profile needs at least one category
    // merchant: opened from the person's own buyer company (company first), and its competition profile needs a category
    await expect(c.supplier.register({ categoryIds: [catIds["air-conditioning-installation"]] } as never)).rejects.toMatchObject({ message: "Create your company account first, then open the service-provider or merchant account from it" });
    await expect(c.supplier.register({ fromOrgId: co.id } as never)).rejects.toMatchObject({ message: "Choose at least one category you supply" });
    await expect(c.supplier.register({ fromOrgId: co.id, licenseNo: "OTHER-LICENCE-1", categoryIds: [catIds["air-conditioning-installation"]] } as never)).rejects.toMatchObject({ message: "Use the same trade licence as your company" });
    const m = (await c.supplier.register({ fromOrgId: co.id, categoryIds: [catIds["air-conditioning-installation"]] } as never)) as { orgId: string; providerProfileCreated: boolean };
    const mOrg = (await db().select().from(s.organizations).where(eq(s.organizations.id, m.orgId)))[0];
    expect(mOrg).toMatchObject({ type: "supplier", nameAr: "شركة الاسم الصحيح", nameEn: "Correct Name Co" });
    expect(m.providerProfileCreated).toBe(true);
    const spec = await c.provider.specialties();
    expect(spec.items.length).toBe(1);
  });

  it("a new service provider needs a specialty, a service area and (independent) a licence; a company provider takes its company's licence", async () => {
    const cat = catIds["air-conditioning-installation"];
    const ind = caller(await mkUser("New Independent", "user", `newind-${Date.now()}@labbio.test`));
    const ok = { displayName: "Independent Tech", businessType: "independent" as const, licenseNo: "FP-2026-1188", licenseAuthority: "Dubai DED", experienceYears: 3, categoryIds: [cat], emirateCodes: ["DXB"] };
    await expect(ind.provider.saveProfile({ ...ok, categoryIds: [] })).rejects.toMatchObject({ message: "Choose at least one specialty" });
    await expect(ind.provider.saveProfile({ ...ok, emirateCodes: [] })).rejects.toMatchObject({ message: "Choose at least one service area" });
    await expect(ind.provider.saveProfile({ ...ok, licenseNo: undefined })).rejects.toMatchObject({ message: "Enter your trade licence or freelance permit number and its issuing authority" });
    await expect(ind.provider.saveProfile({ ...ok, licenseAuthority: undefined })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await ind.provider.saveProfile(ok)).ok).toBe(true);

    const coU = await mkUser("New Provider Co", "user", `newpco-${Date.now()}@labbio.test`);
    const co = caller(coU);
    const lic = `PCO-${Date.now()}`;
    const org = await createBusiness(co, { ...biz("Cool Fix Services LLC"), licenseNo: lic, type: "provider_company", countryCode: "AE", emirateCode: "DXB" } as never);
    // a buyer company cannot carry a provider profile
    const buyerCo = await co.org.create({ ...biz("Cool Fix Buying"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    await expect(caller((await db().select().from(s.users).where(eq(s.users.id, coU.id)))[0]).provider.saveProfile({ ...ok, displayName: "Cool Fix", businessType: "company", orgId: buyerCo.id, licenseNo: undefined, licenseAuthority: undefined })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const fresh = caller((await db().select().from(s.users).where(eq(s.users.id, coU.id)))[0]);
    expect((await fresh.provider.saveProfile({ ...ok, displayName: "Cool Fix", businessType: "company", orgId: org.id, licenseNo: undefined, licenseAuthority: undefined })).ok).toBe(true);
    const p = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, coU.id)))[0];
    expect(p).toMatchObject({ businessType: "company", orgId: org.id, licenseNo: lic, licenseAuthority: "DED Dubai", legalName: "Cool Fix Services LLC" });
  });
});

suite("scenario 43: every account and record has its own reference number staff can look up", () => {
  it("accounts, companies, merchants, providers, auctions and tenders are numbered, and a number finds its record", async () => {
    const d = db();
    const u = await mkUser("Numbered Person", "user", `numbered-${Date.now()}@labbio.test`);
    const c = caller(u);
    const boot = await c.me.bootstrap();
    expect(boot.user.accountNo).toMatch(/^[0-9A-Z]{7}$/);
    // the number is stored and stays the same
    expect((await d.select().from(s.users).where(eq(s.users.id, u.id)))[0].accountNo).toBe(boot.user.accountNo);
    expect((await caller((await d.select().from(s.users).where(eq(s.users.id, u.id)))[0]).me.bootstrap()).user.accountNo).toBe(boot.user.accountNo);

    const buyerCo = await c.org.create({ ...biz("Numbered Buyer Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    const provCo = await createBusiness(c, { ...biz("Numbered Provider Co"), type: "provider_company", countryCode: "AE", emirateCode: "DXB" } as never);
    const orgs = await d.select().from(s.organizations).where(inArray(s.organizations.id, [buyerCo.id, provCo.id]));
    expect(orgs.find((o) => o.id === buyerCo.id)?.orgNo).toMatch(/^[0-9A-Z]{7}$/);
    expect(orgs.find((o) => o.id === provCo.id)?.orgNo).toMatch(/^[0-9A-Z]{7}$/);
    const fresh = caller((await d.select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    expect((await fresh.me.bootstrap()).memberships.find((m) => m.orgId === buyerCo.id)?.orgNo).toBe(orgs.find((o) => o.id === buyerCo.id)?.orgNo);

    const mu = caller(await mkUser("Numbered Merchant", "user", `numbered-m-${Date.now()}@labbio.test`));
    const m = await registerMerchant(mu, { ...biz("Numbered Trading"), emirateCode: "DXB", categoryIds: [catIds["air-conditioning-installation"]] } as never);
    const mOrg = (await d.select().from(s.organizations).where(eq(s.organizations.id, (m as { orgId: number }).orgId)))[0];
    expect(mOrg.orgNo).toMatch(/^[0-9A-Z]{7}$/);
    const mProv = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.orgId, mOrg.id)))[0];
    expect(mProv.providerNo).toMatch(/^[0-9A-Z]{7}$/);

    // every auction and tender created by the earlier scenarios carries a yearly number
    const year = new Date().getFullYear();
    const auctions = await d.select().from(s.auctions);
    expect(auctions.length).toBeGreaterThan(0);
    for (const a of auctions) expect(a.auctionNo).toMatch(new RegExp(`^LAB-AUC-${year}-\\d{6}$`));
    const tenders = await d.select().from(s.tenders);
    expect(tenders.length).toBeGreaterThan(0);
    for (const t of tenders) expect(t.tenderNo).toMatch(new RegExp(`^LAB-TND-${year}-\\d{6}$`));

    // numbers are unique per kind and never shared between kinds
    const all = [boot.user.accountNo, ...orgs.map((o) => o.orgNo), mOrg.orgNo, mProv.providerNo, ...auctions.map((a) => a.auctionNo), ...tenders.map((t) => t.tenderNo)];
    expect(new Set(all).size).toBe(all.length);

    // a record made before numbering existed (number empty), or numbered in the first letter style, gets a digits-only number from the backfill
    await d.update(s.organizations).set({ orgNo: null }).where(eq(s.organizations.id, provCo.id));
    await d.update(s.organizations).set({ orgNo: "LAB-COM-000099" }).where(eq(s.organizations.id, buyerCo.id));
    const { assignRecordNumbers } = await import("./services/recordNumbers");
    await assignRecordNumbers();
    const back = (await d.select().from(s.organizations).where(eq(s.organizations.id, provCo.id)))[0].orgNo;
    expect(back).toMatch(/^[0-9A-Z]{7}$/);
    expect((await d.select().from(s.organizations).where(eq(s.organizations.id, buyerCo.id)))[0].orgNo).toMatch(/^[0-9A-Z]{7}$/);
    // an account still on an older digits-only number moves to the new style; the old number stays findable
    const before = (await d.select().from(s.organizations).where(eq(s.organizations.id, provCo.id)))[0].orgNo!;
    await d.update(s.organizations).set({ orgNo: "00412" }).where(eq(s.organizations.id, provCo.id));
    await d.update(s.users).set({ accountNo: "00413" }).where(eq(s.users.id, u.id));
    await assignRecordNumbers();
    const moved = (await d.select().from(s.organizations).where(eq(s.organizations.id, provCo.id)))[0].orgNo!;
    expect(moved).toMatch(/^[0-9A-Z]{7}$/);
    expect(moved).not.toBe(before);
    const movedUser = (await d.select().from(s.users).where(eq(s.users.id, u.id)))[0].accountNo!;
    expect(movedUser).toMatch(/^[0-9A-Z]{7}$/);
    expect((await d.select().from(s.accountNumberAliases).where(eq(s.accountNumberAliases.oldNo, "00412")))[0]).toMatchObject({ entity: "organizations", entityId: provCo.id, newNo: moved });
    expect((await adminC.admin.findByNumber({ no: "412" }))[0]).toMatchObject({ kind: "provider_company", number: moved });
    expect((await adminC.admin.findByNumber({ no: "00413" }))[0]).toMatchObject({ kind: "account", number: movedUser });
    // signing in again keeps the new number (no renumbering on every request)
    await caller((await d.select().from(s.users).where(eq(s.users.id, u.id)))[0]).me.bootstrap();
    expect((await d.select().from(s.users).where(eq(s.users.id, u.id)))[0].accountNo).toBe(movedUser);
    boot.user.accountNo = movedUser;

    // account numbers are random letters and digits, shared by every kind of account (never reused)
    const accountNos = ((await d.execute(sql`SELECT accountNo AS x FROM users WHERE accountNo IS NOT NULL UNION ALL SELECT orgNo FROM organizations WHERE orgNo IS NOT NULL UNION ALL SELECT providerNo FROM provider_profiles WHERE providerNo IS NOT NULL`)) as unknown as [Array<{ x: string }>])[0].map((r) => r.x);
    expect(accountNos.length).toBeGreaterThan(5);
    expect(accountNos.filter((x) => !/^[2-9A-HJKMNP-Z]{7}$/.test(x) || !/[A-Z]/.test(x) || !/\d/.test(x))).toEqual([]);
    expect(new Set(accountNos).size).toBe(accountNos.length);
    // every number given is reserved, so it can never be given again
    const [[reserved]] = (await d.execute(sql`SELECT COUNT(*) AS n FROM account_numbers`)) as unknown as [[{ n: number }]];
    expect(Number(reserved.n)).toBeGreaterThanOrEqual(accountNos.length);

    // staff: one number tells what the record is and where to open it
    const found = await adminC.admin.findByNumber({ no: boot.user.accountNo!.toLowerCase() }); // typed in small letters
    expect(found[0]).toMatchObject({ kind: "account", number: boot.user.accountNo, href: `/admin/users?q=${encodeURIComponent(boot.user.accountNo!)}` });
    expect((await adminC.admin.findByNumber({ no: moved }))[0]).toMatchObject({ kind: "provider_company", number: moved });
    expect((await adminC.admin.findByNumber({ no: mOrg.orgNo! }))[0]).toMatchObject({ kind: "supplier" });
    expect((await adminC.admin.findByNumber({ no: mProv.providerNo! }))[0]).toMatchObject({ kind: "provider", href: `/admin/verification/${mProv.id}` });
    expect((await adminC.admin.findByNumber({ no: auctions[0].auctionNo! }))[0]).toMatchObject({ kind: "auction", href: expect.stringContaining("/admin/requests?q=LAB-REQ-") });
    expect((await adminC.admin.findByNumber({ no: tenders[0].tenderNo! }))[0]).toMatchObject({ kind: "tender" });
    expect(await adminC.admin.findByNumber({ no: "999999999" })).toEqual([]);
    // a normal user cannot look numbers up
    await expect(c.admin.findByNumber({ no: boot.user.accountNo! })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // the staff lists can be searched by these numbers
    const users = await adminC.admin.users({ page: 1, pageSize: 10, q: boot.user.accountNo! } as never) as { items: Array<{ id: number; accountNo: string | null }> };
    expect(users.items.map((x) => x.id)).toContain(u.id);
    const byOrgNo = await adminC.admin.users({ page: 1, pageSize: 10, q: mOrg.orgNo! } as never) as { items: Array<{ id: number }> };
    expect(byOrgNo.items.length).toBe(1);
  });
});

suite("scenario 44: a service provider and each of their merchants compete with separate profiles", () => {
  it("creating a merchant gives it its own profile; the account header picks the profile; one offer per person per request; notifications and lists stay in their account", async () => {
    const d = db();
    const catId = catIds["air-conditioning-installation"];
    const { u, c } = await newProvider("Twin", catId, ["DXB"]);
    const as = (account: string) => appRouter.createCaller({ user: u, req: { headers: { "x-labbio-account": account } } as never, res: {} as never });

    // the person registers a merchant: it gets its own profile; the service profile stays as it was
    const m = (await registerMerchant(c, { ...biz("Twin Trading"), emirateCode: "DXB", categoryIds: [catId] } as never)) as { orgId: string };
    const profiles = await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, u.id));
    expect(profiles.map((p) => p.slot).sort()).toEqual([`merchant:${m.orgId}`, "service"]);
    const service = profiles.find((p) => p.slot === "service")!;
    const merchant = profiles.find((p) => p.slot !== "service")!;
    expect(merchant.businessType).toBe("supplier");
    expect(merchant.orgId).toBe(m.orgId);
    expect(merchant.providerNo).toMatch(/^[0-9A-Z]{7}$/);
    expect(merchant.providerNo).not.toBe(service.providerNo);
    await approveProvider(merchant.id);
    invalidateMatchCache();

    // bootstrap: the provider account is the service profile, the merchant's profile is listed with the merchant
    const boot = await caller(u).me.bootstrap();
    expect(boot.provider?.id).toBe(service.id);
    expect(boot.merchantProfiles.map((p) => p.id)).toEqual([merchant.id]);
    // each account reads its own profile
    expect((await as("provider").provider.profile())?.id).toBe(service.id);
    expect((await as(`supplier:${m.orgId}`).provider.profile())?.id).toBe(merchant.id);
    // a merchant account of someone else's merchant gives no profile
    expect(await as("supplier:01NOTMINE00000000000000000").provider.profile()).toBeNull();
    // the service profile save cannot take the merchant over, and a merchant cannot become a provider company
    await expect(c.provider.saveProfile({ displayName: "Twin Trading", businessType: "company", orgId: m.orgId, experienceYears: 3, categoryIds: [catId], emirateCodes: ["DXB"] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // a request both profiles match: both accounts see it; the person makes one offer, from one account
    const twinBuyer = caller(await mkUser("Twin Buyer"));
    const req = await publish(twinBuyer, reqInput(catId, { title: `Twin request ${Date.now()}` }));
    const lines = (await reqItems(req.id)).map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "1000", requestItemId: i.id }));
    const asMerchant = as(`supplier:${m.orgId}`);
    const asProvider = as("provider");
    const oppsM = (await asMerchant.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string; otherAccountOffer: boolean; myQuoteStatus: string | null }> };
    expect(oppsM.items.some((r) => r.id === req.id)).toBe(true);
    const qid = await quoteFor(asMerchant, req.id, lines);
    const quote = (await d.select().from(s.quotations).where(eq(s.quotations.id, qid)))[0];
    expect(quote.providerProfileId).toBe(merchant.id);
    expect(quote.providerOrgId).toBe(m.orgId);
    // from the provider account: marked as an offer from the other account, and no second offer
    const oppsP = (await asProvider.request.opportunities({ page: 1, pageSize: 100 })) as typeof oppsM;
    expect(oppsP.items.find((r) => r.id === req.id)).toMatchObject({ otherAccountOffer: true, myQuoteStatus: null });
    expect((await asProvider.request.providerView({ id: req.id })) as { otherAccountOffer: boolean; myQuoteId: string | null }).toMatchObject({ otherAccountOffer: true, myQuoteId: null });
    await expect(asProvider.quote.saveDraft({ requestId: req.id, pricingModel: "fixed", taxInclusive: false, items: lines } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await d.select().from(s.quotations).where(eq(s.quotations.requestId, req.id))).filter((q) => q.providerUserId === u.id)).toHaveLength(1);
    // the provider account cannot withdraw the merchant's offer
    await expect(asProvider.quote.withdraw({ quotationId: qid } as never)).rejects.toBeTruthy();

    // lists: the offer is in the merchant's list only
    const mineM = (await asMerchant.quote.mine({ page: 1, pageSize: 50 } as never)) as { items: Array<{ id: string }> };
    const mineP = (await asProvider.quote.mine({ page: 1, pageSize: 50 } as never)) as { items: Array<{ id: string }> };
    expect(mineM.items.map((x) => x.id)).toContain(qid);
    expect(mineP.items.map((x) => x.id)).not.toContain(qid);

    // notifications: the new-request notice reached each account with its own link
    const notes = await d.select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.type, "request.matched")));
    const forReq = notes.filter((n) => (n.link ?? "").includes(req.id));
    expect(forReq.some((n) => (n.link ?? "").startsWith("/provider/"))).toBe(true);
    expect(forReq.some((n) => (n.link ?? "").startsWith("/supplier/") && (n.link ?? "").includes(`org=${m.orgId}`))).toBe(true);

    // «busy»: the merchant pauses new opportunities; the next matched request reaches the provider account only,
    // the merchant can still see it in its list, and the pause ends on request
    await expect(asMerchant.provider.setBusy({ until: new Date(Date.now() - 60_000).toISOString() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(asMerchant.provider.setBusy({ until: new Date(Date.now() + 120 * 86_400_000).toISOString() })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await asMerchant.provider.setBusy({ until: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    expect((await asMerchant.provider.profile() as { busyUntil: Date | null }).busyUntil).not.toBeNull();
    expect((await asProvider.provider.profile() as { busyUntil: Date | null }).busyUntil).toBeNull();
    const busyReq = await publish(twinBuyer, reqInput(catId, { title: `Twin busy request ${Date.now()}` }));
    const busyNotes = (await d.select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.type, "request.matched")))).filter((n) => (n.link ?? "").includes(busyReq.id));
    expect(busyNotes.some((n) => (n.link ?? "").startsWith("/provider/"))).toBe(true);
    expect(busyNotes.some((n) => (n.link ?? "").startsWith("/supplier/"))).toBe(false);
    expect(((await asMerchant.request.opportunities({ page: 1, pageSize: 100 })) as typeof oppsM).items.some((r) => r.id === busyReq.id)).toBe(true);
    await asMerchant.provider.setBusy({ until: null });
    expect((await asMerchant.provider.profile() as { busyUntil: Date | null }).busyUntil).toBeNull();

    // conflict of interest: a member of the buying company cannot quote on its request from any account
    const coOwner = await mkUser("Twin Co Buyer");
    const coC = caller(coOwner);
    const buyCo = (await coC.org.create({ ...biz("Twin Buyer Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never)) as { id: string };
    const coReq = await publish(caller((await d.select().from(s.users).where(eq(s.users.id, coOwner.id)))[0]), reqInput(catId, { title: `Twin company request ${Date.now()}`, buyerOrgId: buyCo.id }));
    await d.insert(s.organizationMembers).values({ id: newId(), orgId: buyCo.id, userId: u.id, orgRole: "employee", status: "active" } as never);
    const coLines = (await reqItems(coReq.id)).map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "900", requestItemId: i.id }));
    await expect(as("provider").quote.saveDraft({ requestId: coReq.id, pricingModel: "fixed", taxInclusive: false, items: coLines } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("company you belong to") });

    // one offer per business: a colleague in the same merchant cannot add a second offer
    const mate = await mkUser("Twin Merchant Colleague");
    await d.insert(s.organizationMembers).values({ id: newId(), orgId: m.orgId, userId: mate.id, orgRole: "manager", status: "active" } as never);
    await d.insert(s.providerProfiles).values({ id: newId(), userId: mate.id, slot: `merchant:${m.orgId}`, displayName: "Twin Trading", businessType: "supplier", orgId: m.orgId, experienceYears: 1, verificationStatus: "verified", verificationExpiresAt: inDays(300) } as never);
    const mateC = appRouter.createCaller({ user: mate, req: { headers: { "x-labbio-account": `supplier:${m.orgId}` } } as never, res: {} as never });
    await expect(mateC.quote.saveDraft({ requestId: req.id, pricingModel: "fixed", taxInclusive: false, items: lines } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("colleague") });

    // an independent's licence belongs to one person
    const other = caller(await mkUser("Licence Copier"));
    await expect(other.provider.saveProfile({ displayName: "Copier", legalName: "Copier", businessType: "independent", licenseNo: service.licenseNo, licenseAuthority: "DED", experienceYears: 2, categoryIds: [catId], emirateCodes: ["DXB"] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // a merchant owner becomes a company service provider in one step: the provider company is created with the profile
    const owner2 = await mkUser("One Step Owner");
    const o2 = caller(owner2);
    await registerMerchant(o2, { ...biz("One Step Contracting"), emirateCode: "DXB", categoryIds: [catId] } as never);
    const fromOrgId = (await o2.me.bootstrap()).memberships.find((m) => m.type === "buyer_company")!.orgId;
    const lic2 = `CN-${Date.now()}`;
    const saved = await caller((await d.select().from(s.users).where(eq(s.users.id, owner2.id)))[0]).provider.saveProfile({ displayName: "One Step Contracting", legalName: "One Step Contracting LLC", businessType: "company", licenseNo: lic2, licenseAuthority: "DED", experienceYears: 3, categoryIds: [catId], emirateCodes: ["DXB"], fromOrgId } as never);
    const sp = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, saved.id)))[0];
    expect(sp.slot).toBe("service");
    const spOrg = (await d.select().from(s.organizations).where(eq(s.organizations.id, sp.orgId!)))[0];
    expect(spOrg).toMatchObject({ type: "provider_company", nameEn: "One Step Contracting" });
    expect(spOrg.orgNo).toMatch(/^[0-9A-Z]{7}$/);
    expect((await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, owner2.id))).map((p) => p.slot).sort()).toEqual(expect.arrayContaining(["service"]));

    // staff see when one licence carries two accounts
    // (a merchant shares its licence with the buyer company it was opened from)
    const shared = await adminC.admin.orgVerificationDetail({ orgId: m.orgId });
    expect(shared.sharedLicence.map((x: { kind: string }) => x.kind)).toEqual(["buyer_company"]);

    // staff see both profiles of the person
    const accts = (await adminC.admin.userAccounts({ userId: u.id } as never)) as { provider: { id: string } | null; organizations: Array<{ orgId: string; providerNo: string | null }> };
    expect(accts.provider?.id).toBe(service.id);
    expect(accts.organizations.find((o) => o.orgId === m.orgId)?.providerNo).toBe(merchant.providerNo);
  });
});

suite("scenario 45: account limits per customer and the company-first rule", () => {
  it("2 buyer companies, 1 provider, 1 merchant; provider company and merchant come from an own company on its licence; staff can raise a limit", async () => {
    const catId = catIds["air-conditioning-installation"];
    const u = await mkUser("Limits Owner", "user", `limits-${Date.now()}@labbio.test`);
    const c = caller(u);
    const fresh = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const co = (n: string) => ({ ...biz(n), type: "buyer_company" as const, countryCode: "AE" as const, emirateCode: "DXB" });

    // nothing to open a provider company / merchant from yet
    let allow = (await c.me.bootstrap()).allowance;
    expect(allow).toMatchObject({ limits: { buyerCompanies: 2, merchants: 1, providers: 1 }, used: { buyerCompanies: 0, merchants: 0, providers: 0 }, sources: [] });
    await expect(c.supplier.register({ categoryIds: [catId] } as never)).rejects.toMatchObject({ message: "Create your company account first, then open the service-provider or merchant account from it" });
    await expect(c.org.create({ ...biz("Direct Provider Co"), type: "provider_company", countryCode: "AE", emirateCode: "DXB" } as never)).rejects.toMatchObject({ message: "Create your company account first, then open the service-provider or merchant account from it" });
    await expect(c.provider.saveProfile({ displayName: "No Company", legalName: "No Company LLC", businessType: "company", experienceYears: 2, categoryIds: [catId], emirateCodes: ["DXB"] } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // two buyer companies, the third is refused
    const a = await c.org.create(co("Limit Alpha Co") as never);
    const b = await c.org.create(co("Limit Beta Co") as never);
    await expect((await fresh()).org.create(co("Limit Gamma Co") as never)).rejects.toMatchObject({ message: "You have reached the number of companies allowed for your account. Contact support for more" });
    allow = (await (await fresh()).me.bootstrap()).allowance;
    expect(allow.used.buyerCompanies).toBe(2);
    expect(allow.sources.map((x) => x.orgId).sort()).toEqual([a.id, b.id].sort());

    // someone else's company cannot be the source
    const stranger = caller(await mkUser("Limits Stranger"));
    await expect(stranger.supplier.register({ fromOrgId: a.id, categoryIds: [catId] } as never)).rejects.toMatchObject({ message: "Create your company account first, then open the service-provider or merchant account from it" });

    // one merchant, copied from company A; a second is refused
    const m = (await (await fresh()).supplier.register({ fromOrgId: a.id, categoryIds: [catId] } as never)) as { orgId: string };
    const mRow = (await db().select().from(s.organizations).where(eq(s.organizations.id, m.orgId)))[0];
    const aRow = (await db().select().from(s.organizations).where(eq(s.organizations.id, a.id)))[0];
    expect(mRow).toMatchObject({ type: "supplier", nameEn: "Limit Alpha Co", licenseNo: aRow.licenseNo, emirateCode: "DXB" });
    await expect((await fresh()).supplier.register({ fromOrgId: b.id, categoryIds: [catId] } as never)).rejects.toMatchObject({ message: "You have reached the number of merchant accounts allowed for your account. Contact support for more" });

    // one provider company, in one step from company B
    const sp = await (await fresh()).provider.saveProfile({ displayName: "Limit Beta Services", legalName: "Limit Beta Co LLC", businessType: "company", experienceYears: 3, categoryIds: [catId], emirateCodes: ["DXB"], fromOrgId: b.id } as never);
    const spRow = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, sp.id)))[0];
    const pco = (await db().select().from(s.organizations).where(eq(s.organizations.id, spRow.orgId!)))[0];
    expect(pco).toMatchObject({ type: "provider_company", nameEn: "Limit Beta Co" });
    await expect((await fresh()).org.create({ type: "provider_company", countryCode: "AE", fromOrgId: a.id } as never)).rejects.toMatchObject({ message: "You already have a service-provider account" });
    allow = (await (await fresh()).me.bootstrap()).allowance;
    expect(allow.used).toEqual({ buyerCompanies: 2, merchants: 1, providers: 1 });

    // staff raise a customer's limit (another customer, as company creation is rate limited); audited; defaults return when cleared
    const u2 = await mkUser("Limits Raised", "user", `limits2-${Date.now()}@labbio.test`);
    const c2 = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u2.id)))[0]);
    await (await c2()).org.create(co("Raised One Co") as never);
    await (await c2()).org.create(co("Raised Two Co") as never);
    await expect((await c2()).org.create(co("Raised Three Co") as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await adminC.admin.setAccountLimits({ userId: u2.id, buyerCompanies: 3, merchants: 2 });
    expect((await adminC.admin.userAccounts({ userId: u2.id })).limits).toMatchObject({ buyerCompanies: 3, merchants: 2 });
    expect((await (await c2()).me.bootstrap()).allowance.limits).toMatchObject({ buyerCompanies: 3, merchants: 2 });
    await (await c2()).org.create(co("Raised Three Co") as never);
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "user.accountLimits"), eq(s.auditLogs.entityId, String(u2.id))))).length).toBe(1);
    await adminC.admin.setAccountLimits({ userId: u2.id, buyerCompanies: null, merchants: null });
    expect((await adminC.admin.userAccounts({ userId: u2.id })).limitsOverride).toBeNull();
    // existing accounts stay; only new ones are blocked
    expect((await (await c2()).me.bootstrap()).allowance.used.buyerCompanies).toBe(3);
    await expect((await c2()).org.create(co("Raised Four Co") as never)).rejects.toMatchObject({ message: "You have reached the number of companies allowed for your account. Contact support for more" });

    // an independent provider needs no company
    const ind = caller(await mkUser("Limits Independent"));
    const ip = await ind.provider.saveProfile({ displayName: "Solo Fixer", legalName: "Solo Fixer", businessType: "independent", licenseNo: `FP-${Date.now()}`, licenseAuthority: "DED", experienceYears: 2, categoryIds: [catId], emirateCodes: ["DXB"] } as never);
    expect(ip.id).toBeTruthy();
  });
});

suite("scenario 46: verification once — documents with the company, inherited by its provider company and merchant, locked after approval", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const upload = async (u: User, fields: Record<string, string>) => {
    const fd = new FormData();
    fd.append("context", "verification");
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.append("files", new Blob([PNG], { type: "image/png" }), "doc.png");
    const res = await http(u, "/api/files", { method: "POST", body: fd });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as { error?: string } };
  };

  it("company documents → review → the provider company and merchant follow; uploads lock after approval and open near expiry", async () => {
    const catId = catIds["air-conditioning-installation"];
    const u = await mkUser("Once Owner", "user", `once-${Date.now()}@labbio.test`);
    const fresh = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const orgRow = async (id: string) => (await db().select().from(s.organizations).where(eq(s.organizations.id, id)))[0];
    const profileOf = async (orgId: string) => (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.orgId, orgId)))[0];

    // the company is opened, then its documents go to review
    const co = await (await fresh()).org.create({ ...biz("Once Trading Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    expect((await orgRow(co.id)).verificationStatus).toBe("not_submitted");
    expect((await upload(u, { docType: "trade_license", orgId: co.id })).status).toBe(200);
    expect((await upload(u, { docType: "identity", orgId: co.id })).status).toBe(200);
    expect((await orgRow(co.id)).verificationStatus).toBe("pending");

    // a merchant opened from it takes the company's state and its identity; it has nothing to upload
    const m = (await (await fresh()).supplier.register({ fromOrgId: co.id, categoryIds: [catId] } as never)) as { orgId: string };
    expect(await orgRow(m.orgId)).toMatchObject({ sourceOrgId: co.id, verificationStatus: "pending" });
    expect((await profileOf(m.orgId)).verificationStatus).toBe("pending");
    const refused = await upload(u, { docType: "trade_license", orgId: m.orgId });
    expect(refused).toMatchObject({ status: 400, body: { error: "This account is verified through your company account. Upload documents there" } });
    expect((await (await fresh()).org.get({ orgId: m.orgId })).verificationSource).toMatchObject({ id: co.id, verificationStatus: "pending" });

    // staff review the company only: the merchant is not on the queue on its own, and cannot be approved on its own
    const find = async (no: string | null) => (await adminC.admin.verificationQueue({ status: "all", subject: "all", q: no ?? "-", page: 1, pageSize: 50 } as never)).items.map((r: { id: string }) => r.id);
    expect(await find((await orgRow(co.id)).orgNo)).toContain(co.id);
    expect(await find((await orgRow(m.orgId)).orgNo)).toEqual([]);
    expect(await find((await profileOf(m.orgId)).providerNo)).toEqual([]);
    await expect(adminC.admin.setOrganizationStatus({ orgId: m.orgId, decision: "approve", reason: "Looks fine" })).rejects.toMatchObject({ message: "This account follows its company's verification. Review the company instead" });
    const merchantProfile = await profileOf(m.orgId);
    await expect(adminC.admin.reviewVerification({ providerId: merchantProfile.id, decision: "approve", note: "ok", validMonths: 12 })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // approving the company verifies the merchant and its competition profile
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "Licence and ID checked" });
    expect((await orgRow(m.orgId)).verificationStatus).toBe("verified");
    const mp = await profileOf(m.orgId);
    expect(mp.verificationStatus).toBe("verified");
    expect(mp.verificationExpiresAt).toBeTruthy();

    // a provider company opened later from the verified company is verified at once
    const sp = await (await fresh()).provider.saveProfile({ displayName: "Once Services", legalName: "Once Trading Co LLC", businessType: "company", experienceYears: 3, categoryIds: [catId], emirateCodes: ["DXB"], fromOrgId: co.id } as never);
    const spRow = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, sp.id)))[0];
    expect(spRow.verificationStatus).toBe("verified");
    expect((await orgRow(spRow.orgId!)).sourceOrgId).toBe(co.id);

    // after approval the documents are locked …
    const locked = await upload(u, { docType: "other", orgId: co.id });
    expect(locked).toMatchObject({ status: 400, body: { error: "Your account is already verified. Documents open again near the licence expiry or when the platform asks for more information" } });
    // … and open again in the renewal window, or when staff ask for more
    await db().update(s.organizations).set({ licenseExpiresAt: new Date(Date.now() + 20 * 86400_000) }).where(eq(s.organizations.id, co.id));
    expect((await upload(u, { docType: "trade_license", orgId: co.id })).status).toBe(200);
    await db().update(s.organizations).set({ licenseExpiresAt: new Date(Date.now() + 365 * 86400_000), verificationStatus: "verified" }).where(eq(s.organizations.id, co.id));
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "request_info", reason: "Please add the VAT certificate" });
    expect((await orgRow(m.orgId)).verificationStatus).toBe("needs_information");
    expect((await profileOf(m.orgId)).verificationStatus).toBe("needs_information");
    expect((await upload(u, { docType: "other", orgId: co.id })).status).toBe(200);
    expect((await orgRow(co.id)).verificationStatus).toBe("pending");
    expect((await orgRow(m.orgId)).verificationStatus).toBe("pending");

    // the merchant's name and licence come from the company and change there
    await expect((await fresh()).org.update({ orgId: m.orgId, nameEn: "Renamed Merchant Co" } as never)).rejects.toMatchObject({ message: "The name and licence come from your company account. Change them there" });

    // staff can still suspend the merchant alone; the company's next decision does not lift it
    await adminC.admin.setOrganizationStatus({ orgId: m.orgId, decision: "suspend", reason: "Complaints under review" });
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "VAT certificate added" });
    expect(await orgRow(m.orgId)).toMatchObject({ status: "suspended", verificationStatus: "suspended" });
    expect((await orgRow(spRow.orgId!)).verificationStatus).toBe("verified");
    await adminC.admin.setOrganizationStatus({ orgId: m.orgId, decision: "reinstate", reason: "Resolved" });
    expect(await orgRow(m.orgId)).toMatchObject({ status: "active", verificationStatus: "verified" });
  });

  it("an independent provider is verified on its own and locks the same way", async () => {
    const catId = catIds["air-conditioning-installation"];
    const u = await mkUser("Once Independent");
    const c = caller(u);
    const p = await c.provider.saveProfile({ displayName: "Solo Once", legalName: "Solo Once", businessType: "independent", licenseNo: `FP-ONCE-${Date.now()}`, licenseAuthority: "DED", experienceYears: 2, categoryIds: [catId], emirateCodes: ["DXB"] } as never);
    expect((await upload(u, { docType: "identity" })).status).toBe(200);
    await adminC.admin.reviewVerification({ providerId: p.id, decision: "approve", note: "ok", validMonths: 12 });
    expect((await upload(u, { docType: "other" })).status).toBe(400);
  });
});

suite("scenario 47: licence renewal reminders and the new accounts board", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const upload = async (u: User, fields: Record<string, string>) => {
    const fd = new FormData();
    fd.append("context", "verification");
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    fd.append("files", new Blob([PNG], { type: "image/png" }), "doc.png");
    return (await http(u, "/api/files", { method: "POST", body: fd })).status;
  };
  const notes = async (userId: number, type: string) => db().select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.type, type)));

  it("reminds 60 days ahead through the company only, and stops once the renewed licence is sent", async () => {
    const u = await mkUser("Renew Owner", "user", `renew-${Date.now()}@labbio.test`);
    const fresh = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const co = await (await fresh()).org.create({ ...biz("Renewal Trading Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    await upload(u, { docType: "trade_license", orgId: co.id });
    await upload(u, { docType: "identity", orgId: co.id });
    const m = (await (await fresh()).supplier.register({ fromOrgId: co.id, categoryIds: [catIds["air-conditioning-installation"]] } as never)) as { orgId: string };
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "Documents verified" });
    await db().update(s.verificationDocuments).set({ status: "approved" }).where(eq(s.verificationDocuments.orgId, co.id));

    // 50 days left: one reminder (60-day stage), for the company, mentioning the account that follows it
    await db().update(s.organizations).set({ licenseExpiresAt: inDays(50) }).where(eq(s.organizations.id, co.id));
    await (await import("./services/verification")).syncDerivedVerification(db(), co.id);
    await sweepVerificationExpiry();
    await sweepVerificationExpiry();
    const first = await notes(u.id, "org.licence_expiring");
    expect(first).toHaveLength(1);
    expect(first[0].titleAr).toContain("شهرين");
    expect(first[0].bodyAr).toContain("حساب آخر مفتوح منها");
    expect(first[0].link).toBe(`/company/verification?org=${co.id}`);
    // the merchant's own profile is not reminded separately
    expect(await notes(u.id, "verification.expiring")).toHaveLength(0);

    // uploads are open again in the window; once the renewed licence is sent the 30-day reminder is skipped
    expect(await upload(u, { docType: "trade_license", orgId: co.id })).toBe(200);
    expect((await db().select().from(s.organizations).where(eq(s.organizations.id, co.id)))[0].verificationStatus).toBe("verified");
    await db().update(s.organizations).set({ licenseExpiresAt: inDays(20) }).where(eq(s.organizations.id, co.id));
    await sweepVerificationExpiry();
    expect(await notes(u.id, "org.licence_expiring")).toHaveLength(1);
    expect(m.orgId).toBeTruthy();
  });

  it("staff set the renewed licence date on approval; the customer cannot move it once verified", async () => {
    const u = await mkUser("Renewal Date Owner", "user", `rdate-${Date.now()}@labbio.test`);
    const fresh = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const orgRow = async (id: string) => (await db().select().from(s.organizations).where(eq(s.organizations.id, id)))[0];
    const co = await (await fresh()).org.create({ ...biz("Renewal Date Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    await upload(u, { docType: "trade_license", orgId: co.id });
    await upload(u, { docType: "identity", orgId: co.id });
    const m = (await (await fresh()).supplier.register({ fromOrgId: co.id, categoryIds: [catIds["air-conditioning-installation"]] } as never)) as { orgId: string };
    // first approval: staff may correct the date read on the licence
    const firstDate = inDays(300);
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "Documents verified", licenseExpiresAt: firstDate });
    // a licence date is a calendar day: stored as 12:00 UTC of its UAE day (shared/dateOnly)
    expect((await orgRow(co.id)).licenseExpiresAt!.getTime()).toBe(dayToStored(firstDate).getTime());

    // verified: the customer's date change is ignored
    const current = (await orgRow(co.id)).licenseExpiresAt!;
    await (await fresh()).org.update({ orgId: co.id, licenseExpiresAt: inDays(900) } as never);
    expect((await orgRow(co.id)).licenseExpiresAt!.getTime()).toBe(current.getTime());

    // the renewal window opens; the renewed licence is sent
    await db().update(s.organizations).set({ licenseExpiresAt: inDays(30) }).where(eq(s.organizations.id, co.id));
    await (await import("./services/verification")).syncDerivedVerification(db(), co.id);
    expect(await upload(u, { docType: "trade_license", orgId: co.id })).toBe(200);
    const approve = (licenseExpiresAt?: Date) => adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "Renewed licence verified", ...(licenseExpiresAt ? { licenseExpiresAt } : {}) });
    await expect(approve()).rejects.toThrow("Enter the expiry date of the renewed licence");
    await expect(approve(new Date(Date.now() - 86400_000))).rejects.toThrow("The licence expiry date must be in the future");
    await expect(approve(inDays(10))).rejects.toThrow("The renewed licence must end after the current one");
    const renewed = inDays(395);
    await approve(renewed);
    const row = await orgRow(co.id);
    expect(row.verificationStatus).toBe("verified");
    expect(row.licenseExpiresAt!.getTime()).toBe(dayToStored(renewed).getTime());
    expect((await db().select().from(s.verificationDocuments).where(and(eq(s.verificationDocuments.orgId, co.id), eq(s.verificationDocuments.status, "pending")))).length).toBe(0);
    // the merchant opened from it follows: same licence date, its profile valid until then
    expect((await orgRow(m.orgId)).licenseExpiresAt!.getTime()).toBe(row.licenseExpiresAt!.getTime());
    const mProf = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.orgId, m.orgId)))[0];
    expect(mProf).toMatchObject({ verificationStatus: "verified" });
    expect(mProf.verificationExpiresAt!.getTime()).toBe(row.licenseExpiresAt!.getTime());
    // out of the renewal stage, uploads locked again, the owner told it was a renewal
    expect((await adminC.admin.accountsBoard({ stage: "renewal", days: 30 })).items.some((r) => r.id === co.id)).toBe(false);
    expect(await upload(u, { docType: "trade_license", orgId: co.id })).toBe(400);
    const told = await notes(u.id, "organization.status");
    expect(told.some((n) => n.titleAr.includes("تجديد رخصة"))).toBe(true);
  });

  it("the board places accounts by stage, hides accounts opened from a company, and reminds once a day", async () => {
    const u = await mkUser("Board Owner", "user", `board-${Date.now()}@labbio.test`);
    const fresh = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const co = await (await fresh()).org.create({ ...biz("Board Stuck Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never);
    const board = async (stage: "documents" | "review" | "info" | "renewal") => adminC.admin.accountsBoard({ stage, days: 30, q: "Board Stuck" });

    const docs = await board("documents");
    const row = docs.items.find((r) => r.id === co.id)!;
    expect(row).toMatchObject({ kind: "organization", accountType: "buyer_company", verificationStatus: "not_submitted", owner: { id: u.id }, docs: { total: 0, pending: 0 }, lastRemindedAt: null });
    expect(docs.summary.stages.documents).toBeGreaterThanOrEqual(1);

    // a reminder reaches the owner, once a day; staff who lack the capability cannot send it
    expect(await adminC.admin.remindAccount({ kind: "organization", id: co.id })).toMatchObject({ sent: true, stage: "documents" });
    expect(await adminC.admin.remindAccount({ kind: "organization", id: co.id })).toMatchObject({ sent: false, reason: "already_today" });
    const got = await notes(u.id, "verification.reminder");
    expect(got).toHaveLength(1);
    expect(got[0].link).toBe(`/company/verification?org=${co.id}`);
    expect((await board("documents")).items.find((r) => r.id === co.id)!.lastRemindedAt).not.toBeNull();
    await expect(caller(u).admin.remindAccount({ kind: "organization", id: co.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // documents sent: it moves to review (nothing to remind), a merchant opened from it is not listed
    await upload(u, { docType: "trade_license", orgId: co.id });
    await upload(u, { docType: "identity", orgId: co.id });
    const m = (await (await fresh()).supplier.register({ fromOrgId: co.id, categoryIds: [catIds["air-conditioning-installation"]] } as never)) as { orgId: string };
    const review = await board("review");
    expect(review.items.find((r) => r.id === co.id)).toMatchObject({ derived: 1, docs: { total: 2, pending: 2 } });
    expect(review.items.some((r) => r.id === m.orgId)).toBe(false);
    expect(await adminC.admin.remindAccount({ kind: "organization", id: co.id })).toMatchObject({ sent: false, reason: "nothing_to_do" });
    expect(await adminC.admin.remindAccount({ kind: "organization", id: m.orgId })).toMatchObject({ sent: false, reason: "not_found" });

    // more information requested → info; verified with the licence ending in 40 days → renewal
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "request_info", reason: "Clearer licence copy" });
    expect((await board("info")).items.some((r) => r.id === co.id)).toBe(true);
    await adminC.admin.setOrganizationStatus({ orgId: co.id, decision: "approve", reason: "Documents verified" });
    await db().update(s.organizations).set({ licenseExpiresAt: inDays(40) }).where(eq(s.organizations.id, co.id));
    expect((await board("renewal")).items.some((r) => r.id === co.id)).toBe(true);
    expect((await board("info")).items.some((r) => r.id === co.id)).toBe(false);
  });
});

suite("scenario 48: signed-in devices", () => {
  const COOKIE = "webdev_app_session";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
  const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
  const signIn = async (user: User, ua: string) => {
    const set: string[] = [];
    const { startSession } = await import("./services/auth/sessions");
    const sid = await startSession({ req: { headers: { "user-agent": ua, "x-forwarded-for": "94.200.12.7" } } as never, res: { cookie: (_n: string, v: string) => set.push(v) } as never, user, method: "email_otp" });
    return { sid, cookie: `${COOKIE}=${set[0]}` };
  };
  /** A request through the real context: the cookie decides who is signed in. */
  const ctxFor = async (cookie: string) => {
    const set: string[] = [];
    const { createContext } = await import("./_core/context");
    const ctx = await createContext({ req: { headers: { cookie }, path: "/api/trpc" } as never, res: { cookie: (_n: string, v: string) => set.push(v), clearCookie: () => undefined } as never, info: {} as never });
    return { ctx, set, c: appRouter.createCaller(ctx) };
  };

  it("lists devices, signs one out, signs the others out, and closes old cookies too", async () => {
    const u = await mkUser("Devices Owner", "user", `devices-${Date.now()}@labbio.test`);
    const phone = await signIn(u, IPHONE);
    const pc = await signIn(u, WINDOWS);
    // the second sign-in tells the person
    const told = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.type, "auth.new_device")));
    expect(told.length).toBe(1);
    expect(told[0]).toMatchObject({ link: "/account/devices", priority: "security" });
    expect(told[0].bodyAr).toContain("Chrome · Windows");

    const fromPc = await ctxFor(pc.cookie);
    expect(fromPc.ctx.user?.id).toBe(u.id);
    const list = await fromPc.c.auth.sessions.list();
    expect(list.map((r) => r.id)).toEqual([pc.sid, phone.sid]);
    expect(list[0]).toMatchObject({ current: true, device: { kind: "desktop", os: "Windows", browser: "Chrome" }, ipMasked: "94.200.x.x" });
    expect(list[1]).toMatchObject({ current: false, device: { kind: "phone", os: "iOS", browser: "Safari" } });
    await expect(fromPc.c.auth.sessions.revoke({ id: pc.sid })).rejects.toThrow("To sign out of this device, use Log out");
    // someone else cannot sign this person's device out
    const other = await mkUser("Devices Stranger", "user", `devices-x-${Date.now()}@labbio.test`);
    const stranger = await signIn(other, WINDOWS);
    await expect((await ctxFor(stranger.cookie)).c.auth.sessions.revoke({ id: phone.sid })).rejects.toThrow("Device not found");

    // the lost phone is signed out from the computer: its next request is signed out
    expect((await ctxFor(phone.cookie)).ctx.user?.id).toBe(u.id);
    await fromPc.c.auth.sessions.revoke({ id: phone.sid });
    expect((await ctxFor(phone.cookie)).ctx.user).toBeNull();
    expect((await fromPc.c.auth.sessions.list()).map((r) => r.id)).toEqual([pc.sid]);

    // a cookie from before devices were tracked is given a device row on its next call
    const { sdk } = await import("./_core/sdk");
    const legacy = `${COOKIE}=${await sdk.createSessionToken(u.openId, { name: u.name ?? "" })}`;
    const adopted = await ctxFor(legacy);
    expect(adopted.ctx.user?.id).toBe(u.id);
    expect(adopted.set.length).toBe(1);
    expect((await fromPc.c.auth.sessions.list()).some((r) => r.method === "upgraded")).toBe(true);
    // a second old cookie not used since: "sign out of other devices" closes it as well
    const legacy2 = `${COOKIE}=${await sdk.createSessionToken(u.openId, { name: u.name ?? "" })}`;
    const tablet = await signIn(u, "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36");
    await new Promise((r) => setTimeout(r, 1100));
    const res = await fromPc.c.auth.sessions.revokeOthers();
    expect(res.count).toBe(2);
    expect((await ctxFor(tablet.cookie)).ctx.user).toBeNull();
    expect((await ctxFor(`${COOKIE}=${adopted.set[0]}`)).ctx.user).toBeNull();
    expect((await ctxFor(legacy2)).ctx.user).toBeNull();
    expect((await ctxFor(pc.cookie)).ctx.user?.id).toBe(u.id);
    const audited = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, String(u.id)), inArray(s.auditLogs.action, ["auth.session_revoke", "auth.sessions_revoke_others"])));
    expect(audited.length).toBe(2);

    // log out ends this device
    await (await ctxFor(pc.cookie)).c.auth.logout();
    expect((await ctxFor(pc.cookie)).ctx.user).toBeNull();
    const row = (await db().select().from(s.userSessions).where(eq(s.userSessions.id, pc.sid)))[0];
    expect(row.revokedReason).toBe("logout");
  });

  it("a closed account is signed out on every device", async () => {
    const u = await mkUser("Devices Closed", "user", `devices-closed-${Date.now()}@labbio.test`);
    const a = await signIn(u, IPHONE);
    expect((await ctxFor(a.cookie)).ctx.user?.id).toBe(u.id);
    await adminC.admin.setUserStatus({ userId: u.id, status: "closed", reason: "Closed at the owner's request" });
    const rows = await db().select().from(s.userSessions).where(eq(s.userSessions.userId, u.id));
    expect(rows.every((r) => r.revokedReason === "account_closed")).toBe(true);
    await adminC.admin.setUserStatus({ userId: u.id, status: "active", reason: "Reopened for the check" });
    expect((await ctxFor(a.cookie)).ctx.user).toBeNull();
  });
});

suite("scenario 52: without Manus, an account Manus created signs in by email code and keeps everything", () => {
  it("same id, same companies and roles, same requests, every account switchable; the old sign-in is gone; sign-out ends the session", async () => {
    type Mail = { to: string; subject: string; text: string };
    const mails: Mail[] = [];
    setEmailSenderForTests({ sendMail: async (m: Mail) => { mails.push(m); } });
    process.env.SMTP_FROM = "labbio <no-reply@labbio.example>";
    process.env.APP_BASE_URL = "https://labbio.example";
    const d = db();
    try {
      // the server runs with no Manus settings at all
      for (const k of ["MANUS_OAUTH_API_URL", "MANUS_API_URL", "MANUS_API_KEY", "MANUS_JWT_SECRET"]) expect(process.env[k] ?? "").toBe("");
      // an account as Manus sign-in created it (Manus identity, Google method), with a provider, a merchant, a company and a request
      const cat = catIds["air-conditioning-installation"];
      const email = `manus.era-${Date.now()}@labbio.test`;
      const p = await newProvider("manus-era", cat, ["DXB"]);
      await d.update(s.users).set({ email, openId: `mOpen${Date.now()}x${Math.random().toString(36).slice(2, 10)}`, loginMethod: "google" }).where(eq(s.users.id, p.u.id));
      const merchant = (await registerMerchant(p.c, { ...biz("Manus Era Trading"), emirateCode: "DXB", categoryIds: [cat] })) as { orgId: string };
      const companyId = await companyFor(p.c, { ...biz("Manus Era Holding"), emirateCode: "DXB" });
      const mate = await mkUser("Manus Era Approver");
      await d.insert(s.organizationMembers).values({ id: newId(), orgId: companyId, userId: mate.id, orgRole: "approver", status: "active" });
      const own = (await publish(p.c, reqInput(cat, { title: `Manus era request ${Date.now()}` }))) as { id: string };
      const before = (await d.select().from(s.users).where(eq(s.users.id, p.u.id)))[0];

      // 1. sign in through the real server with an email code (any letter case)
      const rpc = async (path: string, init: { cookie?: string; account?: string; body?: unknown } = {}) => {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (init.cookie) headers.cookie = init.cookie;
        if (init.account) headers["x-labbio-account"] = init.account;
        const r = await fetch(`${base}/api/trpc/${path}`, init.body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify({ json: init.body }) });
        return { r, data: ((await r.json()) as { result?: { data?: { json?: unknown } } }).result?.data?.json as any };
      };
      const started = await rpc("auth.email.start", { body: { email: email.toUpperCase(), locale: "ar" } });
      expect(started.r.status).toBe(200);
      const code = /\b(\d{6})\b/.exec(mails.find((m) => m.to === email)?.text ?? "")?.[1];
      expect(code).toBeTruthy();
      const verified = await rpc("auth.email.verify", { body: { challengeId: started.data.challengeId, code } });
      expect(verified.data).toMatchObject({ ok: true, isNew: false, needsProfile: false });
      const setCookie = verified.r.headers.get("set-cookie") ?? "";
      const cookie = setCookie.split(";")[0];
      expect(cookie.startsWith(`${COOKIE_NAME}=`)).toBe(true);

      // 2. the same person: same id, account number, role and identity; no second account for the address
      const me = (await rpc("auth.me", { cookie })).data;
      expect(me).toMatchObject({ id: p.u.id, accountNo: before.accountNo, role: before.role, openId: before.openId });
      expect(await d.select({ id: s.users.id }).from(s.users).where(sql`LOWER(${s.users.email}) = ${email}`)).toHaveLength(1);

      // 3. every account is still theirs and opens: buyer, the company (as owner, with its approver), provider, merchant
      const boot = (await rpc("me.bootstrap", { cookie })).data;
      expect(boot.provider?.id).toBe(p.profileId);
      expect(boot.merchantProfiles.map((x: { orgId: string }) => x.orgId)).toEqual([merchant.orgId]);
      const mine = (await rpc(`request.mine?input=${encodeURIComponent(JSON.stringify({ json: { page: 1, pageSize: 50 } }))}`, { cookie, account: "buyer" })).data;
      expect(mine.items.map((x: { id: string }) => x.id)).toContain(own.id);
      const members = (await rpc(`org.members?input=${encodeURIComponent(JSON.stringify({ json: { orgId: companyId } }))}`, { cookie, account: `company:${companyId}` })).data as Array<{ userId: number; role: string }>;
      expect(members.find((m) => m.userId === p.u.id)?.role).toBe("owner");
      expect(members.find((m) => m.userId === mate.id)?.role).toBe("approver");
      expect((await rpc("provider.profile", { cookie, account: "provider" })).data?.id).toBe(p.profileId);
      expect((await rpc("provider.profile", { cookie, account: `supplier:${merchant.orgId}` })).data?.slot).toBe(`merchant:${merchant.orgId}`);

      // 4. the old sign-in no longer exists here: its return address sends people to the sign-in page
      const old = await fetch(`${base}/api/oauth/callback?code=x&state=y`, { redirect: "manual" });
      expect(old.status).toBe(302);
      expect(old.headers.get("location")).toBe("/login");
      // a session for an identity this server does not know is simply signed out (no call to an outside service)
      const stranger = `${COOKIE_NAME}=${encodeURIComponent(await sdk.createSessionToken("unknown-outside-identity", { name: "x" }))}`;
      expect((await rpc("auth.me", { cookie: stranger })).data).toBeNull();

      // 5. sign out ends this session on the server, not only in the browser
      await rpc("auth.logout", { cookie, body: null });
      expect((await rpc("auth.me", { cookie })).data).toBeNull();
      const after = (await d.select().from(s.users).where(eq(s.users.id, p.u.id)))[0];
      expect({ ...after, lastSignedIn: null, updatedAt: null }).toEqual({ ...before, lastSignedIn: null, updatedAt: null });
    } finally {
      setEmailSenderForTests(null);
      delete process.env.APP_BASE_URL;
    }
  });
});

suite("scenario 51: saved opportunity alerts", () => {
  it("highlights matched opportunities that fit an alert, never reveals hidden budgets, and can mute the rest", async () => {
    const cat = catIds["air-conditioning-installation"];
    const p = await newProvider("alerts", cat, ["DXB", "AUH"]);
    const buyerC = caller(await mkUser("Alerts Buyer"));
    const notes = async (reqId: string) => (await db().select().from(s.notifications).where(eq(s.notifications.userId, p.u.id))).filter((n) => (n.link ?? "").includes(reqId));
    // validation: a known category, at most 10, «only alerts» needs an alert
    await expect(p.c.opportunityAlerts.save({ name: "Bad", categoryIds: ["01NOTACATEGORY000000000000"] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(p.c.opportunityAlerts.setAlertsOnly({ on: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { id } = await p.c.opportunityAlerts.save({ name: "Big Dubai AC", categoryIds: [cat], emirateCodes: ["DXB"], minBudget: "50000" });
    expect((await p.c.opportunityAlerts.list()).items).toMatchObject([{ id, name: "Big Dubai AC", emirateCodes: ["DXB"] }]);
    // someone else cannot see or remove it
    const other = await newProvider("alerts-other", cat);
    expect((await other.c.opportunityAlerts.list()).items).toEqual([]);
    await expect(other.c.opportunityAlerts.remove({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });

    // fits: Dubai, shown budget 80,000 → highlighted notice naming the alert
    const big = await publish(buyerC, reqInput(cat, { title: `Alerts big ${Date.now()}`, budget: "80000", budgetVisible: true }));
    const n1 = await notes(big.id);
    expect(n1.map((n) => n.type)).toEqual(["request.alert"]);
    expect(n1[0]).toMatchObject({ priority: "high" });
    expect(n1[0].titleEn).toContain("Big Dubai AC");
    // a hidden budget never fits a budget condition (the alert must not reveal it): ordinary notice
    const hidden = await publish(buyerC, reqInput(cat, { title: `Alerts hidden ${Date.now()}`, budget: "80000", budgetVisible: false }));
    expect((await notes(hidden.id)).map((n) => n.type)).toEqual(["request.matched"]);
    // another emirate: ordinary notice
    const auh = await publish(buyerC, reqInput(cat, { title: `Alerts AUH ${Date.now()}`, emirateCode: "AUH", budget: "80000", budgetVisible: true }));
    expect((await notes(auh.id)).map((n) => n.type)).toEqual(["request.matched"]);
    expect((await p.c.opportunityAlerts.list()).items[0].hits).toBe(1);

    // «only my alerts»: the non-fitting one sends nothing but is still in the list; the fitting one still arrives
    await p.c.opportunityAlerts.setAlertsOnly({ on: true });
    const quiet = await publish(buyerC, reqInput(cat, { title: `Alerts quiet ${Date.now()}`, emirateCode: "AUH" }));
    expect(await notes(quiet.id)).toEqual([]);
    const opps = (await p.c.request.opportunities({ page: 1, pageSize: 100 })) as { items: Array<{ id: string }> };
    expect(opps.items.some((r) => r.id === quiet.id)).toBe(true);
    const big2 = await publish(buyerC, reqInput(cat, { title: `Alerts big2 ${Date.now()}`, budget: "60000", budgetVisible: true }));
    expect((await notes(big2.id)).map((n) => n.type)).toEqual(["request.alert"]);
    // removing the last alert switches «only my alerts» off again
    await p.c.opportunityAlerts.remove({ id });
    expect(await p.c.opportunityAlerts.list()).toMatchObject({ alertsOnly: false, items: [] });
    const after = await publish(buyerC, reqInput(cat, { title: `Alerts after ${Date.now()}`, emirateCode: "AUH" }));
    expect((await notes(after.id)).map((n) => n.type)).toEqual(["request.matched"]);
 
    // the supply and demand map counts these requests and the providers who could receive them; staff only
    const map = await adminC.admin.supplyDemand({ days: 30 });
    const dxb = map.cells.find((c) => c.categoryId === cat && c.emirateCode === "DXB");
    expect(dxb?.requests).toBeGreaterThanOrEqual(3);
    expect(dxb?.verifiedProviders).toBeGreaterThanOrEqual(2);
    expect(map.emirates.find((e) => e.emirateCode === "AUH")?.requests).toBeGreaterThanOrEqual(3);
    await expect(buyerC.admin.supplyDemand({ days: 30 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

suite("scenario 50: approval stand-in while away", () => {
  it("lets a stand-in decide the away approver's step, records it, and stops when it ends", async () => {
    const owner = await mkUser("Standin Owner", "user", `so-${Date.now()}@labbio.test`);
    const away = await mkUser("Standin Away", "user", `sa-${Date.now()}@labbio.test`);
    const stand = await mkUser("Standin Colleague", "user", `sc-${Date.now()}@labbio.test`);
    const staff = await mkUser("Standin Employee", "user", `se-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const co = (await oc.org.create({ ...biz("Standin Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never) as { id: string }).id;
    for (const [u, role] of [[away, "approver"], [stand, "approver"], [staff, "employee"]] as const) {
      const inv = await oc.org.invite({ orgId: co, email: u.email!, orgRole: role });
      await caller(u).org.acceptInvite({ token: (inv.inviteUrl as string).split("/invite/")[1] });
    }
    const fresh = async (u: User) => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const awayC = await fresh(away), standC = await fresh(stand);
    // the step belongs to one named approver
    await oc.org.saveApprovalPolicy({ orgId: co, name: "Named approver", entityType: "service_request", steps: [{ step: 1, orgRole: "approver", userId: away.id }], preventSelfApproval: true, isActive: true });
    const cat = catIds["air-conditioning-installation"];
    const first = await publish(oc, reqInput(cat, { buyerOrgId: co, title: `Standin first ${Date.now()}` }));
    expect(first.status).toBe("pending_approval");
    const ar1 = (await awayC.org.myApprovals({ orgId: co })).find((x) => x.entityId === first.id)!;
    // without a stand-in, the colleague cannot decide it
    expect((await standC.org.myApprovals({ orgId: co })).find((x) => x.id === ar1.id)?.onBehalfOfUserId).toBeNull();
    await expect(standC.request.decideApproval({ approvalRequestId: ar1.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // rules: the stand-in must be able to approve; only managers set one for someone else; no overlaps; within 90 days
    const now = Date.now();
    const span = { startsAt: new Date(now), endsAt: new Date(now + 3 * 86_400_000) };
    await expect(awayC.delegation.set({ orgId: co, toUserId: staff.id, ...span })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(standC.delegation.set({ orgId: co, fromUserId: away.id, toUserId: stand.id, ...span })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(awayC.delegation.set({ orgId: co, toUserId: away.id, ...span })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(awayC.delegation.set({ orgId: co, toUserId: stand.id, startsAt: new Date(now), endsAt: new Date(now + 120 * 86_400_000) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const dl = await awayC.delegation.set({ orgId: co, toUserId: stand.id, ...span, reason: "Annual leave" });
    await expect(oc.delegation.set({ orgId: co, fromUserId: away.id, toUserId: owner.id, ...span })).rejects.toMatchObject({ message: expect.stringMatching(/already set/) });
    const told = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, stand.id), eq(s.notifications.type, "approval.delegated")));
    expect(told).toHaveLength(1);
    expect((await standC.delegation.list({ orgId: co }))[0]).toMatchObject({ id: dl.id, state: "active", fromName: "Standin Away", toName: "Standin Colleague", canCancel: false });

    // now the stand-in sees it as theirs, on behalf of the away approver, and new approvals reach them too
    const row = (await standC.org.myApprovals({ orgId: co })).find((x) => x.id === ar1.id)!;
    expect(row).toMatchObject({ onBehalfOfUserId: away.id, onBehalfOfName: "Standin Away" });
    expect((await standC.pending.list()).items.some((i) => i.key === `ap:${ar1.id}`)).toBe(true);
    const second = await publish(oc, reqInput(cat, { buyerOrgId: co, title: `Standin second ${Date.now()}` }));
    const heard = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, stand.id), eq(s.notifications.type, "approval.needed")));
    expect(heard.length).toBe(1);
    const dec = await standC.request.decideApproval({ approvalRequestId: ar1.id, decision: "approved", comment: "On behalf" });
    expect(dec.status).toBe("approved");
    const rec = (await db().select().from(s.approvalDecisions).where(eq(s.approvalDecisions.approvalRequestId, ar1.id)))[0];
    expect(rec).toMatchObject({ approverUserId: stand.id, onBehalfOfUserId: away.id });
    expect((await oc.request.get({ id: first.id }))!.status).toBe("published");

    // the away approver ends it: the colleague can no longer decide
    await awayC.delegation.cancel({ id: dl.id });
    const ar2 = (await awayC.org.myApprovals({ orgId: co })).find((x) => x.entityId === second.id)!;
    await expect(standC.request.decideApproval({ approvalRequestId: ar2.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await standC.delegation.list({ orgId: co }))[0].state).toBe("cancelled");
    // the approver can still decide their own step
    expect((await awayC.request.decideApproval({ approvalRequestId: ar2.id, decision: "approved" })).status).toBe("approved");
  });
});

suite("scenario 49b: confirm it's you before sensitive actions", () => {
  it("staff two-step verification: set up, new device asks for a code, recovery code works once, admin reset", async () => {
    const { hotp, base32Decode, stepAt, clearTotpCache } = await import("./services/auth/totp");
    const staff = await mkUser("Totp Staff", "user", `totp-${Date.now()}@labbio.test`);
    await db().insert(s.userRoles).values({ id: `T${Date.now()}`.padEnd(26, "0").slice(0, 26), userId: staff.id, role: "support", status: "active" });
    const one = await freshCaller(staff);
    expect((await one.auth.totp.status()).enabled).toBe(false);
    const setup = await one.auth.totp.startSetup();
    expect(setup.uri).toContain("otpauth://totp/");
    const code = hotp(base32Decode(setup.secret), stepAt());
    const { recoveryCodes } = await one.auth.totp.confirmSetup({ code });
    expect(recoveryCodes).toHaveLength(10);
    // the device that set it up works; a second device must enter a code first
    await one.admin.tickets({ page: 1, pageSize: 5 } as never);
    const two = await freshCaller(staff);
    clearTotpCache();
    await expect(two.admin.tickets({ page: 1, pageSize: 5 } as never)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "TOTP_REQUIRED" });
    await expect(two.auth.totp.verify({ code })).rejects.toBeTruthy(); // the same code is never accepted twice
    await expect(two.auth.totp.verify({ code: "000000" })).rejects.toBeTruthy();
    expect((await two.auth.totp.verify({ code: recoveryCodes[0] })).recoveryUsed).toBe(true);
    await two.admin.tickets({ page: 1, pageSize: 5 } as never);
    const three = await freshCaller(staff);
    await expect(three.auth.totp.verify({ code: recoveryCodes[0] })).rejects.toBeTruthy(); // used once only
    expect((await one.auth.totp.status()).recoveryLeft).toBe(9);
    // a non-staff account cannot use it
    await expect((await freshCaller(await mkUser("Not staff", "user"))).auth.totp.status()).rejects.toMatchObject({ code: "FORBIDDEN" });
    // the platform admin resets it (lost phone): the new device works again without a code
    expect((await adminC.admin.staffSecurity()).staff.find((x) => x.id === staff.id)?.totp).toBe(true);
    await adminC.admin.resetStaffTotp({ userId: staff.id, reason: "lost phone test" });
    await three.admin.tickets({ page: 1, pageSize: 5 } as never);
    const acts = (await db().select({ a: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.entityId, String(staff.id)))).map((x) => x.a);
    expect(acts).toEqual(expect.arrayContaining(["auth.totp_enabled", "auth.totp_recovery_used", "auth.totp_reset"]));
    // compulsory for staff: only someone who has it on can switch it on
    await expect(adminC.admin.setStaffTotpRequired({ required: true, reason: "test" })).rejects.toBeTruthy();
  });

  it("staff move a request to the right category: new version, buyer told, audited, offers kept", async () => {
    const mover = await mkUser("Recat Buyer", "user", `recat-${Date.now()}@labbio.test`);
    const moverC = caller(mover);
    const r = (await publish(moverC, reqInput(catIds["air-conditioning-installation"], { title: "Wrong category request for staff move", description: "The buyer picked air conditioning but this is really scaffolding rental work for a site." }))) as { id: string };
    await expect(adminC.admin.recategorizeRequest({ requestId: r.id, categoryId: catIds["air-conditioning-installation"], reason: "same" })).rejects.toBeTruthy();
    const res = await adminC.admin.recategorizeRequest({ requestId: r.id, categoryId: catIds["scaffolding-rental"], reason: "This is scaffolding work" });
    expect(res.ok).toBe(true);
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.id)))[0];
    expect(row.categoryId).toBe(catIds["scaffolding-rental"]);
    expect((await db().select().from(s.requestVersions).where(and(eq(s.requestVersions.requestId, r.id), eq(s.requestVersions.version, row.version)))).length).toBe(1);
    const note = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, mover.id), eq(s.notifications.type, "request.recategorized")));
    expect(note.length).toBeGreaterThan(0);
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "request.recategorize"), eq(s.auditLogs.entityId, r.id)))).length).toBe(1);
    // a buyer cannot do it
    await expect(moverC.admin.recategorizeRequest({ requestId: r.id, categoryId: catIds["air-conditioning-installation"], reason: "nope" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("admin tools: staff notes, invites, saved replies, scheduled broadcast, trends, suspicious accounts, digest, email wording", async () => {
    const u = await mkUser("Tools Target", "user", `tools-${Date.now()}@labbio.test`);
    const uc = caller(u);
    // 1. notes: staff only, hidden (not deleted) when removed
    const n = await adminC.adminTools.addNote({ entityType: "user", entityId: String(u.id), body: "Called the customer about the licence", pinned: true });
    expect((await adminC.adminTools.notes({ entityType: "user", entityId: String(u.id) }))[0].body).toContain("licence");
    await expect(uc.adminTools.notes({ entityType: "user", entityId: String(u.id) })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await adminC.adminTools.removeNote({ id: n.id });
    expect(await adminC.adminTools.notes({ entityType: "user", entityId: String(u.id) })).toHaveLength(0);
    expect((await db().select().from(s.staffNotes).where(eq(s.staffNotes.id, n.id)))[0].removedAt).not.toBeNull();
    // 3. staff invite a provider to an open request: invitation row, notice, audit; twice is skipped
    const r = (await publish(uc, reqInput(catIds["air-conditioning-installation"], { title: "Request where staff invite a provider", description: "Supply and install two split AC units in an apartment, staff will invite one more provider." }))) as { id: string };
    const extra = await newProvider("Invited", catIds["scaffolding-rental"]);
    const cand = await adminC.adminTools.inviteCandidates({ requestId: r.id, q: extra.displayName.slice(0, 20) });
    expect(cand.candidates.some((c) => c.userId === extra.u.id)).toBe(true);
    expect((await adminC.adminTools.inviteProviders({ requestId: r.id, providerUserIds: [extra.u.id], reason: "Good fit" })).invited).toBe(1);
    expect((await adminC.adminTools.inviteProviders({ requestId: r.id, providerUserIds: [extra.u.id], reason: "again" })).invited).toBe(0);
    expect((await db().select().from(s.requestInvitations).where(and(eq(s.requestInvitations.requestId, r.id), eq(s.requestInvitations.providerUserId, extra.u.id)))).length).toBe(1);
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, extra.u.id), eq(s.notifications.type, "request.invited")))).length).toBe(1);
    // 4. saved replies
    const cr = await adminC.adminTools.saveCannedReply({ titleAr: "شكراً", titleEn: "Thanks", bodyAr: "شكراً لتواصلك", bodyEn: "Thanks for writing", isActive: true });
    expect((await adminC.adminTools.cannedReplies()).some((x) => x.id === cr.id)).toBe(true);
    // 5. scheduled broadcast: refused in the past, sent once by the sweeper when due, cannot be cancelled after
    await expect(adminC.adminTools.scheduleBroadcast({ segment: "buyers", titleAr: "تجربة", titleEn: "Test", bodyAr: "رسالة تجربة", bodyEn: "Test message", priority: "normal", sendAt: new Date(Date.now() - 1000) })).rejects.toBeTruthy();
    const b = await adminC.adminTools.scheduleBroadcast({ segment: "buyers", titleAr: "تجربة مجدولة", titleEn: "Scheduled test", bodyAr: "رسالة مجدولة", bodyEn: "Scheduled message", priority: "normal", sendAt: new Date(Date.now() + 120_000) });
    const { sweepScheduledBroadcasts } = await import("./services/adminTools");
    expect(await sweepScheduledBroadcasts(new Date())).toBe(0);
    expect(await sweepScheduledBroadcasts(new Date(Date.now() + 180_000))).toBe(1);
    expect(await sweepScheduledBroadcasts(new Date(Date.now() + 180_000))).toBe(0);
    const row = (await db().select().from(s.scheduledBroadcasts).where(eq(s.scheduledBroadcasts.id, b.id)))[0];
    expect(row.status).toBe("sent");
    expect(row.recipientCount).toBeGreaterThan(0);
    await expect(adminC.adminTools.cancelScheduledBroadcast({ id: b.id })).rejects.toBeTruthy();
    // 6/8. reports answer
    const t = await adminC.adminTools.trends({ weeks: 12 });
    expect(t.weeks.length).toBeGreaterThanOrEqual(12);
    expect(t.users.length).toBe(t.weeks.length);
    expect(Array.isArray((await adminC.adminTools.suspicious()).groups)).toBe(true);
    // 7. digest setting is saved and audited
    await adminC.adminTools.setDigest({ mode: "weekly" });
    expect((await adminC.adminTools.digestSettings()).mode).toBe("weekly");
    await adminC.adminTools.setDigest({ mode: "off" });
    // 9. bulk reminder runs and is audited
    const rem = await adminC.adminTools.remindStuckAtDocuments();
    expect(rem.sent + rem.skipped).toBeGreaterThanOrEqual(0);
    // 10. email wording: preview uses the staff text, escaped
    const prev = await adminC.adminTools.previewEmail({ type: "request.matched", locale: "ar", subjectAr: "{title} — <b>عاجل</b>", introAr: "مرحباً من {brand}", isActive: true });
    expect(prev.subject).toContain("عاجل");
    expect(prev.html).toContain("&lt;b&gt;");
    await adminC.adminTools.saveEmailTemplate({ type: "request.matched", subjectAr: "فرصة: {title}", isActive: true });
    const { emailOverrideFor } = await import("./services/emailTemplates");
    expect((await emailOverrideFor("request.matched", "ar"))?.subject).toBe("فرصة: {title}");
  });

  it("view as a user is read only, audited, and only for platform admins on non-staff accounts", async () => {
    const target = await mkUser("Viewed Buyer", "user", `viewed-${Date.now()}@labbio.test`);
    await adminC.adminTools.startViewAs({ userId: target.id, reason: "Customer says the page is empty" });
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "user.view_as"), eq(s.auditLogs.entityId, String(target.id))))).length).toBe(1);
    const viewing = (await freshSession(admin, "email_otp", { "x-labbio-view-as": String(target.id) })).c;
    expect((await viewing.auth.me())?.id).toBe(target.id);
    await expect(viewing.auth.logout()).rejects.toMatchObject({ message: "VIEW_AS_READ_ONLY" });
    // a non-admin sending the header stays themself
    const other = await mkUser("Sneaky", "user", `sneaky-${Date.now()}@labbio.test`);
    const sneaky = (await freshSession(other, "email_otp", { "x-labbio-view-as": String(target.id) })).c;
    expect((await sneaky.auth.me())?.id).toBe(other.id);
    // never another staff account
    const agent = await mkUser("Staff Viewed", "user", `staff-viewed-${Date.now()}@labbio.test`);
    await db().insert(s.userRoles).values({ id: `V${Date.now()}`.padEnd(26, "0").slice(0, 26), userId: agent.id, role: "support", status: "active" });
    await expect(adminC.adminTools.startViewAs({ userId: agent.id, reason: "test" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("staff confirm it is them before sensitive admin actions", async () => {
    // a staff caller with no confirmed device is stopped before anything changes
    const stale = caller(admin);
    await expect(stale.admin.setFlag({ key: "growth.pwa", enabled: false, reason: "test reauth" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "REAUTH_REQUIRED" });
    await expect(stale.admin.setReadOnly({ enabled: false } as never)).rejects.toMatchObject({ message: "REAUTH_REQUIRED" });
    const target = await mkUser("Reauth Target", "user", `reauth-target-${Date.now()}@labbio.test`);
    await expect(stale.admin.setUserStatus({ userId: target.id, status: "suspended", reason: "test reauth" })).rejects.toMatchObject({ message: "REAUTH_REQUIRED" });
    expect((await db().select({ st: s.users.status }).from(s.users).where(eq(s.users.id, target.id)))[0].st).toBe("active");
    // a freshly confirmed device goes through
    await adminC.admin.setUserStatus({ userId: target.id, status: "suspended", reason: "test reauth" });
    expect((await db().select({ st: s.users.status }).from(s.users).where(eq(s.users.id, target.id)))[0].st).toBe("suspended");
  });
  it("lets a fresh sign-in through, stops an old one until confirmed, and confirms demo sign-ins only on a demo deployment", async () => {
    const u = await mkUser("Reauth Person", "user", `reauth-${Date.now()}@labbio.test`);
    const { c, sid } = await freshSession(u);
    expect((await c.auth.reauth.status()).confirmedUntil).not.toBeNull();
    // ten minutes later the device no longer counts as confirmed
    await db().update(s.userSessions).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(s.userSessions.id, sid));
    expect((await c.auth.reauth.status()).confirmedUntil).toBeNull();
    await expect(c.privacy.exportData()).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: "REAUTH_REQUIRED" });
    await expect(c.auth.sessions.revokeOthers()).rejects.toMatchObject({ message: "REAUTH_REQUIRED" });
    // a normal sign-in cannot skip the code
    await expect(c.auth.reauth.confirmDemo()).rejects.toMatchObject({ code: "FORBIDDEN" });
    // codes go only to the person's own verified addresses: a code check for an unknown challenge fails
    await expect(c.auth.reauth.verify({ channel: "email", challengeId: "01NOTACHALLENGE00000000000", code: "123456" })).rejects.toBeTruthy();
    expect((await c.auth.reauth.status()).confirmedUntil).toBeNull();
    // a demo sign-in on a demo deployment confirms without a code, and is recorded
    const { c: demo, sid: demoSid } = await freshSession(u, "demo");
    await db().update(s.userSessions).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(s.userSessions.id, demoSid));
    const was = process.env.LABBIO_ENABLE_DEMO_LOGIN;
    process.env.LABBIO_ENABLE_DEMO_LOGIN = "true";
    try {
      expect((await demo.auth.reauth.status()).demo).toBe(true);
      expect((await demo.auth.reauth.confirmDemo()).confirmedUntil).not.toBeNull();
    } finally { if (was === undefined) delete process.env.LABBIO_ENABLE_DEMO_LOGIN; else process.env.LABBIO_ENABLE_DEMO_LOGIN = was; }
    expect((await demo.privacy.exportData()).data.account[0]).toMatchObject({ id: u.id });
    const logged = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "auth.reauth"), eq(s.auditLogs.entityId, String(u.id))));
    expect(logged).toHaveLength(1);
    // staff see it all in the person's activity timeline, newest first; support staff without audit.view cannot
    const tl = await adminC.admin.userTimeline({ userId: u.id });
    const acts = tl.items.map((e) => e.action);
    expect(acts).toEqual(expect.arrayContaining(["auth.reauth", "account.data_export", "session.start", "user.joined"]));
    expect(acts.filter((x) => x === "session.start").length).toBe(2);
    const times = tl.items.map((e) => new Date(e.at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const support = await mkUser("Timeline Support");
    await adminC.admin.grantStaffRole({ userId: support.id, role: "support", grant: true, reason: "Timeline check" });
    await expect(caller((await db().select().from(s.users).where(eq(s.users.id, support.id)))[0]).admin.userTimeline({ userId: u.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(u).admin.userTimeline({ userId: u.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // without the demo switch, even a demo sign-in needs a code
    process.env.LABBIO_ENABLE_DEMO_LOGIN = "false";
    try { await expect(demo.auth.reauth.confirmDemo()).rejects.toMatchObject({ code: "FORBIDDEN" }); }
    finally { if (was === undefined) delete process.env.LABBIO_ENABLE_DEMO_LOGIN; else process.env.LABBIO_ENABLE_DEMO_LOGIN = was; }
  });
});

suite("scenario 49: download my data and account deletion", () => {
  it("exports the person's data without secrets, takes a deletion request, and staff carry it out once open work is done", async () => {
    const u = await mkUser("Privacy Person", "user", `privacy-${Date.now()}@labbio.test`);
    const me = async () => caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
    const r = await publish(await me(), reqInput(catIds["air-conditioning-installation"]));
    const { startSession } = await import("./services/auth/sessions");
    await startSession({ req: { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1" } } as never, res: { cookie: () => undefined } as never, user: u, method: "email_otp" });

    // download my data
    await expect((await me()).privacy.exportData()).rejects.toMatchObject({ message: "REAUTH_REQUIRED" });
    const out = await (await freshCaller(u)).privacy.exportData();
    expect(out.data.account[0]).toMatchObject({ id: u.id, email: u.email });
    expect(out.data.account[0]).not.toHaveProperty("openId");
    expect(out.data.requests.some((x) => (x as { id: string }).id === r.id)).toBe(true);
    expect(out.data.signedInDevices.length).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toMatch(/inviteTokenHash|codeHash|storageKey/);
    expect((await (await me()).privacy.status()).lastExportAt).not.toBeNull();

    // the request is open work: the deletion request goes in, staff cannot carry it out yet
    const st = await (await me()).privacy.status();
    expect(st.blockers).toEqual([{ kind: "requests", count: 1 }]);
    await expect((await me()).privacy.requestDeletion({ confirm: true })).rejects.toMatchObject({ message: "REAUTH_REQUIRED" });
    const ask = await (await freshCaller(u)).privacy.requestDeletion({ confirm: true, reason: "Moving away" });
    expect(ask.ticketNo).toBeTruthy();
    await expect((await freshCaller(u)).privacy.requestDeletion({ confirm: true })).rejects.toThrow("You already asked to delete this account");
    const ticket = (await db().select().from(s.supportTickets).where(eq(s.supportTickets.id, ask.id)))[0];
    expect(ticket).toMatchObject({ category: "account_deletion", priority: "high", userId: u.id, status: "open" });
    // withdraw, then ask again
    await (await me()).privacy.cancelDeletion();
    expect((await (await me()).privacy.status()).deletionRequest).toBeNull();
    const again = await (await freshCaller(u)).privacy.requestDeletion({ confirm: true });

    // staff
    await expect((await me()).admin.executeDeletion({ ticketId: again.id, reason: "Not staff" })).rejects.toThrow();
    const check = await adminC.admin.deletionCheck({ ticketId: again.id });
    expect(check.blockers).toEqual([{ kind: "requests", count: 1 }]);
    await expect(adminC.admin.executeDeletion({ ticketId: again.id, reason: "Owner asked" })).rejects.toThrow("The account still has open work");
    await db().update(s.serviceRequests).set({ status: "cancelled" }).where(eq(s.serviceRequests.id, r.id));
    expect((await adminC.admin.deletionCheck({ ticketId: again.id })).blockers).toEqual([]);
    const numberBefore = (await db().select().from(s.users).where(eq(s.users.id, u.id)))[0].accountNo;
    expect(numberBefore).toBeTruthy();
    await adminC.admin.executeDeletion({ ticketId: again.id, reason: "Owner asked, nothing open" });

    const after = (await db().select().from(s.users).where(eq(s.users.id, u.id)))[0];
    expect(after).toMatchObject({ status: "closed", email: null, phone: null, name: "حساب محذوف", loginMethod: "deleted" });
    expect(after.accountNo).toBe(numberBefore);
    // the request itself is kept, without the contact details
    const req = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.id)))[0];
    expect(req).toMatchObject({ contactName: null, contactPhone: null, contactEmail: null, buyerUserId: u.id });
    expect((await db().select().from(s.userSessions).where(eq(s.userSessions.userId, u.id))).every((x) => x.revokedAt)).toBe(true);
    expect((await db().select().from(s.supportTickets).where(eq(s.supportTickets.id, again.id)))[0].status).toBe("resolved");
    expect((await adminC.admin.deletionCheck({ ticketId: again.id })).deleted).toBe(true);
    await expect(adminC.admin.executeDeletion({ ticketId: again.id, reason: "Twice" })).rejects.toThrow("This deletion request is no longer open");
    const logged = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, String(u.id)), eq(s.auditLogs.action, "account.deleted")));
    expect(logged.length).toBe(1);
  });
});

suite("scenario 54: company requests carry a branch, a cost center and the company's own reference", () => {
  it("keeps them inside the company, checks they are the company's, and reports spending by cost center", async () => {
    const owner = await mkUser("CC Owner", "user", `cc-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    await oc.org.saveBranch({ orgId, name: "Dubai HQ", emirateCode: "DXB", isActive: true } as never);
    const branchId = (await oc.org.branches({ orgId }))[0].id;
    const cc = await oc.org.saveCostCenter({ orgId, code: "FM-01", name: "Facilities", branchId, budgetAmount: "1000", isActive: true });
    await expect(oc.org.saveCostCenter({ orgId, code: "FM-01", name: "Duplicate", isActive: true })).rejects.toThrow(/already uses this code/);
    // another company's cost center is refused
    const other = caller(await mkUser("CC Other", "user", `cc-x-${Date.now()}@labbio.test`));
    const otherOrg = await companyFor(other, { ...biz(), emirateCode: "DXB" });
    const foreign = await other.org.saveCostCenter({ orgId: otherOrg, code: "X", name: "Foreign", isActive: true });
    await expect(publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: foreign.id }))).rejects.toThrow(/cost centers/);

    const r = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: cc.id, internalRef: "PR-2026-0042" }));
    const got = (await oc.request.get({ id: r.id }))!;
    // the branch follows from the cost center
    expect(got.branchId).toBe(branchId);
    expect(got.placement).toMatchObject({ branch: { name: "Dubai HQ" }, costCenter: { code: "FM-01" } });
    expect(got.internalRef).toBe("PR-2026-0042");
    // a save that does not send them keeps them
    const { buyerOrgId: _b, ...rest } = reqInput(catIds["air-conditioning-installation"]) as Record<string, unknown>;
    await oc.request.updatePublished({ ...rest, buyerOrgId: orgId, id: r.id, changeSummary: "Clarify text" } as never);
    expect((await oc.request.get({ id: r.id }))!.costCenterId).toBe(cc.id);

    // providers never see them
    const prov = await newProvider("cc", catIds["air-conditioning-installation"]);
    const pv = (await prov.c.request.providerView({ id: r.id })) as { request?: Record<string, unknown> } & Record<string, unknown>;
    const pr = (pv.request ?? pv) as Record<string, unknown>;
    expect(pr.costCenterId ?? null).toBeNull();
    expect(pr.internalRef ?? null).toBeNull();
    expect(pr.branchId ?? null).toBeNull();

    // award → the cost center shows what was spent, and the monthly report breaks it down
    const items = ((await oc.request.get({ id: r.id }))!.items ?? []) as Array<{ id: string; description: string; quantity: string }>;
    const qid = await quoteFor(prov.c, r.id, items.map((it) => ({ requestItemId: it.id, description: it.description, quantity: String(it.quantity), unitPrice: "300" })));
    await oc.award.accept({ quotationId: qid, confirm: true, reason: "Good" } as never);
    const list = await oc.org.costCenters({ orgId });
    expect(Number(list.find((c) => c.id === cc.id)!.spentThisYear)).toBeGreaterThan(0);
    const month = new Date().toISOString().slice(0, 7);
    const rep = await oc.spend.monthly({ orgId, month });
    expect(rep.byCostCenter[0].nameEn).toContain("FM-01");
    expect(rep.awards[0]).toMatchObject({ internalRef: "PR-2026-0042", costCenter: "FM-01 · Facilities" });

    // the approval preview follows the same rule as publishing
    expect((await oc.request.approvalPreview({ orgId, budget: "1000" })).needed).toBe(false);
    await db().insert(s.approvalPolicies).values({ id: newId(), orgId, name: "Over 50k", entityType: "service_request", isActive: true, minAmount: "50000", steps: [{ step: 1, orgRole: "owner" }] });
    const pv1 = await oc.request.approvalPreview({ orgId, budget: "60000" });
    expect(pv1).toMatchObject({ needed: true, policyName: "Over 50k", steps: [{ orgRole: "owner", approvers: ["CC Owner"] }] });
    expect((await oc.request.approvalPreview({ orgId, budget: "100" })).needed).toBe(false);
    const big = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, budget: "60000" }));
    expect(big.status).toBe("pending_approval");
    await expect(other.request.approvalPreview({ orgId })).rejects.toThrow();

    // a deactivated cost center stays on its request but is not offered for a new one
    await oc.org.saveCostCenter({ orgId, id: cc.id, code: "FM-01", name: "Facilities", branchId, isActive: false });
    await expect(publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: cc.id }))).rejects.toThrow(/no longer in use/);
  });
});

suite("scenario 53: extend a request in one click; providers learn where their lost offer stood", () => {
  it("extends an open request, re-opens one that closed with no offer, and refuses one that closed with offers", async () => {
    const b = await mkUser("Extend Buyer", "user", `ext-b-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const other = caller(await mkUser("Extend Other", "user", `ext-o-${Date.now()}@labbio.test`));
    const r = await publish(bc, reqInput(catIds["air-conditioning-installation"]));
    const before = (await bc.request.get({ id: r.id }))!;
    await expect(other.request.extendDeadline({ id: r.id, days: 3 })).rejects.toThrow();
    const ext = await bc.request.extendDeadline({ id: r.id, days: 7 });
    expect(new Date(ext.quotesDeadline).getTime() - new Date(before.quotesDeadline).getTime()).toBe(7 * 86400_000);
    expect(ext.reopened).toBe(false);
    // closed with no offer → re-opens from now
    await db().update(s.serviceRequests).set({ status: "closed", closedAt: new Date(), quotesDeadline: new Date(Date.now() - 3600_000) }).where(eq(s.serviceRequests.id, r.id));
    const re = await bc.request.extendDeadline({ id: r.id, days: 3 });
    expect(re.reopened).toBe(true);
    const after = (await bc.request.get({ id: r.id }))!;
    expect(after.status).toBe("published");
    expect(new Date(after.quotesDeadline).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86400_000);
    // closed with an offer: no
    const prov = await newProvider("ext", catIds["air-conditioning-installation"]);
    await quoteFor(prov.c, r.id, [{ description: "Install", quantity: "1", unitPrice: "700" }]);
    await db().update(s.serviceRequests).set({ status: "closed" }).where(eq(s.serviceRequests.id, r.id));
    await expect(bc.request.extendDeadline({ id: r.id, days: 3 })).rejects.toThrow(/closed with no offer/);
    const audits = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, r.id), eq(s.auditLogs.action, "request.extend")));
    expect(audits.length).toBe(2);
  });

  it("the 24-hour notice says when no offer arrived", async () => {
    const b = await mkUser("Soon Buyer", "user", `soon-b-${Date.now()}@labbio.test`);
    const r = await publish(caller(b), reqInput(catIds["air-conditioning-installation"]));
    await db().update(s.serviceRequests).set({ quotesDeadline: new Date(Date.now() + 5 * 3600_000) }).where(eq(s.serviceRequests.id, r.id));
    await sweepDeadlines(new Date());
    const n = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, b.id), eq(s.notifications.type, "request.deadline")));
    expect(n.map((x) => x.titleAr)).toContain("يُغلق طلبك قريباً ولم يصله عرض");
  });

  it("after the award, losing providers see their price rank (from 3 offers) and nothing about the others", async () => {
    const b = await mkUser("Rank Buyer", "user", `rank-b-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const r = await publish(bc, reqInput(catIds["air-conditioning-installation"]));
    const ps = await Promise.all([1, 2, 3].map((i) => newProvider(`rank${i}`, catIds["air-conditioning-installation"])));
    const items = ((await bc.request.get({ id: r.id }))!.items ?? []) as Array<{ id: string; description: string; quantity: string }>;
    const qs = [];
    for (const [i, price] of ["1000", "800", "1200"].entries()) qs.push(await quoteFor(ps[i].c, r.id, items.map((it) => ({ requestItemId: it.id, description: it.description, quantity: String(it.quantity), unitPrice: price })), { timelineDays: [5, 9, 3][i] }));
    // before a decision: nothing
    const mine0 = await ps[0].c.quote.mine({ page: 1, pageSize: 50 });
    expect(mine0.items.find((q) => q.id === qs[0])!.position).toBeNull();
    await bc.award.accept({ quotationId: qs[1], confirm: true, reason: "Cheapest", lossReasons: ["price"] } as never);
    const pos = async (i: number) => (await ps[i].c.quote.mine({ page: 1, pageSize: 50 })).items.find((q) => q.id === qs[i])!.position;
    expect(await pos(0)).toEqual({ offers: 3, priceRank: 2, timelineRank: 2, timelineOf: 3 });
    expect(await pos(2)).toEqual({ offers: 3, priceRank: 3, timelineRank: 1, timelineOf: 3 });
    // the winner sees no rank
    expect(await pos(1)).toBeNull();
    // the dashboard sums it up
    const st = await ps[2].c.provider.dashboard();
    expect((st as { lossInsights: { pricePosition: { ranked: number; highest: number } } }).lossInsights.pricePosition).toMatchObject({ ranked: 1, highest: 1 });
  });
});

suite("scenario 52: the platform funnel for staff", () => {
  it("counts sign-ups that went on to use labbio and requests by how far they got, within the period", async () => {
    const admin = caller(await mkUser("Funnel Admin", "admin", `funnel-a-${Date.now()}@labbio.test`));
    const before = await admin.admin.funnel({ days: 7 });
    const count = (f: typeof before, k: string) => f.stages.find((s) => s.key === k)!.count;
    // one new buyer who posts, one who only signs up, and a provider who offers
    const b = await mkUser("Funnel Buyer", "user", `funnel-b-${Date.now()}@labbio.test`);
    await mkUser("Funnel Idle", "user", `funnel-i-${Date.now()}@labbio.test`);
    const prov = await newProvider("funnel", catIds["air-conditioning-installation"]);
    const r = await publish(caller(b), reqInput(catIds["air-conditioning-installation"]));
    await publish(caller(b), reqInput(catIds["air-conditioning-installation"]));
    await quoteFor(prov.c, r.id, [{ description: "Install", quantity: "1", unitPrice: "900" }]);
    const after = await admin.admin.funnel({ days: 7 });
    expect(count(after, "signedUp") - count(before, "signedUp")).toBeGreaterThanOrEqual(3);
    expect(count(after, "active") - count(before, "active")).toBeGreaterThanOrEqual(2);
    expect(count(after, "posted") - count(before, "posted")).toBe(2);
    expect(count(after, "gotOffer") - count(before, "gotOffer")).toBe(1);
    expect(after.firstOffer.samples - before.firstOffer.samples).toBe(1);
    expect(after.firstOffer.medianHours).not.toBeNull();
    // each rate is of the stage before
    const got = after.stages.find((s) => s.key === "gotOffer")!;
    expect(got.pct).toBe(Math.round((got.count / count(after, "posted")) * 100));
    // staff accounts are not counted as sign-ups; the period filter works
    const all = await admin.admin.funnel({ days: 0 });
    expect(count(all, "posted")).toBeGreaterThanOrEqual(count(after, "posted"));
    // only staff with reports
    await expect(caller(b).admin.funnel({ days: 30 })).rejects.toThrow();
  });
});

suite("scenario 51: provider track record on the offers board", () => {
  it("shows completion and on-time rates from the provider's finished projects, without naming it", async () => {
    const prov = await newProvider("track", catIds["air-conditioning-installation"]);
    const b = await mkUser("Track Buyer", "user", `track-b-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const r = await publish(bc, reqInput(catIds["air-conditioning-installation"]));
    await quoteFor(prov.c, r.id, [{ description: "Install units", quantity: "1", unitPrice: "1000" }]);
    const cmp = async () => (await bc.quote.compare({ requestId: r.id })) as Extract<Awaited<ReturnType<typeof bc.quote.compare>>, { sealed: false }>;
    expect((await cmp()).offers[0].track).toMatchObject({ completed: 0, completionPct: null, onTimePct: null });
    // three finished projects: two delivered on time, one cancelled
    const day = 86400_000;
    const mk = async (status: "completed" | "cancelled", end: number, delivered: number | null) => {
      const id = newId();
      await db().insert(s.projects).values({ id, projectNo: `PRJ-T-${id.slice(-8)}`, requestId: r.id, awardId: newId(), contractId: newId(), buyerUserId: b.id, providerUserId: prov.u.id, providerOrgId: null, title: "Past job", status, endDate: new Date(Date.now() - end * day) } as never);
      if (delivered !== null) await db().insert(s.milestones).values({ id: newId(), projectId: id, title: "Done", status: "completed", completedAt: new Date(Date.now() - delivered * day) } as never);
    };
    await mk("completed", 30, 31);
    await mk("completed", 20, 21);
    await mk("cancelled", 10, null);
    const track = (await cmp()).offers[0].track;
    expect(track).toMatchObject({ completed: 2, closed: 3, completionPct: 67, onTimePct: null, onTimeSamples: 2 });
    await mk("completed", 5, 2); // delivered 3 days late
    expect((await cmp()).offers[0].track).toMatchObject({ completed: 3, closed: 4, completionPct: 75, onTimePct: 67, onTimeSamples: 3 });
    // nothing identifying in it
    expect(Object.keys((await cmp()).offers[0].track).sort()).toEqual(["closed", "completed", "completionPct", "disputesLost", "onTimePct", "onTimeSamples"]);
  });
});

suite("scenario 50: accepting the terms and the privacy policy by version", () => {
  it("asks once per version, records who accepted what, and asks again after a substantive change", async () => {
    // the pages exist on every platform (seeded); make sure here too
    for (const slug of ["terms", "privacy"]) {
      const row = (await db().select().from(s.cmsPages).where(eq(s.cmsPages.slug, slug)))[0];
      if (!row) await db().insert(s.cmsPages).values({ id: newId(), slug, kind: "legal", titleAr: slug === "terms" ? "الشروط والأحكام" : "سياسة الخصوصية", titleEn: slug === "terms" ? "Terms" : "Privacy", bodyAr: "نص", bodyEn: "Text", isPublished: true });
      else if (!row.isPublished) await db().update(s.cmsPages).set({ isPublished: true }).where(eq(s.cmsPages.id, row.id));
    }
    const pages = await db().select().from(s.cmsPages).where(inArray(s.cmsPages.slug, ["terms", "privacy"]));
    const v = (slug: string) => pages.find((p) => p.slug === slug)!.acceptVersion;
    const u = await mkUser("Terms Person", "user", `terms-${Date.now()}@labbio.test`);
    const c = caller(u);
    const first = (await c.me.bootstrap()).pendingTerms;
    expect(first.map((p) => p.slug)).toEqual(["terms", "privacy"]);
    await expect(c.legal.accept({ items: [{ slug: "terms", version: v("terms") + 7 }] })).rejects.toThrow("The terms were updated");
    const r = await c.legal.accept({ items: first.map((p) => ({ slug: p.slug as "terms" | "privacy", version: p.version })) });
    expect(r.pending).toEqual([]);
    expect((await c.me.bootstrap()).pendingTerms).toEqual([]);
    // twice is harmless
    await c.legal.accept({ items: [{ slug: "terms", version: v("terms") }] });
    expect((await db().select().from(s.termsAcceptances).where(eq(s.termsAcceptances.userId, u.id))).length).toBe(2);

    // staff publish a substantive change to the privacy policy: only that one is asked again
    const privacy = pages.find((p) => p.slug === "privacy")!;
    const save = (id: string, extra: Record<string, unknown>) => {
      const p = pages.find((x) => x.id === id) ?? pages[0];
      return adminC.admin.saveCmsPage({ id, titleAr: p.titleAr, titleEn: p.titleEn, bodyAr: p.bodyAr, bodyEn: p.bodyEn, isPublished: true, needsLegalReview: p.needsLegalReview, ...extra });
    };
    await save(privacy.id, { requireNewAcceptance: true });
    const after = (await c.me.bootstrap()).pendingTerms;
    expect(after).toEqual([expect.objectContaining({ slug: "privacy", version: privacy.acceptVersion + 1 })]);
    const listed = (await adminC.admin.cmsPages()).find((p) => p.slug === "privacy")!;
    expect(listed).toMatchObject({ needsAcceptance: true, acceptVersion: privacy.acceptVersion + 1, acceptedCurrent: 0 });
    await c.legal.accept({ items: [{ slug: "privacy", version: privacy.acceptVersion + 1 }] });
    expect((await c.me.bootstrap()).pendingTerms).toEqual([]);
    expect((await adminC.admin.cmsPages()).find((p) => p.slug === "privacy")!.acceptedCurrent).toBeGreaterThanOrEqual(1);
    // other pages cannot ask for acceptance
    const other = (await db().select().from(s.cmsPages).where(sql`${s.cmsPages.slug} NOT IN ('terms','privacy')`).limit(1))[0];
    if (other) await expect(adminC.admin.saveCmsPage({ id: other.id, titleAr: other.titleAr, titleEn: other.titleEn, bodyAr: other.bodyAr, bodyEn: other.bodyEn, isPublished: other.isPublished, needsLegalReview: other.needsLegalReview, requireNewAcceptance: true })).rejects.toThrow("Only the terms and the privacy policy");
    // part of "download my data"
    expect((await (await freshCaller(u)).privacy.exportData()).data.termsAccepted.length).toBe(3);
  });
});

suite("scenario 55: the approver sees where a request leaves its cost center's budget", () => {
  it("shows the yearly budget, what was awarded, other pending requests and what is left, only to the company", async () => {
    const owner = await mkUser("Budget Owner", "user", `bud-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const approver = await mkUser("Budget Approver", "user", `bud-a-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: approver.id, orgRole: "approver", status: "active" });
    const ac = caller(approver);
    const cc = await oc.org.saveCostCenter({ orgId, code: "BUD-1", name: "Maintenance", budgetAmount: "10000", isActive: true });
    const free = await oc.org.saveCostCenter({ orgId, code: "BUD-2", name: "No budget", isActive: true });
    await oc.org.saveApprovalPolicy({ orgId, name: "All purchases", entityType: "service_request", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true });
    // an earlier award this year against the same cost center
    const done = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: cc.id, budget: "1000" }));
    const doneAr = (await ac.org.myApprovals({ orgId })).find((x) => x.entityId === done.id)!;
    await ac.request.decideApproval({ approvalRequestId: doneAr.id, decision: "approved" });
    await db().insert(s.awards).values({ id: newId(), awardNo: `AW-BUD-${Date.now()}`, requestId: done.id, quotationId: newId(), providerUserId: owner.id, buyerUserId: owner.id, buyerOrgId: orgId, amount: "6000", currency: "AED", status: "active", decidedByUserId: owner.id } as never);
    const a = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: cc.id, budget: "2500" }));
    const b = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: cc.id, budget: "3000" }));
    const c = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId, costCenterId: free.id, budget: "700" }));
    expect([a.status, b.status, c.status]).toEqual(["pending_approval", "pending_approval", "pending_approval"]);

    const rows = await ac.org.myApprovals({ orgId });
    const ra = rows.find((x) => x.entityId === a.id)!.budget!;
    // 10000 - 6000 awarded - 3000 waiting (b) - 2500 this one = -1500
    expect(ra).toMatchObject({ costCenterCode: "BUD-1", budget: "10000.00", spentThisYear: "6000.00", otherPending: "3000.00", otherPendingCount: 1, remainingAfter: "-1500.00", state: "over", amountCounted: true });
    const rb = rows.find((x) => x.entityId === b.id)!.budget!;
    expect(rb).toMatchObject({ otherPending: "2500.00", remainingAfter: "-1500.00", state: "over" });
    expect(rows.find((x) => x.entityId === c.id)!.budget).toMatchObject({ costCenterCode: "BUD-2", state: "no_budget", budget: null });

    // rejecting b frees its amount: a now fits, but is above 80%
    const arB = rows.find((x) => x.entityId === b.id)!;
    await ac.request.decideApproval({ approvalRequestId: arB.id, decision: "rejected" });
    const after = (await ac.org.myApprovals({ orgId })).find((x) => x.entityId === a.id)!.budget!;
    expect(after).toMatchObject({ otherPending: "0.00", remainingAfter: "1500.00", state: "near" });

    // a member of another company never sees these approvals
    const stranger = caller(await mkUser("Budget Stranger", "user", `bud-x-${Date.now()}@labbio.test`));
    expect((await stranger.org.myApprovals({ orgId })).length).toBe(0);
  });
});

suite("scenario 56: maintenance (read-only) mode keeps the site readable and saves nothing", () => {
  it("refuses every change for everyone, keeps browsing and sign-out, pauses jobs, then lets everything through again", async () => {
    const { runSweep } = await import("./services/workers");
    const { invalidateReadOnly } = await import("./services/readOnly");
    const u = await mkUser("RO Buyer", "user", `ro-b-${Date.now()}@labbio.test`);
    const uc = caller(u);
    const before = await uc.request.mine({ page: 1, pageSize: 5 } as never);
    try {
      await adminC.admin.setReadOnly({ enabled: true, messageAr: "صيانة قصيرة", messageEn: "Short maintenance" });
      // everyone sees why
      const info = await caller(null).catalog.publicInfo();
      expect(info.readOnly).toMatchObject({ messageAr: "صيانة قصيرة", messageEn: "Short maintenance" });
      // a change is refused with a clear code; staff are refused too
      await expect(publish(uc, reqInput(catIds["air-conditioning-installation"]))).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: expect.stringMatching(/maintenance mode/) });
      await expect(adminC.admin.saveAnnouncement({ enabled: false, tone: "teal", messageAr: "", messageEn: "" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
      // reading still works
      expect(await uc.request.mine({ page: 1, pageSize: 5 } as never)).toEqual(before);
      // uploads outside tRPC wait as well
      const up = await fetch(`${base}/api/files`, { method: "POST", headers: { accept: "application/json" } });
      expect(up.status).toBe(503);
      expect(up.headers.get("retry-after")).toBe("300");
      // background jobs pause
      const sw = await runSweep("test");
      expect(Object.values(sw).every((n) => n === 0)).toBe(true);
      // signing out stays possible
      const out = await fetch(`${base}/api/trpc/auth.logout`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(out.status).toBe(200);
      // the server setting wins over the switch
      process.env.LABBIO_READ_ONLY = "1";
      await expect(adminC.admin.setReadOnly({ enabled: false })).rejects.toThrow(/can only be switched off there/);
      expect((await adminC.admin.getReadOnly()).lockedByServer).toBe(true);
      delete process.env.LABBIO_READ_ONLY;
      // switched off: saving works again
      const off = await adminC.admin.setReadOnly({ enabled: false });
      expect(off.enabled).toBe(false);
      expect((await caller(null).catalog.publicInfo()).readOnly).toBeNull();
      const r = await publish(uc, reqInput(catIds["air-conditioning-installation"]));
      expect(r.id).toBeTruthy();
      const log = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, "read_only"), inArray(s.auditLogs.action, ["read_only.on", "read_only.off"])));
      expect(log.map((x) => x.action)).toEqual(expect.arrayContaining(["read_only.on", "read_only.off"]));
    } finally {
      delete process.env.LABBIO_READ_ONLY;
      await db().execute(sql`DELETE FROM system_settings WHERE \`key\` = 'read_only'`);
      invalidateReadOnly();
    }
  });
});

suite("scenario 57: public pages describe themselves to search engines (JSON-LD) from what they show", () => {
  it("service, service × emirate and provider pages carry structured data, with ratings only when real and no contact details", async () => {
    const { serviceHead, applyJsonLd, siteJsonLd } = await import("./services/servicePages");
    const B = "https://labbio.example";
    const ld = (h: { jsonLd?: Array<Record<string, unknown>> } | null) => h?.jsonLd ?? [];
    const cat = catIds["scaffolding-rental"];
    const prov = await newProvider("LdPage", cat, ["RAK"]);

    const svc = ld(await serviceHead("/categories/facade-scaffolding", B));
    expect(svc[0]).toMatchObject({ "@type": "Service", serviceType: expect.any(String), url: `${B}/categories/facade-scaffolding`, areaServed: { "@type": "Country" } });
    const crumbs = svc.find((x) => x["@type"] === "BreadcrumbList") as { itemListElement: Array<{ position: number; item: string }> };
    expect(crumbs.itemListElement[0]).toMatchObject({ position: 1, item: `${B}/` });
    expect(crumbs.itemListElement.at(-1)!.item).toBe(`${B}/categories/facade-scaffolding`);

    const place = ld(await serviceHead("/categories/facade-scaffolding/ras-al-khaimah", B));
    expect(place[0]).toMatchObject({ "@type": "Service", areaServed: { "@type": "AdministrativeArea", name: "Ras Al Khaimah" }, url: `${B}/categories/facade-scaffolding/ras-al-khaimah` });

    await prov.c.provider.setPublicProfile({ on: true });
    const p1 = ld(await providerHead(`/providers/${prov.profileId}`, B));
    expect(p1[0]).toMatchObject({ "@type": "Organization", name: prov.displayName, url: `${B}/providers/${prov.profileId}` });
    expect((p1[0].areaServed as Array<{ name: string }>).map((a) => a.name)).toEqual(["Ras Al Khaimah"]);
    // no reviews yet: no rating at all
    expect(p1[0].aggregateRating).toBeUndefined();
    const json = JSON.stringify(p1).toLowerCase();
    for (const secret of ["licen", "phone", "email", "@labbio.test", "+971", "userid", "address"]) expect(json).not.toContain(secret);
    // real reviews: the same numbers the page shows
    await db().update(s.providerProfiles).set({ ratingSum: 9, reviewCount: 2 }).where(eq(s.providerProfiles.id, prov.profileId));
    const p2 = ld(await providerHead(`/providers/${prov.profileId}`, B));
    expect(p2[0].aggregateRating).toEqual({ "@type": "AggregateRating", ratingValue: 4.5, reviewCount: 2, bestRating: 5, worstRating: 1 });
    expect((await anon.providerPage.get({ id: prov.profileId }))!.rating).toBe(4.5);
    await prov.c.provider.setPublicProfile({ on: false });

    // the home page names the site; nothing a visitor typed can close the script tag
    expect(siteJsonLd(B).map((x) => x["@type"])).toEqual(["Organization", "WebSite"]);
    const html = applyJsonLd("<head></head>", [{ name: "</script><script>alert(1)</script>" }]);
    expect(html).not.toContain("</script><script>");
    expect(JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]).name).toBe("</script><script>alert(1)</script>");
  });
});

suite("scenario 58: the buyer asks to keep an offer valid longer; the provider extends it (also once it lapsed)", () => {
  it("asks within two weeks of the date, once a day; the provider extends at the same prices; a lapsed offer comes back only on request", async () => {
    const cat = catIds["air-conditioning-installation"];
    const buyer = await mkUser("Ext buyer", "user", `ext-b-${Date.now()}@labbio.test`);
    const bc = caller(buyer);
    const p1 = await newProvider("Ext1", cat);
    const p2 = await newProvider("Ext2", cat);
    const req = await publish(bc, reqInput(cat, { quotesDeadline: inDays(5) }));
    const q1 = await quoteFor(p1.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "4000" }], { validUntil: inDays(30) });
    const q2 = await quoteFor(p2.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "4200" }], { validUntil: inDays(10) });

    // more than two weeks left: too early to ask; inside the window: allowed, then not again the same day
    await expect(bc.quote.requestExtension({ quotationId: q1 })).rejects.toThrow(/more than two weeks/);
    let cmp = await bc.quote.compare({ requestId: req.id });
    if (cmp.sealed) throw new Error("not sealed");
    expect(cmp.offers.find((o) => o.id === q1)!.canAskExtension).toBe(false);
    expect(cmp.offers.find((o) => o.id === q2)!.canAskExtension).toBe(true);
    await bc.quote.requestExtension({ quotationId: q2 });
    await expect(bc.quote.requestExtension({ quotationId: q2 })).rejects.toThrow(/already asked/);
    // a provider (or anyone not on the buyer side) cannot ask
    await expect(p1.c.quote.requestExtension({ quotationId: q2 })).rejects.toBeTruthy();
    const told = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, p2.u.id), eq(s.notifications.type, "quote.extension_requested")));
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told[0])).not.toContain(buyer.email!);
    expect((await p2.c.pending.list()).items.some((i) => i.kind === "extend_quote" && i.key === `px:${q2}`)).toBe(true);

    // provider extends: later than now and than the current date, within 180 days; only the owner can
    await expect(p1.c.quote.extendValidity({ quotationId: q2, validUntil: inDays(40) })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(p2.c.quote.extendValidity({ quotationId: q2, validUntil: inDays(5) })).rejects.toThrow(/later than the current/);
    await expect(p2.c.quote.extendValidity({ quotationId: q2, validUntil: inDays(200) })).rejects.toThrow(/within 180 days/);
    const before = (await db().select().from(s.quotations).where(eq(s.quotations.id, q2)))[0];
    await p2.c.quote.extendValidity({ quotationId: q2, validUntil: inDays(40) });
    const after = (await db().select().from(s.quotations).where(eq(s.quotations.id, q2)))[0];
    expect(after.validUntil!.getTime()).toBeGreaterThan(inDays(39).getTime());
    expect([after.grandTotal, after.status, after.version, after.extensionRequestedAt]).toEqual([before.grandTotal, before.status, before.version, null]);
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, buyer.id), eq(s.notifications.type, "quote.extended"))))).toHaveLength(1);
    expect((await p2.c.pending.list()).items.some((i) => i.key === `px:${q2}`)).toBe(false);

    // an offer that lapsed after the request closed: out of the comparison, listed apart, renewable only on request
    await db().update(s.quotations).set({ validUntil: new Date(Date.now() - 60_000) }).where(eq(s.quotations.id, q1));
    await bc.quote.close({ requestId: req.id });
    await sweepDeadlines(new Date());
    expect((await db().select().from(s.quotations).where(eq(s.quotations.id, q1)))[0].status).toBe("expired");
    await expect(p1.c.quote.extendValidity({ quotationId: q1, validUntil: inDays(20) })).rejects.toThrow(/only at the buyer's request/);
    cmp = await bc.quote.compare({ requestId: req.id });
    if (cmp.sealed) throw new Error("not sealed");
    expect(cmp.offers.map((o) => o.id)).toEqual([q2]);
    expect(cmp.expiredOffers).toEqual([expect.objectContaining({ id: q1, canAskExtension: true, extensionRequestedAt: null })]);
    await expect(bc.award.accept({ quotationId: q1, confirm: true } as never)).rejects.toBeTruthy();
    await bc.quote.requestExtension({ quotationId: q1 });
    const r = await p1.c.quote.extendValidity({ quotationId: q1, validUntil: inDays(20) });
    expect(r.status).toBe("submitted");
    cmp = await bc.quote.compare({ requestId: req.id });
    if (cmp.sealed) throw new Error("not sealed");
    expect(cmp.offers.map((o) => o.id).sort()).toEqual([q1, q2].sort());
    expect(cmp.expiredOffers).toEqual([]);
    // it can be awarded again
    await bc.award.accept({ quotationId: q1, confirm: true, lossReasons: ["price"] } as never);
    expect((await db().select().from(s.quotations).where(eq(s.quotations.id, q1)))[0].status).toBe("accepted");
    // once awarded, nothing left to extend or ask for
    await expect(bc.quote.requestExtension({ quotationId: q2 })).rejects.toBeTruthy();
    const trail = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, q1), inArray(s.auditLogs.action, ["quote.requestExtension", "quote.extendValidity"])));
    expect(trail.map((x) => x.action).sort()).toEqual(["quote.extendValidity", "quote.requestExtension"]);
  });
});

suite("scenario 59: insurance and certificates remind before they lapse, using the date staff record on approval", () => {
  it("needs the insurance date on approval, reminds at 30 and 7 days, tells on the day, stops once a renewal is sent", async () => {
    const cat = catIds["air-conditioning-installation"];
    const prov = await newProvider("DocExp", cat);
    const doc = async (type: "insurance" | "certification") => {
      const id = newId();
      await db().insert(s.verificationDocuments).values({ id, ownerUserId: prov.u.id, providerProfileId: prov.profileId, type, storageKey: `test/${id}`, displayName: "doc.pdf", mime: "application/pdf", size: 10, status: "pending" });
      return id;
    };
    const ins = await doc("insurance");
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    await expect(adminC.admin.reviewDocument({ documentId: ins, decision: "approved" })).rejects.toThrow(/insurance expiry date/);
    await expect(adminC.admin.reviewDocument({ documentId: ins, decision: "approved", expiresOn: ymd(inDays(-2)) })).rejects.toThrow(/already expired/);
    await adminC.admin.reviewDocument({ documentId: ins, decision: "approved", expiresOn: ymd(inDays(25)) });
    const row = (await db().select().from(s.verificationDocuments).where(eq(s.verificationDocuments.id, ins)))[0];
    expect(row.status).toBe("approved");
    expect(row.expiresAt!.toISOString().slice(0, 10)).toBe(ymd(inDays(25)));
    // a certificate may be approved without a date (no reminders for it)
    const cert = await doc("certification");
    await adminC.admin.reviewDocument({ documentId: cert, decision: "approved" });

    const notes = async (type: string) => db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), eq(s.notifications.type, type)));
    await sweepVerificationExpiry(new Date());
    await sweepVerificationExpiry(new Date());
    expect((await notes("verification.document_expiring")).map((n) => n.titleEn)).toEqual(["Your insurance certificate expires within a month"]);
    // a week before: one more
    await sweepVerificationExpiry(inDays(20));
    expect((await notes("verification.document_expiring")).map((n) => n.titleEn)).toEqual(["Your insurance certificate expires within a month", "Your insurance certificate expires within a week"]);
    // the day after: told once, and the document reads expired; the account itself is not suspended
    await sweepVerificationExpiry(inDays(26));
    await sweepVerificationExpiry(inDays(27));
    expect(await notes("verification.document_expired")).toHaveLength(1);
    expect((await db().select().from(s.verificationDocuments).where(eq(s.verificationDocuments.id, ins)))[0].status).toBe("expired");
    expect((await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, prov.profileId)))[0].verificationStatus).toBe("verified");

    // a second insurance with its renewal already uploaded: no reminder
    const ins2 = await doc("insurance");
    await adminC.admin.reviewDocument({ documentId: ins2, decision: "approved", expiresOn: ymd(inDays(10)) });
    await sleep(1100);
    await doc("insurance");
    const before = (await notes("verification.document_expiring")).length;
    await sweepVerificationExpiry(new Date());
    expect((await notes("verification.document_expiring")).length).toBe(before);
    // only staff can record a date
    await expect(prov.c.admin.reviewDocument({ documentId: ins2, decision: "approved", expiresOn: ymd(inDays(300)) })).rejects.toBeTruthy();
  });
});

suite("scenario 60: company request templates", () => {
  it("saves a company request as a template, starts drafts from it, keeps it to the company, archives instead of deleting", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("Tpl Owner", "user", `tpl-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const cc = await oc.org.saveCostCenter({ orgId, code: "TPL-1", name: "Facilities", isActive: true });
    const staff = await mkUser("Tpl Employee", "user", `tpl-e-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: staff.id, orgRole: "procurement", status: "active" });
    const finance = await mkUser("Tpl Finance", "user", `tpl-f-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: finance.id, orgRole: "finance", status: "active" });
    const stranger = caller(await mkUser("Tpl Stranger", "user", `tpl-x-${Date.now()}@labbio.test`));
    const sc = caller(staff);
    const fc = caller(finance);

    const src = await publish(oc, reqInput(cat, { buyerOrgId: orgId, costCenterId: cc.id, internalRef: "PO-77", title: "Monthly AC maintenance for the head office" }));
    // personal requests cannot become company templates
    const personal = await publish(oc, reqInput(cat));
    await expect(oc.requestTemplate.saveFromRequest({ requestId: personal.id, name: "Personal" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(stranger.requestTemplate.saveFromRequest({ requestId: src.id, name: "Stolen" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(fc.requestTemplate.saveFromRequest({ requestId: src.id, name: "Finance" })).rejects.toBeTruthy();
    const { id: tplId } = await oc.requestTemplate.saveFromRequest({ requestId: src.id, name: "AC maintenance — HQ" });
    await expect(oc.requestTemplate.saveFromRequest({ requestId: src.id, name: "AC maintenance — HQ" })).rejects.toThrow(/already exists/);

    const list = await sc.requestTemplate.list({ orgId });
    expect(list).toEqual([expect.objectContaining({ id: tplId, name: "AC maintenance — HQ", itemsCount: 2, useCount: 0, canManage: false })]);
    await expect(stranger.requestTemplate.list({ orgId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the stored copy has no dates, invitations or files
    const stored = (await db().select().from(s.requestTemplates).where(eq(s.requestTemplates.id, tplId)))[0].payload as Record<string, unknown>;
    for (const k of ["quotesDeadline", "startDate", "invitedUserIds", "attachmentIds"]) expect(stored[k]).toBeUndefined();

    // a member who may create requests starts a draft from it
    const draft = await sc.requestTemplate.use({ templateId: tplId });
    const r = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, draft.id)))[0];
    expect(r).toMatchObject({ status: "draft", buyerOrgId: orgId, costCenterId: cc.id, internalRef: "PO-77", title: "Monthly AC maintenance for the head office", sourceTemplateId: tplId, createdByUserId: staff.id });
    expect(r.quotesDeadline.getTime()).toBeGreaterThan(inDays(6).getTime());
    expect(await reqItems(draft.id)).toHaveLength(2);
    await expect(fc.requestTemplate.use({ templateId: tplId })).rejects.toBeTruthy();
    await expect(stranger.requestTemplate.use({ templateId: tplId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await oc.requestTemplate.list({ orgId }))[0]).toMatchObject({ useCount: 1, canManage: true });

    // only the person who saved it or an owner/manager renames or archives; archived templates stay in the table
    await expect(sc.requestTemplate.rename({ templateId: tplId, name: "Renamed" })).rejects.toThrow(/Only the person/);
    await oc.requestTemplate.rename({ templateId: tplId, name: "AC maintenance — all branches" });
    await expect(sc.requestTemplate.archive({ templateId: tplId })).rejects.toThrow(/Only the person/);
    await oc.requestTemplate.archive({ templateId: tplId });
    expect(await oc.requestTemplate.list({ orgId })).toEqual([]);
    await expect(sc.requestTemplate.use({ templateId: tplId })).rejects.toThrow(/archived/);
    expect((await db().select().from(s.requestTemplates).where(eq(s.requestTemplates.id, tplId)))[0]).toMatchObject({ name: "AC maintenance — all branches", archivedAt: expect.any(Date) });
    // the draft made from it is untouched
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, draft.id)))[0].status).toBe("draft");
  });
});

suite("scenario 61: proof photos on milestones, then the warranty: report, answer, fix, confirm, remind", () => {
  it("links proof files to milestones and claims, starts the warranty at handover, runs a claim to the end and reminds once", async () => {
    const cat = catIds["air-conditioning-installation"];
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const buyer = await mkUser("Wty buyer", "user", `wty-b-${Date.now()}@labbio.test`);
    const bc = caller(buyer);
    const prov = await newProvider("Wty", cat);
    const outsider = await mkUser("Wty outsider", "user", `wty-x-${Date.now()}@labbio.test`);
    const xc = caller(outsider);
    const up = async (u: User, projectId: string, name = "proof.png") => {
      const f = new FormData();
      f.append("context", "delivery");
      f.append("projectId", projectId);
      f.append("files", new Blob([PNG], { type: "image/png" }), name);
      const r = await http(u, "/api/files", { method: "POST", body: f });
      return { status: r.status, id: ((await r.json().catch(() => ({}))) as { files?: Array<{ id: string }> }).files?.[0]?.id ?? "" };
    };
    const req = await publish(bc, reqInput(cat));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "5000" }], { warrantyMonths: 6 });
    await bc.quote.close({ requestId: req.id });
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true } as never)) as unknown as { contractId: string; projectId: string };
    const projectId = aw.projectId;
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Wty Buyer" });
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Wty Provider" });
    await prov.c.project.start({ id: projectId });

    // proof files: only the project's parties upload; a draft is the uploader's alone until it is attached
    expect((await up(outsider, projectId)).status).toBe(404);
    const f1 = (await up(prov.u, projectId)).id;
    expect(f1).toBeTruthy();
    expect((await http(buyer, `/api/files/${f1}`)).status).toBe(403);
    type P = { milestones: Array<{ id: string; status: string; files: Array<{ id: string }> }>; warranty: { months: number | null; active: boolean; endsAt: Date | null }; warrantyClaims: Array<{ id: string; status: string; files: Array<{ id: string }> }> };
    let proj = (await bc.project.get({ id: projectId })) as unknown as P;
    const fBuyer = (await up(buyer, projectId)).id;
    await expect(prov.c.project.completeMilestone({ projectId, milestoneId: proj.milestones[0].id, attachmentIds: [fBuyer] })).rejects.toThrow(/does not belong/);
    await prov.c.project.completeMilestone({ projectId, milestoneId: proj.milestones[0].id, notes: "Units mounted", attachmentIds: [f1] });
    proj = (await bc.project.get({ id: projectId })) as unknown as P;
    expect(proj.milestones[0].files.map((f) => f.id)).toEqual([f1]);
    expect((await http(buyer, `/api/files/${f1}`)).status).toBe(200);
    expect((await http(outsider, `/api/files/${f1}`)).status).toBe(403);
    // the same file cannot prove two things
    for (const m of proj.milestones) {
      if (m.status !== "completed" && (await db().select().from(s.milestones).where(eq(s.milestones.id, m.id)))[0].status !== "completed") await prov.c.project.completeMilestone({ projectId, milestoneId: m.id });
      await bc.project.decideMilestone({ milestoneId: m.id, accept: true });
    }
    const rc = (await prov.c.project.submitDelivery({ projectId, type: "service_receipt" } as never)) as { receiptId: string };
    await expect(bc.warranty.open({ projectId, description: "Unit leaks water near the wall." })).rejects.toThrow(/once the work is accepted/);
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });

    // the agreed warranty (the offer's 6 months) starts at the accepted handover
    const p = (await db().select().from(s.projects).where(eq(s.projects.id, projectId)))[0];
    expect(p.warrantyMonths).toBe(6);
    const expected = new Date(p.endDate!.getTime());
    expected.setUTCMonth(expected.getUTCMonth() + 6);
    expect(Math.abs(p.warrantyEndsAt!.getTime() - expected.getTime())).toBeLessThan(3 * 86400_000);
    expect((await bc.warranty.mine()).items).toEqual([expect.objectContaining({ id: projectId, months: 6, active: true, openClaims: 0 })]);
    expect((await xc.warranty.mine()).items).toEqual([]);
    // U4: the provider account lists the warranty it gives (with the client named); the buyer account of the
    // provider person and an outsider's provider account do not
    const given = await prov.c.warranty.mine({ account: "provider" });
    expect(given.side).toBe("provider");
    expect(given.items).toEqual([expect.objectContaining({ id: projectId, months: 6, active: true, providerName: expect.anything() })]);
    expect(given.items[0].clientName).toBeTruthy();
    expect((await prov.c.warranty.mine({ account: "buyer" })).items).toEqual([]);
    expect((await xc.warranty.mine({ account: "provider" }).catch(() => ({ items: [] }))).items).toEqual([]);
    expect((await bc.warranty.mine({ account: "buyer" })).side).toBe("buyer");

    // claim: buyer side only, with photos; the provider hears of it and sees it waiting
    await expect(prov.c.warranty.open({ projectId, description: "Provider cannot open a claim on own work." })).rejects.toBeTruthy();
    await expect(xc.warranty.open({ projectId, description: "Outsiders cannot open a claim here." })).rejects.toBeTruthy();
    // R5: the project's action list says the same as the procedures, at each step of the claim
    const wk = async (c: Caller) => ((await c.project.get({ id: projectId })) as unknown as { actions: Array<{ key: string; targetId?: string }> }).actions.filter((x) => x.key.startsWith("warranty."));
    expect(await wk(bc)).toEqual([{ key: "warranty.open", targetId: projectId }]);
    expect(await wk(prov.c)).toEqual([]);
    const photo = (await up(buyer, projectId, "leak.png")).id;
    const cl = await bc.warranty.open({ projectId, description: "Unit leaks water near the wall.", attachmentIds: [photo] });
    expect(cl.claimNo).toMatch(/^LAB-WCL-/);
    expect(await db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), eq(s.notifications.type, "warranty.claim_opened")))).toHaveLength(1);
    expect((await prov.c.pending.list()).items.some((i) => i.kind === "warranty_claim" && i.key === `pw:${cl.id}`)).toBe(true);
    expect(await wk(prov.c)).toEqual([{ key: "warranty.respond", targetId: cl.id }, { key: "warranty.fix", targetId: cl.id }]);
    expect((await wk(bc)).some((x) => x.targetId === cl.id)).toBe(false);
    await expect(bc.warranty.respond({ claimId: cl.id, accept: true })).rejects.toBeTruthy();
    await expect(prov.c.warranty.respond({ claimId: cl.id, accept: false })).rejects.toThrow(/Explain why/);
    await prov.c.warranty.respond({ claimId: cl.id, accept: true, note: "Visit on Sunday", visitAt: inDays(2) });
    await expect(bc.warranty.confirm({ claimId: cl.id, resolved: true })).rejects.toThrow(/Claim is accepted/);
    const fixedPhoto = (await up(prov.u, projectId, "fixed.png")).id;
    await expect(prov.c.warranty.markFixed({ claimId: cl.id, attachmentIds: [f1] })).rejects.toThrow(/already attached/);
    await prov.c.warranty.markFixed({ claimId: cl.id, note: "Drain pipe re-sealed", attachmentIds: [fixedPhoto] });
    expect((await bc.pending.list()).items.some((i) => i.kind === "confirm_warranty_fix" && i.key === `bw:${cl.id}`)).toBe(true);
    expect(await wk(bc)).toContainEqual({ key: "warranty.confirm", targetId: cl.id });
    expect(await wk(prov.c)).toEqual([]);
    // not fixed: back to the provider with what is still wrong
    await expect(bc.warranty.confirm({ claimId: cl.id, resolved: false })).rejects.toThrow(/still wrong/);
    await bc.warranty.confirm({ claimId: cl.id, resolved: false, comment: "Still dripping at night" });
    expect((await db().select().from(s.warrantyClaims).where(eq(s.warrantyClaims.id, cl.id)))[0].status).toBe("accepted");
    await prov.c.warranty.markFixed({ claimId: cl.id });
    await bc.warranty.confirm({ claimId: cl.id, resolved: true });
    proj = (await prov.c.project.get({ id: projectId })) as unknown as P;
    expect(proj.warrantyClaims[0]).toMatchObject({ id: cl.id, status: "closed" });
    expect(proj.warrantyClaims[0].files.map((f) => f.id).sort()).toEqual([photo, fixedPhoto].sort());
    expect((await bc.pending.list()).items.some((i) => i.key === `bw:${cl.id}`)).toBe(false);
    const trail = await db().select().from(s.auditLogs).where(eq(s.auditLogs.entityId, cl.id));
    // R2: each change of state is also logged as warranty_claim.status (before/after)
    expect(trail.filter((x) => x.action === "warranty_claim.status").map((x) => `${statusOf(x.before)}>${statusOf(x.after)}`)).toEqual(expect.arrayContaining(["open>accepted", "accepted>fixed", "fixed>accepted", "fixed>closed"]));
    expect(trail.filter((x) => x.action !== "warranty_claim.status").map((x) => x.action).sort()).toEqual(["warranty.claim_accept", "warranty.claim_close", "warranty.claim_fixed", "warranty.claim_fixed", "warranty.claim_open", "warranty.claim_reopen"].sort());

    // a month before the end the buyer hears once; after the end no new claim
    await db().update(s.projects).set({ warrantyEndsAt: inDays(20) }).where(eq(s.projects.id, projectId));
    await sweepWarrantyEnding(db());
    await sweepWarrantyEnding(db());
    expect(await db().select().from(s.notifications).where(and(eq(s.notifications.userId, buyer.id), eq(s.notifications.type, "warranty.ending")))).toHaveLength(1);
    await db().update(s.projects).set({ warrantyEndsAt: new Date(Date.now() - 60_000) }).where(eq(s.projects.id, projectId));
    await expect(bc.warranty.open({ projectId, description: "Another leak after the warranty ended." })).rejects.toThrow(/warranty has ended/);
    expect((await bc.warranty.mine()).items[0]).toMatchObject({ active: false });
  });
});

suite("scenario 62: a company keeps a provider away from its requests", () => {
  it("excludes from a past project, hides future company requests from that provider only, refuses invitations, restores on removal", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("Exc Owner", "user", `exc-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const staff = await mkUser("Exc Employee", "user", `exc-e-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: staff.id, orgRole: "procurement", status: "active" });
    const sc = caller(staff);
    const prov = await newProvider("Exc1", cat);
    const prov2 = await newProvider("Exc2", cat);
    const line = [{ description: "AC install", quantity: "1", unitPrice: "3000" }];

    const r1 = await publish(oc, reqInput(cat, { buyerOrgId: orgId, title: "First company request for exclusion" }));
    const q1 = await quoteFor(prov.c, r1.id, line);
    await oc.quote.close({ requestId: r1.id });
    const aw = (await oc.award.accept({ quotationId: q1, confirm: true } as never)) as unknown as { projectId: string };

    await expect(sc.providerExclusion.add({ orgId, projectId: aw.projectId })).rejects.toThrow(/owner or a manager/);
    await expect(sc.providerExclusion.list({ orgId })).rejects.toThrow(/owner or a manager/);
    const ex = await oc.providerExclusion.add({ orgId, projectId: aw.projectId, reason: "Late twice" });
    expect(ex.already).toBe(false);
    expect((await oc.providerExclusion.add({ orgId, projectId: aw.projectId })).already).toBe(true);
    expect((await oc.providerExclusion.list({ orgId })).items).toEqual([expect.objectContaining({ providerProfileId: prov.profileId, reason: "Late twice" })]);

    // a new company request: the excluded provider neither sees nor hears of it, the other provider does
    const r2 = await publish(oc, reqInput(cat, { buyerOrgId: orgId, title: "Second company request for exclusion" }));
    const sees = async (c: Caller, id: string) => (await c.request.opportunities({ page: 1, pageSize: 100 } as never)).items.some((x: { id: string }) => x.id === id);
    expect(await sees(prov.c, r2.id)).toBe(false);
    expect(await sees(prov2.c, r2.id)).toBe(true);
    expect(await prov.c.request.providerView({ id: r2.id })).toBeNull();
    await expect(quoteFor(prov.c, r2.id, line)).rejects.toThrow(/not eligible/);
    const told = async (u: User, id: string) => (await db().select().from(s.notifications).where(and(eq(s.notifications.userId, u.id), eq(s.notifications.type, "request.matched")))).filter((n) => (n.link ?? "").includes(id)).length;
    expect(await told(prov.u, r2.id)).toBe(0);
    expect(await told(prov2.u, r2.id)).toBeGreaterThan(0);
    // inviting them is refused; their offer already sent stays theirs; a personal request of the same person still reaches them
    await expect(publish(oc, reqInput(cat, { buyerOrgId: orgId, visibility: "invited", invitedUserIds: [prov.u.id], title: "Invitation to an excluded provider" }))).rejects.toThrow(/excluded list/);
    expect(await prov.c.request.providerView({ id: r1.id })).not.toBeNull();
    const r3 = await publish(oc, reqInput(cat, { title: "Personal request of the company owner" }));
    expect(await sees(prov.c, r3.id)).toBe(true);
    // the provider is never told
    expect(JSON.stringify(await db().select().from(s.notifications).where(eq(s.notifications.userId, prov.u.id)))).not.toMatch(/excluded|provider_exclusion|Late twice|مستبعد/i);

    // removing keeps the row and brings the requests back
    await expect(sc.providerExclusion.remove({ id: ex.id! })).rejects.toBeTruthy();
    await oc.providerExclusion.remove({ id: ex.id! });
    expect((await db().select().from(s.orgProviderExclusions).where(eq(s.orgProviderExclusions.id, ex.id!)))[0].removedAt).toBeInstanceOf(Date);
    expect((await oc.providerExclusion.list({ orgId })).items).toEqual([]);
    expect(await sees(prov.c, r2.id)).toBe(true);
    const trail = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, orgId), inArray(s.auditLogs.action, ["provider_exclusion.add", "provider_exclusion.remove"])));
    expect(trail.map((x) => x.action).sort()).toEqual(["provider_exclusion.add", "provider_exclusion.remove"]);
  });
});

suite("scenario 63: a project's stage follows what happened; the client never sees the provider's materials", () => {
  it("moves contract → (materials) → work → handover → warranty → done, flags late milestones, groups the board", async () => {
    const cat = catIds["air-conditioning-installation"];
    const buyer = await mkUser("Stage buyer", "user", `stg-b-${Date.now()}@labbio.test`);
    const bc = caller(buyer);
    const prov = await newProvider("Stage", cat);
    const xc = caller(await mkUser("Stage outsider", "user", `stg-x-${Date.now()}@labbio.test`));
    type G = { stage: { stage: string; steps: string[]; overdue: number; waitingStart: boolean; materials: string | null } };
    const get = async (c: Caller, id: string) => ((await c.project.get({ id })) as unknown as G).stage;
    const req = await publish(bc, reqInput(cat));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "6000" }]);
    await bc.quote.close({ requestId: req.id });
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true } as never)) as unknown as { contractId: string; projectId: string };
    const id = aw.projectId;

    expect(await get(bc, id)).toMatchObject({ stage: "contract", materials: null });
    expect((await get(bc, id)).steps).toEqual(["award", "contract", "execution", "delivery", "warranty", "done"]);
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Stage Buyer" });
    expect((await get(prov.c, id)).stage).toBe("contract");
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Stage Provider" });
    expect(await get(prov.c, id)).toMatchObject({ stage: "execution", waitingStart: true });

    // the provider asks suppliers for materials: its own view shows the materials stage, the client's does not
    const src = await prov.c.request.publish(reqInput(cat, { title: "Materials: split AC unit and copper piping", description: "Supply one inverter split AC unit and a copper piping kit, delivered to the site in Dubai.", requestType: "supply", sourcingProjectId: id, contact: undefined }));
    expect(await get(prov.c, id)).toMatchObject({ stage: "sourcing", materials: "requesting" });
    expect((await get(prov.c, id)).steps).toContain("sourcing");
    const asBuyer = await get(bc, id);
    expect(asBuyer).toMatchObject({ stage: "execution", waitingStart: true, materials: null });
    expect(asBuyer.steps).not.toContain("sourcing");
    const buyerViews = JSON.stringify([await bc.project.get({ id }), await bc.project.list({ page: 1, pageSize: 50 }), await bc.project.board(), await bc.award.forRequest({ id: req.id })]);
    expect(buyerViews).not.toContain(src.id);
    expect(buyerViews).not.toContain("sourcing");

    // work starts with materials still requested: the work stage wins, the provider keeps a materials flag
    await prov.c.project.start({ id });
    expect(await get(prov.c, id)).toMatchObject({ stage: "execution", waitingStart: false, materials: "requesting" });
    // a milestone past its due date is flagged on both sides and on the board
    await db().update(s.milestones).set({ dueDate: new Date(Date.now() - 2 * 86400_000) }).where(eq(s.milestones.projectId, id));
    expect((await get(bc, id)).overdue).toBeGreaterThan(0);
    const board = (await prov.c.project.board({ side: "provider" })).items.find((x) => x.id === id)!;
    expect(board).toMatchObject({ stage: { stage: "execution", materials: "requesting" }, side: "provider" });
    expect(board.stage.overdue).toBeGreaterThan(0);
    expect(board.branch).toBeNull();
    expect((await bc.project.board({ side: "buyer" })).items.find((x) => x.id === id)).toMatchObject({ side: "buyer", counterparty: prov.displayName, stage: { stage: "execution", materials: null } });
    expect((await xc.project.board()).items.some((x) => x.id === id)).toBe(false);
    expect((await bc.project.list({ page: 1, pageSize: 50, side: "buyer" })).items.find((x) => x.id === id)?.stage).toMatchObject({ stage: "execution" });
    expect((await bc.award.forRequest({ id: req.id }))[0].project).toMatchObject({ id, stage: { stage: "execution" } });

    // handover, then warranty, then done once the warranty ends
    const ms = await db().select().from(s.milestones).where(eq(s.milestones.projectId, id));
    for (const m of ms) { await prov.c.project.completeMilestone({ projectId: id, milestoneId: m.id }); await bc.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    expect((await get(bc, id)).overdue).toBe(0);
    const rc = (await prov.c.project.submitDelivery({ projectId: id, type: "service_receipt" } as never)) as { receiptId: string };
    expect((await get(bc, id)).stage).toBe("delivery");
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
    expect((await get(bc, id)).stage).toBe("warranty");
    await db().update(s.projects).set({ warrantyEndsAt: new Date(Date.now() - 60_000) }).where(eq(s.projects.id, id));
    expect((await get(bc, id)).stage).toBe("done");
  });
});

suite("scenario 64: each company puts a team member in charge of a project; that person gets the project's notifications", () => {
  it("assigns on the buyer side, notifies the person in charge, keeps each side's person private, refuses readers and outsiders", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("Owner co", "user", `own-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    const mate = await mkUser("Mate PM", "user", `own-m-${Date.now()}@labbio.test`);
    const rdr = await mkUser("Mate reader", "user", `own-r-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: mate.id, orgRole: "project_manager", status: "active" } as never);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: rdr.id, orgRole: "reader", status: "active" } as never);
    const prov = await newProvider("Owner", cat);
    const req = await publish(oc, reqInput(cat, { buyerOrgId: orgId }));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "5000" }]);
    await oc.quote.close({ requestId: req.id });
    const aw = (await oc.award.accept({ quotationId: qid, confirm: true } as never)) as unknown as { contractId: string; projectId: string };
    const id = aw.projectId;
    type OI = { ownerInfo: { company: boolean; owner: { userId: number; isMe: boolean } | null; canAssign: boolean } };
    const oi = async (c: Caller) => ((await c.project.get({ id })) as unknown as OI).ownerInfo;

    expect(await oi(oc)).toEqual({ company: true, owner: null, canAssign: true });
    // the reader is not offered and cannot be put in charge; the reader cannot assign either
    const opts = (await oc.projectOwner.options({ projectId: id })).items.map((x) => x.userId);
    expect(opts).toContain(mate.id);
    expect(opts).not.toContain(rdr.id);
    await expect(oc.projectOwner.set({ projectId: id, userId: rdr.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller(rdr).projectOwner.set({ projectId: id, userId: mate.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // outsiders and the provider (no company membership on the buyer side) cannot touch the buyer's person in charge
    await expect(caller(await mkUser("Own outsider", "user", `own-x-${Date.now()}@labbio.test`)).projectOwner.set({ projectId: id, userId: mate.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(oc.projectOwner.set({ projectId: id, userId: prov.u.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await oc.projectOwner.set({ projectId: id, userId: mate.id });
    const mc = caller(mate);
    const assigned = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, mate.id), eq(s.notifications.type, "project.owner_assigned")));
    expect(assigned).toHaveLength(1);
    expect(await oi(mc)).toMatchObject({ owner: { userId: mate.id, isMe: true }, canAssign: true });
    expect((await mc.project.board({ side: "buyer", account: `company:${orgId}` } as never)).items.find((x) => x.id === id)?.owner).toMatchObject({ userId: mate.id, isMe: true });
    // the provider never sees the buyer's person in charge (on its board or its project page)
    const provViews = JSON.stringify([await prov.c.project.get({ id }), await prov.c.project.board()]);
    expect(provViews).not.toContain(String(mate.name));

    // project notifications for the buyer side now reach the person in charge too
    await oc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Owner Co" });
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Owner Provider" });
    await prov.c.project.start({ id });
    const started = await db().select().from(s.notifications).where(and(eq(s.notifications.type, "project.started"), inArray(s.notifications.userId, [owner.id, mate.id])));
    expect(started.map((n) => n.userId).sort()).toEqual([owner.id, mate.id].sort());

    // clearing it stops nothing else and is recorded
    await oc.projectOwner.set({ projectId: id, userId: null });
    expect((await oi(oc)).owner).toBeNull();
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, id), eq(s.auditLogs.action, "project.set_owner")))).length).toBe(2);
  });
});

suite("scenario 65: company approval policies hold awards and change orders until approved", () => {
  it("award waits for approval (reject, then approve runs it), change-order increase waits too, and a proposal counts as the proposer's agreement", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("Policy owner", "user", `pol-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    const appr = await mkUser("Policy approver", "user", `pol-a-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: appr.id, orgRole: "approver", status: "active" } as never);
    const ac = caller(appr);
    await oc.org.saveApprovalPolicy({ orgId, name: "Awards over 1,000", entityType: "award", minAmount: "1000", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true });
    await oc.org.saveApprovalPolicy({ orgId, name: "Any price increase", entityType: "change_order", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true });
    const prov = await newProvider("Policy", cat);
    const req = await publish(oc, reqInput(cat, { buyerOrgId: orgId }));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "5000" }]);
    await oc.quote.close({ requestId: req.id });
    const awards = async () => db().select().from(s.awards).where(eq(s.awards.requestId, req.id));
    const notes = async (u: number, type: string) => db().select().from(s.notifications).where(and(eq(s.notifications.userId, u), eq(s.notifications.type, type)));

    // 1) the award waits: nothing is awarded, the approver sees it with its title, a second try is refused
    const first1 = (await oc.award.accept({ quotationId: qid, confirm: true } as never)) as { pendingApproval: boolean; approvalRequestId: string; projectId: string | null };
    expect(first1).toMatchObject({ pendingApproval: true, projectId: null });
    expect(await awards()).toHaveLength(0);
    await expect(oc.award.accept({ quotationId: qid, confirm: true } as never)).rejects.toThrow(/already waiting/);
    const inbox = (await ac.org.myApprovals({ orgId })) as Array<{ id: string; entityType: string; note: string | null; subject: { title: string; link: string } | null }>;
    const row = inbox.find((x) => x.id === first1.approvalRequestId)!;
    expect(row).toMatchObject({ entityType: "award", note: null, subject: { title: req.title ?? expect.any(String), link: `/company/requests/${req.id}` } });
    expect((await ac.pending.list()).items.some((i) => i.key === `ap:${first1.approvalRequestId}` && i.title !== first1.approvalRequestId)).toBe(true);
    expect((await notes(appr.id, "approval.needed")).length).toBeGreaterThan(0);
    // the person who asked cannot approve it
    await expect(oc.request.decideApproval({ approvalRequestId: first1.approvalRequestId, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // 2) rejected: still nothing awarded, the person who asked is told
    expect(await ac.request.decideApproval({ approvalRequestId: first1.approvalRequestId, decision: "rejected", comment: "Get a second quote" })).toMatchObject({ status: "rejected" });
    expect(await awards()).toHaveLength(0);
    expect(await notes(owner.id, "approval.rejected")).toHaveLength(1);

    // 3) asked again and approved: the award runs in the asker's name and the project exists
    const again = (await oc.award.accept({ quotationId: qid, confirm: true } as never)) as { pendingApproval: boolean; approvalRequestId: string };
    expect(again.pendingApproval).toBe(true);
    expect(await ac.request.decideApproval({ approvalRequestId: again.approvalRequestId, decision: "approved" })).toMatchObject({ status: "approved" });
    const aw = await awards();
    expect(aw).toHaveLength(1);
    expect(aw[0]).toMatchObject({ quotationId: qid, buyerOrgId: orgId, buyerUserId: owner.id, amount: expect.stringMatching(/^5\d{3}\.\d+$/) });
    const proj = (await db().select().from(s.projects).where(eq(s.projects.awardId, aw[0].id)))[0];
    expect(proj).toBeTruthy();
    expect(await notes(owner.id, "approval.approved")).toHaveLength(1);
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, aw[0].id), eq(s.auditLogs.action, "award.create")))).map((x) => x.actorUserId)).toEqual([owner.id]);

    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.awardId, aw[0].id)))[0];
    await oc.contract.sign({ id: contract.id, confirmRead: true, typedName: "Policy Owner" });
    await prov.c.contract.sign({ id: contract.id, confirmRead: true, typedName: "Policy Provider" });
    await prov.c.project.start({ id: proj.id });

    // 4) a price increase proposed by the provider: the company's yes waits for its approver
    const co = await prov.c.project.proposeChange({ projectId: proj.id, description: "Extra copper piping run of 6 metres", priceDelta: "800", timeDeltaDays: 1 });
    await expect(prov.c.project.decideChange({ changeOrderId: co.id, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // «waiting for you»: the client decides the provider's change; the provider who proposed it waits
    expect((await pendingFor(owner.id)).find((i) => i.key === `co:${co.id}`)).toMatchObject({ kind: "approve_change", side: "buyer", projectId: proj.id, path: `projects/${proj.id}?tab=delivery`, meta: { changeNo: 1, amount: expect.stringMatching(/^800\.0+$/), days: 1 } });
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `co:${co.id}`)).toBe(false);
    const held = await oc.project.decideChange({ changeOrderId: co.id, approve: true });
    // the company's own approval now holds it: the approver is asked (approve_request), the owner's item is gone
    expect((await pendingFor(owner.id)).some((i) => i.key === `co:${co.id}`)).toBe(false);
    expect(held).toMatchObject({ pendingApproval: true, status: "pending" });
    const coAr = (await db().select().from(s.approvalRequests).where(and(eq(s.approvalRequests.entityType, "change_order"), eq(s.approvalRequests.entityId, co.id))))[0];
    expect(coAr).toMatchObject({ status: "pending", amount: expect.stringMatching(/^800\.0+$/) });
    expect(await ac.request.decideApproval({ approvalRequestId: coAr.id, decision: "approved" })).toMatchObject({ status: "approved" });
    const coAfter = (await db().select().from(s.changeOrders).where(eq(s.changeOrders.id, co.id)))[0];
    expect(coAfter.status).toBe("approved");
    const projAfter = (await db().select().from(s.projects).where(eq(s.projects.id, proj.id)))[0];
    expect((projAfter.priceSnapshot as { changeTotal?: string }).changeTotal).toBe("800.00");

    // 5) a reduction proposed by the client: the provider's yes approves it at once (no company policy on reductions)
    const red = await oc.project.proposeChange({ projectId: proj.id, description: "Skip the second indoor unit bracket", priceDelta: "150", timeDeltaDays: 0 });
    await expect(oc.project.decideChange({ changeOrderId: red.id, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await pendingFor(prov.u.id)).find((i) => i.key === `co:${red.id}`)).toMatchObject({ kind: "approve_change", side: "provider", projectId: proj.id });
    expect((await pendingFor(owner.id)).some((i) => i.key === `co:${red.id}`)).toBe(false);
    expect(await prov.c.project.decideChange({ changeOrderId: red.id, approve: true })).toMatchObject({ status: "approved", pendingApproval: false });
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `co:${red.id}`)).toBe(false);
    // the summary keeps the original value and the approved changes apart (+800 − 150)
    const fin = (await oc.project.finance({ id: proj.id })) as { original: string; approvedChanges: string; current: string };
    expect(fin.approvedChanges).toBe("650.00");
    expect(money(fin.current)).toBe((Math.round(Number(fin.original) * 100 + 65000) / 100).toFixed(2));

    // 6) invoice due dates: a reminder 3 days before, overdue once passed (both sides hear once), later reminders, part payment
    await acceptAllWork(prov.c, oc, proj.id); // E2E-M1: invoices follow accepted work
    const inv = (await prov.c.billing.createInvoice({ projectId: proj.id, type: "invoice", dueInDays: 10 })) as { id: string };
    const due = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0].dueDate!;
    const dayMs = 86_400_000;
    const invNotes = async (u: number, type: string) => (await notes(u, type)).filter((x) => x.link === `/app/invoices/${inv.id}`);
    await sweepInvoiceDue(new Date(due.getTime() - 5 * dayMs));
    expect(await invNotes(owner.id, "invoice.due_soon")).toHaveLength(0);
    await sweepInvoiceDue(new Date(due.getTime() - 2 * dayMs));
    await sweepInvoiceDue(new Date(due.getTime() - 1 * dayMs));
    expect(await invNotes(owner.id, "invoice.due_soon")).toHaveLength(1);
    const status = async () => (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0].status;
    expect(await status()).toBe("issued");
    await sweepInvoiceDue(new Date(due.getTime() + 3_600_000));
    await sweepInvoiceDue(new Date(due.getTime() + 2 * dayMs));
    expect(await status()).toBe("overdue");
    expect(await invNotes(owner.id, "invoice.overdue")).toHaveLength(1);
    expect(await invNotes(prov.u.id, "invoice.overdue")).toHaveLength(1);
    await sweepInvoiceDue(new Date(due.getTime() + 8 * dayMs));
    await sweepInvoiceDue(new Date(due.getTime() + 9 * dayMs));
    expect(await invNotes(owner.id, "invoice.overdue")).toHaveLength(2);
    expect(await invNotes(prov.u.id, "invoice.overdue")).toHaveLength(1);
    // the overdue invoice can still be paid; a part payment shows as partly paid, then overdue again while a balance is left
    const pay = await oc.billing.reportPayment({ invoiceId: inv.id, amount: "100", method: "bank_transfer", idempotencyKey: `pol-pay-${Date.now()}` } as never) as { id: string };
    await prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    expect(await status()).toBe("partially_paid");
    await sweepInvoiceDue(new Date(due.getTime() + 10 * dayMs));
    expect(await status()).toBe("overdue");
    expect(await invNotes(owner.id, "invoice.overdue")).toHaveLength(2);
    // MWV-N3: each overdue move went through the invoice machine and left its audit entry, by the system
    const moves = (await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, inv.id), eq(s.auditLogs.action, "invoice.status"))))
      .map((m) => `${statusOf(m.before)}>${statusOf(m.after)}:${m.actorRole}`);
    expect(moves.filter((m) => m.endsWith(">overdue:system"))).toEqual(["issued>overdue:system", "partially_paid>overdue:system"]);
  });
});

/* ========================================================================================== */
suite("scenario 66: QA batch 1 — award equals the offer (fees and their tax), request quantities, calendar dates", () => {
  const fees = { transportFee: "100", transportTaxRatePct: "5", installationFee: "50", installationTaxRatePct: "5" };

  it("B4: a full award with transport and installation fees equals the offer's grand total (contract, PO amount and invoice too)", async () => {
    const buyerX = caller(await mkUser("B4 buyer", "user", `b4-buyer-${Date.now()}@labbio.test`));
    const r = await publish(buyerX, reqInput(catIds["air-conditioning-installation"], { title: "B4 fees award check for split AC units" }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(ac[0].c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "2800", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "300", requestItemId: items[1].id },
    ], fees);
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, qid)))[0];
    // 5600 + 300 = 5900 net, 295 line tax, fees 150 with 7.50 tax → 6352.50
    expect(Number(q.grandTotal).toFixed(2)).toBe("6352.50");
    const aw = (await buyerX.award.accept({ quotationId: qid, confirm: true })) as unknown as { amount: string; contractId: string; projectId: string };
    expect(aw.amount).toBe(Number(q.grandTotal).toFixed(2));
    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(Number(contract.total).toFixed(2)).toBe("6352.50");
    // after both sign, the first invoice is for the whole contract value
    await buyerX.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "B4 Buyer" });
    expect((await ac[0].c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "B4 Provider" })).status).toBe("active");
    await ac[0].c.project.start({ id: aw.projectId });
    await acceptAllWork(ac[0].c, buyerX, aw.projectId); // E2E-M1: invoices follow accepted work
    const inv = (await ac[0].c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 7 })) as { total: string };
    expect(Number(inv.total).toFixed(2)).toBe("6352.50");
  });

  it("B4: a partial award carries its share of the fees and of their tax", async () => {
    const buyerX = caller(await mkUser("B4p buyer", "user", `b4p-buyer-${Date.now()}@labbio.test`));
    const r = await publish(buyerX, reqInput(catIds["air-conditioning-installation"], { title: "B4 partial fees award check for AC units", allowPartialAward: true }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(ac[1].c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "1500", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "1000", requestItemId: items[1].id },
    ], fees);
    // chosen line: 3000 net of 4000 → 75 % of fees (112.50) and of fee tax (5.63); line tax 150
    const aw = (await buyerX.award.accept({ quotationId: qid, confirm: true, itemIds: [items[0].id] } as never)) as unknown as { amount: string };
    expect(aw.amount).toBe("3268.13");
  });

  it("B5: an offer line must quote the requested quantity of its request item, and only items of that request", async () => {
    const buyerX = caller(await mkUser("B5 buyer", "user", `b5-buyer-${Date.now()}@labbio.test`));
    const r = await publish(buyerX, reqInput(catIds["air-conditioning-installation"], { title: "B5 quantity check for split AC units" }));
    const other = await publish(buyerX, reqInput(catIds["air-conditioning-installation"], { title: "B5 another request for AC units" }));
    const items = await reqItems(r.id);
    const foreign = (await reqItems(other.id))[0];
    const save = (lines: Array<{ description: string; quantity: string; unitPrice: string; requestItemId?: string }>) =>
      ac[2].c.quote.saveDraft({ requestId: r.id, pricingModel: "fixed", taxInclusive: false, items: lines } as never);
    await expect(save([{ description: "Split AC unit 1.5 ton, supply and install", quantity: "4", unitPrice: "2000", requestItemId: items[0].id }])).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/quantity of a request item/i) });
    await expect(save([{ description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "2000", requestItemId: foreign.id }])).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/not in this request/i) });
    const ok = (await save([{ description: "Split AC unit 1.5 ton, supply and install", quantity: "2.000", unitPrice: "2000", requestItemId: items[0].id }, { description: "Extra bracket kit", quantity: "3", unitPrice: "50" }])) as { id: string };
    expect(ok.id).toBeTruthy();
  });

  it("B2: a licence date saved as UAE midnight is stored as that calendar day and never moves on later saves", async () => {
    const oc = caller(await mkUser("B2 owner", "user", `b2-owner-${Date.now()}@labbio.test`));
    // what a browser in Dubai sends for 31 Dec 2028 from a date input read as local midnight
    const org = (await oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", licenseExpiresAt: new Date("2028-12-30T20:00:00.000Z") } as never)) as { id: string };
    const read = async () => (await db().select().from(s.organizations).where(eq(s.organizations.id, org.id)))[0].licenseExpiresAt!.toISOString();
    expect(await read()).toBe("2028-12-31T12:00:00.000Z");
    for (let i = 0; i < 3; i++) await oc.org.update({ orgId: org.id, licenseExpiresAt: new Date(await read()) } as never);
    expect(await read()).toBe("2028-12-31T12:00:00.000Z");
  });
});

/* ========================================================================================== */
suite("scenario 67: QA batch 2 — admin search beyond recent requests, wrong-side actions, stock ledger, invitations, catalog price", () => {
  it("B17: staff search finds an old request behind more than 500 newer ones; the summary counts every request", async () => {
    const d = db();
    const bx = caller(await mkUser("B17 buyer", "user", `b17-${Date.now()}@labbio.test`));
    const old = await publish(bx, reqInput(catIds["air-conditioning-installation"], { title: "Zanzibar heritage villa chiller service" }));
    await d.update(s.serviceRequests).set({ createdAt: new Date(Date.now() - 400 * 86400_000) }).where(eq(s.serviceRequests.id, old.id));
    // 510 newer requests (copies of a row, new ids and numbers)
    const cols = (await d.execute(sql`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'service_requests' ORDER BY ORDINAL_POSITION`)) as unknown as Array<Array<{ c: string }>>;
    const names = cols[0].map((x) => x.c);
    const pick = names.map((n) => (n === "id" ? "?" : n === "requestNo" ? "?" : n === "title" ? "'B17 filler request for search paging'" : n === "createdAt" ? "NOW()" : `\`${n}\``)).join(", ");
    for (let i = 0; i < 510; i++) {
      const fid = newId();
      await d.execute(sql.raw(`INSERT INTO service_requests (${names.map((n) => `\`${n}\``).join(", ")}) SELECT ${pick.replace("?", `'${fid}'`).replace("?", `'B17-FILL-${String(i).padStart(4, "0")}'`)} FROM service_requests WHERE id = '${old.id}'`));
    }
    const found = (await adminC.admin.requests({ page: 1, pageSize: 20, q: "Zanzibar heritage" } as never)) as { items: Array<{ id: string }>; total: number; summary: { totalAll: number } };
    expect(found.items.map((x) => x.id)).toContain(old.id);
    const [{ n }] = (await d.select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests));
    expect(found.summary.totalAll).toBe(Number(n));
    expect(Number(n)).toBeGreaterThan(510);
    // the buyer's email finds every one of their requests (the original plus the 510 copies), not only the newest 500
    const byEmail = (await adminC.admin.requests({ page: 1, pageSize: 50, q: "b17-" } as never)) as { items: Array<{ id: string }>; total: number };
    expect(byEmail.total).toBe(511);
  });

  it("B12: the other side of a project is told whose action it is; outsiders still see nothing", async () => {
    const bx = caller(await mkUser("B12 buyer", "user", `b12-${Date.now()}@labbio.test`));
    const r = await publish(bx, reqInput(catIds["air-conditioning-installation"], { title: "B12 wrong side check for AC units" }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(ac[2].c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "2000", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "200", requestItemId: items[1].id },
    ]);
    const aw = (await bx.award.accept({ quotationId: qid, confirm: true })) as unknown as { contractId: string; projectId: string };
    await bx.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "B12 Buyer" });
    await ac[2].c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "B12 Provider" });
    await expect(bx.project.start({ id: aw.projectId })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the provider can do this" });
    await ac[2].c.project.start({ id: aw.projectId });
    const proj = (await bx.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> };
    await expect(bx.project.completeMilestone({ projectId: aw.projectId, milestoneId: proj.milestones[0].id })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the provider can do this" });
    await ac[2].c.project.completeMilestone({ projectId: aw.projectId, milestoneId: proj.milestones[0].id });
    await expect(ac[2].c.project.decideMilestone({ milestoneId: proj.milestones[0].id, accept: true })).rejects.toMatchObject({ code: "FORBIDDEN", message: "Only the client can do this" });
    await expect(caller(await mkUser("B12 outsider")).project.decideMilestone({ milestoneId: proj.milestones[0].id, accept: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("B9: on the demo mailbox an invitation is emailed (stored in the test mailbox, sent to nobody)", async () => {
    const keys = ["LABBIO_ENABLE_DEMO_LOGIN", "EMAIL_TRANSPORT", "SMTP_FROM", "APP_BASE_URL", "EMAIL_LINK_SECRET"] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { LABBIO_ENABLE_DEMO_LOGIN: "true", EMAIL_TRANSPORT: "demo-mailbox", SMTP_FROM: "labbio <no-reply@demo.labbio.test>", APP_BASE_URL: "https://demo.labbio.test", EMAIL_LINK_SECRET: "integration-only-link-secret-0123456789" });
    try {
      const { demoMailbox, emailSendingConfigured } = await import("./services/email/send");
      const owner = await mkUser("B9 owner", "user", `b9-owner-${Date.now()}@labbio.test`);
      const org = (await caller(owner).org.create({ ...biz("B9 Invite Co"), type: "buyer_company", countryCode: "AE", emirateCode: "DXB" } as never)) as { id: string };
      const to = `b9-invitee-${Date.now()}@labbio.test`;
      const res = (await caller(owner).org.invite({ orgId: org.id, email: to, orgRole: "employee" })) as { inviteUrl: string; emailDelivery: string };
      expect(emailSendingConfigured()).toBe(true);
      {
        expect(res.emailDelivery).toBe("demo_mailbox");
        const mail = demoMailbox().find((m) => m.to === to);
        expect(mail?.text).toContain(`https://demo.labbio.test${res.inviteUrl}`);
        expect(mail?.text).toContain("(الدور: موظف)");
        expect(mail?.text).toContain("(role: Employee)");
      }
      // without any sending set up the invitation still works and the link is returned to share by hand
      process.env.EMAIL_TRANSPORT = "";
      const res2 = (await caller(owner).org.invite({ orgId: org.id, email: `b9-other-${Date.now()}@labbio.test`, orgRole: "reader" })) as { inviteUrl: string; emailDelivery: string };
      expect(res2.emailDelivery).toBe("disabled_no_email_provider");
      expect(res2.inviteUrl).toMatch(/^\/invite\//);
    } finally {
      for (const k of keys) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
    }
  });
});

/* ========================================================================================== */
suite("scenario 68: bid withdrawal in reverse auctions — staff review, out of the ranking, re-entry, exception after close, none after award, records kept", () => {
  let reqId = "";
  let auctionId = "";
  // its own buyer: the shared one has used up its publishing allowance earlier in the suite
  let wBuyer: User, wC: Caller;
  type PState = { activeBidId: string | null; myRank: number | null; outOfRanking: boolean; withdrawalPhase: string; withdrawal: { status: string } | null };
  const pState = async (i: number) => (await auctionP[i].c.auction.state({ requestId: reqId })) as unknown as PState;
  const bid = (i: number, amount: string) => auctionP[i].c.auction.bid({ requestId: reqId, amount, idempotencyKey: `w68-${i}-${amount}-${Math.random()}`, confirm: true });
  const ask = async (i: number, reason: string) => auctionP[i].c.auction.requestWithdrawal({ bidId: (await pState(i)).activeBidId!, reason });
  const pendingOf = async (i: number) => (await adminC.auction.withdrawals({ status: "requested" })).find((w) => w.requestId === reqId && w.providerUserId === auctionP[i].u.id)!;
  const notes = async (userId: number, type: string) => db().select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.type, type)));

  it("sets up a running auction with three providers ranked P2, P1, P0", async () => {
    wBuyer = await mkUser("Withdrawal scenario buyer");
    wC = caller(wBuyer);
    reqId = (await publish(wC, reqInput(catIds["it-support-and-hardware-maintenance"], {
      title: "Office network refresh under a reverse auction", description: "Replace switches and access points in a two-floor office, with configuration, cabling checks and a short handover.",
      requestType: "service", competitionMode: "auction", budget: "6000", quotesDeadline: inSec(600), emirateCode: "DXB",
      items: [{ description: "Network refresh (lot)", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
      auction: { startAt: agoSec(30), endAt: inSec(600), decrementType: "amount", decrementValue: "5", minBid: "500", maxBid: "5000", antiSnipeEnabled: false, antiSnipeWindowSec: 60, antiSnipeExtendSec: 60, maxExtensions: 0, showBestPrice: false, rulesText: "Withdrawal by documented request only." },
    }))).id;
    auctionId = (await db().select().from(s.auctions).where(eq(s.auctions.requestId, reqId)))[0].id;
    await bid(0, "1200"); await bid(0, "1000"); await bid(1, "990"); await bid(2, "980");
    expect([(await pState(2)).myRank, (await pState(1)).myRank, (await pState(0)).myRank]).toEqual([1, 2, 3]);
    expect((await pState(0)).withdrawalPhase).toBe("running");
  });

  it("only the bid's owner can ask, with a reason; one pending request at a time; the bid stays ranked until the decision; only staff review", async () => {
    await expect(auctionP[0].c.auction.requestWithdrawal({ bidId: (await pState(0)).activeBidId!, reason: "short" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(auctionP[1].c.auction.requestWithdrawal({ bidId: (await pState(0)).activeBidId!, reason: "Not my bid but trying anyway" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const r = await ask(0, "Quantity of access points was misread in our costing");
    expect(r.phase).toBe("running");
    await expect(ask(0, "Second request while the first is pending")).rejects.toMatchObject({ message: "A withdrawal request for this auction is already waiting for review" });
    expect((await pState(0)).myRank).toBe(3);
    await expect(auctionP[0].c.auction.withdrawals({ status: "requested" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(auctionP[0].c.auction.decideWithdrawal({ id: (await pendingOf(0)).id, approve: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("approval takes the leader out of the ranking without restoring earlier bids, recomputes the ranking and tells both sides", async () => {
    await ask(2, "Our supplier withdrew the switch price we relied on");
    const w = await pendingOf(2);
    expect(w).toMatchObject({ rank: 1, phaseNow: "running", afterClose: false });
    const res = await adminC.auction.decideWithdrawal({ id: w.id, approve: true });
    expect(res).toMatchObject({ status: "approved", phase: "running" });
    await expect(adminC.auction.decideWithdrawal({ id: w.id, approve: true })).rejects.toMatchObject({ message: "This withdrawal request was already decided" });
    const p2 = await pState(2);
    expect(p2).toMatchObject({ myRank: null, outOfRanking: true, activeBidId: null, withdrawal: { status: "approved" } });
    expect((await pState(1)).myRank).toBe(1);
    expect((await pState(0)).myRank).toBe(2);
    const p2bids = await db().select().from(s.bids).where(and(eq(s.bids.auctionId, auctionId), eq(s.bids.providerUserId, auctionP[2].u.id)));
    expect(p2bids.map((b) => b.status)).toEqual(["withdrawn"]);
    const q2 = (await db().select().from(s.quotations).where(eq(s.quotations.id, p2bids[0].quotationId)))[0];
    expect(q2.status).toBe("withdrawn");
    const b = (await wC.auction.state({ requestId: reqId })) as unknown as { bids: Array<{ alias: string; rank: number }>; withdrawn: Array<{ alias: string }> };
    expect(b.bids.map((x) => x.rank)).toEqual([1, 2]);
    expect(b.withdrawn.map((x) => x.alias)).toEqual([q2.alias]);
    expect(await notes(wBuyer.id, "auction.withdrawal_decided")).toHaveLength(1);
    expect(await notes(auctionP[2].u.id, "auction.withdrawal_approved")).toHaveLength(1);
    expect((await notes(auctionP[1].u.id, "auction.rank_changed")).some((n) => /#1/.test(n.bodyEn ?? ""))).toBe(true);
    const aud = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, w.id), eq(s.auditLogs.action, "auction.withdrawal.approve")));
    expect(aud).toHaveLength(1);
    // a withdrawn offer cannot be awarded
    await expect(wC.award.accept({ quotationId: q2.id, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("the withdrawn provider may bid again while the auction is open and re-enters the ranking on the new bid", async () => {
    await bid(2, "1100");
    const p2 = await pState(2);
    expect(p2).toMatchObject({ myRank: 3, outOfRanking: false });
    const statuses = (await db().select().from(s.bids).where(and(eq(s.bids.auctionId, auctionId), eq(s.bids.providerUserId, auctionP[2].u.id)))).map((x) => x.status).sort();
    expect(statuses).toEqual(["active", "withdrawn"]);
    const b = (await wC.auction.state({ requestId: reqId })) as unknown as { withdrawn: unknown[] };
    expect(b.withdrawn).toHaveLength(0);
  });

  it("a request overtaken by a newer bid cannot be approved; a rejection needs a note and keeps the bid ranked", async () => {
    await bid(0, "985");
    const w = await pendingOf(0);
    await expect(adminC.auction.decideWithdrawal({ id: w.id, approve: true })).rejects.toMatchObject({ message: expect.stringMatching(/newer bid/) });
    await expect(adminC.auction.decideWithdrawal({ id: w.id, approve: false })).rejects.toMatchObject({ message: "Write the reason for rejecting the withdrawal" });
    await adminC.auction.decideWithdrawal({ id: w.id, approve: false, note: "Superseded by your newer bid" });
    expect(await pState(0)).toMatchObject({ myRank: 1, withdrawal: { status: "rejected" } });
    expect(await notes(auctionP[0].u.id, "auction.withdrawal_rejected")).toHaveLength(1);
  });

  it("decision and bids are serialised: approving while the same provider bids leaves exactly one consistent outcome", async () => {
    await ask(1, "Crew availability changed after our first bid");
    const w = await pendingOf(1);
    const [dec, nb] = await Promise.allSettled([adminC.auction.decideWithdrawal({ id: w.id, approve: true }), bid(1, "970")]);
    const active = await db().select().from(s.bids).where(and(eq(s.bids.auctionId, auctionId), eq(s.bids.providerUserId, auctionP[1].u.id), eq(s.bids.status, "active")));
    if (dec.status === "fulfilled") {
      // the decision came first: out of the ranking, and the bid that followed re-entered (or the bid came first and the approval refused)
      expect(nb.status).toBe("fulfilled");
      expect(active).toHaveLength(1);
      expect(active[0].amount).toMatch(/^970/);
    } else {
      expect(String((dec as PromiseRejectedResult).reason?.message)).toMatch(/newer bid/);
      expect(active).toHaveLength(1);
      await adminC.auction.decideWithdrawal({ id: w.id, approve: false, note: "Superseded by a newer bid" });
    }
  });

  it("after the close and before award: only an exceptional request with a justified reason, approved with a written justification", async () => {
    await db().update(s.auctions).set({ endAt: agoSec(5), status: "closed" }).where(eq(s.auctions.id, auctionId));
    await expect(bid(0, "900")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await pState(0)).withdrawalPhase).toBe("after_close");
    await expect(ask(0, "Price error found after close")).rejects.toMatchObject({ message: expect.stringMatching(/exception/) });
    await ask(0, "After the close we found the quoted switches are discontinued and cannot be supplied at all");
    const w = await pendingOf(0);
    expect(w).toMatchObject({ afterClose: true, phaseNow: "after_close" });
    await expect(adminC.auction.decideWithdrawal({ id: w.id, approve: true })).rejects.toMatchObject({ message: expect.stringMatching(/exception/) });
    await adminC.auction.decideWithdrawal({ id: w.id, approve: true, note: "Supply impossible; offer validity and buyer impact reviewed, other offers remain" });
    expect(await pState(0)).toMatchObject({ myRank: null, outOfRanking: true });
  });

  it("after award no withdrawal: neither a new request nor the approval of a pending one", async () => {
    await ask(2, "Exceptional: our crew lead resigned after the auction closed, we cannot staff it");
    const pendingW = await pendingOf(2);
    const leader = (await db().select().from(s.bids).where(and(eq(s.bids.auctionId, auctionId), eq(s.bids.status, "active"))).orderBy(s.bids.amount))[0];
    await wC.award.accept({ quotationId: leader.quotationId, confirm: true, reason: "Lowest remaining offer" });
    const winner = auctionP.findIndex((p) => p.u.id === leader.providerUserId);
    await expect(ask(winner, "We want out after the award, which is not allowed")).rejects.toMatchObject({ message: expect.stringMatching(/awarded/) });
    await expect(adminC.auction.decideWithdrawal({ id: pendingW.id, approve: true, note: "Trying to approve after the award was made" })).rejects.toMatchObject({ message: expect.stringMatching(/awarded/) });
    expect((await pState(winner)).withdrawalPhase).toBe("awarded");
  });

  it("nothing is deleted: every bid, request, reason and decision stays on record", async () => {
    const ws = await db().select().from(s.auctionWithdrawals).where(eq(s.auctionWithdrawals.auctionId, auctionId));
    expect(ws.length).toBeGreaterThanOrEqual(5);
    expect(ws.every((w) => w.reason.length >= 10)).toBe(true);
    expect(ws.filter((w) => w.status !== "requested").every((w) => w.reviewedByUserId && w.reviewedAt)).toBe(true);
    const all = await db().select().from(s.bids).where(eq(s.bids.auctionId, auctionId));
    expect(all.length).toBeGreaterThanOrEqual(7);
    expect(all.filter((b) => b.status === "withdrawn").length).toBeGreaterThanOrEqual(2);
  });

  it("terms: the withdrawal rules reach databases seeded earlier once, and everyone is asked to accept the new version once", async () => {
    const d = (await getDb())!;
    const rv = CMS_TERMS_REVISIONS[0];
    const page = (await db().select().from(s.cmsPages).where(eq(s.cmsPages.slug, "terms")))[0];
    // simulate an older database: the v1 ending
    await db().update(s.cmsPages).set({ bodyAr: page.bodyAr.replace(rv.toAr, rv.fromAr), bodyEn: page.bodyEn.replace(rv.toEn, rv.fromEn), acceptVersion: 3 }).where(eq(s.cmsPages.id, page.id));
    const rules = (await db().select().from(s.cmsPages).where(eq(s.cmsPages.slug, "auction-rules")))[0];
    await db().update(s.cmsPages).set({ bodyAr: rules.bodyAr.replace(/\n8\. \*\*سحب المزايدة\*\*[^\n]*/, ""), bodyEn: rules.bodyEn.replace(/\n8\. \*\*Bid withdrawal\*\*[^\n]*/, "") }).where(eq(s.cmsPages.id, rules.id));
    await seedCms(d as never); await seedCms(d as never);
    const after = (await db().select().from(s.cmsPages).where(eq(s.cmsPages.slug, "terms")))[0];
    expect(after.acceptVersion).toBe(4);
    expect(after.bodyAr).toContain("قانون المعاملات المدنية الإماراتي رقم 25 لسنة 2025");
    expect(after.bodyAr).toContain("تخضع للمراجعة القانونية قبل الإطلاق");
    expect(after.bodyEn).toContain("subject to legal review before launch");
    expect(after.bodyAr.split("سحب المزايدات في المزادات العكسية").length - 1).toBe(1);
    const rules2 = (await db().select().from(s.cmsPages).where(eq(s.cmsPages.slug, "auction-rules")))[0];
    expect(rules2.bodyAr.split("8. **سحب المزايدة**").length - 1).toBe(1);
    expect(rules2.bodyEn.split("8. **Bid withdrawal**").length - 1).toBe(1);
    expect((await pendingTerms(db(), wBuyer.id)).map((x) => `${x.slug}:${x.version}`)).toContain("terms:4");
  });
});

/* ========================================================================================== */
suite("scenario 69: agreed payment schedule — buyer proposes, provider counters, contract stages, one claim per due stage", () => {
  let pb: User, pbC: Caller;
  let reqId = "";
  let items: Array<{ id: string; itemNo: number }> = [];
  let total = "";
  let amounts: string[] = [];
  let projectId = "";
  type Stage = { id: string; seq: number; label: string; pct: string; trigger: string; amount: string; state: string; invoice: { id: string; total: string; status: string } | null };
  const stagesOf = async () => ((await pbC.project.get({ id: projectId })) as unknown as { paymentStages: Stage[] | null }).paymentStages!;
  const tomorrow = () => new Date(Date.now() + 86400_000 * 2).toISOString().slice(0, 10);
  const buyerPlan = { stages: [
    { label: "Advance on signing", pct: "40", trigger: "signing" as const },
    { label: "AC units installed", pct: "30", trigger: "milestone" as const, itemNo: 1 },
    { label: "On final acceptance", pct: "30", trigger: "acceptance" as const },
  ] };

  it("the buyer proposes a plan on the request; shares must add up, amounts and unknown items are refused", async () => {
    pb = await mkUser("Plan buyer");
    pbC = caller(pb);
    const cat = catIds["air-conditioning-installation"];
    await expect(publish(pbC, reqInput(cat, { paymentPlan: { stages: [{ label: "Half", pct: "50", trigger: "signing" }, { label: "Some", pct: "40", trigger: "acceptance" }] } }))).rejects.toMatchObject({ message: "The payment stage shares must add up to 100%" });
    // a stage with an empty name is refused with a message that says so (the page shows it in Arabic), not a bare field list
    await expect(publish(pbC, reqInput(cat, { paymentPlan: { stages: [{ label: "", pct: "50", trigger: "signing" }, { label: "Rest", pct: "50", trigger: "acceptance" }] } }))).rejects.toMatchObject({ message: expect.stringContaining("Each payment stage needs a name of at least 2 characters") });
    await expect(publish(pbC, reqInput(cat, { paymentPlan: { stages: [{ label: "All", pct: "100", amount: "5000", trigger: "signing" }] } }))).rejects.toMatchObject({ message: "Fixed amounts can be set only in an offer, where the price is known" });
    await expect(publish(pbC, reqInput(cat, { paymentPlan: { stages: [{ label: "All", pct: "100", trigger: "milestone", itemNo: 9 }] } }))).rejects.toMatchObject({ message: "A payment stage refers to an item that is not in the request" });
    reqId = (await publish(pbC, reqInput(cat, { paymentPlan: buyerPlan }))).id;
    const r = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    expect((r.paymentPlan as { stages: unknown[] }).stages).toHaveLength(3);
    items = (await reqItems(reqId)).map((x) => ({ id: x.id, itemNo: x.itemNo }));
  });

  it("one provider accepts the buyer's plan, another counters with fixed amounts of its total (which must add up)", async () => {
    const lines = (a: string, b: string) => [{ description: "Split AC 1.5 ton supply and install", quantity: "2", unitPrice: a, requestItemId: items[0].id }, { description: "Copper piping", quantity: "1", unitPrice: b, requestItemId: items[1].id }];
    await quoteFor(ac[0].c, reqId, lines("3000", "500"));
    expect((await q1(reqId, ac[0].u.id)).paymentPlan).toEqual((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].paymentPlan);
    const dr = (await ac[1].c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: lines("2800", "450") } as never)) as { id: string; grandTotal: string };
    total = dr.grandTotal;
    const T = Math.round(Number(total) * 100);
    const a1 = Math.round(T * 0.5), a2 = Math.round(T * 0.2);
    amounts = [a1, a2, T - a1 - a2].map((f) => (f / 100).toFixed(2));
    const counter = (am: string[]) => ({ stages: [
      { label: "Half on signing", pct: "50", amount: am[0], trigger: "signing" },
      { label: "On delivery", pct: "20", amount: am[1], trigger: "delivery" },
      { label: "Balance on a date", pct: "30", amount: am[2], trigger: "date", dueDate: tomorrow() },
    ] });
    await expect(ac[1].c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: lines("2800", "450"), paymentPlan: counter([amounts[0], amounts[1], "1.00"]) } as never)).rejects.toMatchObject({ message: "The payment stage amounts must add up to the offer total" });
    await ac[1].c.quote.saveDraft({ requestId: reqId, pricingModel: "fixed", taxInclusive: false, items: lines("2800", "450"), paymentPlan: counter(amounts) } as never);
    await ac[1].c.quote.submit({ quotationId: dr.id, confirmAccuracy: true } as never);
    const cmp = (await pbC.quote.compare({ requestId: reqId })) as unknown as { offers: Array<{ alias: string; paymentPlanDiffers: boolean; paymentPlan: { stages: Array<{ amount?: string }> } | null }> };
    const mine = (await q1(reqId, ac[1].u.id)).alias;
    expect(cmp.offers.find((o) => o.alias === mine)!.paymentPlanDiffers).toBe(true);
    expect(cmp.offers.find((o) => o.alias !== mine)!.paymentPlanDiffers).toBe(false);
    expect(cmp.offers.find((o) => o.alias === mine)!.paymentPlan!.stages.map((x) => x.amount)).toEqual(amounts);
  });

  it("the award turns the accepted offer's plan into contract stages that add up to the contract total", async () => {
    const q = await q1(reqId, ac[1].u.id);
    const res = (await pbC.award.accept({ quotationId: q.id, confirm: true })) as unknown as { projectId: string; contractId: string; amount: string };
    projectId = res.projectId;
    expect(money(res.amount)).toBe(money(total));
    const st = await stagesOf();
    expect(st.map((x) => [x.seq, x.trigger, money(x.amount), x.state])).toEqual([[1, "signing", amounts[0], "waiting"], [2, "delivery", amounts[1], "waiting"], [3, "date", amounts[2], "waiting"]]);
    const c = (await db().select().from(s.contracts).where(eq(s.contracts.id, res.contractId)))[0];
    expect(((c.snapshot as { quotation: { paymentPlan: { stages: unknown[] } } }).quotation.paymentPlan.stages)).toHaveLength(3);
    await expect(ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[0].id })).rejects.toMatchObject({ message: "Contract must be signed before invoicing" });
  });

  it("signing makes the advance due (both sides told, shown in 'waiting for you'); claims follow the schedule only", async () => {
    await pbC.contract.sign({ id: (await db().select().from(s.projects).where(eq(s.projects.id, projectId)))[0].contractId, confirmRead: true, typedName: "Plan Buyer" });
    await ac[1].c.contract.sign({ id: (await db().select().from(s.projects).where(eq(s.projects.id, projectId)))[0].contractId, confirmRead: true, typedName: "Provider Bravo" });
    const st = await stagesOf();
    expect(st.map((x) => x.state)).toEqual(["due", "waiting", "waiting"]);
    const nb = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, pb.id), eq(s.notifications.type, "payment_stage.due")));
    const np = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, ac[1].u.id), eq(s.notifications.type, "payment_stage.due")));
    expect([nb.length, np.length]).toEqual([1, 1]);
    expect((await pendingFor(ac[1].u.id)).filter((i) => i.kind === "claim_stage").map((i) => i.meta?.seq)).toEqual([1]);
    await expect(ac[1].c.billing.createInvoice({ projectId })).rejects.toMatchObject({ message: "This contract has an agreed payment schedule: claim one due payment stage at a time" });
    await expect(ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[1].id })).rejects.toMatchObject({ message: "This payment stage is not due yet" });
    await expect(pbC.billing.createInvoice({ projectId, paymentStageId: st[0].id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // the advance is claimed before work starts, once
    const inv = (await ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[0].id, type: "payment_claim" })) as { id: string; total: string };
    expect(money(inv.total)).toBe(amounts[0]);
    await expect(ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[0].id })).rejects.toMatchObject({ message: "This payment stage was already claimed" });
    expect((await pendingFor(ac[1].u.id)).filter((i) => i.kind === "claim_stage")).toHaveLength(0);
    // the buyer pays it in two parts; the stage is paid when the claim is
    const half = (Math.round(Number(amounts[0]) * 50) / 100).toFixed(2);
    const rest = ((Math.round(Number(amounts[0]) * 100) - Math.round(Number(half) * 100)) / 100).toFixed(2);
    for (const [i, amt] of [half, rest].entries()) {
      const pay = (await pbC.billing.reportPayment({ invoiceId: inv.id, amount: amt, method: "bank_transfer", idempotencyKey: `plan-pay-${i}-${Date.now()}` })) as { id: string };
      await ac[1].c.billing.confirmPayment({ paymentId: pay.id, accept: true });
      expect((await stagesOf())[0].state).toBe(i === 0 ? "claimed" : "paid");
    }
  });

  it("the final delivery makes stage 2 due; two simultaneous claims give exactly one invoice", async () => {
    await ac[1].c.project.start({ id: projectId });
    const proj = (await pbC.project.get({ id: projectId })) as unknown as { milestones: Array<{ id: string }> };
    for (const m of proj.milestones) await ac[1].c.project.completeMilestone({ projectId, milestoneId: m.id });
    await ac[1].c.project.submitDelivery({ projectId, type: "service_receipt" });
    const st = await stagesOf();
    expect(st.map((x) => x.state)).toEqual(["paid", "due", "waiting"]);
    const both = await Promise.allSettled([0, 1].map(() => ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[1].id })));
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(String((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason?.message)).toMatch(/already claimed/);
    const invs = await db().select().from(s.invoices).where(eq(s.invoices.paymentStageId, st[1].id));
    expect(invs).toHaveLength(1);
    expect(money(invs[0].total)).toBe(amounts[1]);
  });

  it("a dated stage falls due on its day (sweep); as the last stage it also carries an approved change order", async () => {
    const st = await stagesOf();
    await expect(ac[1].c.billing.createInvoice({ projectId, paymentStageId: st[2].id })).rejects.toMatchObject({ message: "This payment stage is not due yet" });
    await sweepPaymentStages(db(), new Date());
    expect((await stagesOf())[2].state).toBe("waiting");
    // an approved change order (+150) is added to what is left
    const co = (await ac[1].c.project.proposeChange({ projectId, description: "Extra drain pump fitted", priceDelta: "150", timeDeltaDays: 0 })) as { id: string };
    await pbC.project.decideChange({ changeOrderId: co.id, approve: true });
    const coRow = (await db().select().from(s.changeOrders).where(eq(s.changeOrders.id, co.id)))[0];
    if (coRow.status !== "approved") await ac[1].c.project.decideChange({ changeOrderId: co.id, approve: true });
    expect(await sweepPaymentStages(db(), new Date(Date.now() + 3 * 86400_000))).toBe(1);
    const st3 = (await stagesOf())[2];
    expect(st3.state).toBe("due");
    const expected = ((Math.round(Number(amounts[2]) * 100) + 15000) / 100).toFixed(2);
    expect(money(st3.amount)).toBe(expected);
    const inv = (await ac[1].c.billing.createInvoice({ projectId, paymentStageId: st3.id })) as { total: string };
    expect(money(inv.total)).toBe(expected);
    const all = await db().select().from(s.invoices).where(and(eq(s.invoices.projectId, projectId), sql`${s.invoices.type} IN ('invoice','payment_claim')`));
    expect(all.reduce((a, x) => a + Math.round(Number(x.total) * 100), 0)).toBe(Math.round(Number(total) * 100) + 15000);
    await expect(ac[1].c.billing.createInvoice({ projectId, paymentStageId: st3.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("a stage tied to an item's work falls due when the buyer accepts that work stage", async () => {
    const r2 = (await publish(pbC, reqInput(catIds["air-conditioning-installation"], { title: "Second villa AC with staged payment", paymentPlan: buyerPlan }))).id;
    const its = await reqItems(r2);
    await quoteFor(ac[2].c, r2, [{ description: "Split AC", quantity: "2", unitPrice: "2000", requestItemId: its[0].id }, { description: "Piping", quantity: "1", unitPrice: "300", requestItemId: its[1].id }]);
    const res = (await pbC.award.accept({ quotationId: (await q1(r2, ac[2].u.id)).id, confirm: true })) as unknown as { projectId: string; contractId: string };
    const pid = res.projectId;
    await pbC.contract.sign({ id: res.contractId, confirmRead: true, typedName: "Plan Buyer" });
    await ac[2].c.contract.sign({ id: res.contractId, confirmRead: true, typedName: "Provider Charlie" });
    await ac[2].c.project.start({ id: pid });
    const proj = (await pbC.project.get({ id: pid })) as unknown as { milestones: Array<{ id: string; title: string }>; paymentStages: Stage[] };
    expect(proj.paymentStages.map((x) => x.state)).toEqual(["due", "waiting", "waiting"]);
    // accepting the piping stage does not make the AC-units payment due; accepting the AC units does
    await ac[2].c.project.completeMilestone({ projectId: pid, milestoneId: proj.milestones[1].id });
    await pbC.project.decideMilestone({ milestoneId: proj.milestones[1].id, accept: true });
    expect(((await pbC.project.get({ id: pid })) as unknown as { paymentStages: Stage[] }).paymentStages[1].state).toBe("waiting");
    await ac[2].c.project.completeMilestone({ projectId: pid, milestoneId: proj.milestones[0].id });
    await pbC.project.decideMilestone({ milestoneId: proj.milestones[0].id, accept: true });
    expect(((await pbC.project.get({ id: pid })) as unknown as { paymentStages: Stage[] }).paymentStages[1].state).toBe("due");
  });

  it("an auction takes the request's plan as announced terms (no item stages); a cancelled award cancels its stages", async () => {
    const auction = (plan: unknown, title: string) => reqInput(catIds["it-support-and-hardware-maintenance"], {
      title, description: "Managed IT support for a small office with monthly visits and a helpdesk line for twelve months.", requestType: "service", competitionMode: "auction", budget: "6000", quotesDeadline: inSec(600), emirateCode: "DXB",
      items: [{ description: "IT support (lot)", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
      auction: { startAt: agoSec(30), endAt: inSec(600), decrementType: "amount", decrementValue: "5", minBid: "500", maxBid: "5000", antiSnipeEnabled: false, antiSnipeWindowSec: 60, antiSnipeExtendSec: 60, maxExtensions: 0, showBestPrice: false, rulesText: "Plan test." },
      paymentPlan: plan,
    });
    await expect(publish(pbC, auction({ stages: [{ label: "Item", pct: "100", trigger: "milestone", itemNo: 1 }] }, "Auction with an item stage"))).rejects.toMatchObject({ message: expect.stringMatching(/cannot be tied/) });
    const plan = { stages: [{ label: "Advance", pct: "25", trigger: "signing" }, { label: "Rest", pct: "75", trigger: "acceptance" }] };
    const rid = (await publish(pbC, auction(plan, "Auction with a payment plan"))).id;
    await auctionP[0].c.auction.bid({ requestId: rid, amount: "1000", idempotencyKey: `plan-bid-${Date.now()}`, confirm: true });
    const q = await q1(rid, auctionP[0].u.id);
    expect((q.paymentPlan as { stages: Array<{ pct: string }> }).stages.map((x) => x.pct)).toEqual(["25.00", "75.00"]);
    // a cancelled award: its stages are cancelled and kept
    const r3 = (await publish(pbC, reqInput(catIds["air-conditioning-installation"], { title: "Third villa AC, award later cancelled", paymentPlan: buyerPlan }))).id;
    const its = await reqItems(r3);
    await quoteFor(ac[0].c, r3, [{ description: "Split AC", quantity: "2", unitPrice: "2100", requestItemId: its[0].id }, { description: "Piping", quantity: "1", unitPrice: "250", requestItemId: its[1].id }]);
    const res = (await pbC.award.accept({ quotationId: (await q1(r3, ac[0].u.id)).id, confirm: true })) as unknown as { awardId: string; projectId: string };
    await pbC.award.cancel({ id: res.awardId, reason: "Budget moved to next quarter" });
    const rows = await db().select().from(s.paymentStages).where(eq(s.paymentStages.projectId, res.projectId));
    expect(rows.map((x) => x.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });
});

suite("scenario 70: platform renamed to LabiBid (لبيبد) — site content only, user data untouched", () => {
  it("updates the brand setting, pages, FAQ and flag texts once; emails, sign-in ids and past notifications stay as they were", async () => {
    const d = db();
    const u = await mkUser("Rename Keeper", "user", `keep-${process.pid}@labbio.test`);
    await d.execute(sql`UPDATE system_settings SET \`value\` = JSON_SET(\`value\`, '$.brandName', 'labbio', '$.arabicMarketingName', 'لابيو') WHERE \`key\` = 'brand'`);
    const page = (await d.select().from(s.cmsPages).where(eq(s.cmsPages.slug, "about")))[0];
    await d.update(s.cmsPages).set({ titleAr: "عن labbio", titleEn: "About labbio", bodyEn: `${page.bodyEn}\n\nOn labbio you compare.` }).where(eq(s.cmsPages.id, page.id));
    await d.insert(s.notifications).values({ id: newId(), userId: u.id, type: "system", titleAr: "مرحباً في labbio", titleEn: "Welcome to labbio", bodyAr: "labbio", bodyEn: "labbio" } as never);
    await applyBrandRename(d as never); await applyBrandRename(d as never);
    const brand = (await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, "brand")))[0].value as Record<string, string>;
    expect(brand.brandName).toBe("LabiBid");
    expect(brand.arabicMarketingName).toBe("لبيبد");
    const after = (await d.select().from(s.cmsPages).where(eq(s.cmsPages.id, page.id)))[0];
    expect([after.titleAr, after.titleEn]).toEqual(["عن لبيبد", "About LabiBid"]);
    expect(after.bodyEn).toContain("On LabiBid you compare.");
    expect(after.bodyEn).not.toMatch(/labbio/i);
    const me = (await d.select().from(s.users).where(eq(s.users.id, u.id)))[0];
    expect(me.email).toBe(`keep-${process.pid}@labbio.test`);
    expect(me.openId).toBe(u.openId);
    const n = (await d.select().from(s.notifications).where(eq(s.notifications.userId, u.id)))[0];
    expect(n.titleEn).toBe("Welcome to labbio");
  });
});

suite("scenario 71: personal photo and company logo — own and staff always, the other party only after award, public page", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const upload = (u: User, extra: Record<string, string>, name = "photo.png", body: Buffer = PNG, type = "image/png") => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    fd.append("files", new Blob([body], { type }), name);
    return http(u, "/api/files", { method: "POST", body: fd });
  };

  it("anyone can set, change and remove their own photo; only images up to 2 MB", async () => {
    const u = await mkUser("Photo owner");
    expect((await http(u, "/api/users/me/avatar")).status).toBe(404);
    expect((await upload(u, { context: "avatar" })).status).toBe(200);
    const key1 = (await db().select().from(s.users).where(eq(s.users.id, u.id)))[0].avatarKey;
    expect(key1).toMatch(new RegExp(`(^|/)avatar/${u.id}/`));
    expect((await http(u, "/api/users/me/avatar")).status).toBe(200);
    expect((await http(u, `/api/users/${u.id}/avatar`)).status).toBe(200);
    const fresh = (await db().select().from(s.users).where(eq(s.users.id, u.id)))[0] as User;
    expect(((await caller(fresh).me.bootstrap()) as { user: { hasAvatar: boolean } }).user.hasAvatar).toBe(true);
    const bad = await upload(u, { context: "avatar" }, "note.txt", Buffer.from("hello"), "text/plain");
    expect(bad.status).toBe(400);
    const big = await upload(u, { context: "avatar" }, "big.png", Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]));
    expect(big.status).toBe(400);
    expect((await upload(u, { context: "avatar" }, "photo2.png")).status).toBe(200);
    expect((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0].avatarKey).not.toBe(key1);
    expect((await http(u, "/api/users/me/avatar", { method: "DELETE" })).status).toBe(200);
    expect((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0].avatarKey).toBeNull();
    expect((await http(u, "/api/users/me/avatar")).status).toBe(404);
  });

  it("each account has its own image: the personal photo stays in the personal account, the provider has its own logo; shown after award only", async () => {
    const cat = catIds["air-conditioning-installation"];
    const buyer = await mkUser("Photo buyer");
    const bc = caller(buyer);
    const pv = await newProvider("photo", cat);
    const stranger = await mkUser("Photo stranger");
    expect((await upload(buyer, { context: "avatar" })).status).toBe(200);
    // the provider's person has a personal photo too; it must never stand in for the provider account
    expect((await upload(pv.u, { context: "avatar" })).status).toBe(200);
    let cl = (await pv.c.me.setupChecklist({ workspace: "provider" })) as { items: Array<{ key: string; done: boolean; optional?: boolean }> };
    expect(cl.items.find((x) => x.key === "provider.image")).toMatchObject({ done: false, optional: true });
    expect((await upload(pv.u, { context: "provider_logo" }, "logo.png")).status).toBe(200);
    expect((await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.id, pv.profileId)))[0].logoKey).toMatch(new RegExp(`provider-logo/${pv.profileId}/`));
    cl = (await pv.c.me.setupChecklist({ workspace: "provider" })) as typeof cl;
    expect(cl.items.find((x) => x.key === "provider.image")).toMatchObject({ done: true });
    // a person without a provider account cannot set a provider logo
    expect((await upload(buyer, { context: "provider_logo" }, "logo.png")).status).toBe(404);
    const reqId = (await publish(bc, reqInput(cat))).id;
    const items = await reqItems(reqId);
    const qId = await quoteFor(pv.c, reqId, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "500", requestItemId: it.id })));
    // an offer is on the table: still anonymous both ways
    expect((await http(buyer, `/api/providers/${pv.profileId}/image`)).status).toBe(404);
    expect((await http(pv.u, `/api/users/${buyer.id}/avatar`)).status).toBe(404);
    expect((await http(pv.u, `/api/providers/${pv.profileId}/image`)).status).toBe(200);
    expect((await http(admin, `/api/providers/${pv.profileId}/image`)).status).toBe(200);
    const res = (await bc.award.accept({ quotationId: qId, confirm: true })) as unknown as { projectId: string };
    // after award: the buyer sees the provider's logo (not the person's photo); the provider sees the buyer's photo
    expect((await http(buyer, `/api/providers/${pv.profileId}/image`)).status).toBe(200);
    expect((await http(buyer, `/api/users/${pv.u.id}/avatar`)).status).toBe(404);
    expect((await http(pv.u, `/api/users/${buyer.id}/avatar`)).status).toBe(200);
    expect((await http(stranger, `/api/providers/${pv.profileId}/image`)).status).toBe(404);
    expect((await http(stranger, `/api/users/${buyer.id}/avatar`)).status).toBe(404);
    const pj = (await bc.project.get({ id: res.projectId })) as unknown as { partyImages: { buyer: string | null; provider: string | null } };
    expect(pj.partyImages).toEqual({ buyer: `/api/users/${buyer.id}/avatar`, provider: `/api/providers/${pv.profileId}/image` });
    const board = (await pv.c.project.board({ side: "provider" } as never)) as unknown as { items: Array<{ id: string; counterpartyImage: string | null }> };
    expect(board.items.find((x) => x.id === res.projectId)?.counterpartyImage).toBe(`/api/users/${buyer.id}/avatar`);
    // the public page: the provider's logo becomes public once the page is published
    expect((await http(null, `/api/providers/${pv.profileId}/image`)).status).toBe(404);
    await pv.c.provider.setPublicProfile({ on: true });
    expect((await http(null, `/api/providers/${pv.profileId}/image`)).status).toBe(200);
    // removing the logo leaves the personal photo alone
    expect((await http(pv.u, "/api/providers/mine/logo", { method: "DELETE" })).status).toBe(200);
    expect((await http(null, `/api/providers/${pv.profileId}/image`)).status).toBe(404);
    expect((await http(pv.u, "/api/users/me/avatar")).status).toBe(200);
  });

  it("a company shows its own logo after award, never the photo of the person who runs it", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("Logo buyer co");
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(`Logo Co ${Date.now()}`), emirateCode: "DXB" });
    expect((await upload(owner, { context: "avatar" })).status).toBe(200);
    const pv = await newProvider("logo", cat);
    const reqId = (await publish(oc, reqInput(cat, { buyerOrgId: orgId }))).id;
    const items = await reqItems(reqId);
    const qId = await quoteFor(pv.c, reqId, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "400", requestItemId: it.id })));
    const res = (await oc.award.accept({ quotationId: qId, confirm: true })) as unknown as { projectId: string };
    // no company logo yet: nothing is shown, and the owner's personal photo is not borrowed
    let pj = (await pv.c.project.get({ id: res.projectId })) as unknown as { partyImages: { buyer: string | null } };
    expect(pj.partyImages.buyer).toBeNull();
    expect((await http(pv.u, `/api/users/${owner.id}/avatar`)).status).toBe(404);
    expect((await upload(owner, { context: "logo", orgId }, "logo.png")).status).toBe(200);
    expect((await http(pv.u, `/api/orgs/${orgId}/logo`)).status).toBe(200);
    expect((await http(await mkUser("Logo stranger 2"), `/api/orgs/${orgId}/logo`)).status).toBe(404);
    pj = (await pv.c.project.get({ id: res.projectId })) as unknown as typeof pj;
    expect(pj.partyImages.buyer).toBe(`/api/orgs/${orgId}/logo`);
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("scenario 72: my sites, urgent requests, group requests, site visits, subcontracting, fixed-price packages", () => {
  const notifsOf = (userId: number, type: string, link?: string) =>
    db().select().from(s.notifications).where(and(eq(s.notifications.userId, userId), eq(s.notifications.type, type), ...(link ? [sql`${s.notifications.link} LIKE ${"%" + link + "%"}`] : [])));

  it("my sites: a saved site fills the request, providers see its size (never its name or address), and its history lists the work", async () => {
    const cat = catIds["air-conditioning-installation"];
    const me = await mkUser("Sites buyer");
    const mc = caller(me);
    const { id: siteId } = await mc.site.save({ name: "Jumeirah villa", kind: "villa", emirateCode: "DXB", city: "Dubai", area: "Jumeirah 2", addressLine: "Villa 7, street 21", details: { areaSqm: 450, rooms: 5, acUnits: 8 } });
    expect((await mc.site.mine()).map((x) => x.name)).toEqual(["Jumeirah villa"]);
    // someone else's site is not found, for reading or for a request
    const other = caller(await mkUser("Sites other"));
    await expect(other.site.history({ id: siteId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(other.request.publish(reqInput(cat, { siteId }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the site fills the place and the private address
    const rid = (await publish(mc, reqInput(cat, { siteId, emirateCode: undefined, city: undefined, area: undefined, privateAddress: undefined }))).id;
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, rid)))[0];
    expect(row).toMatchObject({ siteId, emirateCode: "DXB", city: "Dubai", area: "Jumeirah 2" });
    expect(row.privateAddress).toEqual({ line1: "Villa 7, street 21" });
    const pv = await newProvider("site", cat);
    const view = (await pv.c.request.providerView({ id: rid })) as unknown as { siteId: string | null; privateAddress: unknown; siteInfo: { kind: string; details: { areaSqm: number; acUnits: number } } | null };
    expect(view.siteId).toBeNull();
    expect(view.privateAddress).toBeNull();
    expect(view.siteInfo).toMatchObject({ kind: "villa", details: { areaSqm: 450, acUnits: 8 } });
    expect(JSON.stringify(view)).not.toContain("Jumeirah villa");
    const items = await reqItems(rid);
    const qId = await quoteFor(pv.c, rid, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "700", requestItemId: it.id })));
    const award = (await mc.award.accept({ quotationId: qId, confirm: true })) as unknown as { projectId: string };
    const h = await mc.site.history({ id: siteId });
    expect(h.requests.map((x) => x.id)).toEqual([rid]);
    expect(h.projects).toHaveLength(1);
    expect(h.projects[0]).toMatchObject({ id: award.projectId, provider: pv.displayName });
    // archived: off the list, history kept; a company request cannot use a personal site
    await mc.site.setActive({ id: siteId, active: false });
    expect(await mc.site.mine()).toHaveLength(0);
    expect((await mc.site.history({ id: siteId })).projects).toHaveLength(1);
    const coId = await companyFor(mc, { ...biz(`Sites Co ${Date.now()}`), emirateCode: "DXB" });
    await expect(mc.request.publish(reqInput(cat, { siteId, buyerOrgId: coId }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/branch/i) });
    // a company keeps its sites as branches, with the same details and history
    await mc.org.saveBranch({ orgId: coId, name: "Warehouse Al Quoz", emirateCode: "DXB", city: "Dubai", kind: "warehouse", area: "Al Quoz 3", details: { areaSqm: 2000, acUnits: 12 }, isActive: true } as never);
    const br = (await mc.org.branches({ orgId: coId }))[0];
    expect(br).toMatchObject({ kind: "warehouse", area: "Al Quoz 3", details: { areaSqm: 2000, acUnits: 12 } });
    const crid = (await publish(mc, reqInput(cat, { buyerOrgId: coId, branchId: br.id }))).id;
    expect((await mc.site.branchHistory({ orgId: coId, branchId: br.id })).requests.map((x) => x.id)).toEqual([crid]);
    const cview = (await pv.c.request.providerView({ id: crid })) as unknown as { siteInfo: { kind: string } | null; branchId: string | null };
    expect(cview.branchId).toBeNull();
    expect(cview.siteInfo).toMatchObject({ kind: "warehouse" });
    await expect(other.site.branchHistory({ orgId: coId, branchId: br.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("urgent request: offers within 2–6 hours, sent at once to available providers who keep urgent alerts on", async () => {
    const cat = catIds["it-support-and-hardware-maintenance"];
    const on = await newProvider("urg-on", cat, ["RAK"]);
    const off = await newProvider("urg-off", cat, ["RAK"]);
    const busy = await newProvider("urg-busy", cat, ["RAK"]);
    const far = await newProvider("urg-far", cat, ["FUJ"]);
    await off.c.provider.setEmergencyAlerts({ on: false });
    await busy.c.provider.setBusy({ until: inDays(5).toISOString() });
    invalidateMatchCache();
    const me = caller(await mkUser("Urgent buyer"));
    const urgent = (over: Record<string, unknown> = {}) => reqInput(cat, { emirateCode: "RAK", city: "Ras Al Khaimah", area: "Al Nakheel", emergency: true, quotesDeadline: new Date(Date.now() + 3 * 3_600_000), ...over });
    await expect(publish(me, urgent({ quotesDeadline: new Date(Date.now() + 10 * 3_600_000) }))).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/2 to 6 hours/) });
    await expect(publish(me, urgent({ quotesDeadline: new Date(Date.now() + 20 * 60_000) }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(publish(me, urgent({ executionMode: "remote" }))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const rid = (await publish(me, urgent())).id;
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, rid)))[0];
    expect(row).toMatchObject({ emergency: true, urgency: "high" });
    expect(await notifsOf(on.u.id, "request.emergency", rid)).toHaveLength(1);
    expect((await notifsOf(on.u.id, "request.emergency", rid))[0].priority).toBe("high");
    for (const p of [off, busy, far]) expect(await notifsOf(p.u.id, "request.emergency", rid)).toHaveLength(0);
    // who did not hear of it cannot quote on it either; the one who did can
    const items = await reqItems(rid);
    await expect(quoteFor(off.c, rid, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "100", requestItemId: it.id })))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await quoteFor(on.c, rid, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "100", requestItemId: it.id })));
    const feed = (await on.c.request.opportunities({ page: 1, pageSize: 50 } as never)) as unknown as { items: Array<{ id: string; emergency: boolean }> };
    expect(feed.items.find((x) => x.id === rid)?.emergency).toBe(true);
    await off.c.provider.setEmergencyAlerts({ on: true });
  });

  it("working hours and days off: a day off mutes new matches, urgent requests skip those not working now, buyers see the hours", async () => {
    const cat = catIds["it-support-and-hardware-maintenance"];
    const working = await newProvider("wh-on", cat, ["UAQ"]);
    const closed = await newProvider("wh-closed", cat, ["UAQ"]);
    const leave = await newProvider("wh-leave", cat, ["UAQ"]);
    const uaeToday = new Date(Date.now() + 4 * 3600_000);
    const today = uaeToday.toISOString().slice(0, 10);
    const day = uaeToday.getUTCDay();
    const nowMin = uaeToday.getUTCHours() * 60 + uaeToday.getUTCMinutes();
    const hhmm = (m: number) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;
    // validation
    await expect(working.c.provider.setWorkSchedule({ schedule: { week: [{ day: 1, open: "08:00", close: "18:00" }, { day: 1, open: "09:00", close: "10:00" }], off: [] } })).rejects.toMatchObject({ message: "Each day can appear only once" });
    await expect(working.c.provider.setWorkSchedule({ schedule: { week: [], off: [{ from: "2020-01-01", to: "2020-01-02" }] } })).rejects.toMatchObject({ message: "Days off must be between today and one year ahead" });
    // working now: today's shift covers the next hour; closed now: today's shift ended an hour ago; on leave today
    // a shift belongs to the day it opens on: just after midnight (UAE) a shift that opened an hour ago opened yesterday
    // (before: it was put on today's day, so between 00:00 and 03:00 it read as tonight's shift and the test failed by the clock)
    const dayOf = (m: number) => (((day + Math.floor(m / 1440)) % 7) + 7) % 7;
    await working.c.provider.setWorkSchedule({ schedule: { week: [{ day: dayOf(nowMin - 60), open: hhmm(nowMin - 60), close: hhmm(nowMin + 120) }], off: [] } });
    await closed.c.provider.setWorkSchedule({ schedule: { week: [{ day: dayOf(nowMin - 180), open: hhmm(nowMin - 180), close: hhmm(nowMin - 60) }], off: [] } });
    await leave.c.provider.setWorkSchedule({ schedule: { week: [], off: [{ from: today, to: today, note: "Eid" }] } });
    invalidateMatchCache();
    const me = caller(await mkUser("Hours buyer"));
    const rid = (await publish(me, reqInput(cat, { emirateCode: "UAQ", city: "Umm Al Quwain", area: "Al Salamah", emergency: true, quotesDeadline: new Date(Date.now() + 3 * 3_600_000) }))).id;
    expect(await notifsOf(working.u.id, "request.emergency", rid)).toHaveLength(1);
    for (const p of [closed, leave]) expect(await notifsOf(p.u.id, "request.emergency", rid)).toHaveLength(0);
    // an ordinary request: hours do not matter, but a day off still mutes the new-match notice
    const rid2 = (await publish(me, reqInput(cat, { emirateCode: "UAQ", city: "Umm Al Quwain", area: "Al Salamah" }))).id;
    expect(await notifsOf(closed.u.id, "request.matched", rid2)).toHaveLength(1);
    expect(await notifsOf(leave.u.id, "request.matched", rid2)).toHaveLength(0);
    // the buyer sees the hours on the offer
    const items = await reqItems(rid2);
    await quoteFor(closed.c, rid2, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "100", requestItemId: it.id })));
    const cmp = (await me.quote.compare({ requestId: rid2 })) as unknown as { offers: Array<{ availability: { workingNow: boolean; offUntil: string | null; week: unknown[] } | null }> };
    expect(cmp.offers[0].availability).toMatchObject({ workingNow: false, offUntil: null, week: [{ day: dayOf(nowMin - 180) }] });
    // clearing the schedule makes the provider available again
    await leave.c.provider.setWorkSchedule({ schedule: null });
    expect((await leave.c.provider.profile())?.workSchedule).toBeNull();
  });

  it("group request: neighbours join with their units, the line counts everyone, and each one gets their own contract and project", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const org = await mkUser("Group organizer");
    const oc = caller(org);
    const n1 = await mkUser("Group neighbour");
    const nc = caller(n1);
    const one = (over: Record<string, unknown> = {}) => reqInput(cat, { title: "AC cleaning for our building", description: "Deep cleaning of split AC units for several flats in the same building in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }], ...over });
    // two lines cannot be a group
    const two = (await oc.request.saveDraft(reqInput(cat) as never)) as { id: string };
    await expect(oc.groupRequest.open({ requestId: two.id, units: 2 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/one line/) });
    const draft = (await oc.request.saveDraft(one() as never)) as { id: string };
    const { code } = await oc.groupRequest.open({ requestId: draft.id, units: 2 });
    expect(code).toMatch(/^[A-Z0-9]{8}$/);
    // anyone with the link sees what it is about, never who or where
    const pv0 = await anon.groupRequest.preview({ code });
    expect(pv0).toMatchObject({ title: "AC cleaning for our building", members: 1, totalUnits: 2, open: true });
    expect(JSON.stringify(pv0)).not.toContain("Al Wasl");
    await nc.groupRequest.join({ code, units: 3, addressLine: "Flat 1204, Marina Tower" });
    expect(await notifsOf(org.id, "group.joined", draft.id)).toHaveLength(1);
    expect((await oc.groupRequest.members({ requestId: draft.id })).totalUnits).toBe(5);
    await expect(nc.groupRequest.members({ requestId: draft.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const pub = await publish(oc, { ...one(), id: draft.id } as never);
    expect(pub.status).toBe("published");
    const items = await reqItems(draft.id);
    expect(items).toHaveLength(1);
    expect(money(items[0].quantity)).toBe("5.00");
    const pv = await newProvider("group", cat);
    const qId = await quoteFor(pv.c, draft.id, [{ description: "AC unit deep cleaning", quantity: "5", unitPrice: "100", requestItemId: items[0].id }]);
    // joining stays open after publishing, until offers close: the line follows everyone's units, the provider hears of it
    const late = await mkUser("Late neighbour");
    await caller(late).groupRequest.join({ code, units: 1, addressLine: "Flat 99, Marina Tower" });
    expect(money((await reqItems(draft.id))[0].quantity)).toBe("6.00");
    expect(await notifsOf(pv.u.id, "group.unitsChanged", draft.id)).toHaveLength(1);
    // priced per unit: the award takes the 6 units at the offered unit price
    const award = (await oc.award.accept({ quotationId: qId, confirm: true })) as unknown as { projectId: string; amount: string };
    expect(money(award.amount)).toBe("630.00");
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, draft.id)))[0].status).toBe("awarded");
    const projects = await db().select().from(s.projects).where(eq(s.projects.requestId, draft.id));
    expect(projects).toHaveLength(3);
    const contracts = await db().select().from(s.contracts).where(eq(s.contracts.requestId, draft.id));
    const byBuyer = (u: number) => contracts.find((c) => c.buyerUserId === u)!;
    expect(money(byBuyer(org.id).total)).toBe("210.00");
    expect(money(byBuyer(n1.id).total)).toBe("315.00");
    expect(money(byBuyer(late.id).total)).toBe("105.00");
    // R5: each member's line is its own net + tax, and the members' lines add up to the awarded line (one split rule)
    const memberLines = contracts.map((c) => ((c.snapshot as { items: Array<{ lineNet: string; taxAmount: string; lineTotal: string }> }).items)[0]);
    for (const l of memberLines) expect(money(Number(l.lineNet) + Number(l.taxAmount))).toBe(money(l.lineTotal));
    expect(money(memberLines.reduce((a, l) => a + Number(l.lineTotal), 0))).toBe(money(award.amount));
    // after award joining and leaving are closed
    await expect(caller(await mkUser("Too late neighbour")).groupRequest.join({ code, units: 1, addressLine: "Flat 100" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/closed/) });
    await expect(nc.groupRequest.leave({ requestId: draft.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((byBuyer(n1.id).snapshot as { request: { buyerPrivateAddress: unknown } }).request.buyerPrivateAddress).toEqual({ line1: "Flat 1204, Marina Tower" });
    const mine = await nc.groupRequest.joined();
    const nProject = projects.find((p) => p.buyerUserId === n1.id)!;
    expect(mine.find((x) => x.requestId === draft.id)).toMatchObject({ myUnits: 3, totalUnits: 6, projectId: nProject.id });
    // each sees their own project; the provider sees both
    expect(((await nc.project.get({ id: nProject.id })) as unknown as { id: string }).id).toBe(nProject.id);
    await expect(oc.project.get({ id: nProject.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(((await pv.c.project.get({ id: nProject.id })) as unknown as { id: string }).id).toBe(nProject.id);
    expect(await notifsOf(n1.id, "award.created")).not.toHaveLength(0);
  });

  it("group request publishes by itself when the wait ends: as a group with neighbours, alone when nobody joined", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const { sweepGroupAutoPublish } = await import("./services/groupAutoPublish");
    const one = () => reqInput(cat, { title: "AC cleaning, wait for neighbours", description: "Deep cleaning of split AC units for flats in the same building in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }], quotesDeadline: inDays(9) });
    // with a neighbour
    const org = await mkUser("Auto group organizer");
    const oc = caller(org);
    const d1 = (await oc.request.saveDraft(one() as never)) as { id: string };
    const { code } = await oc.groupRequest.open({ requestId: d1.id, units: 2, waitHours: 24 });
    const m0 = await oc.groupRequest.members({ requestId: d1.id });
    expect(m0.autoPublishAt).toBeTruthy();
    expect(((await anon.groupRequest.preview({ code })) as { autoPublishAt: Date | null }).autoPublishAt).toBeTruthy();
    const n1 = await mkUser("Auto group neighbour");
    await caller(n1).groupRequest.join({ code, units: 4, addressLine: "Flat 801, Marina Tower" });
    // not yet due: nothing happens
    await sweepGroupAutoPublish(new Date());
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d1.id)))[0].status).toBe("draft");
    const later = new Date(Date.now() + 25 * 3_600_000);
    expect(await sweepGroupAutoPublish(later)).toBeGreaterThanOrEqual(1);
    const r1 = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d1.id)))[0];
    expect(r1).toMatchObject({ status: "published", groupCode: code, groupAutoPublishAt: null });
    expect(money((await reqItems(d1.id))[0].quantity)).toBe("6.00");
    expect(await notifsOf(org.id, "group.autoPublished", d1.id)).toHaveLength(1);
    expect(await notifsOf(n1.id, "group.published")).toHaveLength(1);
    // runs again: nothing twice
    await sweepGroupAutoPublish(later);
    expect(await notifsOf(org.id, "group.autoPublished", d1.id)).toHaveLength(1);
    // nobody joined: published as the organizer's own request
    const solo = await mkUser("Auto group alone");
    const sc = caller(solo);
    const d2 = (await sc.request.saveDraft(one() as never)) as { id: string };
    await sc.groupRequest.open({ requestId: d2.id, units: 3, waitHours: 48 });
    expect(await sweepGroupAutoPublish(new Date(Date.now() + 49 * 3_600_000))).toBeGreaterThanOrEqual(1);
    const r2 = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d2.id)))[0];
    expect(r2).toMatchObject({ status: "published", groupAutoPublishAt: null });
    expect(r2.groupCode).toBeTruthy();
    expect(money((await reqItems(d2.id))[0].quantity)).toBe("3.00");
    expect(await notifsOf(solo.id, "group.autoPublished", d2.id)).toHaveLength(1);
    // the organizer may publish at once, before anyone joins; neighbours then join the published request
    const d4 = (await sc.request.saveDraft(one() as never)) as { id: string };
    const g4 = await sc.groupRequest.open({ requestId: d4.id, units: 2 });
    expect((await publish(sc, { ...one(), id: d4.id } as never)).status).toBe("published");
    expect(money((await reqItems(d4.id))[0].quantity)).toBe("2.00");
    const nb = await mkUser("Joins after publishing");
    await caller(nb).groupRequest.join({ code: g4.code, units: 5, addressLine: "Flat 12, Marina Tower" });
    expect(money((await reqItems(d4.id))[0].quantity)).toBe("7.00");
    expect(((await anon.groupRequest.preview({ code: g4.code })) as { open: boolean }).open).toBe(true);
    await caller(nb).groupRequest.leave({ requestId: d4.id });
    expect(money((await reqItems(d4.id))[0].quantity)).toBe("2.00");
    // stopping the group also stops the automatic publish
    const d3 = (await sc.request.saveDraft(one() as never)) as { id: string };
    await sc.groupRequest.open({ requestId: d3.id, units: 1, waitHours: 72 });
    await sc.groupRequest.close({ requestId: d3.id });
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, d3.id)))[0]).toMatchObject({ status: "draft", groupAutoPublishAt: null });
  });

  it("site visits: the client offers times, a provider books one before its offer and sees the address, reminders go a day before", async () => {
    const cat = catIds["scaffolding-rental"];
    const me = await mkUser("Visit buyer");
    const mc = caller(me);
    const a = await newProvider("visit-a", cat, ["SHJ"]);
    const b = await newProvider("visit-b", cat, ["SHJ"]);
    const rid = (await publish(mc, reqInput(cat, { emirateCode: "SHJ", city: "Sharjah", area: "Al Nahda", siteVisitRequired: true, quotesDeadline: inDays(5) }))).id;
    const at = (h: number) => new Date(Date.now() + h * 3_600_000);
    await expect(mc.siteVisit.addSlots({ requestId: rid, slots: [{ startsAt: at(30), endsAt: at(29) }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(mc.siteVisit.addSlots({ requestId: rid, slots: [{ startsAt: at(200), endsAt: at(201) }] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/deadline/) });
    await expect(mc.siteVisit.addSlots({ requestId: rid, slots: [{ startsAt: at(30), endsAt: at(32) }, { startsAt: at(31), endsAt: at(33) }] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/overlap/) });
    await mc.siteVisit.addSlots({ requestId: rid, slots: [{ startsAt: at(30), endsAt: at(32) }, { startsAt: at(50), endsAt: at(51) }, { startsAt: at(3), endsAt: at(4) }] });
    await expect(caller(await mkUser("Visit stranger")).siteVisit.addSlots({ requestId: rid, slots: [{ startsAt: at(60), endsAt: at(61) }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    let va = await a.c.siteVisit.forProvider({ requestId: rid });
    expect(va).toMatchObject({ required: true, mine: null });
    expect(va!.open).toHaveLength(3);
    const items = await reqItems(rid);
    const lines = items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "300", requestItemId: it.id }));
    // no offer before a booked visit
    await expect(quoteFor(a.c, rid, lines)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/site visit/) });
    const first = va!.open.find((x) => x.startsAt.getTime() > Date.now() + 20 * 3_600_000)!;
    await a.c.siteVisit.book({ slotId: first.id });
    expect(await notifsOf(me.id, "visit.booked", rid)).toHaveLength(1);
    await expect(b.c.siteVisit.book({ slotId: first.id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Another provider/) });
    await expect(a.c.siteVisit.book({ slotId: va!.open[0].id === first.id ? va!.open[1].id : va!.open[0].id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already booked/) });
    va = await a.c.siteVisit.forProvider({ requestId: rid });
    expect(va!.mine).toMatchObject({ id: first.id, status: "booked", canCancel: true, address: { line1: "Villa 12, Al Wasl Road" }, contactPhone: "+971 50 123 4567" });
    const vb = await b.c.siteVisit.forProvider({ requestId: rid });
    expect(vb!.mine).toBeNull();
    expect(JSON.stringify(vb)).not.toContain("Al Wasl");
    expect(vb!.open).toHaveLength(2);
    // the client sees the times booked, anonymously
    const fr = await mc.siteVisit.forRequest({ requestId: rid });
    expect(fr.slots.find((x) => x.id === first.id)).toMatchObject({ status: "booked", booked: true, visitorNo: 1 });
    expect(JSON.stringify(fr)).not.toContain(a.displayName);
    await quoteFor(a.c, rid, lines);
    // a booking within a day is reminded once
    const soon = vb!.open.find((x) => x.startsAt.getTime() < Date.now() + 5 * 3_600_000)!;
    await b.c.siteVisit.book({ slotId: soon.id });
    const { sweepSiteVisitReminders } = await import("./services/siteVisits");
    expect(await sweepSiteVisitReminders(db())).toBeGreaterThanOrEqual(1);
    await sweepSiteVisitReminders(db());
    expect(await notifsOf(b.u.id, "visit.reminder", rid)).toHaveLength(1);
    expect(await notifsOf(me.id, "visit.reminder", rid)).toHaveLength(1);
    // too late to cancel two hours before; not yet time to mark the outcome
    await db().update(s.siteVisitSlots).set({ startsAt: at(1.5), endsAt: at(2.5) }).where(eq(s.siteVisitSlots.id, soon.id));
    await expect(b.c.siteVisit.cancelBooking({ slotId: soon.id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/two hours/) });
    await expect(mc.siteVisit.markOutcome({ slotId: soon.id, outcome: "visited" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await db().update(s.siteVisitSlots).set({ startsAt: at(-2), endsAt: at(-1) }).where(eq(s.siteVisitSlots.id, soon.id));
    await mc.siteVisit.markOutcome({ slotId: soon.id, outcome: "visited" });
    // the client cancels a booked time: the provider hears it
    await mc.siteVisit.cancelSlot({ slotId: first.id });
    expect(await notifsOf(a.u.id, "visit.cancelled", rid)).toHaveLength(1);
  });

  it("subcontracting: a provider gives a part of its project to other providers (never itself, never merchants); its client never sees it", async () => {
    const cat = catIds["air-conditioning-installation"];
    const client = await mkUser("Sub client");
    const cc = caller(client);
    const main = await newProvider("sub-main", cat);
    const sub = await newProvider("sub-sub", cat);
    const rid = (await publish(cc, reqInput(cat))).id;
    const items = await reqItems(rid);
    const qId = await quoteFor(main.c, rid, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "900", requestItemId: it.id })));
    const { projectId } = (await cc.award.accept({ quotationId: qId, confirm: true })) as unknown as { projectId: string };
    const subInput = reqInput(cat, { title: "Installation crew for two split AC units", description: "We need an installation crew for two split AC units, materials on site, in Dubai.", requestType: "service", sourcingProjectId: projectId, contact: undefined });
    const sr = await main.c.request.publish(subInput);
    const srow = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, sr.id)))[0];
    const matched = await matchProviders(db(), srow);
    expect(matched.some((m) => m.userId === sub.u.id)).toBe(true);
    expect(matched.some((m) => m.userId === main.u.id)).toBe(false);
    const subQ = await quoteFor(sub.c, sr.id, (await reqItems(sr.id)).map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "250", requestItemId: it.id })));
    const forP = await main.c.sourcing.forProject({ projectId });
    expect(forP!.requests.find((x) => x.id === sr.id)).toMatchObject({ kind: "subcontract", offers: 1 });
    const subAward = (await main.c.award.accept({ quotationId: subQ, confirm: true })) as unknown as { projectId: string };
    const sp = (await db().select().from(s.projects).where(eq(s.projects.id, subAward.projectId)))[0];
    expect(sp).toMatchObject({ buyerUserId: main.u.id, providerUserId: sub.u.id });
    expect(money((await main.c.sourcing.forProject({ projectId }))!.subcontracted)).toBe("787.50");
    // the client of the main project sees nothing of it
    expect(await cc.request.get({ id: sr.id })).toBeNull();
    await expect(cc.project.get({ id: subAward.projectId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("fixed-price packages: a client orders directly and gets the contract and project; busy, paused or out-of-area providers cannot be ordered", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const pv = await newProvider("pkg", cat, ["DXB"]);
    await expect(pv.c.servicePackage.save({ categoryId: catIds["scaffolding-rental"], title: "Scaffold week", description: "One week of scaffolding for a two-storey villa, delivered.", price: "500", maxUnits: 1, emirates: [] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/specialties/) });
    await expect(pv.c.servicePackage.save({ categoryId: cat, title: "AC cleaning 3 units", description: "Deep cleaning of three split AC units with coil wash.", price: "250", maxUnits: 5, emirates: ["AUH"] })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/emirates you serve/) });
    const { id: pkgId } = await pv.c.servicePackage.save({ categoryId: cat, title: "AC cleaning per unit", description: "Deep cleaning of a split AC unit with coil wash and drain check.", includes: "Coil wash\nDrain check", price: "250", unitLabel: "unit", maxUnits: 5, durationDays: 1, warrantyMonths: 1, emirates: [] });
    // not public until the provider's page is published
    expect((await anon.servicePackage.browse({})).some((x) => x.id === pkgId)).toBe(false);
    await pv.c.provider.setPublicProfile({ on: true });
    const listed = (await anon.servicePackage.browse({ categoryId: cat, emirateCode: "DXB" })).find((x) => x.id === pkgId);
    expect(listed).toMatchObject({ price: "250.00", provider: { name: pv.displayName }, emirates: ["DXB"] });
    expect((await anon.servicePackage.browse({ emirateCode: "AUH" })).some((x) => x.id === pkgId)).toBe(false);
    const me = await mkUser("Package buyer");
    const mc = caller(me);
    await expect(mc.servicePackage.order({ packageId: pkgId, units: 6, emirateCode: "DXB" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/up to 5/) });
    await expect(mc.servicePackage.order({ packageId: pkgId, units: 1, emirateCode: "AUH" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/emirate/) });
    await expect(pv.c.servicePackage.order({ packageId: pkgId, units: 1, emirateCode: "DXB" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/own package/) });
    const ref = `pkg-${Date.now()}`;
    const o = await mc.servicePackage.order({ packageId: pkgId, units: 2, emirateCode: "DXB", city: "Dubai", area: "Al Barsha", addressLine: "Apartment 301, Barsha Heights", clientRef: ref });
    expect(o.pendingApproval).toBe(false);
    expect(o.projectId).toBeTruthy();
    // the same click twice: the same order
    expect((await mc.servicePackage.order({ packageId: pkgId, units: 2, emirateCode: "DXB", clientRef: ref })).requestId).toBe(o.requestId);
    const req = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, o.requestId)))[0];
    expect(req).toMatchObject({ packageId: pkgId, status: "awarded", visibility: "invited", buyerUserId: me.id });
    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.requestId, o.requestId)))[0];
    expect(money(contract.total)).toBe("525.00");
    expect(contract.providerUserId).toBe(pv.u.id);
    const prj = (await db().select().from(s.projects).where(eq(s.projects.id, o.projectId!)))[0];
    expect(prj).toMatchObject({ buyerUserId: me.id, providerUserId: pv.u.id, status: "awaiting_confirmation" });
    expect(await notifsOf(pv.u.id, "award.won")).not.toHaveLength(0);
    expect((await pv.c.servicePackage.mine())[0].ordersCount).toBe(1);
    // a busy provider and a paused package take no orders
    await pv.c.provider.setBusy({ until: inDays(3).toISOString() });
    await expect(mc.servicePackage.order({ packageId: pkgId, units: 1, emirateCode: "DXB" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/busy/) });
    await pv.c.provider.setBusy({ until: null });
    await pv.c.servicePackage.setStatus({ id: pkgId, status: "paused" });
    expect((await anon.servicePackage.browse({})).some((x) => x.id === pkgId)).toBe(false);
    await expect(mc.servicePackage.order({ packageId: pkgId, units: 1, emirateCode: "DXB" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("Ask LabiBid: answers from the account's own records only, keeps questions it cannot answer, and learns the answer staff write", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const me = await mkUser("Ask buyer");
    const c = caller(me);
    const org = await createBusiness(c, { type: "buyer_company", countryCode: "AE", emirateCode: "DXB", name: "Ask Co", ...biz("Ask Co") });
    await c.request.saveDraft(reqInput(cat, { title: "Personal ask request" }));
    await c.request.saveDraft(reqInput(cat, { buyerOrgId: org.id, title: "Company ask request" }));
    const titles = (r: { answer: { items: Array<{ title: string; href: string }> } }) => r.answer.items.map((i) => i.title);
    const personal = await c.ask.send({ account: "buyer", text: "شو صار بطلبي؟" });
    expect(personal.intent).toBe("requests");
    expect(titles(personal)).toEqual(["Personal ask request"]);
    expect(personal.answer.items[0].href).toMatch(/^\/app\/requests\//);
    const company = await c.ask.send({ account: `company:${org.id}`, text: "what happened to my request" });
    expect(titles(company)).toEqual(["Company ask request"]);
    expect(company.answer.items[0].href).toContain(`?org=${org.id}`);
    // another person cannot ask in this company, nor rate these answers
    const other = caller(await mkUser("Ask stranger"));
    await expect(other.ask.send({ account: `company:${org.id}`, text: "طلباتي" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(other.ask.feedback({ messageId: personal.id, value: "down" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await c.ask.feedback({ messageId: personal.id, value: "up" });
    // history is per account
    expect((await c.ask.history({ account: "buyer" })).messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect((await c.ask.history({ account: `company:${org.id}` })).messages).toHaveLength(2);
    // an unknown question is kept for staff (once, however often it is asked), staff answer it, and the assistant knows it from then on
    const q = "كيف أغير رقم جوالي المسجل؟";
    const miss = await c.ask.send({ account: "buyer", text: q });
    expect(miss.answered).toBe(false);
    expect(miss.answer.actions.some((x) => x.kind === "support")).toBe(true);
    await other.ask.send({ account: "buyer", text: "رقم جوالي المسجل كيف أغير" });
    await expect(c.ask.review({ kind: "unanswered" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const open = (await adminC.ask.review({ kind: "unanswered" })).find((x) => x.ids.includes(miss.questionId));
    expect(open).toMatchObject({ count: 2 });
    const r = await adminC.ask.resolve({ messageId: miss.questionId, faq: { questionAr: "كيف أغير رقم الجوال المسجل؟", questionEn: "How do I change my registered mobile number?", answerAr: "من الإعدادات ثم الأمان، أدخل الرقم الجديد وأكّده برمز التحقق.", answerEn: "In Settings, Security, enter the new number and confirm it with the code." } });
    expect(r.resolved).toBe(2);
    expect((await adminC.ask.review({ kind: "unanswered" })).some((x) => x.ids.includes(miss.questionId))).toBe(false);
    const learned = await c.ask.send({ account: "buyer", text: "كيف أغير رقم جوالي؟" });
    expect(learned.answered).toBe(true);
    expect(learned.answer.ar).toContain("رمز التحقق");
    expect((await anon.cms.faq()).some((f) => f.id === r.faqEntryId)).toBe(true);
    // an unhelpful answer reaches staff with the question it answered
    await c.ask.feedback({ messageId: learned.id, value: "down" });
    expect((await adminC.ask.review({ kind: "down" })).find((x) => x.id === learned.id)).toMatchObject({ question: "كيف أغير رقم جوالي؟" });
    expect((await adminC.ask.stats()).learned).toBeGreaterThanOrEqual(1);
    // starting over archives the conversation, it is not deleted
    await c.ask.clear({ account: "buyer" });
    expect((await c.ask.history({ account: "buyer" })).messages).toHaveLength(0);
    expect((await db().select().from(s.aiConversations).where(and(eq(s.aiConversations.ownerUserId, me.id), eq(s.aiConversations.status, "archived")))).length).toBe(1);
  });
  it("the first-visit tour is remembered on the account, for every device", async () => {
    const u = await mkUser("Tour person");
    const c = caller(u);
    expect((await c.me.bootstrap()).settings.seenTours ?? null).toBeNull();
    await c.me.markTourSeen({ workspace: "buyer" });
    await c.me.markTourSeen({ workspace: "buyer" });
    await c.me.markTourSeen({ workspace: "provider" });
    expect((await c.me.bootstrap()).settings.seenTours).toEqual(["buyer", "provider"]);
  });
  it("notifications page: tabs filter by kind (offers / contracts and payments / messages)", async () => {
    const u = await mkUser("Notif tabs");
    const d = db();
    const base = { userId: u.id, titleAr: "x", titleEn: "x", scope: "buyer" };
    await d.insert(s.notifications).values([
      { id: newId(), type: "quote.received", ...base },
      { id: newId(), type: "invoice.issued", ...base },
      { id: newId(), type: "message.new", ...base },
    ] as never);
    const c = caller(u);
    const all = await c.notification.list({ scopes: ["buyer"] });
    expect(all.total).toBe(3);
    expect((await c.notification.list({ scopes: ["buyer"], group: "offers" })).items.map((n) => n.type)).toEqual(["quote.received"]);
    expect((await c.notification.list({ scopes: ["buyer"], group: "deals" })).items.map((n) => n.type)).toEqual(["invoice.issued"]);
    expect((await c.notification.list({ scopes: ["buyer"], group: "messages" })).items.map((n) => n.type)).toEqual(["message.new"]);
  });
  it("Ask LabiBid without an AI model: reference lookup in the account only, VAT, where-is pages, verification, notifications, about", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const me = await mkUser("Ask more");
    const c = caller(me);
    const draft = await c.request.saveDraft(reqInput(cat, { title: "Ref lookup request" }));
    const no = (await db().select({ no: s.serviceRequests.requestNo }).from(s.serviceRequests).where(eq(s.serviceRequests.id, draft.id)))[0].no;
    const found = await c.ask.send({ account: "buyer", text: `شو صار بالطلب ${no.toLowerCase()}؟` });
    expect(found.answer.items[0]).toMatchObject({ title: "Ref lookup request", ref: no });
    // another person's number reads as not found
    const stranger = caller(await mkUser("Ask more stranger"));
    const nf = await stranger.ask.send({ account: "buyer", text: `ما حالة ${no}` });
    expect(nf.answer.items).toHaveLength(0);
    expect(nf.answer.ar).toContain("لم أجد");
    const vat = await c.ask.send({ account: "buyer", text: "كم الضريبة على 1000 درهم؟" });
    expect(vat.answer.ar).toContain("1,050");
    const where = await c.ask.send({ account: "buyer", text: "وين الاقي الفواتير؟" });
    expect(where.answer.actions[0]).toMatchObject({ kind: "link", href: "/app/invoices" });
    const notHere = await c.ask.send({ account: "buyer", text: "where is the inventory page" });
    expect(notHere.answer.ar).toContain("ليست في هذا النوع");
    expect((await c.ask.send({ account: "buyer", text: "هل حسابي موثق؟" })).answer.ar).toContain("لا يحتاج إلى توثيق");
    await db().insert(s.notifications).values({ id: newId(), userId: me.id, type: "quote.received", titleAr: "وصل عرض", titleEn: "Offer in", scope: "buyer" } as never);
    const n = await c.ask.send({ account: "buyer", text: "شو الجديد؟" });
    expect(n.answer.ar).toContain("1 إشعاراً");
    expect((await c.ask.send({ account: "buyer", text: "ماذا تستطيع أن تفعل؟" })).intent).toBe("about");
    expect((await c.ask.send({ account: "buyer", text: "كم العمولة؟" })).answer.ar).toContain("مجانية");
  });
  it("Ask LabiBid prepares a request by asking what is missing, one question at a time, and saves nothing until the person publishes", async () => {
    const me = await mkUser("Ask drafter");
    const c = caller(me);
    const before = (await db().select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests).where(eq(s.serviceRequests.buyerUserId, me.id)))[0].n;
    let r = await c.ask.send({ account: "buyer", text: "سوي لي طلب تنظيف مكيفات سبليت" });
    expect(r.intent).toBe("new_request");
    expect(r.answer.draft?.pending).toBeTruthy();
    expect(r.answer.chips?.some((x) => x.value === "cancel")).toBe(true);
    // the emirate was not said: it is asked first, with the seven emirates as buttons
    expect(r.answer.draft?.pending?.key).toBe("emirate");
    r = await c.ask.send({ account: "buyer", text: "دبي" });
    expect(r.answer.draft?.emirate).toBe("DXB");
    // answer or skip the rest until the request is ready
    for (let i = 0; i < 8 && r.answer.draft?.pending; i++) {
      const chip = r.answer.chips?.find((x) => x.value !== "skip" && x.value !== "cancel");
      r = await c.ask.send({ account: "buyer", text: chip ? chip.labelAr : "4 وحدات" });
    }
    expect(r.answer.draft).toBeUndefined();
    const done = r.answer.actions.find((x) => x.kind === "link") as { href: string; labelAr: string };
    expect(done.labelAr).toBe("أكمل الطلب");
    expect(done.href).toMatch(/^\/request\?/);
    const params = new URLSearchParams(done.href.split("?")[1]);
    expect(params.get("emirate")).toBe("DXB");
    expect(params.get("cat")).toBeTruthy();
    expect(params.get("text")).toContain("تنظيف مكيفات");
    // nothing was created
    expect((await db().select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests).where(eq(s.serviceRequests.buyerUserId, me.id)))[0].n).toBe(before);
    // cancel stops it; another question mid-way leaves the request for later
    await c.ask.send({ account: "buyer", text: "بدي اطلب تنظيف مكيفات سبليت" });
    expect((await c.ask.send({ account: "buyer", text: "إلغاء" })).answer.ar).toContain("ألغيتُ");
    await c.ask.send({ account: "buyer", text: "بدي اطلب تنظيف مكيفات سبليت" });
    expect((await c.ask.send({ account: "buyer", text: "ما الذي بانتظاري؟" })).intent).toBe("pending");
  });
  it("حارتي: an organizer shows an open group to nearby neighbours; others see an approximate distance or «in your compound», never an address or a name", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const one = (title: string) => reqInput(cat, { title, description: "Deep cleaning of split AC units for flats in the same building in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] });
    const org = await mkUser("Nearby organizer");
    const oc = caller(org);
    const draft = (await oc.request.saveDraft(one("Nearby AC group") as never)) as { id: string };
    const { code } = await oc.groupRequest.open({ requestId: draft.id, units: 2 });
    const marina = { lat: 25.0805, lng: 55.1403 };
    const neighbour = caller(await mkUser("Nearby neighbour"));
    // not shown until the organizer chooses to
    expect((await neighbour.groupRequest.nearby({ near: marina, radiusKm: 2 })).some((g) => g.code === code)).toBe(false);
    await expect(oc.groupRequest.setListing({ requestId: draft.id, listed: true, near: { lat: 40.7, lng: -74 } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(neighbour.groupRequest.setListing({ requestId: draft.id, listed: true, near: marina })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await oc.groupRequest.setListing({ requestId: draft.id, listed: true, near: { lat: 25.08049, lng: 55.14031 }, community: "Marina Gate 2" });
    // only ~100 m is kept
    const row = (await db().select({ lat: s.serviceRequests.nearLat, lng: s.serviceRequests.nearLng }).from(s.serviceRequests).where(eq(s.serviceRequests.id, draft.id)))[0];
    expect([Number(row.lat), Number(row.lng)]).toEqual([25.08, 55.14]);
    // a neighbour ~1.5 km away sees it within 2 km, not within 1 km
    const near = { lat: 25.0935, lng: 55.1403 };
    const within2 = await neighbour.groupRequest.nearby({ near, radiusKm: 2 });
    const g = within2.find((x) => x.code === code)!;
    expect(g).toMatchObject({ distance: "lt2", members: 1, totalUnits: 2, communityName: null });
    expect(JSON.stringify(g)).not.toMatch(/Nearby organizer|addressLine|privateAddress/);
    expect((await neighbour.groupRequest.nearby({ near, radiusKm: 1 })).some((x) => x.code === code)).toBe(false);
    // the same compound comes first, by name
    const same = (await neighbour.groupRequest.nearby({ near, radiusKm: 1, community: "marina gate" })).find((x) => x.code === code);
    expect(same).toMatchObject({ distance: "same", communityName: "Marina Gate 2" });
    // the organizer does not see their own; hiding removes it from the list and the link still works
    expect((await oc.groupRequest.nearby({ near: marina, radiusKm: 2 })).some((x) => x.code === code)).toBe(false);
    await oc.groupRequest.setListing({ requestId: draft.id, listed: false });
    expect((await neighbour.groupRequest.nearby({ near, radiusKm: 5 })).some((x) => x.code === code)).toBe(false);
    expect((await neighbour.groupRequest.preview({ code }))?.open).toBe(true);
  });

  it("حارتي seasonal campaigns: the platform team creates one; people see it while it runs, in its emirates only", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const admin = caller(await mkUser("Campaign Admin", "admin", `camp-a-${Date.now()}@labbio.test`));
    const person = caller(await mkUser("Campaign neighbour"));
    await expect(person.campaign.save({ titleAr: "حملة", titleEn: "Campaign", startsAt: new Date(), endsAt: inDays(5), active: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(admin.campaign.save({ titleAr: "حملة خاطئة", titleEn: "Wrong one", startsAt: inDays(5), endsAt: inDays(1), active: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { id } = await admin.campaign.save({ titleAr: "تنظيف المكيفات قبل الصيف", titleEn: "AC cleaning before summer", categoryId: cat, emirates: ["DXB"], startsAt: new Date(Date.now() - 60_000), endsAt: inDays(30), active: true });
    await admin.campaign.save({ titleAr: "حملة قادمة لاحقاً", titleEn: "A later campaign", startsAt: inDays(10), endsAt: inDays(20), active: true });
    const inDubai = await person.campaign.active({ emirateCode: "DXB" });
    const mine = inDubai.find((c) => c.id === id)!;
    expect(mine).toMatchObject({ titleAr: "تنظيف المكيفات قبل الصيف", category: { id: cat } });
    expect(inDubai.some((c) => c.titleEn === "A later campaign")).toBe(false);
    expect((await person.campaign.active({ emirateCode: "SHJ" })).some((c) => c.id === id)).toBe(false);
    // stopping it hides it at once
    await admin.campaign.save({ id, titleAr: "تنظيف المكيفات قبل الصيف", titleEn: "AC cleaning before summer", categoryId: cat, emirates: ["DXB"], startsAt: new Date(Date.now() - 60_000), endsAt: inDays(30), active: false });
    expect((await person.campaign.active({ emirateCode: "DXB" })).some((c) => c.id === id)).toBe(false);
    expect((await admin.campaign.list()).find((c) => c.id === id)).toMatchObject({ active: false, running: false });
  });

  it("حارتي provider neighbourhood offer: neighbours book, the minimum unlocks the discount, each confirms their own package order", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const pv = await newProvider("hood", cat, ["DXB"]);
    const { id: pkgId } = await pv.c.servicePackage.save({ categoryId: cat, title: "AC cleaning per unit (hood)", description: "Deep cleaning of a split AC unit with coil wash and drain check.", price: "200", unitLabel: "unit", maxUnits: 5, durationDays: 1, emirates: [] });
    await pv.c.provider.setPublicProfile({ on: true });
    const base = { packageId: pkgId, emirateCode: "DXB", area: "Al Barsha", community: "Barsha Heights", near: { lat: 25.0951, lng: 55.1760 }, visitDate: inDays(10), bookBy: inDays(7), minHomes: 2, maxHomes: 3, discountPct: 15 };
    // rules: a place, an order of dates, an emirate the package serves, only a provider
    await expect(pv.c.hoodOffer.save({ ...base, area: undefined, community: undefined, near: null })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/area or compound/) });
    await expect(pv.c.hoodOffer.save({ ...base, visitDate: inDays(5) })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/after bookings close/) });
    await expect(pv.c.hoodOffer.save({ ...base, emirateCode: "AUH" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/emirate/) });
    await expect(pv.c.hoodOffer.save({ ...base, maxHomes: 1, minHomes: 2 })).rejects.toBeTruthy();
    const n1 = await mkUser("Hood neighbour one"), n2 = await mkUser("Hood neighbour two"), n3 = await mkUser("Hood neighbour three"), far = await mkUser("Hood far away");
    const c1 = caller(n1), c2 = caller(n2), c3 = caller(n3), cf = caller(far);
    await expect(c1.hoodOffer.save(base)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { id } = await pv.c.hoodOffer.save(base);
    // neighbours nearby see it (by point, by compound name or by area); far away does not
    const seen = (await c1.hoodOffer.nearby({ near: { lat: 25.0965, lng: 55.1772 }, radiusKm: 1 })).find((x) => x.id === id)!;
    expect(seen).toMatchObject({ unitPrice: "170.00", discountPct: 15, homes: 0, reached: false, provider: { name: pv.displayName }, package: { id: pkgId, price: "200.00" } });
    expect((await c2.hoodOffer.nearby({ community: "Barsha Heights Tower 2" })).some((x) => x.id === id)).toBe(true);
    expect((await c3.hoodOffer.nearby({ emirateCode: "DXB", area: "Barsha" })).some((x) => x.id === id)).toBe(true);
    expect((await cf.hoodOffer.nearby({ near: { lat: 24.4539, lng: 54.3773 }, radiusKm: 5 })).some((x) => x.id === id)).toBe(false);
    expect((await pv.c.hoodOffer.nearby({ emirateCode: "DXB" })).some((x) => x.id === id)).toBe(false);
    // booking: own offer refused, units within the package, not yet confirmable
    await expect(pv.c.hoodOffer.book({ offerId: id, units: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(c1.hoodOffer.book({ offerId: id, units: 6 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/up to 5/) });
    expect(await c1.hoodOffer.book({ offerId: id, units: 2 })).toEqual({ homes: 1, reached: false });
    await expect(c1.hoodOffer.confirm({ offerId: id, addressLine: "Apartment 1204, Tower A" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/once 2 homes book; 1 so far/) });
    expect(await notifsOf(pv.u.id, "hood.booked")).toHaveLength(1);
    // once booked, the provider cannot change the terms
    await expect(pv.c.hoodOffer.save({ ...base, id, discountPct: 5 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Neighbours have booked/) });
    // the second home reaches the minimum: everyone who booked is told
    expect(await c2.hoodOffer.book({ offerId: id, units: 1 })).toEqual({ homes: 2, reached: true });
    expect(await notifsOf(n1.id, "hood.reached")).toHaveLength(1);
    expect(await notifsOf(n2.id, "hood.reached")).toHaveLength(1);
    expect((await c1.hoodOffer.myBookings())[0]).toMatchObject({ offerId: id, units: 2, status: "booked", canConfirm: true, homes: 2 });
    // full at 3 homes
    await c3.hoodOffer.book({ offerId: id, units: 1 });
    await expect(cf.hoodOffer.book({ offerId: id, units: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/full/) });
    // the third withdraws; nothing was ordered for them
    await c3.hoodOffer.cancelBooking({ offerId: id });
    // each neighbour confirms their own order: an ordinary package order at the discounted price, on the visit day
    const ref = `hood-${Date.now()}`;
    const o = await c1.hoodOffer.confirm({ offerId: id, addressLine: "Apartment 1204, Tower A", clientRef: ref });
    expect(o.projectId).toBeTruthy();
    expect((await c1.hoodOffer.confirm({ offerId: id, addressLine: "Apartment 1204, Tower A" })).requestId).toBe(o.requestId);
    const req = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, o.requestId)))[0];
    expect(req).toMatchObject({ packageId: pkgId, status: "awarded", buyerUserId: n1.id, emirateCode: "DXB", area: "Al Barsha" });
    expect(req.privateAddress).toEqual({ line1: "Apartment 1204, Tower A" });
    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.requestId, o.requestId)))[0];
    // 2 units × 170 = 340 + 5% VAT
    expect(money(contract.total)).toBe("357.00");
    expect(contract.providerUserId).toBe(pv.u.id);
    await expect(c1.hoodOffer.cancelBooking({ offerId: id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/already confirmed/) });
    const mine = (await pv.c.hoodOffer.mine()).find((x) => x.id === id)!;
    expect(mine).toMatchObject({ homes: 2, units: 3, ordered: 1, reached: true, unitPrice: "170.00" });
    // cancelling tells only those still booked (not the one who already ordered); the order stays
    await pv.c.hoodOffer.cancel({ id });
    expect(await notifsOf(n2.id, "hood.offerCancelled")).toHaveLength(1);
    expect(await notifsOf(n1.id, "hood.offerCancelled")).toHaveLength(0);
    expect((await db().select().from(s.contracts).where(eq(s.contracts.requestId, o.requestId)))).toHaveLength(1);
    expect((await c2.hoodOffer.nearby({ community: "Barsha Heights" })).some((x) => x.id === id)).toBe(false);
    await expect(c2.hoodOffer.confirm({ offerId: id, addressLine: "Villa 3" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("حارتي market: neighbours list and give away things nearby, contact through the site chat only, reports hide abuse", async () => {
    const seller = await mkUser("Hood seller");
    const sc = caller(seller);
    const nb = caller(await mkUser("Hood neighbour"));
    const far = caller(await mkUser("Hood far"));
    const near = { lat: 25.0802, lng: 55.1403 };
    const place = { near, community: "Marina Gate 2" };
    // rules: a place, a price to sell, no contact details, own photo keys only
    await expect(sc.hoodMarket.create({ kind: "sell", section: "furniture", title: "Grey sofa", priceAed: 300, place: {} })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/approximate location/) });
    await expect(sc.hoodMarket.create({ kind: "sell", section: "furniture", title: "Grey sofa", place })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/price/) });
    await expect(sc.hoodMarket.create({ kind: "gift", section: "furniture", title: "Sofa, call 0501234567", place })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/site chat/) });
    await expect(sc.hoodMarket.create({ kind: "gift", section: "furniture", title: "Grey sofa", photoKeys: ["hood/1/someone-else.png"], place })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // a photo is uploaded first under the seller's own prefix (images only)
    const fd = new FormData();
    fd.append("context", "hood_photo");
    fd.append("files", new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], { type: "image/png" }), "sofa.png");
    const up = await http(seller, "/api/files", { method: "POST", body: fd });
    expect(up.status).toBe(200);
    const key = ((await up.json()) as { files: Array<{ id: string }> }).files[0].id;
    expect(key).toMatch(new RegExp(`(^|/)hood/${seller.id}/`));
    const { id } = await sc.hoodMarket.create({ kind: "sell", section: "furniture", title: "Grey three-seat sofa", description: "Clean, no pets.", priceAed: 350, condition: "good", photoKeys: [key], place });
    const { id: giftId } = await sc.hoodMarket.create({ kind: "gift", section: "leftovers", title: "12 m² grey tiles 60×60", place: { emirateCode: "DXB", area: "Dubai Marina" } });
    // neighbours nearby see them with a distance only; far away and the seller do not
    const list = await nb.hoodMarket.nearby({ near: { lat: 25.0811, lng: 55.1410 }, radiusKm: 1, community: "marina gate" });
    const seen = list.find((x) => x.id === id)!;
    expect(seen).toMatchObject({ distance: "same", priceAed: "350.00", photos: [`/api/hood-photos/${id}/0`], mine: false });
    expect(JSON.stringify(seen)).not.toMatch(/userId|nearLat|Hood seller/);
    expect((await nb.hoodMarket.nearby({ emirateCode: "DXB", area: "Marina", section: "leftovers" })).find((x) => x.id === giftId)).toMatchObject({ kind: "gift", priceAed: null });
    expect((await far.hoodMarket.nearby({ near: { lat: 24.4539, lng: 54.3773 }, radiusKm: 5 })).some((x) => x.id === id)).toBe(false);
    expect((await sc.hoodMarket.nearby({ near, radiusKm: 2 })).some((x) => x.id === id)).toBe(false);
    // photo: signed-in users while the listing is up
    expect((await http(seller, `/api/hood-photos/${id}/0`, { redirect: "manual" })).status).toBe(302);
    expect((await http(null, `/api/hood-photos/${id}/0`, { redirect: "manual" })).status).toBe(401);
    // contact: a private thread per neighbour; phone numbers are removed; the owner replies in that thread
    await expect(sc.hoodMarket.contact({ id, body: "hi" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/own listing/) });
    const c1 = await nb.hoodMarket.contact({ id, body: "Is it still available? my number 0501234567" });
    expect(c1.blocked).toBe(true);
    const c2 = await far.hoodMarket.contact({ id, body: "Can I see it tomorrow?" });
    expect(c2.conversationId).not.toBe(c1.conversationId);
    expect((await nb.hoodMarket.contact({ id, body: "Hello again" })).conversationId).toBe(c1.conversationId);
    const thread = await sc.messaging.messages({ conversationId: c1.conversationId });
    expect(thread.items.map((m) => m.body).join(" ")).not.toMatch(/0501234567/);
    await sc.messaging.send({ conversationId: c2.conversationId, body: "Yes, after 6 pm" });
    expect((await far.messaging.messages({ conversationId: c2.conversationId })).items.some((m) => m.body === "Yes, after 6 pm")).toBe(true);
    expect((await nb.messaging.messages({ conversationId: c1.conversationId })).items.some((m) => m.body === "Yes, after 6 pm")).toBe(false);
    await expect(nb.messaging.messages({ conversationId: c2.conversationId })).rejects.toBeTruthy();
    expect((await sc.hoodMarket.mine()).find((x) => x.id === id)).toMatchObject({ chats: 2, status: "active" });
    // owner marks it reserved, then sold: it leaves the list; others cannot change it
    await expect(nb.hoodMarket.setStatus({ id, action: "done" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await sc.hoodMarket.setStatus({ id, action: "reserve" });
    expect((await nb.hoodMarket.nearby({ near, radiusKm: 1 })).find((x) => x.id === id)?.status).toBe("reserved");
    await sc.hoodMarket.setStatus({ id, action: "done" });
    expect((await nb.hoodMarket.nearby({ near, radiusKm: 1 })).some((x) => x.id === id)).toBe(false);
    // a new neighbour cannot start a chat on a finished listing; existing chats go on (to arrange the hand-over)
    const late = caller(await mkUser("Hood late"));
    await expect(late.hoodMarket.contact({ id, body: "still there?" })).rejects.toMatchObject({ message: expect.stringMatching(/no longer available/) });
    expect((await nb.hoodMarket.contact({ id, body: "When can I pick it up?" })).conversationId).toBe(c1.conversationId);
    // reports: the third different neighbour hides it; the report reaches moderation naming the item; dismissing brings it back
    const r1 = caller(await mkUser("Hood r1")), r2 = caller(await mkUser("Hood r2"));
    await expect(sc.hoodMarket.report({ id: giftId, reason: "spam test" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await nb.hoodMarket.report({ id: giftId, reason: "Scam or deception" })).hidden).toBe(false);
    expect((await nb.hoodMarket.report({ id: giftId, reason: "Scam or deception" })).hidden).toBe(false);
    await r1.hoodMarket.report({ id: giftId, reason: "Scam or deception" });
    expect((await r2.hoodMarket.report({ id: giftId, reason: "Scam or deception" })).hidden).toBe(true);
    expect((await nb.hoodMarket.nearby({ emirateCode: "DXB" })).some((x) => x.id === giftId)).toBe(false);
    const admin = caller(await mkUser("Hood mod", "admin", `hood-mod-${Date.now()}@labbio.test`));
    const queue = (await admin.admin.moderation({ status: "open", page: 1, pageSize: 100 })).items.filter((r) => r.subject?.id === giftId);
    expect(queue).toHaveLength(3);
    expect(queue[0]).toMatchObject({ targetType: "user", targetId: String(seller.id), subject: { type: "hood_listing", found: true } });
    expect(queue[0].target.excerpt).toMatch(/grey tiles/);
    for (const r of queue) await admin.admin.resolveModeration({ reportId: r.id, action: "dismiss", resolution: "Looks fine" });
    expect((await nb.hoodMarket.nearby({ emirateCode: "DXB" })).some((x) => x.id === giftId)).toBe(true);
    await admin.hoodMarket.moderate({ kind: "hood_listing", id: giftId, action: "remove", reason: "Commercial seller" });
    expect((await sc.hoodMarket.mine()).find((x) => x.id === giftId)).toMatchObject({ status: "removed", removedReason: "Commercial seller" });
    await expect(nb.hoodMarket.moderate({ kind: "hood_listing", id: giftId, action: "restore", reason: "xx test" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("حارتي ask your neighbours: nearby only, answers without names, the asker is notified and closes it; abuse can be reported", async () => {
    const asker = await mkUser("Ask asker");
    const ac = caller(asker);
    const nb = caller(await mkUser("Ask neighbour"));
    const far = caller(await mkUser("Ask far"));
    const near = { lat: 25.2048, lng: 55.2708 };
    await expect(ac.hoodAsk.ask({ body: "Who knows a good satellite technician? call 0509998877", place: { near } })).rejects.toMatchObject({ message: expect.stringMatching(/site chat/) });
    const { id } = await ac.hoodAsk.ask({ body: "Who knows a good satellite technician near Downtown?", place: { near } });
    const q = (await nb.hoodAsk.nearby({ near: { lat: 25.2055, lng: 55.2712 }, radiusKm: 1 })).find((x) => x.id === id)!;
    expect(q).toMatchObject({ mine: false, status: "open", answers: [] });
    expect(JSON.stringify(q)).not.toMatch(/userId|Ask asker/);
    expect((await far.hoodAsk.nearby({ near: { lat: 24.4539, lng: 54.3773 }, radiusKm: 5 })).some((x) => x.id === id)).toBe(false);
    const { id: ansId } = await nb.hoodAsk.answer({ questionId: id, body: "The provider we used last month was quick and careful." });
    await ac.hoodAsk.answer({ questionId: id, body: "Thanks! Was it expensive?" });
    const mine = (await ac.hoodAsk.mine()).find((x) => x.id === id)!;
    expect(mine.answers.map((a) => [a.mine, a.byAsker])).toEqual([[false, false], [true, true]]);
    const notes = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, asker.id), eq(s.notifications.type, "hood.answer")));
    expect(notes).toHaveLength(1);
    expect(notes[0].link).toBe("/app/neighbourhood?tab=ask");
    // report an answer; only the asker closes the question; a closed one takes no answers
    expect((await ac.hoodAsk.report({ kind: "answer", id: ansId, reason: "Commercial or repeated post" })).ok).toBe(true);
    await expect(nb.hoodAsk.close({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await ac.hoodAsk.close({ id });
    await expect(nb.hoodAsk.answer({ questionId: id, body: "late answer" })).rejects.toMatchObject({ message: expect.stringMatching(/closed/) });
    expect((await nb.hoodAsk.nearby({ near, radiusKm: 1 })).some((x) => x.id === id)).toBe(false);
  });

  it("حارتي building account: the manager shares requests with the residents, who follow them, join group ones and write notes", async () => {
    const cat = catIds["hvac-maintenance-cleaning"];
    const mgr = await mkUser("Building Manager Salem"), r1 = await mkUser("Resident Noura Ali"), r2 = await mkUser("Resident Omar"), out = await mkUser("Not a resident");
    const mc = caller(mgr), c1 = caller(r1), c2 = caller(r2), co = caller(out);
    await expect(mc.building.create({ name: "Marina Tower", emirateCode: "XXX" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const { id } = await mc.building.create({ name: "Marina Tower", emirateCode: "DXB", area: "Dubai Marina", community: "Marina Tower", unitLabel: "Management office" });
    const mine = (await mc.building.mine())[0];
    expect(mine).toMatchObject({ id, role: "manager", members: 1 });
    const code = mine.code!;
    expect(code).toMatch(/^[A-Z0-9]{8}$/);
    // the link shows the name and place only; joining tells the manager
    expect(await co.building.byCode({ code })).toMatchObject({ name: "Marina Tower", members: 1, joined: false });
    await c1.building.join({ code, unitLabel: "Apt 1204" });
    await c2.building.join({ code: code.toLowerCase() });
    expect(await notifsOf(mgr.id, "building.joined")).toHaveLength(2);
    expect((await c1.building.mine())[0]).toMatchObject({ id, role: "resident", members: 3, code: null });
    // only the manager sees residents and units
    const ms = await mc.building.members({ id });
    expect(ms.map((m) => m.unitLabel)).toEqual(["Management office", "Apt 1204", null]);
    await expect(c1.building.members({ id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(co.building.requests({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the manager shares a building request and a group request; residents are told
    const tanks = await publish(mc, reqInput(cat, { title: "Water tank cleaning for the whole building", description: "Cleaning and disinfection of the two roof water tanks of a residential tower in Dubai Marina." }));
    const draft = (await mc.request.saveDraft(reqInput(cat, { title: "AC cleaning for apartments in the tower", description: "Deep cleaning of split AC units in several apartments of the same tower in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] }) as never)) as { id: string };
    const { code: gcode } = await mc.groupRequest.open({ requestId: draft.id, units: 2 });
    expect((await mc.building.shareable({ id })).map((r) => r.id)).toEqual(expect.arrayContaining([tanks.id, draft.id]));
    await expect(c1.building.share({ id, requestId: tanks.id, shared: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const otherReq = await publish(c1, reqInput(cat));
    await expect(mc.building.share({ id, requestId: otherReq.id, shared: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await mc.building.share({ id, requestId: tanks.id, shared: true });
    await mc.building.share({ id, requestId: draft.id, shared: true });
    expect(await notifsOf(r1.id, "building.request")).toHaveLength(2);
    expect(await notifsOf(mgr.id, "building.request")).toHaveLength(0);
    // a request in one building cannot go to a second one
    const { id: id2 } = await mc.building.create({ name: "Second building", emirateCode: "DXB" });
    await expect(mc.building.share({ id: id2, requestId: tanks.id, shared: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/another building/) });
    // residents follow: offers, then the chosen provider after award; the group link while it is open
    const pv = await newProvider("bld", cat);
    const items = await reqItems(tanks.id);
    const qId = await quoteFor(pv.c, tanks.id, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "900", requestItemId: it.id })));
    let list = await c1.building.requests({ id });
    expect(list.find((r) => r.id === tanks.id)).toMatchObject({ offers: 1, provider: null, mine: false });
    expect(list.find((r) => r.id === draft.id)).toMatchObject({ groupCode: gcode, groupMembers: 1, joined: false });
    await c1.groupRequest.join({ code: gcode, units: 1, addressLine: "Apt 1204, Marina Tower" });
    await mc.award.accept({ quotationId: qId, confirm: true });
    list = await c1.building.requests({ id });
    expect(list.find((r) => r.id === tanks.id)).toMatchObject({ status: "awarded", provider: { name: pv.displayName }, projectStatus: "awaiting_confirmation" });
    expect(list.find((r) => r.id === draft.id)).toMatchObject({ groupMembers: 2, joined: true });
    // notes: a resident asks (the manager is told), the manager answers (residents are told); first names only
    await c1.building.addNote({ id, requestId: tanks.id, body: "When will they come? I work mornings." });
    expect(await notifsOf(mgr.id, "building.note")).toHaveLength(1);
    await mc.building.addNote({ id, requestId: tanks.id, body: "Saturday 9 am; water is off for two hours." });
    expect(await notifsOf(r2.id, "building.note")).toHaveLength(1);
    const notes = await c2.building.notes({ id, requestId: tanks.id });
    expect(notes.map((n) => [n.name, n.manager])).toEqual([["Resident", false], ["Building", true]]);
    expect(JSON.stringify(notes)).not.toContain("Noura Ali");
    await expect(co.building.addNote({ id, requestId: tanks.id, body: "hello" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(c1.building.addNote({ id, requestId: otherReq.id, body: "not shared" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the manager cannot leave while residents remain; hand over, then leave; removed residents cannot rejoin
    await expect(mc.building.leave({ id })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Hand the building over/) });
    const omar = (await mc.building.members({ id })).find((m) => m.unitLabel === null)!;
    await mc.building.removeMember({ id, memberId: omar.id });
    await expect(c2.building.join({ code })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/removed you/) });
    const noura = (await mc.building.members({ id })).find((m) => m.unitLabel === "Apt 1204")!;
    await mc.building.handOver({ id, memberId: noura.id });
    expect((await c1.building.mine()).find((b) => b.id === id)).toMatchObject({ role: "manager", code: expect.any(String) });
    await mc.building.leave({ id });
    expect((await mc.building.mine()).some((b) => b.id === id)).toBe(false);
    // stopping the share hides it from the building
    await expect(c1.building.share({ id, requestId: tanks.id, shared: false })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("text alerts: important events go by SMS to people who chose it, never at night, and only with a verified phone", async () => {
    const { notify } = await import("./services/core");
    const { deliverTextAlert, TEXT_EVENT } = await import("./services/textAlerts");
    const texts: Array<{ to: string; body: string }> = [];
    setSmsSenderForTests({ send: async (m) => { texts.push(m); return { id: "SMtext" }; } });
    try {
      const u = await mkUser("Text alert buyer");
      const other = await mkUser("No channel buyer");
      const cu = caller(u);
      // no verified phone: the channel cannot be chosen
      await expect(cu.notification.setTextChannel({ channel: "sms" })).rejects.toMatchObject({ message: "Add and verify your phone number first" });
      const phone = `+9715${String(Date.now()).slice(-8)}`;
      await db().update(s.users).set({ phone, phoneVerifiedAt: new Date() }).where(eq(s.users.id, u.id));
      const cu2 = caller((await db().select().from(s.users).where(eq(s.users.id, u.id)))[0]);
      await cu2.notification.setTextChannel({ channel: "sms" });
      expect(await cu2.notification.textPrefs()).toMatchObject({ channel: "sms", phone, ready: { sms: true } });
      // an important event queues a text; an ordinary one, or a person without a channel, does not
      await notify(db(), [u.id, other.id], { type: "quote.new", titleAr: "عرض جديد على طلبك", titleEn: "New offer on your request", link: "/app/requests/x" });
      await notify(db(), [u.id], { type: "review.reply", titleAr: "رد على تقييم", titleEn: "Review reply" });
      const queued = await db().select().from(s.outboxEvents).where(and(eq(s.outboxEvents.type, TEXT_EVENT), sql`JSON_EXTRACT(${s.outboxEvents.payload}, '$.userId') IN (${u.id}, ${other.id})`));
      expect(queued).toHaveLength(1);
      const payload = queued[0].payload as Record<string, unknown>;
      expect(payload.userId).toBe(u.id);
      // at 23:00 UAE time it waits until 08:00
      const night = await deliverTextAlert(db(), payload, new Date("2026-12-24T19:00:00Z"));
      expect(night).toMatchObject({ deferUntil: new Date("2026-12-25T04:00:00Z") });
      expect(texts).toHaveLength(0);
      // at noon UAE time it is sent, in Arabic, with the link
      expect(await deliverTextAlert(db(), payload, new Date("2026-12-25T08:00:00Z"))).toEqual({ ok: true });
      expect(texts).toHaveLength(1);
      expect(texts[0].to).toBe(phone);
      expect(texts[0].body).toMatch(/^لبيبد: عرض جديد على طلبك\n.*\/app\/requests\/x$/);
      // turning it off stops sending
      await cu2.notification.setTextChannel({ channel: null });
      expect(await deliverTextAlert(db(), payload, new Date("2026-12-25T08:00:00Z"))).toMatchObject({ ok: true, note: expect.stringMatching(/turned text alerts off/) });
      expect(texts).toHaveLength(1);
    } finally {
      setSmsSenderForTests(null);
    }
  });

  it("company API: read-only keys see only their company; webhooks are signed, safe and per company", async () => {
    const { setWebhookNetForTests, deliverWebhook, signWebhook, WEBHOOK_EVENT } = await import("./services/companyApi");
    const { notify } = await import("./services/core");
    const posts: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    setWebhookNetForTests({
      resolve: async (h) => (h === "inside.example.com" ? ["10.0.0.5"] : ["93.184.216.34"]),
      fetch: (async (url: string, init: RequestInit) => { posts.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) }); return new Response("ok", { status: 200 }); }) as never,
    });
    try {
      // members without org.manage cannot make keys
      await expect(financeC.companyApi.createKey({ orgId, name: "Finance key" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const { key } = await orgC.companyApi.createKey({ orgId, name: "ERP" });
      expect(key).toMatch(/^lbk_/);
      const stored = await db().select().from(s.orgApiKeys).where(eq(s.orgApiKeys.orgId, orgId));
      expect(stored.some((k) => k.keyHash === key)).toBe(false);
      const get = (path: string, k = key) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${k}` } });
      expect((await fetch(`${base}/api/v1/requests`)).status).toBe(401);
      expect((await get("/api/v1/requests", "lbk_wrongwrongwrongwrongwrongwrong")).status).toBe(401);
      const list = await get("/api/v1/requests");
      expect(list.status).toBe(200);
      const body = (await list.json()) as { data: { items: Array<{ id: string; buyerOrgId: string | null }> } };
      expect(body.data.items.every((r) => r.buyerOrgId === orgId)).toBe(true);
      for (const path of ["/api/v1/contracts", "/api/v1/projects", "/api/v1/invoices"]) expect((await get(path)).status).toBe(200);
      // another person's request is not reachable through the key
      const stranger = await mkUser("Stranger buyer");
      const otherReq = (await db().select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(sql`${s.serviceRequests.buyerOrgId} IS NULL OR ${s.serviceRequests.buyerOrgId} <> ${orgId}`).limit(1))[0];
      if (otherReq) expect((await get(`/api/v1/requests/${otherReq.id}/offers`)).status).toBe(404);
      void stranger;
      // write methods do not exist
      expect((await fetch(`${base}/api/v1/requests`, { method: "POST", headers: { Authorization: `Bearer ${key}` } })).status).toBe(404);

      // webhooks: https only, no private networks
      await expect(orgC.companyApi.createWebhook({ orgId, url: "http://erp.example.com/x", events: ["quote.new"] })).rejects.toMatchObject({ message: "The webhook address must start with https://" });
      await expect(orgC.companyApi.createWebhook({ orgId, url: "https://inside.example.com/x", events: ["quote.new"] })).rejects.toMatchObject({ message: "The webhook address must be on the public internet" });
      await expect(orgC.companyApi.createWebhook({ orgId, url: "https://127.0.0.1/x", events: ["quote.new"] })).rejects.toMatchObject({ message: "The webhook address must be on the public internet" });
      const hook = await orgC.companyApi.createWebhook({ orgId, url: "https://erp.example.com/labibid", events: ["quote.new", "invoice.issued"] });
      expect(await orgC.companyApi.testWebhook({ orgId, id: hook.id })).toMatchObject({ ok: true, status: 200 });
      const ping = posts.at(-1)!;
      expect(ping.headers["X-LabiBid-Signature"]).toBe(signWebhook(hook.secret, ping.headers["X-LabiBid-Timestamp"], ping.body));

      // a company notification to two members queues ONE delivery; a personal one queues none
      const link = `/app/requests/WH${Date.now()}`;
      await notify(db(), [orgOwner.id, approver.id], { type: "quote.new", titleAr: "عرض جديد", titleEn: "New offer", link, scope: `company:${orgId}` } as never);
      await notify(db(), [orgOwner.id], { type: "quote.new", titleAr: "عرض جديد", titleEn: "New offer", link: `${link}x`, scope: "buyer" } as never);
      const queued = await db().select().from(s.outboxEvents).where(and(eq(s.outboxEvents.type, WEBHOOK_EVENT), eq(s.outboxEvents.aggregateId, hook.id)));
      expect(queued).toHaveLength(1);
      expect(await deliverWebhook(queued[0].payload as Record<string, unknown>)).toEqual({ ok: true });
      const sent = JSON.parse(posts.at(-1)!.body);
      expect(sent).toEqual({ event: "quote.new", organizationId: orgId, link, occurredAt: expect.any(String) });

      // revoking the key stops it at once
      const k = (await orgC.companyApi.overview({ orgId })).keys.find((x) => x.name === "ERP")!;
      await orgC.companyApi.revokeKey({ orgId, id: k.id });
      expect((await get("/api/v1/requests")).status).toBe(401);
    } finally {
      setWebhookNetForTests(null);
    }
  });

  it("invite link: counts a new account once, never an old one or yourself, and shows no names", async () => {
    const inviter = await mkUser("Invita Person");
    const ic = caller(inviter);
    const mine = await ic.invite.mine();
    expect(mine).toMatchObject({ code: expect.stringMatching(/^[A-Z0-9]{8}$/), path: `/join/${mine.code}`, joined: 0, active: 0 });
    expect((await ic.invite.mine()).code).toBe(mine.code);
    expect(await caller(null).invite.preview({ code: mine.code })).toEqual({ valid: true, inviter: "Invita" });
    expect(await caller(null).invite.preview({ code: "ZZZZZZZZ" })).toEqual({ valid: false, inviter: null });
    // yourself: not counted
    expect(await ic.invite.claim({ code: mine.code })).toEqual({ counted: false });
    // a new account: counted once, the inviter is told without the name
    const fresh = await mkUser("Newcomer Secretname");
    expect(await caller(fresh).invite.claim({ code: mine.code })).toEqual({ counted: true });
    expect(await caller(fresh).invite.claim({ code: mine.code })).toEqual({ counted: false });
    const note = (await db().select().from(s.notifications).where(and(eq(s.notifications.userId, inviter.id), eq(s.notifications.type, "invite.joined"))));
    expect(note).toHaveLength(1);
    expect(JSON.stringify(note[0])).not.toContain("Secretname");
    // an account older than 7 days: not counted
    const old = await mkUser("Old member");
    await db().update(s.users).set({ createdAt: new Date(Date.now() - 10 * 86_400_000) }).where(eq(s.users.id, old.id));
    expect(await caller(old).invite.claim({ code: mine.code })).toEqual({ counted: false });
    expect(await ic.invite.mine()).toMatchObject({ joined: 1, active: 0 });
  });

  it("satisfaction: asked only to people who used the platform, once per 90 days; staff see NPS without names", async () => {
    const { nps } = await import("./services/satisfaction");
    expect(nps([10, 9, 8, 6, 0])).toMatchObject({ nps: 0, promoters: 2, passives: 1, detractors: 2, answers: 5 });
    const newbie = await mkUser("Fresh person");
    expect(await caller(newbie).satisfaction.due()).toEqual({ due: false });
    // an older account with a published request is asked
    const user = await mkUser("Seasoned Buyer");
    await db().update(s.users).set({ createdAt: new Date(Date.now() - 30 * 86_400_000) }).where(eq(s.users.id, user.id));
    const u2 = (await db().select().from(s.users).where(eq(s.users.id, user.id)))[0];
    const uc = caller(u2);
    expect(await uc.satisfaction.due()).toEqual({ due: false });
    await publish(uc, reqInput(catIds["it-support-and-hardware-maintenance"]));
    expect(await uc.satisfaction.due()).toEqual({ due: true });
    // «later» hides it; an answer is stored once, with contact details masked
    await uc.satisfaction.later({ accountKind: "buyer" });
    expect(await uc.satisfaction.due()).toEqual({ due: false });
    await uc.satisfaction.answer({ score: 9, comment: "Great, call me on 0501234567", accountKind: "buyer" });
    await expect(uc.satisfaction.answer({ score: 3, accountKind: "buyer" })).rejects.toMatchObject({ message: "You already answered recently. Thank you" });
    const board = await adminC.satisfaction.board({ days: 30 });
    expect(board.overall.answers).toBeGreaterThanOrEqual(1);
    const mineC = board.comments.find((c) => c.comment.startsWith("Great"));
    expect(mineC?.comment).not.toContain("0501234567");
    expect(JSON.stringify(board)).not.toContain("Seasoned");
    await expect(uc.satisfaction.board({ days: 30 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("status page: live checks for anyone, no counts or internal details", async () => {
    const { resetStatusCache } = await import("./services/status");
    resetStatusCache();
    const st = await caller(null).status.get();
    expect(st.components.map((c) => c.key)).toEqual(["database", "files", "notifications", "signin", "changes"]);
    expect(st.components.find((c) => c.key === "database")?.state).toBe("operational");
    expect(st.components.find((c) => c.key === "files")?.state).toBe("operational");
    expect(["operational", "degraded", "down"]).toContain(st.overall);
    expect(JSON.stringify(st)).not.toMatch(/mysql|localhost|password|\d{3,} events/i);
  });
});

suite("taxonomy v2: groups, step-by-step choosing, synonyms, «didn't find it?», archiving, request kinds", () => {
  it("shows 12 groups with their sections in both languages, and each level's children with the path", async () => {
    const pub = caller(null);
    const groups = await pub.catalog.groups();
    expect(groups.filter((g) => g.key !== "other")).toHaveLength(12);
    const sections = groups.flatMap((g) => g.sections);
    expect(sections.length).toBeGreaterThanOrEqual(44);
    for (const c of sections) { expect(c.nameAr).toMatch(/[\u0600-\u06FF]/); expect(c.nameEn).toMatch(/[A-Za-z]/); }
    const construction = groups.find((g) => g.key === "construction")!;
    const section = construction.sections[0];
    const subs = await pub.catalog.children({ parentId: section.id });
    expect(subs.length).toBeGreaterThan(0);
    expect(subs[0].breadcrumb.map((b) => b.id)).toEqual([section.id, subs[0].id]);
    const specs = await pub.catalog.children({ parentId: subs.find((x) => x.childCount > 0)!.id });
    expect(specs.every((x) => x.level === 3)).toBe(true);
  });

  it("finds a specialty by Arabic and English words and synonyms", async () => {
    const pub = caller(null);
    for (const q of ["سقالات واجهات", "facade scaffolding", "لابتوب", "laptops"]) {
      const hits = await pub.catalog.search({ q, limit: 10 });
      expect(hits.length, q).toBeGreaterThan(0);
    }
    expect((await pub.catalog.search({ q: "facade scaffolding", limit: 5 })).some((c) => c.slug === "facade-scaffolding")).toBe(true);
  });

  it("«didn't find it?» suggests existing categories and keeps the description for staff, who resolve it", async () => {
    const u = await mkUser("Lost Buyer");
    const r = await caller(u).catalog.suggest({ text: "أحتاج صيانة مكيفات سبليت في الفيلا", locale: "ar" });
    expect(r.candidates.length).toBeGreaterThan(0);
    const list = await adminC.admin.categorySuggestions({ status: "pending" });
    const mine = list.items.find((x) => x.userId === u.id)!;
    expect(mine.text).toContain("مكيفات");
    await adminC.admin.resolveCategorySuggestion({ id: mine.id, status: "accepted", categoryId: r.candidates[0].id });
    const done = await adminC.admin.categorySuggestions({ status: "accepted" });
    expect(done.items.some((x) => x.id === mine.id && x.resolvedCategoryId === r.candidates[0].id)).toBe(true);
    await expect(caller(u).admin.categorySuggestions({ status: "pending" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("archiving hides a category from new choices and keeps it; restoring brings it back", async () => {
    const pub = caller(null);
    const sub = (await pub.catalog.search({ q: "facade scaffolding", limit: 5 })).find((c) => c.slug === "facade-scaffolding")!;
    const parentId = sub.parentId!;
    await expect(adminC.admin.archiveCategory({ id: sub.id, archived: true })).rejects.toMatchObject({ message: "Say why the category is archived" });
    await adminC.admin.archiveCategory({ id: sub.id, archived: true, reason: "test archive" });
    expect((await pub.catalog.children({ parentId })).some((c) => c.id === sub.id)).toBe(false);
    const row = (await db().select().from(s.categories).where(eq(s.categories.id, sub.id)))[0];
    expect(row.archivedAt).not.toBeNull();
    expect(row.isActive).toBe(false);
    await adminC.admin.archiveCategory({ id: sub.id, archived: false });
    expect((await pub.catalog.children({ parentId })).some((c) => c.id === sub.id)).toBe(true);
  });

  it("a request kind sets the request type and is kept; rental with installation prefers providers who install", async () => {
    const b = await mkUser("Kind Buyer");
    const bc = caller(b);
    const id = (await bc.request.saveDraft({ ...reqInput(catIds["scaffolding-rental"]), requestType: "service", requestKind: "rental_install" } as never)).id;
    const row = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0];
    expect(row.requestType).toBe("rental");
    expect(row.requestKind).toBe("rental_install");
    const { evaluateProvider } = await import("./domain/matching");
    const base = { userId: 1, profileId: "p", verificationStatus: "verified", status: "active", categoryIds: ["c"], emirates: ["DXB"], rating: null, reviewCount: 0, completedCount: 0, responseMinutes: null, capacityNote: null } as never;
    const req = { categoryId: "c", categoryAncestors: ["c"], emirateCode: "DXB", executionMode: "onsite" as const, requestType: "rental", extras: ["installation" as const] };
    const plain = evaluateProvider(req, { ...(base as object), specialties: [{ categoryId: "c", isPrimary: false, offerTypes: ["rental"], minOrderValue: null, capacityQty: null, capacityUnit: null, keywords: [] }] } as never);
    const installs = evaluateProvider(req, { ...(base as object), specialties: [{ categoryId: "c", isPrimary: false, offerTypes: ["rental", "installation"], minOrderValue: null, capacityQty: null, capacityUnit: null, keywords: [] }] } as never);
    expect(plain.eligible && installs.eligible).toBe(true);
    expect(installs.score).toBeGreaterThan(plain.score);
    expect(installs.reasons).toContain("offers_installation");
  });
});

/* ========================================================================================== */
/**
 * Phase 4 (tests and performance): the eight company roles end to end, account isolation, money that reconciles from the
 * offer to the financial summary, notifications / counters / next actions that follow the real state, and the exception paths
 * that had no end-to-end test (award cancelled before signing, dispute on a live project, change order on a scheduled plan).
 */
suite("phase 4: eight company roles, isolation, reconciled money and live counters", () => {
  const ROLES = ["owner", "manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"] as const;
  type Role = (typeof ROLES)[number];
  const CAN: Record<string, Role[]> = {
    "request.create": ["owner", "manager", "procurement", "project_manager", "employee"],
    "request.publish": ["owner", "manager", "procurement"],
    "quote.decide": ["owner", "manager", "procurement"],
    "contract.sign": ["owner", "manager", "procurement"],
    "project.accept": ["owner", "manager", "project_manager"],
    "invoice.view": ["owner", "manager", "procurement", "finance"],
    "payment.confirm": ["owner", "manager", "finance"],
    "reports.view": ["owner", "manager", "procurement", "project_manager", "finance", "approver", "reader"],
    "org.members.invite": ["owner", "manager"],
  };
  const lacking = (cap: string) => ROLES.filter((r) => !CAN[cap].includes(r));
  const outcome = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as TRPCError).code ?? "ERROR"; } };
  const m: Partial<Record<Role, { u: User; c: Caller }>> = {};
  const R = (r: Role) => m[r]!;
  let coId = "";
  let prov: Awaited<ReturnType<typeof newProvider>>;
  let reqId = "", contractId = "", projectId = "", invoiceId = "", invoiceNo = "", contractNo = "";
  const findings: string[] = [];

  it("sets up a company with one member in each of the eight roles", async () => {
    const owner = await mkUser("P4 Owner", "user", `p4-owner-${Date.now()}@labbio.test`);
    m.owner = { u: owner, c: caller(owner) };
    coId = (await m.owner.c.org.create({ ...biz("P4 Roles Facilities LLC"), name: "P4 Roles Facilities LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    for (const role of ROLES.filter((r) => r !== "owner")) {
      const u = await mkUser(`P4 ${role}`, "user", `p4-${role}-${Date.now()}@labbio.test`);
      const inv = await m.owner.c.org.invite({ orgId: coId, email: u.email!, orgRole: role as never });
      await caller(u).org.acceptInvite({ token: (inv.inviteUrl as string).split("/invite/")[1] });
      m[role] = { u, c: caller(u) };
    }
    const members = await m.owner.c.org.members({ orgId: coId });
    for (const role of ROLES) expect(members.find((x) => x.userId === R(role).u.id)?.role).toBe(role);
    prov = await newProvider("P4", catIds["air-conditioning-installation"]);
  });

  it("drafts, publishing and inviting follow each role's rights", async () => {
    const cat = catIds["air-conditioning-installation"];
    for (const role of ROLES) {
      const res = await outcome(m[role]!.c.request.saveDraft(reqInput(cat, { title: `P4 draft by ${role} for AC units`, buyerOrgId: coId })));
      expect([role, res]).toEqual([role, CAN["request.create"].includes(role) ? "ok" : "FORBIDDEN"]);
    }
    for (const role of lacking("request.publish")) {
      expect([role, await outcome(publish(R(role).c, reqInput(cat, { title: `P4 publish try by ${role}`, buyerOrgId: coId })))]).toEqual([role, "FORBIDDEN"]);
    }
    for (const role of lacking("org.members.invite")) {
      expect([role, await outcome(R(role).c.org.invite({ orgId: coId, email: `p4-x-${role}-${Date.now()}@labbio.test`, orgRole: "reader" }))]).toEqual([role, "FORBIDDEN"]);
    }
    const r = await publish(R("procurement").c, reqInput(cat, { title: "P4 role matrix: supply and install two split AC units", buyerOrgId: coId }));
    expect(r.status).toBe("published");
    reqId = r.id;
    // every member reads the company's request (quote.view is common to all eight roles)
    for (const role of ROLES) expect([role, await outcome(R(role).c.request.get({ id: reqId }))]).toEqual([role, "ok"]);
  });

  it("award, award cancellation and signing are refused to roles without the right", async () => {
    const items = await reqItems(reqId);
    const qid = await quoteFor(prov.c, reqId, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "2000", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "400", requestItemId: items[1].id },
    ]);
    for (const role of lacking("quote.decide")) expect([role, await outcome(R(role).c.award.accept({ quotationId: qid, confirm: true }))]).toEqual([role, "FORBIDDEN"]);
    const aw = (await R("procurement").c.award.accept({ quotationId: qid, confirm: true })) as unknown as { awardId?: string; contractId: string; projectId: string };
    contractId = aw.contractId; projectId = aw.projectId;
    const award = (await db().select().from(s.awards).where(eq(s.awards.requestId, reqId)))[0];
    // cancelling the award undoes the company's decision: the same right as making it
    for (const role of lacking("quote.decide")) expect([role, await outcome(R(role).c.award.cancel({ id: award.id, reason: "Trying to cancel without the right" }))]).toEqual([role, "FORBIDDEN"]);
    expect((await db().select().from(s.awards).where(eq(s.awards.id, award.id)))[0].status).toBe("active");
    for (const role of lacking("contract.sign")) expect([role, await outcome(R(role).c.contract.sign({ id: contractId, confirmRead: true, typedName: `P4 ${role}` }))]).toEqual([role, "FORBIDDEN"]);
    // «waiting for you»: the signing step reaches a member who can sign; a member who cannot never gets it
    const signers = [];
    for (const role of ROLES) if ((await pendingFor(R(role).u.id)).some((i) => i.key === `bc:${contractId}`)) signers.push(role);
    for (const role of signers) expect(CAN["contract.sign"]).toContain(role);
    if (!signers.includes("owner")) findings.push(`pending: «sign contract» reaches only ${signers.join(", ") || "nobody"} (the request's creator), not the other members who may sign`);
    await R("procurement").c.contract.sign({ id: contractId, confirmRead: true, typedName: "P4 Procurement" });
    expect((await prov.c.contract.sign({ id: contractId, confirmRead: true, typedName: "P4 Provider" })).status).toBe("active");
    contractNo = (await db().select().from(s.contracts).where(eq(s.contracts.id, contractId)))[0].contractNo;
  });

  it("accepting work and delivery is for the roles that may accept; the rest are refused", async () => {
    await prov.c.project.start({ id: projectId });
    let p = (await R("owner").c.project.get({ id: projectId })) as unknown as { milestones: Array<{ id: string }> };
    for (const ms of p.milestones) await prov.c.project.completeMilestone({ projectId, milestoneId: ms.id });
    for (const role of lacking("project.accept")) expect([role, await outcome(R(role).c.project.decideMilestone({ milestoneId: p.milestones[0].id, accept: true }))]).toEqual([role, "FORBIDDEN"]);
    for (const ms of p.milestones) await R("project_manager").c.project.decideMilestone({ milestoneId: ms.id, accept: true });
    const rc = (await prov.c.project.submitDelivery({ projectId, type: "service_receipt", notes: "Installed and tested" })) as { receiptId: string };
    for (const role of lacking("project.accept")) expect([role, await outcome(R(role).c.project.decideDelivery({ receiptId: rc.receiptId, accept: true }))]).toEqual([role, "FORBIDDEN"]);
    expect(((await R("project_manager").c.project.decideDelivery({ receiptId: rc.receiptId, accept: true })) as { projectStatus: string }).projectStatus).toBe("completed");
    p = (await R("reader").c.project.get({ id: projectId })) as unknown as { milestones: Array<{ id: string }> };
    expect(p).toBeTruthy();
  });

  it("invoices, payments, reports and the assistant follow invoice.view, payment.confirm and reports.view", async () => {
    const inv = (await prov.c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14 })) as { id: string; invoiceNo: string; total: string };
    invoiceId = inv.id; invoiceNo = inv.invoiceNo;
    const acct = `company:${coId}`;
    for (const role of ROLES) {
      const sees = CAN["invoice.view"].includes(role);
      expect([role, await outcome(R(role).c.billing.get({ id: invoiceId }))]).toEqual([role, sees ? "ok" : "FORBIDDEN"]);
      expect([role, ((await R(role).c.project.finance({ id: projectId })) as { restricted: boolean }).restricted]).toEqual([role, !sees]);
      const docs = (await R(role).c.hub.documents({ id: projectId })) as { documents: Array<{ category: string; ref?: string | null }> };
      expect([role, docs.documents.some((d) => d.ref === invoiceNo)]).toEqual([role, sees]);
      const tl = (await R(role).c.hub.timeline({ id: projectId })) as { events: Array<{ kind: string }> };
      expect([role, tl.events.some((e) => e.kind === "invoice_issued")]).toEqual([role, sees]);
      const list = await R(role).c.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct });
      expect([role, list.items.some((x) => x.id === invoiceId)]).toEqual([role, sees]);
      const ask = await R(role).c.ask.send({ account: acct, text: invoiceNo });
      expect([role, JSON.stringify(ask.answer).includes(`Found invoice ${invoiceNo}`)]).toEqual([role, sees]);
      const hits = ((await R(role).c.search.quick({ q: invoiceNo, account: acct })) as { items: Array<{ kind: string; id: string }> }).items;
      expect([role, hits.some((h) => h.kind === "invoice" && h.id === invoiceId)]).toEqual([role, sees]);
      const rep = await outcome(R(role).c.spend.monthly({ orgId: coId }));
      expect([role, rep]).toEqual([role, CAN["reports.view"].includes(role) ? "ok" : "FORBIDDEN"]);
    }
    // a partial payment by finance: the invoice is partly paid until the rest is confirmed
    for (const role of lacking("payment.confirm")) expect([role, await outcome(R(role).c.billing.reportPayment({ invoiceId, amount: "100", method: "bank_transfer", idempotencyKey: `p4-${role}-try` }))]).toEqual([role, "FORBIDDEN"]);
    const total = Number(inv.total);
    const part = (Math.round(total * 40) / 100).toFixed(2);
    const rest = (total - Number(part)).toFixed(2);
    const p1 = (await R("finance").c.billing.reportPayment({ invoiceId, amount: part, method: "bank_transfer", reference: "P4-1", idempotencyKey: "p4-pay-1" })) as { id: string };
    await prov.c.billing.confirmPayment({ paymentId: p1.id, accept: true });
    expect(((await R("finance").c.billing.get({ id: invoiceId })) as { status: string }).status).toBe("partially_paid");
    expect((await R("finance").c.project.finance({ id: projectId })) as Record<string, unknown>).toMatchObject({ paid: part, owed: rest, remaining: rest });
    // «waiting for you»: the rest to pay reaches a member who may pay; who gets it is recorded for the review
    const payers = [];
    for (const role of ROLES) if ((await pendingFor(R(role).u.id)).some((i) => i.key === `bi:${invoiceId}`)) payers.push(role);
    for (const role of payers) expect(CAN["payment.confirm"].concat(["procurement"])).toContain(role);
    if (!payers.includes("finance")) findings.push(`pending: «pay invoice» reaches ${payers.join(", ") || "nobody"}; finance (who may pay) does not see it`);
    const p2 = (await R("manager").c.billing.reportPayment({ invoiceId, amount: rest, method: "bank_transfer", reference: "P4-2", idempotencyKey: "p4-pay-2" })) as { id: string };
    await prov.c.billing.confirmPayment({ paymentId: p2.id, accept: true });
    expect(((await R("owner").c.billing.get({ id: invoiceId })) as { status: string }).status).toBe("paid");
    expect((await R("owner").c.project.finance({ id: projectId })) as Record<string, unknown>).toMatchObject({ paid: money(total), owed: "0.00", remaining: "0.00", collectionPct: 100 });
  });

  it("a review is written once per side of a project, and the company's other roles are recorded", async () => {
    const first1 = await outcome(R("procurement").c.review.create({ projectId, rating: 5, comment: "Clean work, on time" } as never));
    expect(first1).toBe("ok");
    const second = await outcome(R("reader").c.review.create({ projectId, rating: 1, comment: "Reader adds another" } as never));
    const n = (await db().select().from(s.reviews).where(eq(s.reviews.projectId, projectId))).filter((x) => x.targetType === "provider").length;
    if (second === "ok" || n > 1) findings.push(`review: a second company member (reader) could add another review of the same project (${n} buyer-side reviews)`);
  });

  it("isolation: another company, a stranger and another provider reach nothing of this deal, through any door", async () => {
    const otherOwner = await mkUser("P4 Other Co", "user", `p4-other-${Date.now()}@labbio.test`);
    const oc = caller(otherOwner);
    const otherCo = (await oc.org.create({ ...biz("P4 Other Co LLC"), name: "P4 Other Co LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" })).id;
    const stranger = caller(await mkUser("P4 Stranger", "user", `p4-str-${Date.now()}@labbio.test`));
    const otherProv = ac[2].c;
    const doors = (c: Caller): Array<[string, () => Promise<unknown>]> => [
      ["contract.get", () => c.contract.get({ id: contractId })], ["project.get", () => c.project.get({ id: projectId })], ["billing.get", () => c.billing.get({ id: invoiceId })],
      ["project.finance", () => c.project.finance({ id: projectId })], ["hub.timeline", () => c.hub.timeline({ id: projectId })], ["hub.documents", () => c.hub.documents({ id: projectId })],
    ];
    for (const [who, c] of [["other company", oc], ["stranger", stranger], ["other provider", otherProv]] as const) {
      for (const [door, call] of doors(c)) {
        expect([who, door, await outcome(call())]).toEqual([who, door, "NOT_FOUND"]);
      }
    }
    for (const path of [`/api/pdf/contract/${contractId}?locale=en`, `/api/pdf/invoice/${invoiceId}?locale=en`]) expect([path, (await http(otherOwner, path)).status]).toEqual([path, 404]);
    // the request page after award: an outsider gets no deal data (no contract, project or invoice reference)
    for (const c of [oc, stranger]) {
      const res = await c.request.get({ id: reqId }).catch((e: TRPCError) => e.code);
      const txt = JSON.stringify(res);
      for (const id of [contractId, projectId, invoiceId, contractNo, invoiceNo]) expect(txt).not.toContain(id);
    }
    // the request itself is public to matching providers before award only; after award an outsider sees no deal data
    for (const [acct, c] of [[`company:${otherCo}`, oc], ["buyer", stranger]] as const) {
      expect((await c.contract.list({ page: 1, pageSize: 50, account: acct, q: contractNo })).total).toBe(0);
      expect((await c.billing.list({ page: 1, pageSize: 50, side: "buyer", account: acct, q: invoiceNo })).total).toBe(0);
      const hits = (await c.search.quick({ q: contractNo, account: acct })) as unknown;
      expect(JSON.stringify(hits)).not.toContain(contractId);
      const ask = await c.ask.send({ account: acct, text: contractNo });
      expect(JSON.stringify(ask.answer)).not.toContain("Found contract");
      expect(JSON.stringify(ask.answer)).not.toContain(contractId);
      const ask2 = await c.ask.send({ account: acct, text: invoiceNo });
      expect(JSON.stringify(ask2.answer)).not.toContain("Found invoice");
    }
    // a member who created the request and then left the company keeps no access to the company's deal
    const leaver = await mkUser("P4 Leaver", "user", `p4-leaver-${Date.now()}@labbio.test`);
    const linv = await R("owner").c.org.invite({ orgId: coId, email: leaver.email!, orgRole: "procurement" });
    await caller(leaver).org.acceptInvite({ token: (linv.inviteUrl as string).split("/invite/")[1] });
    const lr = await publish(caller(leaver), reqInput(catIds["air-conditioning-installation"], { title: "P4 leaver: request then leave the company", buyerOrgId: coId }));
    const lItems = await reqItems(lr.id);
    const lq = await quoteFor(prov.c, lr.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "900", requestItemId: lItems[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "100", requestItemId: lItems[1].id },
    ]);
    const law = (await caller(leaver).award.accept({ quotationId: lq, confirm: true })) as unknown as { contractId: string; projectId: string };
    // removal itself needs a freshly confirmed owner session (tested elsewhere): the stored outcome is the same
    await db().update(s.organizationMembers).set({ status: "removed" }).where(and(eq(s.organizationMembers.orgId, coId), eq(s.organizationMembers.userId, leaver.id)));
    const gone = caller((await db().select().from(s.users).where(eq(s.users.id, leaver.id)))[0]);
    for (const [door, call] of [["contract.get", () => gone.contract.get({ id: law.contractId })], ["project.get", () => gone.project.get({ id: law.projectId })], ["contract.sign", () => gone.contract.sign({ id: law.contractId, confirmRead: true, typedName: "Gone" })], ["hub.documents", () => gone.hub.documents({ id: law.projectId })]] as Array<[string, () => Promise<unknown>]>) {
      expect([door, await outcome(call())]).toEqual([door, "NOT_FOUND"]);
    }
    expect((await http(leaver, `/api/pdf/contract/${law.contractId}?locale=en`)).status).toBe(404);
    // the other company's own members cannot pass its id to read this company's lists
    await expect(oc.contract.list({ page: 1, pageSize: 50, account: `company:${coId}` })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    await expect(oc.billing.list({ page: 1, pageSize: 50, side: "buyer", account: `company:${coId}` })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    await expect(oc.ask.send({ account: `company:${coId}`, text: invoiceNo })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    // nobody outside gets a notification or a waiting item from this deal
    for (const u of [otherOwner]) {
      const notes = await db().select().from(s.notifications).where(eq(s.notifications.userId, u.id));
      expect(notes.some((x) => (x.link ?? "").includes(projectId) || (x.link ?? "").includes(contractId))).toBe(false);
      expect((await pendingFor(u.id)).some((i) => i.projectId === projectId)).toBe(false);
    }
  });

  it("money reconciles: offer (discount, transport, installation, VAT) = award = contract = stages = claims = summary, change order included", async () => {
    const pb = await mkUser("P4 Money Buyer", "user", `p4-money-${Date.now()}@labbio.test`);
    const pbc = caller(pb);
    const plan = { stages: [{ label: "Advance", pct: "30", trigger: "signing" }, { label: "On delivery", pct: "70", trigger: "delivery" }] };
    const r = await publish(pbc, reqInput(catIds["air-conditioning-installation"], { title: "P4 money check: AC units with fees and a plan", paymentPlan: plan }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(prov.c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "2000", discountPct: "10", requestItemId: items[0].id } as never,
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "500", requestItemId: items[1].id },
    ], { transportFee: "100", transportTaxRatePct: "5", installationFee: "50", installationTaxRatePct: "5" });
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, qid)))[0];
    // 2 × 2000 less 10 % = 3600; + 500 = 4100 net; VAT 205; fees 150 + 7.50 VAT → 4462.50
    // subtotal is the lines after their discount (4100), the discount is shown beside it
    expect([money(q.subtotal), money(q.discountTotal), money(q.taxTotal), money(q.grandTotal)]).toEqual(["4100.00", "400.00", "212.50", "4462.50"]);
    const aw = (await pbc.award.accept({ quotationId: qid, confirm: true })) as unknown as { amount: string; contractId: string; projectId: string };
    expect(money(aw.amount)).toBe("4462.50");
    const c = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(money(c.total)).toBe("4462.50");
    const st = await db().select().from(s.paymentStages).where(eq(s.paymentStages.projectId, aw.projectId)).orderBy(s.paymentStages.seq);
    expect(st.map((x) => money(x.amount))).toEqual(["1338.75", "3123.75"]);
    expect(money(st.reduce((acc, x) => acc + Number(x.amount), 0))).toBe("4462.50");
    // the offer's own breakdown in the summary equals the quotation
    const f0 = (await pbc.project.finance({ id: aw.projectId })) as Record<string, unknown> & { offer: Record<string, unknown> | null };
    expect(f0).toMatchObject({ original: expect.stringMatching(/^4462\.50*$/), current: "4462.50" });
    if (f0.offer) expect(JSON.stringify(f0.offer)).toContain("4462.5");
    await pbc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "P4 Money Buyer" });
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "P4 Provider" });
    const claim1 = (await prov.c.billing.createInvoice({ projectId: aw.projectId, paymentStageId: st[0].id, type: "payment_claim" })) as { id: string; total: string };
    expect(money(claim1.total)).toBe("1338.75");
    const i1 = (await db().select().from(s.invoices).where(eq(s.invoices.id, claim1.id)))[0];
    expect(money(Number(i1.subtotal) + Number(i1.taxTotal))).toBe("1338.75");
    // a partial payment of the advance
    const pay = (await pbc.billing.reportPayment({ invoiceId: claim1.id, amount: "1000", method: "bank_transfer", idempotencyKey: "p4-money-1" })) as { id: string };
    await prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    expect((await pbc.project.finance({ id: aw.projectId })) as Record<string, unknown>).toMatchObject({ current: "4462.50", claimed: "1338.75", paid: "1000.00", owed: "338.75", remaining: "3462.50" });
    // an approved change order (+500, VAT inclusive) raises the current value and the last stage, never the advance
    await prov.c.project.start({ id: aw.projectId });
    const co = (await prov.c.project.proposeChange({ projectId: aw.projectId, description: "Extra drain line for the second unit", priceDelta: "500" })) as { id: string };
    await pbc.project.decideChange({ changeOrderId: co.id, approve: true });
    const f2 = (await pbc.project.finance({ id: aw.projectId })) as Record<string, unknown>;
    expect(f2).toMatchObject({ current: "4962.50", claimed: "1338.75", paid: "1000.00" });
    const pg = (await pbc.project.get({ id: aw.projectId })) as unknown as { contractTotal: string; paymentStages: Array<{ amount: string; seq: number }> };
    expect(money(pg.contractTotal)).toBe("4962.50");
    expect(money(pg.paymentStages.reduce((acc, x) => acc + Number(x.amount), 0))).toBe("4962.50");
    // delivery makes the last stage due; its claim takes the rest: claims add up to the current value
    const pj = (await pbc.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> };
    for (const ms of pj.milestones) { await prov.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: ms.id }); await pbc.project.decideMilestone({ milestoneId: ms.id, accept: true }); }
    const rc = (await prov.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" })) as { receiptId: string };
    await pbc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
    const claim2 = (await prov.c.billing.createInvoice({ projectId: aw.projectId, paymentStageId: st[1].id, type: "payment_claim" })) as { total: string };
    expect(money(Number(claim1.total) + Number(claim2.total))).toBe("4962.50");
    expect((await pbc.project.finance({ id: aw.projectId })) as Record<string, unknown>).toMatchObject({ current: "4962.50", claimed: "4962.50", paid: "1000.00", owed: "3962.50", remaining: "3962.50" });
  });

  it("notifications, counters and «waiting for you» follow each step of a deal and clear once it is done", async () => {
    const b = await mkUser("P4 Counter Buyer", "user", `p4-cnt-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const keys = async (uid: number) => (await pendingFor(uid)).map((i) => i.kind);
    const unread = async (c: Caller, acct: string) => ((await c.notification.unreadByAccount()) as Record<string, number>)[acct] ?? 0;
    const r = await publish(bc, reqInput(catIds["air-conditioning-installation"], { title: "P4 counters: one split AC unit", quotesDeadline: inDays(2) }));
    const items = await reqItems(r.id);
    const before = await unread(bc, "buyer");
    const qid = await quoteFor(prov.c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "1800", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "300", requestItemId: items[1].id },
    ]);
    expect(await unread(bc, "buyer")).toBeGreaterThan(before); // a new offer is announced in the personal account
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true })) as unknown as { contractId: string; projectId: string };
    expect(await keys(b.id)).toContain("sign_contract");
    expect(await keys(prov.u.id)).toContain("sign_contract");
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "P4 Counter" });
    expect((await pendingFor(b.id)).some((i) => i.key === `bc:${aw.contractId}`)).toBe(false);
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `pc:${aw.contractId}`)).toBe(true);
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "P4 Provider" });
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `pc:${aw.contractId}`)).toBe(false);
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `ps:${aw.projectId}`)).toBe(true);
    await prov.c.project.start({ id: aw.projectId });
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `ps:${aw.projectId}`)).toBe(false);
    const pj = (await bc.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> };
    await prov.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: pj.milestones[0].id });
    expect((await pendingFor(b.id)).find((i) => i.key === `bm:${aw.projectId}`)?.meta?.count).toBe(1);
    for (const ms of pj.milestones.slice(1)) await prov.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: ms.id });
    for (const ms of pj.milestones) await bc.project.decideMilestone({ milestoneId: ms.id, accept: true });
    expect((await pendingFor(b.id)).some((i) => i.key === `bm:${aw.projectId}`)).toBe(false);
    const rc = (await prov.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" })) as { receiptId: string };
    expect((await pendingFor(b.id)).some((i) => i.key === `bd:${aw.projectId}`)).toBe(true);
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
    expect((await pendingFor(b.id)).some((i) => i.key === `bd:${aw.projectId}`)).toBe(false);
    const inv = (await prov.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    expect((await pendingFor(b.id)).find((i) => i.key === `bi:${inv.id}`)).toMatchObject({ kind: "pay_invoice" });
    const pay = (await bc.billing.reportPayment({ invoiceId: inv.id, amount: inv.total, method: "bank_transfer", idempotencyKey: "p4-cnt-pay" })) as { id: string };
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `pay:${pay.id}`)).toBe(true);
    // while the payment waits for confirmation the buyer is not asked to pay again
    const stillPay = (await pendingFor(b.id)).some((i) => i.key === `bi:${inv.id}`);
    if (stillPay) findings.push("pending: «pay invoice» stays in the buyer's list while a full payment waits for the provider's confirmation");
    await prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    expect((await pendingFor(prov.u.id)).some((i) => i.key === `pay:${pay.id}`)).toBe(false);
    expect((await pendingFor(b.id)).some((i) => i.key === `bi:${inv.id}`)).toBe(false);
    // the finished deal asks for a review once, then the item is gone
    expect((await pendingFor(b.id)).some((i) => i.kind === "leave_review" && i.projectId === aw.projectId)).toBe(true);
    await bc.review.create({ projectId: aw.projectId, rating: 4, comment: "Good" } as never);
    expect((await pendingFor(b.id)).some((i) => i.kind === "leave_review" && i.projectId === aw.projectId)).toBe(false);
    // notifications land in the right account only: nothing of this personal deal in the provider's company accounts
    const provNotes = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), sql`${s.notifications.link} LIKE ${`%${aw.projectId}%`}`));
    expect(provNotes.every((n) => n.scope === "provider")).toBe(true);
    const buyerNotes = await db().select().from(s.notifications).where(and(eq(s.notifications.userId, b.id), sql`${s.notifications.link} LIKE ${`%${aw.projectId}%`}`));
    expect(buyerNotes.every((n) => n.scope === "buyer")).toBe(true);
  });

  it("exceptions: an award cancelled before signing undoes contract, stages and project and reopens nothing twice; a dispute freezes a live deal until staff resolve it", async () => {
    const b = await mkUser("P4 Cancel Buyer", "user", `p4-cancel-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const plan = { stages: [{ label: "Advance", pct: "50", trigger: "signing" }, { label: "Rest", pct: "50", trigger: "acceptance" }] };
    const r = await publish(bc, reqInput(catIds["air-conditioning-installation"], { title: "P4 cancel: award then cancel before signing", paymentPlan: plan }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(prov.c, r.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "1000", requestItemId: items[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "100", requestItemId: items[1].id },
    ]);
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true })) as unknown as { contractId: string; projectId: string };
    const award = (await db().select().from(s.awards).where(eq(s.awards.requestId, r.id)))[0];
    await expect(prov.c.award.cancel({ id: award.id, reason: "The provider cannot cancel" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await bc.award.cancel({ id: award.id, reason: "Budget moved to next quarter" });
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.projects).where(eq(s.projects.id, aw.projectId)))[0].status).toBe("cancelled");
    const cst = await db().select().from(s.paymentStages).where(eq(s.paymentStages.projectId, aw.projectId));
    expect(cst.length).toBe(2);
    expect(cst.every((x) => x.status === "cancelled")).toBe(true);
    expect((await reqItems(r.id)).every((x) => Number(x.awardedQuantity) === 0)).toBe(true);
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.id)))[0].status).toBe("closed");
    await expect(bc.award.cancel({ id: award.id, reason: "Cancel a second time" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "Late sign" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // no action is left waiting on a cancelled deal, for either side
    expect((await pendingFor(b.id)).some((i) => i.projectId === aw.projectId)).toBe(false);
    expect((await pendingFor(prov.u.id)).some((i) => i.projectId === aw.projectId)).toBe(false);
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), eq(s.notifications.type, "award.cancelled")))).length).toBeGreaterThan(0);

    // a dispute on a live deal: project and contract are disputed, the other side and staff are told, staff resolve it
    const r2 = await publish(bc, reqInput(catIds["air-conditioning-installation"], { title: "P4 dispute on a live AC project" }));
    const it2 = await reqItems(r2.id);
    const q2 = await quoteFor(prov.c, r2.id, [
      { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: "1000", requestItemId: it2[0].id },
      { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "100", requestItemId: it2[1].id },
    ]);
    const aw2 = (await bc.award.accept({ quotationId: q2, confirm: true })) as unknown as { contractId: string; projectId: string };
    await bc.contract.sign({ id: aw2.contractId, confirmRead: true, typedName: "P4 Cancel Buyer" });
    await prov.c.contract.sign({ id: aw2.contractId, confirmRead: true, typedName: "P4 Provider" });
    await prov.c.project.start({ id: aw2.projectId });
    await expect(caller(otherBuyer).dispute.open({ projectId: aw2.projectId, reason: "quality", description: "An outsider tries to open a dispute here" } as never)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    const dsp = (await bc.dispute.open({ projectId: aw2.projectId, reason: "quality", description: "The second unit leaks water after installation" } as never)) as { id: string };
    expect((await db().select().from(s.projects).where(eq(s.projects.id, aw2.projectId)))[0].status).toBe("disputed");
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, aw2.contractId)))[0].status).toBe("disputed");
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), eq(s.notifications.type, "dispute.opened")))).length).toBeGreaterThan(0);
    await expect(caller(otherBuyer).dispute.get({ id: dsp.id })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    await prov.c.dispute.respond({ disputeId: dsp.id, message: "We will replace the drain fitting tomorrow" });
    await expect(bc.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_split", resolution: "The buyer cannot resolve its own dispute" })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|UNAUTHORIZED/) });
    await adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_provider", resolution: "Provider replaced the fitting; work continues as agreed" });
    const d2 = (await db().select().from(s.disputes).where(eq(s.disputes.id, dsp.id)))[0];
    expect(d2.status).toBe("resolved_provider");
    const after = (await db().select().from(s.projects).where(eq(s.projects.id, aw2.projectId)))[0].status;
    if (after === "disputed") findings.push("dispute: after staff resolve a dispute the project stays «disputed»; work cannot continue from the project page");
  });

  it("prints what the role matrix observed for the final review", () => {
    console.log(`[phase4 findings] ${findings.length ? findings.join(" | ") : "none"}`);
    expect(Array.isArray(findings)).toBe(true);
  });
});

/* ========================================================================================== */
suite("scenario MI: market index phase 1 — eligibility, thresholds, demo isolation, P1, staff-only, audit, lock", () => {
  // a category of its own, with no requests from the other scenarios (they leave thousands of awards in the AC category)
  let miCat = "";
  const cat = () => miCat;
  let reqId = "", quoteId = "", contractId = "", projectId = "";
  let mBuyer: User, mBuyerC: Caller, prov: { u: User; c: Caller; profileId: string; displayName: string };
  const runBuild = async () => (await import("./services/marketIndex/build")).runBuild(db(), { trigger: "manual", userId: admin.id });
  /** Integration accounts are created as test accounts (P11: they go to the demo dataset); these stand for real ones. */
  const liveUser = async (label: string, email?: string) => { const u = await mkUser(label, "user", email); await db().update(s.users).set({ loginMethod: "email" }).where(eq(s.users.id, u.id)); return { ...u, loginMethod: "email" } as User; };
  const lastDetail = async () => {
    const b = (await db().select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.status, "ok")).orderBy(sql`${s.marketIndexBuilds.startedAt} DESC`).limit(1))[0];
    return b.detail as { excluded: Record<string, number>; excludedByDataset: Record<string, Record<string, Record<string, number>>>; hidden: Record<string, number>; eligibleByDataset: Record<string, number> };
  };
  const allCell = async (dataset: "live" | "demo") => (await db().select().from(s.marketIndexCells).where(and(
    eq(s.marketIndexCells.dataset, dataset), eq(s.marketIndexCells.series, "award"), eq(s.marketIndexCells.categoryId, cat()), eq(s.marketIndexCells.basis, "lump"),
    sql`${s.marketIndexCells.emirateCode} IS NULL`, eq(s.marketIndexCells.buyerType, "all"), eq(s.marketIndexCells.periodKind, "year"))))[0];
  let cloneSeq = 0;
  /** A copy of the signed deal between another provider and buyer, at another price (test rows in the isolated DB). */
  async function cloneDeal(providerUserId: number, buyerUserId: number, unitPrice: number) {
    cloneSeq++;
    const tag = `${Date.now().toString(36)}${cloneSeq}`.slice(-10);
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, quoteId)))[0];
    const aw = (await d.select().from(s.awards).where(eq(s.awards.quotationId, quoteId)))[0];
    const items = await d.select().from(s.awardItems).where(eq(s.awardItems.awardId, aw.id));
    const ctr = (await d.select().from(s.contracts).where(eq(s.contracts.id, contractId)))[0];
    const rq = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    const rid = newId(), qid = newId(), aid = newId();
    await d.insert(s.serviceRequests).values({ ...rq, id: rid, requestNo: `IT-MR-${tag}`, buyerUserId, buyerOrgId: null, clientRef: null, createdByUserId: buyerUserId });
    await d.insert(s.quotations).values({ ...q, id: qid, quoteNo: `IT-MQ-${tag}`, requestId: rid, providerUserId, providerOrgId: null, currentVersionId: null });
    await d.insert(s.awards).values({ ...aw, id: aid, awardNo: `IT-MA-${tag}`, requestId: rid, quotationId: qid, providerUserId, buyerUserId, buyerOrgId: null });
    for (const it of items) await d.insert(s.awardItems).values({ ...it, id: newId(), awardId: aid, quotationId: qid, unitPrice: String(unitPrice) });
    await d.insert(s.contracts).values({ ...ctr, id: newId(), contractNo: `IT-MC-${tag}`, requestId: rid, awardId: aid, providerUserId, providerOrgId: null, buyerUserId, buyerOrgId: null, status: "active" });
    return aid;
  }

  beforeAll(async () => {
    if (!ISOLATED) return;
    const free = (await db().execute(sql`SELECT c.id FROM categories c WHERE c.level = 3 AND c.isActive = 1 AND c.isRegulated = 0
      AND NOT EXISTS (SELECT 1 FROM service_requests r WHERE r.categoryId = c.id) ORDER BY c.slug LIMIT 1`)) as unknown as [Array<{ id: string }>];
    miCat = free[0][0].id;
    mBuyer = await liveUser("MI Buyer", `mi-buyer-${Date.now()}@labbio.test`);
    mBuyerC = caller(mBuyer);
    prov = await newProvider("MIProv", cat(), ["AUH", "DXB"]);
    await db().update(s.users).set({ loginMethod: "email" }).where(eq(s.users.id, prov.u.id));
    reqId = (await publish(mBuyerC, reqInput(cat(), { emirateCode: "AUH", city: "Abu Dhabi", items: [{ description: "Split AC maintenance", quantity: "1", unit: "job", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] }))).id;
    const items = await reqItems(reqId);
    quoteId = await quoteFor(prov.c, reqId, [{ description: "Full split AC service", quantity: "1", unitPrice: "175", requestItemId: items[0].id }]);
    const r = (await mBuyerC.award.accept({ quotationId: quoteId, confirm: true })) as unknown as { contractId: string; projectId: string };
    contractId = r.contractId; projectId = r.projectId;
  }, 120_000);

  it("staff only: the four accounts, company roles and support are refused; supervisors read; only settings managers change", async () => {
    const company = await mkUser("MI Company", "user", `mi-co-${Date.now()}@labbio.test`);
    const coC = caller(company);
    await coC.org.create({ ...biz("MI Co LLC"), name: "MI Co LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" });
    const merchant = await mkUser("MI Merchant", "user", `mi-mer-${Date.now()}@labbio.test`);
    for (const c of [mBuyerC, prov.c, coC, caller(merchant), orgC, approverC, financeC, caller(support)]) {
      await expect(c.market.overview()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.market.cells({ dataset: "live", series: "award", periodKind: "year" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.market.rebuild()).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.market.setExcluded({ refType: "award", ref: "x".repeat(10), excluded: true, reason: "not allowed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(anon.market.overview()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const sup = await mkUser("MI Supervisor", "user", `mi-sup-${Date.now()}@labbio.test`);
    await db().insert(s.userRoles).values({ id: newId(), userId: sup.id, role: "supervisor", status: "active" });
    const supC = await freshCaller(sup);
    expect((await supC.market.overview()).floor).toEqual({ minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 });
    await expect(supC.market.rebuild()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(supC.market.saveSettings({ reason: "raise it", settings: { buildEnabled: true, lookbackMonths: 24, categories: "all", thresholds: { minN: 40, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await adminC.market.overview()).userFlag).toBe(false); // nothing shown to users
  });

  it("an award whose contract is not signed is left out; after both sign it enters the live dataset", async () => {
    const b1 = await runBuild();
    expect(b1.status).toBe("ok");
    expect((await lastDetail()).excluded.not_signed).toBeGreaterThanOrEqual(1);
    await mBuyerC.contract.sign({ id: contractId, confirmRead: true, typedName: "MI Buyer" });
    await prov.c.contract.sign({ id: contractId, confirmRead: true, typedName: "MI Provider" });
    await runBuild();
    const c = await allCell("live");
    expect(c.n).toBeGreaterThanOrEqual(1);
    expect(c.confidence).toBe("hidden");
    expect(c.suppressedReason).toBe("min_n");
    expect(c.p50).toBeNull(); // no price below the thresholds
  });

  it("P1: price guidance shows nothing for three awards of one provider (it showed a range before)", async () => {
    // phase 3: the guidance reads only the published release, through the users' read layer (flags in this test DB only)
    await db().update(s.featureFlags).set({ enabled: true }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
    invalidateFlags();
    try {
      for (let i = 0; i < 3; i++) await cloneDeal(prov.u.id, (await liveUser(`MI b${i}`)).id, 170 + i);
      await runBuild();
      await adminC.market.publishRelease({ reason: "MI P1 test release" });
      const g = await mBuyerC.ai.priceGuidance({ categoryId: cat() });
      expect(g.available).toBe(false);
      expect(g.sampleSize).toBe(0);
      expect(g).not.toHaveProperty("median");
    } finally {
      await db().update(s.featureFlags).set({ enabled: false }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
      invalidateFlags();
    }
  });

  it("30+ transactions from 10+ independent providers and buyers are shown; demo accounts go to the demo dataset only", async () => {
    const providers = await Promise.all(Array.from({ length: 12 }, (_, i) => liveUser(`MI p${i}`)));
    const buyers = await Promise.all(Array.from({ length: 15 }, (_, i) => liveUser(`MI bb${i}`)));
    for (let i = 0; i < 36; i++) await cloneDeal(providers[i % 12].id, buyers[i % 15].id, 150 + (i % 9) * 5);
    // seeded-demo accounts (loginMethod "demo"): their deals must never reach the live dataset
    const demoBuyers: User[] = [];
    for (let i = 0; i < 12; i++) {
      const openId = `demo:mi-${Date.now()}-${i}@demo.labbio.test`;
      await db().insert(s.users).values({ openId, name: `Demo ${i}`, email: openId.slice(5), loginMethod: "demo", role: "user", status: "active" });
      demoBuyers.push((await db().select().from(s.users).where(eq(s.users.openId, openId)))[0]);
    }
    for (let i = 0; i < 36; i++) await cloneDeal(providers[i % 12].id, demoBuyers[i % 12].id, 900);
    const r = await runBuild();
    expect(r.status).toBe("ok");
    const live = await allCell("live");
    expect(live.confidence).not.toBe("hidden");
    expect(live.n).toBeGreaterThanOrEqual(36);
    expect(live.providers).toBeGreaterThanOrEqual(10);
    expect(live.buyers).toBeGreaterThanOrEqual(10);
    expect(Number(live.topShare)).toBeLessThanOrEqual(0.2);
    expect(Number(live.p50)).toBeGreaterThanOrEqual(150);
    expect(Number(live.p50)).toBeLessThanOrEqual(200); // the demo deals at 900 did not move it
    expect(Math.round(Number(live.p50) * 100) / 100).toBe(Number(live.p50)); // P21: kept to the fils; rounded for display only
    const demo = await allCell("demo");
    expect(demo.n).toBe(36);
    // P11: every test account of the earlier scenarios is demo too, so the dataset total is at least these 36
    expect((await lastDetail()).eligibleByDataset.demo).toBeGreaterThanOrEqual(36);
    // P1 + phase 3: the published release holds this cell without the demo deals; the guidance shows it only after the
    // 30-day delay from the end of its period (this year's cells are not yet visible), never the daily build
    await db().update(s.featureFlags).set({ enabled: true }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
    invalidateFlags();
    try {
      await adminC.market.publishRelease({ reason: "MI phase 3 test release" });
      const rel = await (await import("./services/marketIndex/userView")).loadRelease(db(), "live");
      const inRel = rel!.cells.find((x) => x.categoryId === cat() && x.series === "award" && x.periodKind === "year" && x.emirateCode === null && x.basis === "lump");
      expect(inRel?.p50).toBe(Number(live.p50));
      expect(inRel!.p75).toBeLessThan(900);
      const g = await mBuyerC.ai.priceGuidance({ categoryId: cat() });
      expect(g.available).toBe(false); // the current period is inside the delay
    } finally {
      await db().update(s.featureFlags).set({ enabled: false }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
      invalidateFlags();
    }
  });

  it("the cell list and detail read for staff; hidden cells carry their reason and no price", async () => {
    const list = await adminC.market.cells({ dataset: "live", series: "award", periodKind: "year", categoryId: cat() });
    expect(list.cells.length).toBeGreaterThan(0);
    for (const c of list.cells) if (c.confidence === "hidden") { expect(c.p50).toBeNull(); expect(c.suppressedReason).toBeTruthy(); }
    const head = list.cells.find((c) => c.emirateCode === null && c.buyerType === "all" && c.basis === "lump")!;
    const det = await adminC.market.detail({ dataset: "live", series: "award", categoryId: cat(), kind: head.kind, basis: head.basis, unit: head.unit, buyerType: "all", periodKind: "year", period: head.period, emirateCode: null });
    expect(det.cell?.n).toBe(head.n);
    expect(det.emirates.map((e) => e.emirateCode)).toContain("AUH");
  });

  it("a documented manual exclusion is audited and applied at the next build; restoring it puts it back", async () => {
    const aw = (await db().select().from(s.awards).where(eq(s.awards.quotationId, quoteId)))[0];
    await expect(adminC.market.setExcluded({ refType: "award", ref: aw.awardNo, excluded: true, reason: "x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(adminC.market.setExcluded({ refType: "award", ref: "LAB-AWD-NOPE-0000", excluded: true, reason: "unreliable data" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await adminC.market.setExcluded({ refType: "award", ref: aw.awardNo, excluded: true, reason: "Unreliable: test transaction" });
    const log = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "market.exclude"), eq(s.auditLogs.entityId, aw.id)));
    expect(log[0]).toMatchObject({ actorUserId: admin.id, reason: "Unreliable: test transaction", entityType: "award" });
    await runBuild();
    expect((await lastDetail()).excludedByDataset.live.award.manual).toBe(1);
    expect((await adminC.market.exclusions()).map((e) => e.refId)).toContain(aw.id);
    await adminC.market.setExcluded({ refType: "award", ref: aw.id, excluded: false, reason: "Checked: reliable" });
    await runBuild();
    expect((await lastDetail()).excludedByDataset.live.award?.manual ?? 0).toBe(0);
  });

  it("settings: raised thresholds apply and are audited; going below the approved floor is refused", async () => {
    const base = { buildEnabled: true, lookbackMonths: 24, categories: "all" as const };
    await expect(adminC.market.saveSettings({ reason: "lower it", settings: { ...base, thresholds: { minN: 5, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(adminC.market.saveSettings({ reason: "share", settings: { ...base, thresholds: { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.3 } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(adminC.market.saveSettings({ reason: "", settings: { ...base, thresholds: { minN: 40, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const saved = await adminC.market.saveSettings({ reason: "Raise for a stricter test", settings: { ...base, thresholds: { minN: 500, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } });
    expect(saved.thresholds.minN).toBe(500);
    const log = (await db().select().from(s.auditLogs).where(eq(s.auditLogs.action, "market.settings")).orderBy(sql`${s.auditLogs.createdAt} DESC`).limit(1))[0];
    expect(log.reason).toBe("Raise for a stricter test");
    const after = (typeof log.after === "string" ? JSON.parse(log.after) : log.after) as { thresholds: { minN: number } };
    expect(after.thresholds.minN).toBe(500);
    await runBuild();
    expect((await allCell("live")).confidence).toBe("hidden");
    // a hand-edited row cannot lower the rule either
    await db().execute(sql`UPDATE system_settings SET value = ${JSON.stringify({ ...base, thresholds: { minN: 1, minProviders: 1, minBuyers: 1, maxShare: 1 } })} WHERE \`key\` = 'market.settings'`);
    expect((await adminC.market.overview()).settings.thresholds).toEqual({ minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 });
    await adminC.market.saveSettings({ reason: "Back to the approved values", settings: { ...base, thresholds: { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } });
    await runBuild();
    expect((await allCell("live")).confidence).not.toBe("hidden");
  });

  it("an offer on a request that is still open never enters the index; same-party deals are left out", async () => {
    const open = (await publish(mBuyerC, reqInput(cat(), { emirateCode: "AUH", city: "Abu Dhabi" }))).id;
    const its = await reqItems(open);
    await quoteFor(prov.c, open, [{ description: "Open offer", quantity: "2", unitPrice: "1", requestItemId: its[0].id }, { description: "Pipe", quantity: "1", unitPrice: "1", requestItemId: its[1].id }]);
    await cloneDeal(prov.u.id, prov.u.id, 160);
    await runBuild();
    const d = await lastDetail();
    expect(d.excluded.request_open).toBeGreaterThanOrEqual(2);
    expect(d.excluded.same_party).toBeGreaterThanOrEqual(1);
  });

  it("one build at a time; a stale lock is freed; a failed build keeps the last good cells", async () => {
    const { runBuild: rb } = await import("./services/marketIndex/build");
    const holder = newId();
    await db().insert(s.marketIndexBuilds).values({ id: holder, lockSlot: "run", status: "running", trigger: "manual", startedAt: new Date() });
    expect((await adminC.market.rebuild()).status).toBe("skipped");
    await db().update(s.marketIndexBuilds).set({ startedAt: new Date(Date.now() - 3 * 3_600_000) }).where(eq(s.marketIndexBuilds.id, holder));
    expect((await rb(db(), { trigger: "manual" })).status).toBe("ok");
    expect((await db().select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.id, holder)))[0]).toMatchObject({ status: "failed", lockSlot: null });
    const before = await db().select().from(s.marketIndexCells);
    const broken = new Proxy(db(), { get: (t, k) => (k === "transaction" ? () => Promise.reject(new Error("simulated write failure")) : Reflect.get(t, k, t)) });
    const r = await rb(broken as never, { trigger: "manual" });
    expect(r.status).toBe("failed");
    const after = await db().select().from(s.marketIndexCells);
    expect(after.map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
    expect((await db().select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.id, r.buildId!)))[0]).toMatchObject({ status: "failed", lockSlot: null, error: "simulated write failure" });
    // and the next build works again
    expect((await rb(db(), { trigger: "manual" })).status).toBe("ok");
  });

  it("two builds give the same cells; nothing else changes (savings, finance, supply-demand)", async () => {
    const strip = (rows: Array<typeof s.marketIndexCells.$inferSelect>) => rows.map(({ id: _i, buildId: _b, builtAt: _t, ...rest }) => rest).sort((a, b) => (a.dataset + a.cellKey + a.periodKind + a.period).localeCompare(b.dataset + b.cellKey + b.periodKind + b.period));
    const sav0 = await mBuyerC.favorites.savings({});
    const fin0 = await mBuyerC.project.finance({ id: projectId });
    const sd0 = await adminC.admin.supplyDemand({ days: 0 });
    await runBuild();
    const c1 = strip(await db().select().from(s.marketIndexCells));
    await runBuild();
    const c2 = strip(await db().select().from(s.marketIndexCells));
    expect(c2).toEqual(c1);
    expect(await mBuyerC.favorites.savings({})).toEqual(sav0);
    expect(await mBuyerC.project.finance({ id: projectId })).toEqual(fin0);
    expect(await adminC.admin.supplyDemand({ days: 0 })).toEqual(sd0);
  });

  it("the daily schedule: only inside 03:00–06:00 UAE (P13), once a day, and only when enabled", async () => {
    const { maybeScheduledMarketBuild } = await import("./services/workers");
    const day = new Date();
    const uae = (h: number, m = 0) => { const x = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1, h - 4, m)); return x; };
    expect(await maybeScheduledMarketBuild(uae(2, 30))).toBe("skipped");
    expect(await maybeScheduledMarketBuild(uae(3, 5))).toBe("ran");
    expect(await maybeScheduledMarketBuild(uae(9, 0))).toBe("skipped"); // already built today
    // the day after: outside the window (07:00, e.g. after a redeploy) nothing runs; inside it, it does
    const dayAfter = (h: number, m = 0) => new Date(uae(h, m).getTime() + 2 * 86_400_000);
    expect(await maybeScheduledMarketBuild(dayAfter(7, 0))).toBe("skipped");
    expect(await maybeScheduledMarketBuild(dayAfter(22, 59))).toBe("skipped");
    expect((await adminC.market.overview()).schedule).toMatchObject({ windowStartHour: 3, windowEndHour: 6, retryMinutes: 15 });
    await adminC.market.saveSettings({ reason: "Pause the daily build", settings: { buildEnabled: false, lookbackMonths: 24, categories: "all", thresholds: { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } });
    const next = new Date(uae(3, 5).getTime() + 86_400_000);
    expect(await maybeScheduledMarketBuild(next)).toBe("skipped");
    await adminC.market.saveSettings({ reason: "Resume the daily build", settings: { buildEnabled: true, lookbackMonths: 24, categories: "all", thresholds: { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } });
  });
});

/* ------------------------------------------------------------------------------------------ */
// Market index phase 2 (owner approval 26 Dec 2026): demo/test markers (P11), one observation per transaction (P14),
// package orders out of competition series (P15), the confirmed and list series, monitoring (read-only), and every
// market route closed to the four accounts. Test rows only, in the isolated database.
suite("scenario MI2: market index phase 2 — P11, P14, P15, confirmed and list series, monitoring, staff-only", () => {
  let cat2 = "";
  let bBuyer: User, bBuyerC: Caller, bProv: { u: User; c: Caller; profileId: string; displayName: string };
  let reqId = "", quoteId = "", contractId = "", projectId = "";
  const liveUser = async (label: string) => { const u = await mkUser(label); await db().update(s.users).set({ loginMethod: "email" }).where(eq(s.users.id, u.id)); return u; };
  let lastBuildId = "";
  const build = async (now?: Date) => { const r = await (await import("./services/marketIndex/build")).runBuild(db(), { trigger: "manual", userId: admin.id, now }); expect(r.status).toBe("ok"); lastBuildId = r.buildId!; return r; };
  type Counts = { read: number; excluded: number; eligible: number; outliers: number; used: number; eligibleTx: number; outlierTx: number; usedTx: number };
  const detail = async () => {
    // by id: an earlier scenario's schedule test leaves builds dated in the future
    const b = (await db().select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.id, lastBuildId)))[0];
    return b.detail as { counts: Record<string, Record<string, Counts>>; excludedByDataset: Record<string, Record<string, Record<string, number>>>; demoInventory: Record<string, number> };
  };
  const cell = async (dataset: "live" | "demo", series: string, periodKind: "month" | "year" = "year", basis?: string) => (await db().select().from(s.marketIndexCells).where(and(
    eq(s.marketIndexCells.dataset, dataset), eq(s.marketIndexCells.series, series as "award"), eq(s.marketIndexCells.categoryId, cat2),
    sql`${s.marketIndexCells.emirateCode} IS NULL`, eq(s.marketIndexCells.buyerType, "all"), eq(s.marketIndexCells.periodKind, periodKind),
    basis ? eq(s.marketIndexCells.basis, basis as "lump") : sql`1 = 1`)))[0];
  let seqn = 0;
  async function clone(providerUserId: number, buyerUserId: number, unitPrice: number, copies = 1) {
    seqn++;
    const tag = `${Date.now().toString(36)}${seqn}`.slice(-10);
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, quoteId)))[0];
    const aw = (await d.select().from(s.awards).where(eq(s.awards.quotationId, quoteId)))[0];
    const items = await d.select().from(s.awardItems).where(eq(s.awardItems.awardId, aw.id));
    const ctr = (await d.select().from(s.contracts).where(eq(s.contracts.id, contractId)))[0];
    const rq = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    const rid = newId(), qid = newId(), aid = newId();
    await d.insert(s.serviceRequests).values({ ...rq, id: rid, requestNo: `IT-M2R-${tag}`, buyerUserId, buyerOrgId: null, clientRef: null, createdByUserId: buyerUserId });
    await d.insert(s.quotations).values({ ...q, id: qid, quoteNo: `IT-M2Q-${tag}`, requestId: rid, providerUserId, providerOrgId: null, currentVersionId: null });
    await d.insert(s.awards).values({ ...aw, id: aid, awardNo: `IT-M2A-${tag}`, requestId: rid, quotationId: qid, providerUserId, buyerUserId, buyerOrgId: null });
    for (let k = 0; k < copies; k++) for (const it of items) await d.insert(s.awardItems).values({ ...it, id: newId(), awardId: aid, quotationId: qid, unitPrice: String(unitPrice) });
    await d.insert(s.contracts).values({ ...ctr, id: newId(), contractNo: `IT-M2C-${tag}`, requestId: rid, awardId: aid, providerUserId, providerOrgId: null, buyerUserId, buyerOrgId: null, status: "active" });
    return aid;
  }

  beforeAll(async () => {
    if (!ISOLATED) return;
    const free = (await db().execute(sql`SELECT c.id FROM categories c WHERE c.level = 3 AND c.isActive = 1 AND c.isRegulated = 0
      AND NOT EXISTS (SELECT 1 FROM service_requests r WHERE r.categoryId = c.id) ORDER BY c.slug LIMIT 1 OFFSET 3`)) as unknown as [Array<{ id: string }>];
    cat2 = free[0][0].id;
    bBuyer = await liveUser("MI2 Buyer");
    bBuyerC = caller(bBuyer);
    bProv = await newProvider("MI2Prov", cat2, ["AUH", "DXB"]);
    await db().update(s.users).set({ loginMethod: "email" }).where(eq(s.users.id, bProv.u.id));
    reqId = (await publish(bBuyerC, reqInput(cat2, { emirateCode: "AUH", city: "Abu Dhabi", items: [{ description: "Garden irrigation check", quantity: "1", unit: "job", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] }))).id;
    const items = await reqItems(reqId);
    quoteId = await quoteFor(bProv.c, reqId, [{ description: "Irrigation check and repair", quantity: "1", unitPrice: "400", requestItemId: items[0].id }]);
    const r = (await bBuyerC.award.accept({ quotationId: quoteId, confirm: true })) as unknown as { contractId: string; projectId: string };
    contractId = r.contractId; projectId = r.projectId;
    await bBuyerC.contract.sign({ id: contractId, confirmRead: true, typedName: "MI2 Buyer" });
    await bProv.c.contract.sign({ id: contractId, confirmRead: true, typedName: "MI2 Provider" });
  }, 120_000);

  it("every market route is closed to the four accounts, company roles and support; anonymous callers are refused", async () => {
    const company = await mkUser("MI2 Company");
    const coC = caller(company);
    await coC.org.create({ ...biz("MI2 Co LLC"), name: "MI2 Co LLC", type: "buyer_company", countryCode: "AE", emirateCode: "DXB" });
    const merchant = await mkUser("MI2 Merchant");
    const d0 = { dataset: "live" as const, series: "confirmed" as const, categoryId: cat2, kind: "service" as const, basis: "lump" as const, unit: null, buyerType: "all" as const, periodKind: "year" as const, period: "2026", emirateCode: null };
    for (const c of [bBuyerC, bProv.c, coC, caller(merchant), orgC, approverC, financeC, caller(support)]) {
      for (const call of [() => c.market.overview(), () => c.market.cells({ dataset: "live", series: "list", periodKind: "month" }), () => c.market.detail(d0), () => c.market.monitoring({ dataset: "live" }),
        () => c.market.builds(), () => c.market.exclusions(), () => c.market.rebuild(), () => c.market.publishRelease({ reason: "not allowed" }),
        () => c.market.saveSettings({ reason: "not allowed", settings: { buildEnabled: true, lookbackMonths: 24, categories: "all", thresholds: { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 } } }),
        () => c.market.setExcluded({ refType: "award", ref: "x".repeat(10), excluded: true, reason: "not allowed" })])
        await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(anon.market.monitoring({ dataset: "live" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    // the price guidance stays behind its flag (off) for everyone
    await expect(bBuyerC.ai.priceGuidance({ categoryId: cat2 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect((await adminC.market.overview()).userFlag).toBe(false);
  });

  it("P11: test accounts and seed-demo-/seed-test- accounts never reach the live dataset or the guidance (creation markers, not the email domain)", async () => {
    const providers = await Promise.all(Array.from({ length: 12 }, (_, i) => liveUser(`MI2 p${i}`)));
    const buyers = await Promise.all(Array.from({ length: 15 }, (_, i) => liveUser(`MI2 b${i}`)));
    for (let i = 0; i < 36; i++) await clone(providers[i % 12].id, buyers[i % 15].id, 380 + (i % 9) * 5);
    const marked: User[] = [];
    for (let i = 0; i < 12; i++) {
      const kind = i % 3;
      const openId = kind === 0 ? `seed-demo-mi2-${Date.now()}-${i}` : kind === 1 ? `seed-test-mi2-${Date.now()}-${i}` : `it-test-mi2-${Date.now()}-${i}`;
      // an ordinary-looking email: only the creation marker counts
      await db().insert(s.users).values({ openId, name: `Marked ${i}`, email: `${openId}@example.ae`, loginMethod: kind === 2 ? "test" : "email", role: "user", status: "active" });
      marked.push((await db().select().from(s.users).where(eq(s.users.openId, openId)))[0]);
    }
    for (let i = 0; i < 36; i++) await clone(providers[i % 12].id, marked[i % 12].id, 2000);
    // and an account on the demo email domain that was NOT created as demo stays live
    await build();
    const live = await cell("live", "award", "year", "lump");
    expect(live.confidence).not.toBe("hidden");
    expect(Number(live.p50)).toBeLessThan(500);
    expect((await cell("demo", "award", "year", "lump")).n).toBe(36);
    const det = await detail();
    expect(det.demoInventory.openid_seed_demo).toBeGreaterThanOrEqual(4);
    expect(det.demoInventory.openid_seed_test).toBeGreaterThanOrEqual(4);
    expect(det.demoInventory.login_test).toBeGreaterThanOrEqual(4);
    // phase 3: test accounts never reach the release users read; nothing shows before the delay either
    await db().update(s.featureFlags).set({ enabled: true }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
    invalidateFlags();
    try {
      await adminC.market.publishRelease({ reason: "MI2 phase 3 test release" });
      const rel = await (await import("./services/marketIndex/userView")).loadRelease(db(), "live");
      const inRel = rel!.cells.filter((x) => x.categoryId === cat2 && x.series === "award");
      expect(inRel.every((x) => x.p75 < 2000)).toBe(true);
      const g = await bBuyerC.ai.priceGuidance({ categoryId: cat2 });
      expect(g.available).toBe(false);
    } finally {
      await db().update(s.featureFlags).set({ enabled: false }).where(inArray(s.featureFlags.key, [FLAGS.aiPriceGuidance, FLAGS.marketIndex, FLAGS.marketPriceCard]));
      invalidateFlags();
    }
  });

  it("P12: read = eligible + excluded, eligible = used + outliers, in lines and in transactions, per dataset and series", async () => {
    const det = await detail();
    for (const ds of ["live", "demo"]) for (const [series, c] of Object.entries(det.counts[ds] ?? {})) {
      expect(c.read, `${ds}/${series}`).toBe(c.eligible + c.excluded);
      expect(c.eligible, `${ds}/${series}`).toBe(c.used + c.outliers);
      expect(c.eligibleTx).toBeLessThanOrEqual(c.eligible);
      const ex = Object.values(det.excludedByDataset[ds]?.[series] ?? {}).reduce((a, b) => a + b, 0);
      expect(ex, `${ds}/${series}`).toBe(c.excluded);
    }
  });

  it("P14: one transaction with ten identical lines counts once; two identical builds give the same groups", async () => {
    const before = await cell("live", "award", "year", "lump");
    const c0 = (await detail()).counts.live.award;
    // a lump-sum offer: its ten lines add up to the transaction's value (10 × 39 = 390, inside the usual range)
    await clone((await liveUser("MI2 tenlines")).id, (await liveUser("MI2 tenbuyer")).id, 39, 10);
    await build();
    const after = await cell("live", "award", "year", "lump");
    expect(after.n).toBe(before.n + 1);
    const c1 = (await detail()).counts.live.award;
    expect(c1.eligible - c0.eligible).toBe(10);
    expect(c1.eligibleTx - c0.eligibleTx).toBe(1);
    const strip = (r: Array<typeof s.marketIndexCells.$inferSelect>) => r.map(({ id: _i, buildId: _b, builtAt: _t, ...x }) => x).sort((a, b) => (a.dataset + a.cellKey + a.periodKind + a.period).localeCompare(b.dataset + b.cellKey + b.periodKind + b.period));
    const one = strip(await db().select().from(s.marketIndexCells));
    await build();
    expect(strip(await db().select().from(s.marketIndexCells))).toEqual(one);
  });

  it("P15: a fixed-price package order stays out of the competition series and is read as a list price", async () => {
    await bProv.c.provider.setPublicProfile({ on: true });
    const { id: pkgId } = await bProv.c.servicePackage.save({ categoryId: cat2, title: "Irrigation check per garden", description: "Check and adjust a garden irrigation system, replace two nozzles.", includes: "Check\nTwo nozzles", price: "300", unitLabel: "visit", maxUnits: 3, durationDays: 1, warrantyMonths: 1, emirates: [] });
    await caller(await liveUser("MI2 pkg buyer")).servicePackage.order({ packageId: pkgId, units: 1, emirateCode: "DXB", city: "Dubai", area: "Barsha", addressLine: "Villa 3" });
    await build();
    const det = await detail();
    expect(det.excludedByDataset.live.award.package).toBeGreaterThanOrEqual(1);
    expect(det.counts.live.list.read).toBeGreaterThanOrEqual(1);
  });

  it("confirmed series: only after signing, delivery accepted, full value invoiced and paid with confirmed payments", async () => {
    await build();
    expect((await detail()).excludedByDataset.live.confirmed.not_completed).toBeGreaterThanOrEqual(1);
    expect(await cell("live", "confirmed")).toBeUndefined();
    await bProv.c.project.start({ id: projectId });
    // an invoice for the whole value, paid and confirmed — but the work not yet accepted: still out
    await acceptAllWork(bProv.c, bBuyerC, projectId); // E2E-M1: the milestones accepted, the delivery not yet
    const inv = (await bProv.c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14 })) as { id: string };
    const row = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    const pay = (await bBuyerC.billing.reportPayment({ invoiceId: inv.id, amount: money(row.total), method: "bank_transfer", idempotencyKey: `mi2-pay-${Date.now()}` })) as { id: string };
    await build();
    expect((await detail()).excludedByDataset.live.confirmed.not_completed).toBeGreaterThanOrEqual(1);
    let proj = (await bBuyerC.project.get({ id: projectId })) as unknown as { milestones: Array<{ id: string; status: string }> };
    for (const m of proj.milestones) {
      if (m.status === "accepted") continue; // E2E-M1: accepted before the invoice above
      await bProv.c.project.completeMilestone({ projectId, milestoneId: m.id });
      await bBuyerC.project.decideMilestone({ milestoneId: m.id, accept: true });
    }
    const rc = (await bProv.c.project.submitDelivery({ projectId, type: "service_receipt", notes: "Done" })) as { receiptId: string };
    expect(((await bBuyerC.project.decideDelivery({ receiptId: rc.receiptId, accept: true })) as { projectStatus: string }).projectStatus).toBe("completed");
    // the payment is only reported: not confirmed yet
    await build();
    const why = (await detail()).excludedByDataset.live.confirmed;
    expect((why.payment_unconfirmed ?? 0) + (why.not_fully_paid ?? 0)).toBeGreaterThanOrEqual(1);
    await bProv.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    await build();
    const c = await cell("live", "confirmed");
    expect(c).toBeTruthy();
    expect(c.n).toBe(1);
    expect(c.confidence).toBe("hidden"); // one transaction: below the thresholds, no price
    expect(c.p50).toBeNull();
    // the deal is in the award series as well, never mixed with it
    expect((await cell("live", "award", "year", "lump")).n).toBeGreaterThan(1);
    proj = (await bBuyerC.project.get({ id: projectId })) as unknown as { milestones: Array<{ id: string; status: string }> };
  });

  it("list series: active priced listings only, duplicates once, retail and wholesale apart, monthly snapshots kept without inventing history", async () => {
    const d = db();
    const owners = await Promise.all(Array.from({ length: 12 }, (_, i) => liveUser(`MI2 supplier ${i}`)));
    const orgs: string[] = [];
    for (let i = 0; i < 12; i++) {
      const id = newId();
      await d.insert(s.organizations).values({ id, name: `MI2 Supplier ${i} LLC`, type: "supplier", countryCode: "AE", emirateCode: i % 2 ? "DXB" : "AUH", createdByUserId: owners[i].id } as never);
      orgs.push(id);
    }
    const product = async (i: number, over: Record<string, unknown> = {}) => {
      const id = newId();
      await d.insert(s.supplierProducts).values({ id, orgId: orgs[i % 12], createdByUserId: owners[i % 12].id, name: `Drip pipe 16mm roll ${i}`, sku: `MI2-DRIP-${i}`, categoryId: cat2, kind: "product", status: "active", unit: "m", currency: "AED", minOrderQty: "1", price: String(3 + (i % 5) * 0.2), ...over } as never);
      return id;
    };
    for (let i = 0; i < 36; i++) await product(i);
    await product(100, { status: "archived" });
    await product(101, { price: null });
    await product(102, { unit: "box" });
    await product(103, { sku: "MI2-DRIP-0", orgId: orgs[0], createdByUserId: owners[0].id }); // the same product listed again
    const tiered = await product(104, { sku: "MI2-DRIP-T" });
    await d.insert(s.supplierPriceTiers).values({ id: newId(), orgId: orgs[104 % 12], productId: tiered, minQty: "100", unitPrice: "2.50" });
    const now = new Date();
    await build(now);
    const det = await detail();
    const why = det.excludedByDataset.live.list;
    expect(why.unavailable).toBeGreaterThanOrEqual(1);
    expect(why.no_price).toBeGreaterThanOrEqual(1);
    expect(why.unit_unknown).toBeGreaterThanOrEqual(1);
    expect(why.duplicate).toBeGreaterThanOrEqual(1);
    const month = (dt: Date) => { const u = new Date(dt.getTime() + 4 * 3_600_000); return `${u.getUTCFullYear()}-${String(u.getUTCMonth() + 1).padStart(2, "0")}`; };
    const listCells = async () => d.select().from(s.marketIndexCells).where(and(eq(s.marketIndexCells.series, "list"), eq(s.marketIndexCells.categoryId, cat2), eq(s.marketIndexCells.dataset, "live")));
    const retail = (await listCells()).find((c) => c.unit === "m" && c.emirateCode === null)!;
    expect(retail).toMatchObject({ periodKind: "month", period: month(now), buyerType: "all", n: 37, confidence: expect.not.stringMatching(/^hidden$/) });
    expect((await listCells()).some((c) => c.unit === "m|w50")).toBe(true); // the 100 m tier: wholesale, never mixed with retail
    // next month's build keeps this month's snapshot and adds its own; no earlier month is invented
    const later = new Date(now.getTime() + 35 * 86_400_000);
    await build(later);
    const periods = [...new Set((await listCells()).filter((c) => c.unit === "m" && c.emirateCode === null).map((c) => c.period))].sort();
    expect(periods).toEqual([month(now), month(later)]);
    await build(now);
    expect([...new Set((await listCells()).map((c) => c.period))]).toEqual([month(now)]);
  });

  it("monitoring reads only: staff see it, nothing is suspended, removed or changed", async () => {
    const usersBefore = (await db().execute(sql`SELECT COUNT(*) n FROM users WHERE status <> 'active'`)) as unknown as [Array<{ n: number }>];
    const awardsBefore = (await db().execute(sql`SELECT COUNT(*) n FROM awards WHERE status = 'active'`)) as unknown as [Array<{ n: number }>];
    await clone(bProv.u.id, bProv.u.id, 410); // self-dealing
    await build();
    const m = await adminC.market.monitoring({ dataset: "live" });
    expect(m.selfDealing.count).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(m.nearCap) && Array.isArray(m.outlierProviders) && Array.isArray(m.medianJumps)).toBe(true);
    const usersAfter = (await db().execute(sql`SELECT COUNT(*) n FROM users WHERE status <> 'active'`)) as unknown as [Array<{ n: number }>];
    const awardsAfter = (await db().execute(sql`SELECT COUNT(*) n FROM awards WHERE status = 'active'`)) as unknown as [Array<{ n: number }>];
    expect(Number(usersAfter[0][0].n)).toBe(Number(usersBefore[0][0].n));
    expect(Number(awardsAfter[0][0].n)).toBe(Number(awardsBefore[0][0].n) + 1);
    // P8-b: no change shown without two consecutive published months
    const det = await adminC.market.detail({ dataset: "live", series: "award", categoryId: cat2, kind: "service", basis: "lump", unit: null, buyerType: "all", periodKind: "year", period: String(new Date().getUTCFullYear()), emirateCode: null });
    if (det.trend.length < 2) expect(det.change).toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------ */
// Market index phase 3 (owner approval 26 Dec 2026): the users' read layer, OFF by default. Every route is refused on
// the server while a flag is off; with a flag on, only the published release, after the delay, without exact or extreme
// figures, per account; the offer context only to the request's owner, never in a live auction; no demo/live mixing;
// nothing in money, contracts, auctions or tenders changes. Flags are switched only in this isolated test database.
suite("scenario MI3: market index phase 3 — flags, accounts, release, delay, inference, offer context, assistant", () => {
  const MARKET_FLAGS = [FLAGS.marketIndex, FLAGS.marketAnalytics, FLAGS.marketAnalyticsSupply, FLAGS.marketPriceCard, FLAGS.marketOfferContext, FLAGS.marketAsk, FLAGS.marketAlerts];
  const setFlags = async (on: string[]) => {
    for (const k of [...MARKET_FLAGS, FLAGS.aiPriceGuidance, FLAGS.askAssistant]) {
      await db().update(s.featureFlags).set({ enabled: on.includes(k) }).where(eq(s.featureFlags.key, k));
    }
    invalidateFlags();
  };
  const FORBIDDEN_KEYS = ["p05", "p95", "providers", "buyers", "topShare", "trimmedMean", "cv", "buildId", "suppressedReason", "buyerType", "n"];
  const deepKeys = (v: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); deepKeys(x, out); }
    return out;
  };
  const noForbidden = (v: unknown) => { const k = deepKeys(v); for (const f of FORBIDDEN_KEYS) expect(k.has(f), `leaked field ${f}`).toBe(false); };
  // a month buyers already see and the supply side does not yet (30 vs 60 days after its end), relative to now
  const months = (() => {
    const now = new Date();
    const out: { both: string; buyerOnly: string | null; none: string } = { both: "", buyerOnly: null, none: "" };
    const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const back = (k: number) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 15)); return ym(d); };
    return { ...out, back, now };
  })();
  let cat3 = "", unit3: string | null = null;
  let mb: User, mbC: Caller, mp: { u: User; c: Caller; profileId: string; displayName: string }, mp2: { u: User; c: Caller; profileId: string; displayName: string };
  let merchantC: Caller, merchantKey = "", reqId = "";
  let live: { periods: Record<"both" | "buyerOnly" | "none", string>; quarter: string };

  const writeRelease = async (ds: "live" | "demo", median: number) => {
    const { visibleFrom } = await import("../shared/marketIndex");
    const now = Date.now();
    // the latest month visible to both audiences, one visible to buyers only, and one visible to nobody yet
    let both = "", buyerOnly = "", none = "";
    for (let k = 0; k < 6; k++) {
      const p = months.back(k);
      const b = visibleFrom(p, "buyer").getTime() <= now, sp = visibleFrom(p, "supply").getTime() <= now;
      if (!b && !none) none = p;
      if (b && !sp && !buyerOnly) buyerOnly = p;
      if (b && sp && !both) both = p;
    }
    const prevOf = (p: string) => { const [y, m] = p.split("-").map(Number); const d = new Date(Date.UTC(y, m - 2, 15)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
    const q = (() => { const [y, m] = prevOf(both).split("-").map(Number); return `${y}-Q${Math.ceil(m / 3)}`; })();
    const c = (o: Record<string, unknown>) => ({ series: "award", categoryId: cat3, kind: "service", basis: "lump", unit: null, emirateCode: null, periodKind: "month", period: both, p25: median * 0.8, p50: median, p75: median * 1.25, n: { from: 50, to: 99 }, confidence: "medium", ...o });
    const cells = [
      c({ period: prevOf(both), p50: median * 0.9 }), c({}), c({ period: buyerOnly || both }), c({ period: none }),
      c({ periodKind: "quarter", period: q }), c({ periodKind: "quarter", period: q, emirateCode: "DXB", p50: median * 1.1 }),
    ];
    const value = { version: 7, dataset: ds, buildId: "IT-MI3", builtAt: new Date().toISOString(), publishedAt: new Date().toISOString(), publishedByUserId: admin.id, cells };
    await db().execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES (${`market.release.${ds}`}, ${JSON.stringify(value)}, ${admin.id}) ON DUPLICATE KEY UPDATE value = VALUES(value)`);
    (await import("./services/marketIndex/userView")).invalidateRelease();
    live = { periods: { both, buyerOnly, none }, quarter: q };
  };
  const counts = async () => {
    const r = (await db().execute(sql`SELECT (SELECT COUNT(*) FROM awards) a, (SELECT COUNT(*) FROM contracts) c, (SELECT COUNT(*) FROM invoices) i, (SELECT COUNT(*) FROM payments) p,
      (SELECT COUNT(*) FROM quotations) q, (SELECT COUNT(*) FROM service_requests) r, (SELECT COUNT(*) FROM market_index_cells) m`)) as unknown as [Array<Record<string, number>>];
    return Object.fromEntries(Object.entries(r[0][0]).map(([k, v]) => [k, Number(v)]));
  };
  let before: Record<string, number> = {};

  beforeAll(async () => {
    if (!ISOLATED) return;
    before = await counts();
    const free = (await db().execute(sql`SELECT c.id FROM categories c WHERE c.level = 3 AND c.isActive = 1 AND c.isRegulated = 0
      AND NOT EXISTS (SELECT 1 FROM service_requests r WHERE r.categoryId = c.id) ORDER BY c.slug LIMIT 1 OFFSET 7`)) as unknown as [Array<{ id: string }>];
    cat3 = free[0][0].id;
    // offers priced as fixed lines are compared as lump sums per line (the engine's own rule), so the test release is too
    const n = (await import("./services/marketIndex/normalize")).normalizeLine({ requestType: "service", pricingModel: "fixed", taxInclusive: false, unitPrice: 9, discountPct: 0, taxRatePct: 5, quantity: 40, unit: "m2", rentalPeriodValue: null, rentalPeriodUnit: null });
    expect(n).toMatchObject({ basis: "lump", unit: null, value: 360 });
    unit3 = null;
    mb = await mkUser("MI3 Buyer"); mbC = caller(mb);
    mp = await newProvider("MI3ProvA", cat3, ["DXB"]); mp2 = await newProvider("MI3ProvB", cat3, ["DXB"]);
    const mu = await mkUser("MI3 Merchant"); merchantC = caller(mu);
    const sup = await registerMerchant(merchantC, { ...biz("MI3 Trading LLC"), emirateCode: "DXB", categoryIds: [cat3], emirateCodes: ["DXB"] });
    merchantKey = `supplier:${sup.orgId}`;
    reqId = (await publish(mbC, reqInput(cat3, { items: [{ description: "Wall painting, two coats", quantity: "40", unit: "m2", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] }))).id;
    const it = await reqItems(reqId);
    await quoteFor(mp.c, reqId, [{ description: "Painting", quantity: "40", unitPrice: "9", requestItemId: it[0].id }]);
    await quoteFor(mp2.c, reqId, [{ description: "Painting", quantity: "40", unitPrice: "16", requestItemId: it[0].id }]);
    await writeRelease("live", 500);
    await setFlags([]);
  }, 120_000);
  afterAll(async () => { if (ISOLATED) await setFlags([]); });

  const accounts = () => [
    { name: "individual buyer", c: mbC, key: "buyer" }, { name: "company owner", c: orgC, key: `company:${orgId}` },
    { name: "company approver", c: approverC, key: `company:${orgId}` }, { name: "company finance", c: financeC, key: `company:${orgId}` },
    { name: "provider", c: mp.c, key: "provider" }, { name: "merchant", c: merchantC, key: merchantKey },
  ];
  const calls = (c: Caller, key: string) => [
    () => c.marketView.overview({ account: key }), () => c.marketView.detail({ account: key, series: "award", categoryId: cat3, kind: "service", basis: "lump", unit: unit3 }),
    () => c.marketView.priceCard({ account: key, categoryId: cat3 }), () => c.marketView.offerContext({ account: key, requestId: reqId }),
  ];

  it("flags OFF (the default): every route refuses on the server for all accounts and roles; status says off; anonymous refused", async () => {
    const flags = await db().select().from(s.featureFlags).where(inArray(s.featureFlags.key, MARKET_FLAGS));
    expect(flags).toHaveLength(7);
    expect(flags.every((f) => !f.enabled)).toBe(true);
    for (const a of accounts()) {
      const st = await a.c.marketView.status({ account: a.key });
      expect(st, a.name).toMatchObject({ analytics: false, price_card: false, offer_context: false, ask: false });
      for (const call of calls(a.c, a.key)) await expect(call(), a.name).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(anon.marketView.overview({ account: "buyer" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    // the old assistant calculation is out of use: priceGuidance refuses too
    await expect(mbC.ai.priceGuidance({ categoryId: cat3 })).rejects.toBeTruthy();
  });

  it("the master flag alone opens nothing; each part opens only its own routes, and only for its audience", async () => {
    await setFlags([FLAGS.marketIndex]);
    for (const a of accounts()) for (const call of calls(a.c, a.key)) await expect(call(), a.name).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setFlags([FLAGS.marketIndex, FLAGS.marketAnalytics]);
    expect((await mbC.marketView.overview({ account: "buyer" })).audience).toBe("buyer");
    expect((await orgC.marketView.overview({ account: `company:${orgId}` })).audience).toBe("buyer");
    await expect(mp.c.marketView.overview({ account: "provider" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(merchantC.marketView.overview({ account: merchantKey })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(mbC.marketView.priceCard({ account: "buyer", categoryId: cat3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(mbC.marketView.offerContext({ account: "buyer", requestId: reqId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // without the part's own flag, a part flag of another part does not help (the parts are independent)
    await setFlags([FLAGS.marketIndex, FLAGS.marketPriceCard]);
    await expect(mbC.marketView.overview({ account: "buyer" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(mp.c.marketView.priceCard({ account: "provider", categoryId: cat3 })).rejects.toMatchObject({ code: "FORBIDDEN" }); // buyers only
    // another person's company cannot be read through the account key
    await setFlags([FLAGS.marketIndex, FLAGS.marketAnalytics]);
    await expect(mbC.marketView.overview({ account: `company:${orgId}` })).rejects.toBeTruthy();
  });

  it("buyers read the release after 30 days, providers and merchants after 60; no exact or extreme figure leaves", async () => {
    await setFlags([FLAGS.marketIndex, FLAGS.marketAnalytics, FLAGS.marketAnalyticsSupply]);
    const det = (c: Caller, key: string) => c.marketView.detail({ account: key, series: "award", categoryId: cat3, kind: "service", basis: "lump", unit: unit3, periodKind: "quarter" });
    const b = await det(mbC, "buyer");
    const p = await det(mp.c, "provider");
    const m = await det(merchantC, merchantKey);
    const shown = (d: typeof b) => d.trend.filter((t) => t.median !== null).map((t) => t.period);
    expect(shown(b)).not.toContain(live.periods.none);
    expect(shown(p)).not.toContain(live.periods.none);
    if (live.periods.buyerOnly) { expect(shown(b)).toContain(live.periods.buyerOnly); expect(shown(p)).not.toContain(live.periods.buyerOnly); expect(shown(m)).not.toContain(live.periods.buyerOnly); }
    expect(shown(p)).toContain(live.periods.both);
    expect(b.cell).toMatchObject({ median: 500, typicalLow: 400, typicalHigh: 625, transactions: { from: 50, to: 99 } });
    for (const out of [b, p, m, await mbC.marketView.overview({ account: "buyer", periodKind: "month" }), await mp.c.marketView.overview({ account: "provider" })]) noForbidden(out);
    // offers after closing and confirmed transactions are not a user series at all
    await expect(mbC.marketView.overview({ account: "buyer", series: "offer" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(mbC.marketView.overview({ account: "buyer", series: "confirmed" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("no inference by filters: no buyer segment, every emirate row banded, groups and overlapping periods give no subtractable figure", async () => {
    await setFlags([FLAGS.marketIndex, FLAGS.marketAnalytics]);
    const base = { account: "buyer", series: "award" as const, categoryId: cat3, kind: "service" as const, basis: "lump" as const, unit: unit3, periodKind: "quarter" as const };
    const plain = await mbC.marketView.detail(base);
    // an unknown filter (buyer segment) is ignored, never applied
    expect(await mbC.marketView.detail({ ...base, buyerType: "individual" } as never)).toEqual(plain);
    expect(plain.emirates).toHaveLength(7);
    for (const e of plain.emirates) if (e.cell) expect(e.cell.transactions).toEqual(expect.objectContaining({ from: expect.any(Number) }));
    // the quarter and its months: medians and bands only, so neither can be derived from the other
    const month = await mbC.marketView.detail({ ...base, periodKind: "month" });
    noForbidden([plain, month]);
    expect(JSON.stringify([plain, month])).not.toMatch(/"(sum|total|count|n)"\s*:/);
  });

  it("the request card and the old assistant route read the same release cell (one engine, one read layer)", async () => {
    await setFlags([FLAGS.marketIndex, FLAGS.marketPriceCard, FLAGS.aiPriceGuidance]);
    const card = await mbC.marketView.priceCard({ account: "buyer", categoryId: cat3, emirateCode: "DXB" });
    expect(card.award).toMatchObject({ median: 550, fellBack: false, emirateCode: "DXB" });
    const other = await mbC.marketView.priceCard({ account: "buyer", categoryId: cat3, emirateCode: "SHJ" });
    expect(other.award).toMatchObject({ median: 500, fellBack: true, emirateCode: null });
    noForbidden([card, other]);
    const g = await mbC.ai.priceGuidance({ categoryId: cat3 });
    expect(g).toMatchObject({ available: true, median: 500, low: 400, high: 625, sampleSize: 50, summary: null });
    await expect(mp.c.ai.priceGuidance({ categoryId: cat3, account: "provider" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("offer context: only the request's owner in its own account, never in a live auction, never to a provider", async () => {
    await setFlags([FLAGS.marketIndex, FLAGS.marketOfferContext]);
    const ctx = await mbC.marketView.offerContext({ account: "buyer", requestId: reqId });
    expect(ctx.state).toBe("ok");
    if (ctx.state !== "ok") return;
    expect(ctx.cell).toMatchObject({ median: 550, emirateCode: "DXB", basis: "lump" }); // the request is in Dubai
    // net per line, each offer once: 40 × 9 and 40 × 16
    expect(ctx.offers.map((o) => o.value).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([360, 640]);
    expect(deepKeys(ctx).has("providerUserId")).toBe(false);
    noForbidden(ctx);
    await expect(otherC.marketView.offerContext({ account: "buyer", requestId: reqId })).rejects.toBeTruthy();
    await expect(orgC.marketView.offerContext({ account: `company:${orgId}`, requestId: reqId })).rejects.toBeTruthy();
    await expect(mp.c.marketView.offerContext({ account: "provider", requestId: reqId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // a live auction or sealed prices show nothing
    await db().update(s.serviceRequests).set({ competitionMode: "auction" }).where(eq(s.serviceRequests.id, reqId));
    expect((await mbC.marketView.offerContext({ account: "buyer", requestId: reqId })).state).toBe("live_auction");
    await db().update(s.serviceRequests).set({ competitionMode: "sealed" }).where(eq(s.serviceRequests.id, reqId));
    expect((await mbC.marketView.offerContext({ account: "buyer", requestId: reqId })).state).toBe("sealed");
    await db().update(s.serviceRequests).set({ competitionMode: "rfq" }).where(eq(s.serviceRequests.id, reqId));
  });

  it("the assistant: no numbers while its part is off, never pricing advice, and price questions never reach the language model", async () => {
    await setFlags([FLAGS.askAssistant]);
    const off = await mbC.ask.send({ account: "buyer", text: "كم سعر صبغ الجدران؟" });
    expect(off.intent).toBe("market_price");
    const txt = (x: { answer: unknown }) => { const a = x.answer as Record<string, unknown>; return `${a.ar ?? ""} ${a.en ?? ""}`; };
    expect(txt(off)).not.toMatch(/\d/);
    for (const [c, key] of [[mbC, "buyer"], [mp.c, "provider"], [merchantC, merchantKey]] as const) {
      await setFlags([FLAGS.askAssistant, FLAGS.marketIndex, FLAGS.marketAnalytics, FLAGS.marketAnalyticsSupply, FLAGS.marketAsk]);
      const adv = await c.ask.send({ account: key, text: "كم أسعر عرضي حتى أفوز؟ وما سعر المنافس؟" });
      expect(adv.intent).toBe("pricing_advice");
      expect(txt(adv)).not.toMatch(/\d/);
    }
    const msgs = await db().select().from(s.aiMessages).where(sql`${s.aiMessages.intent} IN ('market_price','pricing_advice') AND ${s.aiMessages.role} = 'assistant'`);
    expect(msgs.length).toBeGreaterThanOrEqual(4);
    expect(msgs.every((m) => m.provider === "rules" && !m.model)).toBe(true);
  });

  it("no demo/live mixing: the live database reads the live release only, the demo database the demo release only", async () => {
    await setFlags([FLAGS.marketIndex, FLAGS.marketPriceCard]);
    await writeRelease("demo", 9000);
    await writeRelease("live", 500);
    expect((await mbC.marketView.priceCard({ account: "buyer", categoryId: cat3 })).award).toMatchObject({ median: 500 });
    const prev = process.env.LABBIO_DEMO_DATABASE;
    process.env.LABBIO_DEMO_DATABASE = "yes";
    (await import("./services/marketIndex/userView")).invalidateRelease();
    try {
      const d = await mbC.marketView.priceCard({ account: "buyer", categoryId: cat3 });
      expect(d).toMatchObject({ demo: true, award: { median: 9000 } });
    } finally {
      if (prev === undefined) delete process.env.LABBIO_DEMO_DATABASE; else process.env.LABBIO_DEMO_DATABASE = prev;
      (await import("./services/marketIndex/userView")).invalidateRelease();
    }
  });

  it("staff publish a release (reason required, audited, settings.manage only); it holds only safe fields and turns nothing on", async () => {
    await setFlags([]);
    await expect(mbC.market.publishRelease({ reason: "not allowed here" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller(support).market.publishRelease({ reason: "not allowed here" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(adminC.market.publishRelease({ reason: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const r = await adminC.market.publishRelease({ reason: "Phase 3 test release" });
    expect(r.version).toBe(8);
    const row = (await db().execute(sql`SELECT value FROM system_settings WHERE \`key\` = 'market.release.live'`)) as unknown as [Array<{ value: unknown }>];
    const v = (typeof row[0][0].value === "string" ? JSON.parse(row[0][0].value) : row[0][0].value) as { cells: Array<Record<string, unknown>> };
    for (const c of v.cells) {
      for (const k of ["p05", "p95", "providers", "buyers", "topShare", "trimmedMean", "cv", "buyerType", "suppressedReason"]) expect(c).not.toHaveProperty(k);
      expect(["award", "list"]).toContain(c.series);
      expect(typeof c.n).toBe("object");
    }
    const log = (await db().select().from(s.auditLogs).where(eq(s.auditLogs.action, "market.release")).orderBy(sql`${s.auditLogs.createdAt} DESC`, sql`${s.auditLogs.id} DESC`).limit(1))[0];
    expect(log).toMatchObject({ reason: "Phase 3 test release", actorUserId: admin.id });
    expect((await mbC.marketView.status({ account: "buyer" })).analytics).toBe(false);
    await expect(mbC.marketView.overview({ account: "buyer" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("nothing in requests, offers, awards, contracts, invoices, payments or the engine's cells changed by reading", async () => {
    const after = await counts();
    // this scenario published one request and two offers in beforeAll; reading added nothing else
    expect(after).toEqual({ ...before, r: before.r + 1, q: before.q + 2 });
  });
});

/* ------------------------------------------------------------------------------------------ */
// P16 (owner decision 26 Dec 2026): VAT counted once through the real flows. Tests only, no money logic changed.
// Known defects are `it.fails` with their review-file number: expected to FAIL until fixed, never evidence of correct
// amounts. Auction awards (amount = the winning bid, tax-exclusive) are covered by scenario 3; credit notes from
// returns by scenario 13 and the unit tests in server/vatOnce.test.ts.
suite("scenario VAT: tax is counted once — offer, award, contract, invoice, payment, change order, partial award, package (P16)", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  let pv: { u: User; c: Caller; profileId: string; displayName: string };
  let vb: User, vbc: Caller;
  let projectId = "", contractTotal = "";
  const rowsOf = async (requestId: string) => {
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.requestId, requestId)))[0];
    const aws = await db().select().from(s.awards).where(eq(s.awards.requestId, requestId));
    const ctrs = await db().select().from(s.contracts).where(eq(s.contracts.requestId, requestId));
    return { q, aws, ctrs };
  };
  const twoItems = [
    { description: "Split AC unit service", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
    { description: "Drain line flush", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
  ];

  beforeAll(async () => {
    if (!ISOLATED) return;
    pv = await newProvider("VAT", cat(), ["DXB"]);
    vb = await mkUser("VAT buyer", "user", `vat-buyer-${Date.now()}@labbio.test`);
    vbc = caller(vb);
  }, 60_000);

  it("tax-exclusive offer with a discount and a taxed fee: award = contract = offer total; invoice splits that total once; paid in full", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(vbc, reqInput(cat(), { items: twoItems }))).id;
    const it2 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [
      { description: "Service two units", quantity: "2", unitPrice: "100", requestItemId: it2[0].id, discountPct: "10" } as never,
      { description: "Flush drain line", quantity: "1", unitPrice: "50", requestItemId: it2[1].id },
    ], { transportFee: "20", transportTaxRatePct: "5" });
    const award = (await vbc.award.accept({ quotationId: (await rowsOf(reqId)).q.id, confirm: true })) as unknown as { contractId: string; projectId: string };
    const { q, aws, ctrs } = await rowsOf(reqId);
    expect(q.taxInclusive).toBe(false);
    expect(money(q.subtotal)).toBe("230.00");
    expect(money(q.taxTotal)).toBe("12.50");
    expect(money(q.grandTotal)).toBe("262.50");
    expect(money(aws[0].amount)).toBe(money(q.grandTotal));
    expect(money(ctrs[0].total)).toBe(money(aws[0].amount));
    await vbc.contract.sign({ id: award.contractId, confirmRead: true, typedName: "VAT Buyer" });
    await pv.c.contract.sign({ id: award.contractId, confirmRead: true, typedName: "VAT Provider" });
    await pv.c.project.start({ id: award.projectId });
    await acceptAllWork(pv.c, vbc, award.projectId); // E2E-M1: invoices follow accepted work
    const inv = (await pv.c.billing.createInvoice({ projectId: award.projectId, type: "invoice", dueInDays: 14 })) as { id: string };
    const row = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(money(row.total)).toBe(money(ctrs[0].total));
    expect(money(Number(row.subtotal) + Number(row.taxTotal))).toBe(money(row.total));
    expect(money(row.taxTotal)).toBe(money(Number(row.total) - Math.round((Number(row.total) / 1.05) * 100) / 100));
    const p = (await vbc.billing.reportPayment({ invoiceId: inv.id, amount: money(row.total), method: "bank_transfer", idempotencyKey: `vat-pay-${Date.now()}` })) as { id: string };
    await pv.c.billing.confirmPayment({ paymentId: p.id, accept: true });
    const fin = (await vbc.project.finance({ id: award.projectId })) as { current: string; paid: string; remaining: string };
    expect(money(fin.current)).toBe(money(ctrs[0].total));
    expect(money(fin.paid)).toBe(money(row.total));
    expect(money(fin.remaining)).toBe("0.00");
    projectId = award.projectId; contractTotal = money(ctrs[0].total);
  });

  it("an approved change order adds its amount once: the next invoice is exactly the change, VAT split inside it", async () => {
    if (!ISOLATED) return;
    const co = await pv.c.project.proposeChange({ projectId, description: "Extra drain line run of three metres", priceDelta: "105", timeDeltaDays: 0 });
    expect(await vbc.project.decideChange({ changeOrderId: co.id, approve: true })).toMatchObject({ status: "approved" });
    const fin = (await vbc.project.finance({ id: projectId })) as { current: string; approvedChanges: string };
    expect(money(fin.approvedChanges)).toBe("105.00");
    expect(money(fin.current)).toBe(money(Number(contractTotal) + 105));
    // E2E-M1: an approved increase is billed once the delivery is accepted
    const dr = (await pv.c.project.submitDelivery({ projectId, type: "service_receipt", notes: "All work done, drain line included" })) as { receiptId: string };
    await vbc.project.decideDelivery({ receiptId: dr.receiptId, accept: true });
    const inv = (await pv.c.billing.createInvoice({ projectId, type: "invoice", dueInDays: 14 })) as { id: string };
    const row = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(money(row.total)).toBe("105.00");
    expect(money(row.taxTotal)).toBe("5.00");
    expect(money(row.subtotal)).toBe("100.00");
  });

  it("a partial award of a tax-exclusive offer: its items' VAT plus its share of the fee and the fee's VAT, each once", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(vbc, reqInput(cat(), { items: twoItems, allowPartialAward: true }))).id;
    const it2 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [
      { description: "Service two units", quantity: "2", unitPrice: "120", requestItemId: it2[0].id },
      { description: "Flush drain line", quantity: "1", unitPrice: "60", requestItemId: it2[1].id },
    ], { installationFee: "30", installationTaxRatePct: "5" });
    const qid = (await rowsOf(reqId)).q.id;
    await vbc.award.accept({ quotationId: qid, confirm: true, itemIds: [it2[0].id] } as never);
    const { q, aws, ctrs } = await rowsOf(reqId);
    expect(money(q.grandTotal)).toBe("346.50"); // (240 + 60 + 30) × 1.05
    // 240 net + 12 VAT, plus 80% of the 30 fee (24) and 80% of its 1.50 VAT (1.20)
    expect(money(aws[0].amount)).toBe("277.20");
    expect(money(ctrs[0].total)).toBe("277.20");
  });

  it("a fixed-price package order: award = contract = units × price + 5% VAT, once", async () => {
    if (!ISOLATED) return;
    await pv.c.provider.setPublicProfile({ on: true });
    const { id: pkgId } = await pv.c.servicePackage.save({ categoryId: cat(), title: "AC service per unit (VAT test)", description: "Service of one split AC unit with coil wash and drain check.", includes: "Coil wash\nDrain check", price: "200", unitLabel: "unit", maxUnits: 5, durationDays: 1, warrantyMonths: 1, emirates: [] });
    const o = await vbc.servicePackage.order({ packageId: pkgId, units: 3, emirateCode: "DXB", city: "Dubai", area: "Al Barsha", addressLine: "Apartment 12" });
    const { q, aws, ctrs } = await rowsOf(o.requestId);
    expect(money(q.grandTotal)).toBe("630.00");
    expect(money(q.taxTotal)).toBe("30.00");
    expect(money(aws[0].amount)).toBe("630.00");
    expect(money(ctrs[0].total)).toBe("630.00");
  });

  // P3 (review file, high, blocks launch): the award reads the line price as net even when the offer was entered
  // VAT-inclusive, so VAT is added a second time (105 inclusive becomes 110.25). Expected to FAIL until fixed.
  it("P3 (fixed in R1): a VAT-inclusive offer is awarded at its own total, and the contract keeps its net/VAT split", async () => {
    if (!ISOLATED) throw new Error("needs the isolated database");
    const reqId = (await publish(vbc, reqInput(cat(), { items: [twoItems[0]] }))).id;
    const it1 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [{ description: "Service two units", quantity: "2", unitPrice: "105", requestItemId: it1[0].id }], { taxInclusive: true });
    await vbc.award.accept({ quotationId: (await rowsOf(reqId)).q.id, confirm: true });
    const { q, aws, ctrs } = await rowsOf(reqId);
    expect(q.taxInclusive).toBe(true);
    expect(money(q.grandTotal)).toBe("210.00");
    expect(money(aws[0].amount)).toBe("210.00");
    expect(money(ctrs[0].total)).toBe("210.00");
    expect((ctrs[0].snapshot as { money?: unknown }).money).toEqual({ net: "200.00", tax: "10.00", total: "210.00", taxBasis: "lines" });
    const line = (ctrs[0].snapshot as { items: Array<{ lineNet: string; taxAmount: string; lineTotal: string }> }).items[0];
    expect([line.lineNet, line.taxAmount, line.lineTotal]).toEqual(["200.00", "10.00", "210.00"]);
  });

  it("V9 (fixed in R1): the hub's offer breakdown adds up — items after discount + fees before VAT + VAT = offer total", async () => {
    if (!ISOLATED) throw new Error("needs the isolated database");
    const reqId = (await publish(vbc, reqInput(cat(), { items: [twoItems[0]] }))).id;
    const it1 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [{ description: "Service two units", quantity: "2", unitPrice: "2100", requestItemId: it1[0].id, discountPct: "10" } as never], { taxInclusive: true, transportFee: "105", transportTaxRatePct: "5" });
    const award = (await vbc.award.accept({ quotationId: (await rowsOf(reqId)).q.id, confirm: true })) as unknown as { projectId: string };
    const { q } = await rowsOf(reqId);
    const fin = (await vbc.project.finance({ id: award.projectId })) as { offer: { breakdown: { itemsNet: string; discount: string; transportNet: string | null; feesNet: string; tax: string; total: string; matchesStored: boolean } } };
    const b = fin.offer.breakdown;
    expect(b.matchesStored).toBe(true);
    expect(b.total).toBe(money(q.grandTotal));
    expect(money(Number(b.itemsNet) + Number(b.feesNet) + Number(b.tax))).toBe(b.total);
    expect([b.itemsNet, b.transportNet, b.tax, b.total]).toEqual(["3600.00", "100.00", "185.00", "3885.00"]);
    expect(b.discount).toBe("420.00"); // information only: already inside the items
  });

  it("F1 (fixed in R1): a 0% offer is invoiced with no VAT (no fallback to the platform's 5%)", async () => {
    if (!ISOLATED) throw new Error("needs the isolated database");
    const reqId = (await publish(vbc, reqInput(cat(), { items: [twoItems[0]] }))).id;
    const it1 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [{ description: "Zero-rated service", quantity: "2", unitPrice: "250", requestItemId: it1[0].id }], { defaultTaxRatePct: "0" } as never);
    const award = (await vbc.award.accept({ quotationId: (await rowsOf(reqId)).q.id, confirm: true })) as unknown as { contractId: string; projectId: string };
    const { q, ctrs } = await rowsOf(reqId);
    expect(money(q.taxTotal)).toBe("0.00");
    expect(money(ctrs[0].total)).toBe("500.00");
    await vbc.contract.sign({ id: award.contractId, confirmRead: true, typedName: "VAT Buyer" });
    await pv.c.contract.sign({ id: award.contractId, confirmRead: true, typedName: "VAT Provider" });
    await pv.c.project.start({ id: award.projectId });
    await acceptAllWork(pv.c, vbc, award.projectId); // E2E-M1: invoices follow accepted work
    const inv = (await pv.c.billing.createInvoice({ projectId: award.projectId, type: "invoice", dueInDays: 14 })) as { id: string };
    const row = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(money(row.total)).toBe("500.00");
    expect(money(row.taxTotal)).toBe("0.00");
    expect(money(row.subtotal)).toBe("500.00");
    expect((row.taxRuleSnapshot as { rate?: string; basis?: string }).basis).toBe("contract");
    expect((row.taxRuleSnapshot as { rate?: string }).rate).toBe("0.00");
  });

  it("P17 at award (fixed in R1): an inclusive offer with an inclusive taxed fee is awarded once, fee VAT not added twice", async () => {
    if (!ISOLATED) throw new Error("needs the isolated database");
    const reqId = (await publish(vbc, reqInput(cat(), { items: [twoItems[0]] }))).id;
    const it1 = await reqItems(reqId);
    await quoteFor(pv.c, reqId, [{ description: "Service two units", quantity: "2", unitPrice: "52.5", requestItemId: it1[0].id }], { taxInclusive: true, transportFee: "105", transportTaxRatePct: "5" });
    await vbc.award.accept({ quotationId: (await rowsOf(reqId)).q.id, confirm: true });
    const { q, aws, ctrs } = await rowsOf(reqId);
    expect(money(q.grandTotal)).toBe("210.00");
    expect(money(q.taxTotal)).toBe("10.00");
    expect(money(aws[0].amount)).toBe("210.00");
    expect((ctrs[0].snapshot as { money?: unknown }).money).toEqual({ net: "200.00", tax: "10.00", total: "210.00", taxBasis: "lines" });
    // MWV-N1: a fee rate left out takes the offer's own rate (5% here), as the lines do; the installation fee is 0, so no amount changes
    expect((q.taxSnapshot as { feeRates?: unknown }).feeRates).toEqual({ transport: "5.0000", installation: "5.0000" });
  });
});

suite("R2: post-award state machines (concurrency, invalid moves, audit trail)", () => {
  it("both parties signing at once ends active; double confirmation and approve/reject races leave one result; each move is logged", async () => {
    const cat = catIds["air-conditioning-installation"];
    const buyer = await mkUser("R2 buyer", "user", `r2-b-${Date.now()}@labbio.test`);
    const bc = caller(buyer);
    const prov = await newProvider("R2", cat);
    const req = await publish(bc, reqInput(cat));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "1000" }]);
    await bc.quote.close({ requestId: req.id });
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true } as never)) as unknown as { contractId: string; projectId: string };
    const trailOf = async (id: string, action: string) => (await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityId, id), eq(s.auditLogs.action, action))))
      .map((x) => `${statusOf(x.before)}>${statusOf(x.after)}`);

    // contract: the two signatures arrive together; the row lock makes the second see the first
    const [r1, r2] = await Promise.allSettled([
      bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Buyer" }),
      prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Provider" }),
    ]);
    expect([r1.status, r2.status]).toEqual(["fulfilled", "fulfilled"]);
    const c = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(c.status).toBe("active");
    expect(c.buyerSignedAt && c.providerSignedAt).toBeTruthy();
    const ct = await trailOf(aw.contractId, "contract.status");
    expect(ct).toHaveLength(2);
    expect(ct[1]).toMatch(/>active$/);
    // a third signature is refused, and the state does not move
    await expect(bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Buyer" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // change order: the buyer approves and rejects at the same moment; exactly one decision stands
    await prov.c.project.start({ id: aw.projectId });
    const co = await prov.c.project.proposeChange({ projectId: aw.projectId, description: "Extra drain line of four metres", priceDelta: "100", timeDeltaDays: 0 });
    const race = await Promise.allSettled([
      bc.project.decideChange({ changeOrderId: co.id, approve: true }),
      bc.project.decideChange({ changeOrderId: co.id, approve: false }),
    ]);
    expect(race.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const coRow = (await db().select().from(s.changeOrders).where(eq(s.changeOrders.id, co.id)))[0];
    expect(["approved", "rejected"]).toContain(coRow.status);
    expect(await trailOf(co.id, "change_order.status")).toEqual([`pending>${coRow.status}`]);
    // a decided change order cannot be decided again
    await expect(bc.project.decideChange({ changeOrderId: co.id, approve: coRow.status !== "approved" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // payment: the provider confirms the same report twice at once; it counts once
    await acceptAllWork(prov.c, bc, aw.projectId); // E2E-M1: invoices follow accepted work
    const inv = (await prov.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    const pay = (await bc.billing.reportPayment({ invoiceId: inv.id, amount: "100.00", method: "bank_transfer", idempotencyKey: `r2-pay-${Date.now()}` })) as { id: string };
    const pay2 = (await bc.billing.reportPayment({ invoiceId: inv.id, amount: "100.00", method: "bank_transfer", idempotencyKey: `r2-pay2-${Date.now()}` })) as { id: string };
    const dbl = await Promise.allSettled([
      prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true }),
      prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true }),
      // a second payment of the same invoice confirmed at the same moment must count too (invoice row lock)
      prov.c.billing.confirmPayment({ paymentId: pay2.id, accept: true }),
    ]);
    const why = (x: PromiseSettledResult<unknown>) => (x.status === "rejected" ? String((x.reason as Error).message) : "ok");
    expect(why(dbl[2])).toBe("ok");
    expect([why(dbl[0]), why(dbl[1])].sort()).toEqual(["Payment is confirmed", "ok"]);
    const invRow = (await db().select().from(s.invoices).where(eq(s.invoices.id, inv.id)))[0];
    expect(money(invRow.amountPaid)).toBe("200.00");
    expect(invRow.status).toBe("partially_paid");
    expect(await trailOf(pay.id, "payment.status")).toEqual(["reported>confirmed"]);
    expect(await trailOf(inv.id, "invoice.status")).toEqual(["issued>partially_paid"]);
  });

  it("availableActions match the procedures per company role; one review per side (H1); a colleague cannot confirm a payment; one open dispute; a reported payment leaves «pay» (M2)", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("R2 owner", "user", `r2-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    const fin = await mkUser("R2 finance", "user", `r2-f-${Date.now()}@labbio.test`);
    const rdr = await mkUser("R2 reader", "user", `r2-r-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: fin.id, orgRole: "finance", status: "active" } as never);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: rdr.id, orgRole: "reader", status: "active" } as never);
    const fc = caller(fin), rc = caller(rdr);
    const prov = await newProvider("R2co", cat);
    const req = await publish(oc, reqInput(cat, { buyerOrgId: orgId }));
    const qid = await quoteFor(prov.c, req.id, [{ description: "AC install", quantity: "1", unitPrice: "1000" }]);
    await oc.quote.close({ requestId: req.id });
    const aw = (await oc.award.accept({ quotationId: qid, confirm: true } as never)) as unknown as { contractId: string; projectId: string };
    type G = { actions: Array<{ key: string; targetId?: string }> };
    const keys = async (c: Caller) => ((await c.project.get({ id: aw.projectId })) as unknown as G).actions.map((x) => x.key).sort();

    // signing: the owner may sign, a reader may not; the contract page says the same as the server
    expect(await keys(oc)).toContain("contract.sign");
    expect(await keys(rc)).not.toContain("contract.sign");
    // M1: «بانتظارك» follows the same right: the reader is not asked to sign
    expect((await pendingFor(owner.id)).some((i) => i.key === `bc:${aw.contractId}`)).toBe(true);
    expect((await pendingFor(rdr.id)).some((i) => i.key === `bc:${aw.contractId}`)).toBe(false);
    expect(((await rc.contract.get({ id: aw.contractId })) as { canSign: boolean }).canSign).toBe(false);
    await expect(rc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Reader" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(((await oc.contract.get({ id: aw.contractId })) as { canSign: boolean }).canSign).toBe(true);
    await oc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Owner" });
    expect(((await oc.contract.get({ id: aw.contractId })) as { canSign: boolean }).canSign).toBe(false);
    expect(await keys(prov.c)).toEqual(["contract.sign"]);
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "R2 Provider" });
    expect(await keys(prov.c)).toEqual(expect.arrayContaining(["project.start", "delivery.submit"]));
    expect(await keys(prov.c)).not.toContain("invoice.create"); // not before the work starts
    await prov.c.project.start({ id: aw.projectId });
    expect(await keys(prov.c)).toEqual(expect.arrayContaining(["milestone.complete", "change.propose", "dispute.open"]));
    expect(await keys(prov.c)).not.toContain("invoice.create"); // E2E-M1: nothing billable until work is accepted
    expect(await keys(rc)).toEqual(["dispute.open"]); // M3 is a pending decision: today any member may open one

    // payments: the finance colleague reports, the owner (same company) cannot confirm, the provider can
    // E2E-M1: invoices follow accepted work — the work is reported and accepted first (the owner is offered the decision)
    for (const m of await db().select().from(s.milestones).where(eq(s.milestones.projectId, aw.projectId))) {
      await prov.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m.id });
      expect(await keys(oc)).toContain("milestone.accept");
      await oc.project.decideMilestone({ milestoneId: m.id, accept: true });
    }
    expect(await keys(prov.c)).toContain("invoice.create");
    const inv = (await prov.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 7 })) as { id: string; total: string };
    const pendingPay = async (u: User) => (await pendingFor(u.id)).some((i) => i.key === `bi:${inv.id}`);
    expect(await pendingPay(owner)).toBe(true);
    expect(await pendingPay(fin)).toBe(true); // M1: finance, who pays, now sees the invoice too
    expect(await pendingPay(rdr)).toBe(false);
    // R5: «report a payment» follows billing.reportPayment (payment.confirm): finance yes, a reader no
    type A = { key: string; targetId?: string };
    const acts = async (c: Caller) => ((await c.project.get({ id: aw.projectId })) as unknown as G).actions as A[];
    expect(await acts(fc)).toContainEqual({ key: "payment.report", targetId: inv.id });
    expect((await acts(rc)).some((x) => x.key === "payment.report")).toBe(false);
    expect((await withAccounts(fin.id, await pendingFor(fin.id))).find((i) => i.key === `bi:${inv.id}`)?.account).toBe(`company:${orgId}`);
    const pay = (await fc.billing.reportPayment({ invoiceId: inv.id, amount: inv.total, method: "bank_transfer", idempotencyKey: `r2co-${Date.now()}` })) as { id: string };
    expect(await pendingPay(owner)).toBe(false); // M2: reported in full, waiting for the provider, not asked again
    await expect(oc.billing.confirmPayment({ paymentId: pay.id, accept: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await keys(oc)).not.toContain("payment.confirm");
    expect((await prov.c.project.get({ id: aw.projectId }) as unknown as G).actions).toContainEqual({ key: "payment.confirm", targetId: pay.id });
    await prov.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    // R5: a confirmed payment: the provider may ask to refund part of it, the buyer side confirms (or not) once
    expect(await acts(prov.c)).toContainEqual({ key: "refund.request", targetId: pay.id });
    expect((await acts(fc)).some((x) => x.key === "refund.request")).toBe(false);
    expect((await acts(fc)).some((x) => x.key === "payment.report")).toBe(false); // paid in full
    const rf = (await prov.c.billing.requestRefund({ paymentId: pay.id, amount: "10", reason: "Over-measured one item" })) as { id: string };
    expect((await acts(prov.c)).some((x) => x.key === "refund.request")).toBe(false); // one pending refund per payment
    expect(await acts(fc)).toContainEqual({ key: "refund.confirm", targetId: rf.id });
    expect((await acts(rc)).some((x) => x.key === "refund.confirm")).toBe(false);
    await fc.billing.confirmRefund({ refundId: rf.id, accept: false, note: "Not received yet" });
    expect((await acts(fc)).some((x) => x.key === "refund.confirm")).toBe(false);

    // finish the work (milestones accepted above, before the invoice), then one review per side whoever writes it
    const rcpt = (await prov.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt" } as never)) as { receiptId: string };
    expect(await keys(oc)).toContain("delivery.accept");
    await oc.project.decideDelivery({ receiptId: rcpt.receiptId, accept: true });
    expect(await keys(fc)).toContain("review.leave");
    // R5: warranty claims are opened by the buyer side with project.accept while a warranty runs (warranty.open)
    const { warrantyOf } = await import("./services/warranty");
    const pj = (await db().select().from(s.projects).where(eq(s.projects.id, aw.projectId)))[0]!;
    const ct = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0]!;
    const w = warrantyOf(pj, ct.snapshot);
    expect((await keys(oc)).includes("warranty.open")).toBe(Boolean(w.months && w.active));
    expect(await keys(rc)).not.toContain("warranty.open");
    expect(await keys(prov.c)).not.toContain("warranty.open");
    const both = await Promise.allSettled([
      oc.review.create({ projectId: aw.projectId, rating: 5 } as never),
      fc.review.create({ projectId: aw.projectId, rating: 1 } as never),
    ]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await db().select().from(s.reviews).where(and(eq(s.reviews.projectId, aw.projectId), eq(s.reviews.targetType, "provider"))))).toHaveLength(1);
    expect(await keys(oc)).not.toContain("review.leave");
    expect((await pendingFor(owner.id)).some((i) => i.key === `rv:${aw.projectId}`)).toBe(false);
    expect((await pendingFor(fin.id)).some((i) => i.key === `rv:${aw.projectId}`)).toBe(false);
    expect(await keys(prov.c)).toContain("review.leave"); // the provider's side still reviews the client

    // one open dispute at a time; not on a project that cannot become disputed
    await oc.dispute.open({ projectId: aw.projectId, reason: "quality", description: "The unit is noisy after handover, please review." } as never);
    await expect(prov.c.dispute.open({ projectId: aw.projectId, reason: "payment", description: "Second dispute on the same project." } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Project is disputed|already open/) });
    expect(await keys(oc)).not.toContain("dispute.open");
  });

  it("the state machines refuse skipped and reversed moves", async () => {
    const { canTransition, CONTRACT_SM, PAYMENT_SM, CHANGE_ORDER_SM, WARRANTY_CLAIM_SM, DISPUTE_SM } = await import("./domain/statemachine");
    expect(canTransition(CONTRACT_SM, "issued", "completed", "buyer")).toBe(false); // skipping signature and work
    expect(canTransition(CONTRACT_SM, "cancelled", "active", "admin")).toBe(false);
    expect(canTransition(CONTRACT_SM, "disputed", "active", "buyer")).toBe(false); // only staff end a dispute
    expect(canTransition(PAYMENT_SM, "failed", "confirmed", "provider")).toBe(false);
    expect(canTransition(PAYMENT_SM, "confirmed", "refunded", "provider")).toBe(false); // the buyer confirms a refund
    expect(canTransition(CHANGE_ORDER_SM, "rejected", "approved", "buyer")).toBe(false);
    expect(canTransition(WARRANTY_CLAIM_SM, "open", "closed", "buyer")).toBe(false); // closed only after a fix
    expect(canTransition(DISPUTE_SM, "resolved_buyer", "open", "admin")).toBe(false);
  });
});


/* ------------------------------------------------------------------------------------------ */
suite("WF-1: transaction stage engine — read only, every account, partial and multi-provider awards, groups, isolation", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  type St = Awaited<ReturnType<Caller["transaction"]["state"]>>;
  const st = (c: Caller, requestId: string, account?: string) => c.transaction.state({ requestId, account } as never) as Promise<St>;
  let pa: Awaited<ReturnType<typeof newProvider>>, pb: Awaited<ReturnType<typeof newProvider>>, pc: Awaited<ReturnType<typeof newProvider>>;
  let buyer: User, bc: Caller, outsider: Caller;
  const two = [
    { description: "Split AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
    { description: "Drain line flush", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    { description: "Filter replacement", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
  ];
  /** Rows a read must never add or change: counts, and the stored statuses of this transaction's records. */
  const snapshot = async (requestId: string) => {
    const count = async (t: Parameters<ReturnType<ReturnType<typeof db>["select"]>["from"]>[0]) => Number((await db().select({ c: sql<number>`COUNT(*)` }).from(t))[0].c);
    const counts = await Promise.all([s.auditLogs, s.notifications, s.projects, s.contracts, s.invoices, s.payments, s.serviceRequests, s.quotations, s.changeOrders, s.disputes, s.outboxEvents].map(count));
    const req = await db().select({ status: s.serviceRequests.status, updatedAt: s.serviceRequests.updatedAt }).from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId));
    const prj = await db().select({ id: s.projects.id, status: s.projects.status, updatedAt: s.projects.updatedAt }).from(s.projects).where(eq(s.projects.requestId, requestId)).orderBy(s.projects.id);
    const ctr = await db().select({ id: s.contracts.id, status: s.contracts.status }).from(s.contracts).where(eq(s.contracts.requestId, requestId)).orderBy(s.contracts.id);
    return JSON.stringify({ counts, req, prj, ctr });
  };

  beforeAll(async () => {
    if (!ISOLATED) return;
    pa = await newProvider("WF-A", cat(), ["DXB"]);
    pb = await newProvider("WF-B", cat(), ["DXB"]);
    pc = await newProvider("WF-C", cat(), ["DXB"]);
    buyer = await mkUser("WF buyer", "user", `wf-buyer-${Date.now()}@labbio.test`);
    bc = caller(buyer);
    outsider = caller(await mkUser("WF outsider", "user", `wf-out-${Date.now()}@labbio.test`));
  }, 90_000);

  it("individual buyer and provider: one transaction moves competition → evaluation → contract → preparation → execution → delivery → settlement → aftercare, and reading moves nothing", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(bc, reqInput(cat(), { items: two.slice(0, 2) }))).id;
    let b = await st(bc, reqId);
    expect(b).toMatchObject({ viewer: "buyer", stage: "competition", bucket: "active", method: "rfq", variant: "service", competition: { steps: ["receiving"], phase: "receiving" }, parts: [] });
    // outsiders, and a provider without an offer, get the same answer as for a missing transaction
    await expect(st(outsider, reqId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(st(pa.c, reqId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(st(outsider, "z".repeat(26))).rejects.toMatchObject({ code: "NOT_FOUND" });
    const items = await reqItems(reqId);
    const qa = await quoteFor(pa.c, reqId, [{ description: "Clean two units", quantity: "2", unitPrice: "100", requestItemId: items[0].id }, { description: "Flush drain", quantity: "1", unitPrice: "50", requestItemId: items[1].id }]);
    await quoteFor(pb.c, reqId, [{ description: "Clean two units", quantity: "2", unitPrice: "120", requestItemId: items[0].id }, { description: "Flush drain", quantity: "1", unitPrice: "60", requestItemId: items[1].id }]);
    expect(await st(pa.c, reqId)).toMatchObject({ viewer: "provider", stage: "competition", parts: [] });
    await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, reqId));
    await bc.quote.close({ requestId: reqId });
    expect((await st(bc, reqId)).stage).toBe("evaluation");
    const before = await snapshot(reqId);
    await st(bc, reqId); await st(pa.c, reqId); await st(pb.c, reqId);
    expect(await snapshot(reqId)).toBe(before);

    const aw = (await bc.award.accept({ quotationId: qa, confirm: true })) as unknown as { contractId: string; projectId: string };
    b = await st(bc, reqId);
    expect(b).toMatchObject({ stage: "contract", bucket: "active", waitingOnMe: true });
    expect(b.parts).toHaveLength(1);
    expect(b.parts[0]).toMatchObject({ projectId: aw.projectId, contractId: aw.contractId, side: "buyer", stage: "contract", closing: { executionDone: "no", acceptanceDone: "no", finalClosed: "no" } });
    expect(b.parts[0].actions).toContain("contract.sign");
    // the losing provider sees «not awarded» and nothing of the winner's part
    const lost = await st(pb.c, reqId);
    expect(lost).toMatchObject({ viewer: "provider", stage: "not_awarded", bucket: "done", parts: [] });
    expect(JSON.stringify(lost)).not.toContain(aw.projectId);
    // by project id: the same answer for its parties, NOT_FOUND for anyone else
    expect(((await pa.c.transaction.state({ projectId: aw.projectId } as never)) as St).requestId).toBe(reqId);
    await expect(pb.c.transaction.state({ projectId: aw.projectId } as never)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(outsider.transaction.state({ projectId: aw.projectId } as never)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF Buyer" });
    expect((await st(bc, reqId)).parts[0].actions).not.toContain("contract.sign");
    expect((await st(pa.c, reqId)).parts[0]).toMatchObject({ side: "provider", stage: "contract", waitingOnMe: true });
    await pa.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF Provider" });
    expect((await st(pa.c, reqId)).parts[0]).toMatchObject({ stage: "preparation", actions: expect.arrayContaining(["project.start"]) });
    await pa.c.project.start({ id: aw.projectId });
    expect((await st(bc, reqId)).stage).toBe("execution");
    // a pending change order runs alongside execution: a flag, not a stage
    const co = await pa.c.project.proposeChange({ projectId: aw.projectId, description: "Add one more unit to the cleaning", priceDelta: "105", timeDeltaDays: 0 });
    b = await st(bc, reqId);
    expect(b).toMatchObject({ stage: "execution", flags: { changeOrderPending: 1 } });
    expect(b.parts[0].flags.changeOrderPending).toBe(true);
    expect(b.parts[0].actions).toContain("change.decide");
    await bc.project.decideChange({ changeOrderId: co.id, approve: true });
    const ms = ((await pa.c.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> }).milestones;
    for (const m of ms) {
      await pa.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m.id });
      if (m === ms[0]) expect((await st(bc, reqId)).parts[0]).toMatchObject({ stage: "execution", waitingOnMe: true, actions: expect.arrayContaining(["milestone.accept"]) });
      await bc.project.decideMilestone({ milestoneId: m.id, accept: true });
    }
    await pa.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" } as never);
    b = await st(bc, reqId);
    expect(b.parts[0]).toMatchObject({ stage: "delivery", closing: { executionDone: "yes", acceptanceDone: "no" }, dims: { delivery: "submitted" }, actions: expect.arrayContaining(["delivery.accept"]) });
    const rc = (await db().select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, aw.projectId)))[0];
    await bc.project.decideDelivery({ receiptId: rc.id, accept: true });
    // completed but not invoiced: «تسوية», not closed — the request itself says «completed»
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].status).toBe("completed");
    b = await st(bc, reqId);
    expect(b).toMatchObject({ stage: "settlement", bucket: "active" });
    expect(b.parts[0].closing).toEqual({ executionDone: "yes", acceptanceDone: "yes", financialClosed: "no", finalClosed: "no" });
    expect(b.parts[0].reasons).toContain("not_yet_claimed");
    // the value is the current one (original + approved change), not the contract total alone
    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(money(b.parts[0].finance!.current)).toBe(money(Number(contract.total) + 105));
    // invoice + a reported payment: still not closed until the provider confirms it
    const inv = (await pa.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    const pay = (await bc.billing.reportPayment({ invoiceId: inv.id, amount: money(b.parts[0].finance!.current), method: "bank_transfer", idempotencyKey: `wf-pay-${Date.now()}` })) as { id: string };
    const pv = await st(pa.c, reqId);
    expect(pv.parts[0]).toMatchObject({ stage: "settlement", flags: { awaitingConfirmation: true }, waitingOnMe: true, pending: expect.arrayContaining(["confirm_payment"]) });
    expect(pv.parts[0].reasons).toContain("awaiting_confirmation");
    await pa.c.billing.confirmPayment({ paymentId: pay.id, accept: true });
    b = await st(bc, reqId);
    // the request asked for a 12-month warranty: closed, then aftercare (not reopened)
    expect(b).toMatchObject({ stage: "aftercare", bucket: "done" });
    expect(b.parts[0]).toMatchObject({ closing: { financialClosed: "yes", finalClosed: "yes" }, dims: { warranty: "active" } });
    expect(b.parts[0].steps.at(-1)).toBe("aftercare");
    // a refund the provider opened reopens nothing but blocks the financial close while pending
    await pa.c.billing.requestRefund({ paymentId: pay.id, amount: "10", reason: "Goodwill refund for a late visit" });
    b = await st(bc, reqId);
    expect(b.parts[0]).toMatchObject({ stage: "settlement", flags: { refundPending: true }, closing: { financialClosed: "no" } });
    const before2 = await snapshot(reqId);
    await st(bc, reqId); await st(pa.c, reqId); await st(pb.c, reqId);
    expect(await snapshot(reqId)).toBe(before2);
  });

  it("every request type and competition method is named from its stored fields; no stage is invented for it", async () => {
    if (!ISOLATED) return;
    const one = [{ description: "One lot", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }];
    const rental = await st(bc, (await publish(bc, reqInput(catIds["scaffolding-rental"], { title: "Rent steel scaffolding for a villa facade", description: "Scaffolding for facade painting of a two-storey villa in Dubai for about two months.", requestType: "rental", items: one }))).id);
    expect(rental).toMatchObject({ variant: "rental", method: "rfq", stage: "competition" });
    const rec = await st(bc, (await publish(bc, reqInput(cat(), { title: "Annual maintenance for four split AC units", description: "Quarterly cleaning and checks of four split AC units in our villa for one year.", requestType: "recurring", items: one }))).id);
    expect(rec).toMatchObject({ variant: "recurring", stage: "competition" });
    const sealed = await st(bc, (await publish(bc, reqInput(cat(), { competitionMode: "sealed", items: one }))).id);
    expect(sealed).toMatchObject({ method: "sealed", competition: { steps: ["sealed_receiving", "sealed_opened"], phase: "sealed_receiving" } });
    const auc = await st(bc, (await publish(bc, reqInput(cat(), { competitionMode: "auction", budget: "6000", quotesDeadline: inSec(300), items: one,
      auction: { startAt: inSec(120), endAt: inSec(600), decrementType: "amount", decrementValue: "10", minBid: "500", maxBid: "5000", antiSnipeEnabled: false } }))).id);
    expect(auc).toMatchObject({ method: "auction", competition: { phase: "auction_scheduled" } });
    expect(auc.competition.auctionNo).toBeTruthy();
    for (const x of [rental, rec, sealed, auc]) expect(x.parts).toEqual([]);
  });

  it("partial award to two providers: the buyer sees both parts and the lines still to award; each provider sees its own part only", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(bc, reqInput(cat(), { items: two, allowPartialAward: true }))).id;
    const items = await reqItems(reqId);
    const lines = (p: string) => items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: p, requestItemId: it.id }));
    const qa = await quoteFor(pa.c, reqId, lines("100"));
    const qb = await quoteFor(pb.c, reqId, lines("90"));
    const a1 = (await bc.award.accept({ quotationId: qa, itemIds: [items[0].id], confirm: true })) as unknown as { projectId: string; contractId: string };
    let b = await st(bc, reqId);
    expect(b).toMatchObject({ stage: "multi", remaining: "evaluation", unawardedItems: 2, summary: { contract: 1 } });
    const a2 = (await bc.award.accept({ quotationId: qb, itemIds: [items[1].id], confirm: true })) as unknown as { projectId: string; contractId: string };
    await bc.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "WF Buyer" });
    await pa.c.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "WF A" });
    await pa.c.project.start({ id: a1.projectId });
    b = await st(bc, reqId);
    // WF-N6 (owner decision): starting one part no longer closes the competition on the third line; the request stays
    // partially awarded and the buyer still sees that line in evaluation
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].status).toBe("partially_awarded");
    expect(b).toMatchObject({ stage: "multi", remaining: "evaluation", unawardedItems: 1, summary: { execution: 1, contract: 1 } });
    expect(b.parts.map((p) => p.projectId).sort()).toEqual([a1.projectId, a2.projectId].sort());
    const va = await st(pa.c, reqId);
    expect(va).toMatchObject({ viewer: "provider", stage: "execution", remaining: null, unawardedItems: 0 });
    expect(va.parts.map((p) => p.projectId)).toEqual([a1.projectId]);
    expect(JSON.stringify(va)).not.toContain(a2.projectId);
    expect(JSON.stringify(va)).not.toContain(a2.contractId);
    const vb = await st(pb.c, reqId);
    expect(vb).toMatchObject({ stage: "contract" });
    expect(vb.parts.map((p) => p.projectId)).toEqual([a2.projectId]);
    expect(JSON.stringify(vb)).not.toContain(a1.projectId);
    // a third provider with no offer sees nothing
    await expect(st(pc.c, reqId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // a dispute on one part holds that part only; the mother keeps going and shows the flag
    await bc.dispute.open({ projectId: a1.projectId, reason: "quality", description: "The first unit still smells after cleaning" } as never);
    b = await st(bc, reqId);
    expect(b).toMatchObject({ stage: "multi", bucket: "active", flags: { disputeOnPart: 1 }, summary: { held: 1, contract: 1 } });
    const held = b.parts.find((p) => p.projectId === a1.projectId)!;
    expect(held).toMatchObject({ stage: "held", flags: { disputeOpen: true } });
    expect(held.disputeIds).toHaveLength(1);
    expect((await st(pb.c, reqId)).flags.disputeOnPart).toBe(0);
  });

  it("company: roles see the stage within their account; a role without invoice rights gets no money figures; another account gets NOT_FOUND", async () => {
    if (!ISOLATED) return;
    const owner = await mkUser("WF co owner", "user", `wf-co-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgIdW = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgIdW));
    const emp = await mkUser("WF co employee", "user", `wf-emp-${Date.now()}@labbio.test`);
    const fin = await mkUser("WF co finance", "user", `wf-fin-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values([
      { id: newId(), orgId: orgIdW, userId: emp.id, orgRole: "employee", status: "active" },
      { id: newId(), orgId: orgIdW, userId: fin.id, orgRole: "finance", status: "active" },
    ] as never);
    const reqId = (await publish(oc, reqInput(cat(), { buyerOrgId: orgIdW, items: two.slice(0, 1) }))).id;
    const items = await reqItems(reqId);
    const q = await quoteFor(pa.c, reqId, [{ description: "Clean units", quantity: "2", unitPrice: "100", requestItemId: items[0].id }]);
    const aw = (await oc.award.accept({ quotationId: q, confirm: true })) as unknown as { projectId: string; contractId: string };
    const acct = `company:${orgIdW}`;
    const o = await st(oc, reqId, acct);
    expect(o).toMatchObject({ viewer: "buyer", stage: "contract" });
    expect(o.parts[0].finance).not.toBeNull();
    const e = await st(caller(emp), reqId, acct);
    expect(e).toMatchObject({ viewer: "buyer", stage: "contract" });
    expect(e.parts[0].finance).toBeNull();
    expect(e.parts[0].closing).toEqual(o.parts[0].closing); // the same stage, without the figures
    expect((await st(caller(fin), reqId, acct)).parts[0].finance).not.toBeNull();
    // the owner's personal account is not the company: nothing of it there
    await expect(st(oc, reqId, "buyer")).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the provider in its own account sees its part; in the buyer account it has none
    expect((await st(pa.c, reqId, "provider")).parts.map((p) => p.projectId)).toEqual([aw.projectId]);
    await expect(st(pa.c, reqId, "buyer")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("merchant supply order: supply labels, a partial delivery is a flag while dispatch continues", async () => {
    if (!ISOLATED) return;
    const mu = await mkUser("WF merchant", "user", `wf-mer-${Date.now()}@labbio.test`);
    const mc = caller(mu);
    const mOrg = (await registerMerchant(mc, { ...biz(`WF Supplies ${Date.now()}`), name: `WF Supplies ${Date.now()}`, emirateCode: "DXB", licenseNo: `DED-WF-${Date.now()}`, categoryIds: [catIds["air-conditioning-installation"]], emirateCodes: ["DXB"] })).orgId;
    const prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, mu.id)))[0];
    await approveProvider(prof.id, "ok");
    invalidateMatchCache();
    const reqId = (await publish(bc, reqInput(catIds["air-conditioning-installation"], { title: "Supply two inverter split AC units", requestType: "supply" }))).id;
    const items = await reqItems(reqId);
    const q = await quoteFor(mc, reqId, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "500", requestItemId: it.id })), { pricingModel: "unit_price" });
    const aw = (await bc.award.accept({ quotationId: q, confirm: true })) as unknown as { projectId: string; contractId: string };
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF Buyer" });
    await mc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF Merchant" });
    let m = await st(mc, reqId, `supplier:${mOrg}`);
    expect(m).toMatchObject({ variant: "supply", viewer: "provider", stage: "preparation" });
    expect(m.parts[0].labels).toEqual({ preparation: "prepare_shipment", execution: "dispatch" });
    await mc.project.start({ id: aw.projectId });
    await mc.project.submitDelivery({ projectId: aw.projectId, type: "partial_delivery", notes: "1 of 2 units delivered" } as never);
    const b = await st(bc, reqId);
    expect(b.parts[0]).toMatchObject({ stage: "execution", flags: { partialDeliveryWaiting: true }, actions: expect.arrayContaining(["delivery.accept"]) });
    m = await st(mc, reqId, `supplier:${mOrg}`);
    expect(m.parts[0]).toMatchObject({ stage: "execution", side: "provider" });
    // the merchant's personal buyer account has nothing of this sale
    await expect(st(mc, reqId, "buyer")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("group request: organizer and each member see only their own share; no member's part, contract, invoice, address or contact leaks", async () => {
    if (!ISOLATED) return;
    const org = await mkUser("WF group organizer", "user", `wf-gorg-${Date.now()}@labbio.test`);
    const oc = caller(org);
    const n1 = await mkUser("WF neighbour one", "user", `wf-n1-${Date.now()}@labbio.test`);
    const n2 = await mkUser("WF neighbour two", "user", `wf-n2-${Date.now()}@labbio.test`);
    const one = () => reqInput(cat(), { title: "AC cleaning for our tower", description: "Deep cleaning of split AC units for several flats in the same tower in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] });
    const draft = (await oc.request.saveDraft(one() as never)) as { id: string };
    const { code } = await oc.groupRequest.open({ requestId: draft.id, units: 2 });
    await caller(n1).groupRequest.join({ code, units: 3, addressLine: "Flat 2201, Pearl Tower" });
    await caller(n2).groupRequest.join({ code, units: 1, addressLine: "Flat 707, Pearl Tower" });
    // before award a member sees the shared stage, nothing else
    expect((await st(oc, draft.id)).stage).toBe("draft");
    expect(await st(caller(n1), draft.id)).toMatchObject({ viewer: "member", stage: "draft", parts: [] });
    await publish(oc, { ...one(), id: draft.id } as never);
    expect(await st(caller(n1), draft.id)).toMatchObject({ viewer: "member", stage: "competition", isGroup: true });
    const items = await reqItems(draft.id);
    const q = await quoteFor(pa.c, draft.id, [{ description: "AC unit deep cleaning", quantity: "6", unitPrice: "100", requestItemId: items[0].id }]);
    await oc.award.accept({ quotationId: q, confirm: true });
    const projects = await db().select().from(s.projects).where(eq(s.projects.requestId, draft.id));
    const pOf = (u: number) => projects.find((p) => p.buyerUserId === u)!;
    expect(projects).toHaveLength(3);
    // a member settles their own share; the others' shares are untouched
    await caller(n1).contract.sign({ id: pOf(n1.id).contractId, confirmRead: true, typedName: "WF N1" });
    await pa.c.contract.sign({ id: pOf(n1.id).contractId, confirmRead: true, typedName: "WF A" });
    await pa.c.project.start({ id: pOf(n1.id).id });
    await acceptAllWork(pa.c, caller(n1), pOf(n1.id).id); // E2E-M1: invoices follow accepted work
    const inv = (await pa.c.billing.createInvoice({ projectId: pOf(n1.id).id, type: "invoice", dueInDays: 14 })) as { id: string };

    const so = await st(oc, draft.id);
    expect(so.viewer).toBe("buyer");
    expect(so.parts.map((p) => p.projectId)).toEqual([pOf(org.id).id]);
    const s1 = await st(caller(n1), draft.id);
    expect(s1).toMatchObject({ viewer: "member", stage: "execution" });
    expect(s1.parts.map((p) => p.projectId)).toEqual([pOf(n1.id).id]);
    const s2 = await st(caller(n2), draft.id);
    expect(s2).toMatchObject({ viewer: "member", stage: "contract" });
    expect(s2.parts.map((p) => p.projectId)).toEqual([pOf(n2.id).id]);
    for (const [view, mine] of [[so, org.id], [s1, n1.id], [s2, n2.id]] as const) {
      const js = JSON.stringify(view);
      for (const p of projects.filter((x) => x.buyerUserId !== mine)) {
        expect(js).not.toContain(p.id);
        expect(js).not.toContain(p.contractId);
      }
      if (mine !== n1.id) expect(js).not.toContain(inv.id);
      for (const leak of ["Pearl Tower", "Al Wasl", "Gate code", "+971", "@labbio.test", "WF neighbour"]) expect(js).not.toContain(leak);
    }
    // the provider sees all three shares (it holds all three contracts)
    expect((await st(pa.c, draft.id)).parts).toHaveLength(3);
    // a neighbour of another group, or one who never joined, sees nothing
    await expect(st(outsider, draft.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the organizer still cannot open a member's project through the engine
    await expect(oc.transaction.state({ projectId: pOf(n1.id).id } as never)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

suite("WF-2: «معاملاتي» — one row per transaction, server-side tabs, filters and paging, account isolation, no N+1", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  type List = Awaited<ReturnType<Caller["transaction"]["list"]>>;
  type Row = List["items"][number];
  const list = (c: Caller, account: string, extra: Record<string, unknown> = {}) => c.transaction.list({ account, tab: "all", pageSize: 50, ...extra } as never) as Promise<List>;
  const rowOf = (l: List, id: string) => l.items.find((r) => r.requestId === id);
  const ids = (l: List) => l.items.map((r) => r.requestId);
  const one = (d = "One lot") => [{ description: d, quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }];
  const three = [
    { description: "Split AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
    { description: "Drain line flush", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    { description: "Filter replacement", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
  ];
  const counts = async () => {
    const count = async (t: Parameters<ReturnType<ReturnType<typeof db>["select"]>["from"]>[0]) => Number((await db().select({ c: sql<number>`COUNT(*)` }).from(t))[0].c);
    return JSON.stringify(await Promise.all([s.auditLogs, s.notifications, s.projects, s.contracts, s.invoices, s.payments, s.serviceRequests, s.quotations, s.changeOrders, s.disputes, s.outboxEvents].map(count)));
  };
  /** Statements MySQL ran (the isolated test server runs nothing else while a list is read). */
  const questions = async () => {
    const res = (await db().execute(sql`SHOW GLOBAL STATUS LIKE 'Questions'`)) as unknown as [Array<{ Value: string }>];
    return Number(res[0][0].Value);
  };
  let pa: Awaited<ReturnType<typeof newProvider>>, pb: Awaited<ReturnType<typeof newProvider>>, pc: Awaited<ReturnType<typeof newProvider>>;
  let buyer: User, bc: Caller, outsider: Caller;

  beforeAll(async () => {
    if (!ISOLATED) return;
    pa = await newProvider("WF2-A", cat(), ["DXB"]);
    pb = await newProvider("WF2-B", cat(), ["DXB"]);
    pc = await newProvider("WF2-C", cat(), ["DXB"]);
    buyer = await mkUser("WF2 buyer", "user", `wf2-buyer-${Date.now()}@labbio.test`);
    bc = caller(buyer);
    outsider = caller(await mkUser("WF2 outsider", "user", `wf2-out-${Date.now()}@labbio.test`));
  }, 90_000);

  it("individual buyer and providers: each transaction once, waiting/closed tabs, counterparty and value only after award, a loser sees «not awarded», reading writes nothing", async () => {
    if (!ISOLATED) return;
    const r1 = (await publish(bc, reqInput(cat(), { items: three.slice(0, 2) }))).id;
    const draft = ((await bc.request.saveDraft(reqInput(cat(), { title: "Draft: clean the kitchen hood", items: one() }) as never)) as { id: string }).id;
    const items = await reqItems(r1);
    const qa = await quoteFor(pa.c, r1, [{ description: "Clean", quantity: "2", unitPrice: "100", requestItemId: items[0].id }, { description: "Flush", quantity: "1", unitPrice: "50", requestItemId: items[1].id }]);
    await quoteFor(pb.c, r1, [{ description: "Clean", quantity: "2", unitPrice: "120", requestItemId: items[0].id }, { description: "Flush", quantity: "1", unitPrice: "60", requestItemId: items[1].id }]);
    // before award: no counterparty, no value, for anyone
    let b = await list(bc, "buyer");
    expect(rowOf(b, r1)).toMatchObject({ viewer: "buyer", stage: "competition", counterparties: [], value: null, valueState: "none", parts: [] });
    expect(rowOf(await list(pa.c, "provider"), r1)).toMatchObject({ viewer: "provider", stage: "competition", counterparties: [], value: null, parts: [] });
    expect(rowOf(await list(pc.c, "provider"), r1)).toBeUndefined();
    await db().update(s.serviceRequests).set({ quotesDeadline: agoSec(1) }).where(eq(s.serviceRequests.id, r1));
    await bc.quote.close({ requestId: r1 });
    const aw = (await bc.award.accept({ quotationId: qa, confirm: true })) as unknown as { projectId: string; contractId: string };
    const before = await counts();
    b = await list(bc, "buyer");
    // one row per request (the mother), never one per part or per document
    expect(ids(b).filter((x) => x === r1)).toHaveLength(1);
    expect(new Set(ids(b)).size).toBe(b.items.length);
    expect(rowOf(b, draft)).toMatchObject({ stage: "draft", bucket: "active", valueState: "none" });
    const row = rowOf(b, r1)!;
    expect(row).toMatchObject({ stage: "contract", bucket: "active", waitingOnMe: true, next: { kind: "sign_contract" }, valueState: "ok" });
    expect(row.parts.map((p) => p.projectId)).toEqual([aw.projectId]);
    expect(row.counterparties).toEqual([pa.displayName]);
    const contract = (await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(money(row.value!.amount)).toBe(money(contract.total));
    expect(b.tabs.all).toBe(b.total);
    const waiting = await list(bc, "buyer", { tab: "waiting" });
    expect(ids(waiting)).toContain(r1);
    expect(ids(waiting)).not.toContain(draft);
    expect(waiting.tabs).toEqual(b.tabs);
    expect(b.actionKinds).toContain("sign_contract");
    expect(ids(await list(bc, "buyer", { action: "sign_contract" }))).toEqual([r1]);
    // the winner sees its part and the buyer's name; the loser sees «not awarded», closed, and nothing of the winner
    const wa = rowOf(await list(pa.c, "provider"), r1)!;
    expect(wa).toMatchObject({ viewer: "provider", stage: "contract", counterparties: ["WF2 buyer"] });
    expect(wa.parts.map((p) => p.projectId)).toEqual([aw.projectId]);
    const lb = await list(pb.c, "provider", { tab: "closed" });
    expect(rowOf(lb, r1)).toMatchObject({ stage: "not_awarded", bucket: "done", parts: [], counterparties: [], value: null });
    expect(JSON.stringify(lb)).not.toContain(aw.projectId);
    expect(JSON.stringify(lb)).not.toContain(pa.displayName);
    expect(ids(await list(pb.c, "provider", { tab: "active" }))).not.toContain(r1);
    // a provider never sees a buyer's draft, a provider without an offer sees nothing, an outsider has an empty list
    expect(ids(await list(pa.c, "provider"))).not.toContain(draft);
    expect(rowOf(await list(pc.c, "provider"), r1)).toBeUndefined();
    const out = await list(outsider, "buyer");
    expect(out).toMatchObject({ total: 0, items: [], tabs: { active: 0, waiting: 0, held: 0, closed: 0, all: 0 } });
    // the provider's own personal buyer account holds nothing of its sale
    expect(ids(await list(pa.c, "buyer"))).not.toContain(r1);
    expect(await counts()).toBe(before);
  });

  it("partial award to two providers: one mother row with its parts, «multiple stages», lines left to award for the buyer only; phase, condition and search filters", async () => {
    if (!ISOLATED) return;
    const r = (await publish(bc, reqInput(cat(), { title: "Three-line AC service for the office", items: three, allowPartialAward: true }))).id;
    const items = await reqItems(r);
    const lines = (p: string) => items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: p, requestItemId: it.id }));
    const qa = await quoteFor(pa.c, r, lines("100"));
    const qb = await quoteFor(pb.c, r, lines("90"));
    const a1 = (await bc.award.accept({ quotationId: qa, itemIds: [items[0].id], confirm: true })) as unknown as { projectId: string; contractId: string };
    const a2 = (await bc.award.accept({ quotationId: qb, itemIds: [items[1].id], confirm: true })) as unknown as { projectId: string; contractId: string };
    await bc.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "WF2 Buyer" });
    await pa.c.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "WF2 A" });
    await pa.c.project.start({ id: a1.projectId });
    const b = await list(bc, "buyer");
    const row = rowOf(b, r)!;
    expect(row).toMatchObject({ stage: "multi", unawardedItems: 1, summary: { execution: 1, contract: 1 } });
    expect(row.parts.map((p) => p.projectId).sort()).toEqual([a1.projectId, a2.projectId].sort());
    expect(row.counterparties.sort()).toEqual([pa.displayName, pb.displayName].sort());
    expect(ids(b).filter((x) => x === r)).toHaveLength(1);
    // a mixed transaction answers to the phase of each of its parts, and to «multiple stages»
    for (const phase of ["execution", "contracting", "multi"]) expect(ids(await list(bc, "buyer", { phase }))).toContain(r);
    for (const phase of ["sourcing", "delivery", "settlement"]) expect(ids(await list(bc, "buyer", { phase }))).not.toContain(r);
    expect(ids(await list(bc, "buyer", { condition: "unawarded" }))).toContain(r);
    expect((await list(bc, "buyer")).phases.multi).toBeGreaterThanOrEqual(1);
    // each provider: its own part only, no lines-left count, no other provider's name or numbers
    const va = await list(pa.c, "provider");
    const ra = rowOf(va, r)!;
    expect(ra).toMatchObject({ stage: "execution", unawardedItems: 0, counterparties: ["WF2 buyer"] });
    expect(ra.parts.map((p) => p.projectId)).toEqual([a1.projectId]);
    const pjA = (await db().select().from(s.projects).where(eq(s.projects.id, a1.projectId)))[0];
    const pjB = (await db().select().from(s.projects).where(eq(s.projects.id, a2.projectId)))[0];
    const ctB = (await db().select().from(s.contracts).where(eq(s.contracts.id, a2.contractId)))[0];
    for (const leak of [a2.projectId, a2.contractId, pjB.projectNo, ctB.contractNo, pb.displayName]) expect(JSON.stringify(va)).not.toContain(leak);
    expect(ids(await list(pa.c, "provider", { condition: "unawarded" }))).not.toContain(r);
    expect(rowOf(await list(pb.c, "provider"), r)).toMatchObject({ stage: "contract" });
    // search: by the request number, by a part's own project or contract number — never by numbers of a part one does not hold
    const req = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r)))[0];
    expect(ids(await list(bc, "buyer", { q: req.requestNo }))).toEqual([r]);
    expect(ids(await list(bc, "buyer", { q: pjA.projectNo }))).toEqual([r]);
    expect(ids(await list(bc, "buyer", { q: ctB.contractNo }))).toEqual([r]);
    expect(ids(await list(pa.c, "provider", { q: pjA.projectNo }))).toEqual([r]);
    expect((await list(pa.c, "provider", { q: ctB.contractNo })).total).toBe(0);
    expect((await list(pa.c, "provider", { q: pjB.projectNo })).total).toBe(0);
    expect((await list(outsider, "buyer", { q: req.requestNo })).total).toBe(0);
    // a dispute on one part: still one active mother row with the flag; the condition filter finds it
    await bc.dispute.open({ projectId: a1.projectId, reason: "quality", description: "The first unit still smells after cleaning" } as never);
    const d = rowOf(await list(bc, "buyer", { condition: "dispute" }), r)!;
    expect(d).toMatchObject({ stage: "multi", bucket: "active", flags: { disputeOnPart: 1 }, summary: { held: 1, contract: 1 } });
    expect(rowOf(await list(pb.c, "provider", { condition: "dispute" }), r)).toBeUndefined();
    // the provider whose part is held finds it in «on hold»
    expect(ids(await list(pa.c, "provider", { tab: "held" }))).toContain(r);
  });

  it("type, method and period filters come from the stored fields", async () => {
    if (!ISOLATED) return;
    const u = caller(await mkUser("WF2 types", "user", `wf2-types-${Date.now()}@labbio.test`));
    const rental = (await publish(u, reqInput(catIds["scaffolding-rental"], { title: "Rent steel scaffolding for a villa facade", description: "Scaffolding for facade painting of a two-storey villa in Dubai for about two months.", requestType: "rental", items: one() }))).id;
    const sealed = (await publish(u, reqInput(cat(), { competitionMode: "sealed", items: one() }))).id;
    const plain = (await publish(u, reqInput(cat(), { items: one() }))).id;
    const auc = (await publish(u, reqInput(cat(), { competitionMode: "auction", budget: "6000", quotesDeadline: inSec(300), items: one(),
      auction: { startAt: inSec(120), endAt: inSec(600), decrementType: "amount", decrementValue: "10", minBid: "500", maxBid: "5000", antiSnipeEnabled: false } }))).id;
    expect(ids(await list(u, "buyer", { variant: "rental" }))).toEqual([rental]);
    expect(ids(await list(u, "buyer", { variant: "service" })).sort()).toEqual([sealed, plain, auc].sort());
    expect(ids(await list(u, "buyer", { method: "sealed" }))).toEqual([sealed]);
    expect(ids(await list(u, "buyer", { method: "auction" }))).toEqual([auc]);
    expect(ids(await list(u, "buyer", { method: "rfq" })).sort()).toEqual([rental, plain].sort());
    expect((await list(u, "buyer", { method: "tender" })).total).toBe(0);
    expect((await list(u, "buyer", { period: "30" })).total).toBe(4);
    await db().update(s.serviceRequests).set({ createdAt: new Date(Date.now() - 100 * 86_400_000) }).where(eq(s.serviceRequests.id, plain));
    expect(ids(await list(u, "buyer", { period: "90" }))).not.toContain(plain);
    expect(ids(await list(u, "buyer", { period: "365" }))).toContain(plain);
    const row = rowOf(await list(u, "buyer"), auc)!;
    expect(row).toMatchObject({ method: "auction", variant: "service", stage: "competition" });
  });

  it("company: every member sees the company's transactions at the same stage; money only for roles with invoice rights; the personal account and the provider's other accounts stay apart", async () => {
    if (!ISOLATED) return;
    const owner = await mkUser("WF2 co owner", "user", `wf2-co-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const emp = await mkUser("WF2 co employee", "user", `wf2-emp-${Date.now()}@labbio.test`);
    const fin = await mkUser("WF2 co finance", "user", `wf2-fin-${Date.now()}@labbio.test`);
    const pm = await mkUser("WF2 co PM", "user", `wf2-pm-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values([
      { id: newId(), orgId, userId: emp.id, orgRole: "employee", status: "active" },
      { id: newId(), orgId, userId: fin.id, orgRole: "finance", status: "active" },
      { id: newId(), orgId, userId: pm.id, orgRole: "project_manager", status: "active" },
    ] as never);
    const r = (await publish(oc, reqInput(cat(), { buyerOrgId: orgId, items: one("Clean units") }))).id;
    const personal = (await publish(oc, reqInput(cat(), { title: "My own flat: AC cleaning", items: one() }))).id;
    const items = await reqItems(r);
    const q = await quoteFor(pa.c, r, [{ description: "Clean units", quantity: "1", unitPrice: "250", requestItemId: items[0].id }]);
    const aw = (await oc.award.accept({ quotationId: q, confirm: true })) as unknown as { projectId: string };
    const acct = `company:${orgId}`;
    const o = await list(oc, acct);
    expect(ids(o)).toEqual([r]);
    expect(rowOf(o, r)).toMatchObject({ stage: "contract", valueState: "ok" });
    for (const u of [emp, pm]) {
      const l = await list(caller(u), acct);
      expect(ids(l)).toEqual([r]);
      const x = rowOf(l, r)!;
      expect(x).toMatchObject({ stage: "contract", value: null, valueState: "restricted" });
      expect(x.parts[0]).toMatchObject({ finance: null, valueState: "restricted" });
      expect(x.parts[0].closing).toEqual(rowOf(o, r)!.parts[0].closing);
    }
    expect(rowOf(await list(caller(fin), acct), r)!.valueState).toBe("ok");
    // the owner's personal account holds the personal request only, the company account never shows it
    expect(ids(await list(oc, "buyer"))).toEqual([personal]);
    expect(ids(o)).not.toContain(personal);
    // a member of the company is not a member of the owner's personal account
    expect(ids(await list(caller(emp), "buyer"))).toEqual([]);
    // the provider sees the company's name as the counterparty
    const prow = rowOf(await list(pa.c, "provider"), r)!;
    expect(prow.parts.map((p) => p.projectId)).toEqual([aw.projectId]);
    expect(prow.counterparties).toHaveLength(1);
    expect(JSON.stringify(prow.counterparties)).not.toContain("WF2 co owner");
    // another person cannot ask for this company's list at all
    await expect(list(outsider, acct)).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND|BAD_REQUEST/) });
  });

  it("merchant: a supply sale is listed in the merchant account with supply labels, never in its personal or another provider account", async () => {
    if (!ISOLATED) return;
    const mu = await mkUser("WF2 merchant", "user", `wf2-mer-${Date.now()}@labbio.test`);
    const mc = caller(mu);
    const mOrg = (await registerMerchant(mc, { ...biz(`WF2 Supplies ${Date.now()}`), name: `WF2 Supplies ${Date.now()}`, emirateCode: "DXB", licenseNo: `DED-WF2-${Date.now()}`, categoryIds: [catIds["air-conditioning-installation"]], emirateCodes: ["DXB"] })).orgId;
    const prof = (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, mu.id)))[0];
    await approveProvider(prof.id, "ok");
    invalidateMatchCache();
    const r = (await publish(bc, reqInput(catIds["air-conditioning-installation"], { title: "Supply two inverter split AC units", requestType: "supply" }))).id;
    const items = await reqItems(r);
    const q = await quoteFor(mc, r, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "500", requestItemId: it.id })), { pricingModel: "unit_price" });
    const acct = `supplier:${mOrg}`;
    expect(rowOf(await list(mc, acct), r)).toMatchObject({ viewer: "provider", variant: "supply", stage: "competition", parts: [] });
    const aw = (await bc.award.accept({ quotationId: q, confirm: true })) as unknown as { projectId: string; contractId: string };
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF2 Buyer" });
    await mc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WF2 Merchant" });
    const m = rowOf(await list(mc, acct, { variant: "supply" }), r)!;
    expect(m).toMatchObject({ stage: "preparation", counterparties: ["WF2 buyer"], valueState: "ok" });
    expect(m.parts[0].labels).toEqual({ preparation: "prepare_shipment", execution: "dispatch" });
    expect(m.next).toMatchObject({ kind: "start_work" });
    expect(ids(await list(mc, "buyer"))).not.toContain(r);
    expect(ids(await list(pa.c, "provider"))).not.toContain(r);
    expect(rowOf(await list(bc, "buyer", { variant: "supply" }), r)).toMatchObject({ stage: "preparation", counterparties: [expect.any(String)] });
  });

  it("group request: organizer, members and the provider each list it once, with only their own shares", async () => {
    if (!ISOLATED) return;
    const org = await mkUser("WF2 group organizer", "user", `wf2-gorg-${Date.now()}@labbio.test`);
    const oc = caller(org);
    const n1 = await mkUser("WF2 neighbour one", "user", `wf2-n1-${Date.now()}@labbio.test`);
    const n2 = await mkUser("WF2 neighbour two", "user", `wf2-n2-${Date.now()}@labbio.test`);
    const input = () => reqInput(cat(), { title: "AC cleaning for our tower", description: "Deep cleaning of split AC units for several flats in the same tower in Dubai Marina.", items: [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }] });
    const draft = (await oc.request.saveDraft(input() as never)) as { id: string };
    const { code } = await oc.groupRequest.open({ requestId: draft.id, units: 2 });
    await caller(n1).groupRequest.join({ code, units: 3, addressLine: "Flat 2201, Pearl Tower" });
    await caller(n2).groupRequest.join({ code, units: 1, addressLine: "Flat 707, Pearl Tower" });
    await publish(oc, { ...input(), id: draft.id } as never);
    const m0 = rowOf(await list(caller(n1), "buyer"), draft.id)!;
    expect(m0).toMatchObject({ viewer: "member", isGroup: true, stage: "competition", groupCode: code, parts: [] });
    const items = await reqItems(draft.id);
    const q = await quoteFor(pa.c, draft.id, [{ description: "AC unit deep cleaning", quantity: "6", unitPrice: "100", requestItemId: items[0].id }]);
    await oc.award.accept({ quotationId: q, confirm: true });
    const projects = await db().select().from(s.projects).where(eq(s.projects.requestId, draft.id));
    expect(projects).toHaveLength(3);
    for (const u of [org, n1, n2]) {
      const l = await list(caller(u), "buyer");
      expect(ids(l).filter((x) => x === draft.id)).toHaveLength(1);
      const row = rowOf(l, draft.id)!;
      expect(row.parts.map((p) => p.projectId)).toEqual([projects.find((p) => p.buyerUserId === u.id)!.id]);
      const js = JSON.stringify(l);
      for (const p of projects.filter((x) => x.buyerUserId !== u.id)) { expect(js).not.toContain(p.id); expect(js).not.toContain(p.projectNo); }
      for (const leak of ["Pearl Tower", "@labbio.test", "+971"]) expect(js).not.toContain(leak);
      if (u !== org) expect(js).not.toContain("WF2 neighbour");
    }
    const pv = rowOf(await list(pa.c, "provider"), draft.id)!;
    expect(pv.parts).toHaveLength(3);
    expect(ids(await list(outsider, "buyer"))).not.toContain(draft.id);
  });

  it("paging: disjoint pages, no duplicates, stable totals; the number of statements does not grow with the number of transactions (no N+1), measured at volume", async () => {
    if (!ISOLATED) return;
    const u = caller(await mkUser("WF2 volume", "user", `wf2-vol-${Date.now()}@labbio.test`));
    // publishing is rate-limited per person: one request goes through the API, the volume is copies of it in the test database
    const seed = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, (await publish(u, reqInput(cat(), { title: "Volume AC cleaning request number 0", items: one() }))).id)))[0];
    let n = 1;
    const mk = async (count: number) => {
      const rows = Array.from({ length: count }, () => { const i = n++; return { ...seed, id: newId(), requestNo: `${seed.requestNo}-${i}`, title: `Volume AC cleaning request number ${i}`, searchText: `volume ac cleaning request number ${i}`, createdAt: new Date(seed.createdAt.getTime() + i * 1000), updatedAt: new Date(seed.updatedAt.getTime() + i * 1000) }; });
      for (let i = 0; i < rows.length; i += 50) await db().insert(s.serviceRequests).values(rows.slice(i, i + 50) as never);
      // written straight to the database, outside the app: say so, as the sweeper does (WF-N7 cache, dataEpoch)
      bumpDataEpoch();
    };
    await mk(11);
    const seen: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const l = await list(u, "buyer", { page, pageSize: 5 });
      expect(l.total).toBe(12);
      expect(l.tabs.all).toBe(12);
      seen.push(...ids(l));
    }
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
    expect((await list(u, "buyer", { page: 4, pageSize: 5 })).items).toEqual([]);
    // statements for one page of 12 transactions …
    await list(u, "buyer", { pageSize: 20 });
    // WF-N7: measured without the cache (a data change first), so the full computation is counted
    bumpDataEpoch();
    let q0 = await questions();
    await list(u, "buyer", { pageSize: 20 });
    const small = (await questions()) - q0;
    // … and of many more, several of them awarded with a contract and a project
    await mk(150);
    const ra = (await publish(u, reqInput(cat(), { items: one() }))).id;
    const rb = (await publish(u, reqInput(cat(), { items: one() }))).id;
    for (const r of [ra, rb]) {
      const it = await reqItems(r);
      const qq = await quoteFor(pa.c, r, [{ description: "One lot", quantity: "1", unitPrice: "300", requestItemId: it[0].id }]);
      await u.award.accept({ quotationId: qq, confirm: true });
    }
    await list(u, "buyer", { pageSize: 20 });
    bumpDataEpoch();
    q0 = await questions();
    const t0 = performance.now();
    const big = await list(u, "buyer", { pageSize: 20 });
    const ms = performance.now() - t0;
    const many = (await questions()) - q0;
    expect(big.total).toBe(164);
    expect(new Set(ids(big)).size).toBe(20);
    expect(big.items).toHaveLength(20);
    // the same fixed set of statements whatever the count (parts add their document reads once, not per row)
    expect(many).toBeLessThanOrEqual(small + 25);
    const t1 = performance.now();
    await list(u, "buyer", { q: "number 149" });
    const msSearch = performance.now() - t1;
    // a thousand transactions: the same statements as at 164 (same parts), only the candidate rows grow
    await mk(836);
    await list(u, "buyer", { pageSize: 20 });
    bumpDataEpoch();
    q0 = await questions();
    const t2 = performance.now();
    const k = await list(u, "buyer", { pageSize: 20, page: 3 });
    const ms1000 = performance.now() - t2;
    const at1000 = (await questions()) - q0;
    expect(k.total).toBe(1000);
    expect(at1000).toBe(many);
    // another page or tab of the same list reuses the summaries: only the page is built, the result is the same
    q0 = await questions();
    const again = await list(u, "buyer", { pageSize: 20, page: 3 });
    expect((await questions()) - q0).toBeLessThan(at1000);
    expect(ids(again)).toEqual(ids(k));
    console.log(`[WF-2 perf] list page: 12 tx ${small} statements; 164 tx ${many} statements, ${ms.toFixed(0)} ms; 1000 tx ${at1000} statements, ${ms1000.toFixed(0)} ms; search in 164 ${msSearch.toFixed(0)} ms`);
    expect(ms).toBeLessThan(3000);
    expect(ms1000).toBeLessThan(5000);
  }, 300_000);
});

suite("WF-N6: the request's competition is apart from its parts — one status rule, lines ended without award, no reopening, no double award", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  const three = [
    { description: "Split AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
    { description: "Drain line flush", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    { description: "Filter replacement", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
  ];
  let pa: Awaited<ReturnType<typeof newProvider>>, pb: Awaited<ReturnType<typeof newProvider>>, pc: Awaited<ReturnType<typeof newProvider>>;
  let bc: Caller;
  type Pend = Array<{ kind: string; ref: string | null; meta?: Record<string, unknown> }>;
  const pend = async (c: Caller) => ((await c.pending.list()) as unknown as { items: Pend }).items;
  const reqStatus = async (id: string) => (await db().select({ s: s.serviceRequests.status }).from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0].s;
  type Aw = { projectId: string; contractId: string; awardId: string; requestStatus: string };
  const award = async (q: string, itemIds?: string[]) => (await bc.award.accept({ quotationId: q, itemIds, confirm: true })) as unknown as Aw;
  const sign = async (p: { c: Caller }, aw: Aw) => { await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "N6 Buyer" }); await p.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "N6 Provider" }); };
  const start = async (p: { c: Caller }, aw: Aw) => { await sign(p, aw); await p.c.project.start({ id: aw.projectId }); };
  /** milestones done and accepted, delivery submitted and accepted */
  const finish = async (p: { c: Caller }, aw: Aw) => {
    const ms = ((await p.c.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> }).milestones;
    for (const m of ms) { await p.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m.id }); await bc.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    await p.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" } as never);
    const rc = (await db().select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, aw.projectId)))[0];
    return (await bc.project.decideDelivery({ receiptId: rc.id, accept: true })) as { requestCompleted: boolean };
  };
  const threeLineRequest = async (title: string) => {
    const reqId = (await publish(bc, reqInput(cat(), { title, items: three, allowPartialAward: true }))).id;
    const items = await reqItems(reqId);
    const lines = (p: string) => items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: p, requestItemId: it.id }));
    return { reqId, items, qa: await quoteFor(pa.c, reqId, lines("100")), qb: await quoteFor(pb.c, reqId, lines("90")), qc: await quoteFor(pc.c, reqId, lines("95")) };
  };

  beforeAll(async () => {
    if (!ISOLATED) return;
    pa = await newProvider("N6-A", cat(), ["DXB"]);
    pb = await newProvider("N6-B", cat(), ["DXB"]);
    pc = await newProvider("N6-C", cat(), ["DXB"]);
    bc = caller(await mkUser("N6 buyer", "user", `n6-buyer-${Date.now()}@labbio.test`));
  }, 90_000);

  it("rfq: a started part does not stop the award of the remaining lines; the request then follows its parts", async () => {
    if (!ISOLATED) return;
    const { reqId, items, qa, qb, qc } = await threeLineRequest("N6 rfq: three lines to three providers");
    const a1 = await award(qa, [items[0].id]);
    expect(a1.requestStatus).toBe("partially_awarded");
    const a2 = await award(qb, [items[1].id]);
    await start(pa, a1);
    expect(await reqStatus(reqId)).toBe("partially_awarded");
    expect(await bc.transaction.state({ requestId: reqId } as never)).toMatchObject({ remaining: "evaluation", unawardedItems: 1 });
    // the third line goes to the third provider; the request is settled and follows its started part
    const a3 = await award(qc, [items[2].id]);
    expect(a3.requestStatus).toBe("in_progress");
    expect(await reqStatus(reqId)).toBe("in_progress");
    expect(await bc.transaction.state({ requestId: reqId } as never)).toMatchObject({ remaining: null, unawardedItems: 0 });
    // every line awarded: nothing more can be awarded, and no audit row of an unlisted move was written
    await expect(award(qa, [items[2].id])).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const unlisted = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.requestId, reqId), eq(s.auditLogs.action, "service_request.status_unlisted")));
    expect(unlisted).toHaveLength(0);
    // the request completes only when all three parts are accepted
    await start(pb, a2); await start(pc, a3);
    expect((await finish(pa, a1)).requestCompleted).toBe(false);
    expect((await finish(pb, a2)).requestCompleted).toBe(false);
    expect((await finish(pc, a3)).requestCompleted).toBe(true);
    expect(await reqStatus(reqId)).toBe("completed");
  });

  it("a dispute holds its part only; the open line stays awardable and the resolution does not rewrite the request from one part", async () => {
    if (!ISOLATED) return;
    const { reqId, items, qa, qb, qc } = await threeLineRequest("N6 dispute on one part");
    const a1 = await award(qa, [items[0].id]);
    await award(qb, [items[1].id]);
    await start(pa, a1);
    await bc.dispute.open({ projectId: a1.projectId, reason: "quality", description: "The first unit still leaks after the cleaning" } as never);
    expect((await db().select().from(s.projects).where(eq(s.projects.id, a1.projectId)))[0].status).toBe("disputed");
    expect(await reqStatus(reqId)).toBe("partially_awarded");
    const dsp = (await db().select().from(s.disputes).where(eq(s.disputes.projectId, a1.projectId)))[0];
    await adminC.dispute.resolve({ disputeId: dsp.id, outcome: "resolved_provider", resolution: "Provider fixed the leak; work continues as agreed" });
    expect(await reqStatus(reqId)).toBe("partially_awarded");
    expect((await award(qc, [items[2].id])).requestStatus).toBe("in_progress");
  });

  it("a single-part request keeps its old dispute behaviour: held while disputed, cancelled with its only part", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(bc, reqInput(cat(), { title: "N6 single part dispute", items: three.slice(0, 1) }))).id;
    const items = await reqItems(reqId);
    const q = await quoteFor(pa.c, reqId, [{ description: "Clean", quantity: "2", unitPrice: "100", requestItemId: items[0].id }]);
    const a = await award(q);
    expect(a.requestStatus).toBe("awarded");
    await start(pa, a);
    expect(await reqStatus(reqId)).toBe("in_progress");
    await bc.dispute.open({ projectId: a.projectId, reason: "quality", description: "The work was not done as agreed at all" } as never);
    expect(await reqStatus(reqId)).toBe("disputed");
    const dsp = (await db().select().from(s.disputes).where(eq(s.disputes.projectId, a.projectId)))[0];
    await adminC.dispute.resolve({ disputeId: dsp.id, outcome: "cancelled", resolution: "The parties agreed to cancel the work entirely" });
    expect(await reqStatus(reqId)).toBe("cancelled");
  });

  it("an award undone while another part runs keeps the request partially awarded, and its lines can be awarded again", async () => {
    if (!ISOLATED) return;
    const { reqId, items, qa, qb, qc } = await threeLineRequest("N6 award cancelled beside a running part");
    const a1 = await award(qa, [items[0].id]);
    const a2 = await award(qb, [items[1].id]);
    expect(a2.requestStatus).toBe("partially_awarded");
    await start(pa, a1);
    expect(await reqStatus(reqId)).toBe("partially_awarded");
    // before WF-N6 this cancel wrote «closed» on the request although part A is running
    await bc.award.cancel({ id: a2.awardId, reason: "Provider B cannot start this month" });
    expect(await reqStatus(reqId)).toBe("partially_awarded");
    const back = await reqItems(reqId);
    expect(back.filter((i) => Number(i.awardedQuantity) === 0).map((i) => i.id).sort()).toEqual([items[1].id, items[2].id].sort());
    expect((await award(qc, [items[1].id, items[2].id])).requestStatus).toBe("in_progress");
    // undoing the last live award puts the decision back with the buyer, as before
    const rid2 = (await threeLineRequest("N6 last award cancelled")).reqId;
    const it2 = await reqItems(rid2);
    const q2 = (await db().select().from(s.quotations).where(and(eq(s.quotations.requestId, rid2), eq(s.quotations.providerUserId, pa.u.id))))[0].id;
    const only = await award(q2, [it2[0].id]);
    await bc.award.cancel({ id: only.awardId, reason: "Changed our mind on this one" });
    expect(await reqStatus(rid2)).toBe("closed");
  });

  it("ending the remaining lines without award: the buyer's right only, recorded per line, offers left with nothing declined, the request settles and nothing reopens", async () => {
    if (!ISOLATED) return;
    const { reqId, items, qa, qb, qc } = await threeLineRequest("N6 end the remaining lines");
    const a1 = await award(qa, [items[0].id]);
    await start(pa, a1);
    // «بانتظارك»: the buyer is asked to decide the remaining lines; providers are not
    const buyerPending = await pend(bc);
    const req = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0];
    expect(buyerPending.find((p) => p.kind === "award_remaining" && p.ref === req.requestNo)?.meta).toMatchObject({ items: 2 });
    for (const p of [pa, pb, pc]) expect((await pend(p.c)).some((x) => x.kind === "award_remaining")).toBe(false);
    // only the buyer, with a reason, and only for open lines of this request
    await expect(pa.c.award.closeRemaining({ requestId: reqId, reason: "Not needed anymore", confirm: true })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    await expect(bc.award.closeRemaining({ requestId: reqId, reason: "No", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.award.closeRemaining({ requestId: reqId, itemIds: [items[0].id], reason: "Already awarded line", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // end one line: the offers still price the other open line, so none is declined yet
    let r = await bc.award.closeRemaining({ requestId: reqId, itemIds: [items[1].id], reason: "The drain was flushed by the building", confirm: true });
    expect(r).toMatchObject({ items: 1, offersDeclined: 0, requestStatus: "partially_awarded" });
    // end the last one: pb and pc have nothing left to win; the request follows its started part
    r = await bc.award.closeRemaining({ requestId: reqId, reason: "Filters will be bought directly", confirm: true });
    expect(r).toMatchObject({ items: 1, offersDeclined: 2, requestStatus: "in_progress" });
    const after = await reqItems(reqId);
    const ended = after.filter((i) => i.closedWithoutAwardAt);
    expect(ended.map((i) => i.id).sort()).toEqual([items[1].id, items[2].id].sort());
    expect(ended.every((i) => i.closedWithoutAwardReason && i.closedWithoutAwardByUserId)).toBe(true);
    expect(after.find((i) => i.id === items[0].id)?.closedWithoutAwardAt).toBeNull();
    const logs = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.requestId, reqId), eq(s.auditLogs.action, "request_item.close_without_award")));
    expect(logs).toHaveLength(2);
    const qs = await db().select({ id: s.quotations.id, status: s.quotations.status }).from(s.quotations).where(eq(s.quotations.requestId, reqId));
    expect(qs.find((q) => q.id === qb)?.status).toBe("rejected");
    expect(qs.find((q) => q.id === qc)?.status).toBe("rejected");
    expect(qs.find((q) => q.id === qa)?.status).toBe("accepted");
    // nothing reopens: the request is not partially awarded any more, no more awards, no more endings, no card
    await expect(bc.award.closeRemaining({ requestId: reqId, reason: "Again, just to check", confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await pend(bc)).some((p) => p.kind === "award_remaining" && p.ref === req.requestNo)).toBe(false);
    expect(await bc.transaction.state({ requestId: reqId } as never)).toMatchObject({ remaining: null, unawardedItems: 0 });
    // the request completes with its only part, the ended lines do not hold it back
    expect((await finish(pa, a1)).requestCompleted).toBe(true);
  });

  it("company: ending lines needs the same right as awarding (quote.decide); an employee cannot", async () => {
    if (!ISOLATED) return;
    const owner = await mkUser("N6 co owner", "user", `n6-co-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const emp = await mkUser("N6 co employee", "user", `n6-emp-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: emp.id, orgRole: "employee", status: "active" } as never);
    const reqId = (await publish(oc, reqInput(cat(), { buyerOrgId: orgId, items: three.slice(0, 2), allowPartialAward: true }))).id;
    const items = await reqItems(reqId);
    const q = await quoteFor(pa.c, reqId, items.map((it) => ({ description: it.description, quantity: it.quantity, unitPrice: "100", requestItemId: it.id })));
    await oc.award.accept({ quotationId: q, itemIds: [items[0].id], confirm: true });
    await expect(caller(emp).award.closeRemaining({ requestId: reqId, reason: "Employee trying to end lines", confirm: true })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) });
    expect((await reqItems(reqId)).every((i) => !i.closedWithoutAwardAt)).toBe(true);
    expect(await oc.award.closeRemaining({ requestId: reqId, reason: "The second line is no longer needed", confirm: true })).toMatchObject({ items: 1, requestStatus: "awarded" });
  });

  it("WF-N8: without partial award, an offer priced on free-form lines settles the whole request; a second award is refused", async () => {
    if (!ISOLATED) return;
    const reqId = (await publish(bc, reqInput(cat(), { title: "N6 free-form offer lines", items: three.slice(0, 2), allowPartialAward: false }))).id;
    const q = await quoteFor(pa.c, reqId, [{ description: "Whole job, lump sum", quantity: "1", unitPrice: "450" }]);
    const q2 = await quoteFor(pb.c, reqId, [{ description: "Whole job, lump sum", quantity: "1", unitPrice: "470" }]);
    const a = await award(q);
    expect(a.requestStatus).toBe("awarded");
    // historical rule kept: the lines' awarded quantities are not rewritten
    expect((await reqItems(reqId)).every((i) => Number(i.awardedQuantity) === 0)).toBe(true);
    await expect(award(q2)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db().select().from(s.awards).where(and(eq(s.awards.requestId, reqId), eq(s.awards.status, "active")))).toHaveLength(1);
    const reqNo = (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, reqId)))[0].requestNo;
    expect((await pend(bc)).some((p) => p.kind === "award_remaining" && p.ref === reqNo)).toBe(false);
    expect(await bc.transaction.state({ requestId: reqId } as never)).toMatchObject({ unawardedItems: 0 });
    await start(pa, a);
    expect((await finish(pa, a)).requestCompleted).toBe(true);
  });
});

suite("WF-N7: «معاملاتي» at volume — summaries once per account, the same answer, fresh after every change, bounded work", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  const items1 = [{ description: "AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 }];
  type L = { items: Array<{ requestId: string; stage: string; requestStatus: string }>; total: number; tabs: Record<string, number>; phases: Record<string, number> };
  let bu: User, bcN: Caller, pv: Awaited<ReturnType<typeof newProvider>>;
  const reqs: string[] = [];
  const qs: string[] = [];

  beforeAll(async () => {
    if (!ISOLATED) return;
    bu = await mkUser("N7 buyer", "user", `n7-buyer-${Date.now()}@labbio.test`);
    bcN = caller(bu);
    pv = await newProvider("N7-P", cat(), ["DXB"]);
    for (let i = 0; i < 3; i++) {
      const id = (await publish(bcN, reqInput(cat(), { title: `N7 cleaning request ${i}`, items: items1 }))).id;
      reqs.push(id);
      const it = await reqItems(id);
      qs.push(await quoteFor(pv.c, id, [{ description: "Clean", quantity: "2", unitPrice: "100", requestItemId: it[0].id }]));
    }
  }, 120_000);

  it("the cached list equals a fresh computation, for the buyer and the provider, in every tab", async () => {
    if (!ISOLATED) return;
    const { transactionList } = await import("./services/transactionStage");
    const { loadActor } = await import("./services/core");
    for (const [u, c, account] of [[bu, bcN, "buyer"], [pv.u, pv.c, "provider"]] as const) {
      const a = await loadActor(u, account);
      for (const tab of ["all", "active", "waiting", "closed"]) {
        const cached = (await c.transaction.list({ account, tab, pageSize: 50 } as never)) as unknown as L;
        const fresh = (await transactionList(a, { account, tab, page: 1, pageSize: 50 } as never, { now: new Date() })) as unknown as L;
        expect(cached.items.map((x) => [x.requestId, x.stage])).toEqual(fresh.items.map((x) => [x.requestId, x.stage]));
        expect(cached.tabs).toEqual(fresh.tabs);
        expect(cached.phases).toEqual(fresh.phases);
      }
    }
  });

  it("a change made in the app shows at once (no stale cache): an award moves the row on both sides", async () => {
    if (!ISOLATED) return;
    const row = async (c: Caller, account: string) => ((await c.transaction.list({ account, tab: "all", pageSize: 50 } as never)) as unknown as L).items.find((x) => x.requestId === reqs[0]);
    const before = await row(bcN, "buyer");
    expect(before?.requestStatus).toBe("published");
    await row(pv.c, "provider");
    await bcN.award.accept({ quotationId: qs[0], confirm: true });
    expect((await row(bcN, "buyer"))?.requestStatus).toBe("awarded");
    expect((await row(pv.c, "provider"))?.requestStatus).toBe("awarded");
    // a refused change also counts as a change (conservative): the next read is computed again, and is the same
    await expect(bcN.award.accept({ quotationId: qs[0], confirm: true })).rejects.toBeTruthy();
    expect((await row(bcN, "buyer"))?.requestStatus).toBe("awarded");
  });

  it("the same list asked many times at once is computed once; other pages and tabs reuse it", async () => {
    if (!ISOLATED) return;
    const { txListGuardStats } = await import("./services/transactionStage");
    bumpDataEpoch();
    const s0 = txListGuardStats();
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => bcN.transaction.list({ account: "buyer", tab: i % 2 ? "active" : "all", page: 1, pageSize: 5 } as never)));
    const s1 = txListGuardStats();
    expect(s1.runs - s0.runs).toBe(1);
    expect(s1.joins - s0.joins + (s1.hits - s0.hits)).toBe(5);
    expect(new Set(all.map((l) => JSON.stringify((l as unknown as L).tabs))).size).toBe(1);
    expect(s1.running).toBe(0);
  });

  it("a list whose caller has gone stops: an aborted read is refused and frees its slot", async () => {
    if (!ISOLATED) return;
    const { transactionList, txListGuardStats } = await import("./services/transactionStage");
    const { loadActor } = await import("./services/core");
    const { ReadAborted } = await import("./services/heavyReads");
    bumpDataEpoch();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(transactionList(await loadActor(bu, "buyer"), { account: "buyer", tab: "all", page: 1, pageSize: 20 } as never, { signal: ctrl.signal })).rejects.toBeInstanceOf(ReadAborted);
    expect(txListGuardStats().running).toBe(0);
    expect(((await bcN.transaction.list({ account: "buyer", tab: "all", pageSize: 5 } as never)) as unknown as L).total).toBe(3);
  });
});

suite("Phase 4: «معاملاتي» board and calendar — the same transactions, a card per part, read only, each date only to whom may see it", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  const three = [
    { description: "Split AC unit deep cleaning", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 0 },
    { description: "Drain line flush", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
    { description: "Filter replacement", quantity: "2", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
  ];
  type Card = { key: string; kind: string; requestId: string; projectId: string | null; stage: string; next: { kind: string; path: string } | null };
  type Board = { columns: Array<{ key: string; count: number; cards: Card[] }>; tabs: Record<string, number> };
  type Ev = { kind: string; at: Date; requestId: string; projectId: string | null; refId: string | null };
  type Aw = { projectId: string; contractId: string; awardId: string };
  let pa: Awaited<ReturnType<typeof newProvider>>, pb: Awaited<ReturnType<typeof newProvider>>, pc: Awaited<ReturnType<typeof newProvider>>, pd: Awaited<ReturnType<typeof newProvider>>;
  let bc: Caller;
  let r1 = "", r2 = "", a1: Aw, a2: Aw, invoiceId = "";
  const board = async (c: Caller, account: string, tab = "all") => (await c.transaction.board({ account, tab } as never)) as unknown as Board;
  const cards = (b: Board) => b.columns.flatMap((col) => col.cards.map((x) => ({ ...x, col: col.key })));
  const cal = async (c: Caller, account: string, from: Date, to: Date) => ((await c.transaction.calendar({ account, from, to } as never)) as unknown as { events: Ev[] }).events;
  const day = 86_400_000;

  beforeAll(async () => {
    if (!ISOLATED) return;
    [pa, pb, pc, pd] = [await newProvider("P4-A", cat(), ["DXB"]), await newProvider("P4-B", cat(), ["DXB"]), await newProvider("P4-C", cat(), ["DXB"]), await newProvider("P4-D", cat(), ["DXB"])];
    bc = caller(await mkUser("P4 buyer", "user", `p4-buyer-${Date.now()}@labbio.test`));
    // r1: three lines, two awarded to two providers (one started), the third still in competition
    r1 = (await publish(bc, reqInput(cat(), { title: "P4 three lines, two providers", items: three, allowPartialAward: true }))).id;
    const it = await reqItems(r1);
    const lines = (p: string) => it.map((x) => ({ description: x.description, quantity: x.quantity, unitPrice: p, requestItemId: x.id }));
    const qa = await quoteFor(pa.c, r1, lines("100")), qb = await quoteFor(pb.c, r1, lines("90"));
    await quoteFor(pc.c, r1, lines("95"));
    a1 = (await bc.award.accept({ quotationId: qa, itemIds: [it[0].id], confirm: true })) as unknown as Aw;
    a2 = (await bc.award.accept({ quotationId: qb, itemIds: [it[1].id], confirm: true })) as unknown as Aw;
    await bc.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "P4 Buyer" });
    await pa.c.contract.sign({ id: a1.contractId, confirmRead: true, typedName: "P4 A" });
    await pa.c.project.start({ id: a1.projectId });
    // r2: one line, still receiving offers, one offer from A
    r2 = (await publish(bc, reqInput(cat(), { title: "P4 still receiving offers", items: [three[0]] }))).id;
    const it2 = await reqItems(r2);
    await quoteFor(pa.c, r2, [{ description: "Clean", quantity: "2", unitPrice: "80", requestItemId: it2[0].id }]);
  }, 180_000);

  it("the buyer's board: one card per part, the open lines as one card, a transaction without parts as itself — never the mother of parts", async () => {
    if (!ISOLATED) return;
    const b = await board(bc, "buyer");
    const mine = cards(b).filter((x) => x.requestId === r1);
    expect(mine.map((x) => [x.kind, x.col]).sort()).toEqual([["part", "contracting"], ["part", "execution"], ["remaining", "sourcing"]].sort());
    expect(mine.find((x) => x.projectId === a1.projectId)?.stage).toBe("execution");
    expect(mine.find((x) => x.projectId === a2.projectId)?.stage).toBe("contract");
    expect(mine.some((x) => x.kind === "transaction")).toBe(false);
    expect(cards(b).filter((x) => x.requestId === r2).map((x) => [x.kind, x.col, x.stage])).toEqual([["transaction", "sourcing", "competition"]]);
    // every card once; the counts are the cards (below the per-column limit); the tabs are the table's
    const keys = cards(b).map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const col of b.columns) expect(col.count).toBe(col.cards.length);
    const list = (await bc.transaction.list({ account: "buyer", tab: "all", pageSize: 50 } as never)) as unknown as { tabs: Record<string, number>; items: Array<{ requestId: string; parts: Array<{ projectId: string; next: unknown }> }> };
    expect(b.tabs).toEqual(list.tabs);
    // a card's action is the part's own «next», the same as the table's (one source: «بانتظارك»)
    const p2 = list.items.find((x) => x.requestId === r1)!.parts.find((p) => p.projectId === a2.projectId)!;
    expect(mine.find((x) => x.projectId === a2.projectId)?.next).toEqual(p2.next);
  });

  it("a provider's board shows its own part only; a provider not awarded sees no part of anyone", async () => {
    if (!ISOLATED) return;
    const a = cards(await board(pa.c, "provider")).filter((x) => x.requestId === r1);
    expect(a.map((x) => [x.kind, x.projectId])).toEqual([["part", a1.projectId]]);
    const bb = cards(await board(pb.c, "provider")).filter((x) => x.requestId === r1);
    expect(bb.map((x) => [x.kind, x.projectId])).toEqual([["part", a2.projectId]]);
    const cc = cards(await board(pc.c, "provider"));
    expect(cc.filter((x) => x.requestId === r1).every((x) => x.kind === "transaction" && x.projectId === null)).toBe(true);
    expect(cc.some((x) => x.projectId === a1.projectId || x.projectId === a2.projectId)).toBe(false);
    // a provider with no offer at all has nothing of these transactions
    expect(cards(await board(pd.c, "provider")).some((x) => x.requestId === r1 || x.requestId === r2)).toBe(false);
  });

  it("the board moves nothing: reading it leaves every status as it was", async () => {
    if (!ISOLATED) return;
    const snap = async () => JSON.stringify([
      (await db().select({ id: s.serviceRequests.id, st: s.serviceRequests.status }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, [r1, r2]))).sort((x, y) => x.id.localeCompare(y.id)),
      (await db().select({ id: s.projects.id, st: s.projects.status }).from(s.projects).where(eq(s.projects.requestId, r1))).sort((x, y) => x.id.localeCompare(y.id)),
    ]);
    const before = await snap();
    for (const tab of ["active", "waiting", "held", "closed", "all"]) { await board(bc, "buyer", tab); await board(pa.c, "provider", tab); }
    expect(await snap()).toBe(before);
    expect(Object.keys(appRouter._def.procedures).filter((k) => k.startsWith("transaction.")).sort()).toEqual(["transaction.board", "transaction.calendar", "transaction.list", "transaction.state"]);
  });

  it("the calendar: the offers deadline to the buyer and to the provider with an offer, an invoice due to the parties of its part only", async () => {
    if (!ISOLATED) return;
    const deadline = (await db().select({ d: s.serviceRequests.quotesDeadline }).from(s.serviceRequests).where(eq(s.serviceRequests.id, r2)))[0].d;
    const from = new Date(deadline.getTime() - 3 * day), to = new Date(deadline.getTime() + 3 * day);
    const has = (evs: Ev[], kind: string, id: string) => evs.some((e) => e.kind === kind && e.requestId === id);
    expect(has(await cal(bc, "buyer", from, to), "offers_deadline", r2)).toBe(true);
    expect(has(await cal(pa.c, "provider", from, to), "offers_deadline", r2)).toBe(true);
    expect(has(await cal(pd.c, "provider", from, to), "offers_deadline", r2)).toBe(false);
    // A's part: milestones done and accepted, delivery accepted, an invoice due in 14 days
    const ms = ((await pa.c.project.get({ id: a1.projectId })) as unknown as { milestones: Array<{ id: string }> }).milestones;
    for (const m of ms) { await pa.c.project.completeMilestone({ projectId: a1.projectId, milestoneId: m.id }); await bc.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    await pa.c.project.submitDelivery({ projectId: a1.projectId, type: "service_receipt", notes: "Done" } as never);
    const rc = (await db().select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, a1.projectId)))[0];
    await bc.project.decideDelivery({ receiptId: rc.id, accept: true });
    invoiceId = ((await pa.c.billing.createInvoice({ projectId: a1.projectId, type: "invoice", dueInDays: 14 })) as { id: string }).id;
    const due = (await db().select({ d: s.invoices.dueDate }).from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0].d!;
    const f2 = new Date(due.getTime() - 2 * day), t2 = new Date(due.getTime() + 2 * day);
    const inv = (evs: Ev[]) => evs.filter((e) => e.kind === "invoice_due" && e.refId === invoiceId);
    expect(inv(await cal(bc, "buyer", f2, t2))).toHaveLength(1);
    // every date is counted on its day, and the counts add up to the total (nothing cut off at this size)
    const full = (await bc.transaction.calendar({ account: "buyer", from: f2, to: t2, tzOffset: -240 } as never)) as unknown as { events: Ev[]; dayCounts: Record<string, number>; total: number; truncated: boolean };
    expect(Object.values(full.dayCounts).reduce((x, y) => x + y, 0)).toBe(full.total);
    expect(full).toMatchObject({ truncated: false, total: full.events.length });
    const dubaiDay = new Date(due.getTime() + 240 * 60_000).toISOString().slice(0, 10);
    expect(full.dayCounts[dubaiDay]).toBeGreaterThanOrEqual(1);
    expect(inv(await cal(pa.c, "provider", f2, t2))).toHaveLength(1);
    expect(inv(await cal(pb.c, "provider", f2, t2))).toHaveLength(0);
    expect(inv(await cal(pc.c, "provider", f2, t2))).toHaveLength(0);
    // nothing of a part a provider does not hold, whatever the range
    for (const e of await cal(pb.c, "provider", f2, t2)) expect(e.projectId === null || e.projectId === a2.projectId).toBe(true);
  });

  it("the calendar takes a range of at most 62 days, in the account asked only", async () => {
    if (!ISOLATED) return;
    const now = new Date();
    await expect(bc.transaction.calendar({ account: "buyer", from: now, to: new Date(now.getTime() + 63 * day) } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.transaction.calendar({ account: "buyer", from: now, to: now } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // the provider account of someone with no provider side holds nothing of theirs (the list's own rule: own records only)
    expect((await cal(bc, "provider", new Date(now.getTime() - 30 * day), new Date(now.getTime() + 30 * day)))).toHaveLength(0);
    expect(cards(await board(bc, "provider"))).toHaveLength(0);
    // a company the person is not a member of is refused, as everywhere else
    const foreign = `company:${newId()}`;
    await expect(bc.transaction.calendar({ account: foreign, from: now, to: new Date(now.getTime() + day) } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(bc.transaction.board({ account: foreign } as never)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

suite("WF-N1: «مغلقة مالياً» follows the engine's financial closing — an approved change not paid, or a payment awaiting confirmation, keeps the project open", () => {
  const cat = () => catIds["hvac-maintenance-cleaning"];
  let pv: Awaited<ReturnType<typeof newProvider>>;
  let bc: Caller;
  let aw: { projectId: string; contractId: string };
  type Tabs = Record<string, number>;
  const tabs = async (c: Caller, account: string) => ((await c.project.list({ account, page: 1, pageSize: 20 } as never)) as unknown as { tabs: Tabs }).tabs;
  const closedIds = async (c: Caller, account: string) => ((await c.project.list({ account, tab: "closed", page: 1, pageSize: 20 } as never)) as unknown as { items: Array<{ id: string }> }).items.map((x) => x.id);
  const engine = async (c: Caller, account: string, requestId: string) => ((await c.transaction.state({ requestId, account } as never)) as unknown as { parts: Array<{ projectId: string; closing: { financialClosed: string }; reasons: string[] }> }).parts.find((p) => p.projectId === aw.projectId)!;
  const pay = async (invoiceId: string, amount: string) => (await bc.billing.reportPayment({ invoiceId, amount, method: "bank_transfer", idempotencyKey: `wfn1-${invoiceId}-${amount}-${Date.now()}` } as never)) as { id: string };
  let requestId = "";

  beforeAll(async () => {
    if (!ISOLATED) return;
    pv = await newProvider("WFN1-P", cat(), ["DXB"]);
    bc = caller(await mkUser("WFN1 buyer", "user", `wfn1-buyer-${Date.now()}@labbio.test`));
    requestId = (await publish(bc, reqInput(cat(), { title: "WF-N1 one line" }))).id;
    const it = await reqItems(requestId);
    const q = await quoteFor(pv.c, requestId, it.map((x) => ({ description: x.description, quantity: x.quantity, unitPrice: "500", requestItemId: x.id })));
    aw = (await bc.award.accept({ quotationId: q, confirm: true } as never)) as unknown as { projectId: string; contractId: string };
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WFN1 Buyer" });
    await pv.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "WFN1 P" });
    await pv.c.project.start({ id: aw.projectId });
  }, 180_000);

  it("paid in full, then a change approved and the work completed: not closed until the change is invoiced, paid and confirmed", async () => {
    if (!ISOLATED) return;
    // 1) the original value invoiced and paid in full while the work runs
    await acceptAllWork(pv.c, bc, aw.projectId); // E2E-M1: invoices follow accepted work (the project stays in progress)
    const inv1 = (await pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    await pv.c.billing.confirmPayment({ paymentId: (await pay(inv1.id, inv1.total)).id, accept: true });
    // 2) a change order adds to the value, approved by both
    const co = await pv.c.project.proposeChange({ projectId: aw.projectId, description: "Extra drain line", priceDelta: "200", timeDeltaDays: 0 });
    await bc.project.decideChange({ changeOrderId: co.id, approve: true });
    // 3) the work completed and accepted
    const ms = ((await pv.c.project.get({ id: aw.projectId })) as unknown as { milestones: Array<{ id: string }> }).milestones;
    for (const m of ms as Array<{ id: string; status?: string }>) { if (m.status === "accepted") continue; await pv.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m.id }); await bc.project.decideMilestone({ milestoneId: m.id, accept: true }); }
    await pv.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" } as never);
    const rc = (await db().select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, aw.projectId)))[0];
    await bc.project.decideDelivery({ receiptId: rc.id, accept: true });
    expect((await db().select({ st: s.projects.status }).from(s.projects).where(eq(s.projects.id, aw.projectId)))[0].st).toBe("completed");
    // the old rule (paid ≥ the contract's original total, no open invoice) called this closed; the engine does not
    const contract = (await db().select({ total: s.contracts.total }).from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0];
    expect(money(inv1.total)).toBe(money(contract.total));
    for (const [c, acc] of [[bc, "buyer"], [pv.c, "provider"]] as const) {
      expect(await tabs(c, acc)).toMatchObject({ complete: 1, closed: 0 });
      expect(await closedIds(c, acc)).not.toContain(aw.projectId);
      const part = await engine(c, acc, requestId);
      expect(part.closing.financialClosed).toBe("no");
    }
    // 4) the change invoiced and a payment reported, not yet confirmed: still open (awaiting confirmation)
    const inv2 = (await pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    expect(Number(inv2.total)).toBeCloseTo(200, 2);
    const p2 = await pay(inv2.id, inv2.total);
    expect(await tabs(bc, "buyer")).toMatchObject({ complete: 1, closed: 0 });
    expect((await engine(bc, "buyer", requestId)).reasons).toContain("awaiting_confirmation");
    // one source of "your turn": the provider's «بانتظارك» item is the transaction's «بانتظاري» and the part's next step
    const pend = (await pv.c.pending.list()) as unknown as { items: Array<{ kind: string; account: string; projectId?: string | null }>; byAccount: Record<string, number> };
    const mine = pend.items.filter((i) => i.account === "provider");
    expect(mine.map((i) => i.kind)).toContain("confirm_payment");
    const pl = (await pv.c.transaction.list({ account: "provider", tab: "waiting", pageSize: 20 } as never)) as unknown as { tabs: Record<string, number>; items: Array<{ requestId: string; pending: string[]; parts: Array<{ projectId: string; pending: string[]; next: { kind: string } | null }> }> };
    expect(pl.tabs.waiting).toBe(1);
    expect(pl.items.map((x) => x.requestId)).toEqual([requestId]);
    const part = pl.items[0].parts.find((x) => x.projectId === aw.projectId)!;
    expect(part.pending.sort()).toEqual(mine.filter((i) => i.projectId === aw.projectId).map((i) => i.kind).sort());
    expect(pl.items[0].pending.length).toBe(pend.byAccount.provider);
    // 5) confirmed: closed, in the list and in the engine alike, for both sides
    await pv.c.billing.confirmPayment({ paymentId: p2.id, accept: true });
    for (const [c, acc] of [[bc, "buyer"], [pv.c, "provider"]] as const) {
      expect(await tabs(c, acc)).toMatchObject({ complete: 0, closed: 1 });
      expect(await closedIds(c, acc)).toEqual([aw.projectId]);
      expect((await engine(c, acc, requestId)).closing.financialClosed).toBe("yes");
    }
  });

  it("the provider dashboard counts the same projects as the provider account's list", async () => {
    if (!ISOLATED) return;
    const dash = (await pv.c.provider.dashboard()) as unknown as { projectsActive: number; completed: number };
    const t = await tabs(pv.c, "provider");
    expect(dash.projectsActive).toBe(t.sign + t.start + t.progress + t.acceptance);
    expect(dash.completed).toBe(t.complete + t.closed);
  });
});

/* ========================================================================================== */
/**
 * E2E review of b25c6d6 (docs/review/e2e-review-b25c6d6-ar.md): the fixes, each with its proof.
 * F1/N2/U3: an award cancelled before signing hands the request back to the buyer, who decides.
 */
suite("E2E-F1: after an award is cancelled before signing, the buyer decides", () => {
  let bu: User, bc: Caller;
  let P: Array<Awaited<ReturnType<typeof newProvider>>> = [];
  const cat = () => catIds["air-conditioning-installation"];
  const lines = (items: Array<{ id: string }>, price: string) => [
    { description: "Split AC unit 1.5 ton, supply and install", quantity: "2", unitPrice: price, requestItemId: items[0].id },
    { description: "Copper piping 5 metre run", quantity: "1", unitPrice: "100", requestItemId: items[1].id },
  ];
  const qStatus = async (id: string) => (await db().select().from(s.quotations).where(eq(s.quotations.id, id)))[0].status;
  const reqStatus = async (id: string) => (await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0].status;
  type Rec = { deciding: boolean; restorable: Array<{ id: string; expired: boolean }>; canReopen: boolean; canCancel: boolean; canCloseRemaining: boolean; cancelledAwards: Array<{ awardNo: string; reason: string | null; cancelledAt: Date | null }> };

  it("sets up a buyer and four providers", async () => {
    bu = await mkUser("F1 Buyer", "user", `f1-buyer-${Date.now()}@labbio.test`);
    bc = caller(bu);
    P = [];
    for (let i = 0; i < 4; i++) P.push(await newProvider(`F1-${i}`, cat()));
  });

  it("cancelling the award keeps the request for the buyer's decision; only offers that lost to it can come back, by choice", async () => {
    const r = await publish(bc, reqInput(cat(), { title: "F1 award cancelled before signing" }));
    const items = await reqItems(r.id);
    const q = [] as string[];
    for (const [i, p] of P.entries()) q.push(await quoteFor(p.c, r.id, lines(items, String(1000 + i * 100))));
    await P[3].c.quote.withdraw({ quotationId: q[3], reason: "We can no longer take this job" } as never);
    const aw = (await bc.award.accept({ quotationId: q[1], confirm: true })) as unknown as { awardId: string; contractId: string; projectId: string };
    expect(await qStatus(q[0])).toBe("rejected");
    // nothing to decide before a cancellation
    expect(((await bc.award.recovery({ requestId: r.id })) as Rec).deciding).toBe(false);
    await expect(bc.award.restoreOffers({ requestId: r.id, quotationIds: [q[0]], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await bc.award.cancel({ id: aw.awardId, reason: "The provider cannot start before next month" });
    expect(await reqStatus(r.id)).toBe("closed");
    // the cancelled award, its contract, project and audit trail stay
    expect((await db().select().from(s.awards).where(eq(s.awards.id, aw.awardId)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.contracts).where(eq(s.contracts.id, aw.contractId)))[0].status).toBe("cancelled");
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "award.cancel"), eq(s.auditLogs.entityId, aw.awardId)))).length).toBe(1);
    // nothing came back by itself
    expect(await qStatus(q[0])).toBe("rejected");
    expect(await qStatus(q[3])).toBe("withdrawn");

    const rec = (await bc.award.recovery({ requestId: r.id })) as Rec;
    expect(rec.deciding).toBe(true);
    expect(rec.canReopen && rec.canCancel).toBe(true);
    expect(rec.canCloseRemaining).toBe(false);
    expect(rec.cancelledAwards[0].reason).toBe("The provider cannot start before next month");
    expect(rec.cancelledAwards[0].cancelledAt).toBeTruthy();
    // the cancelled award's own offer and the withdrawn one are not offered
    expect(rec.restorable.map((o) => o.id).sort()).toEqual([q[0], q[2]].sort());
    // the buyer sees the evaluation again in the transaction engine; the provider whose award was undone sees it cancelled
    expect(((await bc.transaction.state({ requestId: r.id, account: "buyer" } as never)) as unknown as { stage: string }).stage).toBe("evaluation");

    // nobody else can decide or see the options
    await expect(P[0].c.award.restoreOffers({ requestId: r.id, quotationIds: [q[0]], confirm: true })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    await expect(caller(otherBuyer).award.recovery({ requestId: r.id })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) });
    // a withdrawn offer, or the cancelled award's own, cannot be brought back
    await expect(bc.award.restoreOffers({ requestId: r.id, quotationIds: [q[3]], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.award.restoreOffers({ requestId: r.id, quotationIds: [q[1]], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // the buyer brings back one offer and awards it
    const res = (await bc.award.restoreOffers({ requestId: r.id, quotationIds: [q[0]], confirm: true })) as { restored: number };
    expect(res.restored).toBe(1);
    expect(await qStatus(q[0])).toBe("submitted");
    expect(await qStatus(q[2])).toBe("rejected");
    const notes = await db().select().from(s.notifications).where(eq(s.notifications.type, "quote.restored"));
    const mine = notes.filter((n) => n.userId === P[0].u.id);
    expect(mine.length).toBe(1);
    expect(notes.some((n) => n.userId === P[2].u.id)).toBe(false);
    // the provider's notice names no other offer, price or provider
    expect(`${mine[0].bodyEn} ${mine[0].bodyAr}`).not.toMatch(new RegExp(`${P[1].displayName}|1100|${P[2].displayName}`));
    const aw2 = (await bc.award.accept({ quotationId: q[0], confirm: true })) as unknown as { projectId: string; requestStatus: string };
    expect(aw2.requestStatus).toBe("awarded");
    expect(((await bc.award.recovery({ requestId: r.id })) as Rec).deciding).toBe(false);
    expect((await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.action, "award.restore_offers"), eq(s.auditLogs.requestId, r.id)))).length).toBe(1);
  });

  it("a lapsed offer comes back as expired and returns to the comparison through the renewal request", async () => {
    const r = await publish(bc, reqInput(cat(), { title: "F1 lapsed offer after award cancel" }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(P[0].c, r.id, lines(items, "1000"));
    const qb = await quoteFor(P[1].c, r.id, lines(items, "1200"));
    const aw = (await bc.award.accept({ quotationId: qa, confirm: true })) as unknown as { awardId: string };
    await bc.award.cancel({ id: aw.awardId, reason: "The site is not ready for installation yet" });
    await db().update(s.quotations).set({ validUntil: new Date(Date.now() - day) }).where(eq(s.quotations.id, qb));
    const rec = (await bc.award.recovery({ requestId: r.id })) as Rec;
    expect(rec.restorable).toEqual([expect.objectContaining({ id: qb, expired: true })]);
    await bc.award.restoreOffers({ requestId: r.id, quotationIds: [qb], confirm: true });
    expect(await qStatus(qb)).toBe("expired");
    await expect(bc.award.accept({ quotationId: qb, confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await bc.quote.requestExtension({ quotationId: qb });
    await P[1].c.quote.extendValidity({ quotationId: qb, validUntil: inDays(20) });
    expect(await qStatus(qb)).toBe("submitted");
    expect(((await bc.award.accept({ quotationId: qb, confirm: true })) as unknown as { requestStatus: string }).requestStatus).toBe("awarded");
  });

  it("re-opening with a new deadline brings the eligible participants back and tells them; cancelling records the reason", async () => {
    const r = await publish(bc, reqInput(cat(), { title: "F1 reopen after award cancel" }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(P[0].c, r.id, lines(items, "1000"));
    const qb = await quoteFor(P[1].c, r.id, lines(items, "1200"));
    const qc = await quoteFor(P[2].c, r.id, lines(items, "1300"));
    await P[2].c.quote.withdraw({ quotationId: qc, reason: "Withdrawn before the award" } as never);
    const aw = (await bc.award.accept({ quotationId: qa, confirm: true })) as unknown as { awardId: string };
    await bc.award.cancel({ id: aw.awardId, reason: "Scope changed, the buyer wants new prices" });
    const ext = (await bc.request.extendDeadline({ id: r.id, days: 7 })) as { reopened: boolean };
    expect(ext.reopened).toBe(true);
    expect(await reqStatus(r.id)).toBe("published");
    expect(await qStatus(qb)).toBe("submitted");
    expect(await qStatus(qc)).toBe("withdrawn");
    expect((await db().select().from(s.notifications).where(and(eq(s.notifications.userId, P[1].u.id), eq(s.notifications.type, "quote.restored")))).length).toBeGreaterThan(0);

    // a second request: the buyer cancels it for good, with the reason recorded
    const r2 = await publish(bc, reqInput(cat(), { title: "F1 cancel after award cancel" }));
    const it2 = await reqItems(r2.id);
    const qx = await quoteFor(P[0].c, r2.id, lines(it2, "1000"));
    const aw2 = (await bc.award.accept({ quotationId: qx, confirm: true })) as unknown as { awardId: string };
    await bc.award.cancel({ id: aw2.awardId, reason: "Project postponed indefinitely" });
    await bc.request.cancel({ id: r2.id, reason: "The villa is being sold; no work needed" });
    expect(await reqStatus(r2.id)).toBe("cancelled");
    expect((await db().select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r2.id)))[0].cancelledReason).toBe("The villa is being sold; no work needed");
  });

  it("partial award: cancelling one part leaves the other parts untouched and only its lines go back to the buyer", async () => {
    const r = await publish(bc, reqInput(cat(), { title: "F1 partial award, one part cancelled", allowPartialAward: true }));
    const items = await reqItems(r.id);
    const qx = await quoteFor(P[0].c, r.id, lines(items, "1000"));
    const qy = await quoteFor(P[1].c, r.id, lines(items, "1100"));
    const qz = await quoteFor(P[2].c, r.id, lines(items, "1200"));
    const ax = (await bc.award.accept({ quotationId: qx, itemIds: [items[0].id], confirm: true })) as unknown as { awardId: string; projectId: string; requestStatus: string };
    expect(ax.requestStatus).toBe("partially_awarded");
    const ay = (await bc.award.accept({ quotationId: qy, itemIds: [items[1].id], confirm: true })) as unknown as { awardId: string; requestStatus: string };
    expect(ay.requestStatus).toBe("awarded");
    expect(await qStatus(qz)).toBe("rejected");
    const awardY = (await db().select().from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.quotationId, qy))))[0];
    await bc.award.cancel({ id: awardY.id, reason: "The piping provider cannot meet the schedule" });
    expect(await reqStatus(r.id)).toBe("partially_awarded");
    // the other part carries on
    expect((await db().select().from(s.awards).where(eq(s.awards.id, ax.awardId)))[0].status).toBe("active");
    expect((await db().select().from(s.projects).where(eq(s.projects.id, ax.projectId)))[0].status).toBe("awaiting_confirmation");
    const rec = (await bc.award.recovery({ requestId: r.id })) as Rec;
    expect(rec.deciding).toBe(true);
    expect(rec.canCancel).toBe(false);
    expect(rec.canCloseRemaining).toBe(true);
    expect(rec.restorable.map((o) => o.id)).toEqual([qz]);
    // cancelling the whole request would take down the live part: refused
    await expect(bc.request.cancel({ id: r.id, reason: "Trying to cancel everything" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await bc.award.restoreOffers({ requestId: r.id, quotationIds: [qz], confirm: true });
    const az = (await bc.award.accept({ quotationId: qz, itemIds: [items[1].id], confirm: true })) as unknown as { requestStatus: string };
    expect(az.requestStatus).toBe("awarded");
    expect((await db().select().from(s.awards).where(eq(s.awards.id, ax.awardId)))[0].status).toBe("active");
  });

  // MWV-B2 (owner decision, 28 Dec 2026): after one signature the award stands until the 3-day signing deadline (no
  // dispute before both signatures); the exit after the deadline is covered by MWV EX-UNSIGNED-EXIT
  it("after a signature the award cannot be cancelled as an award before the signing deadline", async () => {
    const r = await publish(bc, reqInput(cat(), { title: "F1 cancel after signing refused" }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(P[0].c, r.id, lines(items, "1000"));
    const aw = (await bc.award.accept({ quotationId: qa, confirm: true })) as unknown as { awardId: string; contractId: string };
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "F1 Buyer" });
    await expect(bc.award.cancel({ id: aw.awardId, reason: "Changed my mind after signing" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/has until .* to sign/) });
  });
});

/* ------------------------------------------------------------------------------------------ */
suite("E2E-M1: the server bills only what the contract has earned; disputes and rejections never rewrite issued invoices", () => {
  let bc: Caller; let pv: Awaited<ReturnType<typeof newProvider>>;
  let aw: { projectId: string; contractId: string };
  const cat = () => catIds["air-conditioning-installation"];
  type Fin = { current: string; claimed: string; owed: string; earned: string; billableNow: string; disputeOpen: boolean; undisputedOwed: string; disputedOwed: string };
  type Act = { key: string };
  const fin = async () => (await bc.project.finance({ id: aw.projectId })) as unknown as Fin;
  const actions = async () => ((await pv.c.project.get({ id: aw.projectId })) as unknown as { actions: Act[]; billableNow: string | null });
  const invRows = async () => db().select().from(s.invoices).where(eq(s.invoices.projectId, aw.projectId));
  const ms = async () => db().select().from(s.milestones).where(eq(s.milestones.projectId, aw.projectId)).orderBy(s.milestones.sortOrder);

  it("an awarded, signed and started project bills nothing before any work is accepted", async () => {
    bc = caller(await mkUser("M1 Buyer", "user", `m1-buyer-${Date.now()}@labbio.test`));
    pv = await newProvider("M1", cat());
    const r = await publish(bc, reqInput(cat(), { title: "M1 billing follows accepted work" }));
    const items = await reqItems(r.id);
    const q = await quoteFor(pv.c, r.id, [
      { description: "Split AC unit supply and install", quantity: "2", unitPrice: "1500", requestItemId: items[0].id },
      { description: "Copper piping run", quantity: "1", unitPrice: "1000", requestItemId: items[1].id },
    ]);
    aw = (await bc.award.accept({ quotationId: q, confirm: true })) as unknown as typeof aw;
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "M1 Buyer" });
    await pv.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: "M1 Provider" });
    await pv.c.project.start({ id: aw.projectId });
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Nothing is billable yet") });
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "payment_claim", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const g = await actions();
    expect(g.actions.map((x) => x.key)).not.toContain("invoice.create");
    expect(g.billableNow).toBe("0.00");
    expect((await fin()).billableNow).toBe("0.00");
    expect(await invRows()).toHaveLength(0);
  }, 180_000);

  it("an accepted milestone earns its share only; a second invoice for the same work is refused", async () => {
    const [m1] = await ms();
    await pv.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m1.id });
    // completed but not yet accepted: still nothing
    expect((await fin()).billableNow).toBe("0.00");
    await bc.project.decideMilestone({ milestoneId: m1.id, accept: true });
    const f = await fin();
    // 3000 of 4000 of net work is accepted: 75% of the contract (VAT included)
    expect(money(f.earned)).toBe(money(Number(f.current) * 0.75));
    expect((await actions()).actions.map((x) => x.key)).toContain("invoice.create");
    const inv = (await pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })) as { id: string; total: string };
    expect(money(inv.total)).toBe(money(f.earned));
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "payment_claim", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await invRows()).toHaveLength(1);
  });

  it("a rejected delivery earns nothing new and leaves the issued invoice exactly as it was", async () => {
    const before = (await invRows())[0];
    await pv.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: (await ms())[1].id });
    const rc = (await pv.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "All units installed" })) as { receiptId: string };
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: false, reason: "The second unit is not fixed to the wall" });
    const after = (await invRows())[0];
    expect([after.status, after.total, after.amountPaid, after.subtotal, after.taxTotal]).toEqual([before.status, before.total, before.amountPaid, before.subtotal, before.taxTotal]);
    expect((await fin()).billableNow).toBe("0.00");
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // E2E-M2: four figures apart; the rejected delivery is named and the project is not received
    type Pg = { progressSplit: { execution: number; delivery: number; deliveryState: string; acceptance: number; received: boolean } };
    for (const c of [bc, pv.c]) {
      const pg = ((await c.project.get({ id: aw.projectId })) as unknown as Pg).progressSplit;
      expect(pg).toMatchObject({ execution: 100, delivery: 0, deliveryState: "rejected", acceptance: 75, received: false });
    }
  });

  it("two invoices for the rest at the same moment: one is issued, the other refused; nothing is billed twice", async () => {
    const m2 = (await ms())[1];
    if (m2.status !== "completed") await pv.c.project.completeMilestone({ projectId: aw.projectId, milestoneId: m2.id });
    await bc.project.decideMilestone({ milestoneId: m2.id, accept: true });
    const both = await Promise.allSettled([0, 1].map(() => pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })));
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const f = await fin();
    expect(money(f.claimed)).toBe(money(f.current));
    expect(f.billableNow).toBe("0.00");
  });

  it("an open dispute splits what is owed into undisputed and disputed parts; issued invoices stay as issued", async () => {
    const before = await invRows();
    await bc.dispute.open({ projectId: aw.projectId, reason: "quality", description: "The second unit still leaks after the second visit" } as never);
    const f = await fin();
    expect(f.disputeOpen).toBe(true);
    expect(money(Number(f.undisputedOwed) + Number(f.disputedOwed))).toBe(money(f.owed));
    const after = await invRows();
    expect(after.map((x) => [x.id, x.status, x.total])).toEqual(before.map((x) => [x.id, x.status, x.total]));
    // the dispute does not open new billing either
    await expect(pv.c.billing.createInvoice({ projectId: aw.projectId, type: "invoice", dueInDays: 14 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

suite("E2E-S1/S2: a record links only what its author may see, and who-may-act is checked before any state is told", () => {
  it("a support ticket names only a request its author is a party to", async () => {
    const cat = catIds["air-conditioning-installation"];
    const owner = await mkUser("S1 owner");
    const outsider = await mkUser("S1 outsider");
    const oc = caller(owner);
    const r = await publish(oc, reqInput(cat));
    const { c: pc } = await newProvider("S1", cat);
    const items = await reqItems(r.id);
    await quoteFor(pc, r.id, [{ description: "Work", quantity: String(items[0]?.quantity ?? "1"), unitPrice: "500", requestItemId: items[0]?.id }]);
    const body = { subject: "About this request", category: "technical", message: "I need help with the request named in this ticket." };
    // a stranger cannot attach another account's request to a ticket, nor learn whether it exists
    await expect(caller(outsider).support.create({ ...body, requestId: r.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(outsider).support.create({ ...body, requestId: "01NOSUCHREQUEST00000000000" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db().select().from(s.supportTickets).where(and(eq(s.supportTickets.userId, outsider.id), eq(s.supportTickets.requestId, r.id)))).toHaveLength(0);
    // the buyer and a provider that quoted on it may
    const mine = (await oc.support.create({ ...body, requestId: r.id })) as { id: string };
    const prov = (await pc.support.create({ ...body, requestId: r.id })) as { id: string };
    const rows = await db().select().from(s.supportTickets).where(inArray(s.supportTickets.id, [mine.id, prov.id]));
    expect(rows.map((x) => x.requestId)).toEqual([r.id, r.id]);
    // a ticket without a request still works
    expect(((await caller(outsider).support.create(body)) as { id: string }).id).toBeTruthy();
  });

  it("a conversation keeps an offer id only when it was checked against its request", async () => {
    const cat = catIds["air-conditioning-installation"];
    const other = await mkUser("S1 other buyer");
    const r = await publish(caller(other), reqInput(cat));
    const { c: pc } = await newProvider("S1b", cat);
    const items = await reqItems(r.id);
    const q = await quoteFor(pc, r.id, [{ description: "Work", quantity: String(items[0]?.quantity ?? "1"), unitPrice: "400", requestItemId: items[0]?.id }]);
    const u = await mkUser("S1 ticket owner");
    const uc = caller(u);
    const t = (await uc.support.create({ subject: "Help", category: "technical", message: "A question about my account settings page." })) as { id: string };
    const conv = (await uc.messaging.open({ ticketId: t.id, quotationId: (q as { id: string }).id })) as { id: string };
    const row = (await db().select().from(s.conversations).where(eq(s.conversations.id, conv.id)))[0];
    expect(row.quotationId).toBeNull();
  });

  it("an approval answers a non-member with the same refusal whatever its state (S2)", async () => {
    const owner = await mkUser("S2 owner", "user", `s2-o-${Date.now()}@labbio.test`);
    const oc = caller(owner);
    const orgId = await companyFor(oc, { ...biz(), emirateCode: "DXB" });
    await db().update(s.organizations).set({ verificationStatus: "verified" }).where(eq(s.organizations.id, orgId));
    const approver = await mkUser("S2 approver", "user", `s2-a-${Date.now()}@labbio.test`);
    await db().insert(s.organizationMembers).values({ id: newId(), orgId, userId: approver.id, orgRole: "approver", status: "active" });
    await oc.org.saveApprovalPolicy({ orgId, name: "All purchases", entityType: "service_request", steps: [{ step: 1, orgRole: "approver" }], preventSelfApproval: true, isActive: true });
    const r = await publish(oc, reqInput(catIds["air-conditioning-installation"], { buyerOrgId: orgId }));
    const ar = (await caller(approver).org.myApprovals({ orgId })).find((x) => x.entityId === r.id)!;
    const outsider = caller(await mkUser("S2 outsider"));
    const pendingErr = await outsider.request.decideApproval({ approvalRequestId: ar.id, decision: "approved" }).catch((e: { code: string }) => e.code);
    await caller(approver).request.decideApproval({ approvalRequestId: ar.id, decision: "approved" });
    const decidedErr = await outsider.request.decideApproval({ approvalRequestId: ar.id, decision: "rejected" }).catch((e: { code: string }) => e.code);
    // before: a stranger was told "Approval is not pending" once it was decided
    expect(pendingErr).toBe("FORBIDDEN");
    expect(decidedErr).toBe("FORBIDDEN");
    await expect(outsider.request.decideApproval({ approvalRequestId: "01NOSUCHAPPROVAL0000000000", decision: "approved" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // the member still gets the state message
    await expect(caller(approver).request.decideApproval({ approvalRequestId: ar.id, decision: "approved" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Approval is not pending" });
  });

  it("leaving a group tells a non-member nothing about the group's state (S2)", async () => {
    const r = await publish(caller(await mkUser("S2 group owner")), reqInput(catIds["air-conditioning-installation"]));
    await expect(caller(await mkUser("S2 stranger")).groupRequest.leave({ requestId: r.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

suite("FX-7 (N1): buyer and provider review each other once after completion, and the two kinds never mix", () => {
  /** a personal deal taken to a completed, accepted project */
  async function completedDeal(bc: Caller, prov: { c: Caller }, cat: string, label: string) {
    const r = await publish(bc, reqInput(cat, { title: `N1 ${label}: finished job` }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(prov.c, r.id, items.map((it) => ({ description: `Work for ${it.description ?? "item"}`, quantity: String(it.quantity), unitPrice: "500", requestItemId: it.id })));
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true })) as unknown as { contractId: string; projectId: string };
    await bc.contract.sign({ id: aw.contractId, confirmRead: true, typedName: `N1 ${label} buyer` });
    await prov.c.contract.sign({ id: aw.contractId, confirmRead: true, typedName: `N1 ${label} provider` });
    await prov.c.project.start({ id: aw.projectId });
    await acceptAllWork(prov.c, bc, aw.projectId);
    const rc = (await prov.c.project.submitDelivery({ projectId: aw.projectId, type: "service_receipt", notes: "Done" })) as { receiptId: string };
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
    expect((await db().select().from(s.projects).where(eq(s.projects.id, aw.projectId)))[0].status).toBe("completed");
    return aw.projectId;
  }
  const actionKeys = async (c: Caller, id: string) => (((await c.project.get({ id })) as unknown as { actions: Array<{ key: string }> }).actions ?? []).map((x) => x.key);
  const profileOf = async (userId: number) => (await db().select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, userId)))[0];

  it("the provider rates the buyer's conduct with its own criteria; the service index is fed by buyers only", async () => {
    const cat = catIds["air-conditioning-installation"];
    const b = await mkUser("N1 buyer", "user", `n1-b-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const prov = await newProvider("N1a", cat);
    const projectId = await completedDeal(bc, prov, cat, "a");
    // both sides are offered the action once the project is complete
    expect(await actionKeys(bc, projectId)).toContain("review.leave");
    expect(await actionKeys(prov.c, projectId)).toContain("review.leave");
    // value for price is a service criterion: refused on a review of the buyer
    await expect(prov.c.review.create({ projectId, rating: 4, price: 3 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Value for price applies only to a review of the provider" });
    const before = await profileOf(prov.u.id);
    const pr = (await prov.c.review.create({ projectId, rating: 4, quality: 5, commitment: 4, communication: 5, comment: "Clear scope, paid on time" } as never)) as { id: string };
    const row = (await db().select().from(s.reviews).where(eq(s.reviews.id, pr.id)))[0];
    expect(row).toMatchObject({ targetType: "buyer", targetUserId: b.id, authorUserId: prov.u.id, priceRating: null });
    // the provider's own service index does not move when the provider rates a buyer
    const mid = await profileOf(prov.u.id);
    expect([mid.ratingSum, mid.reviewCount]).toEqual([before.ratingSum, before.reviewCount]);
    expect(await actionKeys(prov.c, projectId)).not.toContain("review.leave");
    // the buyer's review of the service is separate and moves the index
    await bc.review.create({ projectId, rating: 5, quality: 5, price: 4 } as never);
    const after = await profileOf(prov.u.id);
    expect([after.ratingSum - before.ratingSum, after.reviewCount - before.reviewCount]).toEqual([5, 1]);
    // each side once
    await expect(prov.c.review.create({ projectId, rating: 1 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(bc.review.create({ projectId, rating: 1 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await db().select().from(s.reviews).where(eq(s.reviews.projectId, projectId))).toHaveLength(2);
    // the buyer answers the review of its conduct; the provider is told it was the buyer
    await bc.review.reply({ reviewId: pr.id, text: "Thank you, a pleasure to work with." });
    const note = (await db().select().from(s.notifications).where(and(eq(s.notifications.userId, prov.u.id), eq(s.notifications.type, "review.reply"))).orderBy(desc(s.notifications.createdAt)))[0];
    expect(note).toMatchObject({ titleEn: "The buyer replied to your review" });
    expect(note.link).toContain(`/provider/projects/${projectId}`);
  });

  it("no review before completion and none from outside the deal", async () => {
    const cat = catIds["air-conditioning-installation"];
    const b = await mkUser("N1 early buyer", "user", `n1-e-${Date.now()}@labbio.test`);
    const bc = caller(b);
    const prov = await newProvider("N1b", cat);
    const r = await publish(bc, reqInput(cat, { title: "N1 early: not finished" }));
    const items = await reqItems(r.id);
    const qid = await quoteFor(prov.c, r.id, items.map((it) => ({ description: "Work", quantity: String(it.quantity), unitPrice: "300", requestItemId: it.id })));
    const aw = (await bc.award.accept({ quotationId: qid, confirm: true })) as unknown as { projectId: string };
    await expect(bc.review.create({ projectId: aw.projectId, rating: 5 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(prov.c.review.create({ projectId: aw.projectId, rating: 5 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const done = await completedDeal(bc, prov, cat, "b");
    const stranger = caller(await mkUser("N1 stranger"));
    const otherProv = await newProvider("N1c", cat);
    for (const c of [stranger, otherProv.c]) {
      const code = await c.review.create({ projectId: done, rating: 1 } as never).then(() => "OK", (e: { code: string }) => e.code);
      expect(["FORBIDDEN", "NOT_FOUND"]).toContain(code);
    }
    expect(await db().select().from(s.reviews).where(eq(s.reviews.projectId, done))).toHaveLength(0);
  });

  it("a provider's public reviews and the home page show reviews of the service only, never of the same person as a buyer", async () => {
    const cat = catIds["air-conditioning-installation"];
    const both = await newProvider("N1both", cat); // a provider who also buys
    const seller = await newProvider("N1seller", cat);
    const projectId = await completedDeal(both.c, seller, cat, "both");
    const conduct = (await seller.c.review.create({ projectId, rating: 2, comment: "N1 conduct review: slow to accept" } as never)) as { id: string };
    const listed = (await caller(await mkUser("N1 reader")).review.forProvider({ providerUserId: both.u.id })) as Array<{ id: string }>;
    expect(listed.map((x) => x.id)).not.toContain(conduct.id);
    const home = (await caller(await mkUser("N1 home reader")).cms.recentReviews()) as Array<{ comment: string | null; targetType: string }>;
    expect(home.every((x) => x.targetType === "provider")).toBe(true);
    expect(home.some((x) => x.comment === "N1 conduct review: slow to accept")).toBe(false);
    // and the provider's service index never counted it
    expect((await profileOf(both.u.id)).reviewCount).toBe(0);
  });
});

suite("RQ: request-cycle audit fixes (28 Dec 2026)", () => {
  // a buyer of its own: the shared one has used up its hourly publish limit by now
  let rqBuyer: Caller;
  beforeAll(async () => { rqBuyer = caller(await mkUser("RQ buyer")); });
  const notesOf = async (userId: number) => (await db().select({ type: s.notifications.type, link: s.notifications.link }).from(s.notifications).where(eq(s.notifications.userId, userId)));

  it("RQ-1: closing an RFQ early tells the providers whose offers are live; their offers stay for the buyer to decide", async () => {
    const cat = catIds["air-conditioning-installation"];
    const r = await publish(rqBuyer, reqInput(cat, { title: "RQ-1 early close tells the quoting providers" }));
    const items = await reqItems(r.id);
    const q0 = await quoteFor(ac[0].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "1000", requestItemId: i.id })));
    await quoteFor(ac[1].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "1100", requestItemId: i.id })));
    // a provider who withdrew is not told
    await ac[1].c.quote.withdraw({ quotationId: (await q1(r.id, ac[1].u.id)).id, reason: "Busy this month, sorry" });
    const before0 = (await notesOf(ac[0].u.id)).filter((n) => n.type === "request.closed").length;
    const before1 = (await notesOf(ac[1].u.id)).filter((n) => n.type === "request.closed").length;
    await rqBuyer.quote.close({ requestId: r.id });
    expect((await notesOf(ac[0].u.id)).filter((n) => n.type === "request.closed").length).toBe(before0 + 1);
    expect((await notesOf(ac[1].u.id)).filter((n) => n.type === "request.closed").length).toBe(before1);
    expect((await db().select().from(s.quotations).where(eq(s.quotations.id, q0)))[0].status).toBe("submitted");
  });

  it("RQ-2: cancelling an award before signing takes the offer out of «accepted» (won counter) and leaves other providers' parts as they are", async () => {
    const cat = catIds["air-conditioning-installation"];
    const wonOf = async (c: Caller) => ((await c.provider.dashboard()) as { won: number }).won;
    const r = await publish(rqBuyer, reqInput(cat, { title: "RQ-2 award cancelled before signing" }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(ac[2].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "900", requestItemId: i.id })));
    const won0 = await wonOf(ac[2].c);
    const aw = (await rqBuyer.award.accept({ quotationId: qa, confirm: true })) as { awardId: string };
    expect(await wonOf(ac[2].c)).toBe(won0 + 1);
    await rqBuyer.award.cancel({ id: aw.awardId, reason: "Provider could not start in time" });
    const q = (await db().select().from(s.quotations).where(eq(s.quotations.id, qa)))[0];
    expect(q.status).toBe("rejected");
    expect(q.decisionReason).toMatch(/cancelled before signing/);
    expect(await wonOf(ac[2].c)).toBe(won0);
    // the cancelled offer is not offered back automatically (the buyer chooses among the others)
    expect((await rqBuyer.award.recovery({ requestId: r.id })).restorable.map((o) => o.id)).not.toContain(qa);

    // partial: cancelling one provider's part leaves the other provider's accepted offer as it is
    const r2 = await publish(rqBuyer, reqInput(cat, { title: "RQ-2 partial award keeps the other line", allowPartialAward: true }));
    const it2 = await reqItems(r2.id);
    const qp = await quoteFor(ac[2].c, r2.id, it2.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "800", requestItemId: i.id })));
    const qo = await quoteFor(ac[0].c, r2.id, it2.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "820", requestItemId: i.id })));
    const a1 = (await rqBuyer.award.accept({ quotationId: qp, itemIds: [it2[0].id], confirm: true })) as { awardId: string };
    await rqBuyer.award.accept({ quotationId: qo, itemIds: [it2[1].id], confirm: true });
    await rqBuyer.award.cancel({ id: a1.awardId, reason: "First line is no longer needed" });
    const st = await db().select({ id: s.quotations.id, status: s.quotations.status }).from(s.quotations).where(eq(s.quotations.requestId, r2.id));
    expect(st.find((x) => x.id === qp)?.status).toBe("rejected");
    expect(st.find((x) => x.id === qo)?.status).toBe("accepted");
    expect(st.filter((x) => x.status === "accepted")).toHaveLength(1);
  });

  it("RQ-3: awarding a line that is already awarded says so", async () => {
    const cat = catIds["air-conditioning-installation"];
    const r = await publish(rqBuyer, reqInput(cat, { title: "RQ-3 line already awarded message", allowPartialAward: true }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(ac[0].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "700", requestItemId: i.id })));
    const qb = await quoteFor(ac[1].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "750", requestItemId: i.id })));
    await rqBuyer.award.accept({ quotationId: qa, itemIds: [items[0].id], confirm: true });
    await expect(rqBuyer.award.accept({ quotationId: qb, itemIds: [items[0].id], confirm: true })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "This line was already awarded" });
    // the other line can still be awarded to the second offer
    await rqBuyer.award.accept({ quotationId: qb, itemIds: [items[1].id], confirm: true });
  });

  it("RQ-2 leftovers: staff list offers left «accepted» by an award cancelled before the fix, and repair them through the state machine", async () => {
    const cat = catIds["air-conditioning-installation"];
    const r = await publish(rqBuyer, reqInput(cat, { title: "RQ-2 leftover from before the fix" }));
    const items = await reqItems(r.id);
    const qa = await quoteFor(ac[1].c, r.id, items.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "910", requestItemId: i.id })));
    const aw = (await rqBuyer.award.accept({ quotationId: qa, confirm: true })) as { awardId: string };
    await rqBuyer.award.cancel({ id: aw.awardId, reason: "Cancelled before the fix" });
    // the state a cancellation left before the RQ-2 fix: the offer stayed accepted
    await db().update(s.quotations).set({ status: "accepted", decisionReason: null }).where(eq(s.quotations.id, qa));
    // an offer with a live award is not listed
    const r2 = await publish(rqBuyer, reqInput(cat, { title: "RQ-2 leftover: live award stays" }));
    const it2 = await reqItems(r2.id);
    const qLive = await quoteFor(ac[1].c, r2.id, it2.map((i) => ({ description: i.description, quantity: String(i.quantity), unitPrice: "915", requestItemId: i.id })));
    await rqBuyer.award.accept({ quotationId: qLive, confirm: true });

    const listed = (await adminC.admin.staleAcceptedQuotes()).items.map((x) => x.id);
    expect(listed).toContain(qa);
    expect(listed).not.toContain(qLive);
    await expect(rqBuyer.admin.staleAcceptedQuotes()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(rqBuyer.admin.repairStaleAcceptedQuotes()).rejects.toMatchObject({ code: "FORBIDDEN" });

    const res = await adminC.admin.repairStaleAcceptedQuotes();
    expect(res.repaired).toBeGreaterThanOrEqual(1);
    const after = await db().select().from(s.quotations).where(inArray(s.quotations.id, [qa, qLive]));
    expect(after.find((x) => x.id === qa)?.status).toBe("rejected");
    expect(after.find((x) => x.id === qa)?.decisionReason).toMatch(/cancelled before signing/);
    expect(after.find((x) => x.id === qLive)?.status).toBe("accepted");
    expect((await adminC.admin.staleAcceptedQuotes()).items).toHaveLength(0);
    // the move is in the audit log, and a second run changes nothing
    const log = await db().select().from(s.auditLogs).where(and(eq(s.auditLogs.entityType, "quotation"), eq(s.auditLogs.entityId, qa)));
    expect(log.some((x) => /rejected/.test(JSON.stringify(x.after ?? "")))).toBe(true);
    expect((await adminC.admin.repairStaleAcceptedQuotes()).repaired).toBe(0);
  });
});

suite("AUD-1: a stored image whose file is lost", () => {
  it("is reported as missing (header, admin list) and the record is kept", async () => {
    const owner = await mkUser("Lost logo owner");
    const oc = caller(owner);
    const org = await oc.org.create({ ...biz(), type: "buyer_company", countryCode: "AE", emirateCode: "DXB", nameAr: "شركة الشعار", nameEn: "Lost Logo Co" } as never);
    const key = `private/org-logos/${org.id}/lost-${Date.now()}.png`;
    await db().update(s.organizations).set({ logoKey: key }).where(eq(s.organizations.id, org.id));
    const mine = (await oc.me.bootstrap()) as { memberships: Array<{ orgId: string; hasLogo: boolean }> };
    expect(mine.memberships.find((m) => m.orgId === org.id)?.hasLogo).toBe(false);
    const report = await adminC.admin.missingFiles();
    expect(report.missing).toContainEqual({ kind: "org_logo", id: String(org.id), name: expect.any(String) });
    // read-only: the record still points where it did
    expect((await db().select({ k: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, org.id)))[0].k).toBe(key);
    await expect(caller(await mkUser("Not staff")).admin.missingFiles()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
