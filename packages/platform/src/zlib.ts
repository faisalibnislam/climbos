// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// node:zlib's synchronous calls for the Mac app's background window, on fflate.
// Node resolves this module to zlib.node.ts (the built-in). zlib.test.ts checks
// that these read Node's output back exactly, and Node reads theirs.

import { gunzipSync as fgunzip, gzipSync as fgzip, inflateSync as finflateRaw, unzlibSync, zlibSync } from "fflate";
import { bytesOf, toBuffer } from "./buffer";

type Data = string | ArrayBufferView | ArrayBuffer;
type Limits = { maxOutputLength?: number };

function capped(b: Uint8Array, opts: Limits): Buffer {
  if (opts.maxOutputLength !== undefined && b.length > opts.maxOutputLength) {
    throw Object.assign(new RangeError(`Cannot create a Buffer larger than ${opts.maxOutputLength} bytes`), { code: "ERR_BUFFER_TOO_LARGE" });
  }
  return toBuffer(b);
}

/** Every gzip member in turn, as Node does (concatenated .gz files read as one). */
export function gunzipSync(data: Data, opts: Limits = {}): Buffer {
  let rest = bytesOf(data);
  const parts: Uint8Array[] = [];
  while (rest.length >= 18 && rest[0] === 0x1f && rest[1] === 0x8b) {
    const out = fgunzip(rest);
    parts.push(out);
    const used = memberLength(rest);
    if (used <= 0 || used >= rest.length) break;
    rest = rest.subarray(used);
  }
  if (parts.length === 0) throw Object.assign(new Error("incorrect header check"), { code: "Z_DATA_ERROR" });
  return capped(parts.length === 1 ? parts[0]! : join(parts), opts);
}

export function gzipSync(data: Data, opts: { level?: number } = {}): Buffer {
  return toBuffer(fgzip(bytesOf(data), { level: (opts.level ?? 6) as 6, mtime: 0 }));
}

export function inflateRawSync(data: Data, opts: Limits = {}): Buffer {
  return capped(finflateRaw(bytesOf(data)), opts);
}

export function deflateSync(data: Data, opts: { level?: number } = {}): Buffer {
  return toBuffer(zlibSync(bytesOf(data), { level: (opts.level ?? 6) as 6 }));
}

export function inflateSync(data: Data, opts: Limits = {}): Buffer {
  return capped(unzlibSync(bytesOf(data)), opts);
}

/** Where one gzip member ends: re-inflate to find the deflate stream's end, then the 8-byte trailer. */
function memberLength(b: Uint8Array): number {
  const flags = b[3]!;
  let at = 10;
  if (flags & 4) at += 2 + (b[10]! | (b[11]! << 8));
  if (flags & 8) while (at < b.length && b[at++] !== 0);
  if (flags & 16) while (at < b.length && b[at++] !== 0);
  if (flags & 2) at += 2;
  const end = deflateEnd(b.subarray(at));
  return end < 0 ? -1 : at + end + 8;
}

/** The length of the raw deflate stream at the start of `b`, found by inflating it (fflate stops at its end). */
function deflateEnd(b: Uint8Array): number {
  // fflate doesn't report how much input it used; a binary search on the shortest prefix that inflates
  // to the full output is exact and only runs for multi-member files, which are rare.
  const full = finflateRaw(b);
  let lo = 1;
  let hi = b.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    let ok = false;
    try {
      ok = finflateRaw(b.subarray(0, mid)).length === full.length;
    } catch {
      ok = false;
    }
    if (ok) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
