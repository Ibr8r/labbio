/**
 * Public status page («حالة المنصة», /status): whether the parts of LabiBid people rely on work right now.
 * Live checks only, nothing invented: the database answers; files have a store; the background queue (notices,
 * emails, reminders) is moving; sign-in by email or text has a sending service; maintenance mode is off.
 * No counts, names or internal addresses are shown; the result is cached for 30 seconds.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { publicProcedure, router } from "../_core/trpc";
import { s3Configured } from "../storageS3";
import { localConfigured } from "../storageLocal";
import { db } from "./core";
import { emailSendingConfigured } from "./email/send";
import { smsSendingConfigured } from "./sms/send";
import { readOnlyState } from "./readOnly";

export type ComponentState = "operational" | "degraded" | "down" | "not_configured";
export type StatusComponent = { key: string; state: ComponentState };

let cache: { at: number; value: Awaited<ReturnType<typeof computeStatus>> } | null = null;
export function resetStatusCache() { cache = null; }

async function timed<T>(fn: () => Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([fn(), new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

export async function computeStatus(now = Date.now()) {
  const components: StatusComponent[] = [];
  // database
  let dbOk = true;
  const t0 = Date.now();
  try { await timed(() => db().execute(sql`SELECT 1`)); } catch { dbOk = false; }
  const dbMs = Date.now() - t0;
  components.push({ key: "database", state: !dbOk ? "down" : dbMs > 1500 ? "degraded" : "operational" });
  // files
  components.push({ key: "files", state: s3Configured() || localConfigured() ? "operational" : "not_configured" });
  // background queue: failures in the last hour, or work waiting longer than 15 minutes
  let queue: ComponentState = "operational";
  if (dbOk) {
    try {
      const d = db();
      const [stuck, failed] = await Promise.all([
        d.select({ n: sql<number>`COUNT(*)` }).from(s.outboxEvents).where(and(eq(s.outboxEvents.status, "pending"), lt(s.outboxEvents.availableAt, new Date(now - 15 * 60_000)))),
        // a company's own webhook address failing is not a LabiBid problem
        d.select({ n: sql<number>`COUNT(*)` }).from(s.outboxEvents).where(and(eq(s.outboxEvents.status, "failed"), sql`${s.outboxEvents.type} <> 'webhook.delivery'`, sql`COALESCE(${s.outboxEvents.processedAt}, ${s.outboxEvents.createdAt}) > ${new Date(now - 3600_000)}`)),
      ]);
      const stuckN = Number(stuck[0]?.n ?? 0), failedN = Number(failed[0]?.n ?? 0);
      queue = stuckN > 50 ? "down" : stuckN > 0 || failedN > 5 ? "degraded" : "operational";
    } catch { queue = "degraded"; }
  } else queue = "down";
  components.push({ key: "notifications", state: queue });
  // sign-in codes and alerts by email or text
  const email = emailSendingConfigured(), sms = smsSendingConfigured();
  components.push({ key: "signin", state: email || sms ? "operational" : "not_configured" });
  // maintenance mode
  const ro = await readOnlyState().catch(() => null);
  components.push({ key: "changes", state: ro?.enabled ? "degraded" : "operational" });
  const worst: ComponentState = components.some((c) => c.state === "down") ? "down" : components.some((c) => c.state === "degraded") ? "degraded" : "operational";
  return {
    overall: worst,
    components,
    maintenance: ro?.enabled ? { messageAr: ro.messageAr, messageEn: ro.messageEn, since: ro.since } : null,
    checkedAt: new Date(now).toISOString(),
  };
}

export const statusRouter = router({
  get: publicProcedure.query(async () => {
    if (cache && Date.now() - cache.at < 30_000) return cache.value;
    const value = await computeStatus();
    cache = { at: Date.now(), value };
    return value;
  }),
});
