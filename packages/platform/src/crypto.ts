// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// node:crypto for the Mac app's background window, where Web Crypto is async
// and the packages need answers synchronously: the subset they use, with
// Node's interface, on @noble/hashes and @noble/ciphers (pure TypeScript,
// audited). Node itself resolves this module to crypto.node.ts (the
// built-in). crypto.test.ts checks every function against Node's output.

import { gcm } from "@noble/ciphers/aes.js";
import { hmac } from "@noble/hashes/hmac.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesOf, encodeBytes, toBuffer } from "./buffer";

type Data = string | ArrayBufferView | ArrayBuffer;
type HashFn = { create(): { update(b: Uint8Array): unknown; digest(): Uint8Array } };

const HASHES: Record<string, HashFn> = { sha256, sha512, sha1, md5 } as unknown as Record<string, HashFn>;

function hashFn(algorithm: string): HashFn {
  const h = HASHES[algorithm.toLowerCase()];
  if (!h) throw new Error(`Digest method not supported: ${algorithm}`);
  return h;
}

export type Hash = {
  update(data: Data, inputEncoding?: string): Hash;
  digest(): Buffer;
  digest(encoding: string): string;
};

function digester(h: { update(b: Uint8Array): unknown; digest(): Uint8Array }): Hash {
  let done = false;
  const self: Hash = {
    update(data: Data, enc?: string) {
      if (done) throw new Error("Digest already called");
      h.update(bytesOf(data, enc));
      return self;
    },
    digest: ((enc?: string) => {
      if (done) throw new Error("Digest already called");
      done = true;
      const out = h.digest();
      return enc ? encodeBytes(out, enc) : toBuffer(out);
    }) as Hash["digest"],
  };
  return self;
}

export function createHash(algorithm: string): Hash {
  return digester(hashFn(algorithm).create());
}

export function createHmac(algorithm: string, key: Data): Hash {
  return digester(hmac.create(hashFn(algorithm) as unknown as typeof sha256, bytesOf(key)));
}

/** Random bytes from the platform's CSPRNG (crypto.getRandomValues in the window). */
export function randomBytes(size: number): Buffer {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) globalThis.crypto.getRandomValues(out.subarray(i, Math.min(size, i + 65536)));
  return toBuffer(out);
}

export function randomUUID(): string {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = encodeBytes(b, "hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Constant-time comparison: the time depends only on the length, never on where the bytes differ. */
export function timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean {
  const x = bytesOf(a);
  const y = bytesOf(b);
  if (x.length !== y.length) throw new RangeError("Input buffers must have the same byte length");
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

// ---------------------------------------------------------------- AES-256-GCM, Node's streaming interface

const GCM_FAIL = "Unsupported state or unable to authenticate data";

function checkGcm(algorithm: string, key: Uint8Array, iv: Uint8Array) {
  if (algorithm.toLowerCase() !== "aes-256-gcm") throw new Error(`Cipher not supported here: ${algorithm} (only aes-256-gcm)`);
  if (key.length !== 32) throw new RangeError("Invalid key length");
  if (iv.length === 0) throw new Error("Invalid initialization vector");
}

export type CipherGCM = {
  setAAD(aad: ArrayBufferView): CipherGCM;
  update(data: Data, inputEncoding?: string): Buffer;
  update(data: Data, inputEncoding: string | undefined, outputEncoding: string): string;
  final(): Buffer;
  final(outputEncoding: string): string;
  getAuthTag(): Buffer;
};

export type DecipherGCM = {
  setAAD(aad: ArrayBufferView): DecipherGCM;
  setAuthTag(tag: ArrayBufferView): DecipherGCM;
  update(data: Data, inputEncoding?: string): Buffer;
  update(data: Data, inputEncoding: string | undefined, outputEncoding: string): string;
  final(): Buffer;
  final(outputEncoding: string): string;
};

/**
 * GCM can only encrypt or check a whole message at once here, so `update` keeps the input and
 * returns nothing, and `final` returns all of it: `concat([update(x), final()])`, the way every
 * caller uses it, gives exactly Node's bytes.
 */
export function createCipheriv(algorithm: string, key: ArrayBufferView, iv: ArrayBufferView): CipherGCM {
  const k = bytesOf(key);
  const n = bytesOf(iv);
  checkGcm(algorithm, k, n);
  const parts: Uint8Array[] = [];
  let aad: Uint8Array | undefined;
  let tag: Uint8Array | null = null;
  const out = (b: Uint8Array, enc?: string) => (enc ? encodeBytes(b, enc) : toBuffer(b));
  const self: CipherGCM = {
    setAAD(a) {
      aad = bytesOf(a).slice();
      return self;
    },
    update: ((data: Data, inEnc?: string, outEnc?: string) => {
      parts.push(bytesOf(data, inEnc).slice());
      return out(new Uint8Array(0), outEnc);
    }) as CipherGCM["update"],
    final: ((outEnc?: string) => {
      const sealed = gcm(k, n, aad).encrypt(concat(parts));
      tag = sealed.subarray(sealed.length - 16);
      return out(sealed.subarray(0, sealed.length - 16), outEnc);
    }) as CipherGCM["final"],
    getAuthTag() {
      if (!tag) throw new Error("Attempting to get auth tag in unsupported state");
      return toBuffer(tag);
    },
  };
  return self;
}

export function createDecipheriv(algorithm: string, key: ArrayBufferView, iv: ArrayBufferView): DecipherGCM {
  const k = bytesOf(key);
  const n = bytesOf(iv);
  checkGcm(algorithm, k, n);
  const parts: Uint8Array[] = [];
  let aad: Uint8Array | undefined;
  let tag: Uint8Array | null = null;
  const out = (b: Uint8Array, enc?: string) => (enc ? encodeBytes(b, enc) : toBuffer(b));
  const self: DecipherGCM = {
    setAAD(a) {
      aad = bytesOf(a).slice();
      return self;
    },
    setAuthTag(t) {
      const b = bytesOf(t);
      if (b.length < 4 || b.length > 16) throw new TypeError(`Invalid authentication tag length: ${b.length}`);
      tag = b.slice();
      return self;
    },
    update: ((data: Data, inEnc?: string, outEnc?: string) => {
      parts.push(bytesOf(data, inEnc).slice());
      return out(new Uint8Array(0), outEnc);
    }) as DecipherGCM["update"],
    final: ((outEnc?: string) => {
      if (!tag || tag.length !== 16) throw new Error(GCM_FAIL);
      let plain: Uint8Array;
      try {
        plain = gcm(k, n, aad).decrypt(concat([...parts, tag]));
      } catch {
        throw new Error(GCM_FAIL);
      }
      return out(plain, outEnc);
    }) as DecipherGCM["final"],
  };
  return self;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
