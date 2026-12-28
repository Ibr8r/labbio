/**
 * Grouping helpers for batch loaders (WF-N7): read rows once, then look each owner up in O(1) instead of scanning
 * every row for every owner (which made «معاملاتي» grow with requests × projects).
 */
export function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

/** The first row per key (the order of the rows decides which one). */
export function indexBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T> {
  const out = new Map<K, T>();
  for (const r of rows) {
    const k = key(r);
    if (!out.has(k)) out.set(k, r);
  }
  return out;
}

const EMPTY: readonly never[] = Object.freeze([]);
/** The rows of one key, or an empty list. */
export const rowsOf = <T, K>(m: Map<K, T[]>, k: K): readonly T[] => m.get(k) ?? EMPTY;

/** Splits a list into chunks of at most `size` (bounded IN lists and bounded memory per step). */
export function chunks<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
