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

describe("a retest of a report a chat app made", () => {
  test("goes to the same kind of chat test when asked, uses credit only when chosen, and never by itself", async () => {
    const raw = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: { setup: Record<string, unknown>; analysis: { findings: { id: string }[] }; visits: { id: string }[] } };
    const made = { ...raw.run, setup: { ...raw.run.setup, visitorModel: "chat/Claude Desktop", reportModel: "chat/Claude Desktop", signedIn: false } };
    const { cloud } = await import("./cloud"), created: Record<string, unknown>[] = [];
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "shop.com", place: "mac", limit: 5 * DOLLAR, folder: null, body: JSON.stringify({ ...made, visits: [] }), visits: made.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "models.ofTeam") return { use: start.use };
      if (name === "runs.create") { created.push(args); return { uuid: args.uuid, status: "queued" }; }
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    const { retest } = await import("./tests"), finding = made.analysis.findings[0]!.id, w = { token: "t", team: "team1" as never, source: "web" as const };
    // Nothing chosen: refused, and nothing started.
    expect(await failure(retest(w, "r1", finding))).toMatch(/Claude Desktop made this report/);
    expect(created).toHaveLength(0);
    await retest(w, "r1", finding, { chat: "Claude Desktop" });
    expect(created[0]).toMatchObject({ source: "chat", place: "mac", chat: "Claude Desktop" });
    expect(JSON.parse(String(created[0]!.body)).setup).toMatchObject({ visitorModel: "chat/Claude Desktop", reportModel: "chat/Claude Desktop", parallelVisitors: 1 });
    await retest(w, "r1", finding, { credit: true });
    expect(created[1]).toMatchObject({ source: "web" });
    expect(created[1]!.chat).toBeUndefined();
    expect(JSON.parse(String(created[1]!.body)).setup).toMatchObject({ visitorModel: "claude-haiku-5-5", reportModel: "claude-haiku-5-5" });
  });
});
