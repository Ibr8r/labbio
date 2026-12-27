// Real free space on the MySQL server's disk, measured by asking the disk itself: a throwaway table created with
// AUTOEXTEND_SIZE=<n>M gets an n MB file at once (real blocks, not sparse); if the disk cannot hold it, MySQL refuses
// and nothing is left behind. A short binary search finds the largest size that fits. Only a database named
// <live db>_probe is ever created and removed. The platform's volume metric and SQL's file sizes both proved wrong
// on 27 Dec 2026 (78% shown while every 1 MB write failed), so the gate and the alerts rely on this measure.

export const LEVELS = [
  { pct: 90, level: "critical", ar: "حرجة: النشر ممنوع", en: "critical: deploys blocked" },
  { pct: 80, level: "warning", ar: "تحذير", en: "warning" },
  { pct: 70, level: "notice", ar: "تنبيه مبكر", en: "early notice" },
];

export function levelOf(pct) {
  for (const l of LEVELS) if (pct >= l.pct) return l;
  return { pct: 0, level: "ok", ar: "سليم", en: "ok" };
}

const probeDb = (live) => {
  const n = `${live}_probe`.slice(0, 64);
  if (!/^[A-Za-z0-9_]+$/.test(n)) throw new Error(`unexpected database name ${n}`);
  return n;
};

/** True when the disk can hold `mbWanted` more MB right now (rounded up to 4 MB). Leaves nothing behind. */
export async function canReserve(conn, live, mbWanted) {
  const size = Math.max(4, Math.ceil(mbWanted / 4) * 4);
  const db = probeDb(live);
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${db}\``);
  } catch {
    return false;
  }
  const t = `p_${size}`;
  try {
    await conn.query(`CREATE TABLE \`${db}\`.\`${t}\` (id INT PRIMARY KEY) AUTOEXTEND_SIZE=${size}M`);
    return true;
  } catch {
    return false;
  } finally {
    await conn.query(`DROP TABLE IF EXISTS \`${db}\`.\`${t}\``).catch(() => undefined);
  }
}

/**
 * Free MB on the database disk (4 MB steps, up to `volumeMB`), and the used percentage of the volume.
 * The probe database is removed at the end.
 */
export async function measureDisk(conn, live, volumeMB) {
  let lo = 0;
  let hi = Math.min(4096, Math.ceil(volumeMB / 4) * 4) + 4;
  try {
    while (hi - lo > 4) {
      const mid = Math.floor((lo + hi) / 8) * 4 || 4;
      if (mid <= lo || mid >= hi) break;
      if (await canReserve(conn, live, mid)) lo = mid; else hi = mid;
    }
  } finally {
    await conn.query(`DROP DATABASE IF EXISTS \`${probeDb(live)}\``).catch(() => undefined);
  }
  const freeMB = lo;
  const usedMB = Math.max(0, volumeMB - freeMB);
  const pct = Math.round((usedMB / volumeMB) * 1000) / 10;
  return { freeMB, usedMB, volumeMB, pct, ...levelOf(pct) };
}
