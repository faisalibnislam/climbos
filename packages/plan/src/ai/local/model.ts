// A local language model (Qwen through llama.cpp in the Mac app's shell) as an
// AI SDK model, so every feature's call (generateText with Output.object and
// its zod schema) runs on it unchanged, with the same checks it runs on the
// cloud. Structured answers are grammar-constrained: the schema goes to
// llama.cpp, which can only sample JSON that matches it, and the schema with
// its field descriptions is also shown to the model in the system message,
// because a small model writes better when it sees what each field is for.

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamPart } from "@ai-sdk/provider";

export type LocalMessage = { role: "system" | "user" | "assistant"; content: string };

export type LocalGenerateRequest = { messages: LocalMessage[]; schema?: Record<string, unknown>; maxTokens: number };

/** What the shell's models.generate answers (src-tauri/src/models/mod.rs). */
export type LocalGenerated = {
  text: string;
  promptTokens: number;
  tokens: number;
  cut: boolean;
  loadMs?: number;
  firstTokenMs: number;
  tokensPerSecond?: number;
  ms: number;
  peakMemory?: number;
};

export type LocalGenerate = (req: LocalGenerateRequest) => Promise<LocalGenerated>;

/** One call's timings, kept for the router's log and the quality gate. */
export type LocalCall = { firstTokenMs: number; ms: number; loadMs: number; promptTokens: number; tokens: number; tokensPerSecond: number; peakMemory: number; cut: boolean };

const JSON_RULE = "Answer with one JSON object that matches this JSON Schema. Follow each field's description. Write only facts given to you.";

/** The schema without keys llama.cpp's grammar converter doesn't need. */
export function grammarSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, ...rest } = schema;
  return rest;
}

/** The AI SDK prompt as chat turns: text parts only (local models take no files or tools). */
export function toMessages(options: Pick<LanguageModelV4CallOptions, "prompt" | "responseFormat">): LocalMessage[] {
  const out: LocalMessage[] = [];
  for (const m of options.prompt) {
    if (m.role === "system") out.push({ role: "system", content: m.content });
    else if (m.role === "user" || m.role === "assistant") {
      const text = m.content
        .map((p) => (p.type === "text" ? p.text : ""))
        .filter(Boolean)
        .join("\n");
      if (text) out.push({ role: m.role, content: text });
    }
  }
  const rf = options.responseFormat;
  if (rf?.type === "json" && rf.schema) {
    const note = `${JSON_RULE}\n${JSON.stringify(grammarSchema(rf.schema as Record<string, unknown>))}`;
    const sys = out.find((m) => m.role === "system");
    if (sys) sys.content = `${sys.content}\n\n${note}`;
    else out.unshift({ role: "system", content: note });
  }
  return out;
}

export class LocalLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  readonly provider = "local";
  readonly supportedUrls = {};
  /** Every call's timings, newest last. */
  readonly calls: LocalCall[] = [];
  /** The text of every prompt sent, for the router's language check. */
  readonly prompts: string[] = [];

  constructor(
    readonly modelId: string,
    private readonly generate: LocalGenerate,
    private readonly opts: { maxTokens?: number } = {},
  ) {}

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const messages = toMessages(options);
    this.prompts.push(messages.filter((m) => m.role === "user").map((m) => m.content).join("\n"));
    const rf = options.responseFormat;
    const schema = rf?.type === "json" && rf.schema ? grammarSchema(rf.schema as Record<string, unknown>) : undefined;
    const limit = this.opts.maxTokens ?? 1500;
    const maxTokens = Math.min(options.maxOutputTokens ?? limit, limit);
    const r = await this.generate({ messages, ...(schema ? { schema } : {}), maxTokens });
    this.calls.push({
      firstTokenMs: r.firstTokenMs,
      ms: r.ms,
      loadMs: r.loadMs ?? 0,
      promptTokens: r.promptTokens,
      tokens: r.tokens,
      tokensPerSecond: r.tokensPerSecond ?? 0,
      peakMemory: r.peakMemory ?? 0,
      cut: r.cut,
    });
    return {
      content: [{ type: "text", text: r.text }],
      finishReason: { unified: r.cut ? "length" : "stop", raw: r.cut ? "length" : "stop" },
      usage: {
        inputTokens: { total: r.promptTokens, noCache: r.promptTokens, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: r.tokens, text: r.tokens, reasoning: 0 },
      },
      response: { modelId: this.modelId, timestamp: new Date() },
      warnings: [],
    };
  }

  async doStream(options: LanguageModelV4CallOptions) {
    const r = await this.doGenerate(options);
    const text = r.content[0]?.type === "text" ? r.content[0].text : "";
    const parts: LanguageModelV4StreamPart[] = [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "0" },
      { type: "text-delta", id: "0", delta: text },
      { type: "text-end", id: "0" },
      { type: "finish", usage: r.usage, finishReason: r.finishReason },
    ];
    return {
      stream: new ReadableStream<LanguageModelV4StreamPart>({
        start(c) {
          for (const p of parts) c.enqueue(p);
          c.close();
        },
      }),
    };
  }
}
