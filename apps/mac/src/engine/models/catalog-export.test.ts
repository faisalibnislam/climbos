// The models manager's data for the Rust side (src-tauri/src/models/catalog.json, read by models/catalog.rs): the
// shipped model manifest, the AI features and their gate results, the model families, enrichment's model steps and
// the manager's constants, exported from the TypeScript that stays their one source. Also the AI router's cloud
// side for Admin › Local AI models (src-tauri/src/models/manager/ai_admin.json, read by manager/ai_admin.rs): the
// cloud providers and their default chain, model prices, default models, each AI feature's model tier and the
// spending-limit settings.
//
// These tests fail when a JSON is out of date. Rewrite both with:
//   UPDATE_MODEL_CATALOG=1 pnpm vitest run apps/mac/src/engine/models/catalog-export.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SWITCHES, MODELS, MODELS_BASE_URL, MODEL_STEPS, SPEECH_MODEL } from "@climbos/leads/models";
import { AI_FEATURES } from "../../../../web/src/lib/ai-features";
import {
  CLOUD_CHAIN_SETTING,
  CLOUD_PROVIDERS,
  DEFAULT_CLOUD_CHAIN,
  DEFAULT_MODELS,
  FALLBACK_REASONS,
  LOCAL_AI_GATE,
  LOCAL_AI_MODES,
  LOCAL_FEATURES,
  MEMORY_TIERS,
  MODEL_PRICES,
  priceOf,
  SPEED_BUDGETS,
} from "../../../../../packages/plan/src/ai";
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
import { LOCAL_AI_SETTING } from "./ai-local";
import { CLOUD_SPEND_SETTINGS, DEFAULT_CLOUD_MONTHLY_USD } from "./cloud-budget";

const FILE = join(__dirname, "../../../src-tauri/src/models/catalog.json");
const AI_ADMIN_FILE = join(__dirname, "../../../src-tauri/src/models/manager/ai_admin.json");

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

export function aiAdminJson(): string {
  const data = {
    note: "Generated from TypeScript by apps/mac/src/engine/models/catalog-export.test.ts. Don't edit by hand.",
    localAiSetting: LOCAL_AI_SETTING,
    cloudProviders: CLOUD_PROVIDERS,
    cloudChainSetting: CLOUD_CHAIN_SETTING,
    defaultCloudChain: DEFAULT_CLOUD_CHAIN,
    modelPrices: MODEL_PRICES,
    // What priceOf charges for a model the table doesn't list (the table's highest price).
    unlistedPrice: priceOf("anthropic", "\u0000 a model no table lists"),
    defaultModels: DEFAULT_MODELS,
    featureTiers: Object.fromEntries(Object.entries(AI_FEATURES).map(([k, v]) => [k, (v as { tier: string }).tier])),
    cloudSpendSettings: CLOUD_SPEND_SETTINGS,
    // The order the limits are saved in (Object.entries order); Rust's maps don't keep it.
    cloudSpendKeys: Object.keys(CLOUD_SPEND_SETTINGS),
    defaultCloudMonthlyUsd: DEFAULT_CLOUD_MONTHLY_USD,
  };
  return `${JSON.stringify(data, null, 1)}\n`;
}

describe("the models catalogue for the Rust side", () => {
  it("is up to date with the TypeScript", () => {
    const fresh = catalogJson();
    if (process.env.UPDATE_MODEL_CATALOG) writeFileSync(FILE, fresh);
    expect(readFileSync(FILE, "utf8"), "run with UPDATE_MODEL_CATALOG=1 to rewrite it").toBe(fresh);
  });

  it("has the AI router's cloud data up to date with the TypeScript", () => {
    const fresh = aiAdminJson();
    if (process.env.UPDATE_MODEL_CATALOG) writeFileSync(AI_ADMIN_FILE, fresh);
    expect(readFileSync(AI_ADMIN_FILE, "utf8"), "run with UPDATE_MODEL_CATALOG=1 to rewrite it").toBe(fresh);
  });
});
