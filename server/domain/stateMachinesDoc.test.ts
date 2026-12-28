import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderStateMachinesSection, spliceSection, STATE_DOC } from "./stateMachinesDoc";

describe("docs/state-machines.md (R5-5)", () => {
  it("its generated section matches statemachine.ts (run scripts/gen-state-machines-doc.ts after a change)", () => {
    const doc = readFileSync(STATE_DOC, "utf8");
    expect(spliceSection(doc, renderStateMachinesSection())).toBe(doc);
  });
});
