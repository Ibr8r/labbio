import { describe, expect, it } from "vitest";
import { bumpDataEpoch } from "../_core/dataEpoch";
import { heavyReadGuard, ReadAborted } from "./heavyReads";

const later = <T>(v: T, ms = 20) => new Promise<T>((r) => setTimeout(() => r(v), ms));
const mk = (o: Partial<Parameters<typeof heavyReadGuard<number>>[0]> = {}) =>
  heavyReadGuard<number>({ ttlMs: 10_000, maxConcurrent: 2, maxEntries: 10, maxTotalSize: 1_000, sizeOf: () => 1, ...o });

describe("heavy read guard (WF-N7)", () => {
  it("the same key asked twice at once runs once", async () => {
    const g = mk(); let runs = 0;
    const f = async () => { runs++; return later(7); };
    expect(await Promise.all([g.read("k", f), g.read("k", f)])).toEqual([7, 7]);
    expect(runs).toBe(1);
    expect(g.stats.joins).toBe(1);
  });
  it("serves the cache until any data changes", async () => {
    const g = mk(); let runs = 0;
    const f = async () => ++runs;
    expect(await g.read("k", f)).toBe(1);
    expect(await g.read("k", f)).toBe(1);
    bumpDataEpoch();
    expect(await g.read("k", f)).toBe(2);
  });
  it("does not cache a result computed across a change", async () => {
    const g = mk(); let runs = 0;
    const f = async () => { runs++; const v = later(runs); bumpDataEpoch(); return v; };
    await g.read("k", f);
    await g.read("k", f);
    expect(runs).toBe(2);
  });
  it("the cache expires after its time limit", async () => {
    const g = mk({ ttlMs: 10 }); let runs = 0;
    const f = async () => ++runs;
    await g.read("k", f); await later(0, 25);
    expect(await g.read("k", f)).toBe(2);
  });
  it("with staleMs, a result old only by age is answered at once and refreshed in the background", async () => {
    const g = mk({ ttlMs: 30, staleMs: 200 }); let runs = 0;
    const f = async () => { runs++; return later(runs, 40); };
    expect(await g.read("k", f)).toBe(1);
    await later(0, 50); // past ttlMs, within staleMs
    const t0 = Date.now();
    expect(await g.read("k", f)).toBe(1); // no wait for the recomputation
    expect(Date.now() - t0).toBeLessThan(30);
    expect(await g.read("k", f)).toBe(1); // one background refresh, not one per caller
    await later(0, 60);
    expect(runs).toBe(2);
    expect(await g.read("k", f)).toBe(2); // the refreshed result
  });
  it("with staleMs, a data change is still waited for, and a result past ttlMs + staleMs is recomputed", async () => {
    const g = mk({ ttlMs: 30, staleMs: 50 }); let runs = 0;
    const f = async () => { runs++; return later(runs, 10); };
    expect(await g.read("k", f)).toBe(1);
    bumpDataEpoch();
    expect(await g.read("k", f)).toBe(2);
    await later(0, 100);
    expect(await g.read("k", f)).toBe(3);
  });
  it("never runs more than maxConcurrent computations at once", async () => {
    const g = mk({ maxConcurrent: 2 }); let now = 0, peak = 0;
    const f = async () => { now++; peak = Math.max(peak, now); await later(0, 15); now--; return 1; };
    await Promise.all(["a", "b", "c", "d", "e"].map((k) => g.read(k, f)));
    expect(peak).toBe(2);
  });
  it("stops the computation when every caller has left, and frees the slot", async () => {
    const g = mk({ maxConcurrent: 1 }); let sawAbort = false;
    const slow = async (s: AbortSignal) => { for (let i = 0; i < 20; i++) { if (s.aborted) { sawAbort = true; throw new ReadAborted(); } await later(0, 5); } return 1; };
    const c1 = new AbortController(), c2 = new AbortController();
    const p1 = g.read("k", slow, c1.signal), p2 = g.read("k", slow, c2.signal);
    c1.abort();
    await expect(p1).rejects.toBeInstanceOf(ReadAborted);
    await later(0, 12);
    expect(sawAbort).toBe(false); // the second caller is still there
    c2.abort();
    await expect(p2).rejects.toBeInstanceOf(ReadAborted);
    await later(0, 20);
    expect(sawAbort).toBe(true);
    expect(await g.read("other", async () => 5)).toBe(5);
    expect(g.running).toBe(0);
  });
  it("a caller already gone starts nothing", async () => {
    const g = mk(); let runs = 0;
    const c = new AbortController(); c.abort();
    await expect(g.read("k", async () => ++runs, c.signal)).rejects.toBeInstanceOf(ReadAborted);
    expect(runs).toBe(0);
    expect(g.running).toBe(0);
  });
  it("a caller waiting for a slot can leave the queue", async () => {
    const g = mk({ maxConcurrent: 1 });
    const busy = g.read("a", async () => later(1, 30));
    const c = new AbortController();
    const waiting = g.read("b", async () => 2, c.signal);
    await later(0, 5);
    expect(g.queued).toBe(1);
    c.abort();
    await expect(waiting).rejects.toBeInstanceOf(ReadAborted);
    expect(g.queued).toBe(0);
    expect(await busy).toBe(1);
  });
  it("keeps the cache within its size limits, dropping the oldest", async () => {
    const g = mk({ maxEntries: 2 }); let runs = 0;
    const f = async () => ++runs;
    await g.read("a", f); await g.read("b", f); await g.read("c", f);
    await g.read("a", f);
    expect(runs).toBe(4);
  });
});
