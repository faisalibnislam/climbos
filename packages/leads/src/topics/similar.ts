import { cosI8 } from "./vectors";

// Similar companies and look-alikes from the company vectors: an exact scan
// (50,000 companies x 384 bytes is ~19 million multiply-adds, a few tens of
// milliseconds), so nothing similar is missed.

export type VectorSet = {
  ids: readonly string[];
  /** Row-major int8, ids.length * dims. */
  data: Int8Array;
  dims: number;
};

export type SimilarHit = { id: string; score: number; seed: string };

/**
 * Companies most like any of the seeds, best first. A company's score is its
 * highest similarity to a seed (and `seed` says which), so "like these ten"
 * finds companies like any one of them, not a blurred average.
 */
export function similarTo(set: VectorSet, seeds: readonly string[], limit: number, opts: { excludeSeeds?: boolean; minScore?: number; filter?: (id: string) => boolean } = {}): SimilarHit[] {
  const pos = new Map(set.ids.map((id, i) => [id, i]));
  const seedRows = [...new Set(seeds)].map((s) => pos.get(s)).filter((x): x is number => x !== undefined);
  if (!seedRows.length || limit <= 0) return [];
  const seedSet = new Set(seedRows);
  const top: SimilarHit[] = [];
  let worst = -Infinity;
  for (let r = 0; r < set.ids.length; r++) {
    if ((opts.excludeSeeds ?? true) && seedSet.has(r)) continue;
    const id = set.ids[r]!;
    if (opts.filter && !opts.filter(id)) continue;
    let best = -Infinity;
    let from = seedRows[0]!;
    for (const s of seedRows) {
      const v = cosI8(set.data, r * set.dims, set.data, s * set.dims, set.dims);
      if (v > best) (best = v), (from = s);
    }
    if (best < (opts.minScore ?? -1)) continue;
    if (top.length < limit || best > worst) {
      top.push({ id, score: Math.round(best * 1000) / 1000, seed: set.ids[from]! });
      top.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
      if (top.length > limit) top.pop();
      worst = top[top.length - 1]!.score;
    }
  }
  return top;
}

/**
 * Look-alike thresholds (cosine of language-centred e5 vectors, see centreBy),
 * from the quality gate (packages/leads/quality/topics.ts): weak is the 95th
 * percentile of companies in other industries, strong the median of the
 * customers' own industry, on the even half. On the held-out half, 69.5% of
 * same-industry companies got points (5.9 on average) and 5.9% of the others
 * (0.3 on average).
 */
export const LOOKALIKE = {
  /** At or above: reads like a customer (full points). */
  strong: 0.21,
  /** Below: not much like any customer (no points). Between: points in proportion. */
  weak: 0.15,
  /** Bonus points on the fit score at most (a bonus like hiring: the score still caps at 100). */
  points: 10,
  /** Fewer seeds than this and look-alikes aren't scored (one customer says too little). */
  minSeeds: 2,
};

export type Lookalike = {
  /** Highest similarity to a customer, 0..1. */
  score: number;
  /** The closest customer's id. */
  nearest: string;
  /** How many customers it was compared with. */
  seeds: number;
};

/** Every company's closest customer (the seeds are compared too, with each other only). */
export function lookalikes(set: VectorSet, seeds: readonly string[]): Map<string, Lookalike> {
  const pos = new Map(set.ids.map((id, i) => [id, i]));
  const rows = [...new Set(seeds)].map((s) => pos.get(s)).filter((x): x is number => x !== undefined);
  const out = new Map<string, Lookalike>();
  if (rows.length < LOOKALIKE.minSeeds) return out;
  for (let r = 0; r < set.ids.length; r++) {
    let best = -Infinity;
    let from = -1;
    for (const s of rows) {
      if (s === r) continue;
      const v = cosI8(set.data, r * set.dims, set.data, s * set.dims, set.dims);
      if (v > best) (best = v), (from = s);
    }
    if (from >= 0) out.set(set.ids[r]!, { score: Math.round(best * 1000) / 1000, nearest: set.ids[from]!, seeds: rows.length });
  }
  return out;
}

/** Points for a look-alike score: none below `weak`, all from `strong`, in proportion between. */
export function lookalikePoints(score: number): number {
  if (score >= LOOKALIKE.strong) return LOOKALIKE.points;
  if (score <= LOOKALIKE.weak) return 0;
  return Math.round(((score - LOOKALIKE.weak) / (LOOKALIKE.strong - LOOKALIKE.weak)) * LOOKALIKE.points);
}

/**
 * The look-alike as the score queries load it (LOOKALIKE_SQL in the worker):
 * SQL null means not worked out yet (leave the factor out), { none: true }
 * means the company has too little text to compare, else the score.
 */
export function readLookalike(v: unknown): { score: number; nearest: string | null; seeds: number } | null | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (o.none) return null;
  const score = Number(o.score);
  if (!Number.isFinite(score)) return undefined;
  return { score, nearest: typeof o.nearest === "string" ? o.nearest : null, seeds: Number(o.seeds) || 0 };
}
