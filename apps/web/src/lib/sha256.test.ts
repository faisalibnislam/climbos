import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fingerprint, sha256Hex } from "./sha256";

const node = (s: string) => createHash("sha256").update(s).digest("hex");

describe("sha256Hex", () => {
  it("matches node:crypto on edge lengths and non-ASCII text", () => {
    const cases = ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(65), "x".repeat(1000), "café ☕ 日本語 \u0000 end", "Mozilla/5.0 (Macintosh)"];
    for (const c of cases) expect(sha256Hex(c)).toBe(node(c));
  });

  it("matches the known test vector", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("fingerprint", () => {
  it("is the same as lib/ai.ts's: sorted ids, sha256, 32 hex", () => {
    const ids = ["b2", "a1", "c3"];
    expect(fingerprint(ids)).toBe(node("a1,b2,c3").slice(0, 32));
    expect(fingerprint([...ids].reverse())).toBe(fingerprint(ids));
  });
});
