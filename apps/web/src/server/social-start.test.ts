// Starting a social ad, post, banner, profile or prototype test: every free refusal comes before anything outside is asked, versions
// share one seed and one set of people, and a second identical start makes nothing. Nothing here reaches the cloud, Claude, DNS or the internet.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Run } from "@climbos/engine";
import { SCENE_URL } from "@climbos/scenes";
import { gif, jpeg, png, webp } from "../../../../packages/scenes/src/pictures.fixture";

vi.mock("server-only", () => ({}));
const lookup = vi.hoisted(() => vi.fn(async (_host: string) => [{ address: "93.184.216.34", family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: (host: string) => lookup(host) }));
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  cloud: vi.fn(), env: () => "https://runner.test",
}));
const { DOLLAR } = await import("@climbos/cloud/money");
const { audiencesOf, prepare, prepareAudiences, retest, startAudiences, startTest, subjectOf, summaryOf } = await import("./tests");
const { socialDevices } = await import("./social-start");
const { cloud, CloudError } = await import("./cloud");

type Input = Parameters<typeof prepare>[1];
type Asked = NonNullable<Input["subject"]>;
const NO_SOCIAL = "This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.";
const NOT_OPENED = "That link didn’t open. Check that anyone with the link can view it, or upload the screens.";
const ONE_GROUP = "A comparison of versions uses one group of people and nothing else.";
const MODEL = "claude-haiku-5-5";
const who = { token: "t", team: null };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 5, parallel: 2 }, use: { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL }, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);

// An MP4 built box by box. `turn` is the header's turning table: upright, a quarter turn or left out.
type Bytes = number[];
const be32 = (n: number): Bytes => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const word = (s: string): Bytes => [...s].map((c) => c.charCodeAt(0));
const zeros = (n: number): Bytes => new Array<number>(n).fill(0);
const box = (type: string, ...inside: Bytes[]): Bytes => { const body = inside.flat(); return [...be32(body.length + 8), ...word(type), ...body]; };
const ONE = be32(0x10000), NONE = be32(0), END = be32(0x40000000);
const UPRIGHT = [ONE, NONE, NONE, NONE, ONE, NONE, NONE, NONE, END].flat(), QUARTER = [NONE, ONE, NONE, be32(0xffff0000), NONE, NONE, NONE, NONE, END].flat();
const mp4 = (seconds: number, w = 1080, h = 1920, turn = UPRIGHT) => new Uint8Array([
  ...box("ftyp", word("isom"), be32(512), word("isom")),
  ...box("moov", box("mvhd", be32(0), zeros(8), be32(1000), be32(seconds * 1000), zeros(80)), box("trak", box("tkhd", be32(7), zeros(36), turn, be32(w * 65536), be32(h * 65536)), box("mdia", box("hdlr", zeros(8), word("vide"), zeros(13))))),
  ...box("mdat", zeros(64)),
]);
const words = (s: string) => new TextEncoder().encode(s);

/** The team's uploads by id: what the cloud says of them, and the bytes behind their storage address. */
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
const put = (id: string, bytes: Uint8Array, mime = "image/png", name = `${id}.png`) => { uploads.set(id, { name, mime, bytes }); return id; };
/** What the internet answers. Storage isn't the internet. */
const web = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const html = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
const calls: { name: string; args: Record<string, unknown> }[] = [];
const called = (name: string) => calls.filter((c) => c.name === name);
const locks = new Set<string>(), creates: (() => void)[] = [];
let ready: () => boolean = () => true;
const lost = () => { throw new CloudError("offline", "climbOS couldn’t be reached. Try again in a minute."); };

beforeEach(() => {
  calls.length = 0; uploads.clear(); locks.clear(); creates.length = 0; ready = () => true;
  lookup.mockReset(); lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  web.mockReset(); web.mockImplementation(async () => html("<title>Spring sale</title><h1>Boots</h1>"));
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit = {}) => {
    const id = /^https:\/\/files\.invalid\/(.+)$/.exec(String(url))?.[1];
    return id ? new Response(uploads.get(id)!.bytes as BodyInit) : await web(String(url), init);
  });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "models.ofTeam") return { team: "team1", use: start.use };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.bytes.byteLength }] : []; });
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u && u.mime !== "application/pdf" ? [{ id, mime: u.mime, url: `https://files.invalid/${id}` }] : []; });
    const at = String(args.once);
    if (name === "runs.ready") {
      if (!ready()) return { go: false, page: null };
      if (locks.has(at)) throw new CloudError("slow_down", "This test is already starting.");
      locks.add(at);
      return { go: true, page: null };
    }
    if (name === "runs.release") { locks.delete(at); return null; }
    if (name === "runs.create") { creates.shift()?.(); return { uuid: args.uuid, status: "queued", date: 0, updatedAt: 0, limit: args.limit, charged: 0, score: null }; }
    if (name === "studies.create") { creates.shift()?.(); return { study: args.uuid, runs: (args.tests as { uuid: string }[]).map((t) => t.uuid) }; }
    throw new Error(`Not reached in tests: ${name}`);
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const without = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Record<string, string>;
const social = (type: string, subject: Partial<Asked> = {}, fields: Record<string, string | undefined> = {}, more: Record<string, unknown> = {}): Input =>
  ({ url: "larkfield.example", subject: { type, title: "Boots", ...subject, fields: without(fields) }, ...more }) as Input;
const adOf = (subject: Partial<Asked> = {}, fields: Record<string, string | undefined> = {}, more: Record<string, unknown> = {}) => {
  if (!uploads.has("boots")) put("boots", jpeg(1080, 1350), "image/jpeg", "boots.jpg");
  return social("socialAd", { text: "New boots", files: ["boots"], ...subject }, { feed: "photo", finalUrl: "larkfield.example/boots", ...fields }, more);
};
const post = (subject: Partial<Asked> = {}, fields: Record<string, string | undefined> = {}, more: Record<string, unknown> = {}) => social("socialPost", { text: "We are open.", ...subject }, { feed: "work", ...fields }, more);
const banners = (sizes: [number, number][], fields: Record<string, string | undefined> = {}, more: Record<string, unknown> = {}) =>
  social("banner", { files: sizes.map(([w, h]) => put(`b${w}x${h}`, png(w, h))) }, { finalUrl: "https://larkfield.example/", ...fields }, more);
const go = async (input: Input, w: Parameters<typeof prepare>[0] = who) => await prepare(w, input, start);
const refuses = async (input: Input, said: string, w: Record<string, unknown> = {}) => {
  expect(await failure(startTest({ ...who, source: "web", ...w } as never, input, start))).toBe(said);
  expect(web).not.toHaveBeenCalled();
  expect(called("runs.create")).toEqual([]);
};

describe("what a test is kept with", () => {
  test("a social ad: the picture's size, a seed, the brand and the landing page", async () => {
    const { setup, host } = await go(adOf({}, { name: " Larkfield  Boots ", button: "Shop now" })), s = setup.subject!;
    expect(s).toMatchObject({ type: "socialAd", title: "Boots", text: "New boots", files: [{ name: "boots.jpg", asset: "boots" }], fields: { feed: "photo", name: "Larkfield Boots", button: "Shop now", sizes: "1080x1350", brand: "larkfield.example", finalUrl: "https://larkfield.example/boots", landing: "ok", landingTitle: "Spring sale" } });
    expect(s.fields.seed).toMatch(/^[0-9a-f]{8}$/);
    expect([setup.url, setup.mode, setup.devices, host]).toEqual([SCENE_URL, "motivation", "mixed", "larkfield.example"]);
  });
  test("a video post: its length and its upright size, also when a phone stored it lying down", async () => {
    put("clip", mp4(14.6), "video/mp4", "clip.mp4"); put("phone", mp4(8, 1920, 1080, QUARTER), "video/quicktime", "phone.mov"); put("odd", mp4(8, 1080, 1920, zeros(36)), "video/mp4", "odd.mp4");
    expect((await go(post({ files: ["clip"] }))).setup.subject!.fields).toMatchObject({ seconds: "14.6", videoSize: "1080x1920", sizes: "-" });
    expect((await go(post({ files: ["phone"] }))).setup.subject!.fields).toMatchObject({ seconds: "8", videoSize: "1080x1920" });
    // A turn that can't be read leaves the size out: a wrong shape would raise a false alarm.
    expect((await go(post({ files: ["odd"] }))).setup.subject!.fields).not.toHaveProperty("videoSize");
    expect(web).not.toHaveBeenCalled();
  });
  test("a text post needs no file, and keeps no size", async () => {
    const f = (await go(post())).setup.subject!.fields;
    expect(f).toMatchObject({ feed: "work", brand: "larkfield.example" });
    for (const k of ["sizes", "seconds", "landing"]) expect(f).not.toHaveProperty(k);
  });
  test("every banner's size, in the files' order", async () => {
    expect((await go(banners([[728, 90], [320, 50], [700, 90]]))).setup.subject!.fields).toMatchObject({ sizes: "728x90,320x50,700x90", landing: "ok" });
  });
  test("a profile: https is added to its link, and its picture is known by id or name", async () => {
    put("me", webp(400, 400), "image/webp", "me.webp");
    const { subject } = (await go(social("profile", { text: "Boots for wet days", files: ["me"] }, { style: "work", link: "larkfield.example/shop", avatar: "me", posts: "One.\n\nTwo." }))).setup;
    expect(subject).toMatchObject({ type: "profile", fields: { style: "work", link: "https://larkfield.example/shop", avatar: "me.webp", posts: "One.\n\nTwo.", sizes: "400x400", brand: "larkfield.example" } });
    expect((await go(social("profile", { text: "Hi" }, { link: "just words" }))).setup.subject!.fields).toMatchObject({ link: "just words", style: "photo" });
    expect(web).not.toHaveBeenCalled();
  });
  test("prototype screens: the device they are for, and a task when there is one", async () => {
    put("one", png(1440, 900)); put("flow", words("%PDF-1.7"), "application/pdf", "flow.pdf");
    const { setup } = await go(social("prototype", { files: ["one", "flow"] }, { device: "phone" }, { mode: "task", task: "Book a table" }));
    expect(setup).toMatchObject({ url: SCENE_URL, devices: "phone", mode: "task", task: "Book a table", subject: { fields: { device: "phone", sizes: "1440x900,-" } } });
    expect(await failure(go(social("prototype", { files: ["one"] }, {}, { mode: "task" })))).toBe("Type the task for the visitors.");
  });
  test("a picture saved under another type is judged by its bytes", async () => {
    put("odd", gif(1080, 1080), "image/png", "odd.png");
    expect((await go(adOf({ files: ["odd"] }))).setup.subject!.fields.sizes).toBe("1080x1080");
  });
  test("a seed that was asked for is kept", async () => { expect((await go(post({}, { seed: "0a1b2c3d" }))).setup.subject!.fields.seed).toBe("0a1b2c3d"); });
});

describe("refused before anything outside is asked", () => {
  const PICTURE = (n: string) => `${n} isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side.`;
  const VIDEO = (n: string) => `${n} couldn’t be read as a video. Use an MP4 or MOV. If it is one, export it again from a video app and upload the new file.`;
  test.each<[string, () => Input, string]>([
    ["an SVG called a PNG", () => adOf({ files: [put("x", words('<svg xmlns="http://www.w3.org/2000/svg"/>'))] }), PICTURE("x.png")],
    ["a header of 30,000 pixels", () => adOf({ files: [put("x", png(30_000, 30_000))] }), PICTURE("x.png")],
    ["a picture of 49 million pixels, though no side is too long", () => adOf({ files: [put("x", png(7000, 7000))] }), "x.png is 49 million pixels. A picture can be 40 million at most."],
    ["captions of 20,001 characters", () => adOf({}, { captions: "x".repeat(20_001) }), "The captions are over 20,000 characters."],
    ["words said of 20,001 characters", () => adOf({}, { speech: "x".repeat(20_001) }), "The words said are over 20,000 characters."],
    ["posts of 20,001 characters", () => social("profile", { text: "Hi" }, { posts: "x".repeat(20_001) }), "The posts are over 20,000 characters."],
    ["a name of 2,001 characters", () => adOf({}, { name: "x".repeat(2001) }), "The name is over 2,000 characters."],
    ["a field nobody knows, far too long", () => adOf({}, { colour: "x".repeat(2001) }), "colour is over 2,000 characters."],
    ["an HTML file called a video", () => adOf({ files: [put("x", words("<!doctype html><script>alert(1)</script>"), "video/mp4", "x.mp4")] }), VIDEO("x.mp4")],
    ["a video cut off", () => adOf({ files: [put("x", mp4(10).slice(0, 200), "video/mp4", "x.mp4")] }), VIDEO("x.mp4")],
    ["a fragmented video, which keeps no length", () => adOf({ files: [put("x", mp4(0), "video/mp4", "x.mp4")] }), VIDEO("x.mp4")],
    ["a 20-minute video", () => adOf({ files: [put("x", mp4(1200), "video/mp4", "x.mp4")] }), "The video is 20:00 long. A video can be 60 seconds at most."],
    ["no feed", () => adOf({ files: [], text: undefined }, { feed: undefined }), "Choose where people see it."],
    ["a network's name as the feed", () => adOf({}, { feed: "instagram" }), "Choose where people see it."],
    ["an ad with nothing to show", () => adOf({ files: [] }, { finalUrl: undefined }), "An ad needs a picture or a video."],
    ["an empty post", () => post({ text: " " }), "Add a picture, a video or some text."],
    ["two videos", () => post({ files: [put("v1", mp4(5), "video/mp4", "1.mp4"), put("v2", mp4(5), "video/mp4", "2.mp4")], text: "x".repeat(5001) }), "A post can show one video, or up to 10 pictures."],
    ["a video with a picture", () => adOf({ files: ["boots", put("v1", mp4(5), "video/mp4", "1.mp4")] }), "A post can show one video, or up to 10 pictures."],
    ["5,001 characters", () => adOf({ text: "👩‍💻".repeat(5001) }, { button: "Go" }), "The text is over 5,000 characters."],
    ["another button", () => adOf({}, { button: "Go", finalUrl: undefined }), "Choose one of the listed buttons."],
    ["no address", () => adOf({}, { finalUrl: undefined }), "Type the address the ad opens."],
    ["another website", () => adOf({}, { finalUrl: "https://notlarkfield.example/" }), "The ad’s address must be on larkfield.example or one of its subdomains."],
    ["a field climbOS sets itself", () => adOf({}, { landing: "ok" }), "A social ad test can’t use landing. Use feed, name, handle, headline, button, finalUrl, captions, speech or seed."],
    ["a seed that isn't one", () => adOf({}, { seed: "red" }), "seed: use 8 hex digits, such as 0a1b2c3d."],
    ["a link", () => adOf({ link: "https://larkfield.example/a.png" }), "A social ad is its text and files. Leave out the link."],
    ["someone else's file", () => adOf({ files: ["theirs"] }), "One of those files isn’t available. Upload it again."],
    ["a PDF in a post", () => post({ files: [put("p", words("%PDF"), "application/pdf", "p.pdf")] }), "A social post shows PNG, JPEG, WebP or GIF pictures, or one MP4 or MOV video. Use one of those instead."],
    ["a video as a banner", () => social("banner", { files: [put("v1", mp4(5), "video/mp4", "1.mp4")] }, { finalUrl: "larkfield.example" }), "A banner ad shows PNG, JPEG, WebP or GIF pictures. Use one of those instead."],
    ["no banner", () => social("banner", {}, { finalUrl: "larkfield.example" }), "Add 1 to 6 banners."],
    ["seven banners", () => banners([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7]]), "Add 1 to 6 banners."],
    ["no banner of a standard size", () => banners([[700, 90], [250, 250]]), "None of these is a standard banner size. Use 300×250, 336×280, 728×90, 970×250, 160×600, 300×600, 320×50 or 320×100."],
    ["only wide banners on phones", () => banners([[728, 90]], {}, { devices: "phone" }), "None of these banners fits a phone. Add one of 320×50, 320×100, 300×250 or 336×280, or test on computers."],
    ["only small banners on computers", () => banners([[320, 50]], {}, { devices: "desktop" }), "None of these banners fits a computer. Add one of 728×90, 970×250, 300×600, 160×600, 300×250 or 336×280, or test on phones."],
    ["an empty profile", () => social("profile", {}, { handle: "@lark" }), "Add a description or some pictures."],
    ["an empty work profile", () => social("profile", {}, { style: "work" }), "Add a description or some posts."],
    ["a banner without an address", () => social("banner", { files: [put("b", png(300, 250))] }), "Type the address the banners open."],
    ["a banner for another website", () => social("banner", { files: [put("b", png(300, 250))] }, { finalUrl: "https://notlarkfield.example/" }), "The banner’s address must be on larkfield.example or one of its subdomains."],
    ["a profile in a feed of videos", () => social("profile", { text: "Hi" }, { style: "video" }), "style: use photo, work or short."],
    ["a picture that isn't there", () => social("profile", { text: "Hi" }, { avatar: "gone.png" }), "avatar: name one of the uploaded pictures."],
    ["screens and a link", () => social("prototype", { files: [put("s", png(1440, 900))], link: "https://proto.example/x" }), "Upload the screens or give a share link, not both."],
    ["no screens", () => social("prototype"), "Upload the screens or give a share link."],
    ["two PDFs", () => social("prototype", { files: [put("p", words("%PDF"), "application/pdf", "p.pdf"), put("q", words("%PDF"), "application/pdf", "q.pdf")] }), "A prototype can have one PDF at most."],
    ["another device", () => social("prototype", { link: "https://proto.example/x" }, { device: "watch" }), "device: use phone or desktop."],
    ["a private share link from the cloud", () => social("prototype", { link: "http://10.0.0.5/" }), "That address is only reachable from your own computer or network. climbOS can only test websites that are open to the internet."],
    ["a group that doesn't exist", () => adOf({}, {}, { set: "nobody" }), "That group of visitors doesn’t exist."],
    ["a second group that can't be made", () => adOf({}, {}, { confirm: true, count: 50 }), "Confirming findings needs 3 more people from this group who aren’t in the test already. Choose fewer visitors or a bigger group."],
  ])("%s", async (_, input, said) => { await refuses(input(), said); });

  test("a viewer, before any file is read", async () => {
    expect(await failure(startTest({ ...who, source: "web" }, adOf(), { ...start, role: "viewer" }))).toBe("Viewers can’t start tests. Ask a member to do it.");
    expect(called("assets.sources")).toEqual([]);
    expect(web).not.toHaveBeenCalled();
  });
  test("a test that would sign in to the website", async () => { await refuses(adOf(), "Only a website test can sign in.", { signedIn: true }); });
  test("files that never arrive end the wait after 30 seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((__, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason))));
    const said = failure(go(adOf()));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await said).toBe("Reading the files took too long. Try again.");
  });
});

describe("devices", () => {
  test("a vertical video feed plays on phones, and banners where one fits", async () => {
    put("clip", mp4(10), "video/mp4", "clip.mp4");
    expect((await go(adOf({ files: ["clip"] }, { feed: "video" }, { devices: "desktop" }))).setup.devices).toBe("phone");
    expect((await go(banners([[320, 50]]))).setup.devices).toBe("phone");
    expect((await go(banners([[728, 90]]))).setup.devices).toBe("desktop");
    expect((await go(banners([[300, 250]]))).setup.devices).toBe("mixed");
    expect((await go(banners([[728, 90], [640, 100]]))).setup.devices).toBe("mixed");
    const { subject } = (await go(banners([[320, 50]]))).setup;
    expect(["mixed", "desktop", "phone"].map((d) => socialDevices(subject!, d as "mixed"))).toEqual(["phone", "phone", "phone"]);
  });
});

describe("a prototype's share link", () => {
  const proto = (link: string) => social("prototype", { link }, { device: "phone" });
  test("is opened once and played live", async () => {
    const { setup, host } = await go(proto("proto.example/x"));
    expect(setup).toMatchObject({ url: "https://proto.example/x", devices: "phone", subject: { link: "https://proto.example/x", files: [] } });
    expect(host).toBe("larkfield.example");
    expect(web).toHaveBeenCalledTimes(1);
    await startTest({ ...who, source: "web" }, proto("proto.example/x"), start);
    const sent = called("runs.create")[0]!.args;
    expect([sent.host, JSON.parse(String(sent.body)).setup.url]).toEqual(["larkfield.example", "https://proto.example/x"]);
  });
  test.each<[string, () => Response]>([
    ["leads inside", () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })],
    ["is gone", () => html("Gone", { status: 404 })],
    ["asks for a sign-in", () => html("Sign in", { status: 401 })],
    ["is broken", () => html("Oops", { status: 503 })],
    ["is a PDF", () => new Response("%PDF", { headers: { "content-type": "application/pdf" } })],
  ])("that %s is refused, and nothing starts", async (_, answer) => {
    web.mockImplementation(async () => answer());
    expect(await failure(startTest({ ...who, source: "web" }, proto("https://proto.example/x"), start))).toBe(NOT_OPENED);
    expect(web).toHaveBeenCalledTimes(1);
    expect(called("runs.create")).toEqual([]);
    expect(locks.size).toBe(0);
  });
  test.each<[string, () => Response]>([
    ["turns our reader away", () => html("Forbidden", { status: 403 })],
    ["has had enough of our reader", () => html("Slow down", { status: 429 })],
    ["is over 2 MB", () => html("x".repeat(3 * 1024 * 1024))],
    ["says it is over 2 MB", () => html("x", { headers: { "content-type": "text/html", "content-length": "9000000" } })],
  ])("that %s still starts, since that says nothing about the people", async (_, answer) => {
    web.mockImplementation(async () => answer());
    expect((await go(proto("https://proto.example/x"))).setup.url).toBe("https://proto.example/x");
  });
  test("on a Mac, a name that leads to its own network is left to the Mac, but a redirect inside is still refused", async () => {
    const mac = { ...who, place: "mac" as const, macSocial: true };
    lookup.mockResolvedValueOnce([{ address: "192.168.1.20", family: 4 }]);
    expect((await go(proto("https://design.example/x"), mac)).setup.url).toBe("https://design.example/x");
    expect(web).not.toHaveBeenCalled();
    web.mockImplementation(async () => new Response(null, { status: 302, headers: { location: "https://inside.example/" } }));
    lookup.mockImplementation(async (host) => [{ address: host === "inside.example" ? "10.0.0.5" : "93.184.216.34", family: 4 }]);
    expect(await failure(go(proto("https://proto.example/x"), mac))).toBe(NOT_OPENED);
  });
  test("whose name leads to a private address is never asked", async () => {
    lookup.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    expect(await failure(go(proto("https://proto.example/x")))).toBe(NOT_OPENED);
    expect(web).not.toHaveBeenCalled();
  });
  test("that never answers is given up on within 15 seconds", async () => {
    vi.useFakeTimers();
    web.mockImplementation((_, init) => new Promise((__, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason))));
    const said = failure(go(proto("https://proto.example/x")));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await said).toBe(NOT_OPENED);
  });
  test("on a Mac, an address of its own is played without the server asking for it", async () => {
    expect((await go(proto("http://localhost:3000/"), { ...who, place: "mac", macSocial: true })).setup.url).toBe("http://localhost:3000/");
    expect(web).not.toHaveBeenCalled();
  });
});

describe("where it plays", () => {
  test("a Mac or a chat app only plays these when the Mac app said so", async () => {
    for (const w of [{ place: "mac" }, { place: "mac", chat: "Claude Desktop" }, { place: "mac", macPages: true, macEmails: true, macAds: true }]) await refuses(adOf(), NO_SOCIAL, w);
    for (const w of [{ place: "mac" as const, macSocial: true }, { place: "mac" as const, chat: "Claude Desktop", macSocial: true }]) expect((await go(adOf(), { ...who, ...w })).setup.subject!.type).toBe("socialAd");
  });
  test("the assistant and a chat app's job carry the Mac app's word on", async () => {
    const { startInputOf, startWho } = await import("./assistant"), { readInput } = await import("./chat-jobs");
    expect(startWho({ token: "t", team: "team1", chat: "Claude Desktop", macSocial: true } as never)).toMatchObject({ macSocial: true });
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app", macSocial: true })).toMatchObject({ macSocial: true });
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app" })).not.toHaveProperty("macSocial");
    const asked = startInputOf({ website: "larkfield.example", mode: "motivation", subject: { type: "socialPost", title: "Open", text: "We are open.", feed: "work", name: "Larkfield" } });
    expect(asked.subject).toMatchObject({ type: "socialPost", fields: { feed: "work", name: "Larkfield" } });
    expect((await go(asked)).setup.subject!.type).toBe("socialPost");
    expect((await go(startInputOf({ website: "larkfield.example", mode: "task", task: "Book", subject: { type: "prototype", title: "App", link: "https://proto.example/x", device: "phone" } }))).setup).toMatchObject({ mode: "task", devices: "phone" });
  });
  test("a retest: posts and banners name their own type, and a profile goes back to a Mac only with its word", async () => {
    const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
    const run = (type: string) => ({ ...example.run, setup: { ...example.run.setup, signedIn: false, subject: { type, title: "Boots", files: [], fields: {} } } });
    let type = "socialAd";
    vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
      if (name === "runs.get") return { status: "finished", host: "larkfield.example", place: "mac", limit: DOLLAR, body: JSON.stringify({ ...run(type), visits: [] }), visits: example.run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })) };
      if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
      throw new Error(`Not reached in tests: ${name}`);
    }) as never);
    const w = { token: "t", team: "team1" as never, source: "web" as const }, finding = example.run.analysis!.findings[0]!.id;
    const said = async (t: string, by = {}) => { type = t; return await failure(retest(w, "r1", finding, by)); };
    expect(await said("searchAd")).toBe("A search ad’s findings are checked with Fix and test again, or a new test.");
    expect(await said("socialAd")).toBe("A social ad’s findings are checked with Fix and test again, or a new test.");
    expect(await said("socialPost")).toBe("A social post’s findings are checked with Fix and test again, or a new test.");
    expect(await said("banner")).toBe("A banner ad’s findings are checked with a new test.");
    expect(await said("profile", { macAds: true })).toBe(NO_SOCIAL);
    expect(await said("profile", { macSocial: true })).toBeNull();
  });
});

describe("versions", () => {
  const other = (text: string, fields: Record<string, string | undefined> = {}): Asked => adOf({ text }, fields).subject!;
  test("three ads are one comparison: the same people, seed and surroundings, each with its share of the limit", async () => {
    put("blue", png(1080, 1080));
    await startTest({ ...who, source: "web" }, adOf({}, {}, { spendLimit: 10, versions: [other("Dry feet"), { ...other("Blue", { seed: "00000001", feed: undefined }), files: ["blue"] }] }), start);
    const sent = called("runs.create")[0]!.args as { uuid: string; body: string; limit: number; host: string; other: { uuid: string; body: string; host: string; relation: string }; more: { uuid: string; body: string; host: string }[] };
    expect(sent.other.relation).toBe("versions");
    expect(sent.more).toHaveLength(1);
    const setups = [sent.body, sent.other.body, sent.more[0]!.body].map((b) => (JSON.parse(b) as Run).setup);
    expect(setups.map((s) => s.subject!.text)).toEqual(["New boots", "Dry feet", "Blue"]);
    expect(setups.map((s) => s.subject!.fields.sizes)).toEqual(["1080x1350", "1080x1350", "1080x1080"]);
    expect(setups.map((s) => s.subject!.fields.landing)).toEqual(["ok", "ok", "ok"]);
    const { subject: _, ...first } = setups[0]!;
    for (const { subject, ...rest } of setups) { expect(rest).toEqual(first); expect(subject!.fields.seed).toBe(setups[0]!.subject!.fields.seed); expect(subject!.fields.feed).toBe("photo"); }
    expect(new Set([sent.uuid, sent.other.uuid, sent.more[0]!.uuid]).size).toBe(3);
    expect([sent.host, sent.other.host, sent.more[0]!.host]).toEqual(Array(3).fill("larkfield.example"));
    expect(sent.limit).toBe(3.33 * DOLLAR);
    expect(called("runs.ready")[0]!.args).toMatchObject({ tests: 3 });
  });
  const newsletter = { type: "newsletter", title: "Hi", text: "Hello", fields: { fromAddress: "a@larkfield.example" } } as Asked;
  test.each<[string, () => Input, string, Record<string, unknown>?]>([
    ["newsletters", () => ({ url: "larkfield.example", subject: newsletter, versions: [newsletter] }), "Only social ads, social posts and banners can be compared as versions here."],
    ["websites", () => ({ url: "larkfield.example", versions: [other("Dry feet")] }), "Only social ads, social posts and banners can be compared as versions here."],
    ["two types", () => adOf({}, {}, { versions: [post().subject] }), "Each version must be the same kind of test."],
    ["on a Mac", () => adOf({}, {}, { versions: [other("Dry feet")] }), "A comparison of versions runs on climbOS servers.", { place: "mac", macSocial: true }],
    ["with a chat app", () => adOf({}, {}, { versions: [other("Dry feet")] }), "A comparison of versions runs on climbOS servers.", { place: "mac", chat: "Claude Desktop" }],
    ["with a second group", () => adOf({}, {}, { versions: [other("Dry feet")], confirm: true }), ONE_GROUP],
    ["with several groups", () => adOf({}, {}, { versions: [other("Dry feet")], sets: ["built-in", "us-professionals"] }), ONE_GROUP],
    ["with a landing page test", () => adOf({}, {}, { versions: [other("Dry feet")], landing: true }), ONE_GROUP],
    ["four", () => adOf({}, {}, { versions: [other("a"), other("b"), other("c")] }), "Compare up to three versions."],
    ["with too little to spend", () => adOf({}, {}, { versions: [other("a"), other("b")], spendLimit: 0.2 }), "A spending limit of $0.20 is too low for 3 versions. Each needs at least $0.10."],
    ["in two feeds", () => adOf({}, {}, { versions: [other("a", { feed: "work" })] }), "Every version must be shown in the same feed."],
    ["that are the same, whatever they are called", () => adOf({}, {}, { versions: [other("a"), { ...other(" a "), title: "Another name" }] }), "Make the versions different."],
    ["with a bad picture in the last", () => adOf({}, {}, { versions: [other("a"), { ...other("b"), files: [put("x", words("<svg/>"))] }] }), "x.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side."],
    ["of banners with no device in common", () => banners([[320, 50]], {}, { versions: [banners([[728, 90]]).subject] }), "These versions have no size for the same device. Give each one a size for phones, or each one a size for computers."],
  ])("refuses %s", async (_, input, said, w) => { await refuses(input(), said, w); });
  test("a quick comparison without a limit gives each version a quick check's own", async () => {
    expect((await go(adOf({}, {}, { quick: true, versions: [other("a")] }))).limit).toBe(4 * DOLLAR);
    expect((await go(adOf({}, {}, { quick: true }))).limit).toBe(4 * DOLLAR);
  });
  test("an audience test takes none", () => { expect(() => audiencesOf(adOf({}, {}, { versions: [other("a")], sets: ["built-in", "us-professionals"] }))).toThrow(ONE_GROUP); });
  test("banners play where every version has a size", async () => {
    expect((await go(banners([[320, 50], [728, 90]], {}, { versions: [banners([[728, 90]]).subject] }))).setup.devices).toBe("desktop");
    expect((await go(banners([[728, 90]], {}, { versions: [banners([[320, 50], [728, 90]]).subject] }))).setup.devices).toBe("desktop");
  });
});

describe("started once", () => {
  const w = { ...who, source: "web" as const };
  test("a double click makes one test", async () => {
    const input = adOf(), both = await Promise.allSettled([startTest(w, input, start), startTest(w, input, start)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(called("runs.create")).toHaveLength(1);
    expect(web).toHaveBeenCalledTimes(1);
  });
  test("a lost answer sends the same test again, not another", async () => {
    creates.push(lost);
    await startTest(w, adOf(), start);
    expect(new Set(called("runs.create").map((c) => c.args.uuid)).size).toBe(1);
    expect(called("runs.create")).toHaveLength(2);
  });
  test("a refused start gives its place back; a key used before asks nothing outside", async () => {
    expect(await failure(startTest(w, adOf({}, { button: "Go" }), start))).toBe("Choose one of the listed buttons.");
    expect(locks.size).toBe(0);
    ready = () => false;
    await startTest({ ...w, key: "k1" }, adOf(), start);
    expect(web).not.toHaveBeenCalled();
    expect(called("runs.create")[0]!.args).toMatchObject({ key: "k1" });
  });
  test("an audience test shares one subject, read once, on the devices it fits", async () => {
    const parts = await prepareAudiences(who, banners([[320, 50]]), start, ["built-in", "us-professionals"]);
    expect(parts[0]!.setup.subject).toEqual(parts[1]!.setup.subject);
    expect(parts.map((p) => p.setup.devices)).toEqual(["phone", "phone"]);
    expect(web).toHaveBeenCalledTimes(1);
    await startAudiences(w, adOf(), start, ["built-in", "us-professionals"]);
    expect(called("studies.create")).toHaveLength(1);
    expect(called("runs.ready").at(-1)!.args).toMatchObject({ tests: 2 });
  });
});

describe("pictures in a Page test", () => {
  const page = (files: string[], more: Partial<Asked> = {}): Input => ({ url: "larkfield.example", subject: { type: "page", title: "Menu", files, ...more } });
  const SIDE = "is too large to show. A picture on a page can be 30,000 pixels a side at most.", PIXELS = "is too large to show. A picture on a page can be 64 million pixels at most.";
  test("one that is too large is refused before the link is opened, and told which limit it is over", async () => {
    await refuses(page([put("a", png(400, 30_001))], { link: "https://larkfield.example/x.png" }), `a.png ${SIDE}`);
    await refuses(page([put("a", png(8001, 8000))]), `a.png ${PIXELS}`);
    await refuses(page([put("a", words("<svg/>"))]), "a.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF.");
  });
  test("one from the link that is too large isn't kept", async () => {
    web.mockImplementation(async () => new Response(png(9000, 9000) as BodyInit, { headers: { "content-type": "image/png" } }));
    expect(await failure(go(page([], { link: "https://larkfield.example/x.png" })))).toBe(`x.png ${PIXELS}`);
    expect(called("assets.uploadUrl")).toEqual([]);
  });
  test("six 24-megapixel phone photos and five long screenshots start: the test server draws them smaller", async () => {
    expect((await go(page([1, 2, 3, 4, 5, 6].map((n) => put(`p${n}`, jpeg(4284, 5712), "image/jpeg", `p${n}.jpg`))))).setup.subject!.files).toHaveLength(6);
    expect((await go(page([1, 2, 3, 4, 5].map((n) => put(`s${n}`, png(2560, 12_000), "image/png", `s${n}.png`))))).setup.subject!.files).toHaveLength(5);
    // Long phone screenshots, which the test server draws at its narrowest width.
    for (const [count, tall] of [[7, 15_000], [4, 26_000]] as const) expect((await go(page(Array.from({ length: count }, (_, n) => put(`t${tall}-${n}`, png(1290, tall), "image/png", `t${n}.png`))))).setup.subject!.files).toHaveLength(count);
  });
  test("ten 30,000-pixel phone screenshots are too much together, and refused before anything is paid or fetched", async () => {
    const long = (n: number) => put(`l${n}`, png(1290, 30_000), "image/png", `l${n}.png`), MANY = "These pictures are too large to show together. Use fewer or shorter pictures.";
    calls.length = 0;
    await refuses(page([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(long)), MANY);
    // Never drawn larger than they are: three of these fit, and a link's picture counts with them.
    expect(await failure(go(page([1, 2, 3].map(long))))).toBeNull();
    web.mockImplementation(async () => new Response(png(1290, 30_000) as BodyInit, { headers: { "content-type": "image/png" } }));
    calls.length = 0;
    expect(await failure(go(page([1, 2, 3].map(long), { link: "https://larkfield.example/x.png" })))).toBe(MANY);
    expect(called("assets.uploadUrl")).toEqual([]);
  });
  test("64 million pixels, a long screenshot and a page without pictures are as before", async () => {
    const { setup } = await go(page([put("a", png(8000, 8000)), put("b", png(8000, 8000), "image/jpeg", "b.jpg")]));
    expect(setup.subject).toEqual({ type: "page", title: "Menu", files: [{ name: "a.png", mime: "image/png", asset: "a" }, { name: "b.jpg", mime: "image/jpeg", asset: "b" }].map((f) => ({ ...f, size: uploads.get(f.asset)!.bytes.length })), fields: {} });
    expect(await failure(go(page([put("long", png(1280, 30_000))])))).toBeNull();
    calls.length = 0;
    await go(page([], { text: "Soup" }));
    expect(called("assets.sources")).toEqual([]);
    expect(called("runs.ready")).toEqual([]);
  });
});

test("a profile of posts alone starts", async () => {
  expect((await go(social("profile", {}, { style: "short", posts: "We’re open" }))).setup.subject!.fields).toMatchObject({ style: "short", posts: "We’re open" });
});

test("long captions, words said and posts are kept whole, also through the assistant", async () => {
  const long = "a ".repeat(9_999) + "z", { startInputOf } = await import("./assistant");
  put("clip", mp4(10), "video/mp4", "clip.mp4");
  expect((await go(adOf({ files: ["clip"] }, { captions: long, speech: long }))).setup.subject!.fields).toMatchObject({ captions: long, speech: long });
  const asked = (posts: string) => startInputOf({ website: "larkfield.example", mode: "motivation", subject: { type: "profile", title: "Lark", text: "Boots", posts } });
  expect((await go(asked(long))).setup.subject!.fields.posts).toBe(long);
  expect(await failure(go(asked("x".repeat(20_001))))).toBe("The posts are over 20,000 characters.");
});

test("subjectOf reads one on its own, and what programs read of a finished one says what it can't tell", async () => {
  expect(await subjectOf(who, post())).toMatchObject({ type: "socialPost", fields: { feed: "work" } });
  const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
  expect(summaryOf({ ...example.run, setup: { ...example.run.setup, subject: { type: "socialPost", title: "Open", files: [], fields: {} } } })).toMatchObject({ note: "Simulated viewers are good at finding problems. They don’t predict reach, likes, comments or shares." });
});
