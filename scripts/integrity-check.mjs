#!/usr/bin/env node
/**
 * Read-only integrity check of the transaction chain (A2: the schema has no foreign keys, so the links are kept by
 * the code; this proves them on the data). It runs SELECT queries only and never prints the database URL.
 *
 *   DATABASE_URL=... node scripts/integrity-check.mjs            human report, exit 1 when any check finds rows
 *   DATABASE_URL=... node scripts/integrity-check.mjs --json     the same as JSON
 *   [--sample=N]  ids shown per failed check (default 5)
 *
 * Checks:
 *   links   a link column that names a row that does not exist (request ← offer ← award ← contract ← project ←
 *           milestone/receipt/change/stage/invoice ← payment ← refund; disputes, claims, reviews)
 *   parties a child whose request, buyer or provider differs from the record it belongs to
 *   money   an invoice whose amountPaid differs from its confirmed payments less processed refunds (billing.netPaid);
 *           refunds above their payment; a paid invoice that is not covered
 * Safe on the demo and on a restored copy; it writes nothing.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mysql = require("mysql2/promise");

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(2); }
const asJson = process.argv.includes("--json");
const sample = Number(process.argv.find((a) => a.startsWith("--sample="))?.split("=")[1] ?? 5);

/** child table, child column, parent table (parent key is id). Nullable links are checked only when set. */
const LINKS = [
  ["quotations", "requestId", "service_requests"],
  ["awards", "requestId", "service_requests"], ["awards", "quotationId", "quotations"],
  ["contracts", "requestId", "service_requests"], ["contracts", "awardId", "awards"],
  ["projects", "requestId", "service_requests"], ["projects", "awardId", "awards"], ["projects", "contractId", "contracts"],
  ["milestones", "projectId", "projects"],
  ["change_orders", "projectId", "projects"],
  ["delivery_receipts", "projectId", "projects"],
  ["payment_stages", "projectId", "projects"], ["payment_stages", "contractId", "contracts"], ["payment_stages", "milestoneId", "milestones"],
  ["invoices", "projectId", "projects"], ["invoices", "contractId", "contracts"], ["invoices", "requestId", "service_requests"],
  ["invoices", "creditForInvoiceId", "invoices"], ["invoices", "paymentStageId", "payment_stages"],
  ["payments", "invoiceId", "invoices"],
  ["refunds", "paymentId", "payments"],
  ["disputes", "requestId", "service_requests"], ["disputes", "projectId", "projects"], ["disputes", "contractId", "contracts"],
  ["warranty_claims", "projectId", "projects"],
  ["reviews", "projectId", "projects"], ["reviews", "requestId", "service_requests"],
];

/** name, SQL returning the ids of rows that break the rule */
const PARTIES = [
  ["award offer belongs to another request", "SELECT a.id FROM awards a JOIN quotations q ON q.id = a.quotationId WHERE q.requestId <> a.requestId"],
  ["award provider differs from its offer", "SELECT a.id FROM awards a JOIN quotations q ON q.id = a.quotationId WHERE q.providerUserId <> a.providerUserId"],
  ["contract request differs from its award", "SELECT c.id FROM contracts c JOIN awards a ON a.id = c.awardId WHERE a.requestId <> c.requestId"],
  ["contract provider differs from its award", "SELECT c.id FROM contracts c JOIN awards a ON a.id = c.awardId WHERE a.providerUserId <> c.providerUserId"],
  ["project request differs from its contract", "SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId WHERE c.requestId <> p.requestId"],
  ["project buyer differs from its contract", "SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId WHERE c.buyerUserId <> p.buyerUserId OR NOT (c.buyerOrgId <=> p.buyerOrgId)"],
  ["project provider differs from its contract", "SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId WHERE c.providerUserId <> p.providerUserId"],
  ["invoice parties differ from its project", "SELECT i.id FROM invoices i JOIN projects p ON p.id = i.projectId WHERE i.buyerUserId <> p.buyerUserId OR i.providerUserId <> p.providerUserId OR NOT (i.buyerOrgId <=> p.buyerOrgId)"],
  ["invoice contract belongs to another project", "SELECT i.id FROM invoices i JOIN projects p ON p.id = i.projectId WHERE i.contractId IS NOT NULL AND p.contractId IS NOT NULL AND i.contractId <> p.contractId"],
  ["payment stage belongs to another project", "SELECT st.id FROM payment_stages st JOIN contracts c ON c.id = st.contractId JOIN projects p ON p.id = st.projectId WHERE p.contractId IS NOT NULL AND p.contractId <> c.id"],
  ["dispute project belongs to another request", "SELECT d.id FROM disputes d JOIN projects p ON p.id = d.projectId WHERE d.requestId IS NOT NULL AND d.requestId <> p.requestId"],
];

const PAID = `SELECT i.id, i.amountPaid AS paidStored,
    GREATEST(0, COALESCE(pay.s, 0) - COALESCE(rf.s, 0)) AS paidComputed
  FROM invoices i
  LEFT JOIN (SELECT invoiceId, SUM(amount) s FROM payments WHERE status IN ('confirmed','refunded') GROUP BY invoiceId) pay ON pay.invoiceId = i.id
  LEFT JOIN (SELECT p.invoiceId, SUM(r.amount) s FROM refunds r JOIN payments p ON p.id = r.paymentId
             WHERE r.status = 'processed' AND p.status IN ('confirmed','refunded') GROUP BY p.invoiceId) rf ON rf.invoiceId = i.id
  WHERE ABS(COALESCE(i.amountPaid, 0) - GREATEST(0, COALESCE(pay.s, 0) - COALESCE(rf.s, 0))) > 0.009`;
const MONEY = [
  ["invoice amountPaid differs from confirmed payments less processed refunds", PAID],
  ["processed refunds above their payment", "SELECT p.id FROM payments p JOIN refunds r ON r.paymentId = p.id AND r.status = 'processed' GROUP BY p.id, p.amount HAVING SUM(r.amount) > p.amount + 0.009"],
  ["paid invoice not covered by what was paid and credited", `SELECT i.id FROM invoices i
     LEFT JOIN (SELECT creditForInvoiceId cid, SUM(total) s FROM invoices WHERE creditForInvoiceId IS NOT NULL AND status NOT IN ('draft','cancelled') GROUP BY creditForInvoiceId) cr ON cr.cid = i.id
     WHERE i.status = 'paid' AND COALESCE(i.amountPaid, 0) + COALESCE(cr.s, 0) + 0.009 < i.total`],
  ["confirmed payment on a cancelled or draft invoice", "SELECT p.id FROM payments p JOIN invoices i ON i.id = p.invoiceId WHERE p.status = 'confirmed' AND i.status IN ('draft','cancelled')"],
];

const conn = await mysql.createConnection({ uri: url, multipleStatements: false });
await conn.query("SET SESSION TRANSACTION READ ONLY");
await conn.query("START TRANSACTION READ ONLY");
const [[{ db }]] = await conn.query("SELECT DATABASE() AS db");
const tables = new Set((await conn.query("SHOW TABLES"))[0].map((r) => Object.values(r)[0]));
const cols = async (t) => new Set((await conn.query(`SHOW COLUMNS FROM \`${t}\``))[0].map((r) => r.Field));
const colCache = new Map();
const hasCol = async (t, c) => { if (!colCache.has(t)) colCache.set(t, await cols(t)); return colCache.get(t).has(c); };

const results = [];
async function run(group, name, sql) {
  try {
    const [rows] = await conn.query(sql);
    results.push({ group, name, count: rows.length, sample: rows.slice(0, sample).map((r) => r.id) });
  } catch (e) {
    results.push({ group, name, error: String(e.code ?? e.message).slice(0, 120) });
  }
}

for (const [child, col, parent] of LINKS) {
  if (!tables.has(child) || !tables.has(parent) || !(await hasCol(child, col))) { results.push({ group: "links", name: `${child}.${col} → ${parent}`, skipped: "table or column not in this database" }); continue; }
  await run("links", `${child}.${col} → ${parent}`, `SELECT c.id FROM \`${child}\` c LEFT JOIN \`${parent}\` p ON p.id = c.\`${col}\` WHERE c.\`${col}\` IS NOT NULL AND c.\`${col}\` <> '' AND p.id IS NULL`);
}
for (const [name, sql] of PARTIES) await run("parties", name, sql);
for (const [name, sql] of MONEY) await run("money", name, sql);
await conn.query("ROLLBACK");
await conn.end();

const bad = results.filter((r) => r.count > 0 || r.error);
if (asJson) console.log(JSON.stringify({ database: db, checks: results.length, failed: bad.length, results }, null, 2));
else {
  console.log(`integrity check on ${db}: ${results.length} checks`);
  for (const g of ["links", "parties", "money"]) {
    const rs = results.filter((r) => r.group === g);
    console.log(`\n[${g}] ${rs.filter((r) => r.count === 0).length}/${rs.length} clean`);
    for (const r of rs) if (r.count || r.error || r.skipped) console.log(`  ${r.error ? "ERROR" : r.skipped ? "skip " : "FAIL "} ${r.name}${r.count ? `: ${r.count} (${r.sample.join(", ")})` : ""}${r.error ? `: ${r.error}` : ""}${r.skipped ? `: ${r.skipped}` : ""}`);
  }
  console.log(bad.length ? `\n${bad.length} check(s) found problems` : "\nall clean");
}
process.exit(bad.length ? 1 : 0);
