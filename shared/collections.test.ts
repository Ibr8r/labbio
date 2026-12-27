import { describe, expect, it } from "vitest";
import { chunks, groupBy, indexBy, rowsOf } from "./collections";

describe("collections", () => {
  const rows = [{ k: "a", v: 1 }, { k: "b", v: 2 }, { k: "a", v: 3 }];
  it("groups keeping the order of the rows", () => {
    const g = groupBy(rows, (r) => r.k);
    expect(rowsOf(g, "a").map((r) => r.v)).toEqual([1, 3]);
    expect(rowsOf(g, "b").map((r) => r.v)).toEqual([2]);
    expect(rowsOf(g, "z")).toEqual([]);
  });
  it("indexes the first row per key, like Array.find", () => {
    expect(indexBy(rows, (r) => r.k).get("a")?.v).toBe(rows.find((r) => r.k === "a")?.v);
  });
  it("chunks without losing or repeating rows", () => {
    const xs = Array.from({ length: 2501 }, (_, i) => i);
    const c = chunks(xs, 1000);
    expect(c.map((x) => x.length)).toEqual([1000, 1000, 501]);
    expect(c.flat()).toEqual(xs);
    expect(chunks([], 10)).toEqual([]);
  });
});
