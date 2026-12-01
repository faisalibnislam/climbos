// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The part of Node's Buffer that climbOS's packages use, for the Mac app's
// background window (docs/mac-architecture-plan.md stage 5): a Uint8Array with
// from/concat/alloc/byteLength/isBuffer and toString in utf8, base64,
// base64url, hex and latin1. Decoding is as lenient as Node's (either base64
// alphabet, missing padding, stray characters skipped). buffer.test.ts checks
// it against Node's Buffer byte for byte.

export type Encoding = "utf8" | "utf-8" | "base64" | "base64url" | "hex" | "latin1" | "binary" | "ascii";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const DECODE = new Int16Array(256).fill(-1);
for (let i = 0; i < 64; i++) {
  DECODE[B64.charCodeAt(i)] = i;
  DECODE[B64URL.charCodeAt(i)] = i;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

function norm(enc: string | undefined): Encoding {
  const e = (enc ?? "utf8").toLowerCase();
  if (e === "utf8" || e === "utf-8" || e === "base64" || e === "base64url" || e === "hex" || e === "latin1" || e === "binary" || e === "ascii") return e;
  throw new TypeError(`Unknown encoding: ${enc}`);
}

function decodeBase64(s: string): Uint8Array {
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let n = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 61) break; // "=" ends the data, as in Node
    const v = c < 256 ? DECODE[c]! : -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

function encodeBase64(b: Uint8Array, alphabet: string, pad: boolean): string {
  let out = "";
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const v = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
    out += alphabet[v >> 18]! + alphabet[(v >> 12) & 63]! + alphabet[(v >> 6) & 63]! + alphabet[v & 63]!;
  }
  if (i < b.length) {
    const v = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8);
    out += alphabet[v >> 18]! + alphabet[(v >> 12) & 63]!;
    if (i + 1 < b.length) out += alphabet[(v >> 6) & 63]!;
    if (pad) out += i + 1 < b.length ? "=" : "==";
  }
  return out;
}

function decodeHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length >> 1);
  let n = 0;
  for (let i = 0; i + 1 < s.length; i += 2) {
    const v = Number.parseInt(s.slice(i, i + 2), 16);
    if (Number.isNaN(v) || !/^[0-9a-fA-F]{2}$/.test(s.slice(i, i + 2))) break; // Node stops at the first bad pair
    out[n++] = v;
  }
  return out.subarray(0, n);
}

function encodeString(s: string, enc: Encoding): Uint8Array {
  switch (enc) {
    case "base64":
    case "base64url":
      return decodeBase64(s);
    case "hex":
      return decodeHex(s);
    case "latin1":
    case "binary":
    case "ascii": {
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
      return out;
    }
    default:
      return utf8Encoder.encode(s);
  }
}

// @ts-expect-error from() takes an encoding, as Node's Buffer.from does (its typings do the same by declaration merging).
export class PlatformBuffer extends Uint8Array {
  static override from(value: string | ArrayBuffer | ArrayLike<number> | Uint8Array, encOrOffset?: string | number, length?: number): PlatformBuffer {
    if (typeof value === "string") return PlatformBuffer.wrap(encodeString(value, norm(encOrOffset as string | undefined)));
    if (value instanceof ArrayBuffer) return new PlatformBuffer(value, (encOrOffset as number | undefined) ?? 0, length ?? value.byteLength - ((encOrOffset as number | undefined) ?? 0));
    const out = new PlatformBuffer(value.length);
    out.set(value as ArrayLike<number>);
    return out;
  }

  /** The same bytes as a PlatformBuffer, without copying. */
  static wrap(b: Uint8Array): PlatformBuffer {
    return new PlatformBuffer(b.buffer as ArrayBuffer, b.byteOffset, b.byteLength);
  }

  static alloc(size: number, fill = 0): PlatformBuffer {
    return new PlatformBuffer(size).fill(fill) as PlatformBuffer;
  }

  static allocUnsafe(size: number): PlatformBuffer {
    return new PlatformBuffer(size);
  }

  static isBuffer(v: unknown): v is PlatformBuffer {
    return v instanceof PlatformBuffer;
  }

  static isEncoding(enc: string): boolean {
    try {
      norm(enc);
      return true;
    } catch {
      return false;
    }
  }

  static byteLength(value: string | ArrayBuffer | Uint8Array, enc?: string): number {
    if (typeof value === "string") return encodeString(value, norm(enc)).length;
    return value.byteLength;
  }

  static concat(list: readonly Uint8Array[], total?: number): PlatformBuffer {
    const size = total ?? list.reduce((a, b) => a + b.length, 0);
    const out = new PlatformBuffer(size);
    let at = 0;
    for (const b of list) {
      if (at >= size) break;
      out.set(b.subarray(0, size - at), at);
      at += b.length;
    }
    return out;
  }

  override toString(enc?: string, start = 0, end = this.length): string {
    const b = this.subarray(start, end);
    switch (norm(enc)) {
      case "base64":
        return encodeBase64(b, B64, true);
      case "base64url":
        return encodeBase64(b, B64URL, false);
      case "hex": {
        let s = "";
        for (const x of b) s += x.toString(16).padStart(2, "0");
        return s;
      }
      case "latin1":
      case "binary": {
        let s = "";
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        return s;
      }
      case "ascii": {
        let s = "";
        for (const x of b) s += String.fromCharCode(x & 0x7f);
        return s;
      }
      default:
        return utf8Decoder.decode(b);
    }
  }

  equals(other: Uint8Array): boolean {
    if (other.length !== this.length) return false;
    for (let i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
    return true;
  }

  toJSON(): { type: "Buffer"; data: number[] } {
    return { type: "Buffer", data: [...this] };
  }

  write(s: string, offset = 0, enc?: string): number {
    const b = encodeString(s, norm(enc));
    const n = Math.min(b.length, this.length - offset);
    this.set(b.subarray(0, n), offset);
    return n;
  }

  readUInt32BE(offset = 0): number {
    return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(offset, false);
  }

  writeUInt32BE(value: number, offset = 0): number {
    new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(offset, value, false);
    return offset + 4;
  }
}

/** Bytes as a Buffer: Node's where it exists (the engine), this module's in the window. */
export function toBuffer(b: Uint8Array): Buffer {
  const B = (globalThis as { Buffer?: { from(a: ArrayBuffer, o: number, l: number): Buffer } }).Buffer;
  return (B ? B.from(b.buffer as ArrayBuffer, b.byteOffset, b.byteLength) : PlatformBuffer.wrap(b)) as unknown as Buffer;
}

/** Text or bytes as bytes (the shims' inputs, like Node's `update(data, encoding)`). */
export function bytesOf(data: string | ArrayBufferView | ArrayBuffer, enc?: string): Uint8Array {
  if (typeof data === "string") return encodeString(data, norm(enc));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Bytes in an encoding (Node's `digest(encoding)`, `toString(encoding)`). */
export function encodeBytes(b: Uint8Array, enc: string): string {
  return PlatformBuffer.wrap(b).toString(enc);
}
