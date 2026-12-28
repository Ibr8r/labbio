// Space on the MySQL server's disk, measured without writing anything (owner decision, 27 Dec 2026: no test writes on
// a full disk). Used space is the sum of the files MySQL itself reports:
//   - every InnoDB data file (information_schema.files: system, undo, temporary, mysql.ibd and one file per table;
//     information_schema.innodb_tablespaces.allocated_size where readable, which counts real blocks)
//   - session temporary tablespaces, the redo log capacity, binary logs when binary logging is on
//   - LABBIO_DB_UNSEEN_MB for the files SQL cannot see: the doublewrite files and a few small ones
//     (Railway demo, from the volume's file listing on 27 Dec 2026: #ib_16384_0.dblwr 8 MiB + #ib_16384_1.dblwr 16 MiB
//     + performance_schema .sdi files 1.5 MiB + certificates; 26 MiB)
// Capacity is what MySQL can actually fill, LABBIO_DB_USABLE_MB: a 500 MB volume loses its journal, metadata and the
// 5% reserved for root to the filesystem. Calibrated on 27 Dec 2026: the files totalled 416 MiB (436,152,892 bytes)
// when a 4 MiB file still fitted and an 8 MiB one did not, so MySQL can fill about 422 MiB.
// Neither the platform's volume metric (bytes stored, 395 MB that day) nor the volume size can be used for this.

export const LEVELS = [
  { min: 90, level: "critical", ar: "حرجة: النشر ممنوع", en: "critical: deploys blocked" },
  { min: 80, level: "warning", ar: "تحذير", en: "warning" },
  { min: 70, level: "notice", ar: "تنبيه مبكر", en: "early notice" },
];

export function levelOf(pct) {
  for (const l of LEVELS) if (pct >= l.min) return l;
  return { min: 0, level: "ok", ar: "سليم", en: "ok" };
}

const MiB = 1048576;
const num = (v) => Number(v ?? 0) || 0;

/** Bytes of the server's files as MySQL reports them, by part. Read-only. */
export async function mysqlFiles(conn) {
  const parts = { tablespaces: 0, sessionTemp: 0, redo: 0, binlogs: 0 };
  // exact block counts per tablespace when readable (needs PROCESS), else the file sizes from information_schema.files
  const allocated = new Map();
  try {
    const [rows] = await conn.query("SELECT name AS n, allocated_size AS a, file_size AS f FROM information_schema.innodb_tablespaces");
    for (const r of rows) allocated.set(String(r.n ?? r.NAME), Math.max(num(r.a ?? r.ALLOCATED_SIZE), num(r.f ?? r.FILE_SIZE)));
  } catch { /* fall back to information_schema.files */ }
  const [files] = await conn.query("SELECT tablespace_name AS t, file_type AS k, total_extents * extent_size AS s, initial_size AS i FROM information_schema.files WHERE engine = 'InnoDB'");
  for (const f of files) {
    const name = String(f.t ?? f.TABLESPACE_NAME);
    parts.tablespaces += allocated.get(name) ?? Math.max(num(f.s), num(f.i));
  }
  try {
    const [[v]] = await conn.query("SELECT COALESCE(SUM(size), 0) AS s FROM information_schema.innodb_session_temp_tablespaces");
    parts.sessionTemp = num(v.s ?? v.S);
  } catch { /* none */ }
  const [[g]] = await conn.query("SELECT @@innodb_redo_log_capacity AS r, @@log_bin AS b");
  parts.redo = num(g.r);
  if (num(g.b) === 1) {
    try {
      const [bl] = await conn.query("SHOW BINARY LOGS");
      for (const b of bl) parts.binlogs += num(b.File_size);
    } catch { parts.binlogs = null; }
  }
  return parts;
}

/**
 * Used and free MiB on the database disk, and the used percentage of what MySQL can fill. Writes nothing.
 * `opts.usableMB` and `opts.unseenMB` default to LABBIO_DB_USABLE_MB (422) and LABBIO_DB_UNSEEN_MB (26).
 */
export async function measureDisk(conn, _live, opts = {}) {
  const setting = (v, d) => (v == null || String(v).trim() === "" || !Number.isFinite(Number(v)) ? d : Number(v));
  const usableMB = setting(opts.usableMB ?? process.env.LABBIO_DB_USABLE_MB, 422);
  const unseenMB = setting(opts.unseenMB ?? process.env.LABBIO_DB_UNSEEN_MB, 26);
  if (usableMB <= 0) throw new Error("LABBIO_DB_USABLE_MB must be above 0");
  const parts = await mysqlFiles(conn);
  if (parts.binlogs == null) throw new Error("binary logging is on but the binary logs cannot be listed: disk use unknown");
  const seen = parts.tablespaces + parts.sessionTemp + parts.redo + parts.binlogs;
  const usedMB = Math.round((seen / MiB + unseenMB) * 10) / 10;
  const freeMB = Math.max(0, Math.round((usableMB - usedMB) * 10) / 10);
  const pct = Math.round((usedMB / usableMB) * 1000) / 10;
  return { method: "mysql-files", usedMB, freeMB, usableMB, unseenMB, pct, parts, ...levelOf(pct) };
}
