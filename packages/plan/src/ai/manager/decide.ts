// What the manager decides, as pure functions (tested without a Mac):
// - which gate the router reads on this Mac: the shipped gate, overlaid with
//   this Mac's own measurements and the features a bigger model took over;
// - whether a gated candidate may switch, and what changes per feature;
// - rollbacks, the 7-day retention, the disk guard and per-feature overrides.
//
// Rules (owner, 2026-12-02):
// - A new version or model switches only after it passed the same per-feature
//   gate at least as well as the current one, measured on this Mac.
// - Never a bigger model unless it scores at least 0.05 better (the gate's
//   meaningful gain) and the Mac's tier allows it.
// - Keep the previous version for one-click rollback until the new one has run
//   cleanly for 7 days.
// - Refuse downloads that would leave less than 10 GB free.

import type { FeatureGate, GateResults, ModelResult } from "../local/approvals";
import { tierRank, type MemoryTier } from "../local/features";
import { approvedModels, preferred, type LocalAiMode } from "../local/route";
import type { Candidate, FeatureSwitch, ManagerState, Rollback } from "./types";

/** Scores are rounded to 3 places by the gate; within this they are equal. */
const EPS = 0.005;
export const ROLLBACK_DAYS = 7;
export const MIN_FREE_BYTES = 10e9;
/** Local errors in the first 7 days after a switch that put the previous version back on their own. */
export const AUTO_ROLLBACK_ERRORS = 3;

type Gateish = Pick<GateResults, "bar" | "features">;

const cloneFeature = (g: FeatureGate): FeatureGate => ({ ...g, models: Object.fromEntries(Object.entries(g.models).map(([k, v]) => [k, { ...v }])) });

/**
 * The gate the router reads on this Mac: `base` (the shipped results), with this Mac's measurements for each model's
 * active version replacing the shipped ones, new models' results added, and superseded models skipped where a bigger
 * model took the feature over.
 */
export function mergeGate<G extends Gateish>(base: G, state: Pick<ManagerState, "measured" | "superseded">, active: Record<string, string>): G {
  const features: Record<string, FeatureGate> = {};
  for (const [f, g] of Object.entries(base.features)) if (g) features[f] = cloneFeature(g);
  for (const [name, key] of Object.entries(active)) {
    const m = state.measured[key];
    if (!m) continue;
    for (const [f, r] of Object.entries(m.features)) {
      features[f] ??= { baseline: "fixture", baselineScore: 1, models: {} };
      features[f]!.models[name] = { ...r };
    }
  }
  for (const [f, list] of Object.entries(state.superseded)) {
    for (const s of list) {
      const r = features[f]?.models[s.model];
      if (r && r.approved) features[f]!.models[s.model] = { ...r, approved: false, why: `${s.model} was replaced here by ${s.by}, which scored at least ${base.bar.meaningfulGain} better` };
    }
  }
  return { ...base, features } as G;
}

/** The model a feature runs on under `mode` on a Mac of `tier` (installed or not), with its result; null when none passed. */
export function pickFor(gate: Gateish, feature: string, tier: MemoryTier, mode: LocalAiMode): ({ name: string } & ModelResult) | null {
  const fits = approvedModels(gate.features[feature as keyof typeof gate.features]).filter((m) => tierRank(m.tier) <= tierRank(tier));
  return preferred(fits, mode, gate.bar.meaningfulGain);
}

export type SwitchPlan = {
  ok: boolean;
  /** One line for the candidate's row and the audit log. */
  why: string;
  changes: FeatureSwitch[];
  /** Features where a bigger model takes over from a smaller one (the smaller is skipped there from now on). */
  supersede: { feature: string; model: string }[];
  /** The candidate's results to keep for the router; a feature it passed but scored lower on is kept as not approved. */
  results: Record<string, ModelResult>;
};

const fmt = (n: number) => n.toFixed(2);

/**
 * Whether a gated candidate may switch on this Mac, and what changes. `results` are the candidate's gate results on this
 * Mac, per feature; `gate` is the merged gate in force now; `gated` lists the features the Mac can check at all.
 */
export function planSwitch(o: { candidate: Pick<Candidate, "kind" | "name" | "bytes" | "minTier">; results: Record<string, ModelResult>; gate: Gateish; tier: MemoryTier; mode: LocalAiMode; gated: readonly string[] }): SwitchPlan {
  const { candidate: c, results, gate, tier, mode } = o;
  const gain = gate.bar.meaningfulGain;
  const no = (why: string): SwitchPlan => ({ ok: false, why, changes: [], supersede: [], results });
  if (tierRank(c.minTier) > tierRank(tier)) return no(`Needs a Mac with ${c.minTier.replace("gb", " GB")} or more`);

  if (c.kind === "update") {
    const relevant = Object.entries(gate.features).filter(([, g]) => g?.models[c.name]) as [string, FeatureGate][];
    const unchecked = relevant.filter(([f, g]) => g.models[c.name]!.approved && !o.gated.includes(f)).map(([f]) => f);
    if (unchecked.length) return no(`No check runs on a Mac for ${unchecked.join(", ")}, which use it; it stays on its pinned version`);
    const worse: string[] = [];
    const changes: FeatureSwitch[] = [];
    let gains = 0;
    let counted = 0;
    let curBytes = 0;
    for (const [f, g] of relevant) {
      const cur = g.models[c.name]!;
      const nw = results[f];
      curBytes = Math.max(curBytes, cur.bytes);
      if (!nw) continue;
      if (cur.approved && !nw.approved) worse.push(`${f} failed (${nw.why})`);
      else if (cur.approved && (nw.score < cur.score - EPS || nw.passRate < cur.passRate - EPS)) worse.push(`${f} scored ${fmt(nw.score)} against ${fmt(cur.score)}`);
      if (cur.approved) {
        gains += nw.score - cur.score;
        counted++;
      }
      if (nw.approved) changes.push({ feature: f, from: c.name, to: c.name, fromScore: cur.score, toScore: nw.score, fromBytes: cur.bytes, toBytes: c.bytes });
    }
    if (worse.length) return no(`Not as good as the current version: ${worse.slice(0, 3).join("; ")}`);
    if (curBytes && c.bytes > curBytes && (counted === 0 || gains / counted < gain - EPS)) return no(`It's bigger (${gb(c.bytes)} against ${gb(curBytes)}) and scores ${counted ? fmt(gains / counted) : "no"} better on average (needs ${gain})`);
    if (!Object.keys(results).length) return no("No feature could be checked");
    return { ok: true, why: `Passed every feature at least as well as the current version${counted ? ` (average change ${gains / counted >= 0 ? "+" : ""}${fmt(gains / counted)})` : ""}`, changes, supersede: [], results };
  }

  // A new model: per feature, it takes over only where it scores at least as well as the current pick, and a bigger
  // one only with the meaningful gain.
  const changes: FeatureSwitch[] = [];
  const supersede: { feature: string; model: string }[] = [];
  const kept: Record<string, ModelResult> = {};
  for (const [f, nw] of Object.entries(results)) {
    kept[f] = nw;
    if (!nw.approved) continue;
    const cur = pickFor(gate, f, tier, mode);
    if (!cur) {
      changes.push({ feature: f, from: null, to: c.name, fromScore: null, toScore: nw.score, fromBytes: null, toBytes: c.bytes });
      continue;
    }
    if (nw.score < cur.score - EPS) {
      kept[f] = { ...nw, approved: false, why: `passed, but scored ${fmt(nw.score)} against ${fmt(cur.score)} for ${cur.name}, so ${cur.name} stays` };
      continue;
    }
    if (c.bytes > cur.bytes) {
      if (nw.score < cur.score + gain - EPS) {
        kept[f] = { ...nw, approved: false, why: `bigger than ${cur.name} and only ${fmt(nw.score - cur.score)} better (needs ${gain}), so ${cur.name} stays` };
        continue;
      }
      supersede.push({ feature: f, model: cur.name });
    }
    changes.push({ feature: f, from: cur.name, to: c.name, fromScore: cur.score, toScore: nw.score, fromBytes: cur.bytes, toBytes: c.bytes });
  }
  if (!changes.length) return { ok: false, why: "Passed no feature at least as well as its current model", changes, supersede, results: kept };
  return { ok: true, why: `Takes over ${changes.map((x) => x.feature).join(", ")}`, changes, supersede, results: kept };
}

const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

/** When the previous version can go: the new one ran cleanly (no local error) for 7 days. */
export function retentionOver(rb: Rollback, now: Date): boolean {
  const since = Date.parse(rb.lastErrorAt ?? rb.at);
  return now.getTime() - since >= ROLLBACK_DAYS * 86_400_000;
}

/** Errors right after a switch put the previous version back on their own. */
export function autoRollbackDue(rb: Rollback, now: Date): boolean {
  return rb.errors >= AUTO_ROLLBACK_ERRORS && now.getTime() - Date.parse(rb.at) < ROLLBACK_DAYS * 86_400_000;
}

/** The disk guard: a download may not leave less than 10 GB free. */
export function diskAllows(freeBytes: number | null, needBytes: number, minFree = MIN_FREE_BYTES): { ok: boolean; why: string | null } {
  if (freeBytes === null) return { ok: true, why: null };
  if (freeBytes - needBytes >= minFree) return { ok: true, why: null };
  const left = Math.max(0, freeBytes - needBytes);
  return { ok: false, why: `It needs ${gb(needBytes)} and would leave ${gb(left)} free; climbOS keeps at least ${gb(minFree)} free. Remove a model or free some space.` };
}

/** Checks an Admin's per-feature model: it must have passed that feature's gate and fit this Mac; a warning when it's bigger than Balanced's pick. */
export function checkOverride(o: { feature: string; model: string; gate: Gateish; tier: MemoryTier }): { ok: boolean; error: string | null; warning: string | null } {
  const g = o.gate.features[o.feature as keyof typeof o.gate.features];
  const r = g?.models[o.model];
  if (!g) return { ok: false, error: "No such feature.", warning: null };
  if (!r) return { ok: false, error: `${o.model} hasn't been through this feature's quality check.`, warning: null };
  if (!r.approved) return { ok: false, error: `${o.model} didn't pass this feature's quality check (${r.why}).`, warning: null };
  const balanced = pickFor(o.gate, o.feature, "32gb", "balanced");
  const fits = tierRank(r.tier) <= tierRank(o.tier);
  const warnings: string[] = [];
  if (balanced && r.bytes > balanced.bytes) warnings.push(`${o.model} is bigger than Balanced's ${balanced.name} (${gb(r.bytes)} against ${gb(balanced.bytes)}): more memory and slower for ${r.score - balanced.score >= 0 ? "+" : ""}${fmt(r.score - balanced.score)} score`);
  if (!fits) warnings.push(`This Mac can't load it (needs ${r.tier.replace("gb", " GB")}); here the mode's choice runs instead`);
  return { ok: true, error: null, warning: warnings.join(". ") || null };
}
