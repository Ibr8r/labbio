#!/usr/bin/env node
// Production migration step (Railway pre-deploy command, or by hand): applies ./drizzle migrations,
// then the base seed (insert-only catalog, pages and settings; never demo data).
//  - refuses if a pending migration contains a destructive statement (scripts/release-preflight.mjs status)
//  - retries while a fresh database starts accepting connections
// Backups: keep the database provider's automated backups / point-in-time recovery on (RDS: 7–35 days).
// For a release with data already in production, prefer scripts/release-production.sh (backup + rehearsal first).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";

const url = process.env.DATABASE_URL;
if (!url) { console.error("[migrate] DATABASE_URL missing"); process.exit(1); }

for (let attempt = 1; ; attempt++) {
  try {
    const c = await mysql.createConnection({ uri: url, connectTimeout: 15000 });
    await c.query("SELECT 1");
    await c.end();
    break;
  } catch (e) {
    if (attempt >= 10) { console.error(`[migrate] database not reachable: ${e?.code ?? e?.message}`); process.exit(1); }
    console.log(`[migrate] waiting for the database (${attempt}/10)...`);
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
}

const check = spawnSync(process.execPath, ["scripts/release-preflight.mjs", "status"], { stdio: "inherit", env: process.env });
if (check.status !== 0) { console.error("[migrate] refused: a pending migration needs a reviewed release (docs/release-runbook-ar.md)"); process.exit(1); }

const conn = await mysql.createConnection({ uri: url, multipleStatements: true, connectTimeout: 15000 });
await migrate(drizzle(conn), { migrationsFolder: "./drizzle" });
await conn.end();
console.log("[migrate] migrations applied");

if (process.env.LABBIO_SKIP_BASE_SEED !== "1") {
  const seed = existsSync("dist/seed.js") ? [process.execPath, ["dist/seed.js"]] : ["pnpm", ["-s", "seed"]];
  const r = spawnSync(seed[0], seed[1], { stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
  if (r.status !== 0) { console.error("[migrate] base seed failed"); process.exit(1); }
}
