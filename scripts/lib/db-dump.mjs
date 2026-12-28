// Shared by the demo database tools: a plain SQL dump of one MySQL database, written line by line, with a
// per-table content fingerprint (row count + sha256 over every row as written) so a restored copy can be
// compared with its source on any MySQL version, independent of CHECKSUM TABLE internals.
import crypto from "node:crypto";
import mysql from "mysql2/promise";

/** Connection options that return every value as the text MySQL holds (no float/date/JSON reinterpretation). */
export const dumpConnOptions = {
  multipleStatements: false,
  connectTimeout: 15000,
  dateStrings: true,
  supportBigNumbers: true,
  bigNumberStrings: true,
  decimalNumbers: false,
  typeCast(field, next) {
    if (field.type === "JSON") return field.string("utf8");
    if (field.type === "FLOAT" || field.type === "DOUBLE") return field.string();
    return next();
  },
};

const ident = (s) => {
  if (!/^[A-Za-z0-9_$]+$/.test(s)) throw new Error(`unexpected identifier ${s}`);
  return "`" + s + "`";
};

/** The base tables of `db`, sorted. */
export async function listTables(conn, db) {
  const [rows] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name", [db]);
  return rows.map((r) => r.t ?? r.TABLE_NAME);
}

/**
 * Dumps `db`. `write(line)` receives SQL text (may return a promise). Returns
 * { tables: { name: { rows, sha256 } }, totalRows }.
 * The fingerprint covers the stored (non-generated) columns, in primary-key order (or all columns when no key).
 */
export async function dumpDatabase(conn, db, write, { withSql = true, batch = 200 } = {}) {
  const tables = await listTables(conn, db);
  const out = { tables: {}, totalRows: 0 };
  if (withSql) await write("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\nSET UNIQUE_CHECKS=0;\nSET SESSION sql_mode='NO_AUTO_VALUE_ON_ZERO';\n");
  for (const t of tables) {
    const [cols] = await conn.query(
      "SELECT column_name AS c, extra AS x, column_key AS k FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
      [db, t],
    );
    const stored = cols.filter((c) => !/GENERATED/i.test(String(c.x ?? c.EXTRA ?? ""))).map((c) => c.c ?? c.COLUMN_NAME);
    const [pkRows] = await conn.query(
      "SELECT column_name AS c FROM information_schema.key_column_usage WHERE table_schema = ? AND table_name = ? AND constraint_name = 'PRIMARY' ORDER BY ordinal_position",
      [db, t],
    );
    const order = (pkRows.length ? pkRows.map((r) => r.c ?? r.COLUMN_NAME) : stored).map(ident).join(", ");
    if (withSql) {
      const [[ddl]] = await conn.query(`SHOW CREATE TABLE ${ident(db)}.${ident(t)}`);
      await write(`\n${ddl["Create Table"]};\n`);
    }
    const hash = crypto.createHash("sha256");
    const colList = stored.map(ident).join(", ");
    let rows = 0;
    let pending = [];
    const flush = async () => {
      if (!pending.length) return;
      if (withSql) await write(`INSERT INTO ${ident(t)} (${colList}) VALUES\n${pending.join(",\n")};\n`);
      pending = [];
    };
    // stream rows in key order, one page at a time, to keep memory flat
    const page = 2000;
    for (let offset = 0; ; offset += page) {
      const [data] = await conn.query(`SELECT ${colList} FROM ${ident(db)}.${ident(t)} ORDER BY ${order} LIMIT ${page} OFFSET ${offset}`);
      for (const r of data) {
        const tuple = "(" + stored.map((c) => mysql.escape(r[c])).join(",") + ")";
        hash.update(tuple + "\n");
        pending.push(tuple);
        rows++;
        if (pending.length >= batch) await flush();
      }
      if (data.length < page) break;
    }
    await flush();
    out.tables[t] = { rows, sha256: hash.digest("hex") };
    out.totalRows += rows;
  }
  if (withSql) await write("\nSET FOREIGN_KEY_CHECKS=1;\nSET UNIQUE_CHECKS=1;\n");
  return out;
}

/**
 * Disk use of the MySQL server as far as SQL can see it: every InnoDB tablespace file, grouped by database,
 * plus binary logs and the redo log capacity. Sizes in bytes.
 */
export async function serverUsage(conn) {
  const bySchema = {};
  let tablespaces = 0;
  let ts;
  let source = "innodb_tablespaces";
  try {
    [ts] = await conn.query("SELECT name AS n, file_size AS f, allocated_size AS a FROM information_schema.innodb_tablespaces");
  } catch {
    // without the PROCESS privilege: table sizes as information_schema reports them (data + indexes + free)
    source = "tables";
    const [rows] = await conn.query("SELECT table_schema AS s, SUM(data_length + index_length + data_free) AS b FROM information_schema.tables WHERE table_type = 'BASE TABLE' GROUP BY table_schema");
    ts = rows.map((r) => ({ n: `${r.s ?? r.TABLE_SCHEMA}/*`, a: Number(r.b ?? 0) }));
  }
  for (const r of ts) {
    const name = String(r.n ?? r.NAME);
    const size = Number(r.a ?? r.ALLOCATED_SIZE ?? r.f ?? 0);
    const schema = name.includes("/") ? name.split("/")[0] : `(system) ${name}`;
    bySchema[schema] = (bySchema[schema] ?? 0) + size;
    tablespaces += size;
  }
  let binlogs = 0, binlogFiles = 0;
  try {
    const [bl] = await conn.query("SHOW BINARY LOGS");
    for (const b of bl) { binlogs += Number(b.File_size ?? 0); binlogFiles++; }
  } catch { binlogs = null; }
  let redo = null;
  try { const [[v]] = await conn.query("SELECT @@innodb_redo_log_capacity AS r"); redo = Number(v.r); } catch { redo = null; }
  let tmp = null;
  try {
    const [[v]] = await conn.query("SELECT SUM(total_extents * extent_size) AS s FROM information_schema.files WHERE file_type = 'TEMPORARY'");
    tmp = Number(v.s ?? 0);
  } catch { tmp = null; }
  const total = tablespaces + (binlogs ?? 0) + (redo ?? 0) + (tmp ?? 0);
  return { source, bySchema, tablespaces, binlogs, binlogFiles, redo, tmp, total };
}

export const mb = (n) => (n == null ? "?" : (n / 1048576).toFixed(1) + " MB");
