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
