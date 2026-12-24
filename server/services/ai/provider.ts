import Anthropic from "@anthropic-ai/sdk";
import { invokeLLM, type Message, type OutputSchema } from "../../_core/llm";

/**
 * The AI behind smart-request reading, quotation drafts and price guidance.
 * - "anthropic": Claude, when the owner sets ANTHROPIC_API_KEY (the same key «اسأل لبيبد» uses).
 * - "custom": an OpenAI-compatible endpoint, when AI_API_URL + AI_API_KEY + LABBIO_AI_MODEL are all set.
 * - "none": nothing configured; every AI step is skipped and the rule-based path answers (feature off, never faked).
 */
export type AiProviderName = "anthropic" | "custom" | "none";

export type AiCompletionRequest = {
  messages: Message[];
  maxTokens?: number;
  reasoningEffort?: "low" | "medium" | "high";
  outputSchema?: OutputSchema;
};

export type AiCompletion = {
  text: string;
  model: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

export interface AiProvider {
  readonly name: AiProviderName;
  readonly model: string;
  readonly configured: boolean;
  complete(request: AiCompletionRequest): Promise<AiCompletion>;
}

const DEFAULT_CLAUDE_MODEL = "claude-opus-5-6";

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : "")).join("");
}

/** Structured outputs accept a subset of JSON Schema: length/size limits are checked by our own zod parse instead. */
export function toClaudeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toClaudeSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (["maxItems", "maxLength", "minLength", "pattern", "format", "minimum", "maximum"].includes(k)) continue;
    if (k === "minItems" && typeof v === "number" && v > 1) continue;
    out[k] = toClaudeSchema(v);
  }
  return out;
}

class AnthropicAiProvider implements AiProvider {
  readonly name = "anthropic" as const;
  readonly configured = true;
  readonly model = process.env.LABBIO_AI_MODEL?.trim() || DEFAULT_CLAUDE_MODEL;
  private client: Anthropic | null = null;

  async complete(request: AiCompletionRequest): Promise<AiCompletion> {
    const client = (this.client ??= new Anthropic({ timeout: 30_000, maxRetries: 1 }));
    const system = request.messages.filter((m) => m.role === "system").map((m) => contentText(m.content)).join("\n\n");
    const turns = request.messages.filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role as "user" | "assistant", content: contentText(m.content) }));
    const schema = request.outputSchema && "schema" in request.outputSchema ? (request.outputSchema as { schema: unknown }).schema : undefined;
    const res = await client.beta.messages.create({
      model: this.model,
      max_tokens: Math.max(request.maxTokens ?? 1200, 2000),
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: {
        effort: request.reasoningEffort ?? "low",
        ...(schema ? { format: { type: "json_schema" as const, schema: toClaudeSchema(schema) as Record<string, unknown> } } : {}),
      },
      ...(system ? { system } : {}),
      messages: turns,
    });
    // a refusal, a cut-off answer or output that missed the schema is not used: the caller falls back to rules
    if (res.stop_reason !== "end_turn") throw new Error(`The AI provider stopped (${res.stop_reason})`);
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    if (!text) throw new Error("The configured AI provider returned no content");
    return { text, model: res.model, usage: { prompt_tokens: res.usage.input_tokens, completion_tokens: res.usage.output_tokens, total_tokens: res.usage.input_tokens + res.usage.output_tokens } };
  }
}

class CustomAiProvider implements AiProvider {
  readonly name = "custom" as const;
  readonly configured = true;
  constructor(readonly model: string) {}

  async complete(request: AiCompletionRequest): Promise<AiCompletion> {
    const response = await invokeLLM({
      model: this.model,
      messages: request.messages,
      max_tokens: request.maxTokens ?? 1200,
      reasoning: { effort: request.reasoningEffort ?? "low" },
      ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
    });
    const text = contentText(response.choices?.[0]?.message?.content).trim();
    if (!text) throw new Error("The configured AI provider returned no content");
    return { text, model: response.model || this.model, usage: response.usage };
  }
}

class NoAiProvider implements AiProvider {
  readonly name = "none" as const;
  readonly configured = false;
  readonly model = "";
  async complete(): Promise<AiCompletion> {
    throw new Error("AI is not configured (set ANTHROPIC_API_KEY)");
  }
}

let provider: AiProvider | null = null;

export function getAiProvider(): AiProvider {
  if (provider) return provider;
  const customModel = process.env.LABBIO_AI_MODEL?.trim();
  if (process.env.ANTHROPIC_API_KEY?.trim()) provider = new AnthropicAiProvider();
  else if (process.env.AI_API_URL?.trim() && process.env.AI_API_KEY?.trim() && customModel) provider = new CustomAiProvider(customModel);
  else provider = new NoAiProvider();
  return provider;
}

/** Tests swap in a fake provider (null = read the environment again). */
export function setAiProviderForTests(p: AiProvider | null) {
  provider = p;
}

export function resetAiProviderForTests() {
  provider = null;
}

export function stripJsonFences(value: string): string {
  return value.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
}

export function parseProviderJson<T>(text: string, parse: (value: unknown) => T): T {
  try {
    return parse(JSON.parse(stripJsonFences(text)));
  } catch {
    throw new Error("The AI provider returned invalid structured data");
  }
}
