// Demo deployments only: maintenance of the demo MySQL server's disk, driven by LABBIO_DEMO_DB_OPS.
//
//   usage                     log the disk use of the MySQL server by database (tablespaces, binlogs, redo)
//   export=<db>[+<db>...]     write each backup copy as gzip SQL to LABBIO_DB_EXPORT_DIR (default /data/db-exports,
//                             the app's own volume, not the database disk), with a manifest: per-table row counts and
//                             content sha256, CHECKSUM TABLE values, and the sha256 of the .sql.gz file
//   verify=<db>[+<db>...]     restore each export into a fresh throwaway database <live db>_verify_<n> on the same
//                             server (refused when the free space estimate is too small), recompute every table's row
//                             count and content sha256, compare with the manifest, write <db>.verified.json, then
//                             remove the throwaway database (never the backup copy or the live database)
//   drop=<db>[+<db>...]       remove those backup copies, only when LABBIO_DEMO_DROP_CONFIRM repeats the same list,
//                             each name is a backup copy (<live db>_bak_*), never the live database, and its export,
//                             manifest and a passing restore check (<db>.verified.json) exist with a matching sha256. Nothing else is ever removed.
//
// Several ops are separated by commas, e.g. "usage,export=railway_bak_a+railway_bak_b,usage".
// Refuses outside the demo (LABBIO_DEMO_DATABASE=yes, not production). Never stops the site from starting.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import mysql from "mysql2/promise";
import { dumpConnOptions, dumpDatabase, serverUsage, listTables, mb } from "./lib/db-dump.mjs";
import { measureDisk } from "./lib/disk.mjs";

const ops = (process.env.LABBIO_DEMO_DB_OPS ?? "").trim();
const log = (...a) => console.log("[demo-db-ops]", ...a);
if (!ops) process.exit(0);
const url = process.env.DATABASE_URL;
if (!url) { log("DATABASE_URL missing"); process.exit(0); }
if (process.env.LABBIO_DEMO_DATABASE !== "yes" || process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") {
  log("refused: demo database only"); process.exit(0);
}
const dir = process.env.LABBIO_DB_EXPORT_DIR || "/data/db-exports";
const live = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const isBackup = (n) => /^[A-Za-z0-9_]+$/.test(n) && n.startsWith(`${live}_bak_`) && n !== live;

async function fileSha(file) {
  const h = crypto.createHash("sha256");
  await new Promise((res, rej) => fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", res).on("error", rej));
  return h.digest("hex");
}

async function exportOne(conn, db) {
  if (!isBackup(db)) throw new Error(`${db} is not a backup copy of ${live}`);
  const [ex] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [db]);
  if (!ex.length) throw new Error(`${db} does not exist`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${db}.sql.gz`);
  const tmp = `${file}.partial`;
  const gz = zlib.createGzip({ level: 9 });
  const outStream = fs.createWriteStream(tmp);
  gz.pipe(outStream);
  const write = (s) => (gz.write(s) ? undefined : new Promise((r) => gz.once("drain", r)));
  await write(`-- labbio demo backup export of ${db}, ${new Date().toISOString()}\n`);
  const t0 = Date.now();
  const dump = await dumpDatabase(conn, db, write);
  await new Promise((res, rej) => { outStream.on("finish", res).on("error", rej); gz.end(); });
  fs.renameSync(tmp, file);
  const checksums = {};
  for (const t of await listTables(conn, db)) {
    const [[c]] = await conn.query(`CHECKSUM TABLE \`${db}\`.\`${t}\``);
    checksums[t] = c.Checksum == null ? null : String(c.Checksum);
  }
  const manifest = {
    database: db, exportedAt: new Date().toISOString(), mysqlVersion: (await conn.query("SELECT VERSION() AS v"))[0][0].v,
    file: path.basename(file), bytes: fs.statSync(file).size, sha256: await fileSha(file),
    tableCount: Object.keys(dump.tables).length, totalRows: dump.totalRows, tables: dump.tables, checksumTable: checksums,
  };
  fs.writeFileSync(path.join(dir, `${db}.manifest.json`), JSON.stringify(manifest, null, 2));
  log(`exported ${db}: ${manifest.tableCount} tables, ${manifest.totalRows} rows, ${mb(manifest.bytes)} gz, sha256 ${manifest.sha256}, ${Date.now() - t0} ms`);
}

const volumeBytes = Number(process.env.LABBIO_DB_VOLUME_MB || 500) * 1048576;

async function verifyOne(conn, db, n) {
  const mf = path.join(dir, `${db}.manifest.json`);
  const file = path.join(dir, `${db}.sql.gz`);
  if (!fs.existsSync(mf) || !fs.existsSync(file)) throw new Error(`${db}: no export to verify`);
  const manifest = JSON.parse(fs.readFileSync(mf, "utf8"));
  const sha = await fileSha(file);
  if (sha !== manifest.sha256) throw new Error(`${db}: file sha256 ${sha} does not match the manifest ${manifest.sha256}`);
  const u = await serverUsage(conn);
  // free space measured by a real write (scripts/lib/disk.mjs): SQL file sizes and the platform metric proved wrong
  const need = (u.bySchema[db] ?? 0) * 1.3 + 16 * 1048576;
  const free = (await measureDisk(conn, live, volumeBytes / 1048576)).freeMB * 1048576;
  const mode = process.env.LABBIO_DB_VERIFY_MODE === "table" ? "table" : free >= need ? "whole" : "table";
  log(`${db}: a whole restore needs about ${mb(need)}; free about ${mb(free)} of ${mb(volumeBytes)} -> ${mode} mode`);
  if (free < 24 * 1048576) throw new Error(`${db}: under 24 MB free; nothing restored`);
  const target = `${live}_verify_${n}`.slice(0, 64);
  const [ex] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [target]);
  if (ex.length) throw new Error(`${target} exists already; refused`);
  const rconn = await mysql.createConnection({ uri: url, ...dumpConnOptions, multipleStatements: false });
  let created = false;
  try {
    await rconn.query(`CREATE DATABASE \`${target}\` CHARACTER SET utf8mb4`);
    created = true;
    await rconn.query(`USE \`${target}\``);
    const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    // whole mode: every table restored side by side. table mode (when space is short): each table is restored,
    // compared and removed before the next, so the extra space at any moment is one table.
    const perTable = mode === "table";
    const again = { tables: {}, totalRows: 0 };
    const settle = async () => {
      if (!perTable) return;
      const one = await dumpDatabase(rconn, target, () => undefined, { withSql: false });
      for (const [t, v] of Object.entries(one.tables)) { again.tables[t] = v; again.totalRows += v.rows; await rconn.query(`DROP TABLE \`${t}\``); }
    };
    let stmt = "";
    let count = 0;
    for await (const line of rl) {
      if (!stmt && (line.startsWith("--") || !line.trim())) continue;
      stmt += (stmt ? "\n" : "") + line;
      if (line.endsWith(";")) {
        if (perTable && stmt.startsWith("CREATE TABLE")) await settle();
        if (perTable && stmt.startsWith("SET FOREIGN_KEY_CHECKS=1")) { await settle(); stmt = ""; continue; }
        await rconn.query(stmt); stmt = ""; count++;
      }
    }
    if (stmt.trim()) throw new Error("export ends in the middle of a statement");
    await settle();
    if (!perTable) Object.assign(again, await dumpDatabase(rconn, target, () => undefined, { withSql: false }));
    const bad = [];
    for (const [t, v] of Object.entries(manifest.tables)) {
      const w = again.tables[t];
      if (!w || w.rows !== v.rows || w.sha256 !== v.sha256) bad.push(`${t} (${v.rows} vs ${w ? w.rows : "missing"})`);
    }
    for (const t of Object.keys(again.tables)) if (!manifest.tables[t]) bad.push(`${t} (extra)`);
    if (bad.length) throw new Error(`${db}: restore differs in ${bad.length} tables: ${bad.slice(0, 5).join(", ")}`);
    const result = { database: db, verifiedAt: new Date().toISOString(), restoredInto: target, mode, statements: count, tableCount: Object.keys(again.tables).length, totalRows: again.totalRows, sha256: sha };
    fs.writeFileSync(path.join(dir, `${db}.verified.json`), JSON.stringify(result, null, 2));
    log(`verified ${db} (${mode} mode): restored ${result.tableCount} tables, ${result.totalRows} rows into ${target}; every table matches the manifest (row count and content sha256)`);
  } finally {
    if (created) { await rconn.query(`DROP DATABASE IF EXISTS \`${target}\``).catch((e) => log(`could not remove ${target}: ${e.message}`)); log(`removed the throwaway database ${target}`); }
    await rconn.end().catch(() => undefined);
  }
}

async function dropOne(conn, db, confirmed) {
  if (!confirmed.includes(db)) throw new Error(`${db} not repeated in LABBIO_DEMO_DROP_CONFIRM`);
  if (!isBackup(db)) throw new Error(`${db} is not a backup copy of ${live}; refused`);
  const [ex] = await conn.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?", [db]);
  if (!ex.length) { log(`${db} already removed`); return; }
  const mf = path.join(dir, `${db}.manifest.json`);
  const file = path.join(dir, `${db}.sql.gz`);
  if (!fs.existsSync(mf) || !fs.existsSync(file)) throw new Error(`${db}: no export on ${dir}; refused`);
  const manifest = JSON.parse(fs.readFileSync(mf, "utf8"));
  if ((await fileSha(file)) !== manifest.sha256) throw new Error(`${db}: export file does not match its manifest; refused`);
  const vf = path.join(dir, `${db}.verified.json`);
  if (!fs.existsSync(vf) || JSON.parse(fs.readFileSync(vf, "utf8")).sha256 !== manifest.sha256) throw new Error(`${db}: no passing restore check for this export; refused`);
  const tables = await listTables(conn, db);
  if (tables.length !== manifest.tableCount) throw new Error(`${db}: ${tables.length} tables now, ${manifest.tableCount} when exported; refused`);
  await conn.query(`DROP DATABASE \`${db}\``);
  log(`removed backup copy ${db} (export kept: ${file}, sha256 ${manifest.sha256})`);
}

const conn = await mysql.createConnection({ uri: url, ...dumpConnOptions }).catch((e) => { log("FAILED to connect:", e.message); process.exit(0); });
try {
  for (const op of ops.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, arg = ""] = op.split("=");
    const list = arg.split("+").map((s) => s.trim()).filter(Boolean);
    try {
      if (name === "usage") {
        const d = await measureDisk(conn, live, Number(process.env.LABBIO_DB_VOLUME_MB || 500));
        log(`disk (measured by a real write): ${d.usedMB} of ${d.volumeMB} MB used (${d.pct}%), ${d.freeMB} MB free, level=${d.level}`);
        const u = await serverUsage(conn);
        const rows = Object.entries(u.bySchema).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${mb(v)}`);
        log(`usage (${u.source}) total≈${mb(u.total)} tablespaces=${mb(u.tablespaces)} binlogs=${mb(u.binlogs)} (${u.binlogFiles} files) redo=${mb(u.redo)} temp=${mb(u.tmp)}`);
        log(`usage by database: ${rows.join(" | ")}`);
        const [dbs] = await conn.query("SELECT schema_name AS s FROM information_schema.schemata ORDER BY schema_name");
        log(`databases: ${dbs.map((r) => r.s ?? r.SCHEMA_NAME).join(", ")}`);
      } else if (name === "export") {
        for (const db of list) await exportOne(conn, db).catch((e) => log(`FAILED export ${db}: ${e.message}`));
      } else if (name === "verify") {
        let n = 1;
        for (const db of list) await verifyOne(conn, db, n++).catch((e) => log(`FAILED verify ${db}: ${e.message}`));
      } else if (name === "drop") {
        const confirmed = (process.env.LABBIO_DEMO_DROP_CONFIRM ?? "").split("+").map((s) => s.trim());
        for (const db of list) await dropOne(conn, db, confirmed).catch((e) => log(`FAILED drop ${db}: ${e.message}`));
      } else log(`unknown op ${name}`);
    } catch (e) {
      log(`FAILED ${op}: ${e.message}`);
    }
  }
} finally {
  await conn.end().catch(() => undefined);
}
