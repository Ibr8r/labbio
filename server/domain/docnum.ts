import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";

/**
 * Human-readable, gap-free document numbers (LAB-QTN-2026-000123) per prefix+year.
 * The counter row is locked with SELECT ... FOR UPDATE inside the caller's transaction so concurrent
 * requests cannot produce duplicates. If the transaction rolls back the counter increment is rolled back too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = { execute(q: any): Promise<any> };

export async function nextDocNo(tx: Tx, prefix: string, at: Date = new Date()): Promise<string> {
  const year = at.getUTCFullYear();
  const key = `${prefix}:${year}`;
  await tx.execute(sql`INSERT INTO document_counters (\`key\`, \`value\`) VALUES (${key}, 0) ON DUPLICATE KEY UPDATE \`value\` = \`value\``);
  await tx.execute(sql`SELECT \`value\` FROM document_counters WHERE \`key\` = ${key} FOR UPDATE`);
  await tx.execute(sql`UPDATE document_counters SET \`value\` = \`value\` + 1 WHERE \`key\` = ${key}`);
  const [rows] = (await tx.execute(sql`SELECT \`value\` FROM document_counters WHERE \`key\` = ${key}`)) as unknown as [Array<{ value: number }>];
  const n = rows[0]?.value ?? 1;
  return `${prefix}-${year}-${String(n).padStart(6, "0")}`;
}

/** New account numbers: seven random digits, never starting with 0 (older accounts keep their 00307-style numbers). */
export const ACCOUNT_NO_MIN = 1_000_000;
export const ACCOUNT_NO_MAX = 9_999_999;

/**
 * Account numbers: digits only and random (e.g. 4827153), drawn from one space shared by every kind of account
 * (a person's sign-in account, a company, a provider company, a merchant, a provider profile), so a number never
 * belongs to two accounts. Random numbers do not reveal how many accounts exist or which one opened first, and
 * there is no shared counter row for every sign-up to wait on. A number is reserved in account_numbers inside the
 * caller's transaction (rolled back with it) and checked against the numbers given before reservations existed.
 */
export async function nextAccountNo(tx: Tx, pick: () => number = () => randomInt(ACCOUNT_NO_MIN, ACCOUNT_NO_MAX + 1)): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const no = String(pick());
    const [res] = (await tx.execute(sql`INSERT IGNORE INTO account_numbers (\`no\`) VALUES (${no})`)) as unknown as [{ affectedRows?: number }];
    if (!res?.affectedRows) continue;
    const [held] = (await tx.execute(sql`SELECT 1 AS x FROM users WHERE accountNo = ${no} UNION ALL SELECT 1 FROM organizations WHERE orgNo = ${no} UNION ALL SELECT 1 FROM provider_profiles WHERE providerNo = ${no} LIMIT 1`)) as unknown as [unknown[]];
    if (held.length) continue;
    return no;
  }
  throw new Error("No free account number found");
}

/** Pads a number typed without its leading zeros to the older five-digit style (307 → 00307); longer numbers stay as they are. */
export const formatAccountNo = (n: number) => String(n).padStart(5, "0");
