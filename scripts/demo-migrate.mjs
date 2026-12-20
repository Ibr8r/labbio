// Demo deployments only: apply ./drizzle migrations with visible errors and retries
// (a freshly provisioned database can take a moment to accept connections).
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";

const url = process.env.DATABASE_URL;
if (!url) { console.error("[demo-migrate] DATABASE_URL missing"); process.exit(1); }
// LABBIO_DEMO_RESET=yes wipes the demo database first (e.g. after a failed first deploy).
// Only honoured on a database marked demo-only; switch it off again after one deploy.
let reset = process.env.LABBIO_DEMO_RESET === "yes";
if (reset && process.env.LABBIO_DEMO_DATABASE !== "yes") { console.error("[demo-migrate] LABBIO_DEMO_RESET needs LABBIO_DEMO_DATABASE=yes"); process.exit(1); }
for (let attempt = 1; ; attempt++) {
  let conn;
  try {
    conn = await mysql.createConnection({ uri: url, multipleStatements: true, connectTimeout: 15000 });
    if (reset) {
      const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
      if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
      await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
      await conn.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
      await conn.query(`USE \`${name}\``);
      console.log(`[demo-migrate] demo database ${name} wiped (LABBIO_DEMO_RESET=yes)`);
      reset = false;
    }
    await migrate(drizzle(conn), { migrationsFolder: "./drizzle" });
    console.log("[demo-migrate] migrations applied");
    await conn.end();
    process.exit(0);
  } catch (e) {
    await conn?.end().catch(() => {});
    const c = e?.cause ?? e;
    console.error(`[demo-migrate] attempt ${attempt} failed: ${c?.code ?? ""} ${c?.sqlMessage ?? c?.message ?? e}`.split("\n")[0]);
    if (attempt >= 10) process.exit(1);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
