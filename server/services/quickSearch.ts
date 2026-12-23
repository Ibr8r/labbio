/**
 * Quick search (Ctrl+K): a record number or a few words, across the records of the account in use only —
 * requests, offers, projects, contracts and invoices. Each list keeps its own access rule (the account's side,
 * and invoice.view for a company's invoices), so the search never shows what that list would not.
 */
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { orgCan } from "../domain/permissions";
import type { OrgRole } from "../domain/constants";
import { accountInput, buyerSideFilter, parseAccount, partyFilter, providerSideFilter } from "./accountScope";
import { actorProcedure, db, searchPattern } from "./core";
import { router } from "../_core/trpc";

export type QuickHit = { kind: "request" | "quote" | "project" | "contract" | "invoice"; id: string; ref: string | null; title: string; status: string; requestId?: string | null };

const PER_KIND = 5;

export const quickSearchRouter = router({
  quick: actorProcedure.input(z.object({ q: z.string().trim().min(2).max(80), account: accountInput })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const scope = parseAccount(a, input.account ?? "buyer")!;
    const pat = searchPattern(input.q);
    const hit = (...cols: unknown[]): SQL => sql`(${sql.join(cols.map((c) => sql`${c} REGEXP ${pat}`), sql` OR `)})`;
    const out: QuickHit[] = [];

    // requests: the buyer side of the account (personal or that company)
    const buyerSide = buyerSideFilter(a, scope, s.serviceRequests);
    if (buyerSide) {
      const rows = await d.select({ id: s.serviceRequests.id, ref: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status })
        .from(s.serviceRequests).where(and(buyerSide, hit(s.serviceRequests.searchText, s.serviceRequests.requestNo, s.serviceRequests.internalRef)))
        .orderBy(desc(s.serviceRequests.updatedAt)).limit(PER_KIND);
      out.push(...rows.map((r) => ({ kind: "request" as const, ...r })));
    }
    // offers: the provider side (the service profile or that merchant)
    const providerSide = providerSideFilter(a, scope, s.quotations);
    if (providerSide) {
      const rows = await d.select({ id: s.quotations.id, ref: s.quotations.quoteNo, title: s.serviceRequests.title, status: s.quotations.status, requestId: s.quotations.requestId, requestNo: s.serviceRequests.requestNo })
        .from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
        .where(and(providerSide, sql`${s.quotations.status} <> 'draft'`, hit(s.quotations.quoteNo, s.serviceRequests.requestNo, s.serviceRequests.title)))
        .orderBy(desc(s.quotations.updatedAt)).limit(PER_KIND);
      out.push(...rows.map(({ requestNo, ...r }) => ({ kind: "quote" as const, ...r, ref: r.ref ?? requestNo })));
    }
    // projects and contracts: either side of the account
    const projects = await d.select({ id: s.projects.id, ref: s.projects.projectNo, title: s.projects.title, status: s.projects.status })
      .from(s.projects).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.projects.requestId))
      .where(and(partyFilter(a, scope, s.projects), hit(s.projects.projectNo, s.projects.title, s.serviceRequests.requestNo)))
      .orderBy(desc(s.projects.updatedAt)).limit(PER_KIND);
    out.push(...projects.map((r) => ({ kind: "project" as const, ...r })));
    const contracts = await d.select({ id: s.contracts.id, ref: s.contracts.contractNo, title: s.serviceRequests.title, status: s.contracts.status })
      .from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId))
      .where(and(partyFilter(a, scope, s.contracts), hit(s.contracts.contractNo, s.serviceRequests.requestNo, s.serviceRequests.title)))
      .orderBy(desc(s.contracts.updatedAt)).limit(PER_KIND);
    out.push(...contracts.map((r) => ({ kind: "contract" as const, ...r })));
    // invoices: a company's invoices only for roles that may view them, as on the invoices page
    const companyBlocked = scope.kind === "company" && !a.memberships.some((m) => m.orgId === scope.orgId && orgCan(m.role as OrgRole, "invoice.view"));
    if (!companyBlocked) {
      const invoices = await d.select({ id: s.invoices.id, ref: s.invoices.invoiceNo, title: s.serviceRequests.title, status: s.invoices.status })
        .from(s.invoices).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.invoices.requestId))
        .where(and(partyFilter(a, scope, s.invoices), hit(s.invoices.invoiceNo, s.serviceRequests.requestNo, s.serviceRequests.title)))
        .orderBy(desc(s.invoices.updatedAt)).limit(PER_KIND);
      out.push(...invoices.map((r) => ({ kind: "invoice" as const, ...r })));
    }
    return { items: out };
  }),
});
