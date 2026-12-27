// The plan of what is made from a film or a recording: where scenes change, which stills are taken, which clips it is cut into and how small they are.
// Only sums, so all of it can be tested without a browser.
import { stepsFor } from "@climbos/engine/media";

/** Longest file, and longest clip of it, in seconds. Google looks at a clip in one go, and one upload may take two minutes. */
export const MOST_SECONDS = 3600, CLIP_SECONDS = 600;
export const MOST_BYTES = 16_000_000;
/** Up to here a film counts as short: more pictures a second, and shorter steps. */
const SHORT = 180;
const MOST_STILLS = 120;
/** Two stills closer than this show the same thing. */
const NEAR = 0.5;

// ---- Scenes

const apart = (a: Uint8Array, b: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
};
const middle = (all: number[]) => all.sort((a, b) => a - b)[all.length >> 1] ?? 0;
/**
 * Which of these small grey pictures, a few a second, are the first of a new scene.
 * A cut changes far more than the moments around it do, so a camera that moves all the time makes none. Where everything changes at once it is a cut whatever is around it, or a fast edit would have none.
 */
export function cutsIn(greys: Uint8Array[]): number[] {
  const LEAST = 10, SURE = 40, TIMES = 3, AROUND = 6;
  const steps = greys.map((g, i) => (i ? apart(greys[i - 1]!, g) : 0)), cuts: number[] = [];
  for (let i = 1; i < greys.length; i++) {
    const d = steps[i]!;
    if (d <= LEAST) continue;
    // A flash, or one stray picture: the scene before goes on right after it.
    if (greys[i + 1] && i + 2 < greys.length && apart(greys[i - 1]!, greys[i + 1]!) < d / TIMES) { i++; continue; }
    const usual = middle([...steps.slice(Math.max(1, i - AROUND), i), ...steps.slice(i + 1, i + 1 + AROUND)]);
    if (d > SURE || d > usual * TIMES) cuts.push(i);
  }
  return cuts;
}

// ---- Stills

/** The times to take a still at: where each part that visitors meet begins, by the same rule the parts are made with, and where scenes change. With too many changes the ones that stand furthest apart stay, so a busy opening doesn't leave the rest of the film without pictures. */
export function stillsAt(seconds: number, cuts: number[]): number[] {
  const inside = cuts.filter((c) => c > 0 && c < seconds);
  const kept = stepsFor(seconds, inside).map(([from]) => from);
  const far = (c: number) => Math.min(...kept.map((k) => Math.abs(k - c)));
  let left = inside.map((at) => ({ at, far: far(at) })).filter((c) => c.far >= NEAR);
  while (left.length && kept.length < MOST_STILLS) {
    const next = left.reduce((a, b) => (b.far > a.far ? b : a));
    kept.push(next.at);
    left = left.map((c) => ({ at: c.at, far: Math.min(c.far, Math.abs(c.at - next.at)) })).filter((c) => c.far >= NEAR);
  }
  return kept.sort((a, b) => a - b);
}

// ---- Clips

/** From and to of each clip, in seconds. Less than a second at the very end is only how sound is packed, and not worth a clip of its own. */
export function clipsFor(seconds: number): [number, number][] {
  const clips: [number, number][] = [];
  for (let from = 0; from < seconds && (!from || seconds - from >= 1); from += CLIP_SECONDS) clips.push([from, Math.min(seconds, from + CLIP_SECONDS)]);
  return clips;
}
/** Encoders take even numbers only. */
export const evenly = (n: number) => Math.max(2, Math.round(n / 2) * 2);
export type Copy = { width: number; height: number; fps: number };
/** The longest side of a copy. Safari stops without a word at a picture 5,120 wide, and nobody needs one. */
const LONGEST = 1280;
/** The size of the small copy, by its short side, so an upright film is as sharp as a wide one. */
export function copyOf(seconds: number, width: number, height: number): Copy {
  const short = seconds <= SHORT, scale = Math.min(1, (short ? 480 : 360) / Math.min(width, height), LONGEST / Math.max(width, height));
  return { width: evenly(width * scale), height: evenly(height * scale), fps: short ? 24 : 2 };
}
export type Rates = { video: number; audio: number };
/** Bits a second. An encoder may go over what it is asked for, so both leave room under what a clip may weigh. */
export const ratesFor = (fps: number): Rates => ({ video: fps > 2 ? 500_000 : 100_000, audio: 64_000 });
/** The next try for a clip that came out at `bytes`. The picture gives way first: below 48 kbit/s words get hard to make out. */
export function lowerRates({ video, audio }: Rates, bytes: number): Rates {
  const all = ((video + audio) * MOST_BYTES * 0.85) / bytes, sound = Math.max(48_000, Math.min(audio, all - 20_000));
  return { video: Math.max(20_000, Math.round(all - sound)), audio: Math.round(sound) };
}
