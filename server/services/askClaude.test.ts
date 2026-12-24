import { afterEach, describe, expect, it } from "vitest";
import { askClaude, setAskClaudeClientForTests } from "./askClaude";

const pages = [{ labelAr: "الفواتير", labelEn: "Invoices", href: "/app/invoices" }, { labelAr: "مركز المساعدة", labelEn: "Help center", href: "/help" }];
const input = { question: "Can I pay the provider in cash?", accountKind: "buyer" as const, help: [], pages };

function fake(reply: { stop_reason: string; text: string }) {
  const calls: any[] = [];
  setAskClaudeClientForTests({ beta: { messages: { create: async (body: any) => { calls.push(body); return { model: "claude-test", stop_reason: reply.stop_reason, content: [{ type: "text", text: reply.text }] }; } } } });
  return calls;
}

afterEach(() => { setAskClaudeClientForTests(null); delete process.env.ANTHROPIC_API_KEY; });

describe("Ask LabiBid with Claude", () => {
  it("is off without ANTHROPIC_API_KEY and never calls the API", async () => {
    const calls = fake({ stop_reason: "end_turn", text: "{}" });
    expect(await askClaude(input)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("returns both languages and keeps only links from the account's page list", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    const calls = fake({ stop_reason: "end_turn", text: JSON.stringify({ ar: "تدفع للمزود مباشرة.", en: "You pay the provider directly.", links: ["/app/invoices", "https://evil.example", "/app/invoices"], grounded: true }) });
    const out = await askClaude(input);
    expect(out?.model).toBe("claude-test");
    expect(out?.answer).toEqual({ ar: "تدفع للمزود مباشرة.", en: "You pay the provider directly.", items: [], actions: [{ kind: "link", labelAr: "الفواتير", labelEn: "Invoices", href: "/app/invoices" }] });
    expect(calls[0].model).toBe("claude-opus-5-6");
    expect(calls[0].fallbacks).toBe("default");
    expect(calls[0].messages[0].content).toContain("<question>\nCan I pay the provider in cash?\n</question>");
  });

  it("falls back to the built-in answer when Claude is not grounded, declines, or errors", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    fake({ stop_reason: "end_turn", text: JSON.stringify({ ar: "ربما", en: "Maybe", links: [], grounded: false }) });
    expect(await askClaude(input)).toBeNull();
    fake({ stop_reason: "refusal", text: "" });
    expect(await askClaude(input)).toBeNull();
    fake({ stop_reason: "end_turn", text: "not json" });
    expect(await askClaude(input)).toBeNull();
    setAskClaudeClientForTests({ beta: { messages: { create: async () => { throw new Error("network"); } } } });
    expect(await askClaude(input)).toBeNull();
  });
});
