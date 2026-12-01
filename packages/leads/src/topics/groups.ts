import { hdbscan, type HdbscanOptions } from "./hdbscan";
import { averageLinkage } from "./linkage";
import { stemOf, topicTokens } from "./text";
import { cosI8, quantize, type Knn } from "./vectors";

// Topic groups from company vectors: average-linkage clustering with a
// similarity threshold (or HDBSCAN) on the nearest-neighbour graph, each group named by the words its companies share more than the others do
// (class-based TF-IDF, as BERTopic does), with a centroid and a radius so new
// companies can join the nearest group between full rebuilds.

/**
 * Defaults from the quality gate (packages/leads/quality/topics.ts, 201 real
 * companies; the table is in docs/mac-architecture-plan.md, stage 2c item 12):
 * tuned on the even half, checked on the odd half. Average linkage at 0.10 on
 * language-centred vectors grouped 74% of the held-out companies at 81% sector
 * purity (69% for the exact industry); HDBSCAN grouped at most 32% (it chains
 * on raw text embeddings). Thresholds are on centred vectors (centreBy).
 */
export const TOPIC_DEFAULTS = {
  /** "average": average linkage with a threshold (default, see the quality gate); "hdbscan": density clusters. */
  method: "average" as "average" | "hdbscan",
  /** Average linkage: groups join while their companies' average similarity is at least this. */
  threshold: 0.1,
  /** Neighbours kept per company (the graph the clustering works on). */
  k: 15,
  minSamples: 3,
  /** Groups below this size aren't named: their companies stay ungrouped. Grows with the workspace (see minClusterSizeFor). */
  minClusterSize: 3,
  selection: "leaf" as HdbscanOptions["selection"],
  /** Members that only just belong (HDBSCAN's membership strength below this) stay ungrouped. */
  minStrength: 0.2,
  /** A new company joins its nearest group only within that group's radius (the 10th percentile of its members' similarity). */
  radiusPercentile: 0.1,
  /** Full rebuild when the newest is older than this, or the companies grew by more than this share since. */
  rebuildDays: 7,
  rebuildGrowth: 0.2,
};

/**
 * Smallest group for a workspace of n grouped companies: 3 up to 1,500, then
 * about n / 500 (20 at 10,000, 100 at 50,000), so a big workspace gets
 * dozens of groups rather than thousands of tiny ones. Above the quality
 * gate's 201 companies this is a judgement, not a measurement.
 */
export function minClusterSizeFor(n: number): number {
  return Math.max(TOPIC_DEFAULTS.minClusterSize, Math.round(n / 500));
}

export type TopicGroup = {
  /** Rows (indexes into the input) in the group. */
  members: number[];
  /** Words that set the group apart, best first. */
  terms: string[];
  /** The group's name from its terms: "Dental, implants, orthodontics". */
  label: string;
  /** Unit mean of the members' vectors, int8. */
  centroid: Int8Array;
  /** The similarity to the centroid that 90% of members reach: a new company within it may join. */
  radius: number;
  /** Members, most typical first (similarity to the centroid). */
  typical: number[];
};

export type GroupingResult = {
  groups: TopicGroup[];
  /** Group per row (index into groups), -1 for ungrouped. */
  labels: Int32Array;
  /** Similarity to its group's centroid, per row (0 for ungrouped). */
  fit: Float32Array;
};

export type GroupingOptions = Partial<HdbscanOptions> & { radiusPercentile?: number; method?: "average" | "hdbscan"; threshold?: number };

export function groupCompanies(data: Int8Array, dims: number, knn: Knn, tokens: readonly (readonly string[])[], opts: GroupingOptions = {}): GroupingResult {
  const n = Math.floor(data.length / dims);
  const minClusterSize = opts.minClusterSize ?? minClusterSizeFor(n);
  const res =
    (opts.method ?? TOPIC_DEFAULTS.method) === "average"
      ? averageLinkage(data, dims, knn, { threshold: opts.threshold ?? TOPIC_DEFAULTS.threshold, minClusterSize })
      : hdbscan(n, knn, {
          minSamples: opts.minSamples ?? TOPIC_DEFAULTS.minSamples,
          minClusterSize,
          selection: opts.selection ?? TOPIC_DEFAULTS.selection,
          minStrength: opts.minStrength ?? TOPIC_DEFAULTS.minStrength,
        });
  const members: number[][] = Array.from({ length: res.clusters }, () => []);
  for (let i = 0; i < n; i++) if (res.labels[i]! >= 0) members[res.labels[i]!]!.push(i);
  const terms = groupTerms(tokens, members);
  const fit = new Float32Array(n);
  const groups: TopicGroup[] = members.map((rows, g) => {
    const centroid = centroidOf(data, dims, rows);
    const sims = rows.map((r) => cosI8(data, r * dims, centroid, 0, dims));
    rows.forEach((r, i) => (fit[r] = sims[i]!));
    const sorted = [...sims].sort((a, b) => a - b);
    const radius = sorted[Math.floor((opts.radiusPercentile ?? TOPIC_DEFAULTS.radiusPercentile) * (sorted.length - 1))] ?? 1;
    const typical = rows.map((r, i) => [r, sims[i]!] as const).sort((a, b) => b[1] - a[1]).map(([r]) => r);
    return { members: rows, terms: terms[g]!, label: labelFromTerms(terms[g]!), centroid, radius: Math.round(radius * 1000) / 1000, typical };
  });
  // Biggest first: group 0 is the largest.
  const order = groups.map((_, i) => i).sort((a, b) => groups[b]!.members.length - groups[a]!.members.length);
  const remap = new Int32Array(groups.length);
  order.forEach((g, i) => (remap[g] = i));
  const labels = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (res.labels[i]! >= 0) labels[i] = remap[res.labels[i]!]!;
  return { groups: order.map((g) => groups[g]!), labels, fit };
}

export function centroidOf(data: Int8Array, dims: number, rows: readonly number[]): Int8Array {
  const sum = new Float64Array(dims);
  for (const r of rows) for (let d = 0; d < dims; d++) sum[d]! += data[r * dims + d]!;
  let norm = 0;
  for (let d = 0; d < dims; d++) norm += sum[d]! * sum[d]!;
  norm = Math.sqrt(norm) || 1;
  return quantize(Array.from(sum, (x) => x / norm));
}

/**
 * Class-based TF-IDF: a word scores by how many of the group's companies use
 * it, times log(1 + average group size in words / how often it's used
 * overall). Words used by one company only don't count; word pairs ("law
 * firm", "real estate") compete with single words, and a chosen pair hides
 * its own words.
 */
export function groupTerms(tokens: readonly (readonly string[])[], groups: readonly (readonly number[])[], top = 8): string[][] {
  const perGroup: Map<string, number>[] = groups.map(() => new Map());
  const overall = new Map<string, number>();
  let words = 0;
  groups.forEach((rows, g) => {
    for (const r of rows) {
      const seen = new Set<string>();
      const t = tokens[r] ?? [];
      for (let i = 0; i < t.length; i++) {
        seen.add(t[i]!);
        if (i + 1 < t.length && t[i] !== t[i + 1]) seen.add(`${t[i]} ${t[i + 1]}`);
      }
      words += seen.size;
      for (const w of seen) {
        perGroup[g]!.set(w, (perGroup[g]!.get(w) ?? 0) + 1);
        overall.set(w, (overall.get(w) ?? 0) + 1);
      }
    }
  });
  const avg = groups.length ? words / groups.length : 1;
  const companies = groups.reduce((n, rows) => n + rows.length, 0);
  return groups.map((rows, g) => {
    const need = Math.max(2, Math.ceil(rows.length * 0.15));
    const scored = [...perGroup[g]!]
      // Used by enough of the group, and clearly more often than across all groups ("Leeds" in every group says nothing).
      .filter(([w, c]) => c >= need && c / rows.length >= 1.5 * (overall.get(w)! / companies))
      .map(([w, c]) => ({ w, s: (c / rows.length) * Math.log(1 + avg / overall.get(w)!) * (w.includes(" ") ? 1.15 : 1) }))
      .sort((a, b) => b.s - a.s || a.w.localeCompare(b.w));
    const out: string[] = [];
    const used = new Set<string>();
    for (const { w } of scored) {
      if (out.length >= top) break;
      const parts = w.split(" ");
      // One word per stem, and a pair's words don't repeat on their own.
      if (parts.some((p) => used.has(stemOf(p)))) continue;
      out.push(w);
      for (const p of parts) used.add(stemOf(p));
    }
    return out;
  });
}

/** "Dental, implants, orthodontics" from the first three terms. */
export function labelFromTerms(terms: readonly string[]): string {
  const t = terms.slice(0, 3);
  if (!t.length) return "Unnamed group";
  const s = t.join(", ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * A language model's name for a group is kept only when it is short and
 * shares a word stem with the group's terms (so it describes these companies,
 * not something it made up); otherwise the terms' name stays.
 */
export function checkGroupLabel(label: unknown, terms: readonly string[]): string | null {
  if (typeof label !== "string") return null;
  const l = label.replace(/\s+/g, " ").replace(/^["'“”]+|["'“”.]+$/g, "").trim();
  const words = topicTokens(l);
  if (l.length < 3 || l.length > 40 || l.split(" ").length > 5 || !words.length) return null;
  const stems = new Set(terms.flatMap((t) => t.split(" ").map(stemOf)));
  return words.some((w) => stems.has(stemOf(w))) ? l.charAt(0).toUpperCase() + l.slice(1) : null;
}

/** The nearest group a company may join (within its radius), or null. */
export function nearestGroup(v: Int8Array, groups: readonly { centroid: Int8Array; radius: number }[], dims = v.length): { group: number; score: number } | null {
  let best: { group: number; score: number } | null = null;
  groups.forEach((g, i) => {
    const s = cosI8(v, 0, g.centroid, 0, dims);
    if (s >= g.radius && (!best || s > best.score)) best = { group: i, score: s };
  });
  return best;
}

/**
 * New groups keep the id of the old group they mostly are (Jaccard of members
 * at least 0.5, each old id used once), so links and filters to a group
 * survive a rebuild when the group barely changed.
 */
export function keepGroupIds(old: readonly { id: string; members: ReadonlySet<string> }[], fresh: readonly (readonly string[])[]): (string | null)[] {
  const pairs: { o: number; f: number; j: number }[] = [];
  const owner = new Map<string, number>();
  old.forEach((g, o) => g.members.forEach((m) => owner.set(m, o)));
  fresh.forEach((members, f) => {
    const overlap = new Map<number, number>();
    for (const m of members) {
      const o = owner.get(m);
      if (o !== undefined) overlap.set(o, (overlap.get(o) ?? 0) + 1);
    }
    for (const [o, inter] of overlap) {
      const j = inter / (members.length + old[o]!.members.size - inter);
      if (j >= 0.5) pairs.push({ o, f, j });
    }
  });
  pairs.sort((a, b) => b.j - a.j);
  const out: (string | null)[] = fresh.map(() => null);
  const used = new Set<number>();
  for (const p of pairs) {
    if (used.has(p.o) || out[p.f]) continue;
    used.add(p.o);
    out[p.f] = old[p.o]!.id;
  }
  return out;
}
