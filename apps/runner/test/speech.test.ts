// Writing out what is said, with a stand-in for whisper, and the sound track as WebKit gives it.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KINDS, type Subject } from "@climbos/engine";
import { speechOf } from "@climbos/scenes";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { speech } from "../src/speech.ts";
import { subjectFiles } from "../src/subject.ts";
import { videoFrames } from "../src/video.ts";

const bin = fileURLToPath(new URL("fixtures/fake-whisper.sh", import.meta.url)), CLIP = new Uint8Array(readFileSync(new URL("fixtures/clip.mp4", import.meta.url)));
const folder = mkdtempSync(join(tmpdir(), "speech-test-")), WAV = new TextEncoder().encode("RIFF1234WAVE");
let n = 0;
const model = (text: string) => { const file = join(folder, `model-${n++}`); writeFileSync(file, text); return file; };
const srt = (...lines: string[]) => lines.map((l, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i + 1},000\n ${l}\n`).join("\n");
const used = (file: string) => readFileSync(`${file}.folder`, "utf8").trim();
afterAll(() => rmSync(folder, { recursive: true, force: true }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

test("the words come back with their times, and the sound is gone", async () => {
  const m = model(srt("We come today.", "Call us before ten.", "No call-out fee."));
  expect(await speech(WAV, { bin, model: m })).toEqual([{ from: 0, to: 1, text: "We come today." }, { from: 1, to: 2, text: "Call us before ten." }, { from: 2, to: 3, text: "No call-out fee." }]);
  expect(existsSync(used(m))).toBe(false);
});

test("sounds aren't words", async () => {
  expect(await speech(WAV, { bin, model: model(srt("[Music]", "(applause)", "♪ ♪", "*laughs*")) })).toBeNull();
  expect(await speech(WAV, { bin, model: model(srt("[Music] Hello there")) })).toEqual([{ from: 0, to: 1, text: "Hello there" }]);
});

test("without the program or its model nothing is written out", async () => {
  vi.stubEnv("WHISPER_BIN", undefined); vi.stubEnv("WHISPER_MODEL", undefined);
  expect(await speech(WAV)).toBeNull();
  expect(await speech(WAV, { bin, model: join(folder, "gone") })).toBeNull();
  expect(await speech(WAV, { bin: join(folder, "gone"), model: model("") })).toBeNull();
});

test("one that fails or takes too long gives nothing, and leaves nothing behind", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => {}), slow = model("sleep"), bad = model("fail"), start = Date.now();
  expect(await speech(WAV, { bin, model: slow, limit: 1500 })).toBeNull();
  expect(Date.now() - start).toBeLessThan(6000);
  expect(await speech(WAV, { bin, model: bad })).toBeNull();
  for (const m of [slow, bad]) expect(existsSync(used(m))).toBe(false);
  expect(said.mock.calls).toEqual([["speech", "took too long"], ["speech", 4]]);
});

test("a test that stops throws its own reason", async () => {
  const stop = new AbortController(), m = model("sleep");
  setTimeout(() => stop.abort(new Error("Stopped")), 800);
  await expect(speech(WAV, { bin, model: m, signal: stop.signal })).rejects.toThrow("Stopped");
  expect(existsSync(used(m))).toBe(false);
});

const film = (fields: Record<string, string> = {}): Subject => ({ type: "socialPost", title: "", text: "Hello", fields: { feed: "video", seed: "one", seconds: "7", ...fields }, files: [{ name: "clip.mp4", mime: "video/mp4", size: CLIP.length, asset: "a" }] });

test("a video's sound reaches whisper as WAV, and its words become a file of the scene, unless someone typed them", async () => {
  const m = model(srt("We come today."));
  vi.stubEnv("WHISPER_BIN", bin); vi.stubEnv("WHISPER_MODEL", m);
  const files = await subjectFiles(film(), async () => CLIP);
  expect(speechOf(files, "clip.mp4")).toEqual([{ from: 0, to: 1, text: "We come today." }]);
  expect(files.filter((f) => f.at !== undefined).length).toBeGreaterThan(3);
  expect((await subjectFiles(film({ speech: "My own words" }), async () => CLIP)).some((f) => f.name === "speech.json")).toBe(false);
  expect((await videoFrames(CLIP)).speech).toBeNull();
  expect(KINDS.socialPost!.scene).toBe("feed");
}, 60_000);
