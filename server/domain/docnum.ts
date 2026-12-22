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

/** The first account number the platform gives (owner's choice): 00307. */
export const FIRST_ACCOUNT_NO = 307;
const ACCOUNT_KEY = "ACCOUNT";

/**
 * Account numbers: digits only (00307, 00308, …), one counter shared by every kind of account (a person's sign-in
 * account, a company, a provider company, a merchant, a provider profile), so a number never belongs to two accounts.
 * Never restarts; padded to five digits and grows past 99999 on its own. Locked the same way as document numbers.
 */
export async function nextAccountNo(tx: Tx): Promise<string> {
  await tx.execute(sql`INSERT INTO document_counters (\`key\`, \`value\`) VALUES (${ACCOUNT_KEY}, ${FIRST_ACCOUNT_NO - 1}) ON DUPLICATE KEY UPDATE \`value\` = \`value\``);
  await tx.execute(sql`SELECT \`value\` FROM document_counters WHERE \`key\` = ${ACCOUNT_KEY} FOR UPDATE`);
  await tx.execute(sql`UPDATE document_counters SET \`value\` = GREATEST(\`value\`, ${FIRST_ACCOUNT_NO - 1}) + 1 WHERE \`key\` = ${ACCOUNT_KEY}`);
  const [rows] = (await tx.execute(sql`SELECT \`value\` FROM document_counters WHERE \`key\` = ${ACCOUNT_KEY}`)) as unknown as [Array<{ value: number }>];
  return formatAccountNo(Number(rows[0]?.value ?? FIRST_ACCOUNT_NO));
}

export const formatAccountNo = (n: number) => String(n).padStart(5, "0");
