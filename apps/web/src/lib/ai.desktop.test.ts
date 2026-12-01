import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fingerprint, sha256Hex } from "./ai.desktop";

describe("the window's sha256 (fingerprint without node:crypto)", () => {
  it("matches node:crypto for empty, short, multi-block and non-ASCII text", () => {
    for (const text of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "x".repeat(1000), "café ✓ 日本"]) {
      expect(sha256Hex(text)).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });

  it("gives the server's fingerprint for a set of ids, in any order", () => {
    expect(fingerprint(["b", "a", "c"])).toBe(createHash("sha256").update("a,b,c").digest("hex").slice(0, 32));
  });
});
