// Starting an audience test: how many groups may be asked for, and how the spending limit is split between them. Nothing here reaches the cloud.
import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(async (name: string) => { if (name === "runs.sets") return []; throw new Error(`Not reached in tests: ${name}`); }),
}));
const { audiencesOf, prepareAudiences } = await import("./tests");
const { DOLLAR } = await import("@climbos/cloud/money");

const who = { token: "t", team: null };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: "claude-haiku-5-5", report: "claude-haiku-5-5", prepare: "claude-haiku-5-5", situations: "claude-haiku-5-5", check: "claude-haiku-5-5" }, models: false } as unknown as Parameters<typeof prepareAudiences>[2];
const message = (work: () => unknown) => { try { work(); return null; } catch (e) { return (e as Error).message; } };
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);

describe("audience tests", () => {
  test("refuse more than six groups before looking any of them up", () => {
    expect(message(() => audiencesOf({ url: "https://example.com", sets: ["a", "b", "c", "d", "e", "f", "g"] }))).toBe("Choose at most 6 audiences.");
    expect(audiencesOf({ url: "https://example.com", sets: ["a", "b", "a"] })).toEqual(["a", "b"]);
    expect(audiencesOf({ url: "https://example.com", sets: ["a"] })).toBeNull();
  });

  test("the audiences' limits never add up to more than the limit asked for", async () => {
    const parts = await prepareAudiences(who, { url: "https://example.com", spendLimit: 0.25, count: 2 }, start, ["built-in", "built-in-2"]);
    expect(parts.map((p) => p.limit)).toEqual([0.12 * DOLLAR, 0.12 * DOLLAR]);
    expect(parts.reduce((sum, p) => sum + p.limit, 0)).toBeLessThanOrEqual(0.25 * DOLLAR);
    expect((await prepareAudiences(who, { url: "https://example.com", spendLimit: 0.3, count: 2 }, start, ["built-in", "built-in-2", "built-in"])).map((p) => p.limit)).toEqual([0.1 * DOLLAR, 0.1 * DOLLAR, 0.1 * DOLLAR]);
    // Too little for each audience to have the smallest limit of one test.
    expect(await failure(prepareAudiences(who, { url: "https://example.com", spendLimit: 0.15, count: 2 }, start, ["built-in", "built-in-2"]))).toMatch(/too low for 2 audiences/);
  });
});
