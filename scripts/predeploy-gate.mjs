// Demo deploy gate: Railway runs this as the pre-deploy command (set on the service), in its own container, BEFORE the
// new version starts. Any failed step exits non-zero, so Railway fails the deployment and the version already live keeps
// serving. Nothing is written inside the MySQL server except the gate's own record (step 6): no backup copies and no
// throwaway databases there (docs/ops/demo-backup-redesign-ar.md, approved 27 Dec 2026). Steps, in order:
//   1. disk: space on the database disk from MySQL's own file list, writing nothing (scripts/lib/disk.mjs); refuse at
//      90%; report 70% (notice) and 80% (warning). The backup no longer needs room there.
//   2. backup: the live database from one consistent snapshot, as a gzip SQL file with a manifest (per-table row count
//      and content sha256, file sha256, MySQL version, commit), in this container's disk (scripts/lib/backup-check.mjs)
//   3. integrity: the file's sha256 equals the manifest's and the file holds every live table
//   4. restore check: the file restored on an isolated MySQL server of the same version, started in this container from
//      the binary in the image (Dockerfile.demo), every table compared with the manifest; the server is then removed
//   5. tests: the unit test suite of the new version (pnpm test)
//   6. record the passed gate (system_settings 'demo_deploy_gate') and allow the deploy
// This container has no volume, so its file is not kept: the copy that stays is taken and checked the same way on the
// site's volume when the new version starts, before it migrates (scripts/demo-start-backup.mjs).
// The integration suite, typecheck and build run before the deploy is requested (scripts/predeploy-local.mjs),
// and the live version is checked after it (scripts/postdeploy-verify.mjs).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import mysql from "mysql2/promise";
import { measureDisk } from "./lib/disk.mjs";
import { backupAndVerify } from "./lib/backup-check.mjs";

const log = (...a) => console.log("[deploy-gate]", ...a);
const fail = (why) => { console.error(`[deploy-gate] STOP: ${why}. The deploy is refused; the live version keeps serving.`); process.exit(1); };

// fails closed: without the demo database marker nothing is checked, so nothing may be deployed
if (process.env.LABBIO_DEMO_DATABASE !== "yes") fail("LABBIO_DEMO_DATABASE is not yes: this gate only allows demo deploys it can check");
if (process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") fail("demo gate called in production");
const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL missing");
const live = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const sha = (process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7);
if (!/^[0-9a-f]{7}$/.test(sha)) fail("the commit of this deploy is unknown (RAILWAY_GIT_COMMIT_SHA)");
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } }).status;

const conn = await mysql.createConnection({ uri: url, connectTimeout: 15000 }).catch((e) => fail(`cannot reach the database: ${e.message}`));
const t0 = Date.now();
try {
  // 0. the version live before this deploy, as the gate last recorded it (checked against the platform by the operator)
  const [[prev]] = await conn.query("SELECT value FROM system_settings WHERE `key` = 'demo_deploy_gate'").catch(() => [[undefined]]);
  const history = (() => { try { const v = prev?.value; return Array.isArray(v) ? v : JSON.parse(v ?? "[]"); } catch { return []; } })();
  log(`deploying ${sha}; last gate passed for ${history.at(-1)?.commit ?? "none recorded"}`);

  // 1. disk
  const disk = await measureDisk(conn, live);
  log(`disk: ${disk.usedMB} of ${disk.usableMB} MB that MySQL can fill, used (${disk.pct}%), ${disk.freeMB} MB free: ${disk.en}`);
  if (disk.level === "critical") fail(`database disk at ${disk.pct}% (90% or more)`);

  // 2-4. backup file, integrity, restore check on an isolated server
  const dir = `/tmp/deploy-gate-${sha}`;
  fs.rmSync(dir, { recursive: true, force: true });
  let v;
  try {
    ({ verified: v } = await backupAndVerify({ url, db: live, dir, name: `pre_${sha}`, commit: sha, work: `${dir}/iso`, log }));
  } catch (e) {
    fail(`backup, integrity or restore check failed: ${e.message}`);
  }

  // 5. unit tests of the new version
  // no switch skips them (owner decision, 27 Dec 2026)
  if (run("pnpm", ["-s", "test"], { CI: "1" }) !== 0) fail("unit tests failed");
  log("unit tests passed");

  // 6. record and allow
  history.push({ commit: sha, at: new Date().toISOString(), diskPct: disk.pct, freeMB: disk.freeMB, backupFile: v.file, sha256: v.sha256, tables: v.tables, rows: v.rows, mysqlVersion: v.mysqlVersion, tests: "passed" });
  await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('demo_deploy_gate', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(history.slice(-50))]);
  log(`all checks passed in ${Math.round((Date.now() - t0) / 1000)} s: the deploy may go ahead`);
} catch (e) {
  fail(`unexpected error: ${e.message}`);
} finally {
  await conn.end().catch(() => undefined);
}
