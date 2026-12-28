/**
 * Error monitoring: errors users ran into, grouped by fingerprint in error_events, an admin list,
 * and one staff alert per new (or returning) error. Uses the platform's own database and notifications;
 * no outside service is needed or called.
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { publicProcedure, router } from "../_core/trpc";
import { db, newId, notify, rateLimit, staffProcedure, staffUserIds, audit, actorLabel } from "./core";

export type ErrorReport = {
  source: "server" | "client";
  kind: string;
  message: string;
  stack?: string | null;
  path?: string | null;
  procedure?: string | null;
  code?: string | null;
  userAgent?: string | null;
  userId?: number | null;
};

/** Emails, phone numbers and long ids out of the text before it is stored. */
export function scrub(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\+?\d[\d\s-]{6,}\d/g, "<number>")
    .replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, "<id>");
}

/**
 * A browser still running the previous version asked for a page part that the new deploy replaced. The page
 * already reloads itself once (client/src/lib/errorReporter.ts), so all of these are one row, not one per file.
 */
export function isStaleVersionError(message: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading chunk [\w-]+ failed|ENOENT[^\n]*[\\/]assets[\\/]/i.test(message);
}

/** Same error → same fingerprint: numbers, ids and quoted values are ignored, plus the first stack frame. */
export function fingerprintOf(r: Pick<ErrorReport, "source" | "kind" | "message" | "stack" | "procedure">): string {
  if (isStaleVersionError(r.message)) return createHash("sha256").update([r.source, "stale-version"].join("|")).digest("hex");
  const msg = scrub(r.message)
    .replace(/"[^"]*"|«[^»]*»/g, "<q>")
    .replace(/\d+/g, "#")
    .slice(0, 300);
  const frame = (r.stack ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("at ") || /@/.test(l)) ?? "";
  const place = frame.replace(/\?[^:)]*/g, "").replace(/:\d+:\d+\)?$/, "").replace(/-[A-Za-z0-9_]{8}\.js/, ".js");
  return createHash("sha256").update([r.source, r.kind, r.procedure ?? "", msg, place].join("|")).digest("hex");
}

const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null);
const RELEASE = (process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT ?? "").slice(0, 12) || null;

/** Alerts sent in the current hour, so a burst of new errors does not flood staff. */
let alertWindow = { start: 0, sent: 0 };
const MAX_ALERTS_PER_HOUR = 10;

/**
 * Stores one occurrence. Never throws: monitoring must not break the request that failed.
 * Returns whether the error is new (or came back after being resolved), which is when staff are alerted.
 */
export async function recordError(r: ErrorReport): Promise<{ id: string; isNew: boolean } | null> {
  try {
    if (process.env.NODE_ENV === "test" && process.env.MONITOR_IN_TESTS !== "1") return null;
    const d = db();
    const fingerprint = fingerprintOf(r);
    const row = {
      id: newId(),
      fingerprint,
      source: r.source,
      kind: clip(r.kind, 30) ?? "unknown",
      message: clip(scrub(r.message || "(no message)"), 1000)!,
      stack: clip(r.stack ? scrub(r.stack) : null, 8000),
      path: clip(r.path ? scrub(r.path) : null, 300),
      procedure: clip(r.procedure, 120),
      code: clip(r.code, 60),
      userAgent: clip(r.userAgent, 300),
      release: RELEASE,
      lastUserId: r.userId ?? null,
    };
    const before = (await d.select({ id: s.errorEvents.id, status: s.errorEvents.status }).from(s.errorEvents).where(eq(s.errorEvents.fingerprint, fingerprint)).limit(1))[0];
    await d
      .insert(s.errorEvents)
      .values(row)
      .onDuplicateKeyUpdate({
        set: {
          count: sql`${s.errorEvents.count} + 1`,
          lastSeenAt: sql`CURRENT_TIMESTAMP`,
          lastUserId: sql`COALESCE(VALUES(${s.errorEvents.lastUserId}), ${s.errorEvents.lastUserId})`,
          release: sql`COALESCE(VALUES(${s.errorEvents.release}), ${s.errorEvents.release})`,
          // a resolved error that happens again is open again; an ignored one stays ignored
          status: sql`IF(${s.errorEvents.status} = 'resolved', 'open', ${s.errorEvents.status})`,
          resolvedAt: sql`IF(${s.errorEvents.status} = 'resolved', NULL, ${s.errorEvents.resolvedAt})`,
          resolvedBy: sql`IF(${s.errorEvents.status} = 'resolved', NULL, ${s.errorEvents.resolvedBy})`,
        },
      });
    const id = before?.id ?? row.id;
    const isNew = !before || before.status === "resolved";
    if (isNew) await alertStaff(id, row.message, r.source, !before ? "new" : "back");
    return { id, isNew };
  } catch (e) {
    console.error("[monitor] could not record error", e instanceof Error ? e.message : e);
    return null;
  }
}

async function alertStaff(id: string, message: string, source: "server" | "client", why: "new" | "back") {
  const now = Date.now();
  if (now - alertWindow.start > 3_600_000) alertWindow = { start: now, sent: 0 };
  if (alertWindow.sent >= MAX_ALERTS_PER_HOUR) return;
  alertWindow.sent++;
  const d = db();
  const staff = await staffUserIds(d, ["supervisor", "super_admin"]);
  const where = source === "server" ? { ar: "الخادم", en: "server" } : { ar: "المتصفح", en: "browser" };
  await notify(d, staff, {
    type: "error.new",
    titleAr: why === "new" ? `خطأ جديد عند المستخدمين (${where.ar})` : `عاد خطأ تم حله (${where.ar})`,
    titleEn: why === "new" ? `New error users hit (${where.en})` : `A resolved error is back (${where.en})`,
    bodyAr: message.slice(0, 280),
    bodyEn: message.slice(0, 280),
    link: `/admin/errors?id=${id}`,
    priority: "high",
    dedupeKey: `error:${id}:${why}:${Math.floor(now / 3_600_000)}`,
  });
}

/* ------------------------------------------------------------------ API */

const clientReport = z.object({
  kind: z.enum(["render", "script", "promise", "chunk"]),
  message: z.string().max(2000),
  stack: z.string().max(10_000).optional(),
  path: z.string().max(500).optional(),
});

/** Noise that is not ours: browser extensions, cross-origin scripts, benign browser warnings. */
export function ignoredClientError(message: string, stack?: string): boolean {
  if (/^Script error\.?$/i.test(message.trim())) return true;
  if (/ResizeObserver loop/i.test(message)) return true;
  if (/(chrome|moz|safari(-web)?)-extension:\/\//.test(`${message}\n${stack ?? ""}`)) return true;
  if (/^AbortError|The user aborted a request|signal is aborted/i.test(message)) return true;
  return false;
}

export const monitorRouter = router({
  /** The browser reports a page crash or script error. Anyone can report; limited per address. */
  report: publicProcedure.input(clientReport).mutation(async ({ ctx, input }) => {
    const ip = String(ctx.req?.ip ?? ctx.req?.socket?.remoteAddress ?? "unknown");
    rateLimit(`monitor:${ip}`, 30, 10 * 60_000);
    if (ignoredClientError(input.message, input.stack)) return { stored: false };
    const ua = String(ctx.req?.headers?.["user-agent"] ?? "");
    const res = await recordError({ source: "client", kind: input.kind, message: input.message, stack: input.stack, path: input.path, userAgent: ua, userId: ctx.user?.id ?? null });
    return { stored: Boolean(res) };
  }),

  list: staffProcedure("audit.view")
    .input(z.object({ status: z.enum(["open", "resolved", "ignored", "all"]).default("open"), source: z.enum(["server", "client", "all"]).default("all"), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(25) }))
    .query(async ({ input }) => {
      const d = db();
      const conds = [];
      if (input.status !== "all") conds.push(eq(s.errorEvents.status, input.status));
      if (input.source !== "all") conds.push(eq(s.errorEvents.source, input.source));
      const where = conds.length ? and(...conds) : undefined;
      const items = await d
        .select({ id: s.errorEvents.id, source: s.errorEvents.source, kind: s.errorEvents.kind, message: s.errorEvents.message, path: s.errorEvents.path, procedure: s.errorEvents.procedure, code: s.errorEvents.code, count: s.errorEvents.count, status: s.errorEvents.status, firstSeenAt: s.errorEvents.firstSeenAt, lastSeenAt: s.errorEvents.lastSeenAt, release: s.errorEvents.release })
        .from(s.errorEvents)
        .where(where)
        .orderBy(desc(s.errorEvents.lastSeenAt))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize);
      const total = Number((await d.select({ n: sql<number>`COUNT(*)` }).from(s.errorEvents).where(where))[0]?.n ?? 0);
      const openRows = await d.select({ message: s.errorEvents.message }).from(s.errorEvents).where(eq(s.errorEvents.status, "open"));
      return { items: items.map((r) => ({ ...r, staleVersion: isStaleVersionError(r.message) })), total, open: openRows.length, staleOpen: openRows.filter((r) => isStaleVersionError(r.message)).length };
    }),

  get: staffProcedure("audit.view")
    .input(z.object({ id: z.string().max(26) }))
    .query(async ({ input }) => {
      const row = (await db().select().from(s.errorEvents).where(eq(s.errorEvents.id, input.id)).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Error not found" });
      return row;
    }),

  setStatus: staffProcedure("audit.view")
    .input(z.object({ id: z.string().max(26), status: z.enum(["open", "resolved", "ignored"]) }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const row = (await d.select({ status: s.errorEvents.status }).from(s.errorEvents).where(eq(s.errorEvents.id, input.id)).limit(1))[0];
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Error not found" });
      const done = input.status !== "open";
      await d.update(s.errorEvents).set({ status: input.status, resolvedAt: done ? new Date() : null, resolvedBy: done ? ctx.actor.user.id : null }).where(eq(s.errorEvents.id, input.id));
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `error.${input.status}`, entityType: "error_event", entityId: input.id, before: { status: row.status }, after: { status: input.status } });
      return { ok: true };
    }),

  /**
   * Several errors at once: the chosen rows, or every open "old version after a deploy" row
   * (rows stay stored with their counts; only the status changes, and one that happens again opens again).
   */
  setStatusMany: staffProcedure("audit.view")
    .input(z.object({ ids: z.array(z.string().max(26)).max(200).optional(), staleVersion: z.boolean().optional(), status: z.enum(["resolved", "ignored"]) }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      let ids = input.ids ?? [];
      if (input.staleVersion) {
        const open = await d.select({ id: s.errorEvents.id, message: s.errorEvents.message }).from(s.errorEvents).where(eq(s.errorEvents.status, "open"));
        ids = [...new Set([...ids, ...open.filter((r) => isStaleVersionError(r.message)).map((r) => r.id)])];
      }
      if (!ids.length) return { changed: 0 };
      await d.update(s.errorEvents).set({ status: input.status, resolvedAt: new Date(), resolvedBy: ctx.actor.user.id }).where(inArray(s.errorEvents.id, ids));
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `error.${input.status}`, entityType: "error_event", entityId: null, after: { status: input.status, count: ids.length, staleVersion: !!input.staleVersion } });
      return { changed: ids.length };
    }),
});

/** A file, report or PDF route failed unexpectedly (it already answered 500). */
export function routeError(req: { originalUrl?: string; path?: string; headers?: Record<string, unknown>; user?: { id?: number } | null } | undefined, e: unknown, where: string): Promise<unknown> {
  const err = e instanceof Error ? e : new Error(String(e));
  return recordError({ source: "server", kind: "route", message: `${where}: ${err.message}`, stack: err.stack, path: (req?.originalUrl ?? req?.path ?? "").split("?")[0], userAgent: String(req?.headers?.["user-agent"] ?? "") || null });
}

/** A tRPC call failed with an unexpected (500) error. Expected errors (bad input, no permission…) are not stored. */
export function trpcError(opts: { error: TRPCError; path?: string; type?: string; ctx?: { user?: { id: number } | null; req?: { headers?: Record<string, unknown> } } }): void {
  if (opts.error.code !== "INTERNAL_SERVER_ERROR") return;
  const cause = opts.error.cause instanceof Error ? opts.error.cause : opts.error;
  void recordError({
    source: "server",
    kind: "trpc",
    message: cause.message || opts.error.message,
    stack: cause.stack,
    procedure: opts.path ?? null,
    code: opts.error.code,
    userAgent: String(opts.ctx?.req?.headers?.["user-agent"] ?? "") || null,
    userId: opts.ctx?.user?.id ?? null,
  });
}
