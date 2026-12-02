// The models manager's data for the Rust side (src-tauri/src/models/catalog.json, read by models/catalog.rs): the
// shipped model manifest, the AI features and their gate results, the model families, enrichment's model steps and
// the manager's constants, exported from the TypeScript that stays their one source.
//
// This test fails when the JSON is out of date. Rewrite it with:
//   UPDATE_MODEL_CATALOG=1 pnpm vitest run apps/mac/src/engine/models/catalog-export.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SWITCHES, MODELS, MODELS_BASE_URL, MODEL_STEPS, SPEECH_MODEL } from "@climbos/leads/models";
import { AI_FEATURES } from "../../../../web/src/lib/ai-features";
import { FALLBACK_REASONS, LOCAL_AI_GATE, LOCAL_AI_MODES, LOCAL_FEATURES, MEMORY_TIERS, SPEED_BUDGETS } from "../../../../../packages/plan/src/ai";
import {
  ALLOWED_LICENCES,
  AUTO_ROLLBACK_ERRORS,
  DEFAULT_POLICY,
  GATED_ROLES,
  MIN_FREE_BYTES,
  MODEL_FAMILIES,
  MODEL_JOB_FEATURES,
  MODEL_JOB_GATE,
  MODEL_POLICY_SETTING,
  ROLE_FEATURES,
  ROLLBACK_DAYS,
} from "../../../../../packages/plan/src/ai/manager";

const FILE = join(__dirname, "../../../src-tauri/src/models/catalog.json");

export function catalogJson(): string {
  const data = {
    note: "Generated from TypeScript by apps/mac/src/engine/models/catalog-export.test.ts. Don't edit by hand.",
    modelsBaseUrl: MODELS_BASE_URL,
    models: MODELS,
    speechModel: SPEECH_MODEL,
    modelSteps: MODEL_STEPS,
    defaultSwitches: DEFAULT_SWITCHES,
    aiFeatures: Object.fromEntries(Object.entries(AI_FEATURES).map(([k, v]) => [k, { label: (v as { label: string }).label }])),
    localFeatures: LOCAL_FEATURES,
    // Object key order is the order features are shown and routed in; Rust's maps don't keep it.
    localFeatureNames: Object.keys(LOCAL_FEATURES),
    jobFeatureNames: Object.keys(MODEL_JOB_FEATURES),
    speedBudgets: SPEED_BUDGETS,
    memoryTiers: MEMORY_TIERS,
    localAiModes: LOCAL_AI_MODES,
    fallbackReasons: FALLBACK_REASONS,
    localAiGate: LOCAL_AI_GATE,
    modelJobFeatures: MODEL_JOB_FEATURES,
    modelJobGate: MODEL_JOB_GATE,
    roleFeatures: ROLE_FEATURES,
    gatedRoles: GATED_ROLES,
    families: MODEL_FAMILIES.map((f) => JSON.parse(JSON.stringify(f, (_k, v: unknown) => (v instanceof RegExp ? { $regex: v.source, flags: v.flags } : v)))),
    allowedLicences: ALLOWED_LICENCES,
    defaultPolicy: DEFAULT_POLICY,
    modelPolicySetting: MODEL_POLICY_SETTING,
    rollbackDays: ROLLBACK_DAYS,
    autoRollbackErrors: AUTO_ROLLBACK_ERRORS,
    minFreeBytes: MIN_FREE_BYTES,
  };
  return `${JSON.stringify(data, null, 1)}\n`;
}

describe("the models catalogue for the Rust side", () => {
  it("is up to date with the TypeScript", () => {
    const fresh = catalogJson();
    if (process.env.UPDATE_MODEL_CATALOG) writeFileSync(FILE, fresh);
    expect(readFileSync(FILE, "utf8"), "run with UPDATE_MODEL_CATALOG=1 to rewrite it").toBe(fresh);
  });
});
