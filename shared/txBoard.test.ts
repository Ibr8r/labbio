import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS, boardColumnOf, cardsPerColumn } from "./txBoard";

describe("«معاملاتي» board columns", () => {
  it("puts each stage in its phase, a disputed part in «held», the ended tracks in «ended»", () => {
    expect(boardColumnOf("competition")).toBe("sourcing");
    expect(boardColumnOf("evaluation")).toBe("sourcing");
    expect(boardColumnOf("contract")).toBe("contracting");
    expect(boardColumnOf("closed")).toBe("settlement");
    expect(boardColumnOf("aftercare")).toBe("settlement");
    expect(boardColumnOf("held")).toBe("held");
    for (const st of ["cancelled", "no_award", "not_awarded"]) expect(boardColumnOf(st)).toBe("ended");
    expect(BOARD_COLUMNS).toHaveLength(8);
  });

  it("one card for a transaction without parts, one per part otherwise, never one for the mother of parts", () => {
    expect(cardsPerColumn({ stage: "competition", summary: {}, remaining: null }, false)).toEqual({ sourcing: 1 });
    expect(cardsPerColumn({ stage: "not_awarded", summary: {}, remaining: null }, false)).toEqual({ ended: 1 });
    expect(cardsPerColumn({ stage: "multi", summary: { execution: 2, delivery: 1 }, remaining: null }, false)).toEqual({ execution: 2, delivery: 1 });
  });

  it("adds the lines still in competition, and shows cancelled parts only when asked", () => {
    const f = { stage: "multi", summary: { execution: 1, cancelled: 1 }, remaining: "evaluation" };
    expect(cardsPerColumn(f, false)).toEqual({ execution: 1, sourcing: 1 });
    expect(cardsPerColumn(f, true)).toEqual({ execution: 1, sourcing: 1, ended: 1 });
  });
});
