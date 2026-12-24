// Starting a test whose findings a second group of 3 confirms: who it picks, what it refuses and what the cloud is told. Nothing here reaches the cloud.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(),
}));
const { DOLLAR } = await import("@climbos/cloud/money"), { confirmCost } = await import("@/lib/more-cost"), { costsOf } = await import("@/lib/costs");
const { estimateConfirm } = await import("@climbos/engine");
const { audiencesOf, prepare, retest, startTest } = await import("./tests");
const { cloud } = await import("./cloud");

const ONE = "Confirming findings works with one test of one group.";
const who = { token: "t", team: null };
const use = { visitors: "claude-haiku-5-5", report: "claude-haiku-5-5", prepare: "claude-haiku-5-5", situations: "claude-haiku-5-5", check: "claude-haiku-5-5" };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const message = (work: () => unknown) => { try { work(); return null; } catch (e) { return (e as Error).message; } };
const newsletter = { url: "https://shop.example.com", quick: true, subject: { type: "newsletter" as const, title: "Spring picks", text: "<p>Hi</p>", fields: { format: "html", fromAddress: "news@shop.example.com" } } };
const created: Record<string, unknown>[] = [];

beforeEach(() => {
  created.length = 0;
  vi.mocked(cloud).mockClear();
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "runs.create") { created.push(args); return { uuid: args.uuid }; }
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});

describe("a test that confirms its findings", () => {
  test("a quick newsletter has 3 more people, none of them among the first group", async () => {
    const { setup } = await prepare(who, { ...newsletter, confirm: true }, start);
    expect(setup.personas).toHaveLength(3);
    expect(setup.confirm!.personas).toHaveLength(3);
    const first = new Set(setup.personas.map((p) => p.id));
    expect(setup.confirm!.personas.some((p) => first.has(p.id))).toBe(false);
    // Each has a picture of their own.
    expect(new Set([...setup.personas, ...setup.confirm!.personas].map((p) => p.face)).size).toBe(6);
  });

  test("without it, nothing changes", async () => {
    const { setup, limit } = await prepare(who, newsletter, start);
    expect(setup.confirm).toBeUndefined();
    expect(limit).toBe(6 * DOLLAR);
  });

  test("its usual spending limit makes room for the second group, on credit", async () => {
    const { limit } = await prepare(who, { ...newsletter, confirm: true }, start);
    expect(limit).toBe((6 + Math.ceil(confirmCost(costsOf(use as never)))) * DOLLAR);
    // Limits count credits for everyone, also a team whose own key pays.
    expect((await prepare(who, { ...newsletter, confirm: true }, { ...start, pays: "key" })).limit).toBe(limit);
    // A second group reading a deck reads for as long as the first.
    const deck = { url: "https://shop.example.com", quick: true, confirm: true, subject: { type: "proposal" as const, title: "Plan", text: "Our plan." } }, dear = { ...start, use: Object.fromEntries(Object.keys(use).map((k) => [k, "claude-opus-5-5"])) } as unknown as typeof start;
    expect((await prepare(who, deck, dear)).limit).toBe((12 + Math.ceil(confirmCost(costsOf(dear.use), { steps: 40 }))) * DOLLAR);
    // A limit that was asked for stays as asked.
    expect((await prepare(who, { ...newsletter, confirm: true, spendLimit: 3 }, start)).limit).toBe(3 * DOLLAR);
  });

  test("is refused with a comparison or an audience test", async () => {
    expect(await failure(prepare(who, { url: "https://shop.example.com", confirm: true, other: { url: "https://rival.example.com", relation: "competitor" } }, start))).toBe(ONE);
    expect(message(() => audiencesOf({ url: "https://shop.example.com", confirm: true, sets: ["built-in", "built-in-2"] }))).toBe(ONE);
    // One group is no audience test.
    expect(audiencesOf({ url: "https://shop.example.com", confirm: true, sets: ["built-in"] })).toBeNull();
  });

  test("is refused in plain words when the group has fewer than 3 people left who aren't in the test", async () => {
    const small = { url: "https://shop.example.com", confirm: true, count: 48 };
    expect(await failure(prepare(who, small, start))).toBe("Confirming findings needs 3 more people from this group who aren’t in the test already. Choose fewer visitors or a bigger group.");
    expect((await prepare(who, { ...small, count: 47 }, start)).setup.confirm!.personas).toHaveLength(3);
  });

  test("on This Mac only when the Mac app says it confirms findings", async () => {
    const NO_CONFIRM = "This Mac can’t confirm findings yet. Update climbOS, or run the test on climbOS servers.";
    const site = { url: "https://shop.example.com", confirm: true };
    expect(await failure(prepare({ ...who, place: "mac" }, site, start))).toBe(NO_CONFIRM);
    expect(await failure(prepare({ ...who, place: "mac", macEmails: true }, { ...newsletter, confirm: true }, start))).toBe(NO_CONFIRM);
    expect((await prepare({ ...who, place: "mac", macConfirm: true }, site, start)).setup.confirm!.personas).toHaveLength(3);
    // On climbOS servers it always works.
    expect((await prepare(who, site, start)).setup.confirm!.personas).toHaveLength(3);
  });

  test("the cloud is told about the 3 extra people", async () => {
    await startTest({ ...who, source: "web" }, { ...newsletter, confirm: true }, start);
    expect(created[0]!.visitors).toBe(6);
    const body = JSON.parse(created[0]!.body as string) as { setup: { confirm?: { personas: unknown[] } } };
    expect(body.setup.confirm!.personas).toHaveLength(3);
    await startTest({ ...who, source: "web" }, newsletter, start);
    expect(created[1]!.visitors).toBe(3);
  });

  test("a schedule refuses it before anything is looked up", async () => {
    const { custom } = await import("./actions");
    const asked = { url: "https://shop.example.com", confirm: true, team: null, every: "week", firstAt: 0, drop: 10 };
    expect(await failure(custom["schedules.create"]({ token: "t" } as never, asked as never))).toBe("Confirming findings works with a test started now.");
    expect(vi.mocked(cloud)).not.toHaveBeenCalled();
  });

  test("a retest of a confirmed test looks for its one problem without a second group", async () => {
    const raw = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: { setup: Record<string, unknown>; analysis: { findings: { id: string }[] }; visits: { id: string; persona: unknown }[] } };
    const before = { ...raw.run, setup: { ...raw.run.setup, confirm: { personas: [raw.run.visits[0]!.persona] } } };
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "example.com", place: "cloud", limit: DOLLAR, body: JSON.stringify(before), visits: before.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "runs.create") { created.push(args); return { uuid: args.uuid }; }
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    await retest({ ...who, source: "web" }, "abc", before.analysis.findings[0]!.id);
    expect((JSON.parse(created[0]!.body as string) as { setup: { confirm?: unknown } }).setup.confirm).toBeUndefined();
  });
});
