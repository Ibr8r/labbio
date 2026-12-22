/**
 * Reference numbers for the records people and staff talk about: a person's account, each company / provider
 * company / merchant, each provider profile, each auction and each tender. Requests, offers, awards, contracts,
 * projects, invoices, payments, disputes, tickets and returns already carry their own numbers at creation.
 *
 * Numbers are given right after a record is created and, for anything created another way (older rows, sign-in
 * paths), by the background sweep. Each number is taken inside a transaction that also writes it, and the row is
 * only numbered while it still has none, so two runs never give one record two numbers or two records one number.
 */
import { sql } from "drizzle-orm";
import { formatAccountNo, isAccountNo, needsAccountNoSql, nextAccountNo, nextDocNo } from "../domain/docnum";
import { db } from "./core";

/** Every kind of account draws from one space of numbers (random letters and digits for new accounts; older ones keep 00307, …). */
export const ACCOUNT_TABLES = [
  { table: "users", col: "accountNo" },
  { table: "organizations", col: "orgNo" },
  { table: "provider_profiles", col: "providerNo" },
] as const;

/** Records numbered per year with their own prefix. */
export const YEARLY: Array<{ table: string; col: string; prefix: string }> = [
  { table: "auctions", col: "auctionNo", prefix: "LAB-AUC" },
  { table: "tenders", col: "tenderNo", prefix: "LAB-TND" },
];

/** An account still without a current number: none yet, or an older style (00307, LAB-ACC-…), which is kept as an alias. */
const needsAccountNo = needsAccountNoSql;

let running: Promise<number> | null = null;

/** Number every record that has no number yet (oldest first, accounts in one shared order). Returns how many were numbered. */
export function assignRecordNumbers(limit = 500): Promise<number> {
  // one run at a time in this process; a call during a run waits for it and then runs again
  const run = async () => {
    let n = 0;
    const give = async (table: string, col: string, id: string | number, take: (tx: never) => Promise<string>, cond: string) => {
      const done = await db().transaction(async (tx) => {
        const no = await take(tx as never);
        if (ACCOUNT_TABLES.some((t) => t.table === table)) {
          if (!(await renumberAccount(tx as never, table, col, String(id), no, cond))) throw new NumberTaken();
          return true;
        }
        const [res] = (await tx.execute(sql`UPDATE ${sql.raw(`\`${table}\``)} SET ${sql.raw(`\`${col}\``)} = ${no} WHERE id = ${id} AND ${sql.raw(cond)}`)) as unknown as [{ affectedRows?: number }];
        // numbered meanwhile by another run: give the counter back
        if (!res.affectedRows) throw new NumberTaken();
        return true;
      }).catch((e) => { if (e instanceof NumberTaken) return false; throw e; });
      if (done) n++;
    };
    // accounts: all kinds together, oldest first
    const pending: Array<{ table: string; col: string; id: string | number; at: number }> = [];
    for (const t of ACCOUNT_TABLES) {
      const [rows] = (await db().execute(sql.raw(`SELECT id, createdAt FROM \`${t.table}\` WHERE ${needsAccountNo(t.col)} ORDER BY createdAt, id LIMIT ${Number(limit)}`))) as unknown as [Array<{ id: string | number; createdAt: Date | string | null }>];
      for (const r of rows) pending.push({ table: t.table, col: t.col, id: r.id, at: r.createdAt ? new Date(r.createdAt).getTime() : 0 });
    }
    pending.sort((a, b) => a.at - b.at);
    for (const r of pending) await give(r.table, r.col, r.id, (tx) => nextAccountNo(tx), needsAccountNo(r.col));
    for (const t of YEARLY) {
      const [rows] = (await db().execute(sql.raw(`SELECT id, createdAt FROM \`${t.table}\` WHERE \`${t.col}\` IS NULL ORDER BY createdAt, id LIMIT ${Number(limit)}`))) as unknown as [Array<{ id: string | number; createdAt: Date | string | null }>];
      for (const r of rows) await give(t.table, t.col, r.id, (tx) => nextDocNo(tx, t.prefix, r.createdAt ? new Date(r.createdAt) : new Date()), `\`${t.col}\` IS NULL`);
    }
    return n;
  };
  const next = (running ?? Promise.resolve(0)).catch(() => 0).then(run);
  running = next.finally(() => { if (running === next) running = null; });
  return next;
}

class NumberTaken extends Error {}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = { execute(q: any): Promise<any> };
/**
 * Give an account its new number while it still needs one; an earlier number is kept as an alias,
 * so a customer who quotes it to support is still found. Returns false when another run got there first.
 */
async function renumberAccount(tx: Tx, table: string, col: string, id: string, no: string, cond: string): Promise<boolean> {
  const [rows] = (await tx.execute(sql`SELECT ${sql.raw(`\`${col}\``)} AS old FROM ${sql.raw(`\`${table}\``)} WHERE id = ${id} AND ${sql.raw(cond)} FOR UPDATE`)) as unknown as [Array<{ old: string | null }>];
  if (!rows.length) return false;
  const [res] = (await tx.execute(sql`UPDATE ${sql.raw(`\`${table}\``)} SET ${sql.raw(`\`${col}\``)} = ${no} WHERE id = ${id} AND ${sql.raw(cond)}`)) as unknown as [{ affectedRows?: number }];
  if (!res.affectedRows) return false;
  const old = rows[0].old;
  if (old) await tx.execute(sql`INSERT IGNORE INTO account_number_aliases (oldNo, entity, entityId, newNo) VALUES (${old}, ${table}, ${id}, ${no})`);
  return true;
}

/** Give one person their account number now (first sign-in), without waiting for the sweep. */
export async function ensureAccountNo(userId: number): Promise<string | null> {
  const read = async () => ((await db().execute(sql`SELECT accountNo FROM users WHERE id = ${userId}`)) as unknown as [Array<{ accountNo: string | null }>])[0][0]?.accountNo ?? null;
  const have = await read();
  if (isAccountNo(have)) return have;
  await db().transaction(async (tx) => {
    const no = await nextAccountNo(tx);
    if (!(await renumberAccount(tx as never, "users", "accountNo", String(userId), no, needsAccountNo("accountNo")))) throw new NumberTaken();
  }).catch((e) => { if (!(e instanceof NumberTaken)) throw e; });
  return read();
}

/**
 * Staff look-up of any platform number: what it is, its title, and where it opens in the admin panel.
 * Matches the whole number (case and spaces ignored), so "lab-req-2026-000012" finds LAB-REQ-2026-000012; an
 * account number may be typed without its leading zeros ("307" finds 00307).
 */
export async function findByNumber(raw: string): Promise<Array<{ kind: string; number: string; title: string; href: string }>> {
  let no = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (/^\d+$/.test(no)) no = formatAccountNo(Number(no));
  else if (no.length < 5) return [];
  // an earlier account number (00307, LAB-ACC-…) finds the account under its current number
  const alias = ((await db().execute(sql`SELECT newNo FROM account_number_aliases WHERE oldNo = ${no}`)) as unknown as [Array<{ newNo: string }>])[0][0];
  if (alias) no = alias.newNo;
  const one = async (q: ReturnType<typeof sql>) => ((await db().execute(q)) as unknown as [Array<Record<string, unknown>>])[0];
  const enc = encodeURIComponent;
  const out: Array<{ kind: string; number: string; title: string; href: string }> = [];
  for (const r of await one(sql`SELECT id, accountNo, name, email FROM users WHERE accountNo = ${no}`)) out.push({ kind: "account", number: String(r.accountNo), title: String(r.name ?? r.email ?? ""), href: `/admin/users?q=${enc(no)}` });
  for (const r of await one(sql`SELECT id, orgNo, type, COALESCE(nameAr, name) AS title FROM organizations WHERE orgNo = ${no}`)) out.push({ kind: String(r.type), number: String(r.orgNo), title: String(r.title), href: `/admin/organizations?q=${enc(no)}` });
  for (const r of await one(sql`SELECT id, providerNo, displayName FROM provider_profiles WHERE providerNo = ${no}`)) out.push({ kind: "provider", number: String(r.providerNo), title: String(r.displayName), href: `/admin/verification/${r.id}` });
  // everything that belongs to a request opens the request in the requests list
  const viaRequest: Array<[string, ReturnType<typeof sql>]> = [
    ["request", sql`SELECT r.requestNo AS reqNo, r.requestNo AS no, r.title FROM service_requests r WHERE r.requestNo = ${no}`],
    ["auction", sql`SELECT r.requestNo AS reqNo, a.auctionNo AS no, r.title FROM auctions a JOIN service_requests r ON r.id = a.requestId WHERE a.auctionNo = ${no}`],
    ["tender", sql`SELECT r.requestNo AS reqNo, t.tenderNo AS no, r.title FROM tenders t JOIN service_requests r ON r.id = t.requestId WHERE t.tenderNo = ${no}`],
    ["quote", sql`SELECT r.requestNo AS reqNo, q.quoteNo AS no, r.title FROM quotations q JOIN service_requests r ON r.id = q.requestId WHERE q.quoteNo = ${no}`],
    ["award", sql`SELECT r.requestNo AS reqNo, w.awardNo AS no, r.title FROM awards w JOIN service_requests r ON r.id = w.requestId WHERE w.awardNo = ${no}`],
    ["contract", sql`SELECT r.requestNo AS reqNo, c.contractNo AS no, r.title FROM contracts c JOIN service_requests r ON r.id = c.requestId WHERE c.contractNo = ${no}`],
    ["project", sql`SELECT r.requestNo AS reqNo, p.projectNo AS no, p.title FROM projects p JOIN service_requests r ON r.id = p.requestId WHERE p.projectNo = ${no}`],
    ["invoice", sql`SELECT r.requestNo AS reqNo, i.invoiceNo AS no, r.title FROM invoices i JOIN projects p ON p.id = i.projectId JOIN service_requests r ON r.id = p.requestId WHERE i.invoiceNo = ${no}`],
    ["payment", sql`SELECT r.requestNo AS reqNo, y.paymentNo AS no, r.title FROM payments y JOIN invoices i ON i.id = y.invoiceId JOIN projects p ON p.id = i.projectId JOIN service_requests r ON r.id = p.requestId WHERE y.paymentNo = ${no}`],
    ["receipt", sql`SELECT r.requestNo AS reqNo, x.receiptNo AS no, r.title FROM delivery_receipts x JOIN projects p ON p.id = x.projectId JOIN service_requests r ON r.id = p.requestId WHERE x.receiptNo = ${no}`],
  ];
  for (const [kind, q] of viaRequest) {
    const rows = await one(q).catch(() => []);
    for (const r of rows) out.push({ kind, number: String(r.no), title: String(r.title ?? ""), href: `/admin/requests?q=${enc(String(r.reqNo))}` });
  }
  for (const r of await one(sql`SELECT x.returnNo, o.orgNo, COALESCE(o.nameAr, o.name) AS title FROM supplier_returns x JOIN organizations o ON o.id = x.orgId WHERE x.returnNo = ${no}`)) out.push({ kind: "return", number: String(r.returnNo), title: String(r.title), href: `/admin/organizations?q=${enc(String(r.orgNo ?? ""))}` });
  for (const r of await one(sql`SELECT id, disputeNo FROM disputes WHERE disputeNo = ${no}`)) out.push({ kind: "dispute", number: String(r.disputeNo), title: "", href: `/admin/disputes/${r.id}` });
  for (const r of await one(sql`SELECT id, ticketNo, subject FROM support_tickets WHERE ticketNo = ${no}`)) out.push({ kind: "ticket", number: String(r.ticketNo), title: String(r.subject ?? ""), href: `/admin/tickets/${r.id}` });
  return out;
}
