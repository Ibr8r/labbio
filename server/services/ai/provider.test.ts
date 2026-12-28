import { afterEach, describe, expect, it } from "vitest";
import { getAiProvider, resetAiProviderForTests, toClaudeSchema } from "./provider";

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; resetAiProviderForTests(); });

describe("AI provider choice", () => {
  it("is off without any key (never a made-up model)", () => {
    delete process.env.ANTHROPIC_API_KEY; delete process.env.AI_API_URL; delete process.env.AI_API_KEY; delete process.env.LABBIO_AI_MODEL;
    const p = getAiProvider();
    expect(p.name).toBe("none");
    expect(p.configured).toBe(false);
    expect(p.model).toBe("");
  });
  it("uses Claude when the Anthropic key is set", () => {
    process.env.ANTHROPIC_API_KEY = "test-key"; delete process.env.LABBIO_AI_MODEL;
    const p = getAiProvider();
    expect(p.name).toBe("anthropic");
    expect(p.model).toBe("claude-opus-5-6");
  });
  it("a custom endpoint needs its own model name", () => {
    delete process.env.ANTHROPIC_API_KEY; process.env.AI_API_URL = "https://ai.example"; process.env.AI_API_KEY = "k"; delete process.env.LABBIO_AI_MODEL;
    expect(getAiProvider().name).toBe("none");
    resetAiProviderForTests();
    process.env.LABBIO_AI_MODEL = "some-model";
    expect(getAiProvider().name).toBe("custom");
  });
});

describe("structured-output schema", () => {
  it("drops size limits our own parse checks", () => {
    expect(toClaudeSchema({ type: "object", properties: { k: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", maxLength: 9 } }, n: { type: "array", minItems: 2 } } }))
      .toEqual({ type: "object", properties: { k: { type: "array", minItems: 1, items: { type: "string" } }, n: { type: "array" } } });
  });
});
