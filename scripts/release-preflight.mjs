#!/usr/bin/env node
/**
 * Read-only release checks for the database in DATABASE_URL. It only runs SELECT / SHOW queries.
 *
 *   node scripts/release-preflight.mjs status                  pending migrations + a scan of their SQL
 *   node scripts/release-preflight.mjs snapshot <file.json>     row count and a checksum of every column, per table
 *   node scripts/release-preflight.mjs compare <before.json>    after migrating: every row and every column that
 *                                                              existed before is unchanged (new columns are ignored)
 *        [--allow t1,t2]   tables the base seed is expected to touch (catalog, audit log): reported, not failed,
 *                          as long as no row disappears
 *
 * Use it around `pnpm db:backup` and `pnpm db:migrate` (see docs/release-runbook-ar.md). It never prints the URL.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mysql = require("mysql2/promise");

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(2); }
const [cmd, file] = process.argv.slice(2);
if (!["status", "snapshot", "compare"].includes(cmd ?? "") || (cmd !== "status" && !file)) {
  console.error("usage: release-preflight.mjs status | snapshot <file.json> | compare <before.json>");
  process.exit(2);
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const conn = await mysql.createConnection({ uri: url, multipleStatements: false });
// belt and braces: this session cannot write even if a query here were wrong
await conn.query("SET SESSION TRANSACTION READ ONLY");
await conn.query("START TRANSACTION READ ONLY");
const db = (await conn.query("SELECT DATABASE() AS d"))[0][0].d;

const REVIEWED = existsSync(path.join(root, "drizzle/reviewed.json")) ? JSON.parse(readFileSync(path.join(root, "drizzle/reviewed.json"), "utf8")) : {};
const DANGER = /\b(DROP\s+(TABLE|COLUMN|INDEX|DATABASE)|TRUNCATE|DELETE\s+FROM|RENAME\s+(TABLE|COLUMN)|MODIFY\s+COLUMN|CHANGE\s+COLUMN|ALTER\s+COLUMN)\b/i;

async function tables() {
  const [rows] = await conn.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name", [db]);
  return rows.map((r) => r.t ?? r.T ?? r.TABLE_NAME);
}
async function columns(t) {
  const [rows] = await conn.query("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position", [db, t]);
  return rows.map((r) => r.c ?? r.C ?? r.COLUMN_NAME);
}
const q = (id) => "`" + String(id).replace(/`/g, "``") + "`";

async function fingerprint(t, cols) {
  // order-independent checksum of the listed columns over all rows
  const expr = cols.map((c) => `COALESCE(CAST(${q(c)} AS CHAR), '\\0')`).join(", '|', ");
  const [rows] = await conn.query(`SELECT COUNT(*) AS n, COALESCE(SUM(CRC32(CONCAT(${expr}))), 0) AS s, COALESCE(BIT_XOR(CRC32(CONCAT(${expr}))), 0) AS x FROM ${q(t)}`);
  return { rows: Number(rows[0].n), sum: String(rows[0].s), xor: String(rows[0].x) };
}

if (cmd === "status") {
  const journal = JSON.parse(readFileSync(path.join(root, "drizzle/meta/_journal.json"), "utf8")).entries;
  const all = await tables();
  let applied = [];
  if (all.includes("__drizzle_migrations")) {
    const [rows] = await conn.query("SELECT created_at FROM __drizzle_migrations ORDER BY created_at");
    applied = rows.map((r) => Number(r.created_at));
  }
  const pending = journal.filter((e) => !applied.includes(Number(e.when)));
  console.log(`database: ${db}`);
  console.log(`tables: ${all.length} · migrations applied: ${applied.length} of ${journal.length}`);
  let bad = 0;
  for (const e of pending) {
    const sql = readFileSync(path.join(root, "drizzle", `${e.tag}.sql`), "utf8");
    const stmts = sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    // an index change a person reviewed (drizzle/reviewed.json) passes; a table, column or row never does
    const reviewed = new Set((REVIEWED[e.tag] ?? []).map((r) => r.statement.trim()));
    const indexOnly = (s) => /^ALTER TABLE\s+`[^`]+`\s+DROP INDEX\s+`[^`]+`;?$/i.test(s.trim());
    const accepted = stmts.filter((s) => DANGER.test(s) && indexOnly(s) && reviewed.has(s.trim()) && stmts.some((x) => /\bADD\s+(CONSTRAINT\s+`[^`]+`\s+)?UNIQUE\b|\bCREATE\s+(UNIQUE\s+)?INDEX\b/i.test(x)));
    const danger = stmts.filter((s) => DANGER.test(s) && !accepted.includes(s));
    // data backfills are fine but are listed, so a person reads them (ON UPDATE timestamps, row counts)
    const backfill = stmts.filter((s) => /^(UPDATE|INSERT)\b/i.test(s));
    // a new NOT NULL column without a default fails on a table that already has rows
    const notNullNoDefault = stmts.filter((s) => /^ALTER TABLE/i.test(s) && /\bADD\b/i.test(s) && /NOT NULL/i.test(s) && !/DEFAULT/i.test(s));
    bad += danger.length + notNullNoDefault.length;
    console.log(`pending ${e.tag}: ${stmts.length} statements${backfill.length ? ` · ${backfill.length} data backfill` : ""}${danger.length ? ` · ${danger.length} DESTRUCTIVE` : ""}${notNullNoDefault.length ? ` · ${notNullNoDefault.length} NOT NULL without default` : ""}`);
    for (const s of [...danger, ...notNullNoDefault]) console.log(`   ! ${s.slice(0, 160)}`);
    for (const s of backfill) console.log(`   · ${s.replace(/\s+/g, " ").slice(0, 160)}`);
    for (const s of accepted) console.log(`   ✓ reviewed (index only): ${s.slice(0, 140)}`);
  }
  if (!pending.length) console.log("no pending migrations");
  console.log(bad ? `RESULT: ${bad} statement(s) need review before migrating` : "RESULT: pending migrations only add tables, columns and indexes");
  await conn.end();
  process.exit(bad ? 1 : 0);
}

if (cmd === "snapshot") {
  if (existsSync(file)) { console.error(`${file} exists; refusing to overwrite`); process.exit(2); }
  const out = { database: db, takenAt: new Date().toISOString(), tables: {} };
  for (const t of await tables()) {
    const cols = await columns(t);
    out.tables[t] = { columns: cols, ...(await fingerprint(t, cols)) };
  }
  writeFileSync(file, JSON.stringify(out, null, 1));
  const n = Object.values(out.tables).reduce((a, t) => a + t.rows, 0);
  console.log(`snapshot of ${db}: ${Object.keys(out.tables).length} tables, ${n} rows -> ${file}`);
  await conn.end();
  process.exit(0);
}

if (cmd === "compare") {
  const before = JSON.parse(readFileSync(file, "utf8"));
  const ai = process.argv.indexOf("--allow");
  const allow = new Set(ai > 0 ? (process.argv[ai + 1] ?? "").split(",").filter(Boolean) : []);
  const now = await tables();
  let problems = 0, checked = 0;
  for (const [t, b] of Object.entries(before.tables)) {
    if (t === "__drizzle_migrations") continue; // grows by design
    if (!now.includes(t)) { console.log(`MISSING TABLE ${t}`); problems++; continue; }
    const cols = await columns(t);
    const gone = b.columns.filter((c) => !cols.includes(c));
    if (gone.length) { console.log(`MISSING COLUMNS ${t}: ${gone.join(", ")}`); problems++; continue; }
    const f = await fingerprint(t, b.columns);
    checked += f.rows;
    if (f.rows !== b.rows || f.sum !== b.sum || f.xor !== b.xor) {
      const expected = allow.has(t) && f.rows >= b.rows;
      console.log(`${expected ? "EXPECTED" : "CHANGED"} ${t}: rows ${b.rows} -> ${f.rows}${f.sum !== b.sum || f.xor !== b.xor ? ", values differ" : ""}`);
      if (!expected) problems++;
    }
  }
  const added = now.filter((t) => !(t in before.tables));
  console.log(`compared ${Object.keys(before.tables).length} tables, ${checked} rows; new tables: ${added.length}`);
  console.log(problems ? `RESULT: ${problems} table(s) differ from the snapshot` : "RESULT: every row and column that existed before is unchanged");
  await conn.end();
  process.exit(problems ? 1 : 0);
}
