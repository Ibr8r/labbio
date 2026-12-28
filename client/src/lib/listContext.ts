import { useCallback, useEffect, useState } from "react";

/**
 * WF-3: the way back keeps the user's place. A list writes its tab, filters, search and page into its own
 * address (replacing the history entry, so Back is not filled with filter steps), remembers that address
 * for its path, and the scroll position of every address is kept for this tab. Going back (browser Back or
 * a «back to the list» link) reopens the same view at the same place. Nothing is stored on the server.
 */

const LIST_KEY = "labbio.list:";
const SCROLL_KEY = "labbio.scroll:";
const here = () => window.location.pathname + window.location.search;

function store(key: string, value: string | null) {
  try { if (value == null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* storage off: the address still carries the view */ }
}
function read(key: string) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

/** The address a list path was last shown with (its filters included), or the path itself. */
export function listHref(path: string) {
  const [p] = path.split("?");
  const saved = read(LIST_KEY + p);
  return path.includes("?") || !saved ? path : saved;
}

function writeParam(key: string, value: string | null) {
  const u = new URL(window.location.href);
  if (value == null || value === "") u.searchParams.delete(key); else u.searchParams.set(key, value);
  const next = u.pathname + (u.search === "?" ? "" : u.search) + u.hash;
  if (next !== here() + window.location.hash) window.history.replaceState(window.history.state, "", next);
  store(LIST_KEY + u.pathname, u.pathname + (u.search === "?" ? "" : u.search));
}

/**
 * useState whose value also lives in the page address under `key`. With `initial` a function, that function
 * reads (and checks) the address itself; otherwise the address value is taken when it is one of `allowed`
 * (any value when no list is given). Empty strings and page 1 leave the address.
 */
type Setter<T> = (v: T | ((prev: T) => T)) => void;
export function useUrlState(key: string, initial: number): [number, Setter<number>];
export function useUrlState(key: string, initial: string): [string, Setter<string>];
export function useUrlState<T extends string>(key: string, initial: T | (() => T), allowed?: readonly T[]): [T, Setter<T>];
export function useUrlState<T extends string | number>(key: string, initial: T | (() => T), allowed?: readonly T[]): [T, Setter<T>] {
  const [value, setValue] = useState<T>(() => {
    if (typeof initial === "function") return (initial as () => T)();
    const raw = new URLSearchParams(window.location.search).get(key);
    if (raw == null) return initial;
    if (typeof initial === "number") { const n = Number(raw); return (Number.isInteger(n) && n >= 1 ? n : initial) as T; }
    return (!allowed || (allowed as readonly string[]).includes(raw) ? raw : initial) as T;
  });
  // the list path is remembered as soon as it is shown (also with no filter)
  useEffect(() => { store(LIST_KEY + window.location.pathname, here()); }, []);
  const set = useCallback((v: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const next = typeof v === "function" ? (v as (p: T) => T)(prev) : v;
      writeParam(key, next === "" || next === 1 ? null : String(next));
      return next;
    });
  }, [key]);
  return [value, set];
}

/* ------------------------------------------------------------- scroll position */

let restoreNext = false;
/** The next page change reopens its address at the scroll position it was left at (used by «back» links). */
export function restoreScrollOnNextNavigation() { restoreNext = true; }

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => { restoreNext = true; });
  try { window.history.scrollRestoration = "manual"; } catch { /* old browser */ }
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("scroll", () => {
    // the address and the position are taken now, so a pending save never lands on the next page
    const key = SCROLL_KEY + here();
    const y = Math.round(window.scrollY);
    clearTimeout(timer);
    timer = setTimeout(() => store(key, String(y)), 150);
  }, { passive: true });
}

/** On a page change: back to the saved position after Back (waits for the list to load), else to the top. */
export function settleScroll() {
  const back = restoreNext;
  restoreNext = false;
  const y = back ? Number(read(SCROLL_KEY + here()) ?? 0) : 0;
  if (!y) { window.scrollTo({ top: 0 }); return; }
  let tries = 0;
  const tick = () => {
    window.scrollTo({ top: y });
    if (Math.abs(window.scrollY - y) > 2 && tries++ < 25) setTimeout(tick, 120);
  };
  tick();
}
