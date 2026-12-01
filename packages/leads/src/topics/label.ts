import { checkGroupLabel } from "./groups";
import type { LocalModels } from "../models/types";

// A short name for a topic group from the local Qwen (16 GB Macs and up,
// switch "topic_labels"), given the group's terms and a few of its companies'
// descriptions. The name is kept only when checkGroupLabel finds it shares a
// word with the terms; otherwise the terms' name stays.

export const GROUP_LABEL_SCHEMA = {
  type: "object",
  properties: { label: { type: "string", maxLength: 40 } },
  required: ["label"],
} as const;

export function groupLabelPrompt(terms: readonly string[], examples: readonly string[]): string {
  return [
    "These companies were grouped together because their websites describe similar work.",
    `Words that set the group apart: ${terms.slice(0, 8).join(", ")}.`,
    "Some of the companies:",
    ...examples.slice(0, 5).map((e) => `- ${e.replace(/\s+/g, " ").slice(0, 200)}`),
    "Name the group in 2 to 4 plain words that say what these companies do, using the words above where they fit (for example \"Dental clinics\" or \"Freight forwarding\"). No company names.",
  ].join("\n");
}

/** Qwen's checked name for a group, or null (no language model, or the name didn't match the terms). */
export async function qwenGroupLabel(models: LocalModels, terms: readonly string[], examples: readonly string[]): Promise<string | null> {
  if (!models.has.llm || !terms.length) return null;
  const out = await models.generateJson<{ label?: string }>(groupLabelPrompt(terms, examples), GROUP_LABEL_SCHEMA as unknown as Record<string, unknown>, { maxTokens: 40 });
  return checkGroupLabel(out?.label, terms);
}
