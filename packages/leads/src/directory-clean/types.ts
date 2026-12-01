import type { Department, Seniority } from "../clean/titles";

// The Directory's AI clean-up pass (docs/mac-architecture-plan.md, stage 2,
// "AI clean-up"): after an import, the values the import's rules left
// unresolved are collected once each (never per row), run through more rules,
// then the smallest local model that is good enough (e5 for titles and
// industries, GLiNER for places and to rescue real names from the junk rules),
// and Qwen only for the few still ambiguous. Each result is a value-level fact
// with no personal data (title -> seniority and department, industry text ->
// industry, place text -> place, company name -> the name it is a variant of),
// so it can be cached, reused by later imports and shared with the team.

/** The value-level fields the pass cleans. Junk rows are person-level and stay in the Directory (junk.ts). */
export const CLEAN_FIELDS = ["title", "company", "industry", "place"] as const;
export type CleanField = (typeof CLEAN_FIELDS)[number];

/** Who made a suggestion, kept with it as `cleaned_by`. */
export const CLEAN_METHODS = ["rule", "e5", "gliner", "qwen"] as const;
export type CleanMethod = (typeof CLEAN_METHODS)[number];

export type TitleSuggestion = { seniority: Seniority | null; department: Department | null; region: string | null };
export type IndustrySuggestion = { industry: string };
export type PlaceSuggestion = { city: string | null; state: string | null; country: string | null };
export type CompanySuggestion = { name: string; evidence: string };

export type Suggestion = TitleSuggestion | IndustrySuggestion | PlaceSuggestion | CompanySuggestion;
export type SuggestionOf<F extends CleanField> = F extends "title"
  ? TitleSuggestion
  : F extends "industry"
    ? IndustrySuggestion
    : F extends "place"
      ? PlaceSuggestion
      : CompanySuggestion;

/**
 * One distinct value to clean, as the Directory collected it: its key (the
 * normalised text DuckDB built, aic_key()), the text as written, how many rows
 * have it, and context the rules may use. Context never holds personal data:
 * for a title, nothing; for an industry, nothing; for a place, its three parts;
 * for a company name, the other names with the same domain or place.
 */
export type CleanItem = {
  key: string;
  value: string;
  rows: number;
  /** Places: the row's own columns. */
  place?: { city: string | null; state: string | null; country: string | null };
  /** Company names: the group of names it was found with and the evidence for the group. */
  company?: { group: string; evidence: "domain" | "place"; names: { key: string; value: string; rows: number }[] };
  /** Company names the rules couldn't call the same as their group's name: that name (for e5). */
  canonical?: string;
};

/** A result for one value: the suggestion (null when nothing could be said), who made it and how sure it is. */
export type Verdict<F extends CleanField = CleanField> = {
  key: string;
  field: F;
  suggestion: SuggestionOf<F> | null;
  method: CleanMethod;
  /** 0-1, comparable within a field and method (thresholds.ts sets what applies on its own). */
  confidence: number;
  /** The model and its pinned version ("e5-small@614241f"), or "rules@<version>". */
  model: string;
  /** Why, in a few words ("nearest known title: Head of Sales"). */
  reason: string;
};

/** What the model phases need from the local models (the shell's models.* commands for now; see models.ts). */
export type CleanModels = {
  has: { embed: boolean; entities: boolean; llm: boolean };
  /** Pinned versions of what is installed ("e5-small@614241f"), null when that kind isn't. */
  versions: { embed: string | null; entities: string | null; llm: string | null };
  embed(texts: string[]): Promise<number[][]>;
  extractEntities(text: string, labels: string[], threshold?: number): Promise<{ text: string; label: string; score: number; start: number; end: number }[]>;
  generateJson<T = unknown>(prompt: string, schema: Record<string, unknown>, opts?: { system?: string; maxTokens?: number }): Promise<T | null>;
};

/** The rules' own version: bump it when a rule changes, so cached results are worked out again. */
export const RULES_VERSION = 1;
export const RULES_MODEL = `rules@${RULES_VERSION}`;
