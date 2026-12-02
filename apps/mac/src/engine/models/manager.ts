// The local AI model manager on this Mac (Admin › Local AI models;
// docs/mac-architecture-plan.md stage 2b, "Model manager"). Owner's request
// (2026-12-02): "best and latest local AI models, managed from the admin
// panel, updated when a new version is released."
//
// - Catalogue: every model with its active pinned version (the manifest's, or
//   a newer one this Mac switched to), what it's used for and why, its status.
// - Updates: at most daily (and "Check now"), Hugging Face is asked for each
//   pinned repository's newest commit and the watched families' new models
//   (packages/plan/src/ai/manager/updates.ts). A candidate downloads to
//   models/staging/, is checked against its SHA-256, and runs the same
//   per-feature gate on this Mac (gate-run.ts). Only when it did at least as
//   well as the current one (a bigger model: +0.05 and within the tier) does it
//   switch, automatically when the team's auto-update is on. The previous
//   version stays for one-click rollback until the new one ran cleanly for 7
//   days; three local errors in that time put it back on their own.
// - Every switch: the audit log (write_platform_audit) and a notification to
//   Owners and Admins (bell and Mac).
// - Pins with a SHA-256 for every file are mandatory: the catalogue resolves
//   only pinned files, and the shell loads none whose checksum isn't recorded.
// - Team: each Mac manages its own files and reports to the synced
//   climbos_team.device_models; the policy (auto-update, download pauses,
//   per-feature overrides) is the synced platform setting local_ai_models.
//
// State lives in climbos_local.settings (this Mac only).

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { modelBytes, modelFileUrl, MODELS, MODEL_STEPS, SPEECH_MODEL, type ModelEntry, type ModelTier } from "@climbos/leads/models";
import { AI_FEATURES } from "../../../../web/src/lib/ai-features";
import { LOCAL_AI_GATE, LOCAL_FEATURES, routeAi, tierRank, type GateResults, type LocalAiMode, type LocalGenerated, type LocalGenerateRequest, type MemoryTier, type ModelResult } from "../../../../../packages/plan/src/ai";
import {
  autoRollbackDue,
  catalogEntry,
  checkForUpdates,
  checkOverride,
  DEFAULT_POLICY,
  diskAllows,
  emptyState,
  GATED_ROLES,
  HfClient,
  mergeGate,
  MIN_FREE_BYTES,
  MODEL_JOB_FEATURES,
  MODEL_JOB_GATE,
  MODEL_POLICY_SETTING,
  parsePolicy,
  parseState,
  pickFor,
  planSwitch,
  retentionOver,
  ROLE_FEATURES,
  ROLLBACK_DAYS,
  shortVersion,
  versionKey,
  type Candidate,
  type DeviceModelReport,
  type ManagerState,
  type Pin,
  type SwitchRecord,
  type TeamModelPolicy,
} from "../../../../../packages/plan/src/ai/manager";
import type { ShellClient } from "../shell";
import { readLocalAiMode } from "./ai-local";
import { BACKGROUND_AFTER_LAUNCH_MS, backgroundModelWait } from "./background-gate";
import { GateStopped, gatedFeatures, runLlmGate, type GateRunInput } from "./gate-run";
import { DownloadPaused, stopReason, type DownloadPriority, type LocalModelsService, type ModelCatalog, type Query } from "./service";

export const MANAGER_KEY = "model_manager";
/** At most one automatic check a day. */
export const CHECK_EVERY_MS = 24 * 3600_000;
const TICK_MS = 10 * 60_000;
/** After people's downloads finish, background work is looked at again this soon. */
/** 1st, 2nd, 3rd, 4th… for a place in line. */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const RESUME_AFTER_MS = 2_000;
/** A trial download that broke off is tried again this many times, then it waits for Retry or Remove. */
const MAX_TRIAL_RETRIES = 3;
/** A recommended model whose download failed is tried again on its own after a day ("Download recommended" any time). */
const AUTO_RETRY_MS = 86_400_000;

export { MODELS_TEAM_SCHEMA } from "./team-schema";

export type Work = { kind: "check" | "download" | "verify" | "gate" | "switch"; name: string; label: string; done: number; total: number; startedAt: number; what: string; slow: string | null };

export type ModelStatus = "not_downloaded" | "downloading" | "checking" | "unverified" | "ready" | "update_available" | "failed";

export type ManagerView = {
  tier: ModelTier;
  totalMemory: number;
  /** The chip as macOS names it ("Apple M5 Pro"), or null from an older shell. */
  chip: string | null;
  mode: LocalAiMode;
  disk: { modelsBytes: number; freeBytes: number | null; minFreeBytes: number };
  loadedLlm: string | null;
  /**
   * What this Mac should have: the recommended models, those still missing (and their size), how many AI features run
   * locally now out of those that can here, how many have no local model yet, and the automatic download's state.
   */
  recommended: { models: string[]; missing: string[]; missingBytes: number; ready: number; features: number; cloudOnly: number; auto: { on: boolean; why: string | null } };
  policy: TeamModelPolicy;
  canManage: boolean;
  work: Work | null;
  lastCheck: ManagerState["lastCheck"];
  nextCheck: string | null;
  models: {
    name: string;
    label: string;
    role: string;
    purpose: string;
    licence: string;
    version: string;
    repo: string;
    bytes: number;
    memory: number;
    minTier: string;
    forThisMac: boolean;
    status: ModelStatus;
    statusWhy: string | null;
    lastUsed: string | null;
    loaded: boolean;
    inUse: boolean;
    uses: { feature: string; label: string; why: string; score: number | null }[];
    rollback: { to: string; until: string } | null;
    /** recommended (this Mac should have it), optional (fits, not needed in this mode), too_big (needs more memory). */
    group: "recommended" | "optional" | "too_big";
    /** What it does here, in plain words ("For first lines, reply labels and the weekly brief."). */
    powers: string;
    /** Someone removed it on this Mac: automatic downloads skip it until someone downloads it again. */
    removed: { by: string; at: string } | null;
    /** Its previous version, kept for rollback, with its size (removable on its own). */
    previous: { version: string; bytes: number } | null;
    /** Its last download stopped on an error, in plain words ("Download stopped: the connection dropped."). */
    stopped: string | null;
  }[];
  /** The models folder in parts that add up, with each unfinished file. */
  storage: DiskReport;
  /** Models on this Mac no feature uses in the current mode ("Remove unused"). */
  unused: { names: string[]; bytes: number };
  features: {
    feature: string;
    label: string;
    kind: string;
    model: string | null;
    why: string;
    balanced: string | null;
    override: string | null;
    options: { name: string; label: string; score: number; bytes: number; bigger: boolean; fits: boolean }[];
  }[];
  candidates: (Pick<Candidate, "key" | "kind" | "name" | "label" | "role" | "family" | "repo" | "licence" | "bytes" | "minTier" | "status" | "why" | "foundAt" | "updatedAt" | "plan"> & { version: string; needsApproval: boolean })[];
  history: SwitchRecord[];
  team: { deviceId: string; name: string; thisMac: boolean; updatedAt: string | null; report: DeviceModelReport | null }[] | null;
};

type Deps = {
  models: LocalModelsService;
  /** When climbOS opened (default: when this manager was made); background downloads wait the first minutes after it. */
  launchedAt?: number;
  shell: ShellClient;
  query: Query;
  hf: HfClient;
  deviceId: () => string | null;
  notify?: (n: { title: string; body: string; link: string }) => Promise<void>;
  log?: (m: string) => void;
  now?: () => Date;
  /** Runs the AI gate on a model (tests pass a fake). */
  gate?: (input: GateRunInput) => Promise<Record<string, ModelResult>>;
  /** The features this Mac can gate (tests pass a list). */
  gated?: () => Promise<readonly string[]>;
  /** Language-model calls for gates, through the router's queue as background work. */
  generate?: (gguf: string, req: LocalGenerateRequest) => Promise<LocalGenerated>;
  /**
   * The Rust models manager runs this Mac's models (native PostgreSQL: CLIMBOS_RUST_OWNS has "models"): this one only
   * reads the catalogue it saves (every 10 minutes) and never saves, downloads, checks or switches.
   */
  readOnly?: boolean;
};

const iso = (d: Date) => d.toISOString();
const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

/** What a feature's model does, in plain words, for "For first lines, reply labels and the weekly brief". */
const POWERS: Record<string, string> = {
  plan_explain: "plan explanations",
  plan_howto: "How do I do this? answers",
  insights_themes: "insight themes",
  strategist_brief: "the weekly brief",
  advisor_ask: "advisor answers",
  advisor_refine: "advisor follow-ups",
  playbook_plan: "Make it happen plans",
  playbook_draft: "Make it happen drafts",
  playbook_titles: "Make it happen titles",
  outreach_label: "reply labels",
  outreach_draft: "reply drafts",
  outreach_first_line: "first lines",
  intent_match: "likely needs",
  opportunity_explain: "opportunity explanations",
  profile_suggest: "business profile suggestions",
  company_profile: "company summaries",
  job_needs: "initiatives in job posts",
  directory_clean: "the Directory clean-up",
};

/** What the tier's enrichment models do, by kind. */
const ENRICH_POWER: Record<string, string> = {
  embed: "Search by meaning, similar companies, titles and industries.",
  entities: "Finds people and job titles on company websites.",
  llm: "Reads company websites for people, summaries and labels.",
  speech: "Turns your voice into text in the assistant; your voice never leaves this Mac.",
};

/** A folder name as words, for files no candidate or model claims ("gemma-4-12b" → "Gemma 4 12b"). */
const readable = (name: string) => name.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const joinAnd = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** Plain words for what a model does here: the features it runs, then what it does for enrichment or voice. */
export function powersText(features: string[], extra: string[]): string {
  const f = [...new Set(features.map((x) => POWERS[x] ?? featureLabel(x).toLowerCase()))];
  const shown = f.length > 5 ? [...f.slice(0, 4), `${f.length - 4} more`] : f;
  return [shown.length ? `For ${joinAnd(shown)}.` : "", ...new Set(extra)].filter(Boolean).join(" ");
}

/** What the models folder holds; the byte counts add up to the folder's total. */
export type DiskReport = {
  modelsBytes: number;
  models: number;
  trialsBytes: number;
  previousBytes: number;
  unfinishedBytes: number;
  unfinished: { path: string; label: string; why: string; bytes: number; active: boolean }[];
};

/** This Mac's recommended models under a mode: each feature's pick (or an Admin's override), the tier's enrichment models, voice once in use. */
export type Recommended = { names: string[]; features: Map<string, string[]>; extra: Map<string, string[]>; local: string[] };

function featureLabel(f: string): string {
  return (AI_FEATURES as Record<string, { label: string }>)[f]?.label ?? (MODEL_JOB_FEATURES as Record<string, { label: string }>)[f]?.label ?? f.replace(/_/g, " ");
}

/** The catalogue: the manifest with each model's active pin, plus the new models this Mac switched to. */
export function applyCatalog(base: readonly ModelEntry[], state: Pick<ManagerState, "active" | "extras">): ModelEntry[] {
  const out = base.map((m) => {
    const pin = state.active[m.name];
    if (!pin || !pin.files.length) return m;
    return { ...m, files: pin.files.map((f) => ({ ...f, hf: { ...f.hf } })), source: `https://huggingface.co/${pin.files[0]!.hf.repo}/tree/${pin.revision}` };
  });
  for (const x of Object.values(state.extras)) if (!out.some((m) => m.name === x.name)) out.push(x as unknown as ModelEntry);
  return out;
}

const pinOf = (m: ModelEntry): Pin => ({ name: m.name, revision: m.files[0]?.hf.revision ?? "", files: m.files, origin: "manifest", recordedAt: "" });

export class ModelManager implements ModelCatalog {
  private state: ManagerState = emptyState();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private stopping = false;
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private published: string | null = null;
  private checking = false;
  work: Work | null = null;
  /** Why the automatic download of the recommended models waits now (power, network, someone's download), or null. */
  autoWhy: string | null = null;

  /** When this manager was made (climbOS opened): background downloads wait the first minutes (background-gate.ts). */
  private readonly startedAt: number;

  constructor(private d: Deps) {
    this.startedAt = d.launchedAt ?? this.now().getTime();
  }

  private now() {
    return this.d.now?.() ?? new Date();
  }

  // ------------------------------------------------------------------ state

  async load(): Promise<void> {
    try {
      const r = await this.d.query("select value from climbos_local.settings where key = $1", [MANAGER_KEY]);
      this.state = parseState(r.rows[0]?.value ?? null);
    } catch {
      this.state = emptyState();
    }
  }

  /** A copy of the state (tests and diagnostics). */
  snapshot(): ManagerState {
    return JSON.parse(JSON.stringify(this.state)) as ManagerState;
  }

  async save(): Promise<void> {
    this.dirty = false;
    if (this.d.readOnly) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    await this.d
      .query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [MANAGER_KEY, JSON.stringify(this.state)])
      .catch((e: unknown) => this.d.log?.(`model manager state not saved: ${e instanceof Error ? e.message : String(e)}`));
  }

  private saveSoon(): void {
    this.dirty = true;
    this.saveTimer ??= setTimeout(() => void this.save(), 60_000);
    this.saveTimer.unref?.();
  }

  // ------------------------------------------------------------------ the catalogue (ModelCatalog)

  entries(): ModelEntry[] {
    return applyCatalog(MODELS, this.state);
  }

  /** Each model's active version (versionKey). */
  activeVersions(): Record<string, string> {
    return Object.fromEntries(this.entries().map((m) => [m.name, versionKey(m.name, m.files[0]?.hf.revision ?? "")]));
  }

  gate<G extends Pick<GateResults, "bar" | "features">>(base: G): G {
    return mergeGate(base, this.state, this.activeVersions());
  }

  noteUsed(name: string): void {
    // Beside the Rust manager: the note goes to it (it owns the state).
    if (this.d.readOnly) return void this.d.shell?.request("models.note", { name }, 5_000).catch(() => undefined);
    this.state.lastUsed[name] = iso(this.now());
    this.saveSoon();
  }

  noteError(name: string, error: string): void {
    if (this.d.readOnly) return void this.d.shell?.request("models.note", { name, error }, 5_000).catch(() => undefined);
    // Not the model's fault: memory, a missing pin, a stopped request.
    if (/Not enough free memory|no recorded checksum|stopped|timed out/i.test(error)) return;
    const rb = this.state.rollbacks[name];
    if (!rb) return;
    rb.errors++;
    rb.lastErrorAt = iso(this.now());
    this.saveSoon();
  }

  busy(name: string): string | null {
    if (this.work && this.work.name === name) return `${this.work.label} is busy (${this.work.what.toLowerCase()}); remove it when that's done.`;
    return null;
  }

  // ------------------------------------------------------------------ the loop

  /** Starts the background work: adopts files downloaded before checksums were recorded, then every 10 minutes. */
  start(): void {
    if (this.d.readOnly) {
      // The Rust manager owns the files and the state: only its saved catalogue is read again now and then.
      this.timer = setInterval(() => void this.load(), TICK_MS);
      this.timer.unref?.();
      return;
    }
    // When people's downloads are done, background work picks up again (still only idle, on power, not metered).
    this.d.models.onDownloadsIdle(() => {
      if (this.stopping) return;
      const t = setTimeout(() => void this.tick(), RESUME_AFTER_MS);
      (t as { unref?: () => void }).unref?.();
    });
    // Files without a recorded checksum are hashed once, but not in the first minutes after launch (hashing gigabytes
    // competes with everything the person opened climbOS for); the rest of the loop starts now, its downloads gated.
    const wait = Math.max(0, this.startedAt + BACKGROUND_AFTER_LAUNCH_MS - this.now().getTime());
    const adoptLater = setTimeout(() => void this.adopt().then(() => this.tick()), wait);
    (adoptLater as { unref?: () => void }).unref?.();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.dirty) await this.save();
  }

  /**
   * Files downloaded before this version recorded checksums: each is hashed once (Re-check) and pinned when it
   * matches, else left unloadable with the reason. Runs one file at a time with a progress bar.
   */
  async adopt(): Promise<void> {
    if (!this.d.shell.available) return;
    for (const m of this.entries()) {
      if (this.stopping) return;
      if (!this.d.models.present(m) || this.d.models.installed(m)) continue;
      await this.recheck(m.name, "auto").catch((e: unknown) => this.d.log?.(`checking ${m.name} failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopping || !this.d.shell.available) return;
    this.ticking = true;
    try {
      await this.housekeeping();
      const policy = await this.d.models.policy();
      const last = this.state.lastCheck ? Date.parse(this.state.lastCheck.at) : 0;
      if (policy.autoUpdate && this.now().getTime() - last >= CHECK_EVERY_MS) await this.check("auto");
      await this.advance();
      await this.publishReport();
    } catch (e) {
      this.d.log?.(`model manager: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.ticking = false;
      if (this.dirty) await this.save();
    }
  }

  /** Rollbacks due (errors after a switch) and previous versions kept long enough. */
  async housekeeping(): Promise<void> {
    const now = this.now();
    for (const rb of Object.values(this.state.rollbacks)) {
      if (autoRollbackDue(rb, now)) {
        await this.rollback(rb.model, "auto", `${rb.errors} errors with the new version since the switch`);
        continue;
      }
      if (retentionOver(rb, now)) {
        // Ran cleanly for 7 days: the previous version's files go.
        if (rb.previous) this.deleteVersion(rb.previous, this.entries().find((m) => m.name === rb.model));
        delete this.state.rollbacks[rb.model];
        this.dirty = true;
      }
    }
  }

  // ------------------------------------------------------------------ updates

  /** Asks Hugging Face for new versions and models (at most daily on its own; "Check now" any time). */
  async check(by: "auto" | string): Promise<{ found: number; errors: string[] }> {
    if (this.checking) throw new Error("An update check is already running.");
    this.checking = true;
    // Shown only when nothing else is (a download or a quality check keeps its own bar).
    const mine: Work = { kind: "check", name: "", label: "Update check", done: 0, total: 1, startedAt: Date.now(), what: "Asking Hugging Face for new versions and models", slow: null };
    this.work ??= mine;
    try {
      const entries = this.entries();
      const r = await checkForUpdates({
        hf: this.d.hf,
        models: entries.map((m) => ({ name: m.name, label: m.label, kind: m.kind, licence: m.licence, params: m.params, activeParams: m.activeParams, minTier: m.minTier as MemoryTier, pin: this.state.active[m.name] ?? pinOf(m) })),
        known: this.state.candidates,
        now: this.now(),
      });
      const tier = await this.d.models.tier();
      let found = 0;
      for (const c of r.candidates) {
        if (this.state.candidates[c.key]) continue;
        // An older candidate of the same model and kind is superseded by the newer commit.
        for (const old of Object.values(this.state.candidates)) if (old.name === c.name && old.kind === c.kind && ["found", "held"].includes(old.status)) delete this.state.candidates[old.key];
        const removed = this.state.removed[c.name];
        if (c.status === "found" && removed) {
          c.status = "held";
          c.why = `Removed on this Mac by ${removed.by}; it isn't downloaded again until someone does`;
        }
        if (c.status === "found" && tierRank(c.minTier) > tierRank(tier as MemoryTier)) {
          c.status = "held";
          c.why = `Needs a Mac with ${c.minTier.replace("gb", " GB")} or more; this one is ${tier.replace("gb", " GB")}`;
        }
        this.state.candidates[c.key] = c;
        found++;
      }
      this.state.lastCheck = { at: iso(this.now()), ok: r.errors.length === 0, error: r.errors[0] ?? null, found };
      this.d.log?.(`update check (${by}): ${found} new, ${r.unchanged.length} unchanged, ${r.requests} requests${r.errors.length ? `, ${r.errors.length} errors` : ""}`);
      this.dirty = true;
      return { found, errors: r.errors };
    } finally {
      this.checking = false;
      if (this.work === mine) this.work = null;
      if (this.dirty) await this.save();
    }
  }

  /** Why a background download has to wait now (battery, metered network, the Mac's own pause), or null. */
  async downloadWait(policy: TeamModelPolicy): Promise<string | null> {
    const paused = await this.d.models.pausedBecause();
    if (paused) return paused;
    const s = await this.d.models.readStatus(5_000);
    if (policy.pauseOnBattery && s?.onBattery) return "Waits for power (downloads pause on battery)";
    const st = await this.d.shell.request<{ reading?: { hidIdleMs?: number | null; network?: { expensive?: boolean; constrained?: boolean } } }>("compute.status", {}, 5_000).catch(() => null);
    // Background work only: never in the first minutes after launch, only when the Mac is idle and plugged in
    // (someone's own download request skips this, it isn't background work).
    const gate = backgroundModelWait({ startedAt: this.startedAt, now: this.now().getTime(), reading: s ? { hidIdleMs: st?.reading?.hidIdleMs ?? null, onBattery: s.onBattery ?? null } : null });
    if (gate) return gate;
    if (policy.pauseOnMetered) {
      const n = st?.reading?.network;
      if (n?.expensive || n?.constrained) return "Waits for a network that isn't metered";
    }
    return null;
  }

  /** The models any feature runs on here now, and whether a feature has no local model. */
  private async inUseHere(): Promise<{ largest: number; someCloud: boolean }> {
    const tier = (await this.d.models.tier()) as MemoryTier;
    const mode = await readLocalAiMode(this.d.query);
    const gate = this.gate(LOCAL_AI_GATE);
    let largest = 0;
    let someCloud = false;
    for (const f of Object.keys(LOCAL_FEATURES)) {
      const p = pickFor(gate, f, tier, mode);
      if (!p) someCloud = true;
      else if (this.d.models.installed(this.d.models.entry(p.name) ?? ({ files: [] } as unknown as ModelEntry))) largest = Math.max(largest, p.bytes);
    }
    return { largest, someCloud };
  }

  /** One step for one candidate: download to staging, then the gate, then the switch. */
  async advance(): Promise<void> {
    if (this.stopping) return;
    const policy = await this.d.models.policy();
    const passed = Object.values(this.state.candidates).find((c) => c.status === "passed" && !c.needsApproval);
    if (passed && policy.autoUpdate) {
      await this.switchTo(passed.key, "auto");
      return;
    }
    // This Mac's recommended models come first (local AI first), then update candidates.
    if (policy.autoDownload && (await this.autoDownload(policy))) return;
    else if (!policy.autoDownload) this.autoWhy = null;
    // One trial at a time: the one already under way, else the smallest; never a model someone removed here.
    const begun = (c: Candidate) => (c.status === "found" ? 1 : 0);
    const next = Object.values(this.state.candidates)
      .filter((c) => (c.status === "found" || c.status === "downloading" || c.status === "checking" || c.status === "gating") && !this.state.removed[c.name])
      .sort((a, b) => begun(a) - begun(b) || a.bytes - b.bytes)[0];
    if (!next) return;
    const tier = (await this.d.models.tier()) as MemoryTier;
    if (!GATED_ROLES.includes(next.role)) return this.hold(next, "No quality check runs on a Mac for this kind of model yet");
    if (tierRank(next.minTier) > tierRank(tier)) return this.hold(next, `Needs a Mac with ${next.minTier.replace("gb", " GB")} or more`);
    if (next.kind === "update") {
      const cur = this.d.models.entry(next.name);
      if (!cur || !this.d.models.installed(cur)) {
        next.why = `Checked once ${cur?.label ?? next.name} is downloaded on this Mac`;
        return;
      }
    } else {
      const here = await this.inUseHere();
      if (!here.someCloud && next.bytes > here.largest) return this.hold(next, `Bigger than every model in use here (${gb(here.largest)}), and every feature already runs locally`);
    }
    const wait = await this.downloadWait(policy);
    if (wait) {
      next.why = wait;
      return;
    }
    // Background downloads start only when no download runs or waits (people's requests go first).
    if (this.d.models.downloadBusy()) return;
    await this.stage(next);
    if (next.status === "checking") await this.gateCandidate(next);
  }

  /** The recommended models for this Mac now (the team's mode, overrides, this Mac's tier). */
  async recommended(mode?: LocalAiMode): Promise<Recommended & { tier: MemoryTier; mode: LocalAiMode }> {
    const status = await this.d.models.readStatus(30_000);
    const tier = (status?.tier ?? "8gb") as MemoryTier;
    const m = mode ?? (await readLocalAiMode(this.d.query));
    const policy = await this.d.models.policy().catch(() => DEFAULT_POLICY);
    return { ...this.recommendedFor(tier, m, policy), tier, mode: m };
  }

  recommendedFor(tier: MemoryTier, mode: LocalAiMode, policy: TeamModelPolicy): Recommended {
    const entries = this.entries();
    const byName = new Map(entries.map((m) => [m.name, m]));
    const features = new Map<string, string[]>();
    const extra = new Map<string, string[]>();
    const local: string[] = [];
    const fits = (name: string) => byName.has(name) && tierRank(byName.get(name)!.minTier as MemoryTier) <= tierRank(tier);
    for (const f of [...Object.keys(LOCAL_FEATURES), ...Object.keys(MODEL_JOB_FEATURES)]) {
      const gate = f in MODEL_JOB_FEATURES ? this.gate(MODEL_JOB_GATE) : this.gate(LOCAL_AI_GATE);
      const over = policy.overrides[f];
      const pick = over && fits(over) ? over : (pickFor(gate, f, tier, mode)?.name ?? null);
      if (!pick || !byName.has(pick)) continue;
      local.push(f);
      features.set(pick, [...(features.get(pick) ?? []), f]);
    }
    for (const m of this.d.models.forTierEntries(tier as ModelTier)) extra.set(m.name, [...(extra.get(m.name) ?? []), ENRICH_POWER[m.kind] ?? m.purpose]);
    // Voice once it is used or about to be (downloaded, downloading or waiting to).
    const speech = byName.get(SPEECH_MODEL);
    if (speech && (this.d.models.present(speech) || this.d.models.downloads().some((d) => d.name === SPEECH_MODEL))) extra.set(SPEECH_MODEL, [ENRICH_POWER.speech!]);
    const names = entries.map((m) => m.name).filter((n) => features.has(n) || extra.has(n));
    return { names, features, extra, local };
  }

  /** The recommended models not downloaded yet, smallest enrichment models first. */
  private async missingRecommended(): Promise<ModelEntry[]> {
    const rec = await this.recommended();
    return rec.names
      .map((n) => this.d.models.entry(n))
      .filter((m): m is ModelEntry => !!m && !this.d.models.present(m))
      .sort((a, b) => (a.kind === "llm" ? 1 : 0) - (b.kind === "llm" ? 1 : 0) || modelBytes(a) - modelBytes(b));
  }

  /**
   * One recommended model this Mac lacks, downloaded as background work (after any download someone asked for, and only
   * idle, on power and not metered). True when it downloaded or has to wait, so update candidates wait their turn.
   */
  private async autoDownload(policy: TeamModelPolicy): Promise<boolean> {
    const now = this.now().getTime();
    const missing = (await this.missingRecommended()).filter((m) => m.name !== SPEECH_MODEL && !this.state.removed[m.name] && !(this.state.failures[m.name] && now - Date.parse(this.state.failures[m.name]!.at) < AUTO_RETRY_MS));
    if (!missing.length) {
      this.autoWhy = null;
      return false;
    }
    const wait = await this.downloadWait(policy);
    if (wait) {
      this.autoWhy = wait;
      return true;
    }
    if (this.d.models.downloadBusy()) return true;
    const m = missing[0]!;
    this.autoWhy = null;
    this.d.log?.(`downloading ${m.name}, recommended for this Mac`);
    try {
      await this.d.models.install(m.name, { priority: "background" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof DownloadPaused || /stopped|keeps at least/i.test(msg)) this.autoWhy = msg;
      else {
        this.state.failures[m.name] = { at: iso(this.now()), what: `Download failed: ${msg}` };
        this.dirty = true;
      }
    }
    return true;
  }

  /** "Download recommended": every recommended model not here yet, as someone's request (ahead of background work), in line. */
  async downloadRecommended(by: string): Promise<{ queued: string[]; bytes: number; skipped: { label: string; why: string }[] }> {
    const missing = await this.missingRecommended();
    const queued: string[] = [];
    const skipped: { label: string; why: string }[] = [];
    let bytes = 0;
    for (const m of missing) {
      try {
        void this.d.models.install(m.name, { priority: "person" }).catch(() => undefined);
        queued.push(m.label);
        bytes += modelBytes(m);
        delete this.state.failures[m.name];
        delete this.state.removed[m.name];
      } catch (e) {
        skipped.push({ label: m.label, why: e instanceof Error ? e.message : String(e) });
      }
    }
    if (queued.length) {
      this.dirty = true;
      await this.d.query("select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", ["local_ai.download_recommended", MODEL_POLICY_SETTING, JSON.stringify({ models: queued, bytes, by })]).catch(() => undefined);
    }
    return { queued, bytes, skipped };
  }

  private hold(c: Candidate, why: string): void {
    c.status = "held";
    c.why = why;
    c.updatedAt = iso(this.now());
    this.dirty = true;
  }

  private fail(c: Candidate, why: string): void {
    c.status = "failed";
    c.why = why;
    c.updatedAt = iso(this.now());
    this.state.failures[c.name] = { at: c.updatedAt, what: why };
    this.deleteStaged(c);
    this.dirty = true;
  }

  /** Where a candidate's file waits until it switches: models/staging/<name>/<sha256>/<file>. */
  stagedPath(c: Pick<Candidate, "name">, f: Pin["files"][number]): string {
    return join(this.d.models.dataDir, "models", "staging", c.name, f.sha256, f.path);
  }

  /** Where a version's file lives once it is in use: models/<name>/<sha256>/<file>. */
  livePath(name: string, f: Pin["files"][number]): string {
    return join(this.d.models.dataDir, "models", name, f.sha256, f.path);
  }

  /** Downloads a candidate to staging (each file checked against its SHA-256 by the shell, which records it). */
  async stage(c: Candidate, priority: DownloadPriority = "background"): Promise<void> {
    if (c.pin.files.some((f) => !/^[0-9a-f]{64}$/.test(f.sha256))) return this.fail(c, "A file has no SHA-256 recorded, so it is never downloaded");
    const base = this.d.models.baseUrl;
    const files = c.pin.files.map((f) => {
      const live = this.livePath(c.name, f);
      // A file already in use (the same checksum) isn't downloaded twice.
      const dest = existsSync(`${live}.sha256`) ? live : this.stagedPath(c, f);
      return { url: modelFileUrl(base, { name: c.name } as ModelEntry, f), sha256: f.sha256, size: f.size, dest };
    });
    c.status = "downloading";
    c.why = `Downloading ${gb(c.bytes)} to staging`;
    c.updatedAt = iso(this.now());
    await this.save();
    try {
      this.work = { kind: "download", name: c.name, label: c.label, done: 0, total: c.bytes, startedAt: Date.now(), what: `Downloading ${c.label} to staging`, slow: null };
      await this.d.models.download({ name: c.name, label: c.label, files, staging: true, priority });
      c.status = "checking";
      c.why = "Downloaded and its checksum matched; its quality check comes next";
      c.retries = 0;
      c.updatedAt = iso(this.now());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const reason = stopReason(msg);
      c.updatedAt = iso(this.now());
      if (e instanceof DownloadPaused) {
        // Stepped aside for someone's download: the partial file stays and it resumes when the line is empty.
        c.status = "found";
        c.why = msg;
      } else if (/stopped/i.test(msg)) {
        // Someone pressed Stop: it waits for Retry or Remove (its partial file is listed under unfinished downloads).
        c.status = "stopped";
        c.why = "Download stopped by an Owner or Admin";
      } else if (/keeps at least/.test(msg)) {
        c.status = "found";
        c.why = `Waits for disk space: ${msg.includes(": ") ? msg.slice(msg.indexOf(": ") + 2).replace(/\.$/, "") : reason}`;
      } else if (reason === "the connection dropped") {
        // Tried again on its own a few times (it resumes where it stopped), then it waits for Retry or Remove.
        c.retries = (c.retries ?? 0) + 1;
        c.status = c.retries < MAX_TRIAL_RETRIES ? "found" : "stopped";
        c.why = c.retries < MAX_TRIAL_RETRIES ? "Download stopped: the connection dropped. It tries again on its own" : "Download stopped: the connection dropped";
      } else this.fail(c, `Download stopped: ${reason}`);
    } finally {
      this.work = null;
      this.dirty = true;
    }
  }

  private async gatedList(): Promise<readonly string[]> {
    return this.d.gated ? this.d.gated() : gatedFeatures();
  }

  private generator(gguf: string) {
    return (req: LocalGenerateRequest) =>
      this.d.generate ? this.d.generate(gguf, req) : this.d.shell.request<LocalGenerated>("models.generate", { gguf, ...req, ctx: 16_384 }, 600_000);
  }

  /** Waits (a minute at a time) while the Mac can't spare model work: low battery, memory pressure. */
  private async ready(): Promise<void> {
    for (let i = 0; i < 60 && !this.stopping; i++) {
      const why = await this.d.models.pausedBecause();
      if (!why) return;
      if (this.work) this.work.slow = `Paused: ${why}`;
      await new Promise((r) => setTimeout(r, 60_000));
    }
    if (this.stopping) throw new GateStopped("The app is closing.");
  }

  /** Runs the per-feature gate on this Mac for a staged candidate, then decides (planSwitch). */
  async gateCandidate(c: Candidate): Promise<void> {
    const file = c.pin.files.find((f) => f.path === "model.gguf");
    if (!file) return this.fail(c, "No language-model file to check");
    const gguf = existsSync(`${this.livePath(c.name, file)}.sha256`) ? this.livePath(c.name, file) : this.stagedPath(c, file);
    c.status = "gating";
    c.why = "Its quality check is running on this Mac";
    await this.save();
    const tier = (await this.d.models.tier()) as MemoryTier;
    const mode = await readLocalAiMode(this.d.query);
    const gated = await this.gatedList();
    try {
      this.work = { kind: "gate", name: c.name, label: c.label, done: 0, total: 1, startedAt: Date.now(), what: `Quality check for ${c.label}`, slow: null };
      const results = await (this.d.gate ?? runLlmGate)({
        name: c.name,
        tier: c.minTier,
        bytes: c.bytes,
        params: c.params,
        activeParams: c.activeParams,
        bar: LOCAL_AI_GATE.bar,
        generate: this.generator(gguf),
        features: c.kind === "update" ? Object.entries(this.gate(LOCAL_AI_GATE).features).filter(([, g]) => g?.models[c.name]).map(([f]) => f) : undefined,
        ready: () => this.ready(),
        stopped: () => this.stopping,
        progress: (done, total, what, slow) => {
          if (this.work) Object.assign(this.work, { done, total, what, slow });
        },
      });
      c.gate = results;
      // Both gates in force: the AI features' and the model features' (a version update must keep those too).
      const gate = { bar: LOCAL_AI_GATE.bar, features: { ...this.gate(MODEL_JOB_GATE).features, ...this.gate(LOCAL_AI_GATE).features } };
      const plan = planSwitch({ candidate: c, results, gate, tier, mode, gated });
      c.plan = plan.changes;
      c.gate = plan.results;
      if (plan.ok) {
        c.status = "passed";
        c.needsApproval = c.kind === "new_model" && !this.familyInUse(c.family);
        c.why = c.needsApproval ? `Ready to switch: ${plan.why}. ${c.family} is a new family on this Mac, so an Owner or Admin decides` : plan.why;
        if (c.needsApproval) await this.tellReady(c);
      } else this.fail(c, plan.why);
    } catch (e) {
      if (e instanceof GateStopped) {
        c.status = "checking";
        c.why = "Its quality check was stopped; it runs again next time";
      } else this.fail(c, `Its quality check couldn't run: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.work = null;
      this.dirty = true;
      c.updatedAt = iso(this.now());
      await this.save();
    }
  }

  /** Whether this Mac already runs a model of this family (its downloaded models' names start with the family's). */
  familyInUse(family: string): boolean {
    const f = family.toLowerCase();
    return this.entries().some((m) => m.name.toLowerCase().startsWith(f) && this.d.models.installed(m));
  }

  /** A new family passed its gate: Owners and Admins are told it is ready to switch (bell and Mac). */
  private async tellReady(c: Candidate): Promise<void> {
    const title = `${c.label} is ready to switch`;
    const body = `It passed its quality check on this Mac: ${(c.plan ?? []).map((p) => p.feature.replace(/_/g, " ")).join(", ")}. Switch it in Admin › Local AI models.`.slice(0, 900);
    const ws = (await this.d.query("select id from public.workspaces order by created_at").catch(() => ({ rows: [] }))).rows;
    for (const w of ws) await this.d.query("select public.notify($1, 'ai.model_ready', $2, $3, '/admin/models', 'owners')", [w.id, title, body]).catch(() => undefined);
    await this.d.notify?.({ title, body, link: "/admin/models" }).catch(() => undefined);
  }

  /** Moves a passed candidate's files into place and switches to it; recorded with its reason (audit log, notification). */
  async switchTo(key: string, by: "auto" | string): Promise<SwitchRecord> {
    const c = this.state.candidates[key];
    if (!c) throw new Error("No such candidate.");
    if (c.status !== "passed") throw new Error(`${c.label} hasn't passed its quality check on this Mac.`);
    if (c.pin.files.some((f) => !/^[0-9a-f]{64}$/.test(f.sha256))) throw new Error("A file has no SHA-256 recorded, so it isn't used.");
    this.work = { kind: "switch", name: c.name, label: c.label, done: 0, total: 1, startedAt: Date.now(), what: `Switching to ${c.label}`, slow: null };
    try {
      // Promote: staging → models/<name>/<sha256>/ (the pin file moves with it).
      for (const f of c.pin.files) {
        const live = this.livePath(c.name, f);
        if (existsSync(`${live}.sha256`)) continue;
        const staged = this.stagedPath(c, f);
        if (!existsSync(`${staged}.sha256`)) throw new Error(`${f.path} isn't in staging with its checksum; it downloads again.`);
        mkdirSync(dirname(live), { recursive: true });
        renameSync(staged, live);
        renameSync(`${staged}.sha256`, `${live}.sha256`);
      }
      this.deleteStaged(c);
      const current = this.d.models.entry(c.name);
      const record: SwitchRecord = {
        id: `${Date.now().toString(36)}-${c.name}`,
        at: iso(this.now()),
        kind: c.kind,
        model: c.name,
        from: current ? shortVersion(current.files[0]!.hf.repo, current.files[0]!.hf.revision) : null,
        to: shortVersion(c.repo, c.pin.revision),
        features: c.plan ?? [],
        reason: `${c.why}${by === "auto" ? " (auto-update)" : ""}`,
        by,
      };
      const newKey = versionKey(c.name, c.pin.revision);
      if (c.kind === "update") {
        const prev = current ? (this.state.active[c.name] ?? pinOf(current)) : null;
        const prevKey = prev ? versionKey(c.name, prev.revision) : null;
        this.state.rollbacks[c.name] = { switchId: record.id, model: c.name, at: record.at, previous: prev, previousMeasured: prevKey ? (this.state.measured[prevKey]?.features ?? null) : null, superseded: [], errors: 0, lastErrorAt: null };
        this.state.active[c.name] = { ...c.pin, recordedAt: record.at };
      } else {
        const plan = planSwitch({ candidate: c, results: c.gate ?? {}, gate: this.gate(LOCAL_AI_GATE), tier: (await this.d.models.tier()) as MemoryTier, mode: await readLocalAiMode(this.d.query), gated: await this.gatedList() });
        this.state.extras[c.name] = catalogEntry(c);
        for (const s of plan.supersede) (this.state.superseded[s.feature] ??= []).push({ model: s.model, by: c.name, at: record.at });
        this.state.rollbacks[c.name] = { switchId: record.id, model: c.name, at: record.at, previous: null, previousMeasured: null, superseded: plan.supersede, errors: 0, lastErrorAt: null };
      }
      this.state.measured[newKey] = { at: record.at, features: c.gate ?? {} };
      c.status = "switched";
      c.updatedAt = record.at;
      this.state.history.push(record);
      this.state.history = this.state.history.slice(-100);
      await this.save();
      await this.announce(record, c.kind === "update" ? `${c.label.split(" (")[0]} updated` : `${c.label} now runs ${record.features.map((x) => featureLabel(x.feature)).slice(0, 3).join(", ")}`);
      await this.publishReport();
      return record;
    } finally {
      this.work = null;
    }
  }

  /** Puts the previous version back (one click within 7 days of a switch, or on its own after repeated errors). */
  async rollback(name: string, by: "auto" | string, reason = "Rolled back by an Admin"): Promise<SwitchRecord> {
    const rb = this.state.rollbacks[name];
    if (!rb) throw new Error("Nothing to roll back: the previous version is kept for 7 days after a switch.");
    const current = this.d.models.entry(name);
    const from = current ? shortVersion(current.files[0]!.hf.repo, current.files[0]!.hf.revision) : name;
    let to = "not used";
    if (rb.previous) {
      if (rb.previous.origin === "manifest") delete this.state.active[name];
      else this.state.active[name] = rb.previous;
      to = shortVersion(rb.previous.files[0]?.hf.repo ?? name, rb.previous.revision);
    } else {
      delete this.state.extras[name];
      for (const s of rb.superseded) {
        this.state.superseded[s.feature] = (this.state.superseded[s.feature] ?? []).filter((x) => !(x.model === s.model && x.by === name));
        if (!this.state.superseded[s.feature]!.length) delete this.state.superseded[s.feature];
      }
    }
    // The rolled-back version isn't tried again; its files go (the previous version's stay).
    const rolled = Object.values(this.state.candidates).find((c) => c.name === name && c.status === "switched");
    if (rolled) {
      rolled.status = "failed";
      rolled.why = `Rolled back: ${reason}`;
      if (current && rb.previous && current.files[0]!.sha256 !== rb.previous.files[0]?.sha256) this.deleteVersion(pinOf(current), undefined);
      if (!rb.previous && current) this.deleteVersion(pinOf(current), undefined);
    }
    delete this.state.rollbacks[name];
    const record: SwitchRecord = { id: `${Date.now().toString(36)}-${name}-rb`, at: iso(this.now()), kind: "rollback", model: name, from, to, features: [], reason, by };
    this.state.history.push(record);
    await this.save();
    await this.announce(record, `${current?.label ?? name} rolled back`);
    await this.publishReport();
    return record;
  }

  /** Deletes one version's files, unless the model in use has the same file. */
  private deleteVersion(pin: Pin, keep: ModelEntry | undefined): void {
    for (const f of pin.files) {
      if (keep?.files.some((k) => k.sha256 === f.sha256)) continue;
      rmSync(dirname(this.livePath(pin.name, f)), { recursive: true, force: true });
    }
  }

  private deleteStaged(c: Pick<Candidate, "name" | "pin">): void {
    for (const f of c.pin.files) if (/^[0-9a-f]{64}$/.test(f.sha256)) rmSync(dirname(this.stagedPath(c, f)), { recursive: true, force: true });
  }

  /** Audit log (platform) and a notification to Owners and Admins in every workspace, plus one on this Mac. */
  private async announce(r: SwitchRecord, title: string): Promise<void> {
    const body = `${r.from ?? "—"} → ${r.to}. ${r.reason}.`.slice(0, 900);
    await this.d.query("select public.write_platform_audit(null, $1, 'local_model', $2, $3::jsonb)", [`local_ai.model_${r.kind === "rollback" ? "rollback" : "switch"}`, r.model, JSON.stringify(r)]).catch((e: unknown) => this.d.log?.(`audit not written: ${e instanceof Error ? e.message : String(e)}`));
    const ws = (await this.d.query("select id from public.workspaces order by created_at").catch(() => ({ rows: [] }))).rows;
    for (const w of ws) await this.d.query("select public.notify($1, 'ai.model_switch', $2, $3, '/admin/models', 'owners')", [w.id, title, body]).catch(() => undefined);
    await this.d.notify?.({ title, body, link: "/admin/models" }).catch(() => undefined);
  }

  // ------------------------------------------------------------------ actions

  /** Re-check: hashes every file of the model's active version and records each checksum that matches. */
  async recheck(name: string, by: "auto" | string): Promise<{ ok: boolean; files: { path: string; ok: boolean }[] }> {
    const m = this.d.models.entry(name);
    if (!m) throw new Error("No such model.");
    if (!this.d.models.present(m)) throw new Error(`${m.label} isn't downloaded.`);
    if (this.work) throw new Error(`Wait for ${this.work.what.toLowerCase()} to finish.`);
    const total = modelBytes(m);
    this.work = { kind: "verify", name, label: m.label, done: 0, total, startedAt: Date.now(), what: `Checking ${m.label}'s checksum`, slow: total > 4e9 ? "A big file: hashing takes a while" : null };
    let before = 0;
    const off = this.d.shell.on("models.progress", (e) => {
      if (this.work?.kind === "verify") this.work.done = before + Number(e.received ?? 0);
    });
    const files: { path: string; ok: boolean }[] = [];
    try {
      for (const f of m.files) {
        const r = await this.d.shell.request<{ ok: boolean }>("models.verify", { path: this.d.models.path(m, f), sha256: f.sha256, size: f.size }, 3600_000);
        files.push({ path: f.path, ok: r.ok });
        before += f.size;
      }
    } finally {
      off?.();
      this.work = null;
    }
    const ok = files.every((f) => f.ok);
    if (!ok) this.state.failures[name] = { at: iso(this.now()), what: `Checksum didn't match (${files.filter((f) => !f.ok).map((f) => f.path).join(", ")}); it isn't loaded. Remove it and download it again.` };
    else delete this.state.failures[name];
    this.d.log?.(`re-check ${name} (${by}): ${ok ? "ok" : "mismatch"}`);
    this.dirty = true;
    await this.save();
    return { ok, files };
  }

  /** Re-runs the AI features' gate on this Mac for an installed language model; its results replace the shipped ones here. */
  async regate(name: string, by: string): Promise<Record<string, ModelResult>> {
    const m = this.d.models.entry(name);
    if (!m) throw new Error("No such model.");
    if (m.kind !== "llm") throw new Error(`No quality check runs on a Mac for ${m.label} yet (only the language models).`);
    if (!this.d.models.installed(m)) throw new Error(`Download ${m.label} first.`);
    if (this.work) throw new Error(`Wait for ${this.work.what.toLowerCase()} to finish.`);
    this.work = { kind: "gate", name, label: m.label, done: 0, total: 1, startedAt: Date.now(), what: `Quality check for ${m.label}`, slow: null };
    try {
      const results = await (this.d.gate ?? runLlmGate)({
        name,
        tier: m.minTier as MemoryTier,
        bytes: modelBytes(m),
        params: m.params,
        activeParams: m.activeParams,
        bar: LOCAL_AI_GATE.bar,
        generate: this.generator(this.d.models.path(m, m.files[0]!)),
        ready: () => this.ready(),
        stopped: () => this.stopping,
        progress: (done, total, what, slow) => {
          if (this.work) Object.assign(this.work, { done, total, what, slow });
        },
      });
      this.state.measured[versionKey(name, m.files[0]!.hf.revision)] = { at: iso(this.now()), features: results };
      this.d.log?.(`re-gate ${name} by ${by}: ${Object.values(results).filter((r) => r.approved).length} features passed`);
      this.dirty = true;
      await this.save();
      return results;
    } finally {
      this.work = null;
    }
  }

  /**
   * Removes a model's files (refused while it answers or is busy here); its rollback copy goes with them. Remembered on
   * this Mac: automatic downloads and updates skip it until someone downloads it again.
   */
  async remove(name: string, by = "an Admin"): Promise<number> {
    const freed = await this.d.models.remove(name);
    this.state.removed[name] = { by, at: iso(this.now()) };
    delete this.state.failures[name];
    delete this.state.rollbacks[name];
    for (const c of Object.values(this.state.candidates)) if (c.name === name && ["downloading", "checking", "gating", "passed"].includes(c.status)) {
      this.deleteStaged(c);
      c.status = "found";
      c.why = `Checked once ${name} is downloaded on this Mac`;
    }
    this.dirty = true;
    await this.save();
    await this.publishReport();
    return freed;
  }

  /** Someone downloads a model again (Download, the mic): automatic downloads and updates may bring it back. */
  async forgetRemoved(name: string): Promise<void> {
    if (!this.state.removed[name] && !this.state.failures[name]) return;
    delete this.state.removed[name];
    delete this.state.failures[name];
    await this.save();
  }

  /** Removes a model's previous version, kept for rollback (no rollback afterwards). */
  async removePrevious(name: string): Promise<number> {
    const rb = this.state.rollbacks[name];
    if (!rb?.previous) throw new Error("No previous version is kept for this model.");
    const before = this.modelsDirBytes();
    this.deleteVersion(rb.previous, this.entries().find((m) => m.name === name));
    delete this.state.rollbacks[name];
    this.dirty = true;
    await this.save();
    return Math.max(0, before - this.modelsDirBytes());
  }

  /** Removes a trial (a staged new version or model): its download stops, its files go, and it isn't tried again. */
  async removeCandidate(key: string, by = "an Admin"): Promise<number> {
    const c = this.state.candidates[key];
    if (!c) throw new Error("No such candidate.");
    if (this.work && this.work.name === c.name && this.work.kind !== "download") throw new Error(`Wait for ${this.work.what.toLowerCase()} to finish.`);
    const dl = this.d.models.downloads().find((d) => d.name === c.name && d.staging);
    if (dl) await this.d.models.cancel(c.name).catch(() => undefined);
    const before = this.modelsDirBytes();
    this.deleteStaged(c);
    this.d.models.forgetFailure(c.name);
    c.status = "held";
    c.why = `Removed by ${by}${c.kind === "new_model" ? "; it isn't tried again" : "; a newer version is still tried"}`;
    c.updatedAt = iso(this.now());
    if (c.kind === "new_model") this.state.removed[c.name] = { by, at: iso(this.now()) };
    this.dirty = true;
    await this.save();
    return Math.max(0, before - this.modelsDirBytes());
  }

  /** Retry for a trial whose download stopped: it starts again now, ahead of background work, and resumes where it stopped. */
  async retryCandidate(key: string): Promise<void> {
    const c = this.state.candidates[key];
    if (!c) throw new Error("No such candidate.");
    if (!["stopped", "failed", "found"].includes(c.status)) throw new Error(`${c.label} isn't stopped.`);
    c.retries = 0;
    delete this.state.failures[c.name];
    const run = this.stage(c, "person");
    void run.then(() => {
      this.dirty = true;
      if (c.status === "checking") void this.tick();
    });
    await new Promise((r) => setTimeout(r, 20));
  }

  /**
   * What's on disk under models/: the models in use (their active files), trials (finished staged files), previous
   * versions kept for rollback, and unfinished files (stopped or half-finished downloads, leftover trial files, old
   * versions, anything climbOS doesn't know) with what each is. The parts add up to the folder's total.
   */
  diskReport(): DiskReport {
    const root = join(this.d.models.dataDir, "models");
    const size = (p: string): number => {
      try {
        const st = statSync(p);
        return st.isFile() ? st.size : readdirSync(p).reduce((n, x) => n + size(join(p, x)), 0);
      } catch {
        return 0;
      }
    };
    const list = (p: string) => {
      try {
        return readdirSync(p);
      } catch {
        return [];
      }
    };
    const running = this.d.models.downloading();
    const activeFile = running?.file ?? "";
    const out: DiskReport = { modelsBytes: 0, models: 0, trialsBytes: 0, previousBytes: 0, unfinishedBytes: 0, unfinished: [] };
    const unfinished = (path: string, label: string, why: string) => {
      const bytes = size(path);
      if (!bytes) return;
      const active = !!activeFile && (activeFile === path.replace(/\.part$/, "") || activeFile.startsWith(`${path}/`));
      out.unfinished.push({ path, label, why: active ? "Downloading now" : why, bytes, active });
      out.unfinishedBytes += bytes;
    };
    const entries = new Map(this.entries().map((m) => [m.name, m]));
    for (const name of list(root)) {
      const p = join(root, name);
      if (name === "staging") {
        for (const cname of list(p)) {
          for (const sha of list(join(p, cname))) {
            const dir = join(p, cname, sha);
            const cand = Object.values(this.state.candidates).find((c) => c.name === cname && c.pin.files.some((f) => f.sha256 === sha));
            const label = cand?.label ?? Object.values(this.state.candidates).find((c) => c.name === cname)?.label ?? entries.get(cname)?.label ?? readable(cname);
            const parts = list(dir).filter((f) => f.endsWith(".part"));
            for (const f of parts) unfinished(join(dir, f), label, cand?.status === "stopped" ? "Stopped trial download" : cand?.status === "found" ? "Trial download, paused" : "Unfinished trial download");
            const rest = list(dir).filter((f) => !f.endsWith(".part"));
            const keep = cand && ["downloading", "checking", "gating", "passed", "found"].includes(cand.status);
            for (const f of rest) {
              if (keep) out.trialsBytes += size(join(dir, f));
              else unfinished(join(dir, f), label, "Leftover trial file");
            }
          }
        }
        continue;
      }
      const m = entries.get(name);
      if (!m || !statSync(p).isDirectory()) {
        unfinished(p, readable(name), "Not a model climbOS knows");
        continue;
      }
      const activeShas = new Set(m.files.map((f) => f.sha256));
      const prevShas = new Set(this.state.rollbacks[name]?.previous?.files.map((f) => f.sha256) ?? []);
      let any = false;
      for (const sha of list(p)) {
        const dir = join(p, sha);
        if (activeShas.has(sha)) {
          for (const f of list(dir)) {
            if (f.endsWith(".part")) unfinished(join(dir, f), m.label, "Unfinished download");
            else {
              out.modelsBytes += size(join(dir, f));
              any = true;
            }
          }
        } else if (prevShas.has(sha)) out.previousBytes += size(dir);
        else unfinished(dir, m.label, "Old version no longer used");
      }
      if (any) out.models++;
    }
    return out;
  }

  /** Clean up: deletes every unfinished file but the download running now; stopped trials then wait for Retry or Remove. */
  async cleanup(by = "an Admin"): Promise<{ freed: number; removed: number }> {
    const r = this.diskReport();
    let freed = 0;
    let removed = 0;
    for (const u of r.unfinished) {
      if (u.active) continue;
      rmSync(u.path, { recursive: true, force: true });
      freed += u.bytes;
      removed++;
    }
    for (const c of Object.values(this.state.candidates)) if (c.status === "stopped") c.why = `${c.why}; its unfinished files were cleaned up by ${by}`;
    for (const f of this.d.models.downloadFailures()) this.d.models.forgetFailure(f.name);
    this.dirty = true;
    await this.save();
    await this.d.query("select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", ["local_ai.cleanup", MODEL_POLICY_SETTING, JSON.stringify({ freed, files: removed, by })]).catch(() => undefined);
    return { freed, removed };
  }

  /** The models on this Mac that no feature uses in the current mode (not recommended here now). */
  async unused(): Promise<ModelEntry[]> {
    const rec = new Set((await this.recommended()).names);
    return this.entries().filter((m) => !rec.has(m.name) && this.d.models.present(m));
  }

  /** Remove unused: every model no feature on this Mac uses in the current mode; one answering now is left with the reason. */
  async removeUnused(by = "an Admin"): Promise<{ removed: string[]; freed: number; refused: { label: string; why: string }[] }> {
    const removed: string[] = [];
    const refused: { label: string; why: string }[] = [];
    let freed = 0;
    for (const m of await this.unused()) {
      try {
        freed += await this.remove(m.name, by);
        removed.push(m.label);
      } catch (e) {
        refused.push({ label: m.label, why: e instanceof Error ? e.message : String(e) });
      }
    }
    return { removed, freed, refused };
  }

  /** The team's policy (Owners and Admins; the API checks). Autosaved one switch at a time. */
  async setPolicy(change: Partial<Pick<TeamModelPolicy, "autoUpdate" | "autoDownload" | "pauseOnMetered" | "pauseOnBattery">>, actor: string | null): Promise<TeamModelPolicy> {
    const cur = await this.d.models.policy();
    const next: TeamModelPolicy = { ...cur };
    for (const k of ["autoUpdate", "autoDownload", "pauseOnMetered", "pauseOnBattery"] as const) if (typeof change[k] === "boolean") next[k] = change[k]!;
    await this.putPolicy(next, actor);
    await this.d.query("select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", ["local_ai.model_policy", MODEL_POLICY_SETTING, JSON.stringify({ ...change, by: actor })]).catch(() => undefined);
    return next;
  }

  /**
   * An Admin's model for one feature (null: back to the mode's choice). It must have passed that feature's gate; the
   * answer carries a warning when it's bigger than Balanced's pick or this Mac can't load it.
   */
  async setOverride(feature: string, model: string | null, actor: string | null): Promise<{ policy: TeamModelPolicy; warning: string | null }> {
    if (!(feature in LOCAL_FEATURES) && !(feature in MODEL_JOB_FEATURES)) throw new Error("No such feature.");
    const cur = await this.d.models.policy();
    const next: TeamModelPolicy = { ...cur, overrides: { ...cur.overrides } };
    let warning: string | null = null;
    if (model === null) delete next.overrides[feature];
    else {
      const gate = feature in MODEL_JOB_FEATURES ? this.gate(MODEL_JOB_GATE) : this.gate(LOCAL_AI_GATE);
      const v = checkOverride({ feature, model, gate, tier: (await this.d.models.tier()) as MemoryTier });
      if (!v.ok) throw new Error(v.error ?? "That model can't be used for this feature.");
      warning = v.warning;
      next.overrides[feature] = model;
    }
    await this.putPolicy(next, actor);
    await this.d.query("select public.write_platform_audit(null, $1, 'feature', $2, $3::jsonb)", ["local_ai.model_override", feature, JSON.stringify({ model, warning, by: actor })]).catch(() => undefined);
    const record: SwitchRecord = { id: `${Date.now().toString(36)}-${feature}-ov`, at: iso(this.now()), kind: "override", model: model ?? "(mode's choice)", from: cur.overrides[feature] ?? null, to: model ?? "mode's choice", features: [], reason: `${featureLabel(feature)}: ${model ? `set to ${model} by an Admin` : "back to the mode's choice"}${warning ? `. ${warning}` : ""}`, by: actor ?? "admin" };
    this.state.history.push(record);
    await this.save();
    return { policy: next, warning };
  }

  private async putPolicy(p: TeamModelPolicy, actor: string | null): Promise<void> {
    await this.d.query(
      `insert into public.platform_settings (key, value, updated_by) values ($1, $2::jsonb, $3)
       on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
      [MODEL_POLICY_SETTING, JSON.stringify(p), actor],
    );
    this.d.models.forgetPolicy();
  }

  // ------------------------------------------------------------------ views

  private modelsDirBytes(): number {
    const size = (p: string): number => {
      try {
        const s = statSync(p);
        if (s.isFile()) return s.size;
        return readdirSync(p).reduce((n, x) => n + size(join(p, x)), 0);
      } catch {
        return 0;
      }
    };
    return size(join(this.d.models.dataDir, "models"));
  }

  async view(canManage: boolean): Promise<ManagerView> {
    const status = await this.d.models.readStatus(5_000);
    const tier = (status?.tier ?? "8gb") as ModelTier;
    const mode = await readLocalAiMode(this.d.query);
    const policy = await this.d.models.policy().catch(() => DEFAULT_POLICY);
    const entries = this.entries();
    const loadedKey = status?.loaded?.find((l) => l.kind === "llm")?.key ?? null;
    const loadedLlm = loadedKey ? (entries.find((m) => m.kind === "llm" && this.d.models.path(m, m.files[0]!) === loadedKey)?.name ?? null) : null;
    const loadedKeys = new Set((status?.loaded ?? []).map((l) => l.key));
    const installedLlms = this.d.models.llmsWithin(tier).filter((m) => this.d.models.installed(m)).map((m) => m.name);
    const within = this.d.models.llmsWithin(tier).map((m) => m.name);
    const paused = await this.d.models.pausedBecause();
    const sw = await this.d.models.switches();
    const aiGate = this.gate(LOCAL_AI_GATE);
    const jobGate = this.gate(MODEL_JOB_GATE);
    const gateFor = (f: string) => (f in MODEL_JOB_FEATURES ? jobGate : aiGate);
    const features = [...Object.keys(LOCAL_FEATURES), ...Object.keys(MODEL_JOB_FEATURES)];
    const route = (f: string, installed: string[]) => routeAi({ feature: f, mode, runtime: { tier: tier as MemoryTier, paused: null, installed, loaded: null }, gate: gateFor(f), override: policy.overrides[f] ?? null });
    const dl = this.d.models.downloading();
    const queue = this.d.models.downloads();
    const rec = this.recommendedFor(tier as MemoryTier, mode, policy);
    const recSet = new Set(rec.names);
    const quality = mode === "quality" ? rec : this.recommendedFor(tier as MemoryTier, "quality", policy);
    const failedDl = new Map(this.d.models.downloadFailures().filter((f) => !f.staging).map((f) => [f.name, f.reason]));
    const storage = this.diskReport();
    const dirBytes = (p: string): number => {
      try {
        const st = statSync(p);
        return st.isFile() ? st.size : readdirSync(p).reduce((n, x) => n + dirBytes(join(p, x)), 0);
      } catch {
        return 0;
      }
    };

    const featureRows: ManagerView["features"] = features.map((f) => {
      const r = route(f, installedLlms);
      const g = gateFor(f);
      const balanced = pickFor(g, f, "32gb", "balanced");
      const options = Object.entries(g.features[f as keyof typeof g.features]?.models ?? {})
        .filter(([, m]) => m.approved)
        .map(([name, m]) => ({ name, label: entries.find((e) => e.name === name)?.label ?? name, score: m.score, bytes: m.bytes, bigger: !!balanced && m.bytes > balanced.bytes, fits: tierRank(m.tier) <= tierRank(tier as MemoryTier) }))
        .sort((a, b) => a.bytes - b.bytes);
      return {
        feature: f,
        label: featureLabel(f),
        kind: (LOCAL_FEATURES as Record<string, { kind: string }>)[f]?.kind ?? "background",
        model: r.route === "local" ? r.model : null,
        why: r.route === "local" ? r.why : r.route === "cloud" ? r.detail : r.why,
        balanced: balanced?.name ?? null,
        override: policy.overrides[f] ?? null,
        options,
      };
    });

    const models: ManagerView["models"] = entries.map((m) => {
      const installed = this.d.models.installed(m);
      const present = this.d.models.present(m);
      const repo = m.files[0]?.hf.repo ?? m.name;
      const rev = m.files[0]?.hf.revision ?? "";
      const update = Object.values(this.state.candidates).find((c) => c.kind === "update" && c.name === m.name && !["failed", "switched", "held"].includes(c.status));
      const fail = this.state.failures[m.name];
      const downloading = dl && dl.name === m.name && !dl.staging;
      let status: ModelStatus = installed ? "ready" : present ? "unverified" : "not_downloaded";
      let statusWhy: string | null = null;
      if (installed && update) {
        status = "update_available";
        statusWhy = `${shortVersion(update.repo, update.pin.revision)}: ${update.why}`;
      }
      if (fail && !installed) {
        status = "failed";
        statusWhy = fail.what;
      }
      if (present && !installed && !fail) statusWhy = "Its checksum is checked once before it is used";
      if (this.work?.kind === "verify" && this.work.name === m.name) {
        status = "checking";
        statusWhy = this.work.what;
      }
      if (downloading) status = "downloading";
      const waiting = queue.find((d) => d.name === m.name && !d.staging && d.state === "queued");
      if (waiting) {
        status = "downloading";
        statusWhy = `Waiting to download: ${ordinal(waiting.position ?? 1)} in line, after ${dl?.label ?? "the download running now"}`;
      }
      // What it's used for on this Mac, and why.
      const uses: ManagerView["models"][number]["uses"] = [];
      if (m.kind === "llm") {
        for (const f of features) {
          const r = installed ? route(f, installedLlms) : route(f, within);
          if (r.route === "local" && r.model === m.name) uses.push({ feature: f, label: featureLabel(f), why: r.why, score: gateFor(f).features[f as keyof GateResults["features"]]?.models[m.name]?.score ?? null });
        }
        // Enrichment's Qwen (stage 2b: by tier).
        if (m.defaultFor.includes(tier)) for (const st of ["people_qwen", "summaries", "search_qwen", "topic_labels", "problems"] as const) if (sw[st]) uses.push({ feature: st, label: MODEL_STEPS.find((x) => x.step === st)?.label ?? st, why: `Enrichment's language model on ${tier.replace("gb", " GB")} Macs`, score: null });
      } else if (m.kind === "embed" || m.kind === "entities" || m.kind === "speech") {
        for (const x of ROLE_FEATURES[m.kind]) if ((sw as Record<string, boolean>)[x.step] ?? true) uses.push({ feature: x.feature, label: x.label, why: x.why, score: null });
      }
      const rb = this.state.rollbacks[m.name];
      return {
        name: m.name,
        label: m.label,
        role: m.kind,
        purpose: m.purpose,
        licence: m.licence,
        version: shortVersion(repo, rev),
        repo,
        bytes: modelBytes(m),
        memory: m.memory,
        minTier: m.minTier,
        forThisMac: m.defaultFor.includes(tier) || within.includes(m.name) || m.kind === "speech",
        status,
        statusWhy,
        lastUsed: this.state.lastUsed[m.name] ?? null,
        loaded: m.files.some((f) => [...loadedKeys].some((k) => typeof k === "string" && k.includes(this.d.models.path(m, f)))),
        inUse: this.d.models.inUse(m.name),
        uses,
        rollback: rb ? { to: rb.previous ? shortVersion(rb.previous.files[0]?.hf.repo ?? m.name, rb.previous.revision) : "not using it", until: new Date(Date.parse(rb.lastErrorAt ?? rb.at) + ROLLBACK_DAYS * 86_400_000).toISOString() } : null,
        removed: !installed && !present ? (this.state.removed[m.name] ?? null) : null,
        previous: rb?.previous ? { version: shortVersion(rb.previous.files[0]?.hf.repo ?? m.name, rb.previous.revision), bytes: rb.previous.files.reduce((n, f) => n + dirBytes(dirname(this.livePath(m.name, f))), 0) } : null,
        stopped: !installed ? (failedDl.get(m.name) ?? null) : null,
        group: recSet.has(m.name) ? "recommended" : tierRank(m.minTier as MemoryTier) > tierRank(tier as MemoryTier) ? "too_big" : "optional",
        powers: recSet.has(m.name)
          ? powersText(rec.features.get(m.name) ?? [], rec.extra.get(m.name) ?? [])
          : tierRank(m.minTier as MemoryTier) > tierRank(tier as MemoryTier)
            ? `Needs a Mac with ${m.minTier.replace("gb", " GB")} of memory or more; this one is in the ${tier.replace("gb", " GB")} tier.`
            : m.kind === "speech"
              ? "Voice input for the assistant. It downloads the first time someone uses the mic."
              : quality.features.has(m.name)
                ? `Higher quality mode uses it ${powersText(quality.features.get(m.name) ?? [], []).replace(/^For/, "for")}`
                : "No feature uses it on this Mac in this mode.",
      };
    });

    const last = this.state.lastCheck ? Date.parse(this.state.lastCheck.at) : null;
    const missing = models.filter((x) => x.group === "recommended" && (x.status === "not_downloaded" || x.status === "failed"));
    const allFeatures = [...Object.keys(LOCAL_FEATURES), ...Object.keys(MODEL_JOB_FEATURES)].length;
    const unused = models.filter((x) => !recSet.has(x.name) && (x.status !== "not_downloaded" || this.d.models.present(this.d.models.entry(x.name)!)));
    return {
      tier,
      totalMemory: status?.totalMemory ?? 0,
      chip: status?.chip ?? null,
      mode,
      recommended: {
        models: rec.names,
        missing: missing.map((x) => x.name),
        missingBytes: missing.reduce((n, x) => n + x.bytes, 0),
        ready: featureRows.filter((r) => r.model && rec.local.includes(r.feature)).length,
        features: rec.local.length,
        cloudOnly: allFeatures - rec.local.length,
        auto: { on: policy.autoDownload, why: this.autoWhy },
      },
      storage,
      unused: { names: unused.map((x) => x.name), bytes: unused.reduce((n, x) => n + x.bytes, 0) },
      disk: { modelsBytes: this.modelsDirBytes(), freeBytes: this.d.models.freeBytes(), minFreeBytes: MIN_FREE_BYTES },
      loadedLlm,
      policy,
      canManage,
      work: this.work ? { ...this.work, ...(this.work.kind === "download" && dl ? { done: dl.received, total: dl.total } : {}), ...(paused && !this.work.slow ? { slow: `Paused: ${paused}` } : {}) } : null,
      lastCheck: this.state.lastCheck,
      nextCheck: policy.autoUpdate ? new Date((last ?? Date.now()) + CHECK_EVERY_MS).toISOString() : null,
      models,
      features: featureRows,
      candidates: Object.values(this.state.candidates)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 40)
        .map((c) => ({ needsApproval: c.needsApproval ?? false, key: c.key, kind: c.kind, name: c.name, label: c.label, role: c.role, family: c.family, repo: c.repo, licence: c.licence, bytes: c.bytes, minTier: c.minTier, status: c.status, why: c.why, foundAt: c.foundAt, updatedAt: c.updatedAt, plan: c.plan, version: shortVersion(c.repo, c.pin.revision) })),
      history: [...this.state.history].reverse().slice(0, 30),
      team: canManage ? await this.teamView() : null,
    };
  }

  /** Every team Mac's model report (Owners and Admins). */
  async teamView(): Promise<NonNullable<ManagerView["team"]>> {
    const me = this.d.deviceId();
    try {
      const r = await this.d.query(
        "select d.device_id, d.name, m.report, m.updated_at::text as updated_at from climbos_team.devices d left join climbos_team.device_models m using (device_id) order by d.added_at",
      );
      return r.rows.map((x) => ({ deviceId: String(x.device_id), name: String(x.name), thisMac: x.device_id === me, updatedAt: (x.updated_at as string | null) ?? null, report: (x.report as DeviceModelReport | null) ?? null }));
    } catch {
      return [];
    }
  }

  /** This Mac's report for the team (synced), written only when it changed. */
  async report(): Promise<DeviceModelReport> {
    const status = await this.d.models.readStatus(30_000);
    const tier = (status?.tier ?? "8gb") as MemoryTier;
    const mode = await readLocalAiMode(this.d.query);
    const policy = await this.d.models.policy();
    const installed = this.d.models.llmsWithin(tier).filter((m) => this.d.models.installed(m)).map((m) => m.name);
    const features: Record<string, string | null> = {};
    for (const f of Object.keys(LOCAL_FEATURES)) {
      const r = routeAi({ feature: f, mode, runtime: { tier, paused: null, installed, loaded: null }, gate: this.gate(LOCAL_AI_GATE), override: policy.overrides[f] ?? null });
      features[f] = r.route === "local" ? r.model : null;
    }
    const free = this.d.models.freeBytes();
    const models = this.entries()
      .filter((m) => this.d.models.present(m) || this.d.models.downloading()?.name === m.name)
      .map((m) => {
        const update = Object.values(this.state.candidates).some((c) => c.kind === "update" && c.name === m.name && !["failed", "switched", "held"].includes(c.status));
        const st: DeviceModelReport["models"][number]["status"] =
          this.d.models.downloading()?.name === m.name ? "downloading" : this.state.failures[m.name] && !this.d.models.installed(m) ? "failed" : !this.d.models.installed(m) ? "checking" : update ? "update_available" : "ready";
        return { name: m.name, version: shortVersion(m.files[0]?.hf.repo ?? m.name, m.files[0]?.hf.revision ?? ""), status: st };
      });
    return {
      tier,
      mode,
      autoUpdate: policy.autoUpdate,
      diskUsedMb: Math.round(this.modelsDirBytes() / 1e8) * 100,
      diskFreeGb: free === null ? null : Math.floor(free / (5 * 2 ** 30)) * 5,
      models,
      features,
      lastCheck: this.state.lastCheck?.at.slice(0, 10) ?? null,
      switches: this.state.history.filter((h) => h.kind !== "override").length,
    };
  }

  async publishReport(): Promise<void> {
    const id = this.d.deviceId();
    if (!id) return;
    const r = await this.report();
    const key = JSON.stringify(r);
    if (key === this.published) return;
    await this.d
      .query(
        `insert into climbos_team.device_models (device_id, report, report_hash, updated_at) values ($1, $2::jsonb, md5($3), now())
         on conflict (device_id) do update set report = excluded.report, report_hash = excluded.report_hash, updated_at = now()
         where device_models.report_hash <> excluded.report_hash`,
        [id, key, key],
      )
      .then(() => {
        this.published = key;
      })
      .catch((e: unknown) => this.d.log?.(`model report not written: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Stops a staged download (it resumes next time). */
  async cancelDownload(): Promise<void> {
    await this.d.models.cancel();
  }

  /** The candidates (tests). */
  candidate(key: string): Candidate | undefined {
    return this.state.candidates[key];
  }

  /** Adds a candidate by hand (tests, and a check that ran elsewhere). */
  putCandidate(c: Candidate): void {
    this.state.candidates[c.key] = c;
    this.dirty = true;
  }

  get policyDefaults() {
    return parsePolicy(null);
  }
}
