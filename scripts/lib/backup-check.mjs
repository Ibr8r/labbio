// Demo backups as files (docs/ops/demo-backup-redesign-ar.md, approved 27 Dec 2026, no extra cost):
//   - a gzip SQL export of the live database from one consistent snapshot, with a manifest (file sha256, row count and
//     content sha256 of every table, MySQL version, commit). Nothing is written inside the MySQL server.
//   - a restore check on a separate MySQL server of the same version, started in this container from the binary copied
//     into the image (Dockerfile.demo), in a temporary directory, then stopped and removed. No service is added on Railway
//     and the live server never holds a second copy.
// Every step fails closed: an error is thrown, never skipped.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import mysql from "mysql2/promise";
import { dumpConnOptions, dumpDatabase, listTables } from "./db-dump.mjs";

export const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash("sha256");
  fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
});

/**
 * Writes `<dir>/<name>.sql.gz` and `<dir>/<name>.manifest.json` from one consistent snapshot of database `db`.
 * Returns the manifest.
 */
export async function takeBackup({ url, db, dir, name, commit }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.sql.gz`);
  const manifestFile = path.join(dir, `${name}.manifest.json`);
  if (fs.existsSync(file) || fs.existsSync(manifestFile)) throw new Error(`${file} exists already; refusing to overwrite a backup`);
  const conn = await mysql.createConnection({ uri: url, ...dumpConnOptions });
  const t0 = Date.now();
  try {
    const [[v]] = await conn.query("SELECT VERSION() AS v");
    // one snapshot for every table, read only: the site keeps serving while the export runs
    await conn.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await conn.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    const gz = zlib.createGzip({ level: 9 });
    const out = fs.createWriteStream(file, { flags: "wx" });
    const done = new Promise((resolve, reject) => { out.on("finish", resolve); out.on("error", reject); gz.on("error", reject); });
    gz.pipe(out);
    const write = (s) => (gz.write(s) ? undefined : new Promise((r) => gz.once("drain", r)));
    await write(`-- labbio demo backup of ${db}, commit ${commit}, ${new Date().toISOString()}, MySQL ${v.v}\n`);
    const dump = await dumpDatabase(conn, db, write);
    gz.end();
    await done;
    await conn.query("COMMIT");
    const manifest = {
      db, file: path.basename(file), commit, at: new Date().toISOString(), ms: Date.now() - t0, mysqlVersion: v.v,
      bytes: fs.statSync(file).size, sha256: await sha256File(file),
      tableCount: Object.keys(dump.tables).length, totalRows: dump.totalRows, tables: dump.tables,
    };
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 1), { flag: "wx" });
    return manifest;
  } catch (e) {
    // a half-written file is not a backup
    fs.rmSync(file, { force: true });
    fs.rmSync(manifestFile, { force: true });
    throw e;
  } finally {
    await conn.end().catch(() => undefined);
  }
}

/** Integrity: the file on disk is the one the manifest describes, and it has every table the live database has. */
export async function checkIntegrity({ url, db, dir, manifest }) {
  const file = path.join(dir, manifest.file);
  const sha = await sha256File(file);
  if (sha !== manifest.sha256) throw new Error(`${manifest.file}: sha256 ${sha} differs from the manifest ${manifest.sha256}`);
  const conn = await mysql.createConnection({ uri: url, ...dumpConnOptions });
  try {
    const live = await listTables(conn, db);
    const missing = live.filter((t) => !manifest.tables[t]);
    if (missing.length) throw new Error(`${manifest.file} lacks ${missing.length} live tables (${missing.slice(0, 3).join(", ")})`);
    return { tables: live.length, sha256: sha };
  } finally {
    await conn.end().catch(() => undefined);
  }
}

// the server binary copied into the demo image from the official mysql image of the live server's version (Dockerfile.demo)
const MYSQLD = process.env.LABBIO_ISO_MYSQLD || "/opt/mysql/sbin/mysqld";
const MYSQL_SHARE = process.env.LABBIO_ISO_SHARE || path.resolve(path.dirname(MYSQLD), "..", "share");

/**
 * Starts a throwaway MySQL server from MYSQLD in `<work>/data`, listening on a socket only.
 * Returns { conn options, version, stop() }. stop() shuts it down and removes the directory.
 */
export async function startIsolatedServer(work) {
  if (!fs.existsSync(MYSQLD)) throw new Error(`no MySQL server binary at ${MYSQLD}: the isolated restore check cannot run`);
  fs.rmSync(work, { recursive: true, force: true });
  const data = path.join(work, "data");
  fs.mkdirSync(work, { recursive: true });
  const sock = path.join(work, "mysqld.sock");
  const base = path.resolve(path.dirname(MYSQLD), "..");
  const common = [
    "--no-defaults", `--basedir=${base}`, `--datadir=${data}`, `--lc-messages-dir=${MYSQL_SHARE}`,
    ...(process.getuid?.() === 0 ? ["--user=root"] : []),
    "--innodb-buffer-pool-size=64M", "--innodb-redo-log-capacity=16M", "--innodb-log-buffer-size=8M",
    "--performance-schema=OFF", "--skip-log-bin", "--mysqlx=OFF", "--skip-networking",
    `--socket=${sock}`, `--pid-file=${path.join(work, "mysqld.pid")}`, `--log-error=${path.join(work, "error.log")}`,
    `--tmpdir=${work}`, `--secure-file-priv=${work}`, "--character-set-server=utf8mb4", "--collation-server=utf8mb4_0900_ai_ci",
  ];
  const init = spawnSync(MYSQLD, [...common, "--initialize-insecure"], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(`isolated server: initialisation failed (${init.status}): ${readErr(work) || init.stderr}`);
  const proc = spawn(MYSQLD, common, { stdio: "ignore" });
  let exited = null;
  proc.on("exit", (code) => { exited = code ?? -1; });
  const opts = { socketPath: sock, user: "root", ...dumpConnOptions };
  let conn = null;
  for (let i = 0; i < 120 && !conn; i++) {
    if (exited !== null) throw new Error(`isolated server stopped at start (${exited}): ${readErr(work)}`);
    await new Promise((r) => setTimeout(r, 500));
    conn = await mysql.createConnection(opts).catch(() => null);
  }
  if (!conn) { proc.kill("SIGKILL"); throw new Error(`isolated server did not answer in 60 s: ${readErr(work)}`); }
  const [[v]] = await conn.query("SELECT VERSION() AS v");
  await conn.end();
  const stop = async () => {
    if (exited === null) {
      const c = await mysql.createConnection(opts).catch(() => null);
      if (c) { await c.query("SHUTDOWN").catch(() => undefined); await c.end().catch(() => undefined); }
      for (let i = 0; i < 60 && exited === null; i++) await new Promise((r) => setTimeout(r, 500));
      if (exited === null) proc.kill("SIGKILL");
    }
    fs.rmSync(work, { recursive: true, force: true });
  };
  return { opts, version: v.v, stop };
}
const readErr = (work) => { try { return fs.readFileSync(path.join(work, "error.log"), "utf8").split("\n").filter((l) => /ERROR/.test(l)).slice(-3).join(" | "); } catch { return ""; } };

/**
 * Restore check: the backup file restored on an isolated server of the same MySQL version, then every table compared
 * with the manifest (row count and content sha256). The isolated server is removed afterwards, pass or fail.
 */
export async function restoreCheck({ dir, manifest, work, afterRestore }) {
  const iso = await startIsolatedServer(work);
  try {
    if (iso.version !== manifest.mysqlVersion) throw new Error(`isolated server ${iso.version} differs from the live server ${manifest.mysqlVersion}`);
    const conn = await mysql.createConnection(iso.opts);
    try {
      const db = "restore_check";
      await conn.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4`);
      await conn.query(`USE \`${db}\``);
      const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, manifest.file)).pipe(zlib.createGunzip()), crlfDelay: Infinity });
      let stmt = "", statements = 0;
      for await (const line of rl) {
        if (!stmt && (line.startsWith("--") || !line.trim())) continue;
        stmt += (stmt ? "\n" : "") + line;
        if (line.endsWith(";")) { await conn.query(stmt); stmt = ""; statements++; }
      }
      if (stmt.trim()) throw new Error(`${manifest.file} ends in the middle of a statement`);
      const again = await dumpDatabase(conn, db, () => undefined, { withSql: false });
      const bad = [];
      for (const [t, m] of Object.entries(manifest.tables)) {
        const r = again.tables[t];
        if (!r || r.rows !== m.rows || r.sha256 !== m.sha256) bad.push(t);
      }
      for (const t of Object.keys(again.tables)) if (!manifest.tables[t]) bad.push(`${t} (extra)`);
      if (bad.length) throw new Error(`restored copy differs from the manifest in ${bad.length} tables: ${bad.slice(0, 5).join(", ")}`);
      if (again.totalRows !== manifest.totalRows) throw new Error(`restored ${again.totalRows} rows, manifest ${manifest.totalRows}`);
      // optional extra check on the restored copy while the isolated server still runs (the daily backup runs the
      // data integrity check here); it throws to fail the whole check
      const extra = afterRestore ? await afterRestore({ socketPath: iso.opts.socketPath, user: iso.opts.user, db }) : undefined;
      return { serverVersion: iso.version, statements, tables: Object.keys(again.tables).length, rows: again.totalRows, extra };
    } finally {
      await conn.end().catch(() => undefined);
    }
  } finally {
    await iso.stop();
  }
}

/** The three steps in order; writes `<name>.verified.json` beside the file only when all pass. */
export async function backupAndVerify({ url, db, dir, name, commit, work, log = () => undefined, afterRestore }) {
  const manifest = await takeBackup({ url, db, dir, name, commit });
  log(`backup: ${manifest.file}, ${manifest.bytes} bytes, ${manifest.tableCount} tables, ${manifest.totalRows} rows, sha256 ${manifest.sha256}, ${manifest.ms} ms`);
  const integ = await checkIntegrity({ url, db, dir, manifest });
  log(`integrity: the file matches its manifest (sha256) and holds all ${integ.tables} live tables`);
  const rc = await restoreCheck({ dir, manifest, work, afterRestore });
  log(`restore check: MySQL ${rc.serverVersion} (isolated, same version), ${rc.tables} tables and ${rc.rows} rows restored; every table matches (row count and content sha256)`);
  const verified = { file: manifest.file, sha256: manifest.sha256, commit, at: new Date().toISOString(), tables: rc.tables, rows: rc.rows, mysqlVersion: rc.serverVersion, ...(rc.extra ? { afterRestore: rc.extra } : {}) };
  fs.writeFileSync(path.join(dir, `${name}.verified.json`), JSON.stringify(verified, null, 1));
  return { manifest, verified };
}
