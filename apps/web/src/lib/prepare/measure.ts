// Measures sound while it is being copied, a little at a time, so an hour of it is never held in memory.
// These are plain sums over the samples. What the sound is, and what it means, is somebody else's work.

import type { Measured } from "@climbos/engine/media";

/** Decibels under the loudest a file can be. */
const SILENT = -90;
/** From 0 to 1, evenly by ear: every ten decibels, which sound about twice as loud, are a sixth of it. Under -60 nobody hears a thing. */
const share = (decibels: number) => Math.max(0, Math.min(1, 1 + decibels / 60));
const db = (power: number) => Math.max(SILENT, Math.round(100 * Math.log10(power + 1e-12)) / 10);
/** Windows of 50 ms for loudness and silence, and of 10 ms for the beat. */
const WINDOWS = 20, STEPS = 100;

export type SoundMeter = { add(samples: Float32Array, at: number): void; end(seconds: number): Measured };
/** Measures what `Measured` holds: loudness for each second, silences of two seconds or more, and a tempo only when a beat is clear through most of it. Takes mono sound in order. `at` is where a piece starts, in seconds: a gap counts as silence, and what was heard already is skipped. */
export function soundMeter(rate: number): SoundMeter {
  const window = Math.round(rate / WINDOWS), step = Math.round(rate / STEPS), levels: number[] = [], low: number[] = [], beats: (number | null)[] = [];
  let heard = 0, sum = 0, deep = 0;
  // A low-pass at 150 Hz, where a kick drum and a bass are: the usual two-pole filter with its sums written out.
  const w = (2 * Math.PI * 150) / rate, alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha, b = (1 - Math.cos(w)) / 2 / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  // Each piece is judged as soon as it is whole, as an hour of them at the end would hold up the page. One where nothing sounds says nothing either way.
  const piece = () => { if (Math.max(...low) > 1e-6) beats.push(beatOf(low)); low.splice(0, PIECE / 2); };
  const one = (x: number) => {
    // The tiny amount keeps silence away from numbers so small that some processors crawl through them.
    const y = b * (x + 2 * x1 + x2) - a1 * y1 - a2 * y2 + 1e-18;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    sum += x * x; deep += y * y;
    heard++;
    if (heard % step === 0) { low.push(deep / step); deep = 0; if (low.length === PIECE) piece(); }
    if (heard % window === 0) { levels.push(sum / window); sum = 0; }
  };
  return {
    add(samples, at) {
      const from = Math.round(at * rate);
      // Times are rounded in files, so a gap of a few samples isn't one.
      if (from - heard > step) while (heard < from) one(0);
      for (let i = Math.max(0, heard - from > step ? heard - from : 0); i < samples.length; i++) one(samples[i]!);
    },
    end(seconds) {
      // Whatever is left of the last window counts as itself.
      const left = heard % window;
      if (left) levels.push(sum / left);
      const all = Math.ceil(seconds * WINDOWS - 0.01);
      while (levels.length < all) levels.push(0);
      levels.length = all;
      const loudness = Array.from({ length: Math.ceil(seconds - 0.01) }, (_, s) => { const part = levels.slice(s * WINDOWS, (s + 1) * WINDOWS); return share(db(part.reduce((t, p) => t + p, 0) / part.length)); });
      return { loudness, quiet: silences(levels, seconds), bpm: agreed(beats) };
    },
  };
}

function silences(levels: number[], seconds: number): [number, number][] {
  // What counts as silence follows the recording: a room is never quite still, and a soft recording isn't silent.
  const loud = db([...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.95)] ?? 0), under = Math.max(-60, Math.min(-45, loud - 35)), found: [number, number][] = [];
  for (let i = 0, from = -1; i <= levels.length; i++) {
    const still = i < levels.length && db(levels[i]!) < under;
    if (still && from < 0) from = i;
    if (still || from < 0) continue;
    if (i - from >= 2 * WINDOWS) found.push([from / WINDOWS, i === levels.length ? seconds : i / WINDOWS]);
    from = -1;
  }
  return found;
}

// ---- The beat

const PIECE = 12 * STEPS, SLOWEST = 70, FASTEST = 200;
/** How sure one piece must be, how much of the whole must agree, and how close a second answer may come. Set on generated speech and tried on 580 loops of real instruments, where it named a tempo for one in five and about 3 in 100 of those were wrong. A wrong tempo is worse than none. */
const SURE = 0.45, MOST_OF_IT = 0.6, RIVAL = 0.5;

/** Beats a minute in one piece of the low band, or null. A beat is where the deep sound starts again and again after the same time. */
function beatOf(low: number[]): number | null {
  const loud = low.map((p) => Math.log10(p + 1e-6)), soft = loud.map((_, i) => ((loud[i - 1] ?? loud[i]!) + loud[i]! + (loud[i + 1] ?? loud[i]!)) / 3);
  const rises = soft.map((v, i) => Math.max(0, v - (soft[i - 2] ?? v)));
  // Smoothed a little, so a player who is a hundredth of a second early still counts.
  const wide = rises.map((v, i) => ((rises[i - 2] ?? 0) + 2 * (rises[i - 1] ?? 0) + 3 * v + 2 * (rises[i + 1] ?? 0) + (rises[i + 2] ?? 0)) / 9);
  const mean = wide.reduce((t, v) => t + v, 0) / wide.length, x = wide.map((v) => v - mean), all = x.reduce((t, v) => t + v * v, 0) / x.length;
  // A hum or steady noise hardly rises at all.
  if (Math.sqrt(all) < 0.03) return null;
  const same = (lag: number) => { let t = 0; for (let i = lag; i < x.length; i++) t += x[i]! * x[i - lag]!; return t / (x.length - lag) / all; };
  const known = new Map<number, number>(), at = (lag: number) => { const k = known.get(lag) ?? same(lag); known.set(lag, k); return k; };
  /** The best place near a lag, as twice and four times a beat fall between two steps. */
  const near = (lag: number, by: number) => { let best = Math.round(lag); for (let l = Math.round(lag) - by; l <= Math.round(lag) + by; l++) if (at(l) > at(best)) best = l; return best; };
  const from = Math.floor((60 * STEPS) / FASTEST), to = Math.ceil((60 * STEPS) / SLOWEST), scores: number[] = [];
  const score = (lag: number) => Math.min(at(lag), (at(lag) + at(near(lag * 2, 1)) + at(near(lag * 4, 2))) / 3);
  for (let lag = from; lag <= to; lag++) scores.push(score(lag));
  const best = Math.max(...scores);
  if (best < SURE) return null;
  // Every second beat fits as well as each one does, so the shortest that fits nearly as well is taken.
  let first = scores.findIndex((s) => s >= best * 0.85);
  while (scores[first + 1]! > scores[first]!) first++;
  // A bass that plays on every third half-beat repeats too. When a beat two thirds or four thirds as long fits nearly as well, or explains the bars better, nobody can say which one people would tap.
  let lag = from + first;
  if ([2 / 3, 4 / 3].some((r) => score(near(lag * r, 1)) > scores[first]! * RIVAL) || at(near((lag * 8) / 3, 2)) > at(near(lag * 4, 2))) return null;
  // Eight beats on, one step more or less is an eighth of it.
  for (const times of [2, 4, 8]) if (lag * times < x.length * 0.7) lag = near(lag * times, 2) / times;
  return (60 * STEPS) / lag;
}
/** What the pieces say together: a tempo only when most of them are sure and say the same. */
function agreed(found: (number | null)[]): number | null {
  const sure = found.filter((b) => b !== null).sort((a, b) => a - b), usual = sure[sure.length >> 1];
  if (usual === undefined) return null;
  const same = sure.filter((b) => Math.abs(b - usual) <= usual * 0.03);
  return same.length >= found.length * MOST_OF_IT ? Math.round(same.reduce((t, b) => t + b, 0) / same.length) : null;
}
