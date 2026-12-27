// Starting what is met part by part on a Mac: only with an app that said it plays it, with versions one after another, and what a chat app can't read is told in one sentence. Nothing reaches the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { pieces, sections, type Material, type Setup } from "@climbos/engine";
import { MATERIAL } from "@climbos/cloud/uploads";

vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
const { DOLLAR, SERVER } = await import("@climbos/cloud/money"), { startTest, startAudiences } = await import("./tests"), { cloud } = await import("./cloud"), { custom } = await import("./actions"), { teamFor } = await import("./early");

type Input = Parameters<typeof startTest>[1];
const MODEL = "claude-opus-5-6", use = { people: MODEL, visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL, questions: MODEL, translate: MODEL }, start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use, models: false, pays: "credit" } as unknown as Parameters<typeof startTest>[2];
const mac = { token: "t", team: "team1" as never, source: "mac" as const, place: "mac" as const, macScreenReader: true }, chat = { ...mac, source: "chat" as const, chat: "Claude Desktop" };
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const uploads = new Map<string, Uint8Array>(), made: Record<string, unknown>[] = [];
const text = (words: number) => { const line = "The lorry left the yard before anyone was awake and nobody asked where it went. "; return Array.from({ length: Math.ceil(words / 150) }, () => line.repeat(10).trim()).join("\n\n"); };
const put = (id: string, words: number) => { const p = pieces(sections(text(words), "novel"), "novel"), m: Material = { v: 1, unit: "words", length: p.at(-1)!.to, pieces: p }; uploads.set(id, new TextEncoder().encode(JSON.stringify(m))); return id; };
const story = (id: string) => ({ type: "story", title: `Salt Road ${id}`, files: [id], fields: { form: "novel" } }), asked = (id: string, more: object = {}): Input => ({ url: "https://saltroad.example", count: 5, subject: story(id), ...more }) as Input;

beforeEach(() => {
  uploads.clear(); made.length = 0;
  vi.stubGlobal("fetch", async (url: string | URL) => new Response(uploads.get(String(url).split("/").at(-1)!) as BodyInit));
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    if (name === "runs.sets") return [];
    if (name === "teams.get") return { ...start, role: "member", pays: "credit" };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "models.listening") return { ready: true, links: true, model: "gemini-3.8-flash" };
    if (name === "projects.names") return { names: [], last: { any: null, types: [] } };
    const known = (args.ids as string[] | undefined)?.filter((id) => uploads.has(id));
    if (name === "assets.info") return known!.map((id) => ({ id, name: "material.json", mime: MATERIAL, size: uploads.get(id)!.byteLength }));
    if (name === "assets.sources") return known!.map((id) => ({ id, mime: MATERIAL, url: `https://files.invalid/${id}` }));
    if (name === "runs.create" || name === "studies.create") { made.push(args); return { uuid: args.uuid, status: "queued", runs: [] }; }
    throw new Error(`${name} isn't asked`);
  }) as never);
});

describe("a work on a Mac", () => {
  test("starts there only when the app said that it plays it", async () => {
    put("a", 2000);
    expect(await failure(startTest({ ...mac, macMore: true }, asked("a"), start))).toBe("This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.");
    expect(made).toEqual([]);
    await startTest({ ...mac, macReads: true }, asked("a"), start);
    expect(made[0]).toMatchObject({ place: "mac", source: "mac" });
  });
  test("is played by a chat app, which then answers for everything", async () => {
    put("a", 2000);
    await startTest({ ...chat, macReads: true }, asked("a"), start);
    const { setup } = JSON.parse(made[0]!.body as string) as { setup: Setup };
    expect([made[0]!.source, made[0]!.chat, setup.visitorModel, setup.reportModel, setup.prepareModel]).toEqual(["chat", "Claude Desktop", ...Array(3).fill("chat/Claude Desktop")]);
  });
  test("may have versions, which wait for each other there. Those of other kinds stay on the servers", async () => {
    put("a", 2000); put("b", 2500);
    for (const who of [mac, chat]) {
      made.length = 0;
      expect(await failure(startTest({ ...who, macSocial: true }, asked("a", { versions: [story("b")] }), start))).toMatch(/climbOS servers/);
      await startTest({ ...who, macReads: true }, asked("a", { versions: [story("b")] }), start);
      expect(made[0]).toMatchObject({ place: "mac", other: { relation: "versions" } });
    }
    const ad = { type: "socialAd", title: "Kettles", text: "Tea.", files: [], fields: { feed: "photo", name: "Larkfield" } };
    expect(await failure(startTest({ ...mac, macReads: true, macSocial: true }, { url: "https://x.example", subject: ad, versions: [{ ...ad, text: "Coffee." }] } as Input, start))).toBe("A comparison of versions runs on climbOS servers.");
  });
  test("over 40,000 words isn't handed to a chat app, and paid Claude takes it", async () => {
    put("a", 45_000);
    expect(await failure(startTest({ ...chat, macReads: true }, asked("a"), start))).toMatch(/^A chat app reads up to 40,000 words, and this text has 4\d,\d{3}\. Let climbOS’s own Claude read it, on credits\.$/);
    expect(await failure(startAudiences({ ...chat, macReads: true }, asked("a") as never, start, ["built-in", "journalists"]))).toMatch(/^A chat app reads up to/);
    await startTest({ ...mac, macReads: true }, asked("a"), start);
    expect(made).toHaveLength(1);
  });
});

describe("what it takes on a Mac", () => {
  const ask = (more: object, agent = "x") => ({ token: "t", request: new Request("https://climbos.test", { headers: { "user-agent": agent } }), ...more }) as never;
  test("is estimated without the servers' part, but for listening", async () => {
    const of = (more: object) => custom["tests.readingCost"](ask({}), { team: "team1" as never, type: "story", form: "novel", looks: false, works: [[{ bytes: 5000 }, { bytes: 5000 }]], ...more } as never) as Promise<{ likely: { base: number; each: number }; most: { base: number; each: number }; listening?: number }[]>;
    const [there] = await of({}), [here] = await of({ mac: true });
    // Two parts and the closing questions: three requests for each reader.
    expect(there!.most.each - here!.most.each).toBeCloseTo((3 * 2 * SERVER) / DOLLAR, 9);
    expect(there!.most.base).toBeGreaterThan(here!.most.base);
    const film = { type: "video", form: "youtube", seconds: [30] }, [a] = await of(film), [b] = await of({ ...film, mac: true });
    expect(a!.listening).toBe(b!.listening); expect(a!.listening).toBeGreaterThan(0);
  });
  test("is told to the Mac app beside the usual, and to no browser", async () => {
    const web = await teamFor("t", "team1" as never), app = await teamFor("t", "team1" as never, true);
    expect(web).not.toHaveProperty("macCosts");
    expect(app.costs).toEqual(web.costs);
    expect(app.macCosts!.each[6]!).toBeLessThan(web.costs.each[6]!);
    // What is written before the test is the servers' work wherever it plays.
    expect(app.macCosts!.page).toBe(web.costs.page);
  });
});
