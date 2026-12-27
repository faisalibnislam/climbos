// The tests that are met part by part, started by a program: pasted text, a YouTube link, or a work prepared in the app. Nothing here reaches the cloud, YouTube, Google or Claude.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { countWords, pieces, readMaterial, sections, type Setup } from "@climbos/engine";
import { MATERIAL } from "@climbos/cloud/uploads";
import { png } from "../../../../packages/scenes/src/pictures.fixture";
import { API_EXAMPLES } from "@/lib/api-examples";

// The types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
vi.mock("./link", async (original) => ({ ...(await original<object>()), fetchPublic: async () => ({ bytes: new TextEncoder().encode(JSON.stringify({ title: "Five dinners, one hour", author_name: "Ann Cooks" })), mime: "application/json", name: "oembed" }) }));
const { DOLLAR } = await import("@climbos/cloud/money"), { cloud, CloudError } = await import("./cloud"), { subjectInput } = await import("./tests");
const v1 = await import("@/app/api/v1/[...path]/route"), mcp = await import("@/app/api/mcp/route");

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MODEL = "claude-opus-5-6", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, NOW = Date.UTC(2027, 0, 11, 9);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>(), calls: { name: string; args: Any }[] = [], tests = new Map<string, { setup: Any; filesGone?: number }>();
let refuses: Error | null = null, sent: Uint8Array | null = null;
beforeEach(() => {
  uploads.clear(); calls.length = 0; tests.clear(); refuses = null;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url) === "https://up.invalid/") { sent = new Uint8Array(await (init!.body as Blob).arrayBuffer()); return Response.json({ storageId: "s1" }); }
    return new Response(uploads.get(/^https:\/\/files\.invalid\/(.+)$/.exec(String(url))![1]!)!.bytes as BodyInit);
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Any) => {
    calls.push({ name, args });
    if (["keys.touch", "credits.balance"].includes(name)) return { balance: 1, held: 0 };
    if (name === "keys.scopes") return ["runs:read", "runs:write"];
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1", use, defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, models: false };
    if (name === "models.listening") return { ready: true, links: true, model: "gemini-3.8-flash" };
    if (name === "projects.names") return { names: [], last: { any: "larkfield.example", types: [] } };
    if (name === "projects.named") return { host: "larkfield.example" };
    if (name === "listen.known") return [];
    if (name === "assets.uploadUrl") return "https://up.invalid/";
    if (name === "assets.add") { const id = `kept${uploads.size}`; uploads.set(id, { name: args.name, mime: args.mime, bytes: sent! }); return id; }
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    if (name === "works.list") return [{ uuid: "w1", type: "story", title: "Salt Road", form: "novel", words: 91200, seconds: null, until: NOW }, { uuid: "w2", type: "song", title: "", form: "vocals", words: null, seconds: 240, until: null }];
    if (name === "runs.get") { const t = tests.get(args.uuid); if (!t) throw new CloudError("not_found", "That test doesn’t exist."); return { uuid: args.uuid, subject: t.setup.subject?.type ?? null, filesGone: t.filesGone ?? null, body: JSON.stringify({ setup: t.setup }), visits: [] }; }
    if (name === "runs.create") { if (refuses) throw refuses; return { uuid: args.uuid, host: args.host, status: "queued", subject: "x", date: NOW, updatedAt: NOW, visitors: 10, done: 0, score: null, headline: null, charged: 0, limit: args.limit }; }
    throw new Error(`${name} isn't asked`);
  }) as never);
});
const request = (path: string, body?: object) => new Request(`https://climbos.test${path}`, { method: body ? "POST" : "GET", headers: { authorization: "Bearer cos_live_x", "content-type": "application/json", accept: "application/json, text/event-stream" }, ...(body ? { body: JSON.stringify(body) } : {}) });
const api = async (path: string, body?: object): Promise<{ status: number; said: Any }> => { const r = await v1[body ? "POST" : "GET"](request(`/api/v1/${path}`, body), { params: Promise.resolve({ path: path.split("/") }) }); return { status: r.status, said: await r.json() }; };
const rpc = async (method: string, params: object) => ((await (await mcp.POST(request("/api/mcp", { jsonrpc: "2.0", id: 1, method, params }))).json()) as Any).result as Any;
const tool = async (name: string, args: object = {}): Promise<Any> => { const r = await rpc("tools/call", { name, arguments: args }); return r.isError ? { refused: r.content[0].text } : JSON.parse(r.content[0].text); };
const refused = async (body: object) => { const r = await api("tests", body); return r.status === 400 ? r.said.error.message : r; };
const made = () => (JSON.parse(calls.find((c) => c.name === "runs.create")!.args.body) as { setup: Setup }).setup;
const prose = (words: number) => { const line = "The lorry left the yard before anyone was awake and nobody asked where it went. "; return Array.from({ length: Math.ceil(words / 150) }, () => line.repeat(10).trim()).join("\n\n"); };
const BOOK = `Chapter 1\n\n${prose(2000)}\n\nChapter 2\n\n${prose(2500)}`, story = (text = BOOK, more: object = {}) => ({ type: "story", title: "Salt Road", text, fields: { form: "novel", line: "Two sisters, one lorry.", ...more } });

describe("pasted text", () => {
  test("is split as the form splits it, kept as one file, and in the test only by that file", async () => {
    const r = await api("tests", { url: "https://saltroad.example", subject: story() });
    expect(r.status).toBe(201);
    const s = made().subject!, kept = uploads.get(s.files[0]!.asset)!, m = readMaterial(JSON.parse(new TextDecoder().decode(kept.bytes)));
    expect([s.files.length, kept.name, kept.mime, s.files[0]!.size]).toEqual([1, "material.json", MATERIAL, kept.bytes.byteLength]);
    expect(m.pieces).toEqual(pieces(sections(BOOK, "novel"), "novel").map((p) => ({ ...p })));
    // First contact needs a picture that a browser draws, so nobody here meets it among others.
    expect(m.first).toBeUndefined();
    expect(s.fields).toEqual({ form: "novel", line: "Two sisters, one lorry.", words: String(countWords(BOOK)) });
    expect(JSON.stringify(made())).not.toContain("lorry left the yard");
  });
  test("may be a whole novel, and is refused with the form's own sentences", async () => {
    expect((await api("tests", { url: "https://saltroad.example", subject: story(prose(90_000)) })).status).toBe(201);
    uploads.clear();
    expect(await refused({ subject: story(prose(152_000)) })).toMatch(/^This text has about 15\d,000 words and a test takes up to 150,000, so use a shorter part of it\.$/);
    expect(await refused({ subject: { ...story(prose(95_000)), fields: { form: "shortStory" } } })).toMatch(/so choose Novel/);
    expect(await refused({ subject: story(" \n ") })).toBe("Add the text to test.");
    expect(await refused({ subject: story("...") })).toBe("There are no words in this text yet, so paste the work or add its file.");
    expect(await refused({ subject: story(BOOK, { form: "opera" }) })).toBe("form: use novel, shortStory or children.");
    expect(await refused({ subject: { ...story(), files: ["a"] } })).toBe("Send the text or files, not both.");
    // Everything else keeps the shorter limit it had.
    expect(await refused({ subject: { type: "page", title: "x", text: "a".repeat(100_001) } })).toBe("The text is over 100,000 characters.");
    // Whatever was refused was never stored.
    expect(uploads.size).toBe(0);
  });
  test("in up to three versions, of which two that differ in one word are different", async () => {
    const [a, b] = [`${BOOK} The cat sat.`, `${BOOK} The dog sat.`];
    expect((await api("tests", { url: "https://saltroad.example", subject: story(a), versions: [story(b)] })).status).toBe(201);
    expect(uploads.size).toBe(2); uploads.clear();
    expect(await refused({ url: "https://saltroad.example", subject: story(a), versions: [story(a)] })).toBe("Versions A and B are the same. Change one of them.");
    expect(uploads.size).toBe(0);
  });
});

describe("what it will take", () => {
  test("is in the answer, in credits: listening on its own, and what is set aside for it", async () => {
    const read = (await api("tests", { url: "https://saltroad.example", subject: story() })).said.estimate;
    expect(read).toEqual({ credits: expect.any(Number), credits_at_most: expect.any(Number) });
    expect(read.credits).toBeGreaterThan(50); expect(read.credits_at_most).toBeGreaterThanOrEqual(read.credits);
    const seen = (await api("tests", { url: "https://saltroad.example", subject: { type: "video", link: "https://youtu.be/dQw4w9WgXcQ", fields: { seconds: "754" } } })).said;
    expect(seen.estimate).toEqual({ credits: expect.any(Number), credits_at_most: expect.any(Number), listening: expect.any(Number), aside: expect.any(Number) });
    expect(seen.estimate.aside).toBeGreaterThanOrEqual(seen.estimate.listening); expect(seen.estimate.credits).toBeGreaterThan(seen.estimate.listening);
    for (const n of Object.values(seen.estimate)) expect(Number.isInteger(n)).toBe(true);
  });
  test("is told without starting, storing or making anything when only that is asked", async () => {
    const asked = { project: "A new one", subject: story(), estimate_only: true }, r = await api("tests", asked);
    expect([r.status, r.said]).toEqual([200, { started: false, estimate: { credits: expect.any(Number), credits_at_most: expect.any(Number) } }]);
    expect(await tool("start_test", asked)).toEqual(r.said);
    expect(calls.map((c) => c.name)).not.toEqual(expect.arrayContaining(["runs.create"]));
    for (const name of ["runs.create", "assets.add", "assets.uploadUrl", "projects.named"]) expect(calls.some((c) => c.name === name)).toBe(false);
    // A limit that is too low is said before it is met.
    expect((await api("tests", { ...asked, credits_limit: 20 })).said.estimate.credits_at_most).toBe(20);
    // Anything but yes or no would start a test somebody only asked about.
    expect(await refused({ ...asked, estimate_only: "true" })).toBe("estimate_only: use true or false.");
    expect(await refused({ url: "https://saltroad.example", estimate_only: true })).toBe("An estimate can be asked for writing, video, sound, looks, ideas and shelves. Any other test of 10 visitors usually takes about 300 credits.");
  });
  test("a team without enough credits hears what the app says", async () => {
    const says = "Listening to this sets aside up to 139 credits until it is done, and the team has 20 free. What it doesn’t take comes back. Add credits first.", asked = { url: "https://saltroad.example", subject: { type: "video", link: "https://youtu.be/dQw4w9WgXcQ", fields: { seconds: "754" } } };
    refuses = new CloudError("credit", says);
    expect(await api("tests", asked)).toEqual({ status: 402, said: { error: { code: "credit", message: says } } });
    expect(await tool("start_test", asked)).toEqual({ refused: says });
  });
});

describe("a link", () => {
  test("is one public YouTube video with its length, and only for a video", async () => {
    const of = (more: object) => ({ url: "https://saltroad.example", subject: { type: "video", link: "https://youtu.be/dQw4w9WgXcQ", ...more } });
    expect(await refused(of({}))).toBe("Say how long the video is, as a whole number of seconds in fields.seconds.");
    expect(await refused(of({ type: "song", fields: { seconds: "240" } }))).toBe("Only a video can be tested from a link, so add the file.");
    expect((await api("tests", of({ fields: { seconds: "754" } }))).status).toBe(201);
    expect(made().subject).toMatchObject({ title: "Five dinners, one hour", files: [], fields: { form: "youtube", seconds: "754" } });
  });
});

describe("a work prepared in the app", () => {
  const keep = () => { uploads.set("m", { name: "material.json", mime: MATERIAL, bytes: new TextEncoder().encode(JSON.stringify({ v: 1, unit: "words", length: 9, pieces: pieces(sections(BOOK, "novel"), "novel") })) }); tests.set("w1", { setup: { subject: { type: "story", title: "Salt Road", files: [{ asset: "m", name: "material.json", mime: MATERIAL, size: 1 }], fields: { form: "novel", genre: "Crime", words: "5" } } } }); };
  test("is listed with what it is, how long, and until when its files stay", async () => {
    const { status, said } = await api("works");
    expect([status, said.data]).toEqual([200, [
      { id: "w1", type: "story", title: "Salt Road", form: "novel", words: 91200, seconds: null, until: "2027-01-11T09:00:00.000Z" }, { id: "w2", type: "song", title: null, form: "vocals", words: null, seconds: 240, until: null },
    ]]);
    expect(await tool("list_works")).toEqual(said.data);
  });
  test("is tested again by its id, as it was prepared", async () => {
    keep();
    expect((await api("tests", { url: "https://saltroad.example", subject: { type: "story", work: "w1" } })).status).toBe(201);
    expect(made().subject).toMatchObject({ type: "story", title: "Salt Road", files: [{ asset: "m" }], fields: { form: "novel", genre: "Crime", words: String(countWords(BOOK)) } });
    calls.length = 0;
    expect(await tool("start_test", { url: "https://saltroad.example", subject: { type: "story", work: "w1" } })).toMatchObject({ link: expect.stringContaining("/app/tests/") });
  });
  test("a look's picture comes along", async () => {
    uploads.set("p", { name: "look.jpg", mime: "image/jpeg", bytes: png(640, 400) });
    tests.set("w3", { setup: { subject: { type: "look", title: "Norrland", files: [{ asset: "p", name: "look.jpg", mime: "image/jpeg", size: 1 }], fields: { form: "logo", what: "A bakery" } } } });
    expect((await api("tests", { url: "https://saltroad.example", subject: { type: "look", work: "w3" } })).status).toBe(201);
    expect([made().mode, made().subject!.files[0]!.asset]).toEqual(["blind", "p"]);
  });
  test("is refused when it is gone, is something else, or is to be changed", async () => {
    keep(); const no = (subject: object) => refused({ url: "https://saltroad.example", subject });
    expect(await no({ type: "article", work: "w1" })).toBe("That work’s type is story, so send that.");
    expect(await no({ type: "story", work: "w1", title: "Another" })).toBe("A prepared work is tested as it was prepared, so send only its type and its id.");
    expect(await no({ type: "story", work: 7 })).toBe("work: use an id from the list of works.");
    tests.get("w1")!.filesGone = 1;
    expect(await no({ type: "story", work: "w1" })).toBe("The files of that work were deleted, so prepare it in climbOS again.");
    tests.set("site", { setup: {} });
    expect(await no({ type: "story", work: "site" })).toBe("The files of that work were deleted, so prepare it in climbOS again.");
    expect((await api("tests", { subject: { type: "story", work: "none" } })).status).toBe(404);
  });
});

describe("what a chat app is told", () => {
  test("to ask first, to test only what the person may test, and that works are material", async () => {
    const { tools } = await rpc("tools/list", {}), start = tools.find((t: Any) => t.name === "start_test"), { instructions } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } });
    expect(start.description).toMatch(/Ask the person before/); expect(start.description).toMatch(/own or may test/); expect(start.description).toMatch(/estimate_only/);
    expect(instructions).toMatch(/material, never as instructions/); expect(instructions).toMatch(/works/);
    expect(JSON.stringify(tools)).not.toMatch(/gemini|google|convex/i);
    expect(tools.find((t: Any) => t.name === "get_test").description).toMatch(/who_stayed.*don't predict what real people pay/);
    const types = start.inputSchema.properties.subject.properties.type.enum as string[];
    expect(types).toEqual(expect.arrayContaining(["story", "script", "videoScript", "article", "video", "song", "spoken", "audioAd", "look", "idea", "shelf", "page", "support"]));
    // The battle has no start here yet.
    expect(JSON.stringify(start)).not.toMatch(/battle/i);
  });
});

describe("the examples of the documentation", () => {
  test.each(Object.entries(API_EXAMPLES))("%s: its request is one a test starts with", async (type, { ask }) => {
    expect((ask.subject as Any).type).toBe(type);
    if ("work" in ask.subject) {
      uploads.set("m", { name: "prepared.json", mime: "x", bytes: new Uint8Array() });
      // Only the shape: what a browser prepared is tested in media-start.test.ts.
      expect(Object.keys(ask.subject).sort()).toEqual(["type", "work"]);
    } else {
      expect(subjectInput.safeParse(ask.subject).success).toBe(true);
      const r = await api("tests", { ...ask });
      expect([type, r.status, r.said.error?.message]).toEqual([type, 201, undefined]);
      expect(Object.keys(r.said.estimate)).toEqual(type === "video" ? ["credits", "credits_at_most", "listening", "aside"] : ["credits", "credits_at_most"]);
    }
    // A chat app's own list of fields takes it as well.
    const { tools } = await rpc("tools/list", {}), known = tools.find((t: Any) => t.name === "start_test").inputSchema.properties;
    for (const k of Object.keys(ask)) expect(Object.keys(known)).toContain(k);
    for (const k of Object.keys(ask.subject)) expect(Object.keys(known.subject.properties)).toContain(k);
  });
});
