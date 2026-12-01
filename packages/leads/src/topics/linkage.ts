import type { Knn } from "./vectors";

// Average-linkage agglomerative clustering with a similarity threshold, on
// the nearest-neighbour graph: start with every company alone, repeatedly
// join the two neighbouring groups whose companies are most alike on average,
// and stop when no neighbouring pair is alike enough. It needs no number of
// groups; groups that end up smaller than `minClusterSize` are left ungrouped
// (noise). Average linkage doesn't chain the way single linkage (and so
// HDBSCAN on raw text embeddings) does, where one long string of
// half-similar companies swallows everything.
//
// With unit vectors the average similarity of two groups is the dot product
// of their vector sums over the product of their sizes, so each update is one
// 384-number dot product. Only groups joined by a kNN edge are compared, so
// memory stays O(n k).

export type LinkageOptions = {
  /** Groups join while their average similarity is at least this (cosine of e5 vectors). */
  threshold: number;
  minClusterSize: number;
};

export type LinkageResult = { labels: Int32Array; strength: Float32Array; clusters: number };

/** A binary heap of (similarity, a, b, version stamp), largest first. */
class Heap {
  private s: number[] = [];
  private a: number[] = [];
  private b: number[] = [];
  get size() {
    return this.s.length;
  }
  push(sim: number, a: number, b: number) {
    let i = this.s.length;
    this.s.push(sim), this.a.push(a), this.b.push(b);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.s[p]! >= sim) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): [number, number, number] {
    const top: [number, number, number] = [this.s[0]!, this.a[0]!, this.b[0]!];
    const last = this.s.length - 1;
    this.swap(0, last);
    this.s.pop(), this.a.pop(), this.b.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < this.s.length && this.s[l]! > this.s[m]!) m = l;
      if (r < this.s.length && this.s[r]! > this.s[m]!) m = r;
      if (m === i) break;
      this.swap(i, m);
      i = m;
    }
    return top;
  }
  private swap(i: number, j: number) {
    [this.s[i], this.s[j]] = [this.s[j]!, this.s[i]!];
    [this.a[i], this.a[j]] = [this.a[j]!, this.a[i]!];
    [this.b[i], this.b[j]] = [this.b[j]!, this.b[i]!];
  }
}

export function averageLinkage(data: Int8Array, dims: number, knn: Knn, opts: LinkageOptions): LinkageResult {
  const n = Math.floor(data.length / dims);
  const sums: Float64Array[] = [];
  const size = new Int32Array(n).fill(1);
  const alive = new Uint8Array(n).fill(1);
  const adj: Set<number>[] = [];
  for (let i = 0; i < n; i++) {
    const s = new Float64Array(dims);
    for (let d = 0; d < dims; d++) s[d] = data[i * dims + d]! / 127;
    sums.push(s);
    adj.push(new Set());
  }
  const heap = new Heap();
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < knn.k; j++) {
      const t = knn.idx[i * knn.k + j]!;
      if (t === 0xffffffff) break;
      if (adj[i]!.has(t)) continue;
      adj[i]!.add(t);
      adj[t]!.add(i);
      const sim = knn.score[i * knn.k + j]!;
      if (sim >= opts.threshold) heap.push(sim, Math.min(i, t), Math.max(i, t));
    }
  }
  const avg = (a: number, b: number) => {
    const x = sums[a]!;
    const y = sums[b]!;
    let s = 0;
    for (let d = 0; d < dims; d++) s += x[d]! * y[d]!;
    return s / (size[a]! * size[b]!);
  };
  // Union-find from rows to the group (a surviving row id) they're in.
  const owner = new Int32Array(n);
  for (let i = 0; i < n; i++) owner[i] = i;
  const find = (x: number) => {
    while (owner[x] !== x) {
      owner[x] = owner[owner[x]!]!;
      x = owner[x]!;
    }
    return x;
  };
  while (heap.size) {
    const [sim, a, b] = heap.pop();
    if (!alive[a] || !alive[b] || sim < opts.threshold) continue;
    // Stale entry: the pair's similarity changed since it was pushed.
    const now = avg(a, b);
    if (Math.abs(now - sim) > 1e-9) {
      if (now >= opts.threshold) heap.push(now, a, b);
      continue;
    }
    // Join b into a (the bigger keeps its id).
    const [keep, gone] = size[a]! >= size[b]! ? [a, b] : [b, a];
    const sk = sums[keep]!;
    const sg = sums[gone]!;
    for (let d = 0; d < dims; d++) sk[d]! += sg[d]!;
    size[keep]! += size[gone]!;
    alive[gone] = 0;
    owner[gone] = keep;
    sums[gone] = new Float64Array(0);
    for (const c of adj[gone]!) {
      if (c === keep) continue;
      adj[c]!.delete(gone);
      adj[c]!.add(keep);
      adj[keep]!.add(c);
    }
    adj[keep]!.delete(gone);
    adj[gone] = new Set();
    for (const c of adj[keep]!) {
      const s = avg(keep, c);
      if (s >= opts.threshold) heap.push(s, Math.min(keep, c), Math.max(keep, c));
    }
  }
  const labels = new Int32Array(n).fill(-1);
  const strength = new Float32Array(n);
  const ids = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const g = find(i);
    if (size[g]! < opts.minClusterSize) continue;
    let id = ids.get(g);
    if (id === undefined) ids.set(g, (id = ids.size));
    labels[i] = id;
    // Strength: the row's similarity to its group's mean direction, relative to a perfect fit.
    const s = sums[g]!;
    let dot = 0;
    let norm = 0;
    for (let d = 0; d < dims; d++) (dot += (data[i * dims + d]! / 127) * s[d]!), (norm += s[d]! * s[d]!);
    strength[i] = Math.max(0, Math.min(1, dot / (Math.sqrt(norm) || 1)));
  }
  return { labels, strength, clusters: ids.size };
}
