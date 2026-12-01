// The background window's shims (crypto.ts, zlib.ts, buffer.ts, net.ts) against Node's own
// built-ins, byte for byte: Node is the reference, the shims must give the same answers.
import * as nodeCrypto from "node:crypto";
import * as nodeNet from "node:net";
import * as nodeZlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { PlatformBuffer } from "./buffer";
import * as web from "./crypto";
import * as net from "./net";
import * as zlib from "./zlib";

const rand = (n: number) => new Uint8Array(nodeCrypto.randomBytes(n));
const same = (a: Uint8Array, b: Uint8Array) => expect(Buffer.from(a).toString("hex")).toBe(Buffer.from(b).toString("hex"));

const TEXTS = ["", "a", "climbOS", "héllo wörld ✓ 🧗", "x".repeat(1000), "line\r\nbreak\u0000nul"];
const ENCODINGS = ["hex", "base64", "base64url", "latin1"] as const;

describe("Buffer subset", () => {
  it("encodes and decodes like Node's Buffer", () => {
    for (const n of [0, 1, 2, 3, 4, 5, 31, 32, 33, 255, 1024]) {
      const bytes = rand(n);
      for (const enc of [...ENCODINGS, "utf8"] as const) {
        expect(PlatformBuffer.from(bytes).toString(enc)).toBe(Buffer.from(bytes).toString(enc));
        const text = Buffer.from(bytes).toString(enc);
        same(PlatformBuffer.from(text, enc), Buffer.from(text, enc));
      }
    }
    for (const t of TEXTS) {
      same(PlatformBuffer.from(t), Buffer.from(t));
      same(PlatformBuffer.from(t, "utf8"), Buffer.from(t, "utf8"));
      expect(PlatformBuffer.byteLength(t)).toBe(Buffer.byteLength(t));
      expect(PlatformBuffer.from(t).toString()).toBe(Buffer.from(t).toString());
    }
  });

  it("decodes sloppy base64 the way Node does", () => {
    for (const s of ["aGVsbG8", "aGVsbG8=", "aGVs bG8=\n", "a-_b", "a+/b", "Zm9v=YmFy", "!!Zm9v", "Zg", "Z", "aGVsbG8==="]) {
      same(PlatformBuffer.from(s, "base64"), Buffer.from(s, "base64"));
      same(PlatformBuffer.from(s, "base64url"), Buffer.from(s, "base64url"));
    }
    for (const s of ["", "0", "00ff", "00fg11", "ABCDEF", "abc"]) same(PlatformBuffer.from(s, "hex"), Buffer.from(s, "hex"));
  });

  it("concat, equals, alloc and subarray keep Buffer's behaviour", () => {
    const parts = [rand(3), rand(0), rand(7)];
    same(PlatformBuffer.concat(parts), Buffer.concat(parts));
    same(PlatformBuffer.concat(parts, 5), Buffer.concat(parts, 5));
    expect(PlatformBuffer.from("abc").equals(PlatformBuffer.from("abc"))).toBe(true);
    expect(PlatformBuffer.from("abc").equals(PlatformBuffer.from("abd"))).toBe(false);
    same(PlatformBuffer.alloc(4, 7), Buffer.alloc(4, 7));
    expect(PlatformBuffer.from("hello").subarray(1, 3)).toBeInstanceOf(PlatformBuffer);
    expect(PlatformBuffer.from("hello").subarray(1, 3).toString()).toBe("el");
    expect(JSON.stringify(PlatformBuffer.from([1, 2]))).toBe(JSON.stringify(Buffer.from([1, 2])));
  });
});

describe("crypto", () => {
  it("hashes and HMACs equal Node's in every output encoding", () => {
    for (const alg of ["sha256", "md5", "sha1", "sha512"]) {
      for (const t of [...TEXTS, rand(100), rand(4096)]) {
        for (const enc of ["hex", "base64", "base64url"] as const) {
          expect(web.createHash(alg).update(t).digest(enc)).toBe(nodeCrypto.createHash(alg).update(t).digest(enc));
          expect(web.createHmac(alg, "k3y").update(t).digest(enc)).toBe(nodeCrypto.createHmac(alg, "k3y").update(t).digest(enc));
          const key = rand(64);
          expect(web.createHmac(alg, key).update(t).digest(enc)).toBe(nodeCrypto.createHmac(alg, key).update(t).digest(enc));
        }
        same(web.createHash(alg).update(t).digest(), nodeCrypto.createHash(alg).update(t).digest());
      }
    }
    // Several updates, and text in other encodings.
    expect(web.createHash("sha256").update("a").update("bc").digest("hex")).toBe(nodeCrypto.createHash("sha256").update("abc").digest("hex"));
    expect(web.createHash("sha256").update("616263", "hex").digest("hex")).toBe(nodeCrypto.createHash("sha256").update("abc").digest("hex"));
    expect(() => web.createHash("sha3-999")).toThrow(/not supported/);
  });

  it("random values have the right shape", () => {
    expect(web.randomBytes(33).length).toBe(33);
    expect(web.randomBytes(16).toString("hex")).toMatch(/^[0-9a-f]{32}$/);
    expect(web.randomUUID()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(web.randomBytes(16).equals(web.randomBytes(16))).toBe(false);
  });

  it("timingSafeEqual answers as Node's, including the length error", () => {
    const a = rand(32);
    const b = new Uint8Array(a);
    expect(web.timingSafeEqual(a, b)).toBe(nodeCrypto.timingSafeEqual(a, b));
    b[31] = b[31]! ^ 1;
    expect(web.timingSafeEqual(a, b)).toBe(false);
    expect(nodeCrypto.timingSafeEqual(a, b)).toBe(false);
    expect(() => web.timingSafeEqual(a, rand(31))).toThrow(RangeError);
    expect(() => nodeCrypto.timingSafeEqual(a, rand(31))).toThrow(RangeError);
  });

  it("AES-256-GCM seals exactly as Node does and opens Node's sealed values", () => {
    for (const plain of TEXTS) {
      for (const aad of [null, Buffer.from("climbos/connection:woocommerce")]) {
        const key = rand(32);
        const iv = rand(12);
        const n = nodeCrypto.createCipheriv("aes-256-gcm", key, iv);
        if (aad) n.setAAD(aad);
        const nodeBody = Buffer.concat([n.update(plain, "utf8"), n.final()]);
        const nodeTag = n.getAuthTag();
        const w = web.createCipheriv("aes-256-gcm", key, iv);
        if (aad) w.setAAD(aad);
        const webBody = Buffer.concat([w.update(plain, "utf8"), w.final()]);
        same(webBody, nodeBody);
        same(w.getAuthTag(), nodeTag);
        // The window opens what Node sealed, and Node opens what the window sealed.
        const d = web.createDecipheriv("aes-256-gcm", key, iv);
        if (aad) d.setAAD(aad);
        d.setAuthTag(nodeTag);
        expect(Buffer.concat([d.update(nodeBody), d.final()]).toString("utf8")).toBe(plain);
        const nd = nodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
        if (aad) nd.setAAD(aad);
        nd.setAuthTag(w.getAuthTag());
        expect(Buffer.concat([nd.update(webBody), nd.final()]).toString("utf8")).toBe(plain);
      }
    }
  });

  it("AES-256-GCM refuses a wrong tag, key or associated data with Node's message", () => {
    const key = rand(32);
    const iv = rand(12);
    const c = nodeCrypto.createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from("climbos/a"));
    const body = Buffer.concat([c.update("secret"), c.final()]);
    const tag = c.getAuthTag();
    const open = (k: Uint8Array, a: string, t: Uint8Array) => () => {
      const d = web.createDecipheriv("aes-256-gcm", k, iv);
      d.setAAD(Buffer.from(a));
      d.setAuthTag(t);
      return Buffer.concat([d.update(body), d.final()]).toString();
    };
    expect(open(key, "climbos/a", tag)()).toBe("secret");
    expect(open(key, "climbos/b", tag)).toThrow("Unsupported state or unable to authenticate data");
    expect(open(rand(32), "climbos/a", tag)).toThrow("Unsupported state or unable to authenticate data");
    const bad = new Uint8Array(tag);
    bad[0] = bad[0]! ^ 1;
    expect(open(key, "climbos/a", bad)).toThrow("Unsupported state or unable to authenticate data");
    expect(() => web.createCipheriv("aes-128-cbc", rand(16), iv)).toThrow(/only aes-256-gcm/);
  });
});

describe("zlib", () => {
  const inputs = [new Uint8Array(0), Buffer.from("hello hello hello"), rand(10_000), Buffer.from("climbOS ".repeat(50_000))];

  it("reads Node's gzip and raw deflate back exactly", () => {
    for (const x of inputs) {
      same(zlib.gunzipSync(nodeZlib.gzipSync(x)), x);
      same(zlib.inflateRawSync(nodeZlib.deflateRawSync(x)), x);
      same(zlib.inflateSync(nodeZlib.deflateSync(x)), x);
    }
  });

  it("writes gzip Node reads back exactly", () => {
    for (const x of inputs) {
      same(nodeZlib.gunzipSync(zlib.gzipSync(x)), x);
      same(nodeZlib.inflateSync(zlib.deflateSync(x)), x);
    }
  });

  it("reads concatenated gzip members as Node does", () => {
    const joined = Buffer.concat([nodeZlib.gzipSync("first "), nodeZlib.gzipSync("second "), nodeZlib.gzipSync(rand(3000))]);
    same(zlib.gunzipSync(joined), nodeZlib.gunzipSync(joined));
  });

  it("keeps maxOutputLength and refuses what isn't gzip", () => {
    const big = nodeZlib.gzipSync(Buffer.alloc(100_000));
    expect(() => zlib.gunzipSync(big, { maxOutputLength: 1000 })).toThrow(RangeError);
    expect(() => nodeZlib.gunzipSync(big, { maxOutputLength: 1000 })).toThrow(RangeError);
    expect(() => zlib.gunzipSync(Buffer.from("not gzip at all, really"))).toThrow();
  });
});

describe("net", () => {
  const CORPUS = [
    "1.2.3.4", "0.0.0.0", "255.255.255.255", "256.1.1.1", "01.2.3.4", "1.2.3", "1.2.3.4.5", "1.2.3.-4", " 1.2.3.4", "1.2.3.4 ",
    "::", "::1", "1::", "fe80::1", "fe80::1%en0", "fe80::1%", "2001:db8::8a2e:370:7334", "2001:0db8:0000:0000:0000:ff00:0042:8329",
    "::ffff:192.168.1.1", "::ffff:999.1.1.1", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7::", "1::2::3", ":1:2:3:4:5:6:7",
    "12345::", "g::1", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:6:7:1.2.3.4", "::1.2.3.4", "[::1]", "localhost", "example.com", "", "1.2.3.04",
    "100.64.0.1", "169.254.169.254", "::ffff:7f00:1", "64:ff9b::1.2.3.4", "fc00::", "ff02::1",
  ];
  it("isIP, isIPv4 and isIPv6 agree with Node on every case", () => {
    for (const s of CORPUS) {
      expect([s, net.isIP(s)]).toEqual([s, nodeNet.isIP(s)]);
      expect([s, net.isIPv4(s)]).toEqual([s, nodeNet.isIPv4(s)]);
      expect([s, net.isIPv6(s)]).toEqual([s, nodeNet.isIPv6(s)]);
    }
  });
});
