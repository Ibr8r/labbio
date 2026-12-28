/**
 * MWV-1: inventory of the system, read from the code itself (not from the screens):
 *   - every state machine: its states, the allowed moves (and by whom) and every move it forbids;
 *   - every status / type enum the database stores, and where a stored state has no machine (or the reverse);
 *   - every API procedure with its kind (query/mutation), its gate (public / signed in / staff) and whether it takes an id;
 *   - request types, competition modes, account and company roles.
 *   pnpm exec tsx scripts/mwv/inventory.ts            writes docs/review/mwv/inventory.json
 *   pnpm exec tsx scripts/mwv/inventory.ts --check    exit 1 if the file is behind the code (CI)
 * Reads code only: no database, no network.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";
import * as M from "../../server/domain/statemachine";
import { COMPETITION_MODES, ORG_ROLES, APP_ROLES, REQUEST_TYPES } from "../../server/domain/constants";
import { CHOOSABLE_REQUEST_TYPES, LEGACY_REQUEST_TYPES } from "../../shared/requestTypes";
import { appRouter } from "../../server/routers";
import { adminProcedure, protectedProcedure, publicProcedure } from "../../server/_core/trpc";

export const OUT = "docs/review/mwv/inventory.json";

/** which table column each machine guards (statemachine.ts names the machine, the schema names the column) */
export const SM_TABLE: Record<string, string> = {
  REQUEST_SM: "service_requests", QUOTE_SM: "quotations", AUCTION_QUOTE_SM: "quotations", PROJECT_SM: "projects", CONTRACT_SM: "contracts",
  INVOICE_SM: "invoices", PAYMENT_SM: "payments", CHANGE_ORDER_SM: "change_orders", DISPUTE_SM: "disputes", WARRANTY_CLAIM_SM: "warranty_claims",
  MILESTONE_SM: "milestones", DELIVERY_RECEIPT_SM: "delivery_receipts", REFUND_SM: "refunds", SUPPLIER_RETURN_SM: "supplier_returns",
  MAINTENANCE_PLAN_SM: "maintenance_plans", MAINTENANCE_VISIT_SM: "maintenance_visits", PAYMENT_STAGE_SM: "payment_stages",
  BID_SM: "bids", AUCTION_WITHDRAWAL_SM: "auction_withdrawals", APPROVAL_REQUEST_SM: "approval_requests",
};

type Mw = unknown;
function gateOf(mws: Mw[]): "public" | "signed_in" | "staff" {
  const pub = (publicProcedure as unknown as { _def: { middlewares: Mw[] } })._def.middlewares.length;
  const adminMw = (adminProcedure as unknown as { _def: { middlewares: Mw[] } })._def.middlewares[pub];
  const userMw = (protectedProcedure as unknown as { _def: { middlewares: Mw[] } })._def.middlewares[pub];
  // staffProcedure(cap) builds its check per procedure, so it is known by what it calls (services/core.ts requireStaff)
  if (mws.includes(adminMw) || mws.some((m) => typeof m === "function" && /requireStaff\(/.test(String(m)))) return "staff";
  if (mws.includes(userMw)) return "signed_in";
  return "public";
}
/** the input's top-level keys (zod objects), to know which procedures take an id */
function inputKeys(inputs: unknown[]): string[] {
  const keys = new Set<string>();
  for (const z of inputs) {
    let t = z as { _def?: { typeName?: string; schema?: unknown; innerType?: unknown; shape?: () => Record<string, unknown> }; shape?: Record<string, unknown> };
    for (let i = 0; i < 5 && t?._def && !t.shape; i++) t = (t._def.schema ?? t._def.innerType ?? t) as typeof t;
    const shape = t?.shape ?? (typeof t?._def?.shape === "function" ? t._def.shape() : undefined);
    if (shape) for (const k of Object.keys(shape)) keys.add(k);
  }
  return [...keys].sort();
}

export function buildInventory() {
  const machines = Object.entries(M).filter(([n, v]) => n.endsWith("_SM") && v && typeof v === "object") as Array<[string, M.SM<string>]>;
  const sm = machines.map(([name, m]) => {
    const states = Object.keys(m);
    const allowed: Array<{ from: string; to: string; by: string[] }> = [];
    const forbidden: Array<{ from: string; to: string }> = [];
    for (const from of states) for (const to of states) {
      if (from === to) continue;
      if (m[from].to.includes(to)) allowed.push({ from, to, by: [...M.actorsFor(m, from, to)] });
      else forbidden.push({ from, to });
    }
    const terminal = states.filter((x) => m[x].to.length === 0);
    return { name, table: SM_TABLE[name] ?? null, states, terminal, allowed, forbidden };
  });

  // stored enums: status / type / kind / mode / role columns
  const enums: Array<{ table: string; column: string; values: string[] }> = [];
  for (const v of Object.values(schema)) {
    if (!(v instanceof MySqlTable)) continue;
    const cfg = getTableConfig(v);
    for (const c of cfg.columns) {
      const values = (c as unknown as { enumValues?: string[] }).enumValues;
      if (values?.length && /^(status|requestType|competitionMode|type|kind|mode|role|pricingModel|visibility|orgRole)$/.test(c.name)) enums.push({ table: cfg.name, column: c.name, values: [...values] });
    }
  }
  const statusEnums = enums.filter((e) => e.column === "status");
  const guarded = new Set(sm.map((x) => x.table).filter(Boolean));
  const smVsDb = sm.filter((x) => x.table).map((x) => {
    const col = statusEnums.find((e) => e.table === x.table);
    return { sm: x.name, table: x.table, dbOnly: col ? col.values.filter((v) => !x.states.includes(v)) : null, smOnly: col ? x.states.filter((v) => !col.values.includes(v)) : null };
  });
  const unguardedStatusTables = statusEnums.filter((e) => !guarded.has(e.table)).map((e) => ({ table: e.table, values: e.values }));

  // API procedures
  const procs = Object.entries((appRouter as unknown as { _def: { procedures: Record<string, { _def: { type: string; middlewares: Mw[]; inputs: unknown[] } }> } })._def.procedures)
    .map(([path, p]) => {
      const keys = inputKeys(p._def.inputs ?? []);
      return { path, type: p._def.type, gate: gateOf(p._def.middlewares), idKeys: keys.filter((k) => /(^id$|Id$|Ids$)/.test(k)) };
    })
    .sort((a, b) => a.path.localeCompare(b.path));

  return {
    requestTypes: { all: [...REQUEST_TYPES], choosable: [...CHOOSABLE_REQUEST_TYPES], legacy: [...LEGACY_REQUEST_TYPES] },
    competitionModes: [...COMPETITION_MODES],
    roles: { app: [...APP_ROLES], org: [...ORG_ROLES], actors: ["buyer", "provider", "admin", "system"] },
    stateMachines: sm,
    smVsDb,
    unguardedStatusTables,
    enums,
    procedures: procs,
    totals: {
      machines: sm.length, states: sm.reduce((n, x) => n + x.states.length, 0), allowedMoves: sm.reduce((n, x) => n + x.allowed.length, 0),
      forbiddenMoves: sm.reduce((n, x) => n + x.forbidden.length, 0), procedures: procs.length, mutations: procs.filter((p) => p.type === "mutation").length,
      idTaking: procs.filter((p) => p.idKeys.length).length, publicMutations: procs.filter((p) => p.type === "mutation" && p.gate === "public").length,
    },
  };
}

if (process.argv[1]?.endsWith("inventory.ts")) {
  const next = JSON.stringify(buildInventory(), null, 1) + "\n";
  if (process.argv.includes("--check")) {
    let cur = ""; try { cur = readFileSync(OUT, "utf8"); } catch { /* missing */ }
    if (cur !== next) { console.error(`${OUT} is behind the code: run pnpm exec tsx scripts/mwv/inventory.ts`); process.exit(1); }
    console.log("inventory up to date"); process.exit(0);
  }
  writeFileSync(OUT, next);
  console.log(JSON.stringify(JSON.parse(next).totals));
  process.exit(0);
}
