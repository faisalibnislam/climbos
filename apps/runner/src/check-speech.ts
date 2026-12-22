// Whether this machine can write out what is said in a video. Run it on the runner's own machine after a deploy, as the README says.
// It says "speech: heard" with how long that took and exits 0, or "speech: FAILED" with the reason and exits 1.
import { readFile } from "node:fs/promises";
import { hears, speech } from "./speech.ts";
import { tinySound } from "./video.ts";

/** Eleven seconds of a speech by a US president, in the public domain, from whisper.cpp's own samples. The Dockerfile puts it beside the program. */
const SAMPLE = process.env.WHISPER_SAMPLE ?? "/opt/whisper/jfk.wav";
try {
  if (!hears()) throw new Error("The program or its model isn’t here.");
  const tone = await tinySound();
  if (!tone || Buffer.from(tone.subarray(0, 4)).toString() !== "RIFF" || Buffer.from(tone).readUInt32LE(24) !== 16_000) throw new Error("The browser can’t read a video’s sound.");
  const start = Date.now(), words = ((await speech(new Uint8Array(await readFile(SAMPLE)))) ?? []).map((c) => c.text).join(" ");
  if (!/ask not what your country can do for you/i.test(words)) throw new Error(`It heard “${words}”.`);
  console.log(`speech: heard, 11 seconds of sound in ${((Date.now() - start) / 1000).toFixed(1)} s`);
} catch (e) {
  console.log(`speech: FAILED. ${e instanceof Error ? e.message : e} Tests of a video still run, without its words.`);
  process.exitCode = 1;
}
process.exit();
