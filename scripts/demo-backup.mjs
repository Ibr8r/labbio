// Demo deployments only: one copy of the whole demo database before a change, on the same server.
//
// Keeps the newest LABBIO_DEMO_BACKUP_KEEP copies (default 3): older ones are removed after a new copy is verified.
// Triggered by LABBIO_DEMO_BACKUP=<label> (letters, digits, "_"; a new label = one more backup; the same label never runs twice).
// Refuses unless the database is marked demo-only (LABBIO_DEMO_DATABASE=yes) and NODE_ENV/APP_ENV are not production.
// Runs before migrations, so the copy holds the data exactly as it was before the new version.
// Copies EVERY table (structure and rows) into <db>_bak_<label>; nothing in the live database is changed except one
// system_settings row that records the backup. Restore = copy the tables back (see docs/backup-restore.md).
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
const label = (process.env.LABBIO_DEMO_BACKUP ?? "").trim();
const log = (...a) => console.log("[demo-backup]", ...a);
if (!label) process.exit(0);
if (!url) { console.error("[demo-backup] DATABASE_URL missing"); process.exit(1); }
if (!/^[A-Za-z0-9_]{1,40}$/.test(label)) { console.error("[demo-backup] the label may hold letters, digits and _ only"); process.exit(1); }
if (process.env.LABBIO_DEMO_DATABASE !== "yes") { console.error("[demo-backup] refused: needs LABBIO_DEMO_DATABASE=yes"); process.exit(1); }
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") { console.error("[demo-backup] refused in production"); process.exit(1); }

const conn = await mysql.createConnection({ uri: url, multipleStatements: false, connectTimeout: 15000 });
let created = null;
try {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
  const [done] = await conn.query("SELECT value FROM system_settings WHERE `key`='demo_backups'").catch(() => [[]]);
  let history = [];
  const raw = done[0]?.value ?? [];
  try { history = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  if (history.some((h) => h.label === label)) { log(`already done for ${label} — skipping`); process.exit(0); }

  const bak = `${name}_bak_${label}`.slice(0, 64);
  const [exists] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [bak]);
  if (exists.length) throw new Error(`backup database ${bak} already exists; choose a new label`);
  const [tables] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'", [name]);
  await conn.query(`CREATE DATABASE \`${bak}\` CHARACTER SET utf8mb4`);
  created = bak;
  let rows = 0;
  for (const { t } of tables) {
    await conn.query(`CREATE TABLE \`${bak}\`.\`${t}\` LIKE \`${name}\`.\`${t}\``);
    const [r] = await conn.query(`INSERT INTO \`${bak}\`.\`${t}\` SELECT * FROM \`${name}\`.\`${t}\``);
    rows += r.affectedRows ?? 0;
  }
  // verify: same row count per table
  for (const { t } of tables) {
    const [[a]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${name}\`.\`${t}\``);
    const [[b]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${bak}\`.\`${t}\``);
    if (Number(a.n) !== Number(b.n)) throw new Error(`row count differs for ${t}: ${a.n} vs ${b.n}`);
  }
  history.push({ label, database: bak, tables: tables.length, rows, at: new Date().toISOString() });
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_backups', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(history)]);
  log(`backup ${bak}: ${tables.length} tables, ${rows} rows, row counts verified`);

  // keep the newest copies only (owner's decision, 24 Dec 2026: «نبقي آخر نسختين أو تلاتة والأقدم تنحذف لحالها»), so the
  // disk never fills up again. Runs only after the new copy is verified; removes only older copies named <db>_bak_*,
  // oldest first, never the live database and never the copy just made. LABBIO_DEMO_BACKUP_KEEP (default 3, at least 2).
  const keepN = Math.max(2, Number.parseInt(process.env.LABBIO_DEMO_BACKUP_KEEP ?? "3", 10) || 3);
  const prefix = `${name}_bak_`;
  const [schemas] = await conn.query("SELECT schema_name AS s FROM information_schema.schemata");
  const copies = schemas.map((r) => r.s ?? r.SCHEMA_NAME).filter((x) => x.startsWith(prefix) && x !== name);
  const at = (db) => { const h = history.find((x) => x.database === db); return h ? Date.parse(h.at) : 0; };
  const older = copies.filter((x) => x !== bak).sort((a, b) => at(b) - at(a)).slice(keepN - 1);
  for (const old of older) {
    await conn.query(`DROP DATABASE \`${old}\``);
    log(`removed older backup copy ${old} (keeping the newest ${keepN})`);
  }
  if (older.length) {
    const left = history.filter((h) => !older.includes(h.database));
    await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_backups', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(left)]);
  }
} catch (e) {
  console.error("[demo-backup] FAILED — stopping before migrations:", e.message);
  // an incomplete copy is no backup: remove the one this run made (e.g. the disk filled up), so it never passes for one
  // and never blocks the next attempt; nothing else is touched
  if (created) await conn.query(`DROP DATABASE IF EXISTS \`${created}\``).then(() => console.error(`[demo-backup] removed the incomplete copy ${created}`)).catch((x) => console.error("[demo-backup] could not remove the incomplete copy:", x.message));
  process.exit(1);
} finally {
  await conn.end().catch(() => {});
}
