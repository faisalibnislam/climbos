import { describe, expect, it } from "vitest";
import type { GateResults, ModelResult } from "../local/approvals";
import { routeAi } from "../local/route";
import { autoRollbackDue, checkOverride, diskAllows, mergeGate, planSwitch, retentionOver } from "./decide";
import { nameOf, paramsOf, tierFor } from "./families";
import { HfClient, type HfFetch } from "./hf";
import { MODEL_JOB_GATE } from "./model-features";
import { emptyState, parsePolicy, parseState, type Pin, type Rollback } from "./types";
import { checkForUpdates } from "./updates";

const SHA = (c: string) => c.repeat(64).slice(0, 64);
const REV = (c: string) => c.repeat(40).slice(0, 40);

/** A fake Hugging Face: model info, folder listings and searches from a table. */
function fakeHf(table: { models?: Record<string, { sha: string; licence?: string; siblings?: string[]; gated?: boolean }>; trees?: Record<string, { path: string; size: number; sha256?: string | null }[]>; search?: Record<string, string[]> }) {
  const asked: string[] = [];
  const fetch: HfFetch = async (url) => {
    asked.push(url);
    const path = new URL(url).pathname;
    const json = (v: unknown, status = 200) => ({ ok: status < 400, status, json: async () => v });
    if (path === "/api/models") {
      const q = new URL(url).searchParams;
      return json((table.search?.[`${q.get("author")}/${q.get("search")}`] ?? []).map((id, i) => ({ id, createdAt: `2026-11-${String(20 - i).padStart(2, "0")}T00:00:00Z` })));
    }
    const tree = path.match(/^\/api\/models\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})\/?(.*)$/);
    if (tree) {
      const files = table.trees?.[`${tree[1]}@${tree[2]}`];
      if (!files) return json({ error: "not found" }, 404);
      return json(files.filter((f) => (tree[3] ? f.path.startsWith(`${tree[3]}/`) : !f.path.includes("/"))).map((f) => ({ type: "file", path: f.path, size: f.size, ...(f.sha256 ? { lfs: { oid: f.sha256, size: f.size } } : {}) })));
    }
    const model = path.match(/^\/api\/models\/([^/]+\/[^/]+)$/);
    if (model && table.models?.[model[1]!]) {
      const m = table.models[model[1]!]!;
      return json({ sha: m.sha, tags: [`license:${m.licence ?? "apache-2.0"}`], siblings: (m.siblings ?? []).map((rfilename) => ({ rfilename })), gated: m.gated ?? false });
    }
    return json({ error: "not found" }, 404);
  };
  return { hf: new HfClient(fetch), asked };
}

const pin = (name: string, repo: string, rev: string, file: string, sha256: string, size: number, path = "model.gguf"): Pin => ({ name, revision: rev, origin: "manifest", recordedAt: "", files: [{ path, sha256, size, hf: { repo, revision: rev, file } }] });

const result = (o: Partial<ModelResult> & { score: number; bytes: number }): ModelResult => ({
  tier: "16gb",
  params: 4,
  activeParams: 4,
  examples: 5,
  passRate: 1,
  firstTokenMs: 300,
  totalMs: 2000,
  tokensPerSecond: 40,
  memoryMb: 3000,
  approved: true,
  why: "passed",
  ...o,
});

const gate = (features: GateResults["features"]): GateResults => ({ generatedAt: "2026-12-01", machine: "test", bar: { passRate: 0.9, score: 0.8, meaningfulGain: 0.05 }, features });

describe("update check against Hugging Face (mocked)", () => {
  const qwen4 = pin("qwen3.5-4b", "unsloth/Qwen3.5-4B-GGUF", REV("a"), "Qwen3.5-4B-Q4_K_M.gguf", SHA("1"), 2_740_937_888);
  const e5 = pin("e5-small", "intfloat/multilingual-e5-small", REV("b"), "onnx/model_qint8_avx512_vnni.onnx", SHA("2"), 118_346_824, "model.onnx");
  const models = [
    { name: "qwen3.5-4b", label: "Qwen3.5 4B", kind: "llm" as const, licence: "Apache-2.0", params: 4, activeParams: 4, minTier: "16gb" as const, pin: qwen4 },
    { name: "e5-small", label: "Multilingual E5 small", kind: "embed" as const, licence: "MIT", params: 0.1, activeParams: 0.1, minTier: "8gb" as const, pin: e5 },
  ];

  it("finds a newer commit that changes the model file, pinned with its SHA-256 and size", async () => {
    const { hf } = fakeHf({
      models: { "unsloth/Qwen3.5-4B-GGUF": { sha: REV("c") }, "intfloat/multilingual-e5-small": { sha: REV("d"), licence: "mit" } },
      trees: {
        [`unsloth/Qwen3.5-4B-GGUF@${REV("c")}`]: [{ path: "Qwen3.5-4B-Q4_K_M.gguf", size: 2_700_000_000, sha256: SHA("3") }],
        [`intfloat/multilingual-e5-small@${REV("d")}`]: [{ path: "onnx/model_qint8_avx512_vnni.onnx", size: 118_346_824, sha256: SHA("2") }],
      },
    });
    const r = await checkForUpdates({ hf, models, known: {}, families: [] });
    expect(r.errors).toEqual([]);
    expect(r.unchanged).toEqual(["e5-small"]);
    expect(r.candidates).toHaveLength(1);
    const c = r.candidates[0]!;
    expect(c).toMatchObject({ kind: "update", name: "qwen3.5-4b", status: "found", bytes: 2_700_000_000, key: `qwen3.5-4b@${REV("c")}` });
    expect(c.pin.files[0]).toEqual({ path: "model.gguf", sha256: SHA("3"), size: 2_700_000_000, hf: { repo: "unsloth/Qwen3.5-4B-GGUF", revision: REV("c"), file: "Qwen3.5-4B-Q4_K_M.gguf" } });
  });

  it("holds an update without a published checksum, and an embedding update it can't gate", async () => {
    const { hf } = fakeHf({
      models: { "unsloth/Qwen3.5-4B-GGUF": { sha: REV("c") }, "intfloat/multilingual-e5-small": { sha: REV("d") } },
      trees: {
        [`unsloth/Qwen3.5-4B-GGUF@${REV("c")}`]: [{ path: "Qwen3.5-4B-Q4_K_M.gguf", size: 2_700_000_000, sha256: null }],
        [`intfloat/multilingual-e5-small@${REV("d")}`]: [{ path: "onnx/model_qint8_avx512_vnni.onnx", size: 118_000_000, sha256: SHA("9") }],
      },
    });
    const r = await checkForUpdates({ hf, models, known: {}, families: [] });
    const byName = Object.fromEntries(r.candidates.map((c) => [c.name, c]));
    expect(byName["qwen3.5-4b"]).toMatchObject({ status: "held" });
    expect(byName["qwen3.5-4b"]!.why).toMatch(/no SHA-256/);
    expect(byName["e5-small"]).toMatchObject({ status: "held" });
    expect(byName["e5-small"]!.why).toMatch(/No quality check runs on a Mac for embeddings/);
  });

  it("doesn't ask again about a commit it already knows", async () => {
    const { hf, asked } = fakeHf({ models: { "unsloth/Qwen3.5-4B-GGUF": { sha: REV("c") }, "intfloat/multilingual-e5-small": { sha: REV("b") } } });
    const known = { k: { repo: "unsloth/Qwen3.5-4B-GGUF", pin: { revision: REV("c") } } } as never;
    const r = await checkForUpdates({ hf, models, known, families: [] });
    expect(r.candidates).toEqual([]);
    expect(asked.some((u) => u.includes("/tree/"))).toBe(false);
  });

  it("finds new models in the watched families, sized into a tier, and holds the ones it may not offer", async () => {
    const { hf } = fakeHf({
      search: {
        "unsloth/Qwen3": ["unsloth/Qwen3.8-27B-GGUF", "unsloth/Qwen3.8-27B-MTP-GGUF", "unsloth/Qwen3.7-3B-GGUF", "unsloth/Qwen3.5-4B-GGUF"],
        "unsloth/gemma": ["unsloth/gemma-4-E4B-it-GGUF"],
      },
      models: {
        "unsloth/Qwen3.8-27B-GGUF": { sha: REV("e"), siblings: ["Qwen3.8-27B-Q4_K_M.gguf", "Qwen3.8-27B-Q8_0.gguf"] },
        "unsloth/Qwen3.7-3B-GGUF": { sha: REV("f"), siblings: ["Qwen3.7-3B-Q4_K_M.gguf"] },
        "unsloth/gemma-4-E4B-it-GGUF": { sha: REV("1"), licence: "gemma", siblings: ["gemma-4-E4B-it-Q4_K_M.gguf"] },
      },
      trees: {
        [`unsloth/Qwen3.8-27B-GGUF@${REV("e")}`]: [{ path: "Qwen3.8-27B-Q4_K_M.gguf", size: 16_500_000_000, sha256: SHA("4") }],
        [`unsloth/Qwen3.7-3B-GGUF@${REV("f")}`]: [{ path: "Qwen3.7-3B-Q4_K_M.gguf", size: 2_100_000_000, sha256: SHA("5") }],
        [`unsloth/gemma-4-E4B-it-GGUF@${REV("1")}`]: [{ path: "gemma-4-E4B-it-Q4_K_M.gguf", size: 2_500_000_000, sha256: SHA("6") }],
      },
    });
    const { MODEL_FAMILIES } = await import("./families");
    // The catalogue already has Qwen3.5 4B (its repository is pinned), so only the new ones are looked at.
    const r = await checkForUpdates({ hf, models: [{ ...models[0]!, pin: { ...models[0]!.pin, revision: REV("c") } }], known: {}, families: MODEL_FAMILIES.filter((f) => f.family === "Qwen" || f.family === "Gemma") });
    const byName = Object.fromEntries(r.candidates.filter((c) => c.kind === "new_model").map((c) => [c.name, c]));
    // The speculative-decoding (MTP) variant is left out.
    expect(Object.keys(byName).sort()).toEqual(["gemma-4-e4b-it", "qwen3.7-3b", "qwen3.8-27b"]);
    expect(byName["qwen3.8-27b"]).toMatchObject({ kind: "new_model", status: "found", minTier: "32gb", params: 27 });
    expect(byName["qwen3.7-3b"]).toMatchObject({ status: "found", minTier: "16gb" });
    expect(byName["qwen3.7-3b"]!.pin.files[0]).toMatchObject({ path: "model.gguf", sha256: SHA("5"), size: 2_100_000_000 });
    expect(byName["gemma-4-e4b-it"]).toMatchObject({ status: "held" });
    expect(byName["gemma-4-e4b-it"]!.why).toMatch(/Licence gemma/);
  });

  it("reports Hugging Face's errors instead of throwing", async () => {
    const { hf } = fakeHf({});
    const r = await checkForUpdates({ hf, models, known: {}, families: [] });
    expect(r.candidates).toEqual([]);
    expect(r.errors[0]).toMatch(/HTTP 404/);
  });

  it("names, sizes and tiers", () => {
    expect(nameOf("unsloth/Qwen3.8-27B-GGUF")).toBe("qwen3.8-27b");
    expect(paramsOf("ggml-org/Qwen3.6-35B-A3B-GGUF")).toEqual({ params: 35, activeParams: 3 });
    expect(paramsOf("unsloth/gemma-4-E2B-it-GGUF")).toEqual({ params: 2, activeParams: 2 });
    expect(tierFor("llm", 2.7e9)).toBe("16gb");
    expect(tierFor("llm", 5.7e9)).toBe("24gb");
    expect(tierFor("llm", 20.5e9)).toBe("32gb");
    expect(tierFor("llm", 40e9)).toBeNull();
    expect(tierFor("embed", 0.12e9)).toBe("8gb");
  });
});

describe("gate before switch", () => {
  const current = gate({
    outreach_label: { baseline: "fixture", baselineScore: 1, models: { "qwen3.5-4b": result({ score: 0.9, bytes: 2.74e9 }) } },
    plan_howto: { baseline: "fixture", baselineScore: 1, models: { "qwen3.5-4b": result({ score: 0.85, bytes: 2.74e9 }), "qwen3.5-9b": result({ score: 0.95, bytes: 5.68e9, tier: "24gb" }) } },
    advisor_ask: { baseline: "fixture", baselineScore: 1, models: {} },
  });
  const gated = ["outreach_label", "plan_howto", "advisor_ask"];

  it("switches a new version only when every feature does at least as well", () => {
    const ok = planSwitch({ candidate: { kind: "update", name: "qwen3.5-4b", bytes: 2.7e9, minTier: "16gb" }, results: { outreach_label: result({ score: 0.92, bytes: 2.7e9 }), plan_howto: result({ score: 0.85, bytes: 2.7e9 }) }, gate: current, tier: "16gb", mode: "balanced", gated });
    expect(ok.ok).toBe(true);
    expect(ok.changes.map((c) => c.feature).sort()).toEqual(["outreach_label", "plan_howto"]);
    const worse = planSwitch({ candidate: { kind: "update", name: "qwen3.5-4b", bytes: 2.7e9, minTier: "16gb" }, results: { outreach_label: result({ score: 0.8, bytes: 2.7e9 }), plan_howto: result({ score: 0.9, bytes: 2.7e9 }) }, gate: current, tier: "16gb", mode: "balanced", gated });
    expect(worse.ok).toBe(false);
    expect(worse.why).toMatch(/outreach_label scored 0\.80 against 0\.90/);
    const failed = planSwitch({ candidate: { kind: "update", name: "qwen3.5-4b", bytes: 2.7e9, minTier: "16gb" }, results: { outreach_label: result({ score: 0.95, bytes: 2.7e9, approved: false, why: "too slow" }), plan_howto: result({ score: 0.9, bytes: 2.7e9 }) }, gate: current, tier: "16gb", mode: "balanced", gated });
    expect(failed.ok).toBe(false);
  });

  it("never takes a bigger version without the 0.05 gain", () => {
    const r = planSwitch({ candidate: { kind: "update", name: "qwen3.5-4b", bytes: 3.5e9, minTier: "16gb" }, results: { outreach_label: result({ score: 0.91, bytes: 3.5e9 }), plan_howto: result({ score: 0.86, bytes: 3.5e9 }) }, gate: current, tier: "16gb", mode: "balanced", gated });
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/bigger/);
  });

  it("holds an update of a model used by a feature no Mac can re-check (company profiles)", () => {
    const g = { bar: current.bar, features: { ...current.features, ...MODEL_JOB_GATE.features } };
    const r = planSwitch({ candidate: { kind: "update", name: "qwen3-1.7b", bytes: 1.1e9, minTier: "16gb" }, results: {}, gate: g, tier: "16gb", mode: "balanced", gated });
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/company_profile/);
  });

  it("a new smaller model takes a feature only when it scores at least as well; a bigger one needs +0.05", () => {
    const small = planSwitch({
      candidate: { kind: "new_model", name: "qwen3.7-3b", bytes: 2.1e9, minTier: "16gb" },
      results: { outreach_label: result({ score: 0.9, bytes: 2.1e9 }), plan_howto: result({ score: 0.8, bytes: 2.1e9 }), advisor_ask: result({ score: 0.82, bytes: 2.1e9 }) },
      gate: current,
      tier: "16gb",
      mode: "balanced",
      gated,
    });
    expect(small.ok).toBe(true);
    // Ask climbOS had no local model: it goes local. Labels: as good and smaller. How-to: lower score, so it stays.
    expect(small.changes.map((c) => [c.feature, c.from])).toEqual([
      ["outreach_label", "qwen3.5-4b"],
      ["advisor_ask", null],
    ]);
    expect(small.results.plan_howto!.approved).toBe(false);
    expect(small.results.plan_howto!.why).toMatch(/scored 0\.80 against 0\.85/);
    expect(small.supersede).toEqual([]);

    const big = planSwitch({
      candidate: { kind: "new_model", name: "qwen3.8-27b", bytes: 16.5e9, minTier: "32gb" },
      results: { outreach_label: result({ score: 0.93, bytes: 16.5e9, tier: "32gb" }), plan_howto: result({ score: 0.99, bytes: 16.5e9, tier: "32gb" }) },
      gate: current,
      tier: "32gb",
      mode: "balanced",
      gated,
    });
    // Labels +0.03 only: stays on the 4B. How-to: the current pick is the 4B (Balanced), +0.14: taken over, the 4B superseded there.
    expect(big.changes.map((c) => c.feature)).toEqual(["plan_howto"]);
    expect(big.supersede).toEqual([{ feature: "plan_howto", model: "qwen3.5-4b" }]);
    expect(big.results.outreach_label!.approved).toBe(false);
    // And never on a Mac whose tier can't hold it.
    expect(planSwitch({ candidate: { kind: "new_model", name: "qwen3.8-27b", bytes: 16.5e9, minTier: "32gb" }, results: {}, gate: current, tier: "24gb", mode: "balanced", gated }).ok).toBe(false);
  });

  it("this Mac's measurements and switches overlay the shipped gate without changing it", () => {
    const state = { ...emptyState(), measured: { "qwen3.5-4b@new": { at: "x", features: { outreach_label: result({ score: 0.97, bytes: 2.7e9 }) } } }, superseded: { plan_howto: [{ model: "qwen3.5-4b", by: "qwen3.8-27b", at: "x" }] } };
    const merged = mergeGate(current, state, { "qwen3.5-4b": "qwen3.5-4b@new" });
    expect(merged.features.outreach_label!.models["qwen3.5-4b"]!.score).toBe(0.97);
    expect(merged.features.plan_howto!.models["qwen3.5-4b"]!.approved).toBe(false);
    expect(current.features.plan_howto!.models["qwen3.5-4b"]!.approved).toBe(true);
    // The router reads the overlay: How-to now goes to the bigger model on a 24 GB Mac.
    const r = routeAi({ feature: "plan_howto", mode: "balanced", runtime: { tier: "24gb", paused: null, installed: ["qwen3.5-4b", "qwen3.5-9b"], loaded: null }, gate: merged });
    expect(r).toMatchObject({ route: "local", model: "qwen3.5-9b" });
  });
});

describe("rollback, retention, disk and overrides", () => {
  const rb = (o: Partial<Rollback>): Rollback => ({ switchId: "s", model: "m", at: "2026-12-01T00:00:00Z", previous: null, previousMeasured: null, superseded: [], errors: 0, lastErrorAt: null, ...o });

  it("keeps the previous version until 7 clean days, and rolls back after repeated errors", () => {
    expect(retentionOver(rb({}), new Date("2026-12-07T23:00:00Z"))).toBe(false);
    expect(retentionOver(rb({}), new Date("2026-12-08T00:00:00Z"))).toBe(true);
    // An error restarts the 7 days.
    expect(retentionOver(rb({ errors: 1, lastErrorAt: "2026-12-05T00:00:00Z" }), new Date("2026-12-08T00:00:00Z"))).toBe(false);
    expect(autoRollbackDue(rb({ errors: 3 }), new Date("2026-12-03T00:00:00Z"))).toBe(true);
    expect(autoRollbackDue(rb({ errors: 2 }), new Date("2026-12-03T00:00:00Z"))).toBe(false);
  });

  it("refuses downloads that would leave less than 10 GB free", () => {
    expect(diskAllows(30e9, 5.7e9).ok).toBe(true);
    const r = diskAllows(15e9, 5.7e9);
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/would leave 9\.3 GB free; climbOS keeps at least 10\.0 GB free/);
    expect(diskAllows(null, 5e9).ok).toBe(true);
  });

  it("accepts an Admin's model only when it passed the feature's gate, and warns when it is bigger than Balanced's", () => {
    const g = gate({ plan_howto: { baseline: "fixture", baselineScore: 1, models: { "qwen3.5-4b": result({ score: 0.85, bytes: 2.74e9 }), "qwen3.5-9b": result({ score: 0.95, bytes: 5.68e9, tier: "24gb" }), "qwen3.5-2b": result({ score: 0.6, bytes: 1.28e9, approved: false, why: "scored 0.60" }) } } });
    expect(checkOverride({ feature: "plan_howto", model: "qwen3.5-2b", gate: g, tier: "24gb" })).toMatchObject({ ok: false });
    const big = checkOverride({ feature: "plan_howto", model: "qwen3.5-9b", gate: g, tier: "16gb" });
    expect(big.ok).toBe(true);
    expect(big.warning).toMatch(/bigger than Balanced's qwen3\.5-4b/);
    expect(big.warning).toMatch(/can't load it/);
    expect(checkOverride({ feature: "plan_howto", model: "qwen3.5-4b", gate: g, tier: "16gb" }).warning).toBeNull();
    // The router honours it where it fits and is downloaded.
    const r = routeAi({ feature: "plan_howto", mode: "balanced", runtime: { tier: "24gb", paused: null, installed: ["qwen3.5-4b", "qwen3.5-9b"], loaded: null }, gate: g, override: "qwen3.5-9b" });
    expect(r).toMatchObject({ route: "local", model: "qwen3.5-9b" });
    expect(r.route === "local" && r.why).toMatch(/chosen by an Admin/);
  });

  it("reads stored state and policy defensively", () => {
    expect(parseState("not json")).toEqual(emptyState());
    expect(parseState({ version: 2 })).toEqual(emptyState());
    expect(parsePolicy(null)).toEqual({ autoUpdate: true, autoDownload: true, pauseOnMetered: true, pauseOnBattery: true, overrides: {} });
    expect(parsePolicy({ autoUpdate: false, overrides: { plan_howto: "qwen3.5-9b", bad: 3 } })).toMatchObject({ autoUpdate: false, overrides: { plan_howto: "qwen3.5-9b" } });
  });

  it("routes company profiles to the smallest model that passed (Qwen3 1.7B), not the biggest the Mac holds", () => {
    const r = routeAi({ feature: "company_profile", mode: "balanced", runtime: { tier: "24gb", paused: null, installed: ["qwen3-1.7b", "qwen3-4b"], loaded: null }, gate: MODEL_JOB_GATE });
    expect(r).toMatchObject({ route: "local", model: "qwen3-1.7b" });
    expect(routeAi({ feature: "company_profile", mode: "quality", runtime: { tier: "24gb", paused: null, installed: ["qwen3-1.7b", "qwen3-4b"], loaded: null }, gate: MODEL_JOB_GATE })).toMatchObject({ model: "qwen3-4b" });
    expect(routeAi({ feature: "job_needs", mode: "balanced", runtime: { tier: "24gb", paused: null, installed: ["qwen3-4b"], loaded: null }, gate: MODEL_JOB_GATE })).toMatchObject({ route: "cloud", reason: "not_approved" });
    expect(routeAi({ feature: "directory_clean", mode: "balanced", runtime: { tier: "32gb", paused: null, installed: ["qwen3-4b"], loaded: null }, gate: MODEL_JOB_GATE })).toMatchObject({ route: "cloud", reason: "not_approved" });
  });
});
