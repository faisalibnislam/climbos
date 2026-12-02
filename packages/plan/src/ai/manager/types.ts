// The local AI model manager's shared types (Admin › Local AI models;
// docs/mac-architecture-plan.md stage 2b, "Model manager"). Each Mac manages
// its own model files; this is what it keeps about them and what the team sees.
//
// Pure: no Node, no database. The Mac engine (apps/mac/src/engine/models/
// manager.ts) stores ManagerState in climbos_local.settings and runs the
// downloads and gates; these modules decide.

import type { ModelResult } from "../local/approvals";
import type { LocalAiMode, MemoryTier } from "../local";

/** One file of a pinned model version: where it is on Hugging Face and its checksum. */
export type PinFile = {
  /** The file's name in the data folder (model.gguf, model.onnx, tokenizer.json). */
  path: string;
  /** SHA-256 of the file, from Hugging Face's LFS record (mandatory: a file without one is never loaded). */
  sha256: string;
  size: number;
  hf: { repo: string; revision: string; file: string };
};

/** A model version: the model's name and every file, pinned to a commit with its checksum. */
export type Pin = {
  name: string;
  /** The Hugging Face commit of the files. */
  revision: string;
  files: PinFile[];
  /** Where it came from: shipped with the app, a newer commit of the same repository, or a new model. */
  origin: "manifest" | "update" | "new_model";
  recordedAt: string;
};

export type ModelRole = "llm" | "embed" | "entities" | "speech";

/** A model the catalogue knows: the shipped manifest's entries plus new models this Mac switched to. */
export type CatalogModel = {
  name: string;
  label: string;
  purpose: string;
  kind: ModelRole;
  licence: string;
  source: string;
  files: PinFile[];
  minTier: MemoryTier;
  defaultFor: MemoryTier[];
  params: number;
  activeParams: number;
  memory: number;
};

/** `name@revision`: one version of one model. */
export const versionKey = (name: string, revision: string) => `${name}@${revision}`;
export const shortVersion = (repo: string, revision: string) => `${repo}@${revision.slice(0, 8)}`;

export type CandidateStatus =
  /** Seen on Hugging Face; waits for its turn to download. */
  | "found"
  | "downloading"
  /** Downloaded to staging; its checksum is being checked. */
  | "checking"
  /** Its quality gate is running on this Mac. */
  | "gating"
  /** Passed at least as well as the current one: switches automatically (or waits for an Admin when auto-update is off). */
  | "passed"
  | "switched"
  /** Failed the gate, the checksum or the download; kept with the reason so it isn't tried again. */
  | "failed"
  /** Its download stopped (the connection kept dropping, or someone stopped it): Retry or Remove, never tried again on its own. */
  | "stopped"
  /** Not tried: the reason says why (licence, no in-app gate, too big for this Mac, no checksum published). */
  | "held";

/** A newer version of a pinned model, or a new model from a watched family. */
export type Candidate = {
  key: string;
  kind: "update" | "new_model";
  /** The model it would replace or join: for an update, the same name. */
  name: string;
  label: string;
  role: ModelRole;
  family: string;
  repo: string;
  licence: string;
  pin: Pin;
  bytes: number;
  params: number;
  activeParams: number;
  minTier: MemoryTier;
  status: CandidateStatus;
  /** One line: what happens next or why it stopped. */
  why: string;
  foundAt: string;
  updatedAt: string;
  /** Download progress while downloading. */
  received?: number;
  /** Downloads that broke off and were tried again on their own (at most 3, then it waits as "stopped"). */
  retries?: number;
  /** This Mac's gate results, per feature. */
  gate?: Record<string, ModelResult>;
  /** What the switch would change (per feature), once gated. */
  plan?: FeatureSwitch[];
  /**
   * A model from a family this Mac doesn't use yet (owner, 2026-12-02): staged and gated automatically, then it waits
   * for an Owner or Admin ("Ready to switch") even with auto-update on. New versions of pinned models switch on their own.
   */
  needsApproval?: boolean;
};

/** One feature's model before and after a switch. */
export type FeatureSwitch = {
  feature: string;
  from: string | null;
  to: string;
  fromScore: number | null;
  toScore: number;
  /** Bytes of each, so "bigger" is visible. */
  fromBytes: number | null;
  toBytes: number;
};

export type SwitchRecord = {
  id: string;
  at: string;
  kind: "update" | "new_model" | "rollback" | "override";
  model: string;
  /** Versions as repo@revision. */
  from: string | null;
  to: string;
  features: FeatureSwitch[];
  reason: string;
  /** Who: "auto" or the person's id. */
  by: string;
};

/** What a switch replaced, so one click puts it back (kept until the new one ran cleanly for 7 days). */
export type Rollback = {
  switchId: string;
  model: string;
  at: string;
  /** The pin that was active before (an update), or null (a new model: rollback removes it from use). */
  previous: Pin | null;
  /** The measured results that were in force for the replaced version. */
  previousMeasured: Record<string, ModelResult> | null;
  /** Features this switch marked superseded (a bigger model took them over). */
  superseded: { feature: string; model: string }[];
  /** Local errors seen with the new version since the switch. */
  errors: number;
  lastErrorAt: string | null;
};

export type ManagerState = {
  version: 1;
  /** The active pin per model, when it isn't the manifest's. */
  active: Record<string, Pin>;
  /** New models this Mac switched to (not in the shipped manifest). */
  extras: Record<string, CatalogModel>;
  /** This Mac's own gate results per model version (versionKey), per feature. */
  measured: Record<string, { at: string; features: Record<string, ModelResult> }>;
  /** Features whose model was replaced by a bigger one that scored at least 0.05 better: the smaller is skipped there. */
  superseded: Record<string, { model: string; by: string; at: string }[]>;
  candidates: Record<string, Candidate>;
  rollbacks: Record<string, Rollback>;
  history: SwitchRecord[];
  lastCheck: { at: string; ok: boolean; error: string | null; found: number } | null;
  lastUsed: Record<string, string>;
  /** The last download, checksum or gate failure per model. */
  failures: Record<string, { at: string; what: string }>;
  /**
   * Models someone removed on this Mac (by name): automatic downloads and updates skip them until someone downloads them
   * again (Download, Download recommended, the mic).
   */
  removed: Record<string, { by: string; at: string }>;
};

export const emptyState = (): ManagerState => ({
  version: 1,
  active: {},
  extras: {},
  measured: {},
  superseded: {},
  candidates: {},
  rollbacks: {},
  history: [],
  lastCheck: null,
  lastUsed: {},
  failures: {},
  removed: {},
});

/** Reads a stored state, dropping anything malformed (a bad row never stops the engine). */
export function parseState(raw: unknown): ManagerState {
  const v = typeof raw === "string" ? safeJson(raw) : raw;
  if (!v || typeof v !== "object" || Array.isArray(v) || (v as { version?: unknown }).version !== 1) return emptyState();
  const s = v as Partial<ManagerState>;
  const obj = <T>(x: unknown): Record<string, T> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, T>) : {});
  return {
    version: 1,
    active: obj(s.active),
    extras: obj(s.extras),
    measured: obj(s.measured),
    superseded: obj(s.superseded),
    candidates: obj(s.candidates),
    rollbacks: obj(s.rollbacks),
    history: Array.isArray(s.history) ? s.history.slice(-100) : [],
    lastCheck: s.lastCheck ?? null,
    lastUsed: obj(s.lastUsed),
    failures: obj(s.failures),
    removed: obj(s.removed),
  };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The team's model policy (platform setting `local_ai_models`, synced to every Mac). */
export type TeamModelPolicy = {
  /** Switch to a new version or model once it passed its gate here (owner: on). */
  autoUpdate: boolean;
  /** Download this Mac's recommended models by themselves, in the background (idle, on power, not metered; owner: on). */
  autoDownload: boolean;
  /** Background downloads wait on a metered (expensive or constrained) network. */
  pauseOnMetered: boolean;
  /** Background downloads wait while the Mac runs on battery. */
  pauseOnBattery: boolean;
  /** Per-feature model chosen by an Admin; null keeps the mode's choice. */
  overrides: Record<string, string>;
};

export const MODEL_POLICY_SETTING = "local_ai_models";

export const DEFAULT_POLICY: TeamModelPolicy = { autoUpdate: true, autoDownload: true, pauseOnMetered: true, pauseOnBattery: true, overrides: {} };

export function parsePolicy(raw: unknown): TeamModelPolicy {
  const v = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const bool = (k: keyof TeamModelPolicy) => (typeof v[k] === "boolean" ? (v[k] as boolean) : (DEFAULT_POLICY[k] as boolean));
  const overrides: Record<string, string> = {};
  if (v.overrides && typeof v.overrides === "object" && !Array.isArray(v.overrides)) {
    for (const [f, m] of Object.entries(v.overrides as Record<string, unknown>)) if (typeof m === "string" && m && f.length <= 60) overrides[f] = m.slice(0, 80);
  }
  return { autoUpdate: bool("autoUpdate"), autoDownload: bool("autoDownload"), pauseOnMetered: bool("pauseOnMetered"), pauseOnBattery: bool("pauseOnBattery"), overrides };
}

/** What each Mac reports to the team (synced climbos_team.device_models), written only when it changes. */
export type DeviceModelReport = {
  tier: MemoryTier;
  mode: LocalAiMode;
  autoUpdate: boolean;
  /** Bytes of model files on this Mac, in whole 100 MB steps (so small changes don't rewrite the row). */
  diskUsedMb: number;
  diskFreeGb: number | null;
  models: { name: string; version: string; status: "ready" | "downloading" | "failed" | "update_available" | "checking" }[];
  /** Each feature's model on this Mac now (null: not local). */
  features: Record<string, string | null>;
  lastCheck: string | null;
  switches: number;
};
