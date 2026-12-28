// D1, run once in a temporary Railway service beside the demo (never in the site service; the site is not redeployed).
// Proves that the gzip SQL exports on the site's volume (/data/db-exports, which only the site can read) restore
// correctly, then removes the old in-database backups the owner approved, and only those.
//
// For each backup named in RECHECK_SPEC (JSON: [{db, sha256, exportedAt, ms, tableCount, totalRows}], copied from the
// export's manifest and its log line):
//   1. dump the backup database again from the demo server, read-only (same code and image as the export)
//   2. rebuild the export byte for byte: the only part not taken from the data is the header timestamp, written just
//      before the dump began (about exportedAt - ms); try every millisecond around it until the gzip file's sha256 equals
//      the manifest's. A match means this is the very file on /data.
//   3. restore that file into an isolated, empty MySQL server (RECHECK_ISO_URL), compare every table with the source
//      (row count and content sha256) and the totals with the manifest
// Only when every backup passes and RECHECK_DROP_CONFIRM repeats the list exactly: DROP DATABASE of those backups on the
// demo server. Then the database disk is measured without writing and the live database is checked (same tables, rows).
// Prints "[recheck] RESULT {...}" and stays idle (answering /api/health) so the logs can be read; the service is then deleted.
import http from "node:http";
import zlib from "node:zlib";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { dumpConnOptions, dumpDatabase, listTables } from "./lib/db-dump.mjs";
import { measureDisk } from "./lib/disk.mjs";

const log = (...a) => console.log("[recheck]", ...a);
if (process.env.PORT) http.createServer((_q, r) => { r.writeHead(200); r.end("ok"); }).listen(Number(process.env.PORT));
const idle = () => setInterval(() => undefined, 1 << 30);

const result = { startedAt: new Date().toISOString(), backups: {}, dropped: [], ok: false };
const finish = (code, why) => {
  if (why) result.error = why;
  result.finishedAt = new Date().toISOString();
  log("RESULT", JSON.stringify(result));
  if (process.env.PORT) { process.exitCode = code; idle(); } else process.exit(code);
};

try {
  if (process.env.LABBIO_DEMO_DATABASE !== "yes") throw new Error("LABBIO_DEMO_DATABASE is not yes");
  const srcUrl = process.env.DATABASE_URL;
  const isoUrl = process.env.RECHECK_ISO_URL;
  if (!srcUrl || !isoUrl) throw new Error("DATABASE_URL and RECHECK_ISO_URL are required");
  const live = decodeURIComponent(new URL(srcUrl).pathname.replace(/^\//, ""));
  const spec = JSON.parse(process.env.RECHECK_SPEC || "[]");
  if (!spec.length) throw new Error("RECHECK_SPEC is empty");
  for (const s of spec) {
    if (!s.db.startsWith(`${live}_bak_`) || !/^[A-Za-z0-9_]+$/.test(s.db)) throw new Error(`${s.db} is not a backup copy of ${live}`);
    if (!/^[0-9a-f]{64}$/.test(s.sha256) || !s.exportedAt || !(s.ms >= 0)) throw new Error(`incomplete spec for ${s.db}`);
  }
  const windowMs = Number(process.env.RECHECK_WINDOW_MS || 4000);

  const src = await mysql.createConnection({ uri: srcUrl, ...dumpConnOptions });
  await src.query("SET SESSION TRANSACTION READ ONLY");
  const iso = await mysql.createConnection({ uri: isoUrl, ...dumpConnOptions });
  const [[isoV]] = await iso.query("SELECT VERSION() AS v");
  const [[srcV]] = await src.query("SELECT VERSION() AS v");
  log(`demo server ${srcV.v}, isolated server ${isoV.v}`);
  if (isoV.v !== srcV.v) throw new Error(`isolated server ${isoV.v} differs from the demo server ${srcV.v}`);

  // the live database before anything: tables and row counts
  const snapshot = async () => {
    const out = {};
    for (const t of await listTables(src, live)) { const [[c]] = await src.query(`SELECT COUNT(*) AS n FROM \`${live}\`.\`${t}\``); out[t] = Number(c.n); }
    return out;
  };
  const before = await snapshot();
  log(`live database ${live}: ${Object.keys(before).length} tables, ${Object.values(before).reduce((a, b) => a + b, 0)} rows`);

  for (const s of spec) {
    const r = (result.backups[s.db] = { ok: false });
    // 1. dump again, read-only
    const parts = [];
    const dump = await dumpDatabase(src, s.db, (x) => { parts.push(Buffer.from(x)); });
    const body = Buffer.concat(parts);
    r.tables = Object.keys(dump.tables).length; r.rows = dump.totalRows;
    if (r.tables !== s.tableCount || r.rows !== s.totalRows) throw new Error(`${s.db}: ${r.tables} tables / ${r.rows} rows now, manifest ${s.tableCount} / ${s.totalRows}`);
    // 2. rebuild the file byte for byte
    const center = Date.parse(s.exportedAt) - s.ms;
    let gz = null;
    let tries = 0;
    for (let d = 0; d <= windowMs && !gz; d++) {
      for (const off of d === 0 ? [0] : [-d, d]) {
        const header = `-- labbio demo backup export of ${s.db}, ${new Date(center + off).toISOString()}\n`;
        const candidate = zlib.gzipSync(Buffer.concat([Buffer.from(header), body]), { level: 9 });
        tries++;
        if (crypto.createHash("sha256").update(candidate).digest("hex") === s.sha256) { gz = candidate; r.headerTime = new Date(center + off).toISOString(); break; }
      }
    }
    if (!gz) throw new Error(`${s.db}: no rebuild matched the file's sha256 within ${windowMs} ms (${tries} tries); the backup or the file differs`);
    r.fileSha256 = s.sha256; r.fileBytes = gz.length; r.tries = tries;
    log(`${s.db}: the export file rebuilt byte for byte (sha256 ${s.sha256}, ${gz.length} bytes, header ${r.headerTime}, ${tries} tries)`);
    // 3. restore the file into the isolated server and compare every table
    await iso.query(`DROP DATABASE IF EXISTS \`${s.db}\``);
    await iso.query(`CREATE DATABASE \`${s.db}\` CHARACTER SET utf8mb4`);
    await iso.query(`USE \`${s.db}\``);
    let stmt = ""; let count = 0;
    for (const line of zlib.gunzipSync(gz).toString("utf8").split("\n")) {
      if (!stmt && (line.startsWith("--") || !line.trim())) continue;
      stmt += (stmt ? "\n" : "") + line;
      if (line.endsWith(";")) { await iso.query(stmt); stmt = ""; count++; }
    }
    if (stmt.trim()) throw new Error(`${s.db}: the file ends in the middle of a statement`);
    const again = await dumpDatabase(iso, s.db, () => undefined, { withSql: false });
    const bad = [];
    for (const [t, v] of Object.entries(dump.tables)) {
      const w = again.tables[t];
      if (!w || w.rows !== v.rows || w.sha256 !== v.sha256) bad.push(t);
    }
    for (const t of Object.keys(again.tables)) if (!dump.tables[t]) bad.push(`${t} (extra)`);
    if (bad.length) throw new Error(`${s.db}: restored copy differs in ${bad.length} tables: ${bad.slice(0, 5).join(", ")}`);
    r.restored = { statements: count, tables: Object.keys(again.tables).length, rows: again.totalRows };
    r.ok = true;
    log(`${s.db}: restored ${r.restored.tables} tables, ${r.restored.rows} rows on the isolated server; every table matches (row count and content sha256)`);
  }

  // removal, only when every check passed and the list is confirmed exactly
  const names = spec.map((s) => s.db);
  const confirm = (process.env.RECHECK_DROP_CONFIRM || "").split(",").map((x) => x.trim()).filter(Boolean);
  const mayDrop = Object.values(result.backups).every((b) => b.ok) && confirm.length === names.length && names.every((n) => confirm.includes(n));
  if (mayDrop) {
    const rw = await mysql.createConnection({ uri: srcUrl, connectTimeout: 15000 });
    try {
      for (const n of names) {
        if (n === live || !n.startsWith(`${live}_bak_`)) throw new Error(`refusing to drop ${n}`);
        await rw.query(`DROP DATABASE \`${n}\``);
        result.dropped.push(n);
        log(`dropped ${n} from the demo server`);
      }
    } finally { await rw.end().catch(() => undefined); }
  } else log("nothing dropped (RECHECK_DROP_CONFIRM does not repeat the list, or a check failed)");

  // after: disk measured without writing, live database unchanged in shape
  const disk = await measureDisk(src, live);
  result.disk = { usedMB: disk.usedMB, freeMB: disk.freeMB, usableMB: disk.usableMB, pct: disk.pct, level: disk.level };
  log(`database disk: ${disk.usedMB} of ${disk.usableMB} MB MySQL can fill (${disk.pct}%), ${disk.freeMB} MB free, level ${disk.level}`);
  const after = await snapshot();
  const missing = Object.keys(before).filter((t) => !(t in after));
  const changed = Object.keys(before).filter((t) => t in after && after[t] !== before[t]).map((t) => `${t} ${before[t]}->${after[t]}`);
  result.live = { tables: Object.keys(after).length, rows: Object.values(after).reduce((a, b) => a + b, 0), missingTables: missing, rowChanges: changed };
  if (missing.length) throw new Error(`live database lost tables: ${missing.join(", ")}`);
  const [schemas] = await src.query("SELECT schema_name AS s FROM information_schema.schemata WHERE schema_name LIKE ? ORDER BY 1", [`${live}%`]);
  result.databases = schemas.map((x) => x.s ?? x.SCHEMA_NAME);
  log(`live database: ${result.live.tables} tables, ${result.live.rows} rows; rows changed by normal use meanwhile: ${changed.length ? changed.join(", ") : "none"}`);
  log(`databases now: ${result.databases.join(", ")}`);
  await src.end(); await iso.end();
  result.ok = true;
  finish(0);
} catch (e) {
  finish(1, e.message);
}
