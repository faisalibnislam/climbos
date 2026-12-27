// Who has their sound off, as about half of all people do on a website. A film is watched without sound by some too; whoever puts on a song hears it.
import { kindOf } from "./kinds/index.ts";
import { mindOf, patienceBand, skillBand, type Persona, type Setup, type Visit } from "./types.ts";

/**
 * The places in a group whose sound is off. Which people share a side matters: when every second person had it off, a group in which women and men
 * take turns gave it to all the men and none of the women (2026-12-27). So the two halves are made as alike as they can be, by swapping people
 * between them for as long as that helps. Nothing here is random, so a group is always split the same way.
 * Someone who uses a screen reader listens to it, so theirs is always on. A retest says itself whose is off.
 * `one` in how many has it off: 2 is half of them. With fewer, those few are as much like all the others as they can be.
 */
export function soundOffIn(people: readonly Persona[], setup: Pick<Setup, "ready" | "soundOff"> = {}, one = 2): Set<number> {
  if (setup.soundOff) { const off = new Set(setup.soundOff); return new Set(people.flatMap((p, n) => (off.has(p.id) ? [n] : []))); }
  const them = people.flatMap((p, n) => (p.need === "screenReader" ? [] : [{ n, traits: [p.gender, p.device, p.need === "none" ? "no need" : "a need", p.age < 45 ? "young" : "old", mindOf(n, setup.ready), `skill ${skillBand(p)}`, `patience ${patienceBand(p)}`] }]));
  const off = them.map((_, i) => i % one === one >> 1), lean = new Map<string, number>();
  const count = (i: number, by: number) => { for (const t of them[i]!.traits) lean.set(t, (lean.get(t) ?? 0) + by); };
  // Whole numbers that add up to nothing when a trait is shared out fairly, so no rounding can keep two people changing places for ever.
  them.forEach((_, i) => count(i, off[i] ? 1 - one : 1));
  /** How much more alike the halves get when these two change places. */
  const gain = (a: number, b: number) => {
    const from = them[a]!.traits, to = them[b]!.traits, step = off[a] ? one : -one;
    return from.reduce((sum, t, k) => { if (t === to[k]) return sum; const x = lean.get(t)!, y = lean.get(to[k]!)!; return sum + x * x - (x + step) ** 2 + y * y - (y - step) ** 2; }, 0);
  };
  for (let better = true; better;) {
    better = false;
    for (let a = 0; a < them.length; a++) for (let b = a + 1; b < them.length; b++) {
      if (off[a] === off[b] || gain(a, b) <= 0) continue;
      const by = off[a] ? one : -one;
      count(a, by); count(b, -by); [off[a], off[b]] = [off[b]!, off[a]!]; better = true;
    }
  }
  return new Set(them.flatMap(({ n }, i) => (off[i] ? [n] : [])));
}

/** Notes on every visit of a group whether its sound is off, before anyone sets off. A visit that has been played keeps what it had. */
export function settleSound(visits: Visit[], setup: Setup): void {
  const { type, mute = type === "website" ? 2 : 0 } = kindOf(setup);
  if (!mute) return;
  const off = soundOffIn(visits.map((v) => v.persona), setup, mute);
  visits.forEach((v, n) => { if (v.steps.length || "finished" in v.status) return; if (off.has(n)) v.soundOff = true; else delete v.soundOff; });
}
