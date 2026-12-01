import type { Knn } from "./vectors";

// HDBSCAN (Campello, Moulavi and Sander 2013; McInnes and Healy's
// accelerated version) on a k-nearest-neighbour graph: groups companies
// without being told how many groups there are, and leaves out companies that
// fit no group ("noise") instead of forcing them in.
//
//   1. core distance: how far a company is from its m-th nearest neighbour
//      (dense areas have small core distances);
//   2. mutual reachability between neighbours: max(core a, core b, distance);
//   3. a minimum spanning forest over those edges (Kruskal), whose merges
//      form the single-linkage tree;
//   4. the tree condensed to clusters of at least `minClusterSize`;
//   5. the clusters that last longest (excess of mass) are kept.
//
// Only the kNN edges are used, so it is O(n k log(n k)) after the neighbour
// search (src-tauri/src/models/knn.rs), not O(n^2). Parts of the graph with no
// edge between them join at infinite distance, at the root.

export type HdbscanOptions = {
  /** The neighbour whose distance is a company's core distance (HDBSCAN's min_samples, not counting itself). */
  minSamples: number;
  /** The smallest group worth naming. */
  minClusterSize: number;
  /** "eom" keeps the most persistent clusters (fewer, broader); "leaf" the finest ones. */
  selection?: "eom" | "leaf";
  /**
   * Rows whose membership strength is below this stay noise. HDBSCAN keeps
   * every row in a kept cluster's subtree, including rows that joined just
   * as the cluster split off (stray rows near a group); this leaves them out.
   */
  minStrength?: number;
};

export type HdbscanResult = {
  /** Cluster per row (0, 1, …), -1 for noise. */
  labels: Int32Array;
  /** How firmly a row belongs to its cluster, 0..1 (0 for noise). */
  strength: Float32Array;
  clusters: number;
};

/** Distances below this count as this: exact copies (same text) would otherwise last forever and win every selection. */
const MIN_DIST = 0.01;
const dist = (cos: number) => Math.max(MIN_DIST, 1 - cos);

export function hdbscan(n: number, knn: Knn, opts: HdbscanOptions): HdbscanResult {
  const { k, idx, score } = knn;
  const m = Math.max(1, Math.min(opts.minSamples, k));
  const mcs = Math.max(2, opts.minClusterSize);
  const labels = new Int32Array(n).fill(-1);
  const strength = new Float32Array(n);
  if (n < mcs) return { labels, strength, clusters: 0 };

  // 1. Core distances (a row with fewer than m neighbours is as far as it gets).
  const core = new Float64Array(n);
  for (let i = 0; i < n; i++) core[i] = idx[i * k + m - 1] === 0xffffffff ? Infinity : dist(score[i * k + m - 1]!);

  // 2. Mutual reachability edges, each pair once.
  const ea: number[] = [];
  const eb: number[] = [];
  const ew: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < k; j++) {
      const t = idx[i * k + j]!;
      if (t === 0xffffffff) break;
      // Keep i < t, or t's list doesn't have i (the graph isn't symmetric).
      if (t < i && hasNeighbour(knn, t, i)) continue;
      ea.push(i);
      eb.push(t);
      ew.push(Math.max(core[i]!, core[t]!, dist(score[i * k + j]!)));
    }
  }
  const order = new Uint32Array(ew.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  order.sort((x, y) => ew[x]! - ew[y]! || x - y);

  // 3. Kruskal: the merges in order of distance build the single-linkage tree.
  //    Nodes 0..n-1 are rows; n.. are merges (left, right, distance, size).
  const parent = new Int32Array(n);
  const top = new Int32Array(n); // the tree node currently standing for each union-find root
  for (let i = 0; i < n; i++) (parent[i] = i), (top[i] = i);
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const left = new Int32Array(Math.max(0, n - 1));
  const right = new Int32Array(Math.max(0, n - 1));
  const height = new Float64Array(Math.max(0, n - 1));
  const size = new Int32Array(Math.max(0, n - 1));
  const sizeOf = (node: number) => (node < n ? 1 : size[node - n]!);
  let merges = 0;
  const merge = (ra: number, rb: number, d: number) => {
    const node = n + merges;
    left[merges] = top[ra]!;
    right[merges] = top[rb]!;
    height[merges] = d;
    size[merges] = sizeOf(top[ra]!) + sizeOf(top[rb]!);
    merges++;
    parent[rb] = ra;
    top[ra] = node;
  };
  for (const e of order) {
    const ra = find(ea[e]!);
    const rb = find(eb[e]!);
    if (ra !== rb) merge(ra, rb, ew[e]!);
  }
  // Separate parts of the graph meet at the root, infinitely far apart.
  let first = -1;
  for (let i = 0; i < n; i++) {
    if (find(i) !== i) continue;
    if (first < 0) first = i;
    else merge(find(first), i, Infinity);
  }

  // 4. Condense: walk down from the root; a split where both sides have at least mcs rows makes two
  //    clusters, otherwise the smaller side's rows fall out of the cluster at that lambda (1 / distance).
  const root = n + merges - 1;
  type C = { parent: number; birth: number; children: number[]; stability: number; points: number[]; pointLambda: number[] };
  const cl: C[] = [{ parent: -1, birth: 0, children: [], stability: 0, points: [], pointLambda: [] }];
  const lambdaOf = (d: number) => (d === Infinity ? 0 : 1 / Math.max(MIN_DIST, d));
  const leaves = (node: number, out: number[]) => {
    const stack = [node];
    while (stack.length) {
      const x = stack.pop()!;
      if (x < n) out.push(x);
      else stack.push(left[x - n]!, right[x - n]!);
    }
    return out;
  };
  const fallOut = (c: number, node: number, lambda: number) => {
    for (const p of leaves(node, [])) {
      cl[c]!.points.push(p);
      cl[c]!.pointLambda.push(lambda);
    }
  };
  // (tree node, cluster it belongs to)
  const stack: [number, number][] = [[root, 0]];
  while (stack.length) {
    const [node, c] = stack.pop()!;
    if (node < n) {
      // A single row left in a cluster: it leaves when the cluster ends; treat as its own lambda (the last split).
      cl[c]!.points.push(node);
      cl[c]!.pointLambda.push(lambdaOf(MIN_DIST));
      continue;
    }
    const at = node - n;
    const lambda = lambdaOf(height[at]!);
    const l = left[at]!;
    const r = right[at]!;
    const big = (x: number) => sizeOf(x) >= mcs;
    if (big(l) && big(r)) {
      for (const child of [l, r]) {
        const id = cl.length;
        cl.push({ parent: c, birth: lambda, children: [], stability: 0, points: [], pointLambda: [] });
        cl[c]!.children.push(id);
        // The child's rows leave the parent at this lambda (counted in the parent's stability below).
        cl[c]!.stability += sizeOf(child) * (lambda - cl[c]!.birth);
        stack.push([child, id]);
      }
    } else {
      for (const child of [l, r]) {
        if (big(child)) stack.push([child, c]);
        else fallOut(c, child, lambda);
      }
    }
  }
  for (const c of cl) for (const lp of c.pointLambda) c.stability += Math.max(0, lp - c.birth);

  // 5. Select: children first; a cluster is kept when it is more stable than its kept descendants.
  const selected = new Uint8Array(cl.length);
  const best = new Float64Array(cl.length);
  for (let c = cl.length - 1; c >= 1; c--) {
    const kids = cl[c]!.children;
    const sumKids = kids.reduce((s, x) => s + best[x]!, 0);
    if (opts.selection === "leaf" ? kids.length === 0 : !kids.length || cl[c]!.stability >= sumKids) {
      selected[c] = 1;
      best[c] = cl[c]!.stability;
      // Deselect everything below.
      const down = [...kids];
      while (down.length) {
        const x = down.pop()!;
        selected[x] = 0;
        for (const ch of cl[x]!.children) down.push(ch);
      }
    } else best[c] = sumKids;
  }

  // Labels: every row in a kept cluster's subtree; strength is its lambda over the cluster's highest.
  let next = 0;
  for (let c = 1; c < cl.length; c++) {
    if (!selected[c]) continue;
    const label = next++;
    const rows: number[] = [];
    const lams: number[] = [];
    const walk = [c];
    while (walk.length) {
      const x = walk.pop()!;
      const cx = cl[x]!;
      // Loops, not spreads: a cluster can hold tens of thousands of rows (too many arguments for push(...)).
      for (let i = 0; i < cx.points.length; i++) (rows.push(cx.points[i]!), lams.push(cx.pointLambda[i]!));
      for (const ch of cx.children) walk.push(ch);
    }
    let maxL = 0;
    for (const v of lams) if (v > maxL) maxL = v;
    rows.forEach((p, i) => {
      const st = maxL > 0 ? Math.min(1, lams[i]! / maxL) : 1;
      if (st < (opts.minStrength ?? 0)) return;
      labels[p] = label;
      strength[p] = st;
    });
  }
  return { labels, strength, clusters: next };
}

function hasNeighbour(knn: Knn, row: number, target: number): boolean {
  for (let j = 0; j < knn.k; j++) {
    const t = knn.idx[row * knn.k + j]!;
    if (t === target) return true;
    if (t === 0xffffffff) return false;
  }
  return false;
}
