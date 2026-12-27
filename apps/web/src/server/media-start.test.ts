// Starting a test of a video, a song or a recording: the server reads what the browser prepared, measures the clips itself, and refuses what a test couldn't play or what would be paid for twice over.
// YouTube is never asked here: what it would say is made up.
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Setup } from "@climbos/engine";
import { partsAhead, type PreparedFile } from "@climbos/engine/media";
import { MOST_CLIP, PREPARED } from "@climbos/cloud/uploads";
import { png } from "../../../../packages/scenes/src/pictures.fixture";
import { clip } from "./clip.fixture";

// The types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const tube = vi.hoisted(() => ({ asked: [] as string[], says: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test", site: () => "https://climbos.test" }));
vi.mock("./link", async (original) => ({ ...(await original<object>()), fetchPublic: async (address: string) => {
  tube.asked.push(address);
  if (tube.says instanceof Error) throw tube.says;
  if (new URL(address).hostname === "i.ytimg.com") return { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mime: "image/jpeg", name: "hq.jpg" };
  return { bytes: new TextEncoder().encode(JSON.stringify(tube.says)), mime: "application/json", name: "oembed" };
} }));
const { DOLLAR } = await import("@climbos/cloud/money"), { prepare, prepareAudiences, startTest } = await import("./tests"), { cloud, CloudError } = await import("./cloud"), { listeningOf, readingOf } = await import("@/lib/costs"), { readingCost, roomFor } = await import("@/lib/more-cost"), { custom } = await import("./actions");

type Input = Parameters<typeof prepare>[1];
const MODEL = "claude-opus-5-6", use = { visitors: MODEL, report: MODEL, prepare: MODEL, situations: MODEL, check: MODEL } as never, who = { token: "t", team: "team1" as never };
const start = { defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 2 }, use, models: false } as unknown as Parameters<typeof prepare>[2];
const failure = async (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
const uploads = new Map<string, { name: string; mime: string; bytes: Uint8Array; size?: number }>(), calls: { name: string; args: Record<string, unknown> }[] = [], can = { ready: true, links: true, heard: [] as string[] };
const put = (name: string, mime: string, bytes: Uint8Array | string, id = name, size?: number) => { uploads.set(id, { name, mime, bytes: typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes, size }); return id; };
let film: Uint8Array, sound: Uint8Array, upright: Uint8Array;
beforeAll(async () => { [film, sound, upright] = await Promise.all([clip(42, "video/mp4"), clip(240, "audio/webm"), clip(42, "video/webm")]); });

const LOOKS = Array.from({ length: 6 }, (_, n) => ({ picture: `first-${n + 1}.jpg`, place: n + 1 })), ID = "dQw4w9WgXcQ";
const loud = (seconds: number) => ({ loudness: Array<number>(Math.ceil(seconds)).fill(0.5), quiet: [] as [number, number][], bpm: null });
const short = (over: Partial<PreparedFile> = {}): PreparedFile => ({ v: 1, seconds: 42, width: 1080, height: 1920, clips: [{ name: "clip-1.mp4", from: 0, to: 42 }], stills: [0, 3, 8, 18, 28, 38].map((at, n) => ({ name: `still-${n + 1}.jpg`, at })), measured: loud(42), ...over });
const tune = (over: Partial<PreparedFile> = {}): PreparedFile => ({ v: 1, seconds: 240, clips: [{ name: "clip-1.webm", from: 0, to: 240 }], stills: [], measured: loud(240), ...over });
/** Stores what a browser would, and gives the ids. */
const store = (p: PreparedFile, clips: [string, string, Uint8Array][], tag = "") => [put("prepared.json", PREPARED, JSON.stringify(p), `p${tag}`), ...clips.map(([name, mime, bytes]) => put(name, mime, bytes, name + tag)), ...p.stills.map((s) => put(s.name, "image/jpeg", png(540, 960), s.name + tag)), ...(p.first ? p.first.orders.map((o) => put(o.picture, "image/jpeg", png(1200, 960), o.picture + tag)) : [])];
const asked = (type: string, files: string[], fields: Record<string, string>, more: object = {}): Input => ({ url: "https://larkfield.example", count: 10, subject: { type, title: "Five dinners", files, fields, ...more } });
const setup = async (input: Input) => (await prepare(who, input, start)).setup as Setup;

beforeEach(() => {
  uploads.clear(); calls.length = 0; tube.asked.length = 0; Object.assign(can, { ready: true, links: true, heard: [] });
  tube.says = { title: "Five dinners, one hour", author_name: "Ann Cooks", thumbnail_url: `https://i.ytimg.com/vi/${ID}/hqdefault.jpg` };
  vi.stubGlobal("fetch", async (url: string | URL) => { const id = decodeURIComponent(/^https:\/\/files\.invalid\/(.+)$/.exec(String(url))![1]!); return new Response(uploads.get(id)!.bytes as BodyInit); });
  vi.mocked(cloud).mockImplementation((async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "runs.sets") return [];
    if (name === "teams.get") return { ...start, role: "member", pays: "credit" };
    if (name === "models.ofTeam") return { team: "team1", use };
    if (name === "models.listening") return { ready: can.ready, links: can.links, model: "gemini-3.8-flash" };
    if (name === "projects.names") return { names: [], last: { any: null, types: [] } };
    if (name === "assets.info") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, name: u.name, mime: u.mime, size: u.size ?? u.bytes.byteLength }] : []; });
    if (name === "listen.known") return (args.ids as string[]).filter((id) => can.heard.includes(id));
    if (name === "assets.sources") return (args.ids as string[]).flatMap((id) => { const u = uploads.get(id); return u ? [{ id, mime: u.mime, url: `https://files.invalid/${encodeURIComponent(id)}` }] : []; });
    if (name === "runs.create") return { uuid: args.uuid, status: "queued" };
    throw new Error(`${name} isn't asked`);
  }) as never);
});

describe("a file", () => {
  test("becomes the subject, with its files by name and its length as the server measured it", async () => {
    const files = store(short(), [["clip-1.mp4", "video/mp4", film]]), s = await setup(asked("video", files, { form: "short", line: "never told", seconds: "3", other: "x" }));
    expect(s.subject).toEqual({ type: "video", title: "Five dinners", fields: { form: "short", seconds: "42" }, files: files.map((id) => ({ asset: id, name: uploads.get(id)!.name, mime: uploads.get(id)!.mime, size: uploads.get(id)!.bytes.byteLength })) });
    expect([s.mode, s.url.startsWith("https://scene.")]).toEqual(["motivation", true]);
    const heard = await setup(asked("song", store(tune({ first: { title: "Kitchen Light", line: "Ana Reyes", orders: LOOKS } }), [["clip-1.webm", "audio/webm", sound]], "s"), { artist: " Ana\nReyes ", genre: "A party" }, { title: "Kitchen Light" }));
    expect(heard.subject!.fields).toEqual({ form: "vocals", artist: "Ana Reyes", genre: "A party", seconds: "240" });
    // YouTube has nothing to do with it.
    expect(tube.asked).toEqual([]);
  });
  test("that was listened to before is tested again, though its clip is no longer stored", async () => {
    const files = store(short(), [["clip-1.mp4", "video/mp4", film]]), of = asked("video", files, { form: "short" });
    uploads.get("clip-1.mp4")!.bytes = new Uint8Array([0]);
    expect(await failure(prepare(who, of, start))).toMatch(/clip/);
    can.heard = ["clip-1.mp4"];
    expect((await setup(of)).subject!.files.map((f) => f.name)).toContain("clip-1.mp4");
  });
  test("with an ad between songs is played without reasons to come, which are neither written nor paid for", async () => {
    const s = await setup(asked("audioAd", store(tune(), [["clip-1.webm", "audio/webm", sound]]), { form: "ad", brand: "Tidy Pots" }));
    expect(s.mode).toBe("blind");
    const parts = partsAhead(240, []), cost = (type: string) => readingCost(readingOf(use, { type, form: type === "audioAd" ? "ad" : "episode", parts } as never), 10).likely;
    expect(cost("audioAd")).toBeLessThan(cost("spoken"));
  });
  test("made by Firefox is taken as well, and a cover beside it", async () => {
    const files = [...store(short({ clips: [{ name: "clip-1.webm", from: 0, to: 42 }] }), [["clip-1.webm", "video/webm", upright]]), put("cover.jpg", "image/jpeg", png(320, 180))];
    expect((await setup(asked("video", files, { form: "youtube" }))).subject!.files).toHaveLength(9);
  });
  test("is refused when anything of it is missing, too much or not what it says, in one sentence and before anything starts", async () => {
    const good = [["clip-1.mp4", "video/mp4", film]] as [string, string, Uint8Array][], no = async (files: string[], fields: Record<string, string> = { form: "short" }, type = "video") => failure(prepare(who, asked(type, files, fields), start));
    expect(await no([])).toBe("Add the video to test.");
    expect(await no([put("clip-1.mp4", "video/mp4", film)])).toBe("Add the video to test.");
    expect(await no(store(short(), []))).toBe("This video can’t be read: one of its clips is missing.");
    expect(await no(store(short(), good).filter((id) => id !== "still-3.jpg"))).toBe("This video can’t be read: one of its stills is missing.");
    expect(await no([...store(short(), good), put("more.jpg", "image/jpeg", png(10, 10))])).toBe("This video can’t be read: there is something in it that climbOS didn’t make.");
    expect(await no([put("prepared.json", PREPARED, "{"), "clip-1.mp4"])).toBe("This file can’t be read: it isn’t a file climbOS made.");
    expect(await no(store(short({ seconds: 4000 }), good))).toBe("This file can’t be read: it isn’t between a second and 60 minutes long.");
    expect(await no(store(short({ first: { title: "x", orders: LOOKS } }), good).filter((id) => id !== "first-2.jpg"))).toBe("This video can’t be read: a picture of its first look is missing.");
    expect(await no(store(short(), [["clip-1.mp4", "video/mp4", new Uint8Array(400).fill(7)]]))).toBe("This video can’t be read: one of its clips is damaged.");
    // Whatever the browser said, the price follows what the clips hold.
    expect(await no(store(short({ seconds: 20, clips: [{ name: "clip-1.mp4", from: 0, to: 20 }], stills: [{ name: "still-1.jpg", at: 0 }], measured: loud(20) }), good))).toBe("This video can’t be read: a clip isn’t as long as it says.");
    expect(await no(store(short(), [["clip-1.mp4", "video/mp4", film]]).map((id) => { if (id === "clip-1.mp4") uploads.get(id)!.size = MOST_CLIP + 1; return id; }))).toBe("This video can’t be read: a clip is over 16 MB.");
    // Stills are counted at the size the browser makes them, and a picture that is none is none.
    uploads.clear(); const big = store(short(), good); uploads.get("still-1.jpg")!.bytes = png(4000, 3000); expect(await no(big)).toBe("This video can’t be read: a still is too large.");
    uploads.get("still-1.jpg")!.bytes = new Uint8Array([1, 2, 3]); expect(await no(big)).toContain("still-1.jpg isn’t a picture climbOS can show.");
    // Sound with a picture in it, and a video without one.
    expect(await no(store(tune({ clips: [{ name: "clip-1.mp4", from: 0, to: 240 }] }), good), {}, "song")).toBe("This song can’t be read: its clips aren’t the right kind.");
    expect(await no(store(tune(), [["clip-1.webm", "audio/webm", sound]]))).toBe("This video can’t be read: its clips aren’t the right kind.");
    expect(await no(store(tune(), [["clip-1.webm", "audio/webm", sound]]), { form: "opera" }, "song")).toBe("form: use vocals or instrumental.");
    // At the end people are asked whose ad it was, and somebody has to know.
    expect(await no(store(tune(), [["clip-1.webm", "audio/webm", sound]]), { form: "jingle", brand: " " }, "audioAd")).toBe("Type whose ad it is.");
    expect(calls.some((c) => c.name === "runs.create")).toBe(false);
  });
  test("is never played on a Mac or by a chat app yet", async () => {
    const input = asked("video", store(short(), [["clip-1.mp4", "video/mp4", film]]), { form: "short" });
    for (const by of [{ place: "mac" as const, macPages: true, macMore: true }, { place: "mac" as const, chat: "Claude", macPages: true }]) expect(await failure(prepare({ ...who, ...by }, input, start))).toBe("This Mac can’t play this kind of test yet. Update climbOS, or run the test on climbOS servers.");
  });
  test("starts nothing while nobody can listen", async () => {
    can.ready = false;
    expect(await failure(prepare(who, asked("video", store(short(), [["clip-1.mp4", "video/mp4", film]]), { form: "short" }), start))).toBe("Video and sound can’t be tested at the moment. Nothing was started or charged.");
  });
});
describe("a YouTube link", () => {
  const link = (l: string, seconds = "754", more: Record<string, string> = {}) => asked("video", [], { form: "youtube", seconds, ...more }, { link: l, title: "" });
  test("needs no file: its title is YouTube's until one is typed, and its length the person's", async () => {
    const s = await setup(link(`youtu.be/${ID}?t=3`));
    expect(s.subject).toEqual({ type: "video", title: "Five dinners, one hour", files: [], fields: { form: "youtube", link: `https://www.youtube.com/watch?v=${ID}`, seconds: "754" } });
    expect(tube.asked).toEqual([`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ID}`)}`]);
    expect((await setup({ ...link(`youtu.be/${ID}`), subject: { ...link(`youtu.be/${ID}`).subject!, title: "Mine" } })).subject!.title).toBe("Mine");
  });
  test("may come with its first look", async () => {
    const first = { v: 1, seconds: 754, clips: [], stills: [], first: { title: "Five dinners", orders: LOOKS } } as PreparedFile, input = link(`youtu.be/${ID}`);
    expect((await setup({ ...input, subject: { ...input.subject!, files: store(first, []) } })).subject!.files).toHaveLength(7);
    expect(await failure(prepare(who, { ...input, subject: { ...input.subject!, files: store(short(), [["clip-1.mp4", "video/mp4", film]]) } }, start))).toBe("Add the video file or a link, not both.");
  });
  test("is refused with its reason", async () => {
    const no = (i: Input) => failure(prepare(who, i, start));
    expect(await no(link("https://vimeo.com/123"))).toBe("Paste the address of a YouTube video, such as youtube.com/watch?v=…");
    expect([await no(link(`youtu.be/${ID}`, "")), await no(link(`youtu.be/${ID}`, "0")), await no(link(`youtu.be/${ID}`, "12.5"))]).toEqual(Array(3).fill("Say how long the video is, as a whole number of seconds in fields.seconds."));
    expect(await no(link(`youtu.be/${ID}`, "3601"))).toBe("A test takes up to 60 minutes, so choose a shorter video.");
    expect(await no({ ...link(`youtu.be/${ID}`), subject: { type: "song", title: "x", files: [], fields: { seconds: "60" }, link: `youtu.be/${ID}` } })).toBe("Only a video can be tested from a link, so add the file.");
    for (const [status, says] of [[401, "This video is private or may not be shown elsewhere, so add the video file."], [403, "This video is private or may not be shown elsewhere, so add the video file."], [404, "There is no public video at this address."], [undefined, "YouTube couldn’t be reached. Try again in a minute."], [500, "YouTube couldn’t be reached. Try again in a minute."]] as const) {
      tube.says = Object.assign(new CloudError("invalid", "x"), { status }); expect([status, await no(link(`youtu.be/${ID}`))]).toEqual([status, says]);
    }
    can.links = false; expect(await no(link(`youtu.be/${ID}`))).toBe("YouTube links can’t be tested at the moment, so add the video file.");
  });
});
describe("what the page is told", () => {
  const request = new Request("https://climbos.test"), ask = { token: "t", request };
  test("of a link: its title and picture, and only a picture from YouTube's own host is opened", async () => {
    const look = (link: string) => custom["media.link"](ask, { team: "team1" as never, link });
    expect(await look(`youtu.be/${ID}`)).toEqual({ id: ID, title: "Five dinners, one hour", by: "Ann Cooks", picture: "data:image/jpeg;base64,/9j/" });
    for (const from of ["https://evil.test/a.jpg", "http://i.ytimg.com/a.jpg", "https://i.ytimg.com.evil.test/a.jpg", "https://i.ytimg.com:8080/a.jpg", 7]) { tube.asked.length = 0; tube.says = { title: "T", thumbnail_url: from }; expect([from, (await look(`youtu.be/${ID}`)).picture, tube.asked.length]).toEqual([from, null, 1]); }
    expect(await failure(look("https://evil.test"))).toContain("Paste the address of a YouTube video");
  });
  test("whether links are taken: yes, unless the switch says no, also when nobody can say", async () => {
    const about = () => custom["media.about"](ask, { team: "team1" as never });
    expect(await about()).toEqual({ ready: true, links: true });
    can.links = false; expect(await about()).toEqual({ ready: true, links: false });
    vi.mocked(cloud).mockRejectedValueOnce(new Error("no such function")); expect(await about()).toEqual({ ready: true, links: true });
  });
  test("what it costs, with the listening apart, and never whose model listens", async () => {
    const cost = (p: object) => custom["tests.readingCost"](ask, { team: "team1" as never, type: "video", form: "short", looks: false, works: [partsAhead(42, [0, 3])], seconds: [42], ...p } as never);
    const [one] = await cost({});
    expect(one).toEqual(readingOf(use, { type: "video", form: "short", looks: false, parts: partsAhead(42, [0, 3]), listen: { seconds: 42, model: "gemini-3.8-flash" } }));
    expect(one!.listening).toBeCloseTo(listeningOf(42, "video", "gemini-3.8-flash"), 9);
    expect(JSON.stringify(one)).not.toMatch(/gemini/);
    for (const wrong of [{ seconds: undefined }, { seconds: [42, 42] }, { seconds: [0] }, { seconds: [4000] }]) expect(await failure(cost(wrong))).not.toBeNull();
  });
});
describe("the limit and several", () => {
  test("the usual limit makes room for listening and a long film", async () => {
    const s = await setup(asked("video", store(short(), [["clip-1.mp4", "video/mp4", film]]), { form: "short" })), r = readingOf(use, { type: "video", form: "short", parts: partsAhead(42, [0, 3, 8, 18, 28, 38]), listen: { seconds: 42, model: "gemini-3.8-flash" } });
    expect(s.spendLimit).toBe(Math.max(20, roomFor(readingCost(r, 10).likely)));
  });
  test("three versions of one form are compared, and a file with a link as well", async () => {
    const files = (tag: string, title: string) => ({ type: "video", title, files: store(short(), [["clip-1.mp4", "video/mp4", film]], tag), fields: { form: "youtube" } });
    await startTest({ ...who, source: "web" }, { ...asked("video", [], {}), subject: files("a", "A"), versions: [files("b", "B"), { type: "video", title: "C", files: [], fields: { form: "youtube", seconds: "50" }, link: `youtu.be/${ID}` }] }, start);
    const made = calls.find((x) => x.name === "runs.create")!.args as { body: string; other: { relation: string }; more: unknown[] };
    expect([made.other.relation, made.more.length]).toEqual(["versions", 1]);
    expect(await failure(prepare(who, { ...asked("video", [], {}), subject: files("a", "A"), versions: [{ ...files("b", "B"), fields: { form: "short" } }] }, start))).toBe("Every version must be the same kind of video.");
    expect(await failure(prepare(who, { ...asked("video", [], {}), subject: files("a", "A"), versions: [files("b", "A")] }, start))).toBe("Versions A and B are the same. Change one of them.");
  });
  test("several groups watch one film, which is read once", async () => {
    const [x, y] = await prepareAudiences(who, { ...asked("video", store(short(), [["clip-1.mp4", "video/mp4", film]]), { form: "short" }), sets: ["built-in", "us-professionals"], spendLimit: 60 }, start, ["built-in", "us-professionals"]);
    expect(x!.setup.subject).toEqual(y!.setup.subject);
    expect(x!.setup.spendLimit + y!.setup.spendLimit).toBeLessThanOrEqual(60);
    expect(calls.filter((c) => c.name === "assets.info")).toHaveLength(1);
  });
});
