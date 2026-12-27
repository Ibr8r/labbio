/** R5 (A4): the audit log writer, moved out of core.ts (core.ts re-exports it, so every import keeps working). */
import * as s from "../../drizzle/schema";
import { newId } from "../domain/ids";
import type { Actor, DbOrTx } from "./core";

/* --------------------------------------------------------------- audit */
export type AuditInput = {
  actorUserId?: number | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
  requestId?: string | null;
  ip?: string | null;
};

const AUDIT_DROP_KEYS = new Set(["privateAddress", "contactPhone", "contactEmail", "contactName", "storageKey", "openId", "inviteTokenHash", "email", "phone", "displayName", "legalName", "taxRegNo"]);

export function scrubAudit(v: unknown, depth = 0): unknown {
  if (depth > 5 || v === null || v === undefined) return v ?? null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubAudit(x, depth + 1));
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = AUDIT_DROP_KEYS.has(k) ? "[redacted]" : scrubAudit(val, depth + 1);
    return out;
  }
  return v;
}

/** audit_logs.actorRole is varchar(40): users with several roles (e.g. buyer + company + supplier) must still fit. */
export function fitRoles(label: string | null | undefined): string | null {
  if (!label) return null;
  if (label.length <= 40) return label;
  const parts = label.split(",");
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const rest = `+${parts.length - i}`;
    const next = out ? `${out},${parts[i]}` : parts[i];
    if (next.length + (i < parts.length - 1 ? rest.length + 1 : 0) > 40) return `${out || parts[i].slice(0, 36)},${rest}`.slice(0, 40);
    out = next;
  }
  return out.slice(0, 40);
}

export async function audit(tx: DbOrTx, a: AuditInput) {
  await tx.insert(s.auditLogs).values({
    id: newId(),
    actorUserId: a.actorUserId ?? null,
    actorRole: fitRoles(a.actorRole),
    action: a.action,
    entityType: a.entityType,
    entityId: a.entityId ?? null,
    reason: a.reason?.slice(0, 500) ?? null,
    before: a.before === undefined ? null : JSON.stringify(scrubAudit(a.before)),
    after: a.after === undefined ? null : JSON.stringify(scrubAudit(a.after)),
    requestId: a.requestId ?? null,
    ip: a.ip ?? null,
  } as typeof s.auditLogs.$inferInsert);
}

export function actorLabel(actor: Actor | null): string {
  if (!actor) return "system";
  if (actor.platformAdmin) return "super_admin";
  return actor.roles.map((r) => r.role).join(",") || "user";
}
