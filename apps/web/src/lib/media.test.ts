// @vitest-environment happy-dom
// A film, a song or a recording on New test: preparing one at a time, sending its pieces two at a time, going on after a lost connection, why a start waits, and exactly what a start stores.
// Nothing here prepares, uploads or looks anything up: all three are made up.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readPrepared } from "@climbos/engine/media";
import { PREPARED } from "@climbos/cloud/uploads";
import { blank, type Draft, type DraftSubject } from "@/screens/app";
import { pickType } from "./pick-type";
import type { Prepared } from "./prepare/media";

type Job = { file: File; cancelled: boolean };
const up = vi.hoisted(() => ({ sent: [] as { name: string; type: string; pieces: boolean }[], files: new Map<string, File>(), going: 0, most: 0, fails: [] as string[], hold: null as Promise<unknown> | null, wrong: null as Error | null }));
vi.mock("./uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async (_: string, job: Job, mime: string, progress: (n: number) => void, pieces?: boolean) => {
  up.going++; up.most = Math.max(up.most, up.going);
  try {
    progress(0.5); await (up.hold ?? new Promise((r) => setTimeout(r, 1)));
    if (job.cancelled) return null;
    const at = up.fails.indexOf(job.file.name);
    if (at >= 0) { up.fails.splice(at, 1); throw up.wrong ?? new Error("The file didn’t arrive. Check the connection and try again."); }
    up.sent.push({ name: job.file.name, type: mime, pieces: pieces === true }); up.files.set(job.file.name, job.file); progress(1);
    return `id-${job.file.name}`;
  } finally { up.going--; }
} }));
const prep = vi.hoisted(() => ({ made: null as unknown, asked: [] as { name: string; kind: string; signal: AbortSignal; progress(p: number, what: string): void; done(p: unknown): void; fail(e: Error): void }[] }));
vi.mock("./prepare/media", () => ({ CannotPrepare: class extends Error {}, prepareMedia: (file: File, want: { kind: string }, on: { signal: AbortSignal; progress(p: number, what: string): void }) => new Promise((done, fail) => {
  on.signal.addEventListener("abort", () => fail(on.signal.reason));
  prep.asked.push({ name: file.name, kind: want.kind, signal: on.signal, progress: on.progress, done, fail });
  if (prep.made) done(prep.made);
}) }));
const mac = vi.hoisted(() => ({ hears: false, heard: null as unknown, asked: [] as { kind: string; seconds: number; clips: number; signal: AbortSignal }[], wait: null as Promise<unknown> | null }));
vi.mock("./mac", () => ({ macDoes: async () => mac.hears, hear: async (kind: string, seconds: number, clips: object[], on: { signal: AbortSignal; progress(p: number, what: string): void }) => { mac.asked.push({ kind, seconds, clips: clips.length, signal: on.signal }); on.progress(0.5, "Writing down what is said"); await mac.wait; return mac.heard; } }));
const tube = vi.hoisted(() => ({ says: null as unknown }));
vi.mock("./call", async (original) => ({ ...(await original<object>()), call: async (fn: string) => { if (fn !== "media.link") throw new Error(fn); if (tube.says instanceof Error) throw tube.says; return tube.says; } }));
const drawn = vi.hoisted(() => ({ asked: [] as unknown[][] }));
vi.mock("./first-look", async (original) => ({ ...(await original<object>()), drawLook: async (...a: unknown[]) => { drawn.asked.push(a); return Array.from({ length: 6 }, (_, i) => ({ file: new File(["x"], `first-${i + 1}.jpg`, { type: "image/jpeg" }), place: i + 1 })); } }));
vi.stubGlobal("createImageBitmap", async () => ({ width: 2, height: 3, close() {} }));
const M = await import("./media"), D = await import("./media-draft"), { typeLook } = await import("./type-looks");

const T = "team1" as never, blob = (n: number, type: string) => new Blob(["x".repeat(n)], { type });
const film = (over: Partial<Prepared> = {}): Prepared => ({ seconds: 42.4, width: 1080, height: 1920, clips: [{ from: 0, to: 42.4, blob: blob(900, "video/mp4"), mime: "video/mp4" }], stills: [0, 3, 8].map((at) => ({ at, jpeg: blob(30, "image/jpeg") })), measured: { loudness: Array<number>(43).fill(1 / 3), quiet: [[4, 7]], bpm: 96 }, ...over });
const file = (name = "dinners.mov") => new File(["the film itself"], name, { type: "video/quicktime" });
const of = (work: string | undefined, part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}, type: "video" | "song" | "audioAd" = "video"): Draft => { const d = pickType(blank(), type); return { ...d, ...more, subject: { ...d.subject!, title: "Five dinners", work, fields: { form: "short" }, ...part } as DraftSubject }; };
const add = (key = M.newMedia(), name?: string) => { M.addMedia(T, key, file(name), "video"); return key; };
const settled = (key: string) => vi.waitFor(() => { const m = M.mediaOf(key); if (!m.ready || !M.isSent(m)) throw new Error(JSON.stringify({ ...m, ready: Boolean(m.ready) })); });
const online = (on: boolean) => { vi.spyOn(navigator, "onLine", "get").mockReturnValue(on); window.dispatchEvent(new Event(on ? "online" : "offline")); };

beforeEach(() => { Object.assign(mac, { hears: false, heard: null, wait: null }); mac.asked.length = 0; M.allowSending(true); Object.assign(up, { going: 0, most: 0, fails: [], hold: null, wrong: null }); up.sent.length = 0; up.files.clear(); prep.asked.length = 0; prep.made = film(); drawn.asked.length = 0; tube.says = { id: "dQw4w9WgXcQ", title: "One hour", by: "Ann", picture: null }; });
afterEach(() => { M.stopAll(); vi.restoreAllMocks(); });

describe("preparing", () => {
  test("says how far it is and what it does, one file at a time", async () => {
    prep.made = null;
    const a = add(), b = add(undefined, "second.mov");
    await vi.waitFor(() => expect(prep.asked).toHaveLength(1));
    prep.asked[0]!.progress(0.42, "Making a small copy, part 2 of 3");
    expect([M.mediaOf(a).preparing, M.mediaOf(b).preparing, M.mediaOf(b).waits, M.isBusy()]).toEqual([{ p: 0.42, what: "Making a small copy, part 2 of 3" }, { p: 0, what: "" }, true, true]);
    prep.asked[0]!.done(film()); await vi.waitFor(() => expect(prep.asked).toHaveLength(2)); expect(M.mediaOf(b).waits).toBeUndefined();
    prep.asked[1]!.done(film()); await settled(a); await settled(b);
    expect(M.isBusy()).toBe(false);
  });
  test("a Mac that listens gets the clips, and what it heard goes into what a start stores", async () => {
    let go = () => {};
    Object.assign(mac, { hears: true, heard: { speech: { words: [{ from: 0, to: 1.5, text: "Five dinners." }], language: "en-US" }, music: { bpm: 104.2, key: "A minor", sections: [[0, 42.4]], loudness: -14.2 } }, wait: new Promise<void>((r) => { go = r; }) });
    prep.made = null; const key = add(); await vi.waitFor(() => expect(prep.asked).toHaveLength(1));
    prep.asked[0]!.progress(0.5, "Making a small copy"); expect(M.mediaOf(key).preparing).toEqual({ p: 0.4, what: "Making a small copy" });
    prep.asked[0]!.done(film({ measured: { loudness: Array(43).fill(0.5), quiet: [], bpm: null } }));
    await vi.waitFor(() => expect(M.mediaOf(key).preparing).toEqual({ p: 0.9, what: "Writing down what is said" })); expect(mac.asked).toMatchObject([{ kind: "video", seconds: 42.4, clips: 1 }]);
    go(); await settled(key);
    await D.sendMedia(T, of(key), () => {});
    expect(readPrepared(JSON.parse(await up.files.get("prepared.json")!.text()))).toMatchObject({ words: [{ from: 0, to: 1.5, text: "Five dinners." }], language: "en-US", measured: { bpm: 104.2, key: "A minor", sections: [[0, 42.4]] } });
    // It is still there after the page was loaded again.
    expect(M.keptOf(M.mediaOf(key))).toMatchObject({ words: [{ text: "Five dinners." }], language: "en-US" });
  });
  test("a Mac that heard nothing it is sure of changes nothing, and a film without sound isn't listened to", async () => {
    Object.assign(mac, { hears: true, heard: { speech: null, music: null } });
    prep.made = film({ measured: { loudness: Array(43).fill(0.5), quiet: [], bpm: 98 } }); const key = add(); await settled(key);
    expect(M.mediaOf(key).ready!.measured.bpm).toBe(98); expect(M.mediaOf(key).ready).not.toHaveProperty("words");
    prep.made = film({ measured: { loudness: [], quiet: [], bpm: null } }); await settled(add()); expect(mac.asked).toHaveLength(1);
  });
  test("can be stopped, and nothing half-made is left", async () => {
    prep.made = null; const key = add(); await vi.waitFor(() => expect(prep.asked).toHaveLength(1));
    M.clearMedia(key); expect(prep.asked[0]!.signal.aborted).toBe(true);
    prep.asked[0]!.done(film()); await new Promise((r) => setTimeout(r, 20));
    expect([M.mediaOf(key), up.sent.length, M.isBusy()]).toEqual([{ name: "" }, 0, false]);
    // The next one doesn't wait for the one that was stopped.
    prep.made = film(); add(key); await settled(key);
  });
  test("that fails keeps the reason", async () => {
    prep.made = null; const key = add(); await vi.waitFor(() => expect(prep.asked).toHaveLength(1));
    prep.asked[0]!.fail(new Error("This file is damaged or didn’t arrive whole, so save it again and add the new copy."));
    await vi.waitFor(() => expect(M.mediaOf(key).refused).toContain("damaged")); expect(D.mediaWhy(of(key))).toBe("Choose another file.");
  });
  test("a file that ends early says how much is missing, and can still be tested", async () => {
    prep.made = { ...film(), missing: { seconds: 95 } }; const key = add(); await settled(key);
    expect(M.mediaOf(key).ready!.missing).toBe(95); expect(D.mediaWhy(of(key))).toBeNull();
  });
});
describe("sending", () => {
  test("sends the clips, stills and nothing else, two at a time, and never the file itself", async () => {
    const key = add(); await settled(key);
    expect(up.sent.map((s) => s.name).sort()).toEqual(["clip-1.mp4", "still-1.jpg", "still-2.jpg", "still-3.jpg"]);
    expect([up.most, up.sent.every((s) => s.pieces), up.sent.find((s) => s.name === "clip-1.mp4")!.type]).toEqual([2, true, "video/mp4"]);
    for (const f of up.files.values()) expect(await f.text()).not.toContain("the film itself");
  });
  test("waits for the person's yes, and begins with it", async () => {
    M.allowSending(false); const key = add(); await vi.waitFor(() => expect(M.mediaOf(key).ready).toBeDefined());
    await new Promise((r) => setTimeout(r, 20)); expect([up.sent.length, D.mediaWhy(of(key))]).toEqual([0, null]);
    M.allowSending(true); await settled(key);
  });
  test("tries each piece once more, then says so and goes on where it stopped", async () => {
    up.fails = ["still-2.jpg"]; const a = add(); await vi.waitFor(() => { if (!M.isSent(M.mediaOf(a))) throw new Error(); }, 5000);
    up.sent.length = 0; up.fails = ["still-2.jpg", "still-2.jpg"]; const b = add(); await vi.waitFor(() => expect(M.mediaOf(b).failed).toBe("The file didn’t arrive. Check the connection and try again."), 5000);
    expect(D.mediaWhy(of(b))).toBe("Send the video again.");
    const before = up.sent.length; M.sendAgain(b); await settled(b); expect(up.sent.length - before).toBe(4 - before); expect(M.mediaOf(b).failed).toBeUndefined();
  });
  test("what climbOS refuses isn't tried again", async () => {
    const { Problem } = await import("./call");
    up.wrong = new Problem("slow_down", "That’s a lot of files in an hour. Wait a while, then go on."); up.fails = ["clip-1.mp4"];
    const key = add(); await vi.waitFor(() => expect(M.mediaOf(key).failed).toContain("a lot of files")); expect(up.fails).toEqual([]);
  });
  test("a lost connection is waited for, and counts as no try", async () => {
    online(false); const key = add(); await vi.waitFor(() => expect(M.mediaOf(key).lost).toBe(true));
    expect([up.sent.length, M.isBusy(), D.mediaWhy(of(key))]).toEqual([0, true, "Waiting for the connection."]);
    online(true); await settled(key); expect(M.mediaOf(key).lost).toBeUndefined();
  });
  test("what was sent a day ago is gone, so the file is asked for again", async () => {
    const key = add(); await settled(key); const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 23 * 3600_000);
    expect([M.isSent(M.mediaOf(key)), D.mediaWhy(of(key))]).toEqual([false, "Add the video again. Its copy was kept for a day."]);
  });
  test("a page that is loaded again finds what had arrived, and asks for the file when not all had", async () => {
    const key = add(); await settled(key); const kept = M.keptOf(M.mediaOf(key))!;
    expect(JSON.stringify(kept)).not.toContain("blob"); expect(JSON.parse(JSON.stringify(kept))).toEqual(kept);
    const cover = blob(3, "image/jpeg"); expect([M.backFrom("dinners.mov", kept, cover).own, M.backFrom("dinners.mov", { ...kept, sentAt: 0 }, cover)]).toEqual([false, { name: "", gone: "dinners.mov" }]);
    const again = M.newMedia(M.backFrom("dinners.mov", kept)); expect([M.isSent(M.mediaOf(again)), D.mediaWhy(of(again))]).toEqual([true, null]);
    M.allowSending(false); const half = add(); await vi.waitFor(() => expect(M.mediaOf(half).ready).toBeDefined()); M.allowSending(true);
    expect(M.keptOf({ ...M.mediaOf(half) })).toBeNull(); expect(M.mediaOf(M.newMedia(M.backFrom("dinners.mov", undefined)))).toMatchObject({ name: "", gone: "dinners.mov" });
  });
});
describe("a link", () => {
  test("is looked up once the typing stops, and says what YouTube says", async () => {
    const key = M.newMedia(); M.typeLink(T, key, "youtu.be/dQw4w9WgXcQ", 0); expect(M.mediaOf(key).asking).toBe(true);
    await vi.waitFor(() => expect(M.mediaOf(key).tube).toMatchObject({ id: "dQw4w9WgXcQ", title: "One hour", by: "Ann" }));
    const d = (fields: Record<string, string>) => of(key, { fields: { form: "youtube", from: "link", link: "youtu.be/dQw4w9WgXcQ", ...fields }, title: "" });
    expect([D.mediaWhy(d({})), D.mediaWhy(d({ min: "0", sec: "0" })), D.mediaWhy(d({ min: "61", sec: "0" })), D.mediaWhy(d({ min: "12", sec: "34" })), D.mediaWhy(d({ min: "60" }))]).toEqual(["Type how long the video is.", "Type how long the video is.", "A test takes up to 60 minutes, so choose a shorter video.", null, null]);
    expect(D.mediaCost(d({ min: "12", sec: "34" }))).toMatchObject({ type: "video", form: "youtube", looks: true, seconds: [754] });
    M.typeLink(T, key, "https://evil.test", 0); expect([M.mediaOf(key).tube, M.mediaOf(key).linkRefused]).toEqual([undefined, "Paste the address of a YouTube video, such as youtube.com/watch?v=…"]);
    tube.says = new Error("There is no public video at this address."); M.typeLink(T, key, "youtu.be/aaaaaaaaaaa", 0); await vi.waitFor(() => expect(M.mediaOf(key).linkRefused).toBe("There is no public video at this address."));
  });
});
describe("a start", () => {
  test("stores what was prepared as one file beside the pieces that are there, with its first look", async () => {
    const key = add(); await settled(key); up.sent.length = 0;
    const said: number[] = [], s = await D.sendMedia(T, of(key, { fields: { form: "youtube", line: " One\npan ", genre: "How-to", from: "file", min: "3" } }), (n) => said.push(n));
    // The first still stands for the thumbnail that nobody added.
    expect(up.sent.map((x) => x.name).sort()).toEqual(["cover.jpg", ...Array.from({ length: 6 }, (_, i) => `first-${i + 1}.jpg`), "prepared.json"]);
    expect(s.subject).toEqual({ type: "video", title: "Five dinners", files: ["id-prepared.json", "id-clip-1.mp4", "id-still-1.jpg", "id-still-2.jpg", "id-still-3.jpg", ...Array.from({ length: 6 }, (_, i) => `id-first-${i + 1}.jpg`), "id-cover.jpg"], fields: { form: "youtube", line: "One pan", genre: "How-to" } });
    const p = up.files.get("prepared.json")!, json = readPrepared(JSON.parse(await p.text()));
    expect([p.type, json.seconds, json.clips, json.stills[1], json.measured!.loudness[0], json.first!.title, json.first!.orders.length]).toEqual([PREPARED, 42.4, [{ name: "clip-1.mp4", from: 0, to: 42.4 }], { name: "still-2.jpg", at: 3 }, 0.333, "Five dinners", 6]);
    expect(said.at(-1)).toBe(1);
    // A second try sends nothing twice.
    up.sent.length = 0; await D.sendMedia(T, of(key, { fields: { form: "youtube", line: "One pan", genre: "How-to" } }), () => {}); expect(up.sent).toEqual([]);
  });
  test("a short has no first look, and needs no title", async () => {
    const key = add(); await settled(key); up.sent.length = 0;
    const s = await D.sendMedia(T, of(key, { title: "" }), () => {});
    expect([up.sent.map((x) => x.name), s.subject.title, drawn.asked.length]).toEqual([["prepared.json"], "", 0]);
  });
  test("a link sends its address, its length and only the pictures of its first look", async () => {
    const key = M.newMedia(); M.typeLink(T, key, "youtu.be/dQw4w9WgXcQ", 0); await vi.waitFor(() => expect(M.mediaOf(key).tube).toBeDefined());
    const d = of(key, { title: "", fields: { form: "youtube", from: "link", link: "youtu.be/dQw4w9WgXcQ", min: "12", sec: "34" } }), s = await D.sendMedia(T, d, () => {});
    expect(s.subject).toEqual({ type: "video", title: "One hour", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", files: ["id-prepared.json", ...Array.from({ length: 6 }, (_, i) => `id-first-${i + 1}.jpg`)], fields: { form: "youtube", seconds: "754" } });
    expect(readPrepared(JSON.parse(await up.files.get("prepared.json")!.text()))).toMatchObject({ seconds: 754, clips: [], stills: [], first: { title: "One hour" } });
    up.sent.length = 0; const plain = await D.sendMedia(T, of(key, { title: "x", fields: { ...d.subject!.fields!, form: "short" } }), () => {}); expect([plain.subject.files, up.sent]).toEqual([[], []]);
  });
  test("waits for an ad's brand, and for versions that differ", async () => {
    const key = add(); await settled(key);
    expect([D.mediaWhy(of(key, { fields: { form: "jingle" } }, {}, "audioAd")), D.mediaWhy(of(key, { fields: { form: "jingle", brand: "Tidy Pots" } }, {}, "audioAd"))]).toEqual(["Type whose ad it is.", null]);
    prep.made = film({ clips: [{ from: 0, to: 42.4, blob: blob(901, "video/mp4"), mime: "video/mp4" }] }); const b = add(); await settled(b); prep.made = film(); const c = add(); await settled(c); const v = (work: string, title = "Five dinners") => ({ type: "video" as const, title, text: "", files: [], fields: {}, work });
    expect(D.mediaWhy(of(key, {}, { versions: [v(M.newMedia())] }))).toBe("Version B: Add the video to test.");
    expect(D.mediaWhy(of(key, {}, { versions: [v(b)] }))).toBeNull(); expect(D.mediaWhy(of(key, {}, { versions: [v(c)] }))).toBe("Versions A and B are the same. Change one of them.");
    expect(D.mediaCost(of(key, {}, { versions: [v(b)] }))!.seconds).toEqual([42.4, 42.4]);
  });
  test("again brings back what was typed, and asks for the file, or knows the link", () => {
    expect(D.mediaAgain({ type: "song", title: "Kitchen Light", files: [], fields: { form: "vocals", artist: "Ana Reyes", seconds: "240" } })).toEqual({ type: "song", title: "Kitchen Light", text: "", files: [], fields: { form: "vocals", artist: "Ana Reyes" } });
    expect(D.mediaAgain({ type: "video", title: "x", files: [], fields: { form: "youtube", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", seconds: "754" } }).fields).toEqual({ form: "youtube", from: "link", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", min: "12", sec: "34" });
    expect(typeLook("video").title).toBe("Video");
  });
});
