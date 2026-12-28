// Demo only (phase 4): a verified backup of the demo database every day, not only at deploys. Started in the background
// by the demo entrypoint, beside the disk monitor.
// Once per UTC day, after LABBIO_DAILY_BACKUP_HOUR_UTC (default 21, that is 01:00 in the UAE), the same steps as the
// backup taken at each deploy (scripts/lib/backup-check.mjs):
//   backup (gzip SQL + manifest on the site's volume, /data/db-exports) -> integrity (sha256 = manifest, every live
//   table present) -> restore on an isolated MySQL server of the same version -> every table compared
// and then, on the restored copy, the data integrity check (scripts/integrity-check.mjs: links, parties, money).
// The latest result is kept in system_settings 'demo_daily_backup'; a failure, a failed integrity check or too little
// room on the volume sends each admin one notification a day.
// It never deletes a backup (the owner decides the retention); below LABBIO_DAILY_BACKUP_MIN_FREE_MB (default 80 MB)
// free on the volume it takes no backup and alerts instead. `--once` takes today's backup now (if not done) and exits.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";
import { ulid } from "ulid";
import { backupAndVerify } from "./lib/backup-check.mjs";

const log = (...a) => console.log("[daily-backup]", ...a);
const url = process.env.DATABASE_URL;
if (!url || process.env.LABBIO_DEMO_DATABASE !== "yes" || process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") process.exit(0);
const db = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const dir = process.env.LABBIO_DB_EXPORT_DIR || "/data/db-exports";
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
if (!process.env.LABBIO_DB_EXPORT_DIR && (!volume || !dir.startsWith(volume + "/"))) { log(`${dir} is not on the site's volume: no daily backup`); process.exit(0); }
const hourUtc = Math.min(23, Math.max(0, Number(process.env.LABBIO_DAILY_BACKUP_HOUR_UTC ?? 21)));
const minFreeMB = Number(process.env.LABBIO_DAILY_BACKUP_MIN_FREE_MB ?? 80);
const sha = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.LABBIO_COMMIT || "unknown").slice(0, 7);

async function setting(conn, value) {
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_daily_backup', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(value)]);
}
async function alertAdmins(conn, day, ar, en) {
  const [admins] = await conn.query("SELECT id FROM users WHERE role = 'admin'");
  for (const a of admins) {
    await conn.query(
      "INSERT IGNORE INTO notifications (id, userId, type, titleAr, titleEn, bodyAr, bodyEn, link, priority, dedupeKey, scope) VALUES (?, ?, 'system_backup', ?, ?, ?, ?, '/admin', 'high', ?, 'admin')",
      [ulid(), a.id, "النسخة الاحتياطية اليومية لم تكتمل", "The daily backup did not complete", ar, en, `daily-backup:${day}`],
    );
  }
}

/** today's backup, if not done yet; returns what happened */
export async function runOnce({ force = false } = {}) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  if (!force && now.getUTCHours() < hourUtc) return { skipped: "before the hour" };
  fs.mkdirSync(dir, { recursive: true });
  const done = fs.readdirSync(dir).find((f) => f.startsWith(`daily_${day}_`) && f.endsWith(".verified.json"));
  if (done) return { skipped: `done today (${done})` };
  // a failed attempt today keeps its files (nothing is overwritten or deleted) and is not retried until tomorrow
  const failed = fs.readdirSync(dir).find((f) => f.startsWith(`daily_${day}_`) && f.endsWith(".manifest.json"));
  if (failed && !force) return { skipped: `failed today (${failed}); next attempt tomorrow` };
  if (failed) return { ok: false, error: `a failed attempt today is kept (${failed}); next attempt tomorrow` };
  const conn = await mysql.createConnection({ uri: url, connectTimeout: 15000 });
  try {
    const st = fs.statfsSync(dir);
    const freeMB = Math.floor((st.bavail * st.bsize) / 1048576);
    if (freeMB < minFreeMB) {
      const why = `only ${freeMB} MB free on ${dir} (needs ${minFreeMB}); no backup taken, none deleted`;
      log("SKIPPED:", why);
      await setting(conn, { ok: false, day, at: now.toISOString(), error: why, freeMB });
      await alertAdmins(conn, day, `المساحة المتاحة على قرص الملفات ${freeMB} ميغابايت فقط، فلم تُؤخذ نسخة اليوم. لم تُحذف أي نسخة سابقة؛ قرار الاحتفاظ للمالك.`, `Only ${freeMB} MB free on the files volume, so today's backup was not taken. No earlier backup was deleted; retention is the owner's decision.`);
      return { ok: false, error: why };
    }
    const name = `daily_${day}_${sha}`;
    const t0 = Date.now();
    try {
      const { manifest, verified } = await backupAndVerify({
        url, db, dir, name, commit: sha, work: `/tmp/daily-backup-${day}`, log,
        // the data integrity check on the restored copy (read-only; links, parties, money)
        afterRestore: async ({ socketPath, user, db: restored }) => {
          const r = spawnSync(process.execPath, [path.join(import.meta.dirname, "integrity-check.mjs"), "--json"], {
            encoding: "utf8", timeout: 10 * 60_000,
            env: { ...process.env, DATABASE_URL: `mysql://${user}@localhost/${restored}?socketPath=${encodeURIComponent(socketPath)}` },
          });
          let res = null;
          try { res = JSON.parse(r.stdout); } catch { /* reported below */ }
          if (r.status !== 0) throw new Error(`integrity check on the restored copy ${res ? `found problems: ${JSON.stringify(res).slice(0, 300)}` : `failed: ${(r.stderr || "").slice(0, 300)}`}`);
          return { integrity: "clean" };
        },
      });
      const result = { ok: true, day, at: new Date().toISOString(), file: path.join(dir, manifest.file), sha256: manifest.sha256, bytes: manifest.bytes, tables: verified.tables, rows: verified.rows, mysqlVersion: verified.mysqlVersion, integrity: "clean", seconds: Math.round((Date.now() - t0) / 1000), freeMBBefore: freeMB };
      await setting(conn, result);
      log(`kept and verified: ${result.file} (${result.bytes} bytes, ${result.tables} tables, ${result.rows} rows), integrity clean, ${result.seconds} s`);
      return result;
    } catch (e) {
      log("FAILED:", e.message);
      await setting(conn, { ok: false, day, at: new Date().toISOString(), error: e.message.slice(0, 500) });
      await alertAdmins(conn, day, `تعذر إكمال النسخة الاحتياطية اليومية أو التحقق منها: ${e.message.slice(0, 200)}`, `The daily backup or its check failed: ${e.message.slice(0, 200)}`);
      return { ok: false, error: e.message };
    }
  } finally {
    await conn.end().catch(() => undefined);
  }
}

if (process.argv.includes("--once")) {
  const r = await runOnce({ force: true }).catch((e) => ({ ok: false, error: e.message }));
  console.log(JSON.stringify(r));
  process.exit(r.ok === false ? 1 : 0);
} else {
  const tick = () => runOnce().then((r) => r.skipped || log(JSON.stringify(r))).catch((e) => log("check failed:", e.message));
  setTimeout(tick, 5 * 60_000);
  setInterval(tick, 30 * 60_000);
}
