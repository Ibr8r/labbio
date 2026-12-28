/**
 * R2: one way to change the state of a contract, invoice, payment, change order, dispute or warranty claim.
 * - the move must be allowed by the document's state machine (domain/statemachine.ts) for that side;
 * - the row changes only if it is still in the state it was read in, so a concurrent or repeated request fails
 *   with CONFLICT instead of overwriting (no double execution, no approve-then-reject flip);
 * - every change of state is written to the audit log (`<entity>.status`, before/after).
 * Callers lock the row (SELECT … FOR UPDATE) when the decision depends on other rows too.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { requestSettledStatus } from "../domain/requestSettle";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import { assertTransition, canTransition, REQUEST_SM, TransitionError, type Actor, type RequestStatus, type SM } from "../domain/statemachine";
import * as s from "../../drizzle/schema";
import { audit, type DbOrTx } from "./core";

type StatusTable = { id: MySqlColumn; status: MySqlColumn };

export const STATUS_CONFLICT = "This record was changed by another action; reload and try again";

export async function moveStatus<S extends string>(tx: DbOrTx, o: {
  sm: SM<S>;
  table: StatusTable;
  entityType: string;
  id: string;
  from: S;
  to: S;
  by: Actor;
  set?: Record<string, unknown>;
  actorUserId?: number | null;
  requestId?: string | null;
  reason?: string | null;
  /** the audit log's role label when it says more than the side (e.g. a company role) */
  auditRole?: string;
}) {
  if (o.from !== o.to) {
    try { assertTransition(o.sm, o.from, o.to, o.by); } catch (e) {
      if (e instanceof TransitionError) throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
      throw e;
    }
  }
  const res = await (tx as unknown as { update: (t: unknown) => { set: (v: unknown) => { where: (w: unknown) => Promise<unknown> } } })
    .update(o.table).set({ ...(o.set ?? {}), status: o.to }).where(and(eq(o.table.id, o.id), eq(o.table.status, o.from)));
  // mysql2 reports matched rows (FOUND_ROWS): 0 means the row left the expected state meanwhile
  const header = (Array.isArray(res) ? res[0] : res) as { affectedRows?: number } | undefined;
  if (header && typeof header.affectedRows === "number" && header.affectedRows === 0) throw new TRPCError({ code: "CONFLICT", message: STATUS_CONFLICT });
  if (o.from !== o.to) {
    await audit(tx, { actorUserId: o.actorUserId ?? null, actorRole: o.auditRole ?? o.by, action: `${o.entityType}.status`, entityType: o.entityType, entityId: o.id, requestId: o.requestId ?? null, reason: o.reason ?? null, before: { status: o.from }, after: { status: o.to } });
  }
}

/**
 * R5: the same rule for a move that follows another document's change and touches every row of a kind at once
 * (e.g. all completed milestones of a project become accepted with its delivery). The move must be allowed by the
 * machine; only rows still in `from` change, so a repeat changes nothing. The audit entry is the parent's.
 */
export async function moveAll<S extends string>(tx: DbOrTx, o: { sm: SM<S>; table: StatusTable; where: SQL | undefined; from: S; to: S; by: Actor; set?: Record<string, unknown> }) {
  try { assertTransition(o.sm, o.from, o.to, o.by); } catch (e) {
    if (e instanceof TransitionError) throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
    throw e;
  }
  const res = await (tx as unknown as { update: (t: unknown) => { set: (v: unknown) => { where: (w: unknown) => Promise<unknown> } } })
    .update(o.table).set({ ...(o.set ?? {}), status: o.to }).where(and(o.where, eq(o.table.status, o.from)));
  const header = (Array.isArray(res) ? res[0] : res) as { affectedRows?: number } | undefined;
  return header?.affectedRows ?? 0;
}

/**
 * R5: a request follows its awards, projects and disputes. The move goes through REQUEST_SM as "system" (checked,
 * only from the state read, logged). A move the machine does not list keeps the old behaviour, so nothing that worked
 * stops working, but it is logged as `service_request.status_unlisted` for the final review.
 */
export async function followRequest(tx: DbOrTx, r: { id: string; status: string }, to: RequestStatus, actorUserId: number | null, set?: Record<string, unknown>) {
  if (r.status === to) {
    if (set) await tx.update(s.serviceRequests).set(set as never).where(eq(s.serviceRequests.id, r.id));
    return;
  }
  if (canTransition(REQUEST_SM, r.status as RequestStatus, to, "system")) {
    await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: r.status as RequestStatus, to, by: "system", actorUserId, requestId: r.id, set });
    return;
  }
  await tx.update(s.serviceRequests).set({ ...(set ?? {}), status: to } as never).where(and(eq(s.serviceRequests.id, r.id), eq(s.serviceRequests.status, r.status as RequestStatus)));
  await audit(tx, { actorUserId, actorRole: "system", action: "service_request.status_unlisted", entityType: "service_request", entityId: r.id, requestId: r.id, before: { status: r.status }, after: { status: to } });
}

/**
 * WF-N6: the single writer of a request's status after an award. Every event on a part (award, start, dispute and its
 * outcome, delivery accepted, award cancelled) calls this instead of writing the request itself. It reads the lines,
 * the live awards and their parts under the request lock, applies `requestSettledStatus`, and moves the request
 * through REQUEST_SM as "system" (checked and logged). It never writes `published` and never clears an ended line.
 */
export async function settleRequestStatus(tx: DbOrTx, requestId: string, actorUserId: number | null, o: { by?: Actor; set?: Record<string, unknown> } = {}) {
  const rows = (await (tx as unknown as { execute: (q: SQL) => Promise<unknown> }).execute(sql`SELECT id, status, allowPartialAward FROM service_requests WHERE id = ${requestId} FOR UPDATE`)) as unknown as [Array<{ id: string; status: string; allowPartialAward: number | boolean }>];
  const r = rows[0]?.[0];
  if (!r) return null;
  const items = await tx.select({ quantity: s.requestItems.quantity, awardedQuantity: s.requestItems.awardedQuantity, isMandatory: s.requestItems.isMandatory, closedAt: s.requestItems.closedWithoutAwardAt }).from(s.requestItems).where(eq(s.requestItems.requestId, requestId));
  const awards = await tx.select({ id: s.awards.id }).from(s.awards).where(and(eq(s.awards.requestId, requestId), eq(s.awards.status, "active")));
  const parts = awards.length ? await tx.select({ status: s.projects.status }).from(s.projects).where(and(eq(s.projects.requestId, requestId), inArray(s.projects.awardId, awards.map((x) => x.id)))) : [];
  const to = requestSettledStatus({
    status: r.status, allowPartialAward: Boolean(r.allowPartialAward), liveAwards: awards.length,
    items: items.map((x) => ({ quantity: x.quantity, awardedQuantity: x.awardedQuantity, isMandatory: x.isMandatory, closedWithoutAward: x.closedAt != null })),
    parts: parts.map((p) => p.status),
  });
  if (!to) return r.status;
  if (o.by && to !== r.status) {
    await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: r.status as RequestStatus, to, by: o.by, actorUserId, requestId: r.id, set: o.set });
  } else {
    await followRequest(tx, r, to, actorUserId, o.set);
  }
  return to;
}
