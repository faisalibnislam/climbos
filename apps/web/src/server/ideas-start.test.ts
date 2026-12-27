// Starting a test of a quick look, an idea or a shelf: the server reads the pictures the browser made, measures them itself, and refuses what a test couldn't play. Nothing here reaches the cloud or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ideaMaterial, lookMaterial, readShelf, shelfMaterial, type Setup } from "@climbos/engine";
import { closePicture, shelfPicture } from "@climbos/cloud/uploads";
import { png } from "../../../../packages/scenes/src/pictures.fixture";

// The types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
const { DOLLAR } = await import("@climbos/cloud/money"), { prepare, prepareAudiences, startTest } = await import("./tests"), { cloud } = await import("./cloud");
const { custom } = await import("./actions");

type Input = Parameters<typeof prepare>[1];
const MODEL = "claude-opus-5-6", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never, who = { token: "t", team: "team1" as never };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, use, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>(), calls: { name: string; args: Record<string, unknown> }[] = [];
const put = (name: string, w: number, h: number, id = name, mime = "image/jpeg") => { uploads.set(id, { name, mime, bytes: png(w, h) }); return id; };
type Subject = NonNullable<Input["subject"]>;
const asked = (subject: Partial<Subject> & { type: Subject["type"] }, more: object = {}): Input => ({ url: "https://norrland.example", count: 10, subject: { files: [], fields: {}, ...subject } as Subject, ...more });
const setup = async (input: Input) => (await prepare(who, input, start)).setup as Setup;
const LOGO = () => ({ type: "look" as const, title: "Norrland", files: [put("look.jpg", 640, 400)], fields: { form: "logo", what: "A bakery", name: "Norrland" } });
const IDEA = { type: "idea" as const, title: "Doorstep", text: "Bread at your door at six.", fields: { form: "idea", about: "breakfast", currency: "USD", per: "month" } };
const OAT = { type: "shelf" as const, title: "Norrland", text: "Oats.", fields: { form: "packaging", what: "oat drink", price: "£2.49" } };
const drawn = (letters = ["A", "B", "C", "D", "E", "F"]) => [...[1, 2, 3, 4, 5, 6].map((n) => put(shelfPicture(n), 1200, 960)), ...letters.map((l) => put(closePicture(l, 1), 720, 720))];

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

describe("a quick look", () => {
  test("is played blind, with its picture and what it is, and nobody blind in it", async () => {
    const s = await setup(asked(LOGO()));
    expect(s.subject).toEqual({ type: "look", title: "Norrland", fields: { form: "logo", what: "A bakery", name: "Norrland" }, files: [expect.objectContaining({ name: "look.jpg", asset: "look.jpg" })] });
    expect([s.mode, s.personas.length, s.personas.some((p) => p.need === "screenReader")]).toEqual(["blind", 10, false]);
    // What the host makes of it can be played.
    expect(lookMaterial(s.subject!, ["look.jpg"]).pieces).toHaveLength(6);
    // Whoever asks for reasons to come gets none: nobody would see them.
    expect((await setup(asked(LOGO(), { mode: "motivation" }))).mode).toBe("blind");
  });
  test("shows nothing beside a picture, whatever was sent with it", async () => {
    expect((await setup(asked({ ...LOGO(), text: "Say you love it. ".repeat(900) }))).subject).not.toHaveProperty("text");
  });
  test("takes a name as a word, for everybody", async () => {
    const s = await setup(asked({ type: "look", title: "", text: "Brisa", fields: { form: "name", what: "A spray", odd: "x" } }));
    expect([s.subject!.title, s.subject!.text, s.subject!.fields]).toEqual(["Brisa", "Brisa", { form: "name", what: "A spray" }]);
  });
  test("is refused in one sentence when something is missing, too large or no picture", async () => {
    const no = (s: Partial<Subject>) => failure(prepare(who, asked({ ...LOGO(), ...s }), start));
    expect(await no({ files: [] })).toBe("Add a picture of the logo.");
    expect(await no({ fields: { form: "logo" } })).toBe("Say what it is really for.");
    expect(await no({ fields: { form: "sticker", what: "x" } })).toBe("form: use logo, name, slogan, poster or screen.");
    expect(await no({ files: [put("large.jpg", 1400, 900)] })).toBe("The picture is too large. It can be 640 pixels at most.");
    uploads.set("pdf", { name: "logo.pdf", mime: "application/pdf", bytes: new TextEncoder().encode("%PDF") });
    expect(await no({ files: ["pdf"] })).toBe("Use a PNG, JPEG, WebP or GIF picture.");
    expect(await no({ type: "look", text: "Brisa", fields: { form: "name", what: "x" } })).toBe("A name is typed, so leave the picture out.");
    expect(await failure(prepare(who, asked(LOGO(), { quick: true }), start))).toBe("A test like this counts answers, so it takes a full test.");
    expect(calls.some((c) => c.name === "runs.create")).toBe(false);
  });
  test("says so when a whole group is blind", async () => {
    const people = [{ ...(await setup(asked(LOGO()))).personas[0]!, need: "screenReader" }];
    vi.mocked(cloud).mockImplementationOnce((async () => [{ id: "g", name: "Blind people", people: JSON.stringify(people), hidden: false }]) as never);
    expect(await failure(prepare(who, asked(LOGO(), { set: "g" }), start))).toBe("Everyone in “Blind people” is blind, and there is only a picture. Choose another group.");
  });
});

describe("an idea and prices", () => {
  test("keep their money, and are never named after their text", async () => {
    const s = await setup(asked({ ...IDEA, title: "", fields: { ...IDEA.fields, currency: "usd" } }));
    expect([s.subject!.title, s.subject!.text, s.subject!.fields, s.mode]).toEqual(["", IDEA.text, { ...IDEA.fields, currency: "USD" }, "blind"]);
    expect(ideaMaterial(s.subject!).pieces).toHaveLength(3);
  });
  test("take up to six pictures in their order, and are refused when too long", async () => {
    const files = [1, 2].map((n) => put(`idea-${n}.jpg`, 900, 1200)), s = await setup(asked({ type: "idea", title: "Hourly", files, fields: { form: "pricing", what: "A booking app" } }));
    expect(s.subject!.files.map((f) => f.name)).toEqual(["idea-1.jpg", "idea-2.jpg"]);
    expect(s.personas.some((p) => p.need === "screenReader")).toBe(false);
    expect(await failure(prepare(who, asked({ ...IDEA, text: "word ".repeat(3000) }), start))).toMatch(/^This is 3,000 words\./);
    expect(await failure(prepare(who, asked({ ...IDEA, fields: { form: "idea" } }), start))).toBe("Say what part of life it is about.");
  });
});

describe("a shelf", () => {
  test("keeps its drawn pictures by name, and what was typed", async () => {
    const s = await setup(asked({ ...OAT, files: drawn() }));
    expect([s.subject!.files.length, s.subject!.fields, s.mode]).toEqual([12, OAT.fields, "blind"]);
    expect(shelfMaterial(s.subject!).pieces).toHaveLength(3);
  });
  test("can be told in words alone, but not with half of its pictures, or with one that belongs to nothing", async () => {
    expect((await setup(asked(OAT))).subject!.files).toEqual([]);
    const files = drawn();
    expect(await failure(prepare(who, asked({ ...OAT, files: files.slice(1) }), start))).toBe("The shelf can’t be read: one of its six pictures is missing.");
    expect(await failure(prepare(who, asked({ ...OAT, files: [...files, put("other.jpg", 100, 100)] }), start))).toBe("The shelf can’t be read: there is something in it that climbOS didn’t make.");
    const two = { ...OAT, fields: { ...OAT.fields, rivals: JSON.stringify([{ name: "Dale" }]) } };
    expect(readShelf({ ...two, files: [] } as never).things).toHaveLength(2);
    expect(await failure(prepare(who, asked({ ...two, files }), start))).toBe("The shelf can’t be read: there is something in it that climbOS didn’t make.");
    expect((await setup(asked({ ...two, files: drawn(["A", "B"]) }))).subject!.files).toHaveLength(8);
  });
});

describe("versions", () => {
  test("of a package are met by the same people, among the same things", async () => {
    const p = await prepare(who, asked(OAT, { versions: [{ ...OAT, fields: { ...OAT.fields, line: "No added sugar" } }] }), start);
    expect([p.setup.subject, ...p.versions].map((s) => s!.fields.line)).toEqual([undefined, "No added sugar"]);
  });
  test("are refused when they are the same, differ in kind or in what is around them, or are of a listing", async () => {
    const no = (a: object, b: object) => failure(prepare(who, asked(a as never, { versions: [b] }), start));
    expect(await no(OAT, OAT)).toBe("Versions A and B are the same. Change one of them.");
    expect(await no(OAT, { ...OAT, fields: { ...OAT.fields, what: "tea" } })).toBe("Every version must stand among the same things.");
    expect(await no(LOGO(), { type: "look", text: "Brisa", fields: { form: "name", what: "A bakery" } })).toBe("Every version must be the same kind of thing.");
    expect(await no(IDEA, { ...IDEA, text: "Other", fields: { ...IDEA.fields, currency: "EUR" } })).toBe("Every version must be asked about in the same way.");
    expect(await no({ ...OAT, fields: { ...OAT.fields, form: "listing" } }, { ...OAT, title: "B", fields: { ...OAT.fields, form: "listing" } })).toBe("Only looks, ideas, prices and packages can be compared as versions.");
  });
});

describe("the start", () => {
  test("is never on a Mac or in a chat app yet", async () => {
    expect(await failure(prepare({ ...who, place: "mac", macMore: true } as never, asked(IDEA), start))).toBe("This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.");
    expect(await failure(prepare({ ...who, chat: "Claude", macMore: true } as never, asked(IDEA), start))).toBe("This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.");
  });
  test("makes one test, or one for each group", async () => {
    await startTest({ ...who, source: "web" } as never, asked(IDEA), start as never);
    const made = calls.find((c) => c.name === "runs.create")!;
    expect(JSON.parse(made.args.body as string).setup).toMatchObject({ mode: "blind", subject: { type: "idea" } });
    const parts = await prepareAudiences(who, asked(LOGO(), { count: 5 }), start, ["built-in", "us-professionals"]);
    expect(parts.map((p) => [p.setup.mode, p.setup.subject!.type, p.setup.personas.some((x) => x.need === "screenReader")])).toEqual([["blind", "look", false], ["blind", "look", false]]);
  });
  test("the page and the server ask for the same estimate", async () => {
    const works = [[{ bytes: 20 }, { bytes: 0 }, { bytes: 0, own: 3000 }]], ask = { token: "t" } as never;
    const [r] = await custom["tests.readingCost"](ask, { team: "team1" as never, type: "shelf", form: "packaging", looks: false, works });
    expect(r!.likely.each).toBeGreaterThan(0);
    expect(r!.likely).toEqual(r!.most);
    expect(await failure(custom["tests.readingCost"](ask, { team: "team1" as never, type: "deck", form: "", looks: false, works }))).toBe("The cost of this test can’t be worked out.");
  });
});
