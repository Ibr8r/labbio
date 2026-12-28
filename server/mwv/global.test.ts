/**
 * MWV — DB-GLOBAL: after every other MWV suite has run on the same database, every integrity rule holds over ALL of
 * it (not only the requests of one scenario). Run last and alone: `pnpm test:mwv` does that. On a database without the
 * MWV scenarios it fails instead of passing on nothing.
 */
import { sql } from "drizzle-orm";
import { expect } from "vitest";
import { checkInvariants, RULE_COUNT } from "../testkit/invariants";
import { beforeAll } from "vitest";
import { db, mwvIt, openDb, suite } from "../testkit/harness";

beforeAll(async () => { if (process.env.LABBIO_INTEGRATION === "1") await openDb(); });

suite("MWV whole database", () => {
  mwvIt("DB-GLOBAL", async ({ actual }) => {
    const [[row]] = (await db().execute(sql`SELECT COUNT(*) AS n, SUM(status IN ('awarded','partially_awarded','completed','closed')) AS awarded FROM service_requests`)) as unknown as [[{ n: number; awarded: number }]];
    const n = Number(row.n), awarded = Number(row.awarded ?? 0);
    expect(n, "run after the other MWV suites, on the same database").toBeGreaterThanOrEqual(30);
    const problems = await checkInvariants();
    actual(`${RULE_COUNT} rules over the whole database: ${n} requests (${awarded} awarded or later); breaches: ${problems.length ? problems.slice(0, 5).map((p) => JSON.stringify(p)).join(" | ") : "none"}`);
    expect(problems).toEqual([]);
  }, 600_000);
});
