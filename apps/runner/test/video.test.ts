// A video's still frames, drawn in a sealed browser of their own. Uploaded files can lie, so most of these are files that do.
import { readFileSync } from "node:fs";
import type { Subject } from "@climbos/engine";
import sharp from "sharp";
import { webkit, type Browser } from "playwright";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { subjectFiles, TOO_MANY_SCREENS, unreadPicture, unreadScreens, wrongSize } from "../src/subject.ts";
import { tinyFrames, UNREAD_HEVC, UNREAD_VIDEO, videoFrames } from "../src/video.ts";

const clip = (name: string) => new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
const MP4 = clip("clip.mp4"), MOV = clip("clip.mov");
const text = (s: string) => new TextEncoder().encode(s);

/** Where these letters are in a file, each time. */
const find = (b: Uint8Array, word: string) => { const at: number[] = []; for (let i = Buffer.from(b).indexOf(word); i >= 0; i = Buffer.from(b).indexOf(word, i + 1)) at.push(i); return at; };
/** A copy with something changed in it. */
const changed = (b: Uint8Array, change: (copy: Buffer) => void) => { const copy = Buffer.from(b); change(copy); return new Uint8Array(copy); };
const rename = (from: string, to: string) => (b: Buffer) => { for (const at of find(b, from)) b.write(to, at, "latin1"); };

async function centre(jpeg: Uint8Array): Promise<string> {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true }), at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return [0, 1, 2].map((c) => (data[at + c]! > 128 ? 1 : 0)).join("");
}
const COLOURS = { red: "100", green: "010", blue: "001", yellow: "110", white: "111" };

// Every browser opened for a video, and what was asked for in it.
let opened: Browser[] = [], asked: string[] = [], dialogs = 0;
/** What a test does to a browser once it is open. */
let meddle: (b: Browser) => void = () => {};
const launch = webkit.launch.bind(webkit);
beforeEach(() => {
  opened = []; asked = []; dialogs = 0; meddle = () => {};
  vi.spyOn(webkit, "launch").mockImplementation(async (o) => {
    const b = await launch(o), context = b.newContext.bind(b);
    opened.push(b);
    b.newContext = async (options) => {
      const c = await context(options);
      c.on("request", (r) => asked.push(new URL(r.url()).origin));
      c.on("page", (p) => p.on("dialog", () => dialogs++));
      return c;
    };
    meddle(b);
    return b;
  });
});
// Whatever happened, no browser is left running.
afterEach(async () => { await vi.waitFor(() => expect(opened.filter((b) => b.isConnected())).toEqual([]), 12_000); vi.restoreAllMocks(); });

describe("still frames of a video", () => {
  test.each([["an MP4", MP4], ["a MOV", MOV]])("%s gives a frame at each time, and nothing outside is asked for", async (_, video) => {
    const { frames, seconds, late, speech } = await videoFrames(video);
    expect(frames.map((f) => f.at)).toEqual([0, 1, 2, 3, 6]);
    expect(await Promise.all(frames.map((f) => centre(f.jpeg)))).toEqual([COLOURS.red, COLOURS.green, COLOURS.blue, COLOURS.yellow, COLOURS.white]);
    for (const f of frames) expect(await sharp(f.jpeg).metadata()).toMatchObject({ format: "jpeg", width: 320, height: 180 });
    expect(seconds).toBeCloseTo(7, 0);
    expect({ late, speech }).toEqual({ late: false, speech: null });
    expect(new Set(asked)).toEqual(new Set(["https://video.climbos.invalid"]));
    expect(dialogs).toBe(0);
    expect(opened).toHaveLength(1);
  });

  test("a phone's upright video, stored lying down, stands upright", async () => {
    // The track's own turn: a quarter to the right.
    const upright = changed(MP4, (b) => { for (const t of find(b, "tkhd")) if (b.readUInt32BE(t + 80) > 0) [0, 0x10000, 0, -0x10000, 0, 0, 180 * 0x10000, 0, 0x40000000].forEach((n, i) => b.writeInt32BE(n, t + 44 + i * 4)); });
    const { frames } = await videoFrames(upright);
    expect(await sharp(frames[0]!.jpeg).metadata()).toMatchObject({ width: 180, height: 320 });
  });

  test("a file that isn't a video is refused before any browser opens", async () => {
    const long = changed(MP4, (b) => { const at = find(b, "mvhd")[0]!; b.writeUInt32BE(b.readUInt32BE(at + 16) * 1200, at + 20); });
    for (const bad of [text("<!doctype html><script>alert(1)</script>"), changed(MP4, rename("vide", "soun")), MP4.slice(0, 2048), new Uint8Array(0), long, new Uint8Array(26 * 1024 * 1024)]) await expect(videoFrames(bad)).rejects.toThrow(UNREAD_VIDEO);
    expect(opened).toHaveLength(0);
  });

  test("a video whose pictures can't be read is refused soon", async () => {
    // A codec no browser has, and pictures that are only zeros.
    const start = Date.now(), data = find(MP4, "mdat").at(-1)!;
    await expect(videoFrames(changed(MP4, rename("avc1", "zzz1")))).rejects.toThrow(UNREAD_VIDEO);
    await expect(videoFrames(changed(MP4, (b) => { b.fill(0, data + 4, data + 4 + b.readUInt32BE(data - 4) - 8); }))).rejects.toThrow(UNREAD_VIDEO);
    expect(Date.now() - start).toBeLessThan(50_000);
  }, 60_000);

  test("a video that runs longer than its header says stops at a minute", async () => {
    // Its pictures last 20 times as long as the header claims, with the note that would cut them short taken out.
    const slow = changed(MP4, (b) => { rename("edts", "free")(b); for (const at of find(b, "mdhd")) b.writeUInt32BE(b.readUInt32BE(at + 16) / 20, at + 16); });
    const { frames, seconds } = await videoFrames(slow);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(frames.at(-1)!.at).toBeLessThanOrEqual(60);
    expect(frames.length).toBeLessThanOrEqual(24);
  }, 60_000);

  test("when the time runs out, the frames so far are kept", async () => {
    const { frames, late } = await videoFrames(MP4, { until: Date.now() + 1 });
    expect(late).toBe(true);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.length).toBeLessThan(5);
  });

  test("a browser that never answers is given up on and closed", async () => {
    meddle = (b) => { b.newContext = () => new Promise(() => {}); };
    const start = Date.now();
    await expect(videoFrames(MP4, { until: Date.now() + 1 })).rejects.toThrow(UNREAD_VIDEO);
    expect(Date.now() - start).toBeLessThan(20_000);
  }, 30_000);

  test("a browser that crashes part-way fails only its own video", async () => {
    meddle = (b) => { const context = b.newContext.bind(b); b.newContext = async (o) => { const c = await context(o); setTimeout(() => void b.close(), 30); return c; }; };
    expect([true, UNREAD_VIDEO]).toContain(await videoFrames(MP4).then((r) => r.late, (e: Error) => e.message));
    meddle = () => {};
    expect((await videoFrames(MP4)).frames).toHaveLength(5);
  }, 30_000);

  test("stopping the test stops it", async () => {
    const stop = new AbortController(), work = videoFrames(MP4, { signal: stop.signal });
    setTimeout(() => stop.abort(new Error("Stopped.")), 300);
    await expect(work).rejects.toThrow("Stopped.");
    await expect(videoFrames(MP4, { signal: stop.signal })).rejects.toThrow("Stopped.");
    expect(opened.length).toBeLessThanOrEqual(1);
  });

  test("the built-in clip has both its colours, which is what the checks look for", async () => { expect(await tinyFrames()).toBe(2); });
});

const PNG = new Uint8Array(await sharp({ create: { width: 640, height: 640, channels: 3, background: "#07c" } }).png().toBuffer());

describe("files under test", () => {
  const video = { name: "ad.mp4", mime: "video/mp4", size: 1, asset: "v" }, picture = { name: "ad.png", mime: "image/png", size: 1, asset: "p" };
  const post = (files: Subject["files"]): Subject => ({ type: "socialAd", title: "Ad", files, fields: {} });
  const from = (assets: Record<string, Uint8Array | null>) => async (asset: string) => assets[asset] ?? null;

  test("a video becomes its frames, and says so when some came too late", async () => {
    const files = await subjectFiles(post([video]), from({ v: MP4 }));
    expect(files.map((f) => [f.name, f.mime, f.from, f.at])).toEqual([0, 1, 2, 3, 6].map((at, i) => [`frame-${i + 1}.jpg`, "image/jpeg", "ad.mp4", at]));
    // The file comes when the time is up, so there is time for its first frame only, on a quick computer too.
    const until = Date.now() + 300, some = await subjectFiles(post([video]), async () => { while (Date.now() <= until) await new Promise((go) => setTimeout(go, 10)); return MP4; }, { until });
    expect(some.map((f) => f.name)).toEqual(["frame-1.jpg", "frame-late.jpg"]);
    expect(some.at(-1)).toEqual({ name: "frame-late.jpg", mime: "image/jpeg", bytes: new Uint8Array(0), from: "ad.mp4", late: true });
  });

  test("a video that can't be read, is missing or never came stops the test", async () => {
    for (const v of [text("<!doctype html>"), MP4.slice(0, 2048), new Uint8Array(0), null]) for (const files of [[video], [video, picture]]) await expect(subjectFiles(post(files), from({ v, p: PNG }))).rejects.toThrow(UNREAD_VIDEO);
    await expect(subjectFiles(post([video]), from({ v: MP4 }), { until: Date.now() - 1 })).rejects.toThrow(UNREAD_VIDEO);
    expect(opened).toHaveLength(0);
  });

  test("only the video a post shows is drawn", async () => {
    const files = await subjectFiles(post([video, { ...video, name: "two.mp4" }]), from({ v: MP4 }));
    expect(new Set(files.map((f) => f.from))).toEqual(new Set(["ad.mp4"]));
    expect(opened).toHaveLength(1);
  });

  const SVG = text(`<svg xmlns="http://www.w3.org/2000/svg"/>`), HUGE = changed(PNG, (b) => { b.writeUInt32BE(30_000, 16); });
  test.each(["socialAd", "socialPost", "banner", "profile", "prototype"] as const)("a %s stops when a picture is missing, late, empty or not a picture", async (type) => {
    const good = { ...picture, name: "good.png", asset: "good" }, subject: Subject = { type, title: "Ad", files: [good, picture], fields: { sizes: "640x640,640x640" } };
    expect((await subjectFiles(subject, from({ good: PNG, p: PNG }))).map((f) => f.name)).toEqual(["good.png", "ad.png"]);
    for (const p of [null, new Uint8Array(0), SVG, HUGE]) await expect(subjectFiles(subject, from({ good: PNG, p }))).rejects.toThrow(unreadPicture("ad.png"));
    await expect(subjectFiles({ ...subject, files: [good, { ...picture, mime: "image/svg+xml" }] }, from({ good: PNG, p: PNG }))).rejects.toThrow(unreadPicture("ad.png"));
    await expect(subjectFiles(subject, from({ good: PNG, p: PNG }), { until: Date.now() - 1 })).rejects.toThrow(unreadPicture("good.png"));
    // The time runs out while the second one is on its way.
    const slow = async (asset: string, signal: AbortSignal) => (asset === "good" ? PNG : await new Promise<null>((ok) => signal.addEventListener("abort", () => ok(null))));
    await expect(subjectFiles(subject, slow, { until: Date.now() + 200 })).rejects.toThrow(unreadPicture("ad.png"));
  });

  test("a banner stops when it isn't the size the test was started with", async () => {
    const banner = (sizes?: string): Subject => ({ type: "banner", title: "Ad", files: [picture], fields: sizes ? { sizes } : {} });
    expect(await subjectFiles(banner("640x640"), from({ p: PNG }))).toHaveLength(1);
    for (const sizes of ["300x250", "640x320", "-", undefined]) await expect(subjectFiles(banner(sizes), from({ p: PNG }))).rejects.toThrow(wrongSize("ad.png"));
  });

  test("a prototype stops when its PDF can't be read, runs out of time or has too many screens", async () => {
    const pdf = { name: "screens.pdf", mime: "application/pdf", size: 1, asset: "d" }, proto = (files: Subject["files"]): Subject => ({ type: "prototype", title: "App", files, fields: {} });
    const pages = (n: number) => text(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${Array.from({ length: n }, (_, i) => `${i + 3} 0 R`).join(" ")}]/Count ${n}>>endobj\n${Array.from({ length: n }, (_, i) => `${i + 3} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\n`).join("")}trailer<</Root 1 0 R>>\n%%EOF\n`);
    expect(await subjectFiles(proto([pdf]), from({ d: pages(2) }))).toHaveLength(2);
    for (const d of [null, new Uint8Array(0), text("<!doctype html>")]) await expect(subjectFiles(proto([picture, pdf]), from({ d, p: PNG }))).rejects.toThrow(unreadScreens("screens.pdf"));
    await expect(subjectFiles(proto([pdf]), from({ d: pages(2) }), { until: Date.now() - 1 })).rejects.toThrow(unreadScreens("screens.pdf"));
    // Opened, but the time was up before any page was drawn.
    await expect(subjectFiles(proto([pdf]), async () => { await new Promise((go) => setTimeout(go, 60)); return pages(2); }, { until: Date.now() + 50 })).rejects.toThrow(unreadScreens("screens.pdf"));
    await expect(subjectFiles(proto([pdf]), from({ d: pages(31) }))).rejects.toThrow(TOO_MANY_SCREENS);
    await expect(subjectFiles(proto([picture, pdf]), from({ d: pages(30), p: PNG }))).rejects.toThrow(TOO_MANY_SCREENS);
    // One played from its link has no files to wait for.
    expect(await subjectFiles({ ...proto([]), link: "https://design.example/share" }, from({}))).toEqual([]);
  }, 60_000);

  test("a page goes on without a file that is missing or no picture, and stops for a damaged one", async () => {
    const of = (names: string[]) => names.map((asset) => ({ name: `${asset}.png`, mime: "image/png", size: 1, asset }));
    expect((await subjectFiles({ ...post(of(["svg", "gone", "p"])), type: "page" }, from({ svg: SVG, p: PNG }))).map((f) => f.name)).toEqual(["svg.png", "p.png"]);
    await expect(subjectFiles({ ...post(of(["p", "huge"])), type: "page" }, from({ huge: HUGE, p: PNG }))).rejects.toThrow(unreadPicture("huge.png"));
  });
});

describe("a video this browser has no player for", () => {
  // A real recording can't be made here without a new tool, so these are the test clip saying it is HEVC, with a picture that isn't.
  test.each(["hvc1", "hev1", "dvh1"])("one that says it is HEVC (%s) says how to export it", async (name) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const video of [MP4, MOV]) await expect(videoFrames(changed(video, (b) => { rename("avc1", name)(b); rename("avcC", "hvcC")(b); }))).rejects.toThrow(UNREAD_HEVC);
    expect(UNREAD_HEVC).toContain("MP4 (H.264)");
  }, 60_000);
  test("the letters somewhere else in a broken file aren't taken for the format", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const video = new Uint8Array(Buffer.concat([changed(MP4, rename("avc1", "zzz1")), Buffer.from("hvc1 stsd")]));
    await expect(videoFrames(video)).rejects.toThrow(UNREAD_VIDEO);
  }, 60_000);
});

test("two videos never have a browser open at once, and one whose test stops leaves the queue", async () => {
  let most = 0;
  meddle = () => { most = Math.max(most, opened.filter((b) => b.isConnected()).length); };
  const stop = new AbortController(), one = videoFrames(MP4), two = videoFrames(MOV, { until: Date.now() + 1500 }), three = videoFrames(MP4, { signal: stop.signal });
  const start = Date.now();
  stop.abort(new Error("stopped"));
  await expect(three).rejects.toThrow("stopped");
  expect(Date.now() - start).toBeLessThan(500);
  expect((await one).frames).toHaveLength(5);
  // Its time starts at its turn.
  expect((await two).waited).toBeGreaterThan(300);
  expect(opened).toHaveLength(2);
  expect(most).toBe(1);
}, 90_000);
