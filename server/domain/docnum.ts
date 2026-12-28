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

/** Temporary number a row holds inside its own transaction until it gets its real one; nobody outside sees it. */
export const tempDocNo = (id: string) => `TMP-${id}`;

/** A row written under a temporary number, waiting for its real one (`assignLateNumbers`). */
export type LateNo = { table: string; column: string; id: string; prefix: string };

/** Records a row to number late and returns the temporary number to write now. */
export function lateNo(list: LateNo[], table: string, column: string, id: string, prefix: string): string {
  list.push({ table, column, id, prefix });
  return tempDocNo(id);
}

/**
 * Gives every recorded row its real, gap-free number, in the order recorded. Call it as the LAST step of the
 * transaction: each counter row is shared by every account and stays locked until commit, so numbering last keeps
 * that lock to the commit itself instead of the whole operation (PERF-LOAD).
 */
export async function assignLateNumbers(tx: Tx, list: LateNo[], at: Date = new Date()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const x of list) {
    const no = await nextDocNo(tx, x.prefix, at);
    await tx.execute(sql`UPDATE ${sql.identifier(x.table)} SET ${sql.identifier(x.column)} = ${no} WHERE \`id\` = ${x.id} AND ${sql.identifier(x.column)} = ${tempDocNo(x.id)}`);
    out.set(x.id, no);
  }
  return out;
}

/**
 * New account numbers: seven random characters from capital letters and digits, with at least one of each
 * (e.g. K7X4M2Q). Letters and digits people confuse are left out: 0/O, 1/I/L. Older accounts keep their
 * digits-only numbers (00307, 1372623).
 */
export const ACCOUNT_NO_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ACCOUNT_NO_LENGTH = 7;
/** A current account number: seven characters from the alphabet, with a letter and a digit. Anything else (empty, 00307, LAB-ACC-…) is renumbered. */
export const isAccountNo = (v: string | null | undefined) => !!v && /^[2-9A-HJKMNP-Z]{7}$/.test(v) && /[A-Z]/.test(v) && /\d/.test(v);
/** SQL for "this column does not hold a current account number" (case-sensitive). */
export const needsAccountNoSql = (col: string) =>
  `(\`${col}\` IS NULL OR NOT (REGEXP_LIKE(\`${col}\`, '^[2-9A-HJKMNP-Z]{7}$', 'c') AND REGEXP_LIKE(\`${col}\`, '[A-Z]', 'c') AND REGEXP_LIKE(\`${col}\`, '[0-9]', 'c')))`;

export function randomAccountNo(rnd: (max: number) => number = randomInt): string {
  for (;;) {
    let no = "";
    for (let k = 0; k < ACCOUNT_NO_LENGTH; k++) no += ACCOUNT_NO_ALPHABET[rnd(ACCOUNT_NO_ALPHABET.length)];
    // both a letter and a digit: never mistaken for an older digits-only number or for a word
    if (/[A-Z]/.test(no) && /\d/.test(no)) return no;
  }
}

export async function nextAccountNo(tx: Tx, pick: () => string = () => randomAccountNo()): Promise<string> {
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
