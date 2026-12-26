/**
 * P11 — one definition of a demo or test account, used by the market index and by AI price guidance.
 * An account is demo/test when it was CREATED as one: by the demo seeders (loginMethod "demo", openId "demo:…"),
 * by `seed.ts --demo` (openId "seed-demo-…"), by `seed.ts --test` (openId "seed-test-…"), or by the test suites
 * (loginMethod "test"). The email domain is deliberately NOT a marker (owner decision): anyone could register with it.
 * Their transactions never reach the "live" dataset or the price guidance.
 */
import { sql, type SQL } from "drizzle-orm";

export const DEMO_MARKERS = [
  { key: "login_demo", where: "loginMethod = 'demo'" },
  { key: "login_test", where: "loginMethod = 'test'" },
  { key: "openid_demo", where: "openId LIKE 'demo:%'" },
  { key: "openid_seed_demo", where: "openId LIKE 'seed-demo-%'" },
  { key: "openid_seed_test", where: "openId LIKE 'seed-test-%'" },
] as const;

/** The condition on a `users` row (optionally aliased, e.g. "u") that marks it demo/test. */
export function demoUserCondition(alias?: string): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(`(${DEMO_MARKERS.map((m) => p + m.where).join(" OR ")})`);
}

/** SELECT list that counts, per marker, the demo/test accounts (one account can match several markers). */
export function demoInventorySelect(): SQL {
  return sql.raw(`SELECT COUNT(*) total, ${DEMO_MARKERS.map((m) => `SUM(${m.where}) ${m.key}`).join(", ")} FROM users WHERE ${DEMO_MARKERS.map((m) => m.where).join(" OR ")}`);
}
