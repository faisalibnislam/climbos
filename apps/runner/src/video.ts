import { browserEnv } from "./browser.ts";
// An uploaded video as still pictures, taken by WebKit's own player. Nobody has checked the file, so it is read in a sealed browser
// of its own: no network, nothing shared with the browser visitors use, a limit on every step, and closed whatever happens.
import { frameTimes, shown, videoInfo, videoRefusal, type Cue } from "@climbos/scenes";
import { webkit, type Browser as Engine, type Page as Tab, type Route } from "playwright";
import sharp from "sharp";
import { hears, speech } from "./speech.ts";
import { TINY_CLIP } from "./tiny-clip.ts";
import { queue, TimeUp, within } from "./within.ts";

/** Said when a video test's video can't be shown: it isn't a video, it is too long, or the browser can't play it. */
export const UNREAD_VIDEO = "The video couldn’t be read. Upload an MP4 or MOV of up to 60 seconds, or test a picture.";
/** Said for a video in the format many phones record in, when this browser has no player for it. */
export const UNREAD_HEVC = "This video is in HEVC, a format climbOS couldn’t play. Export it as MP4 (H.264) and start a new test with that file.";

const VIDEO_HOST = "video.climbos.invalid";
const MOST_BYTES = 25 * 1024 * 1024, MOST_SECONDS = 60, MOST_SIDE = 4096, FRAME_SIDE = 960, MOST_JPEG = 3_000_000;
/** The most seconds for the whole file, for opening the browser, for the first picture and for each frame. */
const FILE_SECONDS = 90, OPEN_SECONDS = 20, LOAD_SECONDS = 20, FRAME_SECONDS = 8, SOUND_SECONDS = 10;
/** Opening the video and its first frame get this long even when the time is up, so a test held up by something else still has a picture. */
const LEAST_SECONDS = 5;

/** The most of a sound track: a minute of 16-bit samples, 16,000 a second, as base64. */
const MOST_SOUND = Math.ceil(((44 + MOST_SECONDS * 32_000) * 4) / 3) + 8;

export type Frame = { /** The second it stands for. */ at: number; jpeg: Uint8Array };
/** `late`: the time ran out, or the video broke off, before every frame was taken. `speech` is what is said in it, when that was written out. */
export type Frames = { frames: Frame[]; seconds: number; late: boolean; speech: Cue[] | null; /** How long it waited for another test's video, in milliseconds. */ waited: number };
/** The most time for writing out what is said, and what it leaves for the test's other files. */
const SPEECH_MS = 90_000, REST_MS = 15_000;
const inLine = queue("videos");

/** Whether one of the file's tracks says it is HEVC. The track's format is the first thing in its "stsd" box, after the box's 16 bytes of its own. */
function isHevc(video: Uint8Array): boolean {
  const b = Buffer.from(video.buffer, video.byteOffset, video.byteLength);
  for (let i = b.indexOf("stsd"); i >= 0; i = b.indexOf("stsd", i + 4)) if (/^(?:hvc1|hev1|dvh1|dvhe)$/.test(b.toString("latin1", i + 16, i + 20))) return true;
  return false;
}

async function serveVideo(route: Route, video: Uint8Array) {
  const url = new URL(route.request().url());
  if (url.origin !== `https://${VIDEO_HOST}`) return await route.abort("blockedbyclient");
  // The page's own copy of the file, which the player reads from memory in the parts it wants.
  if (url.protocol === "blob:") return await route.continue();
  if (url.pathname === "/") return await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Video</title>" });
  if (url.pathname === "/file") return await route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(video.buffer, video.byteOffset, video.byteLength) });
  return await route.fulfill({ status: 404, body: "" });
}

// Scripts for the page, kept as text: they run in WebKit, not here.
// The video plays from a blob address, because a player asks for parts of a file and a route only gives all of it.
const LOAD = `async (type) => {
  const bytes = await (await fetch("/file")).arrayBuffer(), v = window.v = document.createElement("video");
  v.muted = true; v.playsInline = true; v.preload = "auto";
  // On Linux, WebKit has a picture only for a video that is in the page. Without this every frame is see-through there, though not on a Mac.
  v.style.cssText = "position:fixed;left:0;top:0;width:640px;height:360px";
  document.body.append(v);
  await new Promise((ok, no) => {
    v.addEventListener("loadeddata", ok, { once: true });
    v.addEventListener("error", () => no(new Error("The player gave up: " + (v.error && (v.error.message || v.error.code)))), { once: true });
    v.src = URL.createObjectURL(new Blob([bytes], { type }));
    v.load();
  });
  return { seconds: v.duration, width: v.videoWidth, height: v.videoHeight };
}`;
// The size drawn is the player's own, which has the turn a phone stores beside its upright videos.
const DRAW = `async (at, side, last) => {
  const v = window.v, wait = (ms) => new Promise((go) => setTimeout(go, ms));
  const seek = (to) => new Promise((ok, no) => {
    const done = () => { if (v.seeking || Math.abs(v.currentTime - to) > 0.5) return; v.removeEventListener("seeked", done); ok(); };
    v.addEventListener("seeked", done);
    v.addEventListener("error", () => no(new Error("The player gave up part-way")), { once: true });
    if (v.error) no(new Error("The player gave up part-way"));
    v.currentTime = to;
  });
  const scale = Math.min(1, side / Math.max(v.videoWidth, v.videoHeight)), canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(v.videoWidth * scale)); canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
  const pen = canvas.getContext("2d");
  // A player with nothing to show yet leaves the canvas see-through.
  const drawn = async () => {
    for (let n = 0; n < 10; n++) {
      pen.drawImage(v, 0, 0, canvas.width, canvas.height);
      if (pen.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3] > 0) return true;
      await wait(50);
    }
    return false;
  };
  await seek(at);
  if (!(await drawn())) {
    // Some players show nothing until they have played, and some videos have no picture for their first moment.
    await v.play(); await wait(100); v.pause();
    let found = false;
    for (const more of [0, 0.4, 0.9]) if (!found) { await seek(Math.min(at + more, last)); found = await drawn(); }
    if (!found) return "";
  }
  return canvas.toDataURL("image/jpeg", 0.8);
}`;

// The first minute of sound as a WAV of one channel at 16,000 samples a second, which is what whisper reads. Empty when there is no sound track, or only silence.
const SOUND = `async (most) => {
  const bytes = await (await fetch("/file")).arrayBuffer(), rate = 16000;
  const sound = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
  const n = Math.min(sound.length, most * rate), out = new DataView(new ArrayBuffer(44 + n * 2)), mixed = new Float32Array(n), all = sound.numberOfChannels;
  for (let c = 0; c < all; c++) { const from = sound.getChannelData(c); for (let i = 0; i < n; i++) mixed[i] += from[i] / all; }
  let loudest = 0;
  for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, mixed[i])); loudest = Math.max(loudest, Math.abs(v)); out.setInt16(44 + i * 2, v * 32767, true); }
  if (loudest < 0.005) return "";
  const text = (at, s) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); out.setUint32(4, 36 + n * 2, true); text(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, "data"); out.setUint32(40, n * 2, true);
  const raw = new Uint8Array(out.buffer);
  let s = "";
  for (let i = 0; i < raw.length; i += 32768) s += String.fromCharCode(...raw.subarray(i, i + 32768));
  return btoa(s);
}`;

async function openTab(browser: Engine, video: Uint8Array): Promise<Tab> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: false, serviceWorkers: "block" });
  await context.route("**/*", (route) => serveVideo(route, video));
  await context.routeWebSocket(/.*/, (ws) => void ws.close());
  const tab = await context.newPage();
  await tab.goto(`https://${VIDEO_HOST}/`);
  return tab;
}

/**
 * Still frames of a video at the times a scene shows, at most 960 pixels on the longer side, and never past the first minute whatever its header says.
 * A frame that takes too long, or a moment with no picture, is left out. Throws UNREAD_VIDEO (or UNREAD_HEVC) when there is no frame at all, before any browser opens for a file that
 * isn't a video, and throws the signal's reason when the test stops. One video at a time on the whole machine, since each has a browser of its own; waiting for
 * another test's video takes nothing off this one's time.
 * With `listen`, what is said is written out too, where the machine can. A video whose words can't be read still has its frames.
 */
export async function videoFrames(video: Uint8Array, o: { signal?: AbortSignal; until?: number; listen?: boolean } = {}): Promise<Frames> {
  const { signal } = o;
  signal?.throwIfAborted();
  const info = video.length <= MOST_BYTES ? videoInfo(video) : null;
  if (!info || videoRefusal(info)) throw new Error(UNREAD_VIDEO);
  const asked = Date.now();
  return await inLine(async () => { const waited = Date.now() - asked; const until = (o.until ?? Infinity) + waited, { sound, ...seen } = await read(video, info, { signal, until, listen: !!o.listen && hears() });
    // The browser is closed by now, so the two never need the machine's memory at the same time.
    return { ...seen, speech: sound && (await speech(sound, { signal, seconds: seen.seconds, limit: Math.min(SPEECH_MS, until - Date.now() - REST_MS) })), waited }; }, signal);
}

/** The built-in clip's tone as this browser reads it, for the machine's own check. */
export async function tinySound(): Promise<Uint8Array | null> {
  const browser = await webkit.launch({ proxy: { server: "http://127.0.0.1:9" }, env: browserEnv(), timeout: OPEN_SECONDS * 1000 });
  try { return await soundOf(await openTab(browser, new Uint8Array(Buffer.from(TINY_CLIP, "base64")))); } finally { await browser.close(); }
}

/** The video's sound as a WAV, or null when it has none that can be read. */
async function soundOf(tab: Tab, signal?: AbortSignal): Promise<Uint8Array | null> {
  const data = await within(SOUND_SECONDS, tab.evaluate<string>(`(${SOUND})(${MOST_SECONDS})`), signal).catch(() => { signal?.throwIfAborted(); return ""; });
  return typeof data === "string" && data && data.length <= MOST_SOUND ? new Uint8Array(Buffer.from(data, "base64")) : null;
}

async function read(video: Uint8Array, info: NonNullable<ReturnType<typeof videoInfo>>, { signal, until, listen }: { signal?: AbortSignal; until: number; listen: boolean }): Promise<Omit<Frames, "waited" | "speech"> & { sound: Uint8Array | null }> {
  const end = Math.min(until, Date.now() + FILE_SECONDS * 1000), left = () => (end - Date.now()) / 1000;
  const step = <T>(most: number, work: Promise<T>) => within(Math.min(most, Math.max(LEAST_SECONDS, left())), work, signal);
  // The proxy leads nowhere, so anything that got past the page's one rule would still reach nothing.
  const launching = webkit.launch({ proxy: { server: "http://127.0.0.1:9" }, env: browserEnv(), timeout: OPEN_SECONDS * 1000 });
  try {
    const frames: Frame[] = [];
    let late = false;
    const tab = await step(OPEN_SECONDS, launching.then((browser) => openTab(browser, video)));
    // The type its first bytes say, whatever its name claims.
    const type = Buffer.from(video.subarray(8, 12)).toString("latin1") === "qt  " ? "video/quicktime" : "video/mp4";
    const loaded = await step(LOAD_SECONDS, tab.evaluate<{ seconds: number; width: number; height: number }>(`(${LOAD})(${JSON.stringify(type)})`));
    // What the player found decides, not the header. A track with sound only has no size.
    if (!(loaded.width > 0 && loaded.height > 0) || Math.max(loaded.width, loaded.height) > MOST_SIDE) throw new Error(`The player says ${loaded.width}x${loaded.height}`);
    const length = Number.isFinite(loaded.seconds) && loaded.seconds > 0 ? loaded.seconds : info.seconds, seconds = Math.min(length, MOST_SECONDS);
    const last = Math.max(0, length - 0.05);
    for (const at of frameTimes(seconds)) {
      if (frames.length && left() <= 0) { late = true; break; }
      try {
        // A little past the second, so a frame on a boundary isn't the one before it.
        const data = await step(FRAME_SECONDS, tab.evaluate<string>(`(${DRAW})(${Math.min(at + 0.1, last)}, ${FRAME_SIDE}, ${last})`));
        if (!data) continue; // nothing to see at that moment
        const jpeg = data.length < MOST_JPEG && data.startsWith("data:image/jpeg;base64,") ? new Uint8Array(Buffer.from(data.slice(data.indexOf(",") + 1), "base64")) : null;
        if (!jpeg || !shown({ bytes: jpeg, mime: "image/jpeg" })) throw new Error("The frame wasn’t a picture");
        frames.push({ at, jpeg });
      } catch (e) {
        signal?.throwIfAborted();
        // One slow frame is passed over. When the time is up or the player broke, the frames so far are what there is.
        if (e instanceof TimeUp && left() > 0) continue;
        if (!frames.length) throw e;
        late = true;
        break;
      }
    }
    if (!frames.length) throw new Error("No frame could be drawn");
    return { frames, seconds, late, sound: listen && !late ? await soundOf(tab, signal) : null };
  } catch (e) {
    signal?.throwIfAborted();
    console.error("video", e instanceof Error ? e.message.split("\n")[0] : e);
    throw new Error(isHevc(video) ? UNREAD_HEVC : UNREAD_VIDEO);
  } finally {
    // Playwright kills a browser that doesn't close. The test needn't wait for that.
    await within(10, launching.then((browser) => browser.close())).catch(() => {});
  }
}

/** Draws the built-in clip, a red second and a green one, and counts its frames. Throws when this browser can't read video or draws the wrong picture. */
export async function tinyFrames(): Promise<number> {
  const { frames } = await videoFrames(new Uint8Array(Buffer.from(TINY_CLIP, "base64")));
  const greener = await Promise.all(frames.map(async (f) => { const { channels } = await sharp(f.jpeg).stats(); return channels[1]!.mean > channels[0]!.mean; }));
  if (greener.join() !== "false,true") throw new Error("The built-in video was drawn wrong.");
  return frames.length;
}
