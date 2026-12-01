// Vectors for the local models: similarity, nearest neighbours, and a small
// on-disk-friendly vector index. The look-alike and meaning search over the
// Directory (stage 2) plugs into VectorIndex: today an exact int8 index that
// serialises to one buffer; the plan's HNSW (usearch or DuckDB VSS) can
// replace it behind the same interface when the Directory needs 1M+ rows.

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export type Neighbour = { index: number; score: number };

/** The k rows of `matrix` most similar to `v` (unit vectors: dot = cosine), best first. */
export function nearest(v: ArrayLike<number>, matrix: ArrayLike<number>[], k = 1): Neighbour[] {
  const top: Neighbour[] = [];
  for (let i = 0; i < matrix.length; i++) {
    const score = dot(v, matrix[i]!);
    if (top.length < k || score > top[top.length - 1]!.score) {
      top.push({ index: i, score });
      top.sort((a, b) => b.score - a.score);
      if (top.length > k) top.pop();
    }
  }
  return top;
}

export type VectorHit = { id: string; score: number };

export interface VectorIndex {
  readonly size: number;
  readonly dims: number;
  add(id: string, vector: ArrayLike<number>): void;
  remove(id: string): boolean;
  /** Best first; `filter` limits the candidates (the Directory's filters). */
  search(vector: ArrayLike<number>, k: number, filter?: (id: string) => boolean): VectorHit[];
  /** One buffer to save beside the Directory, read back with Int8VectorIndex.load. */
  save(): Uint8Array;
}

/**
 * Exact search over int8-quantised unit vectors: 384 bytes a company (0.4 GB
 * at 1M), a quarter of float32, with scores within about 1% of float32.
 */
export class Int8VectorIndex implements VectorIndex {
  private ids: string[] = [];
  private pos = new Map<string, number>();
  private data: Int8Array;
  constructor(readonly dims: number, capacity = 1024) {
    this.data = new Int8Array(dims * Math.max(1, capacity));
  }
  get size() {
    return this.ids.length;
  }
  add(id: string, vector: ArrayLike<number>) {
    if (vector.length !== this.dims) throw new Error(`Vectors here have ${this.dims} numbers, not ${vector.length}.`);
    let at = this.pos.get(id);
    if (at === undefined) {
      at = this.ids.length;
      if ((at + 1) * this.dims > this.data.length) {
        const grown = new Int8Array(this.data.length * 2);
        grown.set(this.data);
        this.data = grown;
      }
      this.ids.push(id);
      this.pos.set(id, at);
    }
    const o = at * this.dims;
    for (let i = 0; i < this.dims; i++) this.data[o + i] = Math.max(-127, Math.min(127, Math.round(vector[i]! * 127)));
  }
  remove(id: string) {
    const at = this.pos.get(id);
    if (at === undefined) return false;
    const last = this.ids.length - 1;
    if (at !== last) {
      this.data.copyWithin(at * this.dims, last * this.dims, (last + 1) * this.dims);
      const moved = this.ids[last]!;
      this.ids[at] = moved;
      this.pos.set(moved, at);
    }
    this.ids.pop();
    this.pos.delete(id);
    return true;
  }
  search(vector: ArrayLike<number>, k: number, filter?: (id: string) => boolean): VectorHit[] {
    const q = new Int16Array(this.dims);
    for (let i = 0; i < this.dims; i++) q[i] = Math.round(vector[i]! * 127);
    const top: VectorHit[] = [];
    let worst = -Infinity;
    for (let r = 0; r < this.ids.length; r++) {
      const id = this.ids[r]!;
      if (filter && !filter(id)) continue;
      let s = 0;
      const o = r * this.dims;
      for (let i = 0; i < this.dims; i++) s += q[i]! * this.data[o + i]!;
      if (top.length < k || s > worst) {
        top.push({ id, score: s });
        top.sort((a, b) => b.score - a.score);
        if (top.length > k) top.pop();
        worst = top[top.length - 1]!.score;
      }
    }
    return top.map((h) => ({ id: h.id, score: h.score / (127 * 127) }));
  }
  save(): Uint8Array {
    const ids = new TextEncoder().encode(JSON.stringify(this.ids));
    const head = new Uint32Array([0x31495643 /* "CVI1" */, this.dims, this.ids.length, ids.length]);
    const out = new Uint8Array(16 + ids.length + this.ids.length * this.dims);
    out.set(new Uint8Array(head.buffer), 0);
    out.set(ids, 16);
    out.set(new Uint8Array(this.data.buffer, this.data.byteOffset, this.ids.length * this.dims), 16 + ids.length);
    return out;
  }
  static load(buf: Uint8Array): Int8VectorIndex {
    const head = new Uint32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + 16));
    if (head[0] !== 0x31495643) throw new Error("Not a climbOS vector index.");
    const [, dims, count, idBytes] = head as unknown as [number, number, number, number];
    const ids = JSON.parse(new TextDecoder().decode(buf.subarray(16, 16 + idBytes))) as string[];
    const index = new Int8VectorIndex(dims, Math.max(count, 1));
    index.data.set(new Int8Array(buf.buffer, buf.byteOffset + 16 + idBytes, count * dims));
    index.ids = ids;
    ids.forEach((id, i) => index.pos.set(id, i));
    return index;
  }
}
