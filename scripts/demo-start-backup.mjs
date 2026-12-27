// Demo start (scripts/demo-entrypoint.sh), before migrations: the kept backup of the demo database, as a file on the
// site's own volume (/data/db-exports), never inside the MySQL server (docs/ops/demo-backup-redesign-ar.md, storage A).
// The pre-deploy gate already proved a backup of this commit's starting point restores; the gate's container has no
// volume, so its file cannot be kept. This script takes the copy that stays, from the database as it is right before
// this version migrates it, and checks it the same way:
//   backup (gzip SQL + manifest) -> integrity (file sha256 = manifest, every live table present)
//   -> restore on an isolated MySQL server of the same version inside this container -> every table compared
// Once per commit: a verified file for this commit on the volume means the step is done (a restart does not repeat it).
// Any failure exits non-zero: the entrypoint stops before migrating, the new version never starts and the live one
// keeps serving. No switch skips it.
import fs from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";
import { backupAndVerify } from "./lib/backup-check.mjs";

const log = (...a) => console.log("[start-backup]", ...a);
const fail = (why) => { console.error(`[start-backup] STOP: ${why}. This version does not start; the live version keeps serving.`); process.exit(1); };

if (process.env.LABBIO_DEMO_DATABASE !== "yes") fail("LABBIO_DEMO_DATABASE is not yes");
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") fail("refused in production");
const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL missing");
const db = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const sha = (process.env.RAILWAY_GIT_COMMIT_SHA || process.env.LABBIO_COMMIT || "").slice(0, 7);
if (!/^[0-9a-f]{7}$/.test(sha)) fail("the commit of this version is unknown (RAILWAY_GIT_COMMIT_SHA)");
const dir = process.env.LABBIO_DB_EXPORT_DIR || "/data/db-exports";
// the volume must be there: a file in the container's own disk would vanish at the next deploy
const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
if (!process.env.LABBIO_DB_EXPORT_DIR && (!volume || !dir.startsWith(volume + "/"))) fail(`${dir} is not on the site's volume (${volume ?? "no volume mounted"})`);

fs.mkdirSync(dir, { recursive: true });
const done = fs.readdirSync(dir).filter((f) => f.endsWith(".verified.json")).map((f) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return null; }
}).find((v) => v?.commit === sha && fs.existsSync(path.join(dir, v.file)));
if (done) { log(`already done for ${sha}: ${done.file} (sha256 ${done.sha256}, ${done.tables} tables, ${done.rows} rows, restore checked)`); process.exit(0); }

// room on the volume: the files are small (well under 5 MB each), refuse below 50 MB free
const st = fs.statfsSync(dir);
const freeMB = Math.floor((st.bavail * st.bsize) / 1048576);
if (freeMB < 50) fail(`only ${freeMB} MB free on ${dir}`);

const name = `pre_${sha}_${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}`;
try {
  const t0 = Date.now();
  const { manifest, verified } = await backupAndVerify({ url, db, dir, name, commit: sha, work: `/tmp/start-backup-${sha}`, log });
  const conn = await mysql.createConnection({ uri: url, connectTimeout: 15000 });
  try {
    const [[row]] = await conn.query("SELECT value FROM system_settings WHERE `key` = 'demo_backup_files'").catch(() => [[undefined]]);
    const list = (() => { try { const v = row?.value; return Array.isArray(v) ? v : JSON.parse(v ?? "[]"); } catch { return []; } })();
    list.push({ commit: sha, file: path.join(dir, manifest.file), sha256: manifest.sha256, bytes: manifest.bytes, tables: verified.tables, rows: verified.rows, mysqlVersion: verified.mysqlVersion, at: verified.at });
    await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_backup_files', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(list.slice(-100))]);
  } finally {
    await conn.end().catch(() => undefined);
  }
  log(`kept on the volume: ${path.join(dir, manifest.file)}, verified in ${Math.round((Date.now() - t0) / 1000)} s; ${freeMB} MB were free`);
} catch (e) {
  fail(e.message);
}
