import { describe, expect, it } from "vitest";
import { ACCOUNT_NO_MAX, ACCOUNT_NO_MIN, formatAccountNo, nextAccountNo } from "./docnum";

/** A stand-in transaction: `taken` are numbers already reserved, `held` are older numbers on accounts. */
function fakeTx(taken: string[], held: string[] = []) {
  const reserved = new Set(taken);
  return {
    reserved,
    async execute(q: { queryChunks?: unknown[] }) {
      const parts = (q.queryChunks ?? []) as Array<{ value?: string[] } | string>;
      const text = parts.map((p) => (typeof p === "object" && p && "value" in p ? (p.value ?? []).join("") : "?")).join("");
      const param = parts.find((p) => typeof p === "string") as string;
      if (text.startsWith("INSERT IGNORE")) {
        if (reserved.has(param)) return [{ affectedRows: 0 }];
        reserved.add(param);
        return [{ affectedRows: 1 }];
      }
      return [held.includes(param) ? [{ x: 1 }] : []];
    },
  };
}

describe("random account numbers", () => {
  it("are seven digits that never start with 0", async () => {
    for (let i = 0; i < 200; i++) {
      const no = await nextAccountNo(fakeTx([]));
      expect(no).toMatch(/^[1-9]\d{6}$/);
      expect(Number(no)).toBeGreaterThanOrEqual(ACCOUNT_NO_MIN);
      expect(Number(no)).toBeLessThanOrEqual(ACCOUNT_NO_MAX);
    }
  });

  it("skip a number already reserved or held by an older account, and reserve the one given", async () => {
    const seq = [1234567, 2345678, 3456789];
    const tx = fakeTx(["1234567"], ["2345678"]);
    const no = await nextAccountNo(tx, () => seq.shift()!);
    expect(no).toBe("3456789");
    expect(tx.reserved.has("3456789")).toBe(true);
  });

  it("stops after many collisions instead of looping forever", async () => {
    await expect(nextAccountNo(fakeTx(["1111111"]), () => 1111111)).rejects.toThrow("No free account number found");
  });

  it("a number typed without leading zeros still finds an older account", () => {
    expect(formatAccountNo(307)).toBe("00307");
    expect(formatAccountNo(4827153)).toBe("4827153");
  });
});
