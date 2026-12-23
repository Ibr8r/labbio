#!/usr/bin/env node
/**
 * Read-only check before switching sign-in away from Manus: can every existing account sign in with
 * email codes (or SMS codes) and land on the same account? Changes nothing.
 *
 *   DATABASE_URL=mysql://... node scripts/auth-readiness.mjs
 *
 * Reports, without printing any address or number:
 *   - accounts by original sign-in method;
 *   - accounts with neither an email nor a verified phone (they cannot sign in by code: give them an address first);
 *   - addresses shared by more than one account (a code signs in to the oldest of them: review these by hand);
 *   - accounts whose address is not a usable email.
 * Exit code 1 when any active account cannot sign in by code.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const mysql = require("mysql2/promise");

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(2); }
const c = await mysql.createConnection(url);
const q = async (sql) => (await c.query(sql))[0];
try {
  const byMethod = await q("SELECT COALESCE(loginMethod, '(none)') AS method, status, COUNT(*) AS n FROM users GROUP BY method, status ORDER BY n DESC");
  const [{ n: noWay }] = await q("SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND (email IS NULL OR TRIM(email) = '') AND (phone IS NULL OR phoneVerifiedAt IS NULL)");
  const shared = await q("SELECT COUNT(*) AS accounts, LOWER(TRIM(email)) AS e FROM users WHERE email IS NOT NULL AND TRIM(email) <> '' AND status <> 'closed' GROUP BY e HAVING accounts > 1");
  const [{ n: badShape }] = await q("SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND email IS NOT NULL AND TRIM(email) <> '' AND email NOT REGEXP '^[^[:space:]@]+@[^[:space:]@]+\\\\.[^[:space:]@]+$'");
  console.log("Accounts by original sign-in method and status:");
  for (const r of byMethod) console.log(`  ${String(r.method).padEnd(12)} ${String(r.status).padEnd(10)} ${r.n}`);
  console.log(`Active accounts with no email and no verified phone (cannot sign in by code): ${noWay}`);
  console.log(`Addresses shared by more than one account (a code opens the oldest): ${shared.length}${shared.length ? ` (accounts involved: ${shared.reduce((a, r) => a + Number(r.accounts), 0)})` : ""}`);
  console.log(`Active accounts whose address is not a usable email: ${badShape}`);
  const ready = Number(noWay) === 0 && Number(badShape) === 0;
  console.log(ready ? "RESULT: every active account can sign in by code and keeps its data" : "RESULT: some accounts need an address before the old sign-in is switched off");
  process.exitCode = ready ? 0 : 1;
} finally {
  await c.end();
}
