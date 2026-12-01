// Company vectors for topic groups and look-alikes, stored compactly: e5's
// 384 numbers as int8 (x * 127, rounded), 384 bytes a company. That is a
// quarter of float32 and half of float16, cosine scores stay within ~0.01 of
// float32 (measured in topics.test.ts and the quality gate), and the shell's
// nearest-neighbour search (src-tauri/src/models/knn.rs) works on int8
// directly. Browser-safe: no Node modules (Buffer is used only when present).

export const TOPIC_DIMS = 384;
const SCALE = 127;

export function quantize(v: ArrayLike<number>): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = Math.max(-127, Math.min(127, Math.round(v[i]! * SCALE)));
  return out;
}

/** Cosine of two int8 unit vectors stored at offsets in their arrays. */
export function cosI8(a: Int8Array, ao: number, b: Int8Array, bo: number, dims = TOPIC_DIMS): number {
  let s = 0;
  for (let i = 0; i < dims; i++) s += a[ao + i]! * b[bo + i]!;
  return s / (SCALE * SCALE);
}

/** For a Postgres bytea parameter (works through PGlite and node-postgres alike). */
export function toByteaHex(v: Int8Array | Uint8Array): string {
  const u = v instanceof Uint8Array ? v : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  let s = "\\x";
  for (let i = 0; i < u.length; i++) s += HEX[u[i]!]!;
  return s;
}
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** A bytea as the database hands it back: bytes (PGlite, node-postgres) or "\x…" hex (PostgREST). */
export function fromBytea(v: unknown): Int8Array | null {
  if (v instanceof Uint8Array) return new Int8Array(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === "string" && v.startsWith("\\x")) {
    const n = (v.length - 2) >> 1;
    const out = new Int8Array(n);
    for (let i = 0; i < n; i++) out[i] = parseInt(v.slice(2 + 2 * i, 4 + 2 * i), 16) << 24 >> 24;
    return out;
  }
  return null;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function toBase64(bytes: Uint8Array): string {
  const B = (globalThis as { Buffer?: { from(b: ArrayBufferLike, o: number, l: number): { toString(e: string): string } } }).Buffer;
  if (B) return B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  const parts: string[] = [];
  let s = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    s += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
    if (s.length > 65_536) (parts.push(s), (s = ""));
  }
  if (i < bytes.length) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8);
    s += B64[n >> 18]! + B64[(n >> 12) & 63]! + (i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=") + "=";
  }
  parts.push(s);
  return parts.join("");
}

export function fromBase64(s: string): Uint8Array {
  const B = (globalThis as { Buffer?: { from(s: string, e: string): Uint8Array } }).Buffer;
  if (B) {
    const b = B.from(s, "base64");
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  }
  const clean = s.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_INDEX[clean.charCodeAt(i)]!, b = B64_INDEX[clean.charCodeAt(i + 1)]!;
    const c = i + 2 < clean.length ? B64_INDEX[clean.charCodeAt(i + 2)]! : 0;
    const d = i + 3 < clean.length ? B64_INDEX[clean.charCodeAt(i + 3)]! : 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = n >> 16;
    if (i + 2 < clean.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < clean.length) out[o++] = n & 255;
  }
  return out;
}

/** Each row's k nearest other rows (indices and cosines, n * k, best first; padded with 0xffffffff and -1). */
export type Knn = { k: number; idx: Uint32Array; score: Float32Array };

/**
 * The same exact search as the shell's models.knn, in TypeScript: used where
 * the shell isn't (tests, the quality gate's checks) and for small workspaces,
 * where sending the vectors costs more than the search. Same tie order.
 */
export function knnExact(data: Int8Array, dims: number, k: number): Knn {
  const n = Math.floor(data.length / dims);
  const idx = new Uint32Array(n * k).fill(0xffffffff);
  const score = new Float32Array(n * k).fill(-1);
  const topS = new Int32Array(k);
  const topI = new Uint32Array(k);
  for (let r = 0; r < n; r++) {
    let len = 0;
    const ro = r * dims;
    for (let j = 0; j < n; j++) {
      if (j === r) continue;
      const jo = j * dims;
      let s = 0;
      for (let d = 0; d < dims; d++) s += data[ro + d]! * data[jo + d]!;
      if (len === k && s <= topS[k - 1]!) continue;
      let at = len < k ? len : k - 1;
      while (at > 0 && (topS[at - 1]! < s || (topS[at - 1] === s && topI[at - 1]! > j))) {
        if (at < k) (topS[at] = topS[at - 1]!), (topI[at] = topI[at - 1]!);
        at--;
      }
      topS[at] = s;
      topI[at] = j;
      if (len < k) len++;
    }
    for (let m = 0; m < len; m++) {
      idx[r * k + m] = topI[m]!;
      score[r * k + m] = topS[m]! / (SCALE * SCALE);
    }
  }
  return { k, idx, score };
}

/**
 * Vectors with their mean taken away, back to unit length. e5's vectors all
 * point roughly the same way (cosines of unrelated companies sit around 0.75),
 * which squeezes the differences that matter; centring on the workspace's
 * mean spreads them out (the quality gate measures the gain). Returns the
 * mean too, so a later vector can be centred the same way.
 */
export function centre(data: Int8Array, dims: number, mean?: Float32Array): { data: Int8Array; mean: Float32Array } {
  const n = Math.floor(data.length / dims);
  let m = mean;
  if (!m) {
    const sum = new Float64Array(dims);
    for (let r = 0; r < n; r++) for (let d = 0; d < dims; d++) sum[d]! += data[r * dims + d]!;
    m = new Float32Array(dims);
    for (let d = 0; d < dims; d++) m[d] = n ? sum[d]! / n / SCALE : 0;
  }
  const out = new Int8Array(n * dims);
  const row = new Float64Array(dims);
  for (let r = 0; r < n; r++) {
    let norm = 0;
    for (let d = 0; d < dims; d++) {
      const x = data[r * dims + d]! / SCALE - m[d]!;
      row[d] = x;
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dims; d++) out[r * dims + d] = Math.max(-127, Math.min(127, Math.round((row[d]! / norm) * SCALE)));
  }
  return { data: out, mean: m };
}

/** Means for centring: one over everything, and one per group (language) with at least minGroup rows. */
export type CentreMeans = { all: Float32Array; by: Record<string, Float32Array> };

/** The means centreBy uses, from int8 rows and each row's group. */
export function centreMeans(data: Int8Array, dims: number, groups: readonly string[], minGroup = 8): CentreMeans {
  const all = centre(data.subarray(0, 0), dims).mean;
  const sums = new Map<string, { sum: Float64Array; n: number }>();
  const total = new Float64Array(dims);
  const n = Math.floor(data.length / dims);
  for (let r = 0; r < n; r++) {
    const g = groups[r] ?? "";
    let s = sums.get(g);
    if (!s) sums.set(g, (s = { sum: new Float64Array(dims), n: 0 }));
    s.n++;
    for (let d = 0; d < dims; d++) {
      const x = data[r * dims + d]! / SCALE;
      s.sum[d]! += x;
      total[d]! += x;
    }
  }
  for (let d = 0; d < dims; d++) all[d] = n ? total[d]! / n : 0;
  const by: Record<string, Float32Array> = {};
  for (const [g, s] of sums) if (g && s.n >= minGroup) by[g] = Float32Array.from(s.sum, (x) => x / s.n);
  return { all, by };
}

/**
 * Each row centred on its group's mean (its language's, when that language has
 * enough companies), else on the overall mean. Multilingual e5 still places
 * texts in one language near each other; taking each language's own mean
 * away leaves what the companies do (the quality gate measures it).
 */
export function centreBy(data: Int8Array, dims: number, groups: readonly string[], means: CentreMeans): Int8Array {
  const n = Math.floor(data.length / dims);
  const out = new Int8Array(n * dims);
  for (let r = 0; r < n; r++) {
    const m = means.by[groups[r] ?? ""] ?? means.all;
    out.set(centre(data.subarray(r * dims, (r + 1) * dims), dims, m).data, r * dims);
  }
  return out;
}
