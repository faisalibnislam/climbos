// What is refused before any work begins, each with a sentence that says what to do. The work itself needs a browser: apps/web/scripts/prepare-check.mjs does it in three.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MediaKind } from "@climbos/engine/media";
import { CannotPrepare, prepareMedia, type Prepared } from "./media";
import type { MediaAnswer } from "./work";

/** Plain samples, eight bits each. `says` is the length its header gives, when that isn't true. */
function wav(seconds: number, rate = 8000, says = seconds): File {
  const n = Math.round(seconds * rate), b = new DataView(new ArrayBuffer(44 + n)), word = (at: number, w: string) => [...w].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF"); b.setUint32(4, 36 + says * rate, true); word(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); word(36, "data"); b.setUint32(40, says * rate, true);
  new Uint8Array(b.buffer, 44).fill(128);
  return new File([b.buffer], "talk.wav", { type: "audio/wav" });
}
const why = async (file: File, kind: MediaKind, signal = new AbortController().signal) => prepareMedia(file, { kind }, { progress: () => {}, signal }).then(() => "it worked", (e) => { if (e instanceof CannotPrepare) return e.message; throw e; });

beforeEach(() => { for (const n of ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder", "OffscreenCanvas"]) vi.stubGlobal(n, class { static isConfigSupported() { return Promise.resolve({ supported: false }); } }); });
afterEach(() => vi.unstubAllGlobals());

test("over 60 minutes is refused, and exactly 60 isn't, however its sound is packed", async () => {
  expect(await why(wav(3602, 1000), "spoken")).toBe("This file is over 60 minutes long, so add a shorter part of it.");
  // It gets as far as looking for an encoder, which there isn't in a test.
  for (const seconds of [3600, 3600.5]) expect(await why(wav(seconds, 1000), "spoken")).toMatch(/^This browser is too old/);
  expect(await why(wav(0.5), "song")).toMatch(/under a second/);
});
test("a file that isn't one is told what works, by what it was given as", async () => {
  const text = new File(["Not a film. ".repeat(100)], "a.mp4", { type: "video/mp4" });
  expect(await why(text, "video")).toMatch(/MP4, MOV or WebM/);
  for (const kind of ["song", "spoken", "audioAd"] as const) expect(await why(text, kind)).toMatch(/MP3, M4A or WAV/);
  expect(await why(new File([], "empty.mp3"), "song")).toMatch(/MP3, M4A or WAV/);
  expect(await why(wav(5), "video")).toMatch(/^There is no video in this file/);
});
test("an old browser and a file that has gone are said", async () => {
  const gone = wav(5), lost = () => { throw new DOMException("The file could not be read", "NotReadableError"); };
  Object.assign(gone, { slice: lost, stream: lost });
  expect(await why(gone, "song")).toMatch(/deleted, moved or changed/);
  vi.stubGlobal("AudioEncoder", undefined);
  expect(await why(wav(5), "song")).toMatch(/^This browser is too old/);
});
test("stopping gives the reason of the stop, not a sentence about the file", async () => {
  const before = new AbortController(), during = new AbortController(), told: string[] = [];
  before.abort();
  await expect(why(wav(5), "song", before.signal)).rejects.toMatchObject({ name: "AbortError" });
  await expect(prepareMedia(wav(5), { kind: "song" }, { signal: during.signal, progress: (_, what) => { told.push(what); during.abort(new Error("Left the page")); } })).rejects.toThrow("Left the page");
  expect(told).toEqual(["Opening the file"]);
});

/** A worker that does what a test tells it to. */
function worker(act: (say: (a: MediaAnswer) => void) => void) {
  let ended = false;
  vi.stubGlobal("Worker", class { onmessage?: (e: { data: MediaAnswer }) => void; postMessage() { act((data) => { if (!ended) this.onmessage?.({ data }); }); } terminate() { ended = true; } });
  return () => ended;
}
test("a worker that says nothing for a minute is given up, whether it ever began or stopped halfway", async () => {
  vi.useFakeTimers();
  try {
    for (const act of [() => {}, (say: (a: MediaAnswer) => void) => say({ p: 0.16, what: "Making a small copy" })]) {
      const ended = worker(act), said = why(wav(5), "video");
      let over = "";
      void said.then((w) => { over = w; });
      await vi.advanceTimersByTimeAsync(54_000);
      expect(over).toBe("");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(over).toMatch(/^This browser got stuck/);
      expect(ended()).toBe(true);
    }
  } finally { vi.useRealTimers(); }
});
test("a slow worker that still says something has all the time it needs, and a computer that slept isn't a stuck one", async () => {
  vi.useFakeTimers();
  try {
    const done: Prepared = { seconds: 5, stills: [], clips: [], measured: { loudness: [], quiet: [], bpm: null } };
    worker((say) => { for (let i = 1; i < 10; i++) setTimeout(() => say({ p: i / 10, what: "Making a small copy" }), i * 50_000); setTimeout(() => say({ done }), 500_000); });
    const got = prepareMedia(wav(5), { kind: "video" }, { progress: () => {}, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(20_000);
    // Hours pass on the clock, and no timer runs meanwhile.
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    await vi.advanceTimersByTimeAsync(490_000);
    expect(await got).toEqual(done);
  } finally { vi.useRealTimers(); }
});
