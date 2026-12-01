// Which local-model steps run (stage 2b), from the platform setting
// `local_models` (Admin › Settings). A step missing from the setting takes its
// default here: on only where the quality gate showed it beats the rules with
// no drop in precision (packages/leads/quality/evaluate.ts; the latest table is
// in docs/mac-architecture-plan.md 2b).

export type ModelStep = "people" | "people_qwen" | "titles" | "industry" | "signals" | "duplicates" | "summaries" | "learned_scoring" | "topics" | "problems" | "topic_groups" | "topic_labels" | "search" | "search_qwen" | "profile_models" | "profile_qwen" | "needs_models" | "needs_qwen";

export const MODEL_STEPS: { step: ModelStep; label: string; description: string; needs: ("embed" | "entities" | "llm")[] }[] = [
  { step: "people", label: "People on thin team pages", description: "GLiNER reads team pages the rules found too few people on.", needs: ["entities"] },
  { step: "people_qwen", label: "Qwen on pages still thin", description: "Qwen then lists people on short team pages GLiNER left thin (16 GB Macs and up).", needs: ["llm"] },
  { step: "titles", label: "Titles the rules can't place", description: "Unmatched job titles take the department and level of the nearest known title.", needs: ["embed"] },
  { step: "industry", label: "Industry from the website", description: "Top 3 industries by meaning from the site's own description.", needs: ["embed"] },
  { step: "signals", label: "News signals by meaning", description: "Headlines become signals only when they read like funding, expansion, hires, launches or partnerships.", needs: ["embed"] },
  { step: "duplicates", label: "Duplicate suggestions", description: "Companies that read alike are suggested as duplicates; nothing is merged automatically.", needs: ["embed"] },
  { step: "summaries", label: "One-line company summaries", description: "Qwen writes what each company does from its website (16 GB Macs and up).", needs: ["llm"] },
  { step: "topics", label: "Signal topics by meaning", description: "Signals the topic rules place only under a broad category go under the nearest specific topic, when it is clearly nearest.", needs: ["embed"] },
  { step: "problems", label: "Opportunity problems by Qwen", description: "Qwen suggests problems from a company's evidence, each citing it, next to the rules' (16 GB Macs and up).", needs: ["llm"] },
  { step: "topic_groups", label: "Companies grouped by topic", description: "Groups companies by what their websites say they do, finds similar companies and look-alikes of your customers.", needs: ["embed"] },
  { step: "topic_labels", label: "Topic names by Qwen", description: "Qwen names each topic group in a few words, kept only when the name matches the group's own words (16 GB Macs and up).", needs: ["llm"] },
  { step: "search", label: "Search by meaning", description: "Search boxes and ⌘K understand job titles and industries by meaning (\"people who run IT\" finds Head of IT, CIO…).", needs: ["embed"] },
  { step: "search_qwen", label: "Qwen for search words the rules can't place", description: "Qwen suggests a filter for leftover words; climbOS always asks before using it (16 GB Macs and up).", needs: ["llm"] },
  // feat/ai-profiles (packages/leads/src/profile): which fields each step may fill is the quality gate's PROFILE_GATE.
  { step: "profile_models", label: "Company profiles: e5 and GLiNER", description: "Business types, industries served and places from the company's own pages, where the rules find none.", needs: ["embed"] },
  { step: "profile_qwen", label: "Company profiles: Qwen", description: "Qwen writes the one-line summary and lists what they sell, each quoting the page (16 GB Macs and up).", needs: ["llm"] },
  { step: "needs_models", label: "Job posts: team by meaning", description: "Job titles the rules can't place take the team of the nearest known title.", needs: ["embed"] },
  { step: "needs_qwen", label: "Job posts: initiatives by Qwen", description: "Qwen reads each job post for projects it describes (a migration, a new site), quoting the post (16 GB Macs and up).", needs: ["llm"] },
  { step: "learned_scoring", label: "Lead scoring that learns", description: "After about 50 replies or wins, a score learned from your outcomes appears next to the fixed one.", needs: [] },
];

export type ModelSwitches = Record<ModelStep, boolean>;

/**
 * Defaults from the quality gate (2026-12-01, held-out half of 201 companies; table in the plan's 2b): on where the
 * step beat the rules with no drop in precision. People by GLiNER: recall 65.9 to 78.5%, precision 94.1 to 94.1%.
 * Titles: both level and department right 49.5 to 58.3%. Industry (rules, else the model): 43 to 52% fair.
 * Off: Qwen for people (precision fell to 92.3-93.7%), signals (rules, else model: precision 70 to 66.7%), and the
 * steps with nothing to compare against (duplicates, summaries, learned scoring).
 */
export const DEFAULT_SWITCHES: ModelSwitches = {
  people: true,
  people_qwen: false,
  titles: true,
  industry: true,
  signals: false,
  duplicates: false,
  summaries: false,
  learned_scoring: false,
  // Intelligence gate (2026-12-01, packages/leads/quality/intel.ts; 94 companies, 273 real headlines labelled by hand):
  // e5 placed 1 of the 169 headlines the rules left at a category, wrongly (placement precision 24.1 to 23.8%, recall
  // 26 to 26%), and no threshold from 0.78 to 0.84 placed more right than wrong. Qwen's problems lifted recall 51.9 to
  // 75.9% (1.7B) / 83.3% (4B) but dropped precision 63.6 to 17.6 / 20.5% (about 250 false opportunities). Both off.
  topics: false,
  problems: false,
  // Stage 2c item 12 (2026-12-01, packages/leads/quality/topics.ts): grouping on (held-out sector purity 81%,
  // similar-company precision 64% against 56% without centring); Qwen's names off (see the plan's table).
  topic_groups: true,
  topic_labels: false,
  // Smart search (packages/leads/quality/search, docs/intelligence-reference.md section 11): meaning on (held-out parse
  // precision 93.4 to 99.4% with it, title expansion 95.6% precise). Qwen for leftover words off: it only ever asks, but
  // its questions were right 1 time in 4 (Qwen3-1.7B) and 2 in 6 (Qwen3-4B) on the 156 queries, so it would mostly ask the
  // wrong thing.
  search: true,
  search_qwen: false,
  // feat/ai-profiles quality gate (packages/leads/quality/profiles.ts; docs/intelligence-reference.md section 12).
  // Only the summary passed for Qwen; e5 and GLiNER passed for no field; e5 titles for posts 0-33% right; Qwen initiatives 9-21%.
  profile_models: false,
  profile_qwen: true,
  needs_models: false,
  needs_qwen: false,
};

export const LOCAL_MODELS_SETTING = "local_models";

export function parseSwitches(value: unknown): ModelSwitches {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SWITCHES };
  for (const s of MODEL_STEPS) if (typeof v[s.step] === "boolean") out[s.step] = v[s.step] as boolean;
  return out;
}
