import type { LocalModels } from "./types";

// One-line company summaries from the site's own words (stage 2b), by the
// tier's Qwen. Null on Macs without a language model.

const SCHEMA = { type: "object", properties: { summary: { type: "string", maxLength: 160 } }, required: ["summary"] };
const SYSTEM =
  "You write one plain sentence (at most 25 words) saying what a company does and for whom, from its own website text. No marketing words, no claims that aren't in the text. Answer only with JSON.";

export async function companySummary(models: LocalModels, parts: { name: string; title?: string | null; description?: string | null; text?: string | null }): Promise<string | null> {
  if (!models.has.llm) return null;
  const text = [parts.title, parts.description, parts.text].filter(Boolean).join("\n").slice(0, 4000);
  if (text.trim().length < 40) return null;
  const r = await models.generateJson<{ summary?: string }>(`Company: ${parts.name}\n\nWebsite text:\n${text}`, SCHEMA, { system: SYSTEM, maxTokens: 120 });
  const s = r?.summary?.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 200) : null;
}
