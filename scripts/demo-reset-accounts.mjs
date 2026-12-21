// Demo deployments only: one-time "fresh accounts" reset of the demo database.
//
// Triggered by LABBIO_DEMO_RESET_ACCOUNTS=<token> (any new token = one more reset; the same token never runs twice).
// Refuses unless the database is marked demo-only (LABBIO_DEMO_DATABASE=yes) and NODE_ENV/APP_ENV are not production.
//
// 1. Copies EVERY table into a backup database <db>_bak_<yyyymmddhhmm> on the same server (aborts if it cannot).
// 2. Keeps platform setup (categories, fields, regions, countries, CMS, FAQ, flags, plans, settings, tax, counters)
//    and the platform staff users (role admin or a global staff role) with their global roles and settings.
// 3. Deletes everything else: other users and all their accounts, companies, requests, offers, projects, messages,
//    notifications, files, audit and error logs.
// 4. Marks the database "fresh accounts", so the demo seed only (re)creates the admin and the four demo buyers.
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
const token = (process.env.LABBIO_DEMO_RESET_ACCOUNTS ?? "").trim();
const log = (...a) => console.log("[demo-reset-accounts]", ...a);
if (!token) process.exit(0);
if (!url) { console.error("[demo-reset-accounts] DATABASE_URL missing"); process.exit(1); }
if (process.env.LABBIO_DEMO_DATABASE !== "yes") { console.error("[demo-reset-accounts] refused: needs LABBIO_DEMO_DATABASE=yes"); process.exit(1); }
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") { console.error("[demo-reset-accounts] refused in production"); process.exit(1); }

export const KEEP_TABLES = new Set([
  "__drizzle_migrations", "categories", "category_fields", "cms_pages", "countries", "document_counters",
  "faq_entries", "feature_flags", "plans", "regions", "system_settings", "tax_rules",
]);
// filtered to the kept staff users only
const PER_USER = new Set(["users", "user_roles", "user_settings"]);
const STAFF_ROLES = ["super_admin", "supervisor", "support"];

const conn = await mysql.createConnection({ uri: url, multipleStatements: false, connectTimeout: 15000 });
try {
  const [done] = await conn.query("SELECT value FROM system_settings WHERE `key`='demo_accounts_reset'");
  const prev = done[0]?.value;
  const prevToken = typeof prev === "string" ? (() => { try { return JSON.parse(prev).token; } catch { return prev; } })() : prev?.token;
  if (prevToken === token) { log("already done for this token — skipping"); process.exit(0); }

  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
  const [tables] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'", [name]);
  const all = tables.map((r) => r.t);

  // 1. full backup on the same server
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const bak = `${name}_bak_${stamp}`.slice(0, 64);
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${bak}\` CHARACTER SET utf8mb4`);
  let copied = 0;
  for (const t of all) {
    await conn.query(`DROP TABLE IF EXISTS \`${bak}\`.\`${t}\``);
    await conn.query(`CREATE TABLE \`${bak}\`.\`${t}\` LIKE \`${name}\`.\`${t}\``);
    const [r] = await conn.query(`INSERT INTO \`${bak}\`.\`${t}\` SELECT * FROM \`${name}\`.\`${t}\``);
    copied += r.affectedRows ?? 0;
  }
  log(`backup ${bak}: ${all.length} tables, ${copied} rows`);

  // 2. who stays: platform staff
  const [keepRows] = await conn.query(
    `SELECT id FROM users WHERE role = 'admin' OR id IN (SELECT userId FROM user_roles WHERE orgId IS NULL AND status='active' AND role IN (?))`,
    [STAFF_ROLES],
  );
  const keep = keepRows.map((r) => r.id);
  if (!keep.length) throw new Error("no platform admin found — nothing deleted");

  // 3. wipe
  await conn.query("SET FOREIGN_KEY_CHECKS = 0");
  let wiped = 0;
  for (const t of all) {
    if (KEEP_TABLES.has(t)) continue;
    if (PER_USER.has(t)) {
      const col = t === "users" ? "id" : "userId";
      const extra = t === "user_roles" ? ` OR orgId IS NOT NULL OR role NOT IN (${STAFF_ROLES.map(() => "?").join(",")})` : "";
      const [r] = await conn.query(`DELETE FROM \`${t}\` WHERE ${col} NOT IN (?)${extra}`, t === "user_roles" ? [keep, ...STAFF_ROLES] : [keep]);
      wiped += r.affectedRows ?? 0;
      continue;
    }
    const [r] = await conn.query(`DELETE FROM \`${t}\``);
    wiped += r.affectedRows ?? 0;
  }
  // markers of the old demo dataset; "fresh" tells the demo seed to create only the admin and the four buyers
  await conn.query("DELETE FROM system_settings WHERE `key` IN ('demo_offers_showcase')");
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_accounts_fresh', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify({ at: d.toISOString() })]);
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_accounts_reset', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify({ token, at: d.toISOString(), backup: bak })]);
  await conn.query("SET FOREIGN_KEY_CHECKS = 1");
  log(`done: kept ${keep.length} platform staff user(s) and the platform setup; deleted ${wiped} rows`);
  await conn.end();
  process.exit(0);
} catch (e) {
  console.error("[demo-reset-accounts] failed:", e?.sqlMessage ?? e?.message ?? e);
  await conn.end().catch(() => {});
  process.exit(1);
}
