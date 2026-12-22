import { describe, expect, it } from "vitest";
import { ACCOUNT_NO_ALPHABET, formatAccountNo, isAccountNo, nextAccountNo, randomAccountNo } from "./docnum";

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
  it("are seven capital letters and digits, with at least one of each and no look-alike characters", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const no = await nextAccountNo(fakeTx([]));
      expect(no).toMatch(/^[2-9A-HJKMNP-Z]{7}$/);
      expect(no).toMatch(/[A-Z]/);
      expect(no).toMatch(/\d/);
      expect(no).not.toMatch(/[01OIL]/);
      expect(isAccountNo(no)).toBe(true);
      seen.add(no);
    }
    expect(seen.size).toBe(500);
    expect(ACCOUNT_NO_ALPHABET).toHaveLength(31);
  });

  it("an all-letter or all-digit draw is drawn again", () => {
    const draws = [...Array(7).fill(30), ...Array(7).fill(0), 0, 30, 30, 30, 30, 30, 30]; // "ZZZZZZZ", "2222222", then "2ZZZZZZ"
    expect(randomAccountNo(() => draws.shift()!)).toBe("2ZZZZZZ");
  });

  it("skip a number already reserved or held by an older account, and reserve the one given", async () => {
    const seq = ["K7X4M2Q", "1372623", "R8T2W9C"];
    const tx = fakeTx(["K7X4M2Q"], ["1372623"]);
    const no = await nextAccountNo(tx, () => seq.shift()!);
    expect(no).toBe("R8T2W9C");
    expect(tx.reserved.has("R8T2W9C")).toBe(true);
  });

  it("stops after many collisions instead of looping forever", async () => {
    await expect(nextAccountNo(fakeTx(["K7X4M2Q"]), () => "K7X4M2Q")).rejects.toThrow("No free account number found");
  });

  it("a number typed without leading zeros still finds an older account", () => {
    expect(formatAccountNo(307)).toBe("00307");
    expect(formatAccountNo(1372623)).toBe("1372623");
    expect(isAccountNo("LAB-ACC-000012")).toBe(false);
    // older digits-only numbers are no longer current: the sweep moves them to the new style
    expect(isAccountNo("00307")).toBe(false);
    expect(isAccountNo("1372623")).toBe(false);
    expect(isAccountNo("K7X4M2Q")).toBe(true);
  });
});
