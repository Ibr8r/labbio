/** R5 (A4): rate limiting, list paging and dashboard search, moved out of core.ts (core.ts re-exports them). */
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../domain/constants";
import type { DbOrTx } from "./core";

/* --------------------------------------------------------- rate limiting */
const buckets = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 20_000) for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k);
    return;
  }
  b.count++;
  if (b.count > limit) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many requests, please retry later" });
}

/* ---------------------------------------------------------- pagination */
export const pageInput = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  q: z.string().trim().max(120).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("desc"),
});
export type PageInput = z.infer<typeof pageInput>;

export function pageOf(p: PageInput) {
  const limit = p.pageSize ?? DEFAULT_PAGE_SIZE;
  return { limit, offset: ((p.page ?? 1) - 1) * limit };
}

const AR_GROUPS: Record<string, string> = { "ا": "[اأإآٱ]", "أ": "[اأإآٱ]", "إ": "[اأإآٱ]", "آ": "[اأإآٱ]", "ٱ": "[اأإآٱ]", "ه": "[هة]", "ة": "[هة]", "ي": "[يىئ]", "ى": "[يىئ]", "ئ": "[يىئ]", "و": "[وؤ]", "ؤ": "[وؤ]" };
const AR_MARKS = "[\\x{064B}-\\x{065F}\\x{0670}\\x{0640}]*";
/**
 * MySQL REGEXP pattern for a dashboard search box: Arabic letter variants (hamza forms, taa marbuta,
 * alif maqsura) match each other, diacritics and tatweel in stored text are ignored, case is ignored.
 */
export function searchPattern(q: string): string {
  const clean = q.trim().slice(0, 120).replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/\s+/g, " ");
  let out = "";
  for (const ch of clean) {
    if (ch === " ") out += "[[:space:]]+";
    else if (AR_GROUPS[ch]) out += AR_GROUPS[ch] + AR_MARKS;
    else if (/[\u0600-\u06FF]/.test(ch)) out += ch + AR_MARKS;
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}
/** `column REGEXP pattern` for one or more columns (OR). */
export function textMatch(q: string, ...cols: unknown[]) {
  const pat = searchPattern(q);
  return sql`(${sql.join(cols.map((c) => sql`${c} REGEXP ${pat}`), sql` OR `)})`;
}

export function likeTerm(q?: string) {
  if (!q) return null;
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };

export function paged<T>(items: T[], total: number, p: PageInput): Paged<T> {
  return { items, total, page: p.page, pageSize: p.pageSize };
}

/* -------------------------------------------------------------- misc */
export function paginateSql(order: ReturnType<typeof sql>, sortable: Record<string, ReturnType<typeof sql>>, p: PageInput) {
  const col = (p.sort && sortable[p.sort]) || Object.values(sortable)[0];
  return sql`${order} ORDER BY ${col} ${sql.raw(p.dir === "asc" ? "ASC" : "DESC")} LIMIT ${p.pageSize} OFFSET ${(p.page - 1) * p.pageSize}`;
}

export async function countOf(tx: DbOrTx, q: ReturnType<typeof sql>): Promise<number> {
  const [rows] = (await tx.execute(q)) as unknown as [Array<{ c: number | string }>];
  return Number(rows[0]?.c ?? 0);
}

export async function inList<T>(arr: T[]): Promise<T[]> {
  return arr;
}
