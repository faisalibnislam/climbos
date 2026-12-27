// What can be measured about sound without understanding it: how loud, where it is silent, and the beat when there clearly is one.
import { expect, test } from "vitest";
import type { Measured } from "@climbos/engine/media";
import { soundMeter } from "./measure";

const RATE = 48_000;
/** The same noise on every run. */
const noise = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
const sound = (seconds: number, at: (t: number, i: number) => number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => at(i / RATE, i));
/** In pieces of odd sizes, the way a decoder gives them. */
function measured(all: Float32Array, seconds = all.length / RATE): Measured {
  const meter = soundMeter(RATE);
  for (let i = 0, n = 0; i < all.length; n++) { const size = [1024, 960, 4096, 777][n % 4]!; meter.add(all.subarray(i, i + size), i / RATE); i += size; }
  return meter.end(seconds);
}
const clicks = (bpm: number, seconds = 30) => { const n = noise(); return sound(seconds, (t) => { const since = t % (60 / bpm); return since < 0.012 ? n() * 0.8 : 0; }); };

test("loudness for each second, from 0 for silence to 1 for as loud as it gets, sixty decibels apart", () => {
  const { loudness } = measured(sound(3.5, (t) => (t < 1 ? 0 : (t < 2 ? 0.1 : 1) * Math.sin(2 * Math.PI * 440 * t))));
  expect(loudness).toHaveLength(4);
  expect(loudness[0]).toBe(0);
  expect(loudness[1]).toBeCloseTo(1 - 23 / 60, 2);
  expect(loudness[2]).toBeCloseTo(1 - 3 / 60, 2);
  // The half second left over is as loud as it is, not half as loud.
  expect(loudness[3]).toBeCloseTo(1 - 3 / 60, 2);
  // Neither end is ever passed, by sound over the limit or by the faintest hiss.
  expect(measured(sound(2, () => 1.5)).loudness).toEqual([1, 1]);
  expect(measured(sound(2, (t) => 0.0005 * Math.sin(2 * Math.PI * 440 * t))).loudness).toEqual([0, 0]);
});
test("silence of two seconds and more", () => {
  const n = noise(), quiet = (t: number) => (t >= 2 && t < 5) || (t >= 7 && t < 8.5) || t >= 12;
  const { quiet: found } = measured(sound(15, (t) => (quiet(t) ? 0.0008 : 0.3) * n()));
  expect(found).toHaveLength(2);
  expect(found[0]![0]).toBeCloseTo(2, 1); expect(found[0]![1]).toBeCloseTo(5, 1);
  expect(found[1]![0]).toBeCloseTo(12, 1); expect(found[1]![1]).toBe(15);
  expect(measured(sound(5, () => 0)).quiet).toEqual([[0, 5]]);
  // Soft all the way through is a soft recording, not silence.
  expect(measured(sound(5, (t) => 0.01 * Math.sin(2 * Math.PI * 300 * t))).quiet).toEqual([]);
});
test("sound that starts late, stops early or misses a piece keeps its place", () => {
  const meter = soundMeter(RATE), tone = sound(1, (t) => 0.5 * Math.sin(2 * Math.PI * 440 * t));
  meter.add(tone, 2); meter.add(tone, 5);
  // The same second again, as when a clip is made a second time, changes nothing.
  meter.add(tone, 5);
  const { loudness, quiet } = meter.end(9);
  expect(loudness.map((l) => l > 0)).toEqual([false, false, true, false, false, true, false, false, false]);
  expect(quiet).toEqual([[0, 2], [3, 5], [6, 9]]);
});
test("the beat of clicks, within two", () => {
  for (const bpm of [90, 120, 174]) { const got = measured(clicks(bpm)).bpm; expect(got, `${bpm}`).not.toBeNull(); expect(Math.abs(got! - bpm)).toBeLessThanOrEqual(2); }
});
test("the beat of a band with a bass and a singer over it", () => {
  const n = noise(5), beat = 60 / 128;
  const band = sound(40, (t) => {
    const kick = t % beat, hat = (t + beat / 2) % beat;
    return 0.6 * Math.exp(-kick * 18) * Math.sin(2 * Math.PI * (50 * kick + 4 * (1 - Math.exp(-kick * 30)))) + 0.15 * Math.sin(2 * Math.PI * [55, 65, 49, 73][Math.floor(t / (beat * 4)) % 4]! * t) + 0.1 * Math.exp(-hat * 60) * n() + 0.15 * (1 + Math.sin(2 * Math.PI * 1.3 * t + Math.sin(t * 2.1) * 3)) * Math.sin(2 * Math.PI * 330 * t);
  });
  expect(Math.abs(measured(band).bpm! - 128)).toBeLessThanOrEqual(2);
});
test("no beat is claimed for speech, noise, a hum, silence or a few seconds", () => {
  for (const seed of [3, 11, 29, 71, 101, 997]) {
    const n = noise(seed);
    // Syllables of uneven length, a deep voice under them, and a pause now and then.
    let next = 0, from = 0, long = 0.1, loud = 0, pitch = 110;
    const speech = sound(60, (t) => {
      if (t >= next) { from = t; long = 0.08 + 0.09 * (n() + 1); loud = n() > 0.75 ? 0 : 0.2 + 0.15 * (n() + 1); pitch = 105 + 20 * n(); next = t + long + 0.02 + 0.06 * (n() + 1) + (loud ? 0 : 0.4); }
      const at = (t - from) / long;
      return at < 1 ? loud * Math.sin(Math.PI * at) * (0.6 * Math.sin(2 * Math.PI * pitch * t) + 0.4 * n()) : 0;
    });
    expect(measured(speech).bpm, `speech ${seed}`).toBeNull();
  }
  const n = noise(9);
  expect(measured(sound(30, () => 0.3 * n())).bpm).toBeNull();
  expect(measured(sound(30, (t) => 0.3 * Math.sin(2 * Math.PI * 50 * t))).bpm).toBeNull();
  expect(measured(sound(30, () => 0)).bpm).toBeNull();
  expect(measured(clicks(120, 5)).bpm).toBeNull();
});
test("a short tune under a long talk doesn't make the talk a song", () => {
  const n = noise(13), tune = clicks(120, 20);
  const talk = sound(100, (t, i) => (i < tune.length ? tune[i]! : 0.2 * n() * (Math.sin(t * 9 + 3 * Math.sin(t * 1.7)) > 0.2 ? 1 : 0)));
  expect(measured(talk).bpm).toBeNull();
});
