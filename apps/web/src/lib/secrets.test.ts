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

  it("binds a purpose as associated data", async () => {
    const { open, seal } = await import("./secrets");
    const s = seal("ck:cs", "connection:woocommerce");
    expect(s.startsWith("v2.")).toBe(true);
    expect(open(s, "connection:woocommerce")).toBe("ck:cs");
    expect(() => open(s, "cookie:bluesky-oauth")).toThrow();
    expect(() => open(s)).toThrow();
    expect(() => seal("x", "Bad Purpose!")).toThrow();
  });

  it("still opens older v1 values, with or without a purpose", async () => {
    const { open, seal } = await import("./secrets");
    const legacy = seal("old-token");
    expect(legacy.startsWith("v1.")).toBe(true);
    expect(open(legacy)).toBe("old-token");
    expect(open(legacy, "connection:woocommerce")).toBe("old-token");
  });
});

describe("the worker's copy (apps/worker/src/secrets.ts)", () => {
  it("opens what the web app seals, v1 and v2 with its purpose, and the other way round", async () => {
    const web = await import("./secrets");
    const worker = await import("../../../worker/src/secrets");
    const key = Buffer.from(process.env.CONNECTIONS_KEY!, "base64");
    const v2 = web.seal("woo keys", web.WOO_SECRET_PURPOSE);
    expect(worker.open(v2, key, "connection:woocommerce")).toBe("woo keys");
    expect(() => worker.open(v2, key)).toThrow(/purpose/);
    expect(() => worker.open(v2, key, "cookie:bluesky-oauth")).toThrow();
    expect(worker.open(web.seal("plain"), key)).toBe("plain");
    expect(worker.open(web.seal("plain"), key, "connection:woocommerce")).toBe("plain");
    expect(web.open(worker.seal("from worker", key, "connection:woocommerce"), web.WOO_SECRET_PURPOSE)).toBe("from worker");
    expect(web.open(worker.seal("v1 from worker", key))).toBe("v1 from worker");
    expect(() => worker.seal("x", key, "Bad Purpose!")).toThrow();
  });
});
