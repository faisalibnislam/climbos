import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

beforeAll(() => {
  process.env.CONNECTIONS_KEY = Buffer.alloc(32, 7).toString("base64");
});

describe("seal / open", () => {
  it("round-trips and never leaves the plain text in the output", async () => {
    const { open, seal } = await import("./secrets");
    const s = seal("refresh-token-123");
    expect(s).not.toContain("refresh-token-123");
    expect(open(s)).toBe("refresh-token-123");
    expect(seal("x")).not.toBe(seal("x"));
  });

  it("rejects tampered ciphertext", async () => {
    const { open, seal } = await import("./secrets");
    const parts = seal("abc").split(".");
    parts[3] = Buffer.from("zzz").toString("base64url");
    expect(() => open(parts.join("."))).toThrow();
  });
});
