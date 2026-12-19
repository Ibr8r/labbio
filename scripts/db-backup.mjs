#!/usr/bin/env node
/**
 * Back up the database named in DATABASE_URL to backups/<db>-<timestamp>.sql.gz using mysqldump.
 * Run this before `pnpm db:migrate` on any shared or production database:
 *   DATABASE_URL=mysql://user:pass@host:3306/db pnpm db:backup
 * The password is passed through the MYSQL_PWD environment variable, never on the command line.
 */
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { createGzip } from "node:zlib";
import path from "node:path";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
const u = new URL(url);
const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
if (!db) {
  console.error("DATABASE_URL has no database name");
  process.exit(1);
}
const dir = path.resolve(process.env.BACKUP_DIR || "backups");
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = path.join(dir, `${db}-${stamp}.sql.gz`);
const args = ["--single-transaction", "--quick", "--routines", "--no-tablespaces", "--set-gtid-purged=OFF", "-h", u.hostname, "-P", u.port || "3306", "-u", decodeURIComponent(u.username), db];
if (u.searchParams.get("ssl") || u.searchParams.get("sslmode")) args.unshift("--ssl-mode=REQUIRED");

const child = spawn("mysqldump", args, { env: { ...process.env, MYSQL_PWD: decodeURIComponent(u.password) }, stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
child.stderr.on("data", (d) => { stderr += d; });
const out = createWriteStream(file);
child.stdout.pipe(createGzip()).pipe(out);
child.on("error", (e) => {
  console.error(`mysqldump could not start (${e.message}). Install the MySQL client tools.`);
  process.exit(1);
});
child.on("close", (code) => {
  // Some servers reject --set-gtid-purged; the warning is harmless, real failures exit non-zero.
  if (code !== 0) {
    console.error(`Backup failed (exit ${code}): ${stderr.trim().slice(0, 500)}`);
    process.exit(1);
  }
  out.on("finish", () => console.log(`Backup written: ${file}`));
});
