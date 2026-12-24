/**
 * «ربط الأنظمة» — the company API.
 *
 * Keys: read-only, per company, made by a member who can manage the company (org.manage). Only a SHA-256 of the key
 * is stored; the key is shown once. A call with a key runs as the member who made it, in that company only, through
 * the same queries the dashboard uses, so it sees exactly what that member sees there (sealed offers stay sealed).
 * A key stops working when revoked, or when its maker leaves the company or loses the right to manage it.
 *
 * Webhooks: LabiBid POSTs a short event to the company's https address when something happens in the company
 * (new offer, award, contract active, invoice issued, request closed, project completed). The event carries no
 * personal data: its type, the record link and the time; the company then reads details with its key.
 * Each delivery is signed: header X-LabiBid-Signature = "sha256=" + HMAC-SHA256(secret, timestamp + "." + body).
 * Addresses must be https on port 443 and must not resolve to private or internal networks.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Express, Request, Response } from "express";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { orgCan } from "../domain/permissions";
import { actorProcedure, audit, badRequest, db, newId, notFound, rateLimit, requireOrgCap, type DbOrTx } from "./core";

export const WEBHOOK_EVENT = "webhook.delivery";
export const WEBHOOK_EVENTS: Record<string, { ar: string; en: string }> = {
  "quote.new": { ar: "وصول عرض جديد", en: "New offer received" },
  "award.created": { ar: "ترسية طلب", en: "Request awarded" },
  "contract.active": { ar: "سريان عقد", en: "Contract active" },
  "invoice.issued": { ar: "إصدار فاتورة", en: "Invoice issued" },
  "request.closed": { ar: "انتهاء استقبال العروض", en: "Offers closed" },
  "project.completed": { ar: "اكتمال مشروع", en: "Project completed" },
};
const MAX_KEYS = 10, MAX_HOOKS = 5, PAUSE_AFTER_FAILS = 20;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const orgInput = z.object({ orgId: z.string().length(26) });

async function companyOrg(orgId: string) {
  const o = (await db().select().from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0];
  if (!o || o.type !== "buyer_company") throw notFound("Organization");
  return o;
}

/* ---------------------------------------------------- address safety */
const PRIVATE_V4: Array<[number, number]> = [
  [0x0a000000, 8], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12], [0xc0a80000, 16], [0x64400000, 10], [0x00000000, 8], [0xc0000000, 24], [0xc6120000, 15], [0xe0000000, 4], [0xf0000000, 4],
];
function privateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = ip.split(".").reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
    return PRIVATE_V4.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateIp(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb");
}
let resolveForTests: ((host: string) => Promise<string[]>) | null = null;
let fetchForTests: typeof fetch | null = null;
export function setWebhookNetForTests(net: { resolve?: (host: string) => Promise<string[]>; fetch?: typeof fetch } | null) {
  resolveForTests = net?.resolve ?? null;
  fetchForTests = net?.fetch ?? null;
}

/** The reason an address is refused, or null when it may be called. */
export async function unsafeWebhookUrl(raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return "The webhook address is not a valid URL"; }
  if (u.protocol !== "https:") return "The webhook address must start with https://";
  if (u.port && u.port !== "443") return "The webhook address must use the standard https port";
  if (u.username || u.password) return "The webhook address must not contain a user name or password";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) return "The webhook address must be on the public internet";
  const ips = isIP(host) ? [host] : await (resolveForTests ? resolveForTests(host) : lookup(host, { all: true }).then((r) => r.map((x) => x.address))).catch(() => [] as string[]);
  if (!ips.length) return "The webhook address could not be found";
  if (ips.some(privateIp)) return "The webhook address must be on the public internet";
  return null;
}

/* ---------------------------------------------------- queue + deliver */
/** Called from notify(): one delivery per active webhook of the company the notification belongs to. */
export async function queueWebhooks(tx: DbOrTx, created: Array<{ id: string; type: string; scope: string | null; link: string | null }>, enqueue: (tx: DbOrTx, type: string, aggregateType: string, aggregateId: string, payload: Record<string, unknown>, dedupeKey?: string) => Promise<void>) {
  const wanted = created.filter((r) => r.scope?.startsWith("company:") && Object.prototype.hasOwnProperty.call(WEBHOOK_EVENTS, r.type));
  if (!wanted.length) return;
  const orgIds = [...new Set(wanted.map((r) => r.scope!.slice(8)))];
  const hooks = await tx.select({ id: s.orgWebhooks.id, orgId: s.orgWebhooks.orgId, events: s.orgWebhooks.events }).from(s.orgWebhooks).where(and(inArray(s.orgWebhooks.orgId, orgIds), eq(s.orgWebhooks.status, "active")));
  if (!hooks.length) return;
  const at = new Date().toISOString();
  for (const r of wanted) {
    const orgId = r.scope!.slice(8);
    for (const h of hooks) {
      if (h.orgId !== orgId || !(h.events ?? []).includes(r.type)) continue;
      // every member gets the notification; the company gets the event once
      const key = `wh:${h.id}:${sha256(`${r.type}|${r.link ?? r.id}`).slice(0, 40)}`;
      await enqueue(tx, WEBHOOK_EVENT, "org_webhook", h.id, { hookId: h.id, event: r.type, link: r.link, organizationId: orgId, occurredAt: at }, key);
    }
  }
}

export function signWebhook(secret: string, timestamp: string, body: string) {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

async function post(hook: { url: string; secret: string }, body: Record<string, unknown>) {
  const json = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await (fetchForTests ?? fetch)(hook.url, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json", "User-Agent": "LabiBid-Webhooks/1", "X-LabiBid-Timestamp": ts, "X-LabiBid-Signature": signWebhook(hook.secret, ts, json) },
    body: json,
    signal: AbortSignal.timeout(10_000),
  });
  return res.status;
}

/** Outbox worker: deliver one event. */
export async function deliverWebhook(payload: Record<string, unknown>): Promise<{ ok: true; note?: string } | { ok: false; reason: string; permanent?: boolean }> {
  const d = db();
  const hook = (await d.select().from(s.orgWebhooks).where(eq(s.orgWebhooks.id, String(payload.hookId ?? ""))).limit(1))[0];
  if (!hook || hook.status !== "active") return { ok: true, note: "skipped: webhook paused or gone" };
  const bad = await unsafeWebhookUrl(hook.url);
  if (bad) {
    await d.update(s.orgWebhooks).set({ lastStatus: "refused_address", lastAt: new Date() }).where(eq(s.orgWebhooks.id, hook.id));
    return { ok: false, reason: `refused: ${bad}`, permanent: true };
  }
  const body = { event: payload.event, organizationId: payload.organizationId, link: payload.link, occurredAt: payload.occurredAt };
  let status = 0;
  try { status = await post(hook, body); } catch (e) { status = 0; void e; }
  const ok = status >= 200 && status < 300;
  const failCount = ok ? 0 : hook.failCount + 1;
  await d.update(s.orgWebhooks).set({ lastStatus: status ? String(status) : "unreachable", lastAt: new Date(), failCount, ...(failCount >= PAUSE_AFTER_FAILS ? { status: "paused" as const } : {}) }).where(eq(s.orgWebhooks.id, hook.id));
  return ok ? { ok: true } : { ok: false, reason: `webhook_${status || "unreachable"}` };
}

/* ---------------------------------------------------- settings (tRPC) */
export const companyApiRouter = router({
  overview: actorProcedure.input(orgInput).query(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    await companyOrg(input.orgId);
    const d = db();
    const [keys, hooks] = await Promise.all([
      d.select({ id: s.orgApiKeys.id, name: s.orgApiKeys.name, prefix: s.orgApiKeys.prefix, createdAt: s.orgApiKeys.createdAt, lastUsedAt: s.orgApiKeys.lastUsedAt, revokedAt: s.orgApiKeys.revokedAt, createdBy: s.users.name })
        .from(s.orgApiKeys).leftJoin(s.users, eq(s.users.id, s.orgApiKeys.createdByUserId)).where(eq(s.orgApiKeys.orgId, input.orgId)).orderBy(desc(s.orgApiKeys.createdAt)),
      d.select({ id: s.orgWebhooks.id, url: s.orgWebhooks.url, events: s.orgWebhooks.events, status: s.orgWebhooks.status, lastStatus: s.orgWebhooks.lastStatus, lastAt: s.orgWebhooks.lastAt, failCount: s.orgWebhooks.failCount, createdAt: s.orgWebhooks.createdAt })
        .from(s.orgWebhooks).where(eq(s.orgWebhooks.orgId, input.orgId)).orderBy(desc(s.orgWebhooks.createdAt)),
    ]);
    return { keys, hooks, events: Object.entries(WEBHOOK_EVENTS).map(([type, l]) => ({ type, ...l })) };
  }),

  createKey: actorProcedure.input(orgInput.extend({ name: z.string().trim().min(2).max(80) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    await companyOrg(input.orgId);
    rateLimit(`apikey:${ctx.actor.user.id}`, 10, 3600_000);
    const d = db();
    const live = await d.select({ id: s.orgApiKeys.id }).from(s.orgApiKeys).where(and(eq(s.orgApiKeys.orgId, input.orgId), isNull(s.orgApiKeys.revokedAt)));
    if (live.length >= MAX_KEYS) throw badRequest(`A company can have up to ${MAX_KEYS} active keys`);
    const key = `lbk_${randomBytes(24).toString("base64url")}`;
    const id = newId();
    await d.insert(s.orgApiKeys).values({ id, orgId: input.orgId, name: input.name, prefix: key.slice(0, 10), keyHash: sha256(key), createdByUserId: ctx.actor.user.id });
    await audit(d, { actorUserId: ctx.actor.user.id, action: "org.api_key.create", entityType: "org_api_key", entityId: id, after: { orgId: input.orgId, name: input.name } });
    return { id, key };
  }),

  revokeKey: actorProcedure.input(orgInput.extend({ id: z.string().length(26) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    const d = db();
    const k = (await d.select().from(s.orgApiKeys).where(and(eq(s.orgApiKeys.id, input.id), eq(s.orgApiKeys.orgId, input.orgId))).limit(1))[0];
    if (!k) throw notFound("API key");
    if (!k.revokedAt) await d.update(s.orgApiKeys).set({ revokedAt: new Date() }).where(eq(s.orgApiKeys.id, k.id));
    await audit(d, { actorUserId: ctx.actor.user.id, action: "org.api_key.revoke", entityType: "org_api_key", entityId: k.id, after: { orgId: input.orgId } });
    return { ok: true };
  }),

  createWebhook: actorProcedure.input(orgInput.extend({ url: z.string().trim().max(500), events: z.array(z.string().max(40)).min(1).max(10) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    await companyOrg(input.orgId);
    const events = [...new Set(input.events)];
    if (events.some((e) => !Object.prototype.hasOwnProperty.call(WEBHOOK_EVENTS, e))) throw badRequest("Unknown webhook event");
    const bad = await unsafeWebhookUrl(input.url);
    if (bad) throw badRequest(bad);
    const d = db();
    const n = await d.select({ id: s.orgWebhooks.id }).from(s.orgWebhooks).where(eq(s.orgWebhooks.orgId, input.orgId));
    if (n.length >= MAX_HOOKS) throw badRequest(`A company can have up to ${MAX_HOOKS} webhooks`);
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const id = newId();
    await d.insert(s.orgWebhooks).values({ id, orgId: input.orgId, url: input.url, secret, events, createdByUserId: ctx.actor.user.id });
    await audit(d, { actorUserId: ctx.actor.user.id, action: "org.webhook.create", entityType: "org_webhook", entityId: id, after: { orgId: input.orgId, url: input.url, events } });
    return { id, secret };
  }),

  setWebhook: actorProcedure.input(orgInput.extend({ id: z.string().length(26), status: z.enum(["active", "paused"]).optional(), events: z.array(z.string().max(40)).min(1).max(10).optional() })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    const d = db();
    const h = (await d.select().from(s.orgWebhooks).where(and(eq(s.orgWebhooks.id, input.id), eq(s.orgWebhooks.orgId, input.orgId))).limit(1))[0];
    if (!h) throw notFound("Webhook");
    if (input.events?.some((e) => !Object.prototype.hasOwnProperty.call(WEBHOOK_EVENTS, e))) throw badRequest("Unknown webhook event");
    await d.update(s.orgWebhooks).set({ ...(input.status ? { status: input.status, ...(input.status === "active" ? { failCount: 0 } : {}) } : {}), ...(input.events ? { events: [...new Set(input.events)] } : {}) }).where(eq(s.orgWebhooks.id, h.id));
    await audit(d, { actorUserId: ctx.actor.user.id, action: "org.webhook.update", entityType: "org_webhook", entityId: h.id, after: { orgId: input.orgId, status: input.status, events: input.events } });
    return { ok: true };
  }),

  /** Sends a "ping" event now and reports the answer. */
  testWebhook: actorProcedure.input(orgInput.extend({ id: z.string().length(26) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.manage");
    rateLimit(`whtest:${ctx.actor.user.id}`, 20, 3600_000);
    const d = db();
    const h = (await d.select().from(s.orgWebhooks).where(and(eq(s.orgWebhooks.id, input.id), eq(s.orgWebhooks.orgId, input.orgId))).limit(1))[0];
    if (!h) throw notFound("Webhook");
    const bad = await unsafeWebhookUrl(h.url);
    if (bad) throw badRequest(bad);
    let status = 0;
    try { status = await post(h, { event: "ping", organizationId: input.orgId, link: null, occurredAt: new Date().toISOString() }); } catch { status = 0; }
    await d.update(s.orgWebhooks).set({ lastStatus: status ? String(status) : "unreachable", lastAt: new Date() }).where(eq(s.orgWebhooks.id, h.id));
    return { ok: status >= 200 && status < 300, status };
  }),
});

/* ---------------------------------------------------- REST: /api/v1 */
const apiBuckets = new Map<string, { n: number; reset: number }>();

async function keyActor(req: Request) {
  const raw = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^lbk_[A-Za-z0-9_-]{20,}$/.test(raw)) return null;
  const d = db();
  const k = (await d.select().from(s.orgApiKeys).where(eq(s.orgApiKeys.keyHash, sha256(raw))).limit(1))[0];
  if (!k || k.revokedAt) return null;
  const user = (await d.select().from(s.users).where(eq(s.users.id, k.createdByUserId)).limit(1))[0];
  if (!user || user.status !== "active") return null;
  // the maker must still be able to manage this company
  const m = (await d.select().from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, k.orgId), eq(s.organizationMembers.userId, user.id))).limit(1))[0];
  if (!m || m.status !== "active" || !orgCan(m.orgRole, "org.manage")) return null;
  if (!k.lastUsedAt || Date.now() - new Date(k.lastUsedAt).getTime() > 60_000) await d.update(s.orgApiKeys).set({ lastUsedAt: new Date() }).where(eq(s.orgApiKeys.id, k.id));
  return { key: k, user };
}

export function registerCompanyApi(app: Express) {
  const handler = (run: (call: ReturnType<typeof import("../routers").appRouter.createCaller>, account: string, orgId: string, req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const who = await keyActor(req);
      if (!who) return res.status(401).json({ error: "A valid API key is required (Authorization: Bearer lbk_…)" });
      const now = Date.now();
      const b = apiBuckets.get(who.key.id);
      if (!b || b.reset < now) apiBuckets.set(who.key.id, { n: 1, reset: now + 60_000 });
      else if (++b.n > 120) { res.setHeader("Retry-After", "60"); return res.status(429).json({ error: "Too many requests: up to 120 a minute per key" }); }
      const { appRouter } = await import("../routers");
      const account = `company:${who.key.orgId}`;
      const call = appRouter.createCaller({ user: who.user, req: { headers: { "x-labbio-account": account } } as never, res: {} as never });
      const data = await run(call, account, who.key.orgId, req);
      return res.json({ data });
    } catch (e) {
      const code = (e as { code?: string }).code;
      const status = code === "NOT_FOUND" ? 404 : code === "FORBIDDEN" ? 403 : code === "BAD_REQUEST" ? 400 : 500;
      return res.status(status).json({ error: status === 500 ? "Server error" : (e as Error).message });
    }
  };
  const page = (req: Request) => ({ page: Math.max(1, Math.min(1000, Number(req.query.page) || 1)), pageSize: Math.max(1, Math.min(50, Number(req.query.pageSize) || 20)) });
  const status = (req: Request) => (typeof req.query.status === "string" && /^[a-z_]{2,30}$/.test(req.query.status) ? req.query.status : undefined);

  app.get("/api/v1/requests", handler((c, account, _o, req) => c.request.mine({ ...page(req), status: status(req), account })));
  app.get("/api/v1/requests/:id/offers", handler(async (c, _a, orgId, req) => {
    const id = String(req.params.id);
    const r = (await db().select({ buyerOrgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(eq(s.serviceRequests.id, id)).limit(1))[0];
    if (!r || r.buyerOrgId !== orgId) throw Object.assign(new Error("Request not found"), { code: "NOT_FOUND" });
    return c.quote.compare({ requestId: id });
  }));
  app.get("/api/v1/contracts", handler((c, account, _o, req) => c.contract.list({ ...page(req), status: status(req), account })));
  app.get("/api/v1/projects", handler((c, account, _o, req) => c.project.list({ ...page(req), status: status(req), side: "buyer", account })));
  app.get("/api/v1/invoices", handler((c, account, _o, req) => c.billing.list({ ...page(req), status: status(req), side: "buyer", account })));
}
