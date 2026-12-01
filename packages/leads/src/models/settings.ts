// Which local-model steps run (stage 2b), from the platform setting
// `local_models` (Admin › Settings). A step missing from the setting takes its
// default here: on only where the quality gate showed it beats the rules with
// no drop in precision (packages/leads/quality/evaluate.ts; the latest table is
// in docs/mac-architecture-plan.md 2b).

export type ModelStep = "people" | "titles" | "industry" | "signals" | "duplicates" | "summaries" | "learned_scoring";

export const MODEL_STEPS: { step: ModelStep; label: string; description: string; needs: ("embed" | "entities" | "llm")[] }[] = [
  { step: "people", label: "People on thin team pages", description: "GLiNER, then Qwen on larger Macs, reads team pages the rules found too few people on.", needs: ["entities"] },
  { step: "titles", label: "Titles the rules can't place", description: "Unmatched job titles take the department and level of the nearest known title.", needs: ["embed"] },
  { step: "industry", label: "Industry from the website", description: "Top 3 industries by meaning from the site's own description.", needs: ["embed"] },
  { step: "signals", label: "News signals by meaning", description: "Headlines become signals only when they read like funding, expansion, hires, launches or partnerships.", needs: ["embed"] },
  { step: "duplicates", label: "Duplicate suggestions", description: "Companies that read alike are suggested as duplicates; nothing is merged automatically.", needs: ["embed"] },
  { step: "summaries", label: "One-line company summaries", description: "Qwen writes what each company does from its website (16 GB Macs and up).", needs: ["llm"] },
  { step: "learned_scoring", label: "Lead scoring that learns", description: "After about 50 replies or wins, a score learned from your outcomes appears next to the fixed one.", needs: [] },
];

export type ModelSwitches = Record<ModelStep, boolean>;

/** Defaults from the quality gate (2026-12-01 run): see evaluate.ts and the plan's table. */
export const DEFAULT_SWITCHES: ModelSwitches = {
  people: false,
  titles: false,
  industry: false,
  signals: false,
  duplicates: false,
  summaries: false,
  learned_scoring: false,
};

export const LOCAL_MODELS_SETTING = "local_models";

export function parseSwitches(value: unknown): ModelSwitches {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SWITCHES };
  for (const s of MODEL_STEPS) if (typeof v[s.step] === "boolean") out[s.step] = v[s.step] as boolean;
  return out;
}
