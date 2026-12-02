import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MODELS, modelFilePath } from "@climbos/leads/models";
import { LOCAL_AI_GATE, LOCAL_FEATURES, type ModelResult } from "../../../../../packages/plan/src/ai";
import { HfClient, MODEL_FAMILIES, type HfFetch } from "../../../../../packages/plan/src/ai/manager";
import type { ShellClient, ShellEvent } from "../shell";
import { modelsApi } from "./api";
import type { GateRunInput } from "./gate-run";
import { ModelManager } from "./manager";
import { LocalModelsService } from "./service";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SHA = (c: string) => c.repeat(64).slice(0, 64);
const REV = (c: string) => c.repeat(40).slice(0, 40);

function dataDir() {
  const d = mkdtempSync(join(tmpdir(), "climbos-manager-"));
  dirs.push(d);
  return d;
}

/** A file at its size (sparse) with its checksum recorded, as the shell leaves a verified download. */
function placeFile(path: string, size: number, sha256: string | null) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  truncateSync(path, size);
  if (sha256) writeFileSync(`${path}.sha256`, JSON.stringify({ sha256, size }));
}

function fakeInstall(dir: string, name: string) {
  const m = MODELS.find((x) => x.name === name)!;
  for (const f of m.files) placeFile(join(dir, modelFilePath(m, f)), f.size, f.sha256);
}

type Status = { tier: string; onBattery: boolean; batteryPercent: number | null; memoryPressure: string };

/** The Mac's time since the last input, as compute.status reports it (an hour: idle). */
const idle = { ms: 3_600_000 };

function fakeShell(status: Partial<Status> = {}, network: { expensive?: boolean } = {}, hold?: (dest: string) => boolean, failWith?: (dest: string) => string | null) {
  const listeners = new Map<string, ((e: ShellEvent) => void)[]>();
  const asked: { command: string; params: Record<string, unknown> }[] = [];
  const notified: unknown[] = [];
  /** Downloads held until the test lets them finish (or a stop comes in). */
  const held = new Map<string, { finish: () => void; stop: () => void }>();
  const shell: ShellClient = {
    available: true,
    async request<T>(command: string, params: unknown = {}) {
      const p = params as Record<string, unknown>;
      asked.push({ command, params: p });
      if (command === "models.status") return { tier: "24gb", totalMemory: 24 << 30, memoryPressure: "normal", onBattery: false, batteryPercent: 100, loaded: [], ...status } as T;
      if (command === "compute.status") return { reading: { hidIdleMs: idle.ms, network: { expensive: !!network.expensive, constrained: false } } } as T;
      const failure = command === "models.install" ? failWith?.(String(p.dest)) : null;
      if (failure) throw new Error(failure);
      if (command === "models.install" && hold?.(String(p.dest))) {
        return new Promise<T>((resolve, reject) =>
          held.set(String(p.dest), {
            finish: () => {
              placeFile(String(p.dest), Number(p.size), String(p.sha256));
              resolve({ downloaded: true } as T);
            },
            stop: () => reject(new Error("Download stopped.")),
          }),
        );
      }
      if (command === "models.cancel") {
        const h = held.get(String(p.dest));
        held.delete(String(p.dest));
        h?.stop();
        return {} as T;
      }
      if (command === "models.install") {
        // The shell checks the size and SHA-256, then records the checksum next to the file.
        placeFile(String(p.dest), Number(p.size), String(p.sha256));
        listeners.get("models.progress")?.forEach((h) => h({ topic: "models.progress", dest: p.dest, received: p.size, total: p.size }));
        return { downloaded: true } as T;
      }
      if (command === "models.verify") {
        writeFileSync(`${String(p.path)}.sha256`, JSON.stringify({ sha256: p.sha256, size: p.size }));
        return { ok: true } as T;
      }
      if (command === "models.remove") {
        rmSync(String(p.path), { recursive: true, force: true });
        return { freed: 1 } as T;
      }
      if (command === "notify") {
        notified.push(p);
        return {} as T;
      }
      return {} as T;
    },
    on(topic, handler) {
      listeners.set(topic, [...(listeners.get(topic) ?? []), handler]);
      return () => listeners.set(topic, (listeners.get(topic) ?? []).filter((h) => h !== handler));
    },
    handlers: {},
    close: () => undefined,
  };
  return { shell, asked, notified, held };
}

function fakeDb() {
  const local = new Map<string, string>();
  const platform = new Map<string, unknown>();
  const audit: { action: string; target: string; details: unknown }[] = [];
  const notifications: { title: string; body: string }[] = [];
  const events: Record<string, unknown>[] = [];
  const reports = new Map<string, unknown>();
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("from climbos_local.settings")) return { rows: local.has(String(params[0])) ? [{ value: local.get(String(params[0])) }] : [] };
    if (sql.includes("insert into climbos_local.settings")) {
      local.set(String(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (sql.includes("from public.platform_settings")) return { rows: platform.has(String(params[0])) ? [{ value: platform.get(String(params[0])) }] : [] };
    if (sql.includes("insert into public.platform_settings")) {
      platform.set(String(params[0]), JSON.parse(String(params[1])));
      return { rows: [] };
    }
    if (sql.includes("write_platform_audit")) {
      audit.push({ action: String(params[0]), target: String(params[1]), details: JSON.parse(String(params[2])) });
      return { rows: [] };
    }
    if (sql.includes("from public.workspaces")) return { rows: [{ id: "ws-1", slug: "acme" }] };
    if (sql.includes("public.notify(")) {
      notifications.push({ title: String(params[1]), body: String(params[2]) });
      return { rows: [] };
    }
    if (sql.includes("record_ai_route_event")) {
      events.push(JSON.parse(String(params[0])));
      return { rows: [] };
    }
    if (sql.includes("insert into climbos_team.device_models")) {
      reports.set(String(params[0]), JSON.parse(String(params[1])));
      return { rows: [] };
    }
    if (sql.includes("from climbos_team.devices")) return { rows: [...reports.entries()].map(([id, report]) => ({ device_id: id, name: id === "mac-1" ? "Studio Mac" : "Laptop", report, updated_at: "2026-12-02" })) };
    return { rows: [] };
  };
  return { query, local, platform, audit, notifications, events, reports };
}

/** Hugging Face as pinned today, except what `changes` says. */
function fakeHf(changes: { models?: Record<string, { sha: string; licence?: string; siblings?: string[] }>; trees?: Record<string, { path: string; size: number; sha256: string | null }[]>; search?: Record<string, string[]> } = {}) {
  const pinned = new Map(MODELS.map((m) => [m.files[0]!.hf.repo, m.files[0]!.hf.revision]));
  const fetch: HfFetch = async (url) => {
    const u = new URL(url);
    const json = (v: unknown, status = 200) => ({ ok: status < 400, status, json: async () => v });
    if (u.pathname === "/api/models") return json((changes.search?.[`${u.searchParams.get("author")}/${u.searchParams.get("search")}`] ?? []).map((id) => ({ id, createdAt: "2026-11-30T00:00:00Z" })));
    const tree = u.pathname.match(/^\/api\/models\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})\/?(.*)$/);
    if (tree) {
      const files = changes.trees?.[`${tree[1]}@${tree[2]}`] ?? [];
      return json(files.filter((f) => (tree[3] ? f.path.startsWith(`${tree[3]}/`) : !f.path.includes("/"))).map((f) => ({ type: "file", path: f.path, size: f.size, ...(f.sha256 ? { lfs: { oid: f.sha256, size: f.size } } : {}) })));
    }
    const repo = u.pathname.replace(/^\/api\/models\//, "");
    const c = changes.models?.[repo];
    if (c) return json({ sha: c.sha, tags: [`license:${c.licence ?? "apache-2.0"}`], siblings: (c.siblings ?? []).map((rfilename) => ({ rfilename })) });
    if (pinned.has(repo)) return json({ sha: pinned.get(repo), tags: ["license:apache-2.0"], siblings: [] });
    return json({}, 404);
  };
  return new HfClient(fetch);
}

/** A gate that answers from the shipped results, shifted by `delta` per feature (or `over` for a feature). */
function fakeGate(delta: number, over: Record<string, Partial<ModelResult>> = {}, onlyOver = false) {
  const runs: GateRunInput[] = [];
  const gate = async (o: GateRunInput) => {
    runs.push(o);
    const out: Record<string, ModelResult> = {};
    const features = onlyOver ? Object.keys(over) : (o.features ?? Object.keys(LOCAL_FEATURES));
    for (const f of features) {
      const base = LOCAL_AI_GATE.features[f as keyof typeof LOCAL_AI_GATE.features]?.models[o.name] ?? LOCAL_AI_GATE.features[f as keyof typeof LOCAL_AI_GATE.features]?.models["qwen3.5-4b"];
      if (!base && !over[f]) continue;
      out[f] = { ...(base as ModelResult), bytes: o.bytes, tier: o.tier, score: Math.min(1, (base?.score ?? 0) + delta), ...over[f] };
    }
    return out;
  };
  return { gate, runs };
}

function setup(o: { launchedAt?: number; status?: Partial<Status>; network?: { expensive?: boolean }; hf?: HfClient; gate?: ReturnType<typeof fakeGate>; free?: number; now?: () => Date; install?: string[]; hold?: (dest: string) => boolean; autoDownload?: boolean; failWith?: (dest: string) => string | null } = {}) {
  const dir = dataDir();
  for (const n of o.install ?? ["qwen3.5-4b"]) fakeInstall(dir, n);
  const db = fakeDb();
  const { shell, asked, notified, held } = fakeShell(o.status, o.network, o.hold, o.failWith);
  // The automatic download of the recommended models is off here unless a test is about it (it would come first).
  if (!o.autoDownload) db.platform.set("local_ai_models", { autoDownload: false });
  const models = new LocalModelsService({ shell, dataDir: dir, query: db.query, env: {}, freeBytes: () => o.free ?? 500e9 });
  const gate = o.gate ?? fakeGate(0.01);
  const manager = new ModelManager({
    models,
    shell,
    query: db.query,
    hf: o.hf ?? fakeHf(),
    deviceId: () => "mac-1",
    notify: async (n) => void notified.push(n),
    gate: gate.gate,
    gated: async () => Object.keys(LOCAL_FEATURES),
    now: o.now,
    // Opened long ago unless a test is about the first minutes (background-gate.ts).
    launchedAt: o.launchedAt ?? 0,
  });
  models.catalog = manager;
  return { dir, db, shell, asked, notified, models, manager, gate, held };
}

const UPDATE_4B = {
  models: { "unsloth/Qwen3.5-4B-GGUF": { sha: REV("c") } },
  trees: { [`unsloth/Qwen3.5-4B-GGUF@${REV("c")}`]: [{ path: "Qwen3.5-4B-Q4_K_M.gguf", size: 2_700_000_000, sha256: SHA("3") }] },
};

describe("model manager: updates, staging, the gate before a switch, rollback", () => {
  it("finds a new version, stages and gates it on this Mac, switches automatically, and rolls back in one click", async () => {
    const t = setup({ hf: fakeHf(UPDATE_4B) });
    await t.manager.load();
    const found = await t.manager.check("admin");
    expect(found.found).toBe(1);
    const key = `qwen3.5-4b@${REV("c")}`;
    expect(t.manager.candidate(key)).toMatchObject({ kind: "update", status: "found" });

    // Download to staging, checksum, then the gate (one tick).
    await t.manager.advance();
    const staged = join(t.dir, "models", "staging", "qwen3.5-4b", SHA("3"), "model.gguf");
    expect(t.asked.find((a) => a.command === "models.install")!.params).toMatchObject({ dest: staged, sha256: SHA("3"), url: `https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/${REV("c")}/Qwen3.5-4B-Q4_K_M.gguf` });
    expect(t.gate.runs).toHaveLength(1);
    expect(t.gate.runs[0]!.features).toContain("outreach_label");
    expect(t.manager.candidate(key)).toMatchObject({ status: "passed" });
    // Not switched until it passed: the catalogue still has the shipped file.
    expect(t.models.entry("qwen3.5-4b")!.files[0]!.sha256).toBe(MODELS.find((m) => m.name === "qwen3.5-4b")!.files[0]!.sha256);

    // Auto-update on (the default): the next step switches.
    await t.manager.advance();
    const live = join(t.dir, "models", "qwen3.5-4b", SHA("3"), "model.gguf");
    expect(existsSync(live) && existsSync(`${live}.sha256`)).toBe(true);
    expect(existsSync(staged)).toBe(false);
    expect(t.models.entry("qwen3.5-4b")!.files[0]).toMatchObject({ sha256: SHA("3"), hf: { revision: REV("c") } });
    expect(t.models.installed(t.models.entry("qwen3.5-4b")!)).toBe(true);
    // Recorded: history, audit log, a notification to Owners and Admins and one on this Mac.
    const snap = t.manager.snapshot();
    expect(snap.history.at(-1)).toMatchObject({ kind: "update", model: "qwen3.5-4b", by: "auto" });
    expect(t.db.audit.at(-1)).toMatchObject({ action: "local_ai.model_switch", target: "qwen3.5-4b" });
    expect(t.db.notifications.at(-1)!.title).toMatch(/Qwen3\.5 4B updated/);
    expect(t.notified.length).toBe(1);
    // The router reads this Mac's results for the new version.
    expect(t.manager.gate(LOCAL_AI_GATE).features.outreach_label!.models["qwen3.5-4b"]!.score).toBeCloseTo(1, 2);
    // The previous version is kept for rollback.
    const old = join(t.dir, modelFilePath(MODELS.find((m) => m.name === "qwen3.5-4b")!, MODELS.find((m) => m.name === "qwen3.5-4b")!.files[0]!));
    expect(existsSync(old)).toBe(true);

    const view = await t.manager.view(true);
    expect(view.models.find((m) => m.name === "qwen3.5-4b")!.rollback).toMatchObject({ to: expect.stringContaining("unsloth/Qwen3.5-4B-GGUF@e87f1764") });

    await t.manager.rollback("qwen3.5-4b", "admin-1");
    expect(t.models.entry("qwen3.5-4b")!.files[0]!.sha256).toBe(MODELS.find((m) => m.name === "qwen3.5-4b")!.files[0]!.sha256);
    expect(existsSync(live)).toBe(false);
    expect(t.manager.candidate(key)).toMatchObject({ status: "failed" });
    expect(t.db.audit.at(-1)).toMatchObject({ action: "local_ai.model_rollback" });
  });

  it("never switches a version that does worse on its gate; the staged files go", async () => {
    const t = setup({ hf: fakeHf(UPDATE_4B), gate: fakeGate(-0.2) });
    await t.manager.load();
    await t.manager.check("auto");
    await t.manager.advance();
    const c = t.manager.candidate(`qwen3.5-4b@${REV("c")}`)!;
    expect(c.status).toBe("failed");
    expect(c.why).toMatch(/Not as good as the current version/);
    expect(existsSync(join(t.dir, "models", "staging", "qwen3.5-4b", SHA("3")))).toBe(false);
    await t.manager.advance();
    expect(t.manager.snapshot().history).toEqual([]);
    await expect(t.manager.switchTo(c.key, "admin")).rejects.toThrow(/hasn't passed/);
  });

  it("waits for an Admin when auto-update is off", async () => {
    const t = setup({ hf: fakeHf(UPDATE_4B) });
    t.db.platform.set("local_ai_models", { autoUpdate: false, autoDownload: false });
    await t.manager.load();
    await t.manager.check("admin");
    await t.manager.advance();
    await t.manager.advance();
    const key = `qwen3.5-4b@${REV("c")}`;
    expect(t.manager.candidate(key)!.status).toBe("passed");
    await t.manager.switchTo(key, "admin-1");
    expect(t.manager.snapshot().history.at(-1)).toMatchObject({ by: "admin-1" });
  });

  it("puts the previous version back on its own after repeated errors, and drops it after 7 clean days", async () => {
    let now = new Date("2026-12-02T10:00:00Z");
    const t = setup({ hf: fakeHf(UPDATE_4B), now: () => now });
    await t.manager.load();
    await t.manager.check("auto");
    await t.manager.advance();
    await t.manager.advance();
    for (let i = 0; i < 3; i++) t.manager.noteError("qwen3.5-4b", "llama.cpp: failed to decode");
    // Memory refusals aren't the model's fault.
    t.manager.noteError("qwen3.5-4b", "Not enough free memory to load the language model");
    await t.manager.housekeeping();
    expect(t.manager.snapshot().history.at(-1)).toMatchObject({ kind: "rollback", by: "auto" });
    expect(t.models.entry("qwen3.5-4b")!.files[0]!.sha256).not.toBe(SHA("3"));

    // A second, clean update: the previous files go after 7 days.
    const t2 = setup({ hf: fakeHf(UPDATE_4B), now: () => now });
    await t2.manager.load();
    await t2.manager.check("auto");
    await t2.manager.advance();
    await t2.manager.advance();
    const m = MODELS.find((x) => x.name === "qwen3.5-4b")!;
    const old = join(t2.dir, modelFilePath(m, m.files[0]!));
    now = new Date("2026-12-08T09:00:00Z");
    await t2.manager.housekeeping();
    expect(existsSync(old)).toBe(true);
    now = new Date("2026-12-09T11:00:00Z");
    await t2.manager.housekeeping();
    expect(existsSync(old)).toBe(false);
    await expect(t2.manager.rollback("qwen3.5-4b", "admin")).rejects.toThrow(/Nothing to roll back/);
  });

  it("takes a bigger new model only where it scores 0.05 better, and only within this Mac's tier", async () => {
    const hf = fakeHf({
      search: { "unsloth/Qwen3": ["unsloth/Qwen3.7-5B-GGUF"] },
      models: { "unsloth/Qwen3.7-5B-GGUF": { sha: REV("7"), siblings: ["Qwen3.7-5B-Q4_K_M.gguf"] } },
      trees: { [`unsloth/Qwen3.7-5B-GGUF@${REV("7")}`]: [{ path: "Qwen3.7-5B-Q4_K_M.gguf", size: 3_200_000_000, sha256: SHA("7") }] },
    });
    // Reply drafts: the 4B scored 0.83 (Balanced's pick). The new 5B (bigger) scores 0.90 there: +0.07, takes over.
    // Ask climbOS: cloud-backed today; the new model passes it, so it goes local. How-to: 0.95 against 1.00, stays.
    const approved = (score: number): Partial<ModelResult> => ({ score, passRate: 1, approved: true, why: "passed", totalMs: 3000, firstTokenMs: 400 });
    const gate = fakeGate(0, { outreach_draft: approved(0.9), advisor_ask: approved(0.92), plan_howto: approved(0.95), outreach_label: approved(1) }, true);
    const t = setup({ hf, gate, install: ["qwen3.5-4b"] });
    await t.manager.load();
    await t.manager.check("auto");
    const key = `qwen3.7-5b@${REV("7")}`;
    expect(t.manager.candidate(key)).toMatchObject({ kind: "new_model", minTier: "16gb", status: "found" });
    await t.manager.advance();
    const c = t.manager.candidate(key)!;
    expect(c.status).toBe("passed");
    expect(c.plan!.map((p) => p.feature).sort()).toEqual(["advisor_ask", "outreach_draft"]);
    await t.manager.advance();
    expect(t.models.entry("qwen3.7-5b")).toMatchObject({ kind: "llm", licence: "Apache-2.0" });
    const g = t.manager.gate(LOCAL_AI_GATE);
    expect(g.features.outreach_draft!.models["qwen3.5-4b"]!.approved).toBe(false);
    expect(g.features.plan_howto!.models["qwen3.7-5b"]!.approved).toBe(false);
    expect(g.features.outreach_label!.models["qwen3.7-5b"]!.approved).toBe(false);
    const view = await t.manager.view(true);
    expect(view.features.find((f) => f.feature === "outreach_draft")!.model).toBe("qwen3.7-5b");
    expect(view.features.find((f) => f.feature === "plan_howto")!.model).toBe("qwen3.5-4b");
    expect(view.features.find((f) => f.feature === "advisor_ask")!.model).toBe("qwen3.7-5b");
    // Rolled back: the 4B is Balanced's pick again.
    await t.manager.rollback("qwen3.7-5b", "admin");
    expect(t.models.entry("qwen3.7-5b")).toBeNull();
    expect(t.manager.gate(LOCAL_AI_GATE).features.outreach_draft!.models["qwen3.5-4b"]!.approved).toBe(true);
  });

  it("stages and gates a model from a family not in use yet, then waits for an Owner or Admin even with auto-update on", async () => {
    const hf = fakeHf({
      search: { "unsloth/SmolLM": ["unsloth/SmolLM3-3B-GGUF"] },
      models: { "unsloth/SmolLM3-3B-GGUF": { sha: REV("5"), siblings: ["SmolLM3-3B-Q4_K_M.gguf"] } },
      trees: { [`unsloth/SmolLM3-3B-GGUF@${REV("5")}`]: [{ path: "SmolLM3-3B-Q4_K_M.gguf", size: 1_915_306_528, sha256: SHA("5") }] },
    });
    // Measured on this Mac (2026-12-02): the brief 0.95 against the 2B's 0.82, labels 1.00 as the 4B.
    const ok = (score: number): Partial<ModelResult> => ({ score, passRate: 1, approved: true, why: "passed", totalMs: 2800, firstTokenMs: 300 });
    const t = setup({ hf, gate: fakeGate(0, { strategist_brief: ok(0.95), outreach_label: ok(1) }, true) });
    await t.manager.load();
    await t.manager.check("auto");
    const key = `smollm3-3b@${REV("5")}`;
    await t.manager.advance();
    expect(t.manager.candidate(key)).toMatchObject({ status: "passed", needsApproval: true, why: expect.stringMatching(/^Ready to switch: .*SmolLM is a new family on this Mac, so an Owner or Admin decides/) });
    expect(t.db.notifications.at(-1)!.title).toBe("SmolLM3 3B is ready to switch");
    // Auto-update is on, but nothing switches on its own.
    await t.manager.advance();
    await t.manager.tick();
    expect(t.models.entry("smollm3-3b")).toBeNull();
    expect(t.manager.snapshot().history).toEqual([]);
    const v = await t.manager.view(true);
    expect(v.candidates.find((c) => c.key === key)).toMatchObject({ status: "passed", needsApproval: true });
    // An Admin's click switches it.
    await t.manager.switchTo(key, "admin-1");
    expect(t.models.entry("smollm3-3b")).toMatchObject({ kind: "llm" });
    expect(t.manager.snapshot().history.at(-1)).toMatchObject({ kind: "new_model", by: "admin-1" });
  });

  it("holds what this Mac can't use and never downloads a file without a recorded checksum", async () => {
    const hf = fakeHf({
      ...UPDATE_4B,
      search: { "unsloth/Qwen3": ["unsloth/Qwen3.8-27B-GGUF", "unsloth/Qwen3.7-3B-GGUF"] },
      models: { ...UPDATE_4B.models, "unsloth/Qwen3.8-27B-GGUF": { sha: REV("8"), siblings: ["Qwen3.8-27B-Q4_K_M.gguf"] }, "unsloth/Qwen3.7-3B-GGUF": { sha: REV("9"), siblings: ["Qwen3.7-3B-Q4_K_M.gguf"] } },
      trees: {
        ...UPDATE_4B.trees,
        [`unsloth/Qwen3.8-27B-GGUF@${REV("8")}`]: [{ path: "Qwen3.8-27B-Q4_K_M.gguf", size: 16_500_000_000, sha256: SHA("8") }],
        [`unsloth/Qwen3.7-3B-GGUF@${REV("9")}`]: [{ path: "Qwen3.7-3B-Q4_K_M.gguf", size: 2_100_000_000, sha256: null }],
      },
    });
    const t = setup({ hf, status: { tier: "16gb" } });
    await t.manager.load();
    await t.manager.check("auto");
    expect(t.manager.candidate(`qwen3.8-27b@${REV("8")}`)).toMatchObject({ status: "held", why: expect.stringMatching(/Needs a Mac with 32 GB/) });
    expect(t.manager.candidate(`qwen3.7-3b@${REV("9")}`)).toMatchObject({ status: "held", why: expect.stringMatching(/no SHA-256/) });
    // A candidate whose pin lost its checksum is refused before any download.
    const c = t.manager.candidate(`qwen3.5-4b@${REV("c")}`)!;
    c.pin.files[0]!.sha256 = "";
    await t.manager.stage(c);
    expect(c).toMatchObject({ status: "failed", why: expect.stringMatching(/no SHA-256/) });
    expect(t.asked.some((a) => a.command === "models.install")).toBe(false);
  });

  it("refuses staging that would leave less than 10 GB free, and pauses background downloads on battery or a metered network", async () => {
    const disk = setup({ hf: fakeHf(UPDATE_4B), free: 12e9 });
    await disk.manager.load();
    await disk.manager.check("auto");
    await disk.manager.advance();
    expect(disk.manager.candidate(`qwen3.5-4b@${REV("c")}`)).toMatchObject({ status: "found", why: expect.stringMatching(/keeps at least 10\.0 GB free/) });

    const battery = setup({ hf: fakeHf(UPDATE_4B), status: { onBattery: true, batteryPercent: 80 } });
    await battery.manager.load();
    await battery.manager.check("auto");
    await battery.manager.advance();
    expect(battery.manager.candidate(`qwen3.5-4b@${REV("c")}`)).toMatchObject({ status: "found", why: expect.stringMatching(/Waits for power/) });
    expect(battery.asked.some((a) => a.command === "models.install")).toBe(false);

    const metered = setup({ hf: fakeHf(UPDATE_4B), network: { expensive: true } });
    await metered.manager.load();
    await metered.manager.check("auto");
    await metered.manager.advance();
    expect(metered.manager.candidate(`qwen3.5-4b@${REV("c")}`)!.why).toMatch(/isn't metered/);
    // Off in the team's policy: it goes ahead.
    metered.db.platform.set("local_ai_models", { pauseOnMetered: false, autoDownload: false });
    metered.models.forgetPolicy();
    await metered.manager.advance();
    expect(metered.manager.candidate(`qwen3.5-4b@${REV("c")}`)!.status).toBe("passed");
  });

  it("pauses its staging download at once for a model someone asked for, then resumes it into the same file when the line is empty", async () => {
    let stagingTries = 0;
    const t = setup({ hf: fakeHf(UPDATE_4B), hold: (dest) => (dest.includes("/staging/") ? ++stagingTries === 1 : dest.includes("parakeet")) });
    await t.manager.load();
    t.manager.start();
    const key = `qwen3.5-4b@${REV("c")}`;
    const staged = join(t.dir, "models", "staging", "qwen3.5-4b", SHA("3"), "model.gguf");
    const until = async (ok: () => boolean, ms = 6_000) => {
      for (const at = Date.now(); !ok() && Date.now() - at < ms; ) await new Promise((r) => setTimeout(r, 10));
      expect(ok()).toBe(true);
    };
    await until(() => t.held.has(staged));
    expect(t.manager.candidate(key)).toMatchObject({ status: "downloading" });

    // Someone presses the mic: the voice model goes first, staging stops at once (its partial file stays).
    const speech = MODELS.find((m) => m.name === "parakeet-tdt-v3")!;
    const r = await modelsApi(t.models, "POST", "/__climbos/models/voice/install", {}, { canManage: async () => false });
    expect(r.status).toBe(202);
    await until(() => t.manager.candidate(key)!.status === "found");
    expect(t.manager.candidate(key)!.why).toBe(`Paused for ${speech.label}, which someone asked for; it resumes where it stopped after that`);
    expect(t.asked.find((a) => a.command === "models.cancel")!.params.dest).toBe(staged);
    await until(() => [...t.held.keys()].some((d) => d.includes("parakeet")));
    // Admin › Local AI models: the person's download, and the paused one with whom it waits for.
    const view = (await modelsApi(t.models, "GET", "/__climbos/models", undefined, { canManage: async () => true, manager: t.manager })).body as { downloads: { name: string; state: string; pausedFor: string | null }[] };
    expect(view.downloads.map((d) => [d.name, d.state, d.pausedFor])).toEqual([
      ["parakeet-tdt-v3", "running", null],
      ["qwen3.5-4b", "paused", speech.label],
    ]);
    // A tick while the person's download runs doesn't start background work.
    await t.manager.advance();
    expect(t.asked.filter((a) => a.command === "models.install" && a.params.dest === staged)).toHaveLength(1);

    // The voice model's four files arrive; then the manager resumes staging (same file, so the shell resumes it) and gates it.
    for (let i = 0; i < 4; i++) {
      await until(() => t.held.size > 0);
      const [dest, h] = [...t.held.entries()][0]!;
      t.held.delete(dest);
      h.finish();
    }
    await until(() => t.manager.candidate(key)!.status === "passed");
    const installs = t.asked.filter((a) => a.command === "models.install").map((a) => String(a.params.dest));
    expect(installs[0]).toBe(staged);
    expect(installs.slice(1, 5).every((d) => d.includes("parakeet-tdt-v3"))).toBe(true);
    expect(installs[5]).toBe(staged);
    expect(t.models.downloads()).toEqual([]);
    await t.manager.stop();
  }, 15_000);

  it("downloads this Mac's recommended models by themselves in the background, smallest first, before update candidates, and only on power", async () => {
    const t = setup({ autoDownload: true, install: [] });
    await t.manager.load();
    const v0 = await t.manager.view(true);
    // A 24 GB Mac in Balanced: e5, GLiNER, the tier's enrichment Qwen and each feature's pick; voice only once used.
    const rec = v0.recommended;
    expect(rec.models).toEqual(expect.arrayContaining(["e5-small", "gliner-multi", "qwen3-4b", "qwen3.5-2b", "qwen3.5-4b", "qwen3.5-9b", "qwen3-1.7b"]));
    expect(rec.models).not.toContain("parakeet-tdt-v3");
    expect(rec.missing.length).toBe(rec.models.length);
    expect(rec.ready).toBe(0);
    expect(rec.features).toBeGreaterThan(5);
    expect(v0.models.find((m) => m.name === "qwen3.6-35b-a3b")).toMatchObject({ group: "too_big", powers: expect.stringMatching(/^Needs a Mac with 32 GB/) });
    expect(v0.models.find((m) => m.name === "qwen3.5-2b")!.powers).toMatch(/^For .*first lines/);
    expect(v0.models.find((m) => m.name === "e5-small")!.powers).toBe("Search by meaning, similar companies, titles and industries.");
    expect(v0.models.find((m) => m.name === "parakeet-tdt-v3")).toMatchObject({ group: "optional" });

    // On battery: nothing downloads, and the page says why.
    const s = t.models as unknown as { status: { at: number; value: unknown } };
    s.status = { at: Date.now(), value: { tier: "24gb", totalMemory: 24 << 30, memoryPressure: "normal", onBattery: true, batteryPercent: 90, loaded: [] } };
    await t.manager.advance();
    expect(t.asked.some((a) => a.command === "models.install")).toBe(false);
    expect((await t.manager.view(true)).recommended.auto.why).toMatch(/Waits for power/);

    // On power: one model per step, the small enrichment models first, through the queue as background work.
    s.status = { at: 0, value: null };
    await t.manager.advance();
    await t.manager.advance();
    const installs = t.asked.filter((a) => a.command === "models.install").map((a) => String(a.params.dest));
    expect(installs[0]).toContain("/models/e5-small/");
    expect(installs.some((d) => d.includes("/models/gliner-multi/"))).toBe(true);
    expect(installs.every((d) => !d.includes("/staging/"))).toBe(true);
    expect(t.models.installed(t.models.entry("e5-small")!)).toBe(true);
  });

  it("never downloads by itself in the first 10 minutes after launch, or while someone uses the Mac (1.2.03: the shell at 495 MB at idle)", async () => {
    let now = new Date("2026-12-03T09:00:00Z");
    const t = setup({ autoDownload: true, install: [], launchedAt: now.getTime(), now: () => now });
    await t.manager.load();
    await t.manager.advance();
    expect(t.asked.some((a) => a.command === "models.install")).toBe(false);
    expect((await t.manager.view(true)).recommended.auto.why).toMatch(/after climbOS opens/);
    // Ten minutes on, but someone typed a minute ago: still waits.
    now = new Date(now.getTime() + 10 * 60_000);
    idle.ms = 60_000;
    try {
      await t.manager.advance();
      expect(t.asked.some((a) => a.command === "models.install")).toBe(false);
      expect((await t.manager.view(true)).recommended.auto.why).toMatch(/idle for 5 minutes/);
      // Idle for 5 minutes and plugged in: the first one starts.
      idle.ms = 5 * 60_000;
      await t.manager.advance();
      expect(t.asked.some((a) => a.command === "models.install")).toBe(true);
    } finally {
      idle.ms = 3_600_000;
    }
  });

  it("\"Download recommended\" queues every missing recommended model as someone's request, ahead of background work", async () => {
    const t = setup({ install: ["e5-small", "gliner-multi"], hold: () => true });
    await t.manager.load();
    const before = (await t.manager.view(true)).recommended;
    expect(before.missing).not.toContain("e5-small");
    const r = await modelsApi(t.models, "POST", "/__climbos/models/install-recommended", {}, { canManage: async () => true, manager: t.manager });
    expect(r.status).toBe(202);
    const body = r.body as { queued: string[]; queuedBytes: number; downloads: { name: string; state: string; priority: string; position: number | null }[] };
    expect(body.queued.length).toBe(before.missing.length);
    expect(body.queuedBytes).toBe(before.missingBytes);
    expect(body.downloads.every((d) => d.priority === "person")).toBe(true);
    expect(body.downloads.map((d) => d.position)).toEqual([null, ...body.downloads.slice(1).map((_, i) => i + 1)]);
    // Members can't; a queued model reads as downloading with its place.
    expect((await modelsApi(t.models, "POST", "/__climbos/models/install-recommended", {}, { canManage: async () => false, manager: t.manager })).status).toBe(403);
    const v = await t.manager.view(true);
    const second = v.models.find((m) => m.name === body.downloads[1]!.name)!;
    expect(second).toMatchObject({ status: "downloading", statusWhy: expect.stringMatching(/^Waiting to download: 1st in line/) });
    expect(v.recommended.missing).toEqual([]);
    for (const n of body.downloads.map((d) => d.name)) await t.models.cancel(n);
  });

  it("removes a model only when it isn't answering, remembers who removed it, and nothing brings it back on its own", async () => {
    const t = setup({ autoDownload: true, install: ["e5-small", "gliner-multi", "qwen3.5-4b"], hf: fakeHf(UPDATE_4B) });
    await t.manager.load();
    const api = (path: string, body: object = {}) => modelsApi(t.models, "POST", `/__climbos/models/${path}`, body, { canManage: async () => true, manager: t.manager, actorName: () => "Ana" });
    // Answering now: refused with the reason.
    const inFlight = (t.models as unknown as { inFlight: Map<string, number> }).inFlight;
    inFlight.set("e5-small", 1);
    expect(await api("remove", { name: "e5-small" })).toMatchObject({ status: 400, body: { message: "Multilingual E5 small is answering right now; remove it when it's done." } });
    inFlight.delete("e5-small");
    const r = await api("remove", { name: "e5-small" });
    expect(r.status).toBe(200);
    const card = (r.body as { manager: { models: { name: string; removed: unknown; status: string }[] } }).manager.models.find((m) => m.name === "e5-small")!;
    expect(card).toMatchObject({ status: "not_downloaded", removed: { by: "Ana" } });
    // The automatic download of recommended models skips it; updates of a removed model aren't staged either.
    await api("remove", { name: "qwen3.5-4b" });
    for (let i = 0; i < 4; i++) await t.manager.advance();
    expect(t.asked.some((a) => a.command === "models.install" && String(a.params.dest).includes("/e5-small/"))).toBe(false);
    await t.manager.check("auto");
    expect(t.manager.candidate(`qwen3.5-4b@${REV("c")}`)).toMatchObject({ status: "held", why: expect.stringMatching(/^Removed on this Mac by Ana/) });
    // Someone downloads it again: remembered no more, and it downloads.
    expect((await api("install", { name: "e5-small" })).status).toBe(202);
    for (let i = 0; i < 50 && t.models.downloadBusy(); i++) await new Promise((res) => setTimeout(res, 10));
    expect(t.models.installed(t.models.entry("e5-small")!)).toBe(true);
    expect((await t.manager.view(true)).models.find((m) => m.name === "e5-small")!.removed).toBeNull();
  });

  it("lists unfinished downloads and leftovers with their sizes so the disk adds up, and Clean up removes them", async () => {
    const t = setup({ install: ["qwen3.5-4b"] });
    await t.manager.load();
    const root = join(t.dir, "models");
    const e5 = MODELS.find((m) => m.name === "e5-small")!;
    placeFile(`${join(t.dir, modelFilePath(e5, e5.files[0]!))}.part`, 1_000_000, null);
    placeFile(join(root, "staging", "gemma-4-12b", SHA("9"), "model.gguf.part"), 2_000_000, null);
    placeFile(join(root, "staging", "smollm3-3b", SHA("8"), "model.gguf"), 500_000, null);
    placeFile(join(root, "junk.bin"), 300_000, null);
    placeFile(join(root, "qwen3.5-4b", SHA("7"), "model.gguf"), 400_000, null);
    const v = await t.manager.view(true);
    const st = v.storage;
    expect(st.models).toBe(1);
    expect(st.unfinished.map((u) => [u.label, u.why, u.bytes]).sort()).toEqual(
      [
        ["Multilingual E5 small", "Unfinished download", 1_000_000],
        ["Gemma 4 12b", "Unfinished trial download", 2_000_000],
        ["Smollm3 3b", "Leftover trial file", 500_000],
        ["Junk.bin", "Not a model climbOS knows", 300_000],
        ["Qwen3.5 4B", "Old version no longer used", 400_000],
      ].sort(),
    );
    expect(st.unfinishedBytes).toBe(4_200_000);
    // The parts add up to the whole folder.
    expect(st.modelsBytes + st.trialsBytes + st.previousBytes + st.unfinishedBytes).toBe(v.disk.modelsBytes);
    const r = await modelsApi(t.models, "POST", "/__climbos/models/cleanup", {}, { canManage: async () => true, manager: t.manager });
    expect(r).toMatchObject({ status: 200, body: { freed: 4_200_000, cleaned: 5 } });
    const after = (r.body as { manager: { storage: { unfinished: unknown[]; modelsBytes: number } } }).manager.storage;
    expect(after.unfinished).toEqual([]);
    expect(t.models.installed(t.models.entry("qwen3.5-4b")!)).toBe(true);
    expect(existsSync(join(root, "junk.bin"))).toBe(false);
  });

  it("Remove unused takes every model no feature uses in the current mode, and remembers each", async () => {
    const t = setup({ install: ["qwen3.5-4b", "qwen3.6-35b-a3b"] });
    await t.manager.load();
    const v = await t.manager.view(true);
    expect(v.unused.names).toEqual(["qwen3.6-35b-a3b"]);
    const r = await modelsApi(t.models, "POST", "/__climbos/models/remove-unused", {}, { canManage: async () => true, manager: t.manager, actorName: () => "Ana" });
    expect(r).toMatchObject({ status: 200, body: { removedModels: ["Qwen3.6 35B-A3B"], refused: [] } });
    expect(t.models.present(t.models.entry("qwen3.6-35b-a3b")!)).toBe(false);
    expect(t.models.installed(t.models.entry("qwen3.5-4b")!)).toBe(true);
    expect((await t.manager.view(true)).models.find((m) => m.name === "qwen3.6-35b-a3b")!.removed).toMatchObject({ by: "Ana" });
    // Members can't.
    expect((await modelsApi(t.models, "POST", "/__climbos/models/remove-unused", {}, { canManage: async () => false, manager: t.manager })).status).toBe(403);
  });

  it("tries one trial at a time, smallest first; a dropped download is tried again, then waits with Retry and Remove in plain words", async () => {
    const q2 = MODELS.find((m) => m.name === "qwen3.5-2b")!.files[0]!;
    const hf = fakeHf({
      models: { ...UPDATE_4B.models, [q2.hf.repo]: { sha: REV("d") } },
      trees: { ...UPDATE_4B.trees, [`${q2.hf.repo}@${REV("d")}`]: [{ path: q2.hf.file, size: 1_200_000_000, sha256: SHA("4") }] },
    });
    let drops = 3;
    const t = setup({ hf, install: ["qwen3.5-4b", "qwen3.5-2b"], failWith: (dest) => (dest.includes(SHA("4")) && drops-- > 0 ? "The model download broke off: connection reset by peer" : null) });
    await t.manager.load();
    await t.manager.check("auto");
    const small = `qwen3.5-2b@${REV("d")}`;
    await t.manager.advance();
    const staged = t.asked.filter((a) => a.command === "models.install").map((a) => String(a.params.dest));
    expect(staged[0]).toContain(SHA("4"));
    expect(t.manager.candidate(small)).toMatchObject({ status: "found", retries: 1, why: "Download stopped: the connection dropped. It tries again on its own" });
    await t.manager.advance();
    await t.manager.advance();
    expect(t.manager.candidate(small)).toMatchObject({ status: "stopped", why: "Download stopped: the connection dropped" });
    // The bigger trial was never started while the smaller one was under way.
    expect(t.asked.filter((a) => a.command === "models.install").every((a) => String(a.params.dest).includes(SHA("4")))).toBe(true);
    // Retry: someone's request now, and it goes through.
    const r = await modelsApi(t.models, "POST", "/__climbos/models/retry-candidate", { key: small }, { canManage: async () => true, manager: t.manager });
    expect(r.status).toBe(202);
    for (let i = 0; i < 50 && t.manager.candidate(small)!.status === "stopped"; i++) await new Promise((res) => setTimeout(res, 10));
    expect(["checking", "gating", "passed"]).toContain(t.manager.candidate(small)!.status);
    // Remove a trial: its staged files go and a new family model isn't tried again.
    const removed = await modelsApi(t.models, "POST", "/__climbos/models/remove-candidate", { key: `qwen3.5-4b@${REV("c")}` }, { canManage: async () => true, manager: t.manager, actorName: () => "Ana" });
    expect(removed.status).toBe(200);
    expect(t.manager.candidate(`qwen3.5-4b@${REV("c")}`)).toMatchObject({ status: "held", why: "Removed by Ana; a newer version is still tried" });
  });

  it("shows the assistant's voice model in the catalogue, held from updates, and checks an older download before voice uses it", async () => {
    const t = setup({ install: [] });
    const m = MODELS.find((x) => x.name === "parakeet-tdt-v3")!;
    for (const f of m.files) placeFile(join(t.dir, modelFilePath(m, f)), f.size, null);
    expect(t.models.speechStatus().installed).toBe(false);
    await t.manager.adopt();
    expect(t.models.speechStatus().installed).toBe(true);
    const row = (await t.manager.view(true)).models.find((x) => x.name === "parakeet-tdt-v3")!;
    expect(row).toMatchObject({ role: "speech", status: "ready", forThisMac: true });
    expect(row.uses.map((u) => u.feature)).toEqual(["assistant_voice"]);
    // A newer commit of its repository is listed and held: no quality check runs on a Mac for voice.
    const repo = m.files[0]!.hf.repo;
    const hf = fakeHf({ models: { [repo]: { sha: REV("6") } }, trees: { [`${repo}@${REV("6")}`]: m.files.map((f) => ({ path: f.hf.file, size: f.size, sha256: SHA("6") })) } });
    const t2 = setup({ install: ["parakeet-tdt-v3"], hf });
    await t2.manager.load();
    await t2.manager.check("auto");
    expect(t2.manager.candidate(`parakeet-tdt-v3@${REV("6")}`)).toMatchObject({ status: "held", why: expect.stringMatching(/No quality check runs on a Mac for voice/) });
  });

  it("checks files downloaded before checksums were recorded, once, before they are used", async () => {
    const t = setup({ install: [] });
    const m = MODELS.find((x) => x.name === "e5-small")!;
    for (const f of m.files) placeFile(join(t.dir, modelFilePath(m, f)), f.size, null);
    expect(t.models.installed(m)).toBe(false);
    await t.manager.adopt();
    expect(t.asked.filter((a) => a.command === "models.verify")).toHaveLength(2);
    expect(t.models.installed(m)).toBe(true);
  });
});

describe("model manager: roles, overrides and the team", () => {
  it("lets Members look, Owners and Admins act; an override bigger than Balanced's pick comes with a warning", async () => {
    const t = setup({ install: ["qwen3.5-4b", "qwen3.5-9b"] });
    await t.manager.load();
    const member = await modelsApi(t.models, "GET", "/__climbos/models", null, { canManage: async () => false, manager: t.manager });
    expect(member.status).toBe(200);
    expect((member.body as { manager: { team: unknown } }).manager.team).toBeNull();
    for (const [path, body] of [
      ["/__climbos/models/check", {}],
      ["/__climbos/models/override", { feature: "outreach_label", model: "qwen3.5-9b" }],
      ["/__climbos/models/policy", { autoUpdate: false }],
      ["/__climbos/models/rollback", { name: "qwen3.5-4b" }],
      ["/__climbos/models/gate", { name: "qwen3.5-4b" }],
    ] as const) {
      expect((await modelsApi(t.models, "POST", path, body, { canManage: async () => false, manager: t.manager })).status).toBe(403);
    }
    const admin = { canManage: async () => true, manager: t.manager, actor: () => "admin-1" };
    // Reply labels: Balanced runs the 4B; both the 4B and the 9B passed.
    const r = await modelsApi(t.models, "POST", "/__climbos/models/override", { feature: "outreach_label", model: "qwen3.5-9b" }, admin);
    expect(r.status).toBe(200);
    expect((r.body as { warning: string }).warning).toMatch(/bigger than Balanced's qwen3\.5-4b/);
    expect(t.db.platform.get("local_ai_models")).toMatchObject({ overrides: { outreach_label: "qwen3.5-9b" } });
    const view = (r.body as { manager: { features: { feature: string; model: string; override: string }[] } }).manager;
    expect(view.features.find((f) => f.feature === "outreach_label")).toMatchObject({ model: "qwen3.5-9b", override: "qwen3.5-9b" });
    // Not a model that passed: refused.
    const bad = await modelsApi(t.models, "POST", "/__climbos/models/override", { feature: "plan_explain", model: "qwen3.5-2b" }, admin);
    expect(bad.status).toBe(400);
    // Back to the mode's choice.
    await modelsApi(t.models, "POST", "/__climbos/models/override", { feature: "outreach_label", model: null }, admin);
    expect(t.db.platform.get("local_ai_models")).toMatchObject({ overrides: {} });
    // Policy autosaves and is audited.
    await modelsApi(t.models, "POST", "/__climbos/models/policy", { autoUpdate: false }, admin);
    expect(t.db.platform.get("local_ai_models")).toMatchObject({ autoUpdate: false });
    expect(t.db.audit.some((a) => a.action === "local_ai.model_policy")).toBe(true);
  });

  it("reports this Mac's models to the team, and Admins see every Mac", async () => {
    const t = setup({ install: ["qwen3.5-4b", "e5-small"] });
    await t.manager.load();
    await t.manager.publishReport();
    const report = t.db.reports.get("mac-1") as { tier: string; models: { name: string; status: string }[]; features: Record<string, string | null> };
    expect(report.tier).toBe("24gb");
    expect(report.models.map((m) => m.name).sort()).toEqual(["e5-small", "qwen3.5-4b"]);
    expect(report.features.plan_howto).toBe("qwen3.5-4b");
    expect(report.features.advisor_ask).toBeNull();
    const view = await t.manager.view(true);
    expect(view.team).toEqual([expect.objectContaining({ deviceId: "mac-1", thisMac: true, name: "Studio Mac" })]);
  });

  it("refuses Remove while a model is being checked", async () => {
    const t = setup();
    await t.manager.load();
    t.manager.work = { kind: "gate", name: "qwen3.5-4b", label: "Qwen3.5 4B", done: 1, total: 10, startedAt: Date.now(), what: "Quality check for Qwen3.5 4B", slow: null };
    await expect(t.manager.remove("qwen3.5-4b")).rejects.toThrow(/busy/);
  });
});

describe("model features outside the router follow the balanced choice and are logged", () => {
  it("company profiles use Qwen3 1.7B on a 24 GB Mac (the smallest that passed), each call logged; job needs run no Qwen", async () => {
    const t = setup({ install: ["e5-small", "qwen3-1.7b", "qwen3-4b"] });
    t.db.platform.set("local_models", { profile_qwen: true, needs_qwen: true });
    const p = await t.models.profileModels();
    expect(p!.steps.qwen).toBe(true);
    expect(p!.models.versions.llm).toBe("qwen3-1.7b");
    await p!.models.generateJson("prompt", { type: "object" });
    const gen = t.asked.find((a) => a.command === "models.generate_json")!;
    expect(String(gen.params.gguf)).toContain("/models/qwen3-1.7b/");
    expect(t.db.events.at(-1)).toMatchObject({ kind: "local", feature: "company_profile", model: "qwen3-1.7b", outcome: "succeeded" });
    // Higher quality: the 4B (+0.16).
    t.db.platform.set("local_ai", { mode: "quality" });
    expect((await t.models.profileModels())!.models.versions.llm).toBe("qwen3-4b");
    // Job needs: no model passed its gate, so Qwen doesn't run and the reason is logged once.
    const n = await t.models.needsModels();
    expect(n?.steps.qwen ?? false).toBe(false);
    await t.models.needsModels();
    expect(t.db.events.filter((e) => e.feature === "job_needs")).toEqual([expect.objectContaining({ kind: "fallback", reason: "not_approved" })]);
  });

  it("business profile suggestions take the router's choice for profile_suggest: none passed its gate, so no Qwen runs and the reason is logged", async () => {
    const t = setup({ install: ["e5-small", "qwen3-1.7b", "qwen3.5-4b"] });
    const json = await t.models.businessProfileModels().json!("prompt", { type: "object" });
    expect(json).toBeNull();
    expect(t.asked.some((a) => a.command === "models.generate_json")).toBe(false);
    expect(t.db.events).toEqual([expect.objectContaining({ kind: "fallback", feature: "profile_suggest", reason: "not_approved" })]);
    // An Admin can't force it onto a model that failed its gate.
    await expect(t.manager.setOverride("profile_suggest", "qwen3.5-4b", "admin")).rejects.toThrow(/didn't pass/);
  });

  it("keeps the battery and memory pauses", async () => {
    const t = setup({ install: ["e5-small", "qwen3-1.7b"], status: { onBattery: true, batteryPercent: 15 } });
    t.db.platform.set("local_models", { profile_qwen: true });
    expect(await t.models.profileModels()).toBeNull();
    const route = await t.models.llmFor("company_profile");
    expect(route.route).toMatchObject({ route: "cloud", reason: "paused" });
  });

  it("the Directory clean-up gets no Qwen until a model passes its gate", async () => {
    const t = setup({ install: ["e5-small", "gliner-multi", "qwen3-4b"] });
    const c = await t.models.cleanModels();
    expect(c!.has).toMatchObject({ embed: true, entities: true, llm: false });
    expect(c!.versions.llm).toBeNull();
    expect(c!.versions.embed).toMatch(/^e5-small@/);
  });

  it("watches the curated families", () => {
    expect(MODEL_FAMILIES.map((f) => f.family)).toEqual(["Qwen", "Gemma", "Phi", "Llama", "SmolLM", "e5", "bge", "GLiNER", "Parakeet"]);
  });
});

describe("model manager beside the Rust one (native PostgreSQL)", () => {
  it("only reads the catalogue the Rust manager saves and sends it notes of use and errors: never saves, downloads, checks or switches", async () => {
    const { db, shell, asked, models } = setup();
    db.local.set("model_manager", JSON.stringify({ version: 1, removed: { "qwen3.5-4b": { by: "Ann", at: "2026-12-01T00:00:00.000Z" } } }));
    const reader = new ModelManager({ models, shell, query: db.query, hf: fakeHf(), deviceId: () => "mac-1", readOnly: true, launchedAt: 0 });
    await reader.load();
    expect(reader.snapshot().removed["qwen3.5-4b"]?.by).toBe("Ann");
    const before = asked.length;
    reader.noteUsed("qwen3.5-4b");
    reader.noteError("qwen3.5-4b", "bad answer");
    await reader.save();
    reader.start();
    await reader.stop();
    expect(JSON.parse(db.local.get("model_manager")!).lastUsed).toBeUndefined();
    expect(asked.slice(before)).toEqual([
      { command: "models.note", params: { name: "qwen3.5-4b" } },
      { command: "models.note", params: { name: "qwen3.5-4b", error: "bad answer" } },
    ]);
  });
});
