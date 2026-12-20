// Demo deployments only: apply ./drizzle migrations with visible errors and retries
// (a freshly provisioned database can take a moment to accept connections).
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";

const url = process.env.DATABASE_URL;
if (!url) { console.error("[demo-migrate] DATABASE_URL missing"); process.exit(1); }
for (let attempt = 1; ; attempt++) {
  let conn;
  try {
    conn = await mysql.createConnection({ uri: url, multipleStatements: true, connectTimeout: 15000 });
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
