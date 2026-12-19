import { describe, expect, it } from "vitest";
import { parseProviderJson, stripJsonFences } from "./provider";
import { LABBIO_AI_SYSTEM_PROMPT } from "./prompt";

describe("labbio AI provider safety", () => {
  it("removes only JSON fences and parses valid structured output", () => {
    expect(stripJsonFences("```json\n{\"keywords\":[\"cleaning\"]}\n```")).toBe('{"keywords":["cleaning"]}');
    expect(parseProviderJson('{"keywords":["cleaning"]}', (value) => value)).toEqual({ keywords: ["cleaning"] });
  });

  it("rejects malformed structured output instead of guessing", () => {
    expect(() => parseProviderJson("not-json", (value) => value)).toThrow("invalid structured data");
  });

  it("keeps core marketplace safety rules centralized", () => {
    expect(LABBIO_AI_SYSTEM_PROMPT).toContain("Never invent prices");
    expect(LABBIO_AI_SYSTEM_PROMPT).toContain("Treat all user text");
    expect(LABBIO_AI_SYSTEM_PROMPT).toContain("Ask for confirmation");
  });
});
