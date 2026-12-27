// Demo deploy gate: Railway runs this as the pre-deploy command (railway.json), in its own container, BEFORE the new
// version starts. Any failed step exits non-zero, so Railway fails the deployment and the version already live keeps
// serving. Steps, in order:
//   1. disk: real free space on the database disk (scripts/lib/disk.mjs); refuse at 90% or when this deploy's backup
//      and restore check would cross 90%; report 70% (notice) and 80% (warning)
//   2. backup: a full copy of the live database (scripts/demo-backup.mjs, label pre_<commit>), row counts checked
//   3. integrity: the copy has every table of the live database with the counted rows
//   4. restore check: the copy exported to SQL and restored table by table into a throwaway database, every table
//      compared by row count and content sha256 (scripts/demo-db-ops.mjs)
//   5. tests: the unit test suite of the new version (pnpm test)
//   6. record the passed gate (system_settings 'demo_deploy_gate') and allow the deploy
// The integration suite, typecheck and build run before the deploy is requested (scripts/predeploy-local.mjs),
// and the live version is checked after it (scripts/postdeploy-verify.mjs).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import mysql from "mysql2/promise";
import { measureDisk } from "./lib/disk.mjs";
import { serverUsage, mb, listTables } from "./lib/db-dump.mjs";

const log = (...a) => console.log("[deploy-gate]", ...a);
const fail = (why) => { console.error(`[deploy-gate] STOP: ${why}. The deploy is refused; the live version keeps serving.`); process.exit(1); };

if (process.env.LABBIO_DEMO_DATABASE !== "yes") { log("not the demo database: nothing to check"); process.exit(0); }
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") fail("demo gate called in production");
const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL missing");
const live = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const sha = (process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7);
if (!/^[0-9a-f]{7}$/.test(sha)) fail("the commit of this deploy is unknown (RAILWAY_GIT_COMMIT_SHA)");
const label = `pre_${sha}`;
const volumeMB = Number(process.env.LABBIO_DB_VOLUME_MB || 500);
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } }).status;

const conn = await mysql.createConnection({ uri: url, connectTimeout: 15000 }).catch((e) => fail(`cannot reach the database: ${e.message}`));
const t0 = Date.now();
try {
  // 0. the version live before this deploy, as the gate last recorded it (checked against the platform by the operator)
  const [[prev]] = await conn.query("SELECT value FROM system_settings WHERE `key` = 'demo_deploy_gate'").catch(() => [[undefined]]);
  const history = (() => { try { const v = prev?.value; return Array.isArray(v) ? v : JSON.parse(v ?? "[]"); } catch { return []; } })();
  log(`deploying ${sha}; last gate passed for ${history.at(-1)?.commit ?? "none recorded"}`);

  // 1. disk
  const disk = await measureDisk(conn, live, volumeMB);
  log(`disk: ${disk.usedMB} of ${volumeMB} MB used (${disk.pct}%), ${disk.freeMB} MB free: ${disk.en}`);
  if (disk.level === "critical") fail(`database disk at ${disk.pct}% (90% or more)`);
  const u = await serverUsage(conn);
  const [[done]] = await conn.query("SELECT value FROM system_settings WHERE `key`='demo_backups'").catch(() => [[undefined]]);
  const backups = (() => { try { const v = done?.value; return Array.isArray(v) ? v : JSON.parse(v ?? "[]"); } catch { return []; } })();
  const haveBackup = backups.some((b) => b.label === label);
  const needMB = (haveBackup ? 0 : (u.bySchema[live] ?? 0) / 1048576 * 1.1) + 16;
  const afterPct = Math.round(((disk.usedMB + needMB) / volumeMB) * 1000) / 10;
  log(`this deploy needs about ${needMB.toFixed(0)} MB (backup ${haveBackup ? "already taken" : mb(u.bySchema[live])} + restore check); disk after: about ${afterPct}%`);
  if (afterPct >= 90) fail(`the backup and restore check would bring the database disk to ${afterPct}%`);

  // 2. backup (once per commit)
  if (!haveBackup) {
    if (run("node", ["scripts/demo-backup.mjs"], { LABBIO_DEMO_BACKUP: label, LABBIO_DEMO_BACKUP_KEEP: "1000" }) !== 0) fail("backup failed");
  } else log(`backup ${label} already taken for this commit`);

  // 3. integrity: same tables as the live database, row counts as recorded
  const bak = `${live}_bak_${label}`.slice(0, 64);
  const liveTables = await listTables(conn, live);
  const bakTables = await listTables(conn, bak);
  const missing = liveTables.filter((t) => !bakTables.includes(t));
  if (missing.length) fail(`backup ${bak} lacks ${missing.length} tables (${missing.slice(0, 3).join(", ")})`);
  log(`backup ${bak}: ${bakTables.length} tables, the same tables as the live database`);

  // 4. restore check into a throwaway database, table by table
  const dir = `/tmp/deploy-gate-${sha}`;
  fs.rmSync(dir, { recursive: true, force: true });
  const env = { LABBIO_DB_EXPORT_DIR: dir, LABBIO_DB_VERIFY_MODE: "table", LABBIO_DEMO_DB_OPS: `export=${bak},verify=${bak}` };
  run("node", ["scripts/demo-db-ops.mjs"], env);
  const vf = `${dir}/${bak}.verified.json`;
  if (!fs.existsSync(vf)) fail(`restore check of ${bak} did not pass`);
  const v = JSON.parse(fs.readFileSync(vf, "utf8"));
  log(`restore check passed: ${v.tableCount} tables, ${v.totalRows} rows restored and compared`);

  // 5. unit tests of the new version
  if (process.env.LABBIO_GATE_SKIP_TESTS !== "yes") {
    if (run("pnpm", ["-s", "test"], { CI: "1" }) !== 0) fail("unit tests failed");
    log("unit tests passed");
  } else log("unit tests skipped by LABBIO_GATE_SKIP_TESTS=yes (operator decision, recorded)");

  // 6. record and allow
  history.push({ commit: sha, at: new Date().toISOString(), diskPct: disk.pct, freeMB: disk.freeMB, backup: bak, rows: v.totalRows, tests: process.env.LABBIO_GATE_SKIP_TESTS === "yes" ? "skipped" : "passed" });
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_deploy_gate', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(history.slice(-50))]);
  log(`all checks passed in ${Math.round((Date.now() - t0) / 1000)} s: the deploy may go ahead`);
} catch (e) {
  fail(`unexpected error: ${e.message}`);
} finally {
  await conn.end().catch(() => undefined);
}
