// Demo only: watches the database disk and alerts platform staff. Started in the background by the demo entrypoint.
// Every LABBIO_DB_DISK_CHECK_MIN minutes (default 60) it measures the real free space (scripts/lib/disk.mjs), logs
// "[db-disk] ... level=<ok|notice|warning|critical>", keeps the latest reading in system_settings 'db_disk_status', and
// when the level is 70% (notice), 80% (warning) or 90% (critical: deploys are refused by scripts/predeploy-gate.mjs)
// sends each admin one notification per level per day. Never touches any other data. `--once` measures one time.
import mysql from "mysql2/promise";
import { ulid } from "ulid";
import { measureDisk } from "./lib/disk.mjs";

const log = (...a) => console.log("[db-disk]", ...a);
const url = process.env.DATABASE_URL;
if (!url || process.env.LABBIO_DEMO_DATABASE !== "yes" || process.env.NODE_ENV === "production" || process.env.APP_ENV === "production") process.exit(0);
const live = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const volumeMB = Number(process.env.LABBIO_DB_VOLUME_MB || 500);
const everyMin = Math.max(10, Number(process.env.LABBIO_DB_DISK_CHECK_MIN || 60));

export async function checkOnce() {
  const conn = await mysql.createConnection({ uri: url, connectTimeout: 15000 });
  try {
    const d = await measureDisk(conn, live, volumeMB);
    const line = `${d.usedMB} of ${volumeMB} MB used (${d.pct}%), ${d.freeMB} MB free, level=${d.level}`;
    if (d.level === "critical") console.error("[db-disk] CRITICAL:", line, "- new deploys are refused");
    else if (d.level === "warning") console.warn("[db-disk] WARNING:", line);
    else log(line);
    const status = { ...d, at: new Date().toISOString() };
    await conn.query("INSERT INTO system_settings (`key`, value) VALUES ('db_disk_status', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [JSON.stringify(status)]);
    if (d.level !== "ok") {
      const [admins] = await conn.query("SELECT id FROM users WHERE role = 'admin'");
      const day = status.at.slice(0, 10);
      const priority = d.level === "notice" ? "normal" : "high";
      for (const a of admins) {
        await conn.query(
          "INSERT IGNORE INTO notifications (id, userId, type, titleAr, titleEn, bodyAr, bodyEn, link, priority, dedupeKey, scope) VALUES (?, ?, 'system_db_disk', ?, ?, ?, ?, '/admin', ?, ?, 'admin')",
          [ulid(), a.id, `قرص قاعدة البيانات ${d.pct}%: ${d.ar}`, `Database disk at ${d.pct}%: ${d.en}`,
            `المستخدم ${d.usedMB} من ${volumeMB} ميغابايت، والمتاح ${d.freeMB}.${d.level === "critical" ? " النشر الجديد ممنوع حتى تُحرَّر مساحة." : ""}`,
            `${d.usedMB} of ${volumeMB} MB used, ${d.freeMB} MB free.${d.level === "critical" ? " New deploys are refused until space is freed." : ""}`,
            priority, `db-disk:${d.level}:${day}`],
        );
      }
    }
    return d;
  } finally {
    await conn.end().catch(() => undefined);
  }
}

if (process.argv.includes("--once")) {
  await checkOnce().catch((e) => log("check failed:", e.message));
} else {
  const tick = () => checkOnce().catch((e) => log("check failed:", e.message));
  setTimeout(tick, 60_000);
  setInterval(tick, everyMin * 60_000);
}
