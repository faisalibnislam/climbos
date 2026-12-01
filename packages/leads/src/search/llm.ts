// The small local Qwen for what the rules couldn't place (docs/intelligence-reference.md
// "Search"). Only the leftover words go to it, with a JSON schema whose
// values are the page's own (so it can't invent a seniority or an industry),
// and its answer is checked again here: every value must be a known one and
// the words it read must be in the text. What it finds is always *asked*,
// never applied: the rules' chips are the only ones that apply on their own.

import { INDUSTRIES } from "../clean/industries";
import { DEPARTMENTS, DEPARTMENT_LABELS, SENIORITIES, SENIORITY_LABELS } from "../clean/titles";
import { SIGNAL_KINDS, KIND_LABEL } from "../intent/kinds";
import { COUNTRY_NAME, baseLexicon, norm } from "./lexicon";
import { fieldsFor, PAGE_LABEL } from "./pages";
import { chipId, FIELD_LABEL, type Ambiguity, type Chip, type DynamicVocab, type Field, type PageId, type ParseResult } from "./types";

/** Fields the model may fill, with their allowed values (null: free text, checked against the words). */
function allowed(page: PageId, vocab?: DynamicVocab): Partial<Record<Field, { values: string[] | null; label: (v: string) => string }>> {
  baseLexicon();
  const f = fieldsFor(page);
  const out: Partial<Record<Field, { values: string[] | null; label: (v: string) => string }>> = {};
  if (f.has("seniority")) out.seniority = { values: [...SENIORITIES], label: (v) => SENIORITY_LABELS[v as keyof typeof SENIORITY_LABELS] ?? v };
  if (f.has("department")) out.department = { values: DEPARTMENTS.filter((d) => d !== "other"), label: (v) => DEPARTMENT_LABELS[v as keyof typeof DEPARTMENT_LABELS] ?? v };
  if (f.has("industry")) out.industry = { values: [...new Set(INDUSTRIES.map((i) => i.name))], label: (v) => v };
  if (f.has("country")) out.country = { values: [...COUNTRY_NAME.keys()], label: (v) => COUNTRY_NAME.get(v) ?? v };
  if (f.has("signal_kind")) out.signal_kind = { values: [...SIGNAL_KINDS], label: (v) => KIND_LABEL[v as keyof typeof KIND_LABEL] ?? v };
  if (f.has("topic") && vocab?.topics?.length) out.topic = { values: vocab.topics.map((t) => t.name), label: (v) => v };
  if (f.has("city")) out.city = { values: null, label: (v) => v };
  if (f.has("company")) out.company = { values: null, label: (v) => v };
  return out;
}

export type ModelAsk = { system: string; prompt: string; schema: Record<string, unknown>; maxTokens: number };

/** The call for the leftover words, or null when there's nothing for the model to place. */
export function modelAsk(page: PageId, leftover: string, vocab?: DynamicVocab): ModelAsk | null {
  const words = leftover.trim();
  if (words.split(/\s+/).length < 1 || words.length < 3) return null;
  const fields = allowed(page, vocab);
  const names = Object.keys(fields) as Field[];
  if (!names.length) return null;
  const item = (field: Field) => {
    const vals = fields[field]!.values;
    return {
      type: "object",
      properties: { field: { const: field }, value: vals ? { enum: vals } : { type: "string", maxLength: 60 }, words: { type: "string", maxLength: 80 } },
      required: ["field", "value", "words"],
      additionalProperties: false,
    };
  };
  const schema = {
    type: "object",
    properties: { filters: { type: "array", maxItems: 3, items: { anyOf: names.map(item) } } },
    required: ["filters"],
    additionalProperties: false,
  };
  const list = names.map((n) => `${n}${fields[n]!.values && fields[n]!.values!.length <= 20 ? ` (${fields[n]!.values!.join(", ")})` : ""}`).join("; ");
  return {
    system: "You turn words from a sales tool's search box into filters. Use only the fields given. Use only words that are in the text, copied exactly into \"words\". If no filter fits, answer {\"filters\": []}.",
    prompt: `Page: ${PAGE_LABEL[page]}.\nFields: ${list}.\nText: "${words.slice(0, 200)}"`,
    schema,
    maxTokens: 160,
  };
}

type Answer = { filters?: { field?: unknown; value?: unknown; words?: unknown }[] };

/**
 * The model's answer as questions: one per filter it found, checked (a known
 * value, words that are in the text, not already a chip), best guess first and
 * the keyword as the other choice.
 */
export function readModelAnswer(result: ParseResult, answer: unknown, vocab?: DynamicVocab): Ambiguity[] {
  const fields = allowed(result.page, vocab);
  const a = (answer ?? {}) as Answer;
  const out: Ambiguity[] = [];
  const text = result.text;
  const ntext = norm(text);
  for (const f of Array.isArray(a.filters) ? a.filters.slice(0, 3) : []) {
    const field = String(f.field ?? "") as Field;
    const value = String(f.value ?? "").trim();
    const words = String(f.words ?? "").trim();
    const spec = fields[field];
    if (!spec || !value || !words || words.length > 80) continue;
    if (spec.values && !spec.values.includes(value)) continue;
    // The words must be in what was typed (and in the leftover words, not a chip's).
    const nw = norm(words);
    if (!nw || !ntext.includes(nw) || !norm(result.keywords).includes(nw)) continue;
    // Free values (a city, a company) must be the words themselves.
    if (!spec.values && norm(value) !== nw) continue;
    const vals = field === "topic" ? [vocab?.topics?.find((t) => t.name === value)?.id ?? ""] : [value];
    if (!vals[0]) continue;
    if (result.chips.some((c) => c.field === field && c.values.includes(vals[0]!))) continue;
    const start = text.toLowerCase().indexOf(words.toLowerCase());
    const span: [number, number] = start >= 0 ? [start, start + words.length] : [0, 0];
    const chip: Chip = { id: chipId(field, vals), field, values: vals, labels: [spec.label(value)], span, confidence: 0.6, source: "model" };
    const id = `model:${field}:${value}`;
    out.push({
      id,
      span,
      text: words,
      question: `Did you mean ${FIELD_LABEL[field].toLowerCase()} = ${chip.labels[0]}?`,
      choices: [
        { id: `${id}:0`, label: `${FIELD_LABEL[field]}: ${chip.labels[0]}`, chips: [chip] },
        { id: `${id}:kw`, label: result.page === "find" || result.page === "people" ? `Keyword “${words}”` : `Records that mention “${words}”`, chips: [], keywords: words },
      ],
    });
  }
  return out;
}
