import type { ProfileModels } from "@climbos/leads/business-profile";
import { existsSync, mkdirSync, statfsSync, statSync } from "node:fs";
import type { StepLog, WebsiteFacts } from "@climbos/leads";
import {
  companySummary,
  contactSeniority,
  findPeopleWithModels,
  IndustryClassifier,
  industryQuery,
  joinedText,
  LOCAL_MODELS_SETTING,
  modelBytes,
  modelFilePath,
  modelFileUrl,
  MODELS,
  MODELS_BASE_URL,
  MODEL_STEPS,
  SPEECH_MODEL,
  pageText,
  parseSwitches,
  personKey,
  SignalClassifier,
  suggestProblems,
  TitleClassifier,
  type Entity,
  type LocalModels,
  type ModelEntry,
  type ModelStep,
  type ModelSwitches,
  type ModelTier,
  type LocalProblem,
  type SignalKind,
} from "@climbos/leads/models";
import { fromBase64, qwenGroupLabel, toBase64, type Knn } from "@climbos/leads/topics";
import type { CleanModels } from "@climbos/leads/directory-clean";
import type { ShellClient } from "../shell";
import type { TextModels } from "@climbos/leads/profile";
import { LOCAL_AI_GATE, routeAi, tierRank, type AiRouteEvent, type GateResults, type MemoryTier, type Route } from "../../../../../packages/plan/src/ai";
import { diskAllows, MODEL_JOB_GATE, MODEL_POLICY_SETTING, parsePolicy, type ModelJobFeature, type TeamModelPolicy } from "../../../../../packages/plan/src/ai/manager";
import { readLocalAiMode } from "./ai-local";

/**
 * The catalogue the service reads (the model manager, manager.ts): every model with its active pinned version, the gate
 * the router reads on this Mac, and notes of use. Without a manager: the shipped manifest as is.
 */
export type ModelCatalog = {
  entries(): ModelEntry[];
  /** The gate in force on this Mac: this Mac's measurements and switches over `base`. */
  gate<G extends Pick<GateResults, "bar" | "features">>(base: G): G;
  noteUsed(name: string): void;
  noteError(name: string, error: string): void;
  /** Why a model's files can't be removed right now (being gated, checked or switched), or null. */
  busy(name: string): string | null;
};

export const SHIPPED_CATALOG: ModelCatalog = { entries: () => [...MODELS], gate: (b) => b, noteUsed: () => undefined, noteError: () => undefined, busy: () => null };

/** The model features whose language model the service picks through the router: the three outside the router, and the business profile's suggestions. */
type ModelFeature = ModelJobFeature | "profile_suggest";

/** One file to download: from where, its checksum and size, and where it goes. */
export type DownloadFile = { url: string; sha256: string; size: number; dest: string };

// The local AI models in the Mac app (docs/mac-architecture-plan.md 2b).
//
// The engine owns the manifest, the data folder's models/ and which step runs;
// the Rust shell (src-tauri/src/models/) downloads files and runs them. Models
// download on first use (an Owner or Admin starts it in Admin › Settings), from
// updates.climbos.app/models/<name>/<sha256>/<file> or CLIMBOS_MODELS_URL (a
// local folder or file:// for testing). Enrichment calls refineFacts() after it
// reads a website; every step checks its switch, this Mac's tier and whether
// the Mac can spare the work (not on battery below 20%, not under memory
// pressure), and runs at most two companies at a time (one on battery).

/** Two minutes of 16 kHz PCM16, as base64. */
const MAX_SPEECH_BASE64 = Math.ceil((120 * 16_000 * 2 * 4) / 3) + 4;

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

type Status = {
  tier: ModelTier;
  totalMemory: number;
  memoryPressure: "normal" | "warning" | "critical";
  onBattery: boolean;
  batteryPercent: number | null;
  loaded: { kind: string; key?: string }[];
};

export type Install = { name: string; received: number; total: number; startedAt: number; file: string; error?: string; label?: string; staging?: boolean };

export type ModelsView = {
  tier: ModelTier;
  totalMemory: number;
  paused: string | null;
  installing: Install | null;
  source: string;
  models: { name: string; label: string; purpose: string; licence: string; bytes: number; installed: boolean; forThisMac: boolean; memory: number; source: string; sha256: string; kind: string; minTier: ModelTier; params: number; activeParams: number; version: string; present: boolean }[];
  steps: { step: ModelStep; label: string; description: string; on: boolean; ready: boolean }[];
  usedBytes: number;
};

/** Paths on the Mac (posix), without node:path so the background window can use this module too. */
const join = (...parts: string[]) => parts.map((p, i) => (i === 0 ? p.replace(/\/+$/, "") : p.replace(/^\/+|\/+$/g, ""))).filter(Boolean).join("/");

/**
 * How the service sees the models folder. The engine stats files itself (the default); the background window asks the
 * shell (`models.sizes`) and keeps the answers, refreshed before each use, because `installed()` is synchronous.
 */
export type ModelFiles = { sizes(paths: string[]): Promise<(number | null)[]> };

/** Where models download from: CLIMBOS_MODELS_URL (https, http on this computer, file://, or a folder path), else updates.climbos.app. */
export function modelsBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.CLIMBOS_MODELS_URL?.trim();
  if (!v) return MODELS_BASE_URL;
  if (/^(https?|file):\/\//i.test(v)) return v.replace(/\/+$/, "");
  if (v.startsWith("/")) return `file://${v.split("/").map(encodeURIComponent).join("/")}`.replace(/\/+$/, "");
  return MODELS_BASE_URL;
}

export class LocalModelsService {
  private status: { at: number; value: Status | null } = { at: 0, value: null };
  private switchesCache: { at: number; value: ModelSwitches | null } = { at: 0, value: null };
  private installing: Install | null = null;
  private lastError: string | null = null;
  private active = 0;
  private waiters: (() => void)[] = [];
  private titles: TitleClassifier | null = null;
  private industries: IndustryClassifier | null = null;
  private signals: SignalClassifier | null = null;
  private policyCache: { at: number; value: TeamModelPolicy | null } = { at: 0, value: null };
  /** Model calls running now, by model name (Remove waits for them). */
  private inFlight = new Map<string, number>();
  /** Fallbacks already logged, by feature and reason, so a run of companies logs one line every 10 minutes. */
  private fallbackLogged = new Map<string, number>();
  catalog: ModelCatalog = SHIPPED_CATALOG;
  readonly baseUrl: string;

  /** File sizes from `opts.files` (the window), path → bytes or null. */
  private sizeCache = new Map<string, number | null>();

  constructor(private opts: { shell: ShellClient; dataDir: string; query: Query; env?: NodeJS.ProcessEnv; log?: (m: string) => void; maxConcurrent?: number; files?: ModelFiles; freeBytes?: () => number | null }) {
    this.baseUrl = modelsBaseUrl(opts.env);
    opts.shell.on("models.progress", (e) => {
      if (this.installing && e.dest === this.installing.file) {
        this.installing.received = this.installedBefore + Number(e.received ?? 0);
      }
    });
  }

  private installedBefore = 0;

  get dataDir() {
    return this.opts.dataDir;
  }

  path(m: ModelEntry, file: ModelEntry["files"][number]): string {
    return join(this.opts.dataDir, modelFilePath(m, file));
  }

  /** Every model the catalogue knows, each with its active pinned version. */
  entries(): ModelEntry[] {
    return this.catalog.entries();
  }

  entry(name: string): ModelEntry | null {
    return this.entries().find((m) => m.name === name) ?? null;
  }

  /** The tier's enrichment models (embeddings and GLiNER everywhere, one Qwen by tier), at their active versions. */
  forTierEntries(tier: ModelTier): ModelEntry[] {
    return this.entries().filter((m) => m.defaultFor.includes(tier));
  }

  /** Every language model this tier may load (the ceiling), smallest first. */
  llmsWithin(tier: ModelTier): ModelEntry[] {
    const t = tierRank(tier as MemoryTier);
    return this.entries()
      .filter((m) => m.kind === "llm" && tierRank(m.minTier as MemoryTier) <= t)
      .sort((a, b) => modelBytes(a) - modelBytes(b));
  }

  /** Every file there at its pinned size (a download or a copy). */
  present(m: ModelEntry): boolean {
    return m.files.every((f) => {
      if (this.opts.files) return this.sizeCache.get(this.path(m, f)) === f.size;
      try {
        return statSync(this.path(m, f)).size === f.size;
      } catch {
        return false;
      }
    });
  }

  /**
   * Every file there at its pinned size with its checksum recorded (`<file>.sha256`, written by the shell after the
   * SHA-256 matched). Files without one are never loaded (the shell refuses them too); Re-check records it.
   */
  installed(m: ModelEntry): boolean {
    return this.present(m) && m.files.every((f) => (this.opts.files ? (this.sizeCache.get(`${this.path(m, f)}.sha256`) ?? null) !== null : existsSync(`${this.path(m, f)}.sha256`)));
  }

  /** Free space on the data folder's disk, or null when it can't be read. */
  freeBytes(): number | null {
    if (this.opts.freeBytes) return this.opts.freeBytes();
    // The window has no node:fs (and downloads are started from the engine's Admin endpoint).
    if (this.opts.files) return null;
    try {
      const s = statfsSync(this.opts.dataDir);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      return null;
    }
  }

  /** Runs one call on a model, counted so Remove waits, and notes its use for "last used". */
  async track<T>(name: string, run: () => Promise<T>): Promise<T> {
    this.inFlight.set(name, (this.inFlight.get(name) ?? 0) + 1);
    this.catalog.noteUsed(name);
    try {
      return await run();
    } catch (e) {
      this.catalog.noteError(name, e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      const n = (this.inFlight.get(name) ?? 1) - 1;
      if (n > 0) this.inFlight.set(name, n);
      else this.inFlight.delete(name);
    }
  }

  inUse(name: string): boolean {
    return (this.inFlight.get(name) ?? 0) > 0;
  }

  /** The team's model policy (auto-update, download pauses, per-feature overrides), read at most every 30 seconds. */
  async policy(): Promise<TeamModelPolicy> {
    if (this.policyCache.value && Date.now() - this.policyCache.at < 30_000) return this.policyCache.value;
    let value: unknown = null;
    try {
      value = (await this.opts.query("select value from public.platform_settings where key = $1", [MODEL_POLICY_SETTING])).rows[0]?.value ?? null;
    } catch {
      // No settings table yet: the defaults.
    }
    this.policyCache = { at: Date.now(), value: parsePolicy(value) };
    return this.policyCache.value!;
  }

  forgetPolicy(): void {
    this.policyCache = { at: 0, value: null };
  }

  async readStatus(maxAgeMs = 30_000): Promise<Status | null> {
    if (!this.opts.shell.available) return null;
    if (this.status.value && Date.now() - this.status.at < maxAgeMs) return this.status.value;
    try {
      this.status = { at: Date.now(), value: await this.opts.shell.request<Status>("models.status", {}, 10_000) };
    } catch (e) {
      this.opts.log?.(`models.status failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return this.status.value;
  }

  async tier(): Promise<ModelTier> {
    return (await this.readStatus())?.tier ?? "8gb";
  }

  /** Why model work is paused right now, or null when the Mac can spare it. */
  async pausedBecause(): Promise<string | null> {
    const s = await this.readStatus();
    if (!s) return "The models run in the climbOS app only.";
    if (s.onBattery && s.batteryPercent !== null && s.batteryPercent < 20) return `On battery at ${s.batteryPercent}%: model work waits for power.`;
    if (s.memoryPressure !== "normal") return "The Mac is short of memory: model work waits.";
    return null;
  }

  async switches(): Promise<ModelSwitches> {
    if (this.switchesCache.value && Date.now() - this.switchesCache.at < 30_000) return this.switchesCache.value;
    let value: unknown = null;
    try {
      value = (await this.opts.query("select value from public.platform_settings where key = $1", [LOCAL_MODELS_SETTING])).rows[0]?.value ?? null;
    } catch {
      // No settings table yet: the defaults.
    }
    this.switchesCache = { at: Date.now(), value: parseSwitches(value) };
    return this.switchesCache.value!;
  }

  async setSwitches(change: Partial<ModelSwitches>): Promise<ModelSwitches> {
    const next = { ...(await this.switches()) };
    for (const s of MODEL_STEPS) if (typeof change[s.step] === "boolean") next[s.step] = change[s.step]!;
    await this.opts.query(
      `insert into public.platform_settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [LOCAL_MODELS_SETTING, JSON.stringify(next)],
    );
    this.switchesCache = { at: Date.now(), value: next };
    return next;
  }

  private forTier(tier: ModelTier) {
    return new Set(this.forTierEntries(tier).map((m) => m.name));
  }

  /** With `opts.files`: what's in the models folder now (one shell call), before `installed()` is asked. */
  private async refreshSizes(): Promise<void> {
    if (!this.opts.files) return;
    // Each file and its checksum record (`<file>.sha256`, written by the shell once the SHA-256 matched).
    const paths = this.entries().flatMap((m) => m.files.flatMap((f) => [this.path(m, f), `${this.path(m, f)}.sha256`]));
    const sizes = await this.opts.files.sizes(paths).catch(() => paths.map(() => null));
    this.sizeCache = new Map(paths.map((p, i) => [p, sizes[i] ?? null]));
  }

  async view(): Promise<ModelsView> {
    await this.refreshSizes();
    const s = await this.readStatus(5_000);
    const tier = s?.tier ?? "8gb";
    const mine = this.forTier(tier);
    const sw = await this.switches();
    const has = this.has(tier);
    // The enrichment models of this tier, and every language model up to its ceiling (the AI features choose among them).
    const within = new Set(this.llmsWithin(tier).map((m) => m.name));
    const models = this.entries().map((m) => ({
      name: m.name,
      label: m.label,
      purpose: m.purpose,
      licence: m.licence,
      bytes: modelBytes(m),
      installed: this.installed(m),
      present: this.present(m),
      forThisMac: mine.has(m.name) || within.has(m.name) || m.kind === "speech",
      memory: m.memory,
      source: m.source,
      sha256: m.files[0]!.sha256,
      kind: m.kind,
      minTier: m.minTier,
      params: m.params,
      activeParams: m.activeParams,
      version: `${m.files[0]?.hf.repo ?? m.name}@${(m.files[0]?.hf.revision ?? m.files[0]?.sha256 ?? "").slice(0, 8)}`,
    }));
    return {
      tier,
      totalMemory: s?.totalMemory ?? 0,
      paused: await this.pausedBecause(),
      installing: this.installing ? { ...this.installing } : this.lastError ? { name: "", received: 0, total: 0, startedAt: 0, file: "", error: this.lastError } : null,
      source: this.baseUrl.startsWith("file:") ? "a folder on this Mac" : new URL(this.baseUrl).host,
      models,
      steps: MODEL_STEPS.map((st) => ({ step: st.step, label: st.label, description: st.description, on: sw[st.step], ready: st.needs.every((n) => has[n]) })),
      usedBytes: models.filter((m) => m.installed).reduce((n, m) => n + m.bytes, 0),
    };
  }

  /** The download running now, for the sync center's downloads (no shell call: cheap enough for every poll). */
  installProgress(): { name: string; label: string; received: number; total: number; startedAt: number; sha256: string | null } | null {
    const i = this.installing;
    if (!i) return null;
    const m = this.entry(i.name);
    return { name: i.name, label: i.label ?? m?.label ?? i.name, received: i.received, total: i.total, startedAt: i.startedAt, sha256: m?.files[0]?.sha256 ?? null };
  }

  /** Downloads a model in the background (one at a time); progress shows in view().installing. */
  install(name: string): void {
    const m = this.entry(name);
    if (!m) throw new Error("No such model.");
    const files = m.files.map((f) => ({ url: modelFileUrl(this.baseUrl, m, f), sha256: f.sha256, size: f.size, dest: this.path(m, f) }));
    const run = this.download({ name, label: m.label, files });
    void run.then(
      () => this.opts.log?.(`installed ${name}`),
      () => undefined,
    );
  }

  /**
   * Downloads files one at a time through the shell, each checked against its size and SHA-256 (the shell records the
   * checksum next to each file). One download at a time, and none that would leave less than 10 GB free. Resolves when
   * every file is in place; the error is also kept for view().installing.
   */
  download(o: { name: string; label: string; files: DownloadFile[]; staging?: boolean }): Promise<void> {
    if (this.installing) throw new Error(`${this.installing.label ?? this.installing.name} is downloading; wait for it to finish.`);
    if (!this.opts.shell.available) throw new Error("Models download in the climbOS app only.");
    if (o.files.some((f) => !/^[0-9a-f]{64}$/.test(f.sha256) || !f.size)) throw new Error(`${o.label} has a file without a recorded SHA-256, so it isn't downloaded.`);
    const missing = o.files.filter((f) => {
      if (this.opts.files) return this.sizeCache.get(f.dest) !== f.size;
      try {
        return statSync(f.dest).size !== f.size;
      } catch {
        return true;
      }
    });
    const need = missing.reduce((n, f) => n + f.size, 0);
    const disk = diskAllows(this.freeBytes(), need);
    if (!disk.ok) throw new Error(`${o.label} isn't downloaded: ${disk.why}`);
    this.lastError = null;
    const total = o.files.reduce((n, f) => n + f.size, 0);
    this.installing = { name: o.name, label: o.label, received: 0, total, startedAt: Date.now(), file: "", staging: o.staging };
    return (async () => {
      try {
        // The shell makes the folder itself when it saves the first file (the window has no node:fs).
        if (!this.opts.files) mkdirSync(join(this.opts.dataDir, "models"), { recursive: true });
        this.installedBefore = 0;
        for (const f of o.files) {
          this.installing!.file = f.dest;
          await this.opts.shell.request("models.install", { url: f.url, sha256: f.sha256, size: f.size, dest: f.dest }, 6 * 3600_000);
          this.installedBefore += f.size;
          this.installing!.received = this.installedBefore;
        }
      } catch (e) {
        this.lastError = `${o.label}: ${e instanceof Error ? e.message : String(e)}`;
        this.opts.log?.(`download ${o.name} failed: ${this.lastError}`);
        throw e;
      } finally {
        this.installing = null;
      }
    })();
  }

  /** The download running now, if any. */
  downloading(): Install | null {
    return this.installing ? { ...this.installing } : null;
  }

  async cancel(): Promise<void> {
    if (this.installing?.file) await this.opts.shell.request("models.cancel", { dest: this.installing.file }, 10_000);
  }

  /** Deletes a model's files (every version on this Mac). Refused while it answers, downloads, or is being checked or switched. */
  async remove(name: string): Promise<number> {
    const m = this.entry(name);
    if (!m) throw new Error("No such model.");
    if (this.installing?.name === name) throw new Error("It's downloading; stop the download first.");
    if (this.inUse(name)) throw new Error(`${m.label} is answering right now; remove it when it's done.`);
    const busy = this.catalog.busy(name);
    if (busy) throw new Error(busy);
    await this.opts.shell.request("models.unload", {}, 10_000).catch(() => undefined);
    const r = await this.opts.shell.request<{ freed: number }>("models.remove", { path: join(this.opts.dataDir, "models", m.name) }, 60_000);
    if (m.kind === "embed") [this.titles, this.industries, this.signals] = [null, null, null];
    return r.freed;
  }

  // -------------------------------------------------------------------------
  // Voice input for the assistant (the speech model; any signed-in person,
  // since it only reads their own voice on their own Mac)
  // -------------------------------------------------------------------------

  /** Whether voice works here, whether the speech model is installed, and its download's progress. */
  speechStatus(): { available: boolean; installed: boolean; download: { received: number; total: number } | null; size: number; error: string | null } {
    const m = this.entry(SPEECH_MODEL)!;
    const i = this.installing?.name === SPEECH_MODEL ? this.installing : null;
    return {
      available: this.opts.shell.available,
      installed: this.installed(m),
      download: i ? { received: i.received, total: i.total } : null,
      size: modelBytes(m),
      error: this.opts.shell.available ? (this.lastError?.startsWith(m.label) ? this.lastError : null) : "Voice input works in the climbOS app only.",
    };
  }

  /** Starts the speech model's download (progress and checksums as every model). Does nothing when it's there. */
  installSpeech(): void {
    const m = this.entry(SPEECH_MODEL)!;
    if (this.installed(m) || this.installing?.name === SPEECH_MODEL) return;
    this.install(SPEECH_MODEL);
  }

  /** Text from 16 kHz mono PCM16 (base64), on this Mac. The audio goes to the shell and nowhere else. */
  async transcribe(audio: string): Promise<{ text: string; ms: number; audioMs: number }> {
    const m = this.entry(SPEECH_MODEL)!;
    // Installed means downloaded with its checksum recorded (the shell loads nothing else); older downloads are
    // checked once at start (the model manager's adopt).
    if (!this.installed(m)) throw new Error(this.present(m) ? "The speech model's checksum is being checked; try again in a moment." : "The speech model isn't downloaded yet.");
    if (typeof audio !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(audio) || audio.length > MAX_SPEECH_BASE64) throw new Error("That recording can't be read (two minutes at most).");
    const file = (path: string) => this.path(m, m.files.find((f) => f.path === path)!);
    return this.track(SPEECH_MODEL, () => this.opts.shell.request("models.transcribe", { preprocessor: file("preprocessor.onnx"), encoder: file("encoder.onnx"), decoder: file("decoder.onnx"), vocab: file("vocab.txt"), audio }, 120_000));
  }

  private has(tier: ModelTier) {
    const mine = this.forTierEntries(tier);
    const ok = (kind: ModelEntry["kind"]) => mine.some((m) => m.kind === kind && this.installed(m));
    return { embed: ok("embed"), entities: ok("entities"), llm: ok("llm") };
  }

  /** The models as the enrichment steps use them, through the shell. */
  async models(llm?: ModelEntry | null): Promise<LocalModels> {
    await this.refreshSizes();
    const tier = await this.tier();
    const mine = this.forTierEntries(tier);
    const pick = (kind: ModelEntry["kind"]) => (kind === "llm" && llm !== undefined ? (llm && this.installed(llm) ? llm : undefined) : mine.find((x) => x.kind === kind && this.installed(x)));
    const file = (kind: ModelEntry["kind"], name: string) => {
      const m = pick(kind);
      const f = m?.files.find((x) => x.path === name);
      return m && f ? this.path(m, f) : null;
    };
    const names = { embed: pick("embed")?.name ?? "e5", entities: pick("entities")?.name ?? "gliner", llm: pick("llm")?.name ?? "llm" };
    const track = <T>(kind: keyof typeof names, run: () => Promise<T>) => this.track(names[kind], run);
    const shell = this.opts.shell;
    const e5 = { onnx: file("embed", "model.onnx"), tokenizer: file("embed", "tokenizer.json") };
    const gl = { onnx: file("entities", "model.onnx"), tokenizer: file("entities", "tokenizer.json") };
    const gguf = file("llm", "model.gguf");
    return {
      has: { embed: Boolean(e5.onnx && e5.tokenizer), entities: Boolean(gl.onnx && gl.tokenizer), llm: Boolean(gguf) },
      async embed(texts) {
        const out: number[][] = [];
        for (let i = 0; i < texts.length; i += 256) out.push(...(await track("embed", () => shell.request<{ vectors: number[][] }>("models.embed", { ...e5, texts: texts.slice(i, i + 256), maxTokens: 256 }, 120_000))).vectors);
        return out;
      },
      async extractEntities(text, labels, threshold = 0.5) {
        return (await track("entities", () => shell.request<{ entities: Entity[] }>("models.extract_entities", { ...gl, text, labels, threshold }, 180_000))).entities;
      },
      async generateJson<T>(prompt: string, schema: Record<string, unknown>, o: { system?: string; maxTokens?: number } = {}) {
        if (!gguf) return null;
        try {
          return (await track("llm", () => shell.request<{ json: T }>("models.generate_json", { gguf, prompt, schema, ...o, ctx: 4096 }, 300_000))).json;
        } catch {
          return null;
        }
      },
    };
  }

  /**
   * The models as the Directory's AI clean-up uses them (directory/ai-clean/job.ts), with each model's pinned version for
   * the cache, and every call through the same slots as enrichment (two at a time, one on battery). Null without the
   * shell. Its language model is the router's choice for the feature "directory_clean" (the smallest model that passed
   * its gate, within this Mac's tier; none until one passes), and each Qwen call is logged in ai_route_events.
   */
  async cleanModels(): Promise<CleanModels | null> {
    if (!this.opts.shell.available) return null;
    const llm = await this.llmFor("directory_clean");
    const m = await this.models(llm.entry);
    const mine = this.forTierEntries(await this.tier());
    const ver = (e: ModelEntry | undefined | null) => (e ? `${e.name}@${(e.files[0]?.hf?.revision ?? e.files[0]?.sha256 ?? "").slice(0, 7)}` : null);
    const pick = (kind: ModelEntry["kind"]) => mine.find((x) => x.kind === kind && this.installed(x));
    return {
      has: m.has,
      versions: { embed: ver(pick("embed")), entities: ver(pick("entities")), llm: m.has.llm ? ver(llm.entry) : null },
      embed: (texts) => this.slot(() => m.embed(texts)),
      extractEntities: (text, labels, threshold) => this.slot(() => m.extractEntities(text, labels, threshold)),
      generateJson: (prompt, schema, o) => this.slot(() => this.logged("directory_clean", llm.entry, () => m.generateJson(prompt, schema, o))),
    };
  }

  /**
   * The language model for a model feature outside the router's 14 (company profiles, job needs, the Directory clean-up),
   * chosen by the router's rules: the smallest model that passed the feature's gate (or the mode's or an Admin's choice),
   * within this Mac's tier, downloaded, and not while the Mac is on low battery or short of memory.
   */
  async llmFor(feature: ModelFeature): Promise<{ route: Route; entry: ModelEntry | null }> {
    const status = await this.readStatus(5_000);
    const tier = (status?.tier ?? "8gb") as MemoryTier;
    const installed = this.llmsWithin(tier).filter((m) => this.installed(m)).map((m) => m.name);
    const loadedKey = status?.loaded?.find((l) => l.kind === "llm")?.key;
    const loaded = loadedKey ? (this.entries().find((m) => m.kind === "llm" && this.path(m, m.files[0]!) === loadedKey)?.name ?? null) : null;
    const route = routeAi({
      feature,
      mode: await readLocalAiMode(this.opts.query),
      runtime: { tier, paused: await this.pausedBecause(), installed, loaded },
      gate: feature === "profile_suggest" ? this.catalog.gate(LOCAL_AI_GATE) : this.catalog.gate(MODEL_JOB_GATE),
      override: (await this.policy()).overrides[feature] ?? null,
    });
    return { route, entry: route.route === "local" ? this.entry(route.model) : null };
  }

  /** Writes one line of the AI route log. Never throws. */
  async record(e: AiRouteEvent): Promise<void> {
    try {
      await this.opts.query("select public.record_ai_route_event($1::jsonb)", [JSON.stringify(e)]);
    } catch (err) {
      this.opts.log?.(`route log not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Logs why a model feature runs without its language model (once per feature and reason every 10 minutes). */
  private async logFallback(feature: ModelFeature, route: Route): Promise<void> {
    if (route.route !== "cloud") return;
    const key = `${feature}:${route.reason}`;
    const last = this.fallbackLogged.get(key) ?? 0;
    if (Date.now() - last < 600_000) return;
    this.fallbackLogged.set(key, Date.now());
    await this.record({ kind: "fallback", feature, reason: route.reason, detail: `${route.detail}; the rules run without it`, tier: await this.tier(), outcome: "skipped" });
  }

  /** One language-model call of a model feature, logged as a local run (its time, and whether it answered). */
  private async logged<T>(feature: ModelFeature, entry: ModelEntry | null, run: () => Promise<T | null>): Promise<T | null> {
    const t0 = Date.now();
    const out = await run();
    await this.record({ kind: "local", feature, model: entry?.name ?? null, tier: await this.tier(), outcome: out === null ? "failed" : "succeeded", ms: Date.now() - t0, reason: out === null ? "local_error" : null });
    return out;
  }

  /** Companies whose model work may run at once: one on battery (it stays cooler and lasts longer), else two. */
  concurrency(): number {
    return this.status.value?.onBattery ? 1 : (this.opts.maxConcurrent ?? 2);
  }

  private async slot<T>(run: () => Promise<T>): Promise<T> {
    const max = this.concurrency();
    if (this.active >= max) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try {
      return await run();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }

  /** The enrichment hook (enrichCompanyPeople's refineFacts): the switched-on steps for one company's website. */
  refineFacts = async (facts: WebsiteFacts, company: { name: string | null }): Promise<StepLog[]> => {
    const sw = await this.switches();
    const wanted = (["people", "titles", "industry", "summaries"] as const).filter((s) => sw[s]);
    if (!wanted.length) return [];
    const t0 = Date.now();
    const paused = await this.pausedBecause();
    if (paused) return [{ source: "local_models", ok: false, fields: [], confidence: null, costCredits: 0, ms: 0, note: `Skipped: ${paused}` }];
    return this.slot(async () => {
      const models = await this.models();
      const log: StepLog[] = [];
      const step = async (source: string, run: () => Promise<{ fields: string[]; note: string; confidence: number | null }>) => {
        const t = Date.now();
        try {
          const r = await run();
          log.push({ source, ok: true, costCredits: 0, ms: Date.now() - t, ...r });
        } catch (e) {
          log.push({ source, ok: false, fields: [], confidence: null, costCredits: 0, ms: Date.now() - t, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        }
      };
      const pages = facts.pages ?? [];
      if (sw.people && (models.has.entities || models.has.llm)) {
        await step("local_people", async () => {
          const out = await findPeopleWithModels(models, pages, facts.people, { useLlm: sw.people_qwen && models.has.llm, companyName: company.name });
          for (const p of out.added) facts.people.push({ name: p.name, role: p.role, foundOn: p.foundOn, email: null, linkedin: null, source: p.source as "gliner" | "qwen", confidence: p.confidence });
          for (const p of facts.people) {
            const r = !p.role ? out.roles.get(personKey(p.name)) : null;
            if (r) p.role = r.role;
          }
          const by = (s: string) => out.added.filter((p) => p.source === s).length;
          return { fields: out.added.length ? ["people"] : [], confidence: out.added.length ? 0.7 : null, note: `${out.added.length} more people (GLiNER ${by("gliner")}, Qwen ${by("qwen")}) from ${out.read.length} thin pages.` };
        });
      }
      if (sw.titles && models.has.embed) {
        await step("local_titles", async () => {
          this.titles ??= new TitleClassifier(models);
          const people = facts.people.filter((p) => p.role?.trim());
          const verdicts = await this.titles.classify(people.map((p) => p.role!));
          let placed = 0;
          verdicts.forEach((v, i) => {
            if (v.source !== "e5") return;
            placed++;
            people[i]!.department = v.department;
            people[i]!.titleConfidence = v.score;
            people[i]!.seniority = contactSeniority(v.seniority);
          });
          return { fields: placed ? ["titles"] : [], confidence: placed ? 0.7 : null, note: `${placed} of ${people.length} titles placed by the nearest known title.` };
        });
      }
      const home = pages[0];
      const about = pages.find((p) => /about|company|who-we-are|ueber|uber/i.test(new URL(p.url).pathname)) ?? home;
      const text = about ? joinedText(pageText(about.html), 1500) : "";
      if (sw.industry && models.has.embed) {
        await step("local_industry", async () => {
          this.industries ??= new IndustryClassifier(models);
          const top = await this.industries.top(industryQuery({ title: facts.title, description: facts.description, text }), 3);
          facts.model = { ...facts.model, industries: top };
          return { fields: top.length ? ["industry"] : [], confidence: top[0]?.score ?? null, note: top.map((t) => `${t.name} ${t.score}`).join(", ") || "No text to judge." };
        });
      }
      if (sw.summaries && models.has.llm) {
        await step("local_summary", async () => {
          const s = await companySummary(models, { name: company.name ?? facts.title ?? "", title: facts.title, description: facts.description, text });
          if (s) facts.model = { ...facts.model, summary: s, summarySource: (await this.tier()) === "16gb" ? "qwen3-1.7b" : "qwen3-4b" };
          return { fields: s ? ["summary"] : [], confidence: s ? 0.6 : null, note: s ?? "Not enough text for a summary." };
        });
      }
      log.unshift({ source: "local_models", ok: true, fields: [], confidence: null, costCredits: 0, ms: Date.now() - t0, note: `Local models: ${wanted.join(", ")}.` });
      return log;
    });
  };

  /**
   * feat/ai-profiles: the models for company profiles (switches profile_models, profile_qwen), as the worker's
   * ProfileModelProvider wants them (apps/worker/src/profiles.ts). Null when both are off, the Mac can't spare the work,
   * or nothing is installed. Qwen is the router's choice for "company_profile" (Balanced: the smallest model that
   * passed its gate, Qwen3 1.7B on every Mac with 16 GB or more), logged in ai_route_events.
   */
  profileModels = async (): Promise<{ models: TextModels; steps: { e5: boolean; gliner: boolean; qwen: boolean } } | null> => {
    const sw = await this.switches();
    if ((!sw.profile_models && !sw.profile_qwen) || (await this.pausedBecause())) return null;
    const models = await this.textModels(sw.profile_qwen ? "company_profile" : null);
    const steps = { e5: sw.profile_models && models.has.embed, gliner: sw.profile_models && models.has.entities, qwen: sw.profile_qwen && models.has.llm };
    return steps.e5 || steps.gliner || steps.qwen ? { models, steps } : null;
  };

  /** feat/ai-profiles: the models for job-post needs (switches needs_models, needs_qwen); Qwen is the router's choice for "job_needs". */
  needsModels = async (): Promise<{ models: TextModels; steps: { e5: boolean; qwen: boolean } } | null> => {
    const sw = await this.switches();
    if ((!sw.needs_models && !sw.needs_qwen) || (await this.pausedBecause())) return null;
    const models = await this.textModels(sw.needs_qwen ? "job_needs" : null);
    const steps = { e5: sw.needs_models && models.has.embed, qwen: sw.needs_qwen && models.has.llm };
    return steps.e5 || steps.qwen ? { models, steps } : null;
  };

  /** Model work in the background slots (two companies at a time, one on battery). */
  runInSlot = <T>(run: () => Promise<T>): Promise<T> => this.slot(run);

  /** The enrichment models plus the router's language model for `feature` (none when it isn't asked for or can't run here). */
  private async textModels(feature: ModelJobFeature | null): Promise<TextModels> {
    const tier = await this.tier();
    const llm = feature ? await this.llmFor(feature) : null;
    if (feature && llm) await this.logFallback(feature, llm.route);
    const m = await this.models(llm?.entry ?? null);
    const generateJson = m.generateJson.bind(m);
    const versions = { embed: m.has.embed ? "e5-small" : null, entities: m.has.entities ? "gliner-multi" : null, llm: m.has.llm ? (llm?.entry?.name ?? null) : null };
    return Object.assign(m, {
      tier,
      versions,
      generateJson: <T>(prompt: string, schema: Record<string, unknown>, o?: { system?: string; maxTokens?: number }) =>
        feature && llm?.entry ? this.logged<T>(feature, llm.entry, () => generateJson<T>(prompt, schema, o)) : generateJson<T>(prompt, schema, o),
    });
  }

  /** News headlines by meaning, for the signals the rules can't place (null where neither can). */
  classifyHeadlines = async (headlines: string[]): Promise<(SignalKind | null)[]> => {
    if (!headlines.length || !(await this.switches()).signals || (await this.pausedBecause())) return headlines.map(() => null);
    const models = await this.models();
    if (!models.has.embed) return headlines.map(() => null);
    this.signals ??= new SignalClassifier(models);
    return (await this.signals.classify(headlines)).map((v) => v.kind);
  };

  /**
   * The models for the team's own business profile suggestions (Settings › Business profile › Suggest again):
   * GLiNER lists, e5 industry mapping, Qwen's JSON. A person asked, so no switch; each answers null when its
   * model isn't installed or the Mac is on low battery or under memory pressure (the cloud fallback then decides).
   */
  businessProfileModels = (): ProfileModels => {
    const ready = async () => ((await this.pausedBecause()) ? null : this.models());
    return {
      entities: async (text, labels) => {
        const m = await ready();
        return m?.has.entities ? this.slot(() => m.extractEntities(text, labels, 0.5)) : null;
      },
      embed: async (texts) => {
        const m = await ready();
        return m?.has.embed ? this.slot(() => m.embed(texts)) : null;
      },
      // Qwen: the router's choice for profile_suggest (the smallest model that passed its gate), logged.
      json: async (prompt, schema) => {
        if (await this.pausedBecause()) return null;
        const llm = await this.llmFor("profile_suggest");
        if (!llm.entry) {
          await this.logFallback("profile_suggest", llm.route);
          return null;
        }
        const m = await this.models(llm.entry);
        return m.has.llm ? this.slot(() => this.logged("profile_suggest", llm.entry, () => m.generateJson(prompt, schema, { maxTokens: 1_500 }))) : null;
      },
    };
  };

  /** e5 vectors for the intelligence engine's topics (switch "topics"); null when off, paused or not installed. */
  embedForTopics = async (texts: string[]): Promise<number[][] | null> => {
    if (!texts.length || !(await this.switches()).topics || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.embed) return null;
    return this.slot(() => models.embed(texts));
  };

  /** e5 vectors for topic groups and look-alikes (switch "topic_groups"); null when off, paused or not installed. */
  embedForCompanies = async (texts: string[]): Promise<number[][] | null> => {
    if (!texts.length || !(await this.switches()).topic_groups || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.embed) return null;
    return this.slot(() => models.embed(texts));
  };

  /**
   * e5 vectors for smart search (switch "search"): someone is waiting, so no enrichment slot, but nothing while the
   * models are paused (battery, memory pressure). Null when off, paused or not installed.
   */
  embedForSearch = async (texts: string[]): Promise<number[][] | null> => {
    if (!texts.length || !(await this.switches()).search || (await this.pausedBecause())) return null;
    const models = await this.models();
    return models.has.embed ? models.embed(texts) : null;
  };

  /** Background embedding of distinct values for smart search: the enrichment slot, so it waits its turn. */
  embedValues = async (texts: string[]): Promise<number[][] | null> => {
    if (!texts.length || !(await this.switches()).search || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.embed) return null;
    return this.slot(() => models.embed(texts));
  };

  /** Qwen for a search's leftover words (switch "search_qwen"); null when off, paused, not installed or too slow. */
  generateForSearch = async <T>(prompt: string, schema: Record<string, unknown>, o: { system?: string; maxTokens?: number }): Promise<T | null> => {
    if (!(await this.switches()).search_qwen || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.llm) return null;
    return models.generateJson<T>(prompt, schema, o);
  };

  /** Each row's k nearest rows of int8 vectors, by the shell's exact search (src-tauri/src/models/knn.rs). */
  knn = async (data: Int8Array, dims: number, k: number): Promise<Knn> => {
    const r = await this.opts.shell.request<{ neighbours: string; scores: string; k: number }>(
      "models.knn",
      { vectors: toBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), dims, k },
      600_000,
    );
    // Copies, so the typed arrays start on aligned offsets.
    return { k: r.k, idx: new Uint32Array(fromBase64(r.neighbours).slice().buffer), score: new Float32Array(fromBase64(r.scores).slice().buffer) };
  };

  /** Qwen's checked name for a topic group (switch "topic_labels"); null when off, paused or there's no language model. */
  labelGroup = async (terms: string[], examples: string[]): Promise<string | null> => {
    if (!(await this.switches()).topic_labels || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.llm) return null;
    return this.slot(() => qwenGroupLabel(models, terms, examples));
  };

  /** Qwen's candidate problems for a company (switch "problems"); null when off, paused or not installed. */
  suggestProblems = async (input: { company: string; evidence: { id: string; text: string; date: string }[]; offers: string[] }): Promise<LocalProblem[] | null> => {
    if (!(await this.switches()).problems || (await this.pausedBecause())) return null;
    const models = await this.models();
    if (!models.has.llm) return null;
    return this.slot(() => suggestProblems(models, input));
  };
}

/** True when a models folder exists in the data folder (for tests and the status line). */
export const hasModelsFolder = (dataDir: string) => existsSync(join(dataDir, "models"));
