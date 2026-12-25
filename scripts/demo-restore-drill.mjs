// Demo deployments only: prove a demo backup copy can be restored, without touching the live database.
//
// Triggered by LABBIO_DEMO_RESTORE_DRILL=<backup label> (the label given to LABBIO_DEMO_BACKUP earlier).
// Copies every table of <db>_bak_<label> into a fresh, empty database <db>_drill_<label> (structure and rows), checks
// that every table has the same row count and the same CHECKSUM TABLE value as the backup, logs the result, then
// removes the drill database (it is a throwaway copy made by this run, never the live database or the backup).
// Runs once per label (recorded in system_settings 'demo_restore_drills'). Refuses outside the demo, like demo-backup.
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
const label = (process.env.LABBIO_DEMO_RESTORE_DRILL ?? "").trim();
const log = (...a) => console.log("[demo-restore-drill]", ...a);
if (!label) process.exit(0);
if (!url) { console.error("[demo-restore-drill] DATABASE_URL missing"); process.exit(0); }
if (!/^[A-Za-z0-9_]{1,40}$/.test(label)) { console.error("[demo-restore-drill] the label may hold letters, digits and _ only"); process.exit(0); }
if (process.env.LABBIO_DEMO_DATABASE !== "yes" || process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") {
  console.error("[demo-restore-drill] refused: demo database only"); process.exit(0);
}

const conn = await mysql.createConnection({ uri: url, multipleStatements: false, connectTimeout: 15000 }).catch((e) => { console.error("[demo-restore-drill] FAILED to connect (the site starts anyway):", e.message); process.exit(0); });
let drill = null;
try {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
  const [done] = await conn.query("SELECT value FROM system_settings WHERE `key`='demo_restore_drills'").catch(() => [[]]);
  let history = [];
  try { const raw = done[0]?.value ?? []; history = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { history = []; }
  if (!Array.isArray(history)) history = [];
  if (history.some((h) => h.label === label)) { log(`already done for ${label} — skipping`); process.exit(0); }

  const bak = `${name}_bak_${label}`.slice(0, 64);
  drill = `${name}_drill_${label}`.slice(0, 64);
  if (drill === name || drill === bak) throw new Error("drill database name clashes");
  const [hasBak] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [bak]);
  if (!hasBak.length) throw new Error(`backup ${bak} not found`);
  const [hasDrill] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [drill]);
  if (hasDrill.length) { drill = null; throw new Error(`drill database already exists; remove it first`); }
  const [tables] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'", [bak]);
  await conn.query(`CREATE DATABASE \`${drill}\` CHARACTER SET utf8mb4`);
  let rows = 0;
  for (const { t } of tables) {
    await conn.query(`CREATE TABLE \`${drill}\`.\`${t}\` LIKE \`${bak}\`.\`${t}\``);
    const [r] = await conn.query(`INSERT INTO \`${drill}\`.\`${t}\` SELECT * FROM \`${bak}\`.\`${t}\``);
    rows += r.affectedRows ?? 0;
  }
  let mismatches = 0;
  for (const { t } of tables) {
    const [[a]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${bak}\`.\`${t}\``);
    const [[b]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${drill}\`.\`${t}\``);
    const [[ca]] = await conn.query(`CHECKSUM TABLE \`${bak}\`.\`${t}\``);
    const [[cb]] = await conn.query(`CHECKSUM TABLE \`${drill}\`.\`${t}\``);
    if (Number(a.n) !== Number(b.n) || String(ca.Checksum) !== String(cb.Checksum)) { mismatches++; log(`mismatch in ${t}`); }
  }
  const [[live]] = await conn.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE'", [name]);
  log(`restored ${bak} into a fresh database: ${tables.length} tables, ${rows} rows, ${mismatches} mismatches (row counts and checksums); live database untouched (${live.n} tables)`);
  history.push({ label, tables: tables.length, rows, mismatches, at: new Date().toISOString() });
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_restore_drills', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(history)]);
} catch (e) {
  console.error("[demo-restore-drill] FAILED (the site starts anyway):", e.message);
} finally {
  if (drill) await conn.query(`DROP DATABASE IF EXISTS \`${drill}\``).then(() => log(`removed the drill copy ${drill}`)).catch((x) => console.error("[demo-restore-drill] could not remove the drill copy:", x.message));
  await conn.end().catch(() => {});
}
