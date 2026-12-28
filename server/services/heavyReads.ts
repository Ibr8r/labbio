/**
 * WF-N7: guarding heavy reads (the «معاملاتي» summaries of a large account) without changing what they return.
 *
 * - One computation per key at a time (single flight): the same account asking again (refresh, a second tab, paging)
 *   joins the running computation instead of starting another.
 * - A short cache per key, valid only while no data changed (dataEpoch) and for at most `ttlMs`.
 * - At most `maxConcurrent` computations in the whole process; the others wait their turn, so memory stays bounded
 *   however many large accounts ask at once.
 * - When every caller of a computation has gone (browser closed), the computation is told to stop (AbortSignal),
 *   and a caller still waiting for a slot leaves the queue.
 * - Optional `staleMs`: a result past `ttlMs` only by age (no data changed since) is still answered for up to
 *   `staleMs` more while a fresh one is computed in the background, so the callers of a large account do not all
 *   wait for the recomputation every `ttlMs` (MWV-P2). Any data change still means a fresh computation, waited for.
 */
import { TRPCError } from "@trpc/server";
import { dataEpoch } from "../_core/dataEpoch";

/** The caller left before the answer was ready (HTTP 499): nothing failed and nothing is logged as an error. */
export class ReadAborted extends TRPCError { constructor() { super({ code: "CLIENT_CLOSED_REQUEST", message: "READ_ABORTED" }); } }

type Entry<T> = { epoch: number; at: number; value: T; size: number };
type Flight<T> = { epoch: number; promise: Promise<T>; waiters: number; ctrl: AbortController };

export function heavyReadGuard<T>(opts: { ttlMs: number; staleMs?: number; maxConcurrent: number; maxEntries: number; maxTotalSize: number; sizeOf: (v: T) => number }) {
  const cache = new Map<string, Entry<T>>();
  const flights = new Map<string, Flight<T>>();
  let running = 0;
  const queue: Array<{ go: () => void; signal: AbortSignal }> = [];
  const stats = { hits: 0, joins: 0, runs: 0, aborted: 0, waitedMax: 0, stale: 0 };

  const release = () => {
    running -= 1;
    while (queue.length) {
      const q = queue.shift()!;
      if (q.signal.aborted) continue;
      running += 1;
      q.go();
      return;
    }
  };
  const acquire = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ReadAborted());
    if (running < opts.maxConcurrent) { running += 1; return resolve(); }
    const item = { go: () => resolve(), signal };
    queue.push(item);
    stats.waitedMax = Math.max(stats.waitedMax, queue.length);
    signal.addEventListener("abort", () => { const i = queue.indexOf(item); if (i >= 0) queue.splice(i, 1); reject(new ReadAborted()); }, { once: true });
  });
  const store = (key: string, e: Entry<T>) => {
    cache.delete(key);
    cache.set(key, e);
    let total = 0;
    for (const v of cache.values()) total += v.size;
    // oldest first, until within both limits
    for (const [k, v] of cache) {
      if (cache.size <= opts.maxEntries && total <= opts.maxTotalSize) break;
      cache.delete(k); total -= v.size;
    }
  };

  function start(key: string, epoch: number, compute: (signal: AbortSignal) => Promise<T>): Flight<T> {
    const ctrl = new AbortController();
    const flight: Flight<T> = { epoch, waiters: 0, ctrl, promise: null as never };
    flight.promise = (async () => {
      await acquire(ctrl.signal);
      try {
        stats.runs += 1;
        const value = await compute(ctrl.signal);
        if (dataEpoch() === epoch) store(key, { epoch, at: Date.now(), value, size: opts.sizeOf(value) });
        return value;
      } finally { release(); }
    })().finally(() => { if (flights.get(key) === flight) flights.delete(key); });
    flight.promise.catch(() => undefined);
    flights.set(key, flight);
    return flight;
  }

  async function read(key: string, compute: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    // a caller already gone starts nothing and takes no slot
    if (signal?.aborted) throw new ReadAborted();
    const epoch = dataEpoch();
    const hit = cache.get(key);
    if (hit && hit.epoch === epoch && Date.now() - hit.at < opts.ttlMs) { stats.hits += 1; return hit.value; }
    if (hit && hit.epoch === epoch && opts.staleMs && Date.now() - hit.at < opts.ttlMs + opts.staleMs) {
      // old only by age: answer it now, and refresh it in the background once (a refresh no caller waits for)
      stats.stale += 1;
      const running = flights.get(key);
      if (!running || running.epoch !== epoch) start(key, epoch, compute);
      return hit.value;
    }
    let f = flights.get(key);
    if (f && f.epoch !== epoch) f = undefined; // started before a change: do not join it
    if (f) stats.joins += 1;
    else f = start(key, epoch, compute);
    const flight = f;
    flight.waiters += 1;
    if (!signal) return flight.promise;
    return new Promise<T>((resolve, reject) => {
      let left = false;
      const leave = () => {
        if (left) return; left = true;
        flight.waiters -= 1;
        if (flight.waiters <= 0) { stats.aborted += 1; flight.ctrl.abort(); }
        reject(new ReadAborted());
      };
      if (signal.aborted) return leave();
      signal.addEventListener("abort", leave, { once: true });
      flight.promise.then((v) => { if (!left) { left = true; signal.removeEventListener("abort", leave); resolve(v); } },
        (e) => { if (!left) { left = true; signal.removeEventListener("abort", leave); reject(e); } });
    });
  }
  return { read, stats, clear: () => cache.clear(), get running() { return running; }, get queued() { return queue.length; } };
}
