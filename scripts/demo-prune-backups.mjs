// Demo deployments only: free disk by removing older backup copies made by demo-backup.mjs.
//
// Triggered by LABBIO_DEMO_PRUNE_KEEP=<db1,db2> (the backup copies to keep, by their full database names).
// Every other database named <live db>_bak_* is removed; the live database and anything not named like a backup
// copy are never touched. Refuses unless the database is marked demo-only (LABBIO_DEMO_DATABASE=yes), outside
// production, and when a name to keep does not exist (so a typo can never remove every copy).
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
const keepRaw = (process.env.LABBIO_DEMO_PRUNE_KEEP ?? "").trim();
const log = (...a) => console.log("[demo-prune]", ...a);
if (!keepRaw) process.exit(0);
if (!url) { console.error("[demo-prune] DATABASE_URL missing"); process.exit(1); }
if (process.env.LABBIO_DEMO_DATABASE !== "yes") { console.error("[demo-prune] refused: needs LABBIO_DEMO_DATABASE=yes"); process.exit(1); }
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") { console.error("[demo-prune] refused in production"); process.exit(1); }

const conn = await mysql.createConnection({ uri: url, multipleStatements: false, connectTimeout: 15000 });
try {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
  const prefix = `${name}_bak_`;
  const keep = keepRaw.split(",").map((x) => x.trim()).filter(Boolean);
  if (!keep.length || keep.some((k) => !k.startsWith(prefix) || !/^[A-Za-z0-9_]+$/.test(k))) throw new Error(`every name to keep must be a backup copy (${prefix}...)`);
  const [rows] = await conn.query("SELECT schema_name AS s FROM information_schema.schemata");
  const all = rows.map((r) => r.s ?? r.SCHEMA_NAME);
  const missing = keep.filter((k) => !all.includes(k));
  if (missing.length) throw new Error(`backup copies to keep not found: ${missing.join(", ")}`);
  const drop = all.filter((s) => s.startsWith(prefix) && s !== name && !keep.includes(s));
  for (const s of drop) {
    await conn.query(`DROP DATABASE \`${s}\``);
    log(`removed old backup copy ${s}`);
  }
  // the record of backups lists only what is left
  const [done] = await conn.query("SELECT value FROM system_settings WHERE `key`='demo_backups'").catch(() => [[]]);
  let history = [];
  try { const raw = done[0]?.value ?? []; history = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { history = []; }
  if (Array.isArray(history)) {
    const left = history.filter((h) => !drop.includes(h.database));
    await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_backups', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(left)])
      .catch((e) => log("backup record not updated:", e.message));
  }
  log(`kept ${keep.join(", ")}; removed ${drop.length} older copies`);
} catch (e) {
  console.error("[demo-prune] FAILED — nothing more removed:", e.message);
  process.exit(1);
} finally {
  await conn.end().catch(() => {});
}
