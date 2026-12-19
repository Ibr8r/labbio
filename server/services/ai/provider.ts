import { invokeLLM, type Message, type OutputSchema } from "../../_core/llm";

export type AiProviderName = "builtin";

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
  complete(request: AiCompletionRequest): Promise<AiCompletion>;
}

const DEFAULT_MODEL = "gpt-6-luna";

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part === "object" && "text" in part && typeof part.text === "string" ? part.text : "")).join("");
}

class BuiltInAiProvider implements AiProvider {
  readonly name = "builtin" as const;
  readonly model = process.env.LABBIO_AI_MODEL?.trim() || DEFAULT_MODEL;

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

let provider: AiProvider | null = null;

export function getAiProvider(): AiProvider {
  return (provider ??= new BuiltInAiProvider());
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
