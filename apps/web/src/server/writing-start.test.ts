// Starting a test of a novel, a script or an article: the server reads the work the browser made, counts it itself, and refuses what a test couldn't play. Nothing here reaches the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { countWords, personas, pieces, sections, textSize, type Material, type Setup } from "@climbos/engine";
import { MATERIAL } from "@climbos/cloud/uploads";
import { png } from "../../../../packages/scenes/src/pictures.fixture";

// The types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
const { DOLLAR } = await import("@climbos/cloud/money"), { prepare, prepareAudiences, startTest } = await import("./tests"), { cloud } = await import("./cloud"), { readingOf } = await import("@/lib/costs"), { readingCost, roomFor } = await import("@/lib/more-cost");
const { custom } = await import("./actions");

type Input = Parameters<typeof prepare>[1];
const MODEL = "claude-opus-5-6", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never, who = { token: "t", team: "team1" as never };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, use, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>(), calls: { name: string; args: Record<string, unknown> }[] = [];
const text = (words: number) => { const line = "The lorry left the yard before anyone was awake and nobody asked where it went. "; return Array.from({ length: Math.ceil(words / 150) }, () => line.repeat(10).trim()).join("\n\n"); };
const work = (t: string, over: Partial<Material> = {}, form: "novel" | "article" = "novel"): Material => { const p = pieces(sections(t, form), form); return { v: 1, unit: "words", length: p.at(-1)?.to ?? 0, pieces: p, ...over }; };
const put = (id: string, m: unknown, name = "material.json", mime: string = MATERIAL) => { uploads.set(id, { name, mime, bytes: m instanceof Uint8Array ? m : new TextEncoder().encode(typeof m === "string" ? m : JSON.stringify(m)) }); return id; };
const LOOKS = Array.from({ length: 6 }, (_, n) => ({ picture: `first-${n + 1}.jpg`, place: n + 1 }));
const looks = () => LOOKS.map((o) => put(o.picture, png(120, 96), o.picture, "image/jpeg"));
const asked = (files: string[], fields: Record<string, string> = { form: "novel" }, more: object = {}): Input => ({ url: "https://saltroad.example", count: 10, subject: { type: "story", title: "Salt Road", files, fields, ...more } });
const setup = async (input: Input) => (await prepare(who, input, start)).setup as Setup;

beforeEach(() => {
  uploads.clear(); calls.length = 0;
  vi.stubGlobal("fetch", async (url: string | URL) => { const id = /^https:\/\/files\.invalid\/(.+)$/.exec(String(url))![1]!; return new Response(uploads.get(id)!.bytes as BodyInit); });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "teams.get") return { ...start, role: "member", pays: "credit" };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "projects.names") return { names: [], last: { any: null, types: [] } };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
    throw new Error(`${name} isn't asked`);
  }) as never);
});

describe("a work", () => {
  test("becomes the subject, with the server's own count of its words", async () => {
    const t = text(9000), files = [put("m", work(t, { first: { title: "Salt Road", line: "Two sisters, one lorry.", orders: LOOKS } })), ...looks(), put("c", png(80, 120), "cover.jpg", "image/jpeg")];
    const s = await setup(asked(files, { form: "novel", line: " Two sisters,\n one lorry. ", genre: "Crime and thriller", words: "12", other: "x" }));
    expect(s.subject).toEqual({ type: "story", title: "Salt Road", fields: { form: "novel", line: "Two sisters, one lorry.", genre: "Crime and thriller", words: String(countWords(t)) },
      files: files.map((id) => ({ asset: id, name: uploads.get(id)!.name, mime: uploads.get(id)!.mime, size: uploads.get(id)!.bytes.byteLength })) });
    // Its text is in its file and nowhere else.
    expect(JSON.stringify(s)).not.toContain("lorry left the yard");
    expect([s.mode, s.url.startsWith("https://scene.")]).toEqual(["motivation", true]);
  });
  test("needs no title, and takes the type's first form when it names none", async () => {
    const s = await setup({ ...asked([put("m", work(text(900)))], {}), subject: { type: "article", files: ["m"] } });
    expect([s.subject!.title, s.subject!.fields.form]).toEqual(["", "article"]);
  });
  test("is refused when it can't be played, in one sentence, before anything starts", async () => {
    const good = work(text(3000)), no = async (m: unknown, fields?: Record<string, string>, more: string[] = []) => failure(prepare(who, asked([put("m", m), ...more], fields), start));
    expect(await failure(prepare(who, asked([]), start))).toBe("Add the text to test.");
    expect(await failure(prepare(who, asked([put("a", good), put("b", good)]), start))).toBe("Add the text to test.");
    expect(await no("{")).toBe("This work can’t be read: it isn’t a file climbOS made.");
    expect(await no({ ...good, v: 2 })).toBe("This work can’t be read: it was made by a newer version of climbOS.");
    expect(await no({ ...good, unit: "seconds" })).toBe("This work can’t be read: it isn’t written.");
    for (const odd of [{ ask: "recall" }, { heard: "a car" }, { stills: ["a.jpg"] }, { once: true }, { silent: "x" }, { loud: 1 }, { byPlace: [{ stills: [], note: "x" }] }, { byPick: { none: { stills: [], note: "Hidden words. ".repeat(200_000) } } }]) expect(await no({ ...good, pieces: good.pieces.map((p) => ({ ...p, ...odd })) })).toBe("This work can’t be read: it isn’t written.");
    expect(await no({ ...good, first: { title: "Salt Road", orders: LOOKS } })).toBe("This work can’t be read: a picture of its first look is missing.");
    // One part with a whole book in it, which the page never makes.
    expect(await no({ ...good, pieces: [{ title: "All", from: 0, to: 9, text: text(9000) }] })).toBe("This work can’t be read: a part is too long to read in one go.");
    expect(await no({ ...good, pieces: Array.from({ length: 46 }, (_, i) => ({ title: `${i}`, from: i, to: i + 1, text: "One two three. " })) })).toBe("This text comes to 46 parts and a test takes up to 45, so use a shorter piece of it.");
    expect(await no(work(text(151_000)))).toMatch(/^This text has about 15\d,000 words and a test takes up to 150,000, so use a shorter part of it\.$/);
    expect(await no(good, { form: "opera" })).toBe("form: use novel, shortStory or children.");
    expect(await no(good, undefined, [put("x", png(9000, 10), "first-1.jpg", "image/jpeg")])).toContain("first-1.jpg isn’t a picture climbOS can show.");
    expect(await no(good, undefined, [put("p", "%PDF", "book.pdf", "application/pdf")])).toBe("Add the text to test.");
    expect(calls.some((c) => c.name === "runs.create")).toBe(false);
  });
  test("is never played on a Mac or by a chat app yet, whatever that Mac says it plays", async () => {
    const input = asked([put("m", work(text(900)))]);
    for (const by of [{ place: "mac" as const, macPages: true, macMore: true }, { place: "mac" as const, chat: "Claude", macPages: true }]) expect(await failure(prepare({ ...who, ...by }, input, start))).toBe("This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.");
  });
});
describe("what it costs", () => {
  test("follows the work itself: the usual limit makes room for a long one, and one that was asked for stays", async () => {
    const long = work(text(140_000)), files = [put("m", long)], likely = readingCost(readingOf(use, { type: "story", form: "novel", parts: long.pieces.map((p) => ({ bytes: textSize(p.text) })) }), 10).likely;
    expect(likely).toBeGreaterThan(20);
    // Whatever the browser said its length was.
    const s = await setup(asked(files, { form: "novel", words: "5" }));
    expect(s.spendLimit).toBe(roomFor(likely));
    expect((await setup({ ...asked(files), spendLimit: 3 })).spendLimit).toBe(3);
    expect((await setup(asked([put("s", work(text(600)))]))).spendLimit).toBe(20);
  });
  test("is told to the page without a price in it", async () => {
    const request = new Request("https://climbos.test"), parts = [{ bytes: 1700 }, { bytes: 9000 }], ask = (p: object) => custom["tests.readingCost"]({ token: "t", request }, { team: "team1" as never, type: "article", form: "essay", looks: true, works: [parts], ...p } as never);
    expect(await ask({})).toEqual([readingOf(use, { type: "article", form: "essay", looks: true, parts })]);
    expect(await ask({ works: [parts, parts] })).toHaveLength(2);
    for (const wrong of [{ type: "website" }, { works: [] }, { works: [parts, parts, parts, parts] }, { works: [[{ bytes: -1 }]] }, { works: [Array(400).fill({ bytes: 1 })] }]) expect(await failure(ask(wrong))).not.toBeNull();
  });
});
describe("several", () => {
  test("up to three texts of one form are compared, with the same readers", async () => {
    const [a, b, c] = [900, 1200, 1500].map((n, i) => put(`m${i}`, work(text(n)))) as [string, string, string], one = (id: string, form = "novel") => ({ type: "story", title: "Salt Road", files: [id], fields: { form } });
    await startTest({ ...who, source: "web" }, { ...asked([a]), versions: [one(b), one(c)] }, start);
    const made = calls.find((x) => x.name === "runs.create")!.args as { body: string; other: { body: string; relation: string }; more: { body: string }[] }, of = (body: string) => (JSON.parse(body) as { setup: Setup }).setup;
    expect([made.other.relation, made.more.length]).toEqual(["versions", 1]);
    expect([made.body, made.other.body, made.more[0]!.body].map((x) => of(x).subject!.files[0]!.asset)).toEqual([a, b, c]);
    expect(of(made.other.body).personas).toEqual(of(made.body).personas);
    expect(await failure(prepare(who, { ...asked([a]), versions: [one(b, "shortStory")] }, start))).toBe("Every version must be the same kind of text.");
    expect(await failure(prepare(who, { ...asked([a]), versions: [one(put("same", work(text(900))))] }, start))).toBe("Versions A and B are the same. Change one of them.");
  });
  test("several groups read one work, and it is read once", async () => {
    const files = [put("m", work(text(20_000)))], [x, y] = await prepareAudiences(who, { ...asked(files), sets: ["built-in", "us-professionals"], spendLimit: 60 }, start, ["built-in", "us-professionals"]);
    expect(x!.setup.subject).toEqual(y!.setup.subject);
    expect(x!.setup.subject!.files).toHaveLength(1);
    expect(calls.filter((c) => c.name === "assets.sources")).toHaveLength(1);
    expect(x!.setup.spendLimit + y!.setup.spendLimit).toBeLessThanOrEqual(60);
    expect(personas.length).toBeGreaterThan(0);
  });
});
