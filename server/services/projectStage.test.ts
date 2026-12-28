import { describe, expect, it } from "vitest";
import { materialsOf } from "./projectStage";

describe("materials state of a project (provider side)", () => {
  it("is null without requests, and the least advanced request decides", () => {
    expect(materialsOf([], [])).toBeNull();
    expect(materialsOf([{ id: "r1", status: "published" }], [])).toBe("requesting");
    expect(materialsOf([{ id: "r1", status: "awarded" }], [{ requestId: "r1", status: "in_progress" }])).toBe("ordered");
    expect(materialsOf([{ id: "r1", status: "awarded" }], [{ requestId: "r1", status: "completed" }])).toBe("received");
    // one order received, another still requested: still requesting
    expect(materialsOf([{ id: "r1", status: "awarded" }, { id: "r2", status: "closed" }], [{ requestId: "r1", status: "completed" }])).toBe("requesting");
    // a cancelled order does not count as on its way
    expect(materialsOf([{ id: "r1", status: "awarded" }], [{ requestId: "r1", status: "cancelled" }])).toBeNull();
  });
});
