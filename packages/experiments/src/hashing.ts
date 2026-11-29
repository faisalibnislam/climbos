// Deterministic assignment of units (visitors, customers, emails) to variations.
// Ported from the GrowthBook JavaScript SDK (packages/sdk-js/src/util.ts: hashFnv32a,
// hash, getBucketRanges, chooseVariation), MIT licence, Copyright (c) 2025 GrowthBook, Inc.,
// https://github.com/growthbook/growthbook. Kept bit-for-bit compatible, so a unit lands
// in the same variation here as in a GrowthBook SDK given the same seed.

/** 32-bit FNV-1a over UTF-16 code units, exactly as the GrowthBook SDK computes it. */
export function fnv1a32(str: string): number {
  let hval = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hval ^= str.charCodeAt(i);
    hval += (hval << 1) + (hval << 4) + (hval << 7) + (hval << 8) + (hval << 24);
  }
  return hval >>> 0;
}

/**
 * A number in [0, 1) for this seed and unit. Version 2 (the default, unbiased)
 * hashes twice; version 1 is GrowthBook's original. Unknown versions give null.
 */
export function hash(seed: string, value: string, version = 2): number | null {
  if (version === 2) return (fnv1a32(String(fnv1a32(seed + value))) % 10000) / 10000;
  if (version === 1) return (fnv1a32(value + seed) % 1000) / 1000;
  return null;
}

export type BucketRange = [number, number];

export function equalWeights(n: number): number[] {
  return n <= 0 ? [] : new Array<number>(n).fill(1 / n);
}

/**
 * Splits [0, 1) into one range per variation. coverage is the share of units in the
 * experiment; the rest fall between ranges and see the control experience untracked.
 * Weights that are missing, the wrong length or don't add up to 1 become equal weights.
 */
export function getBucketRanges(numVariations: number, coverage = 1, weights?: number[]): BucketRange[] {
  const cov = Math.min(1, Math.max(0, coverage));
  const equal = equalWeights(numVariations);
  let w = weights ?? equal;
  if (w.length !== numVariations) w = equal;
  const total = w.reduce((s, x) => s + x, 0);
  if (total < 0.99 || total > 1.01) w = equal;
  let cumulative = 0;
  return w.map((x) => {
    const start = cumulative;
    cumulative += x;
    return [start, start + cov * x] as BucketRange;
  });
}

/** Index of the range n falls in, or -1 when it falls outside the experiment. */
export function chooseVariation(n: number, ranges: BucketRange[]): number {
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    if (n >= r[0] && n < r[1]) return i;
  }
  return -1;
}

/** Which variation a unit sees: an index into weights, or -1 if it isn't in the experiment. */
export function assignVariation(seed: string, unitId: string, weights: number[], coverage = 1): number {
  const n = hash(seed, unitId, 2);
  if (n === null) return -1;
  return chooseVariation(n, getBucketRanges(weights.length, coverage, weights));
}
