// Who gets in where, and when: battles played through on a clock of their own, with the real turns and the real lists. No browser and no Claude, so a day of battles takes a second.
import { buyersAtOnce, FRESH, placed, type BattleSite } from "@climbos/engine";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MOST_WAIT, Turns } from "../src/doors.ts";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const STEP = 8000;
/** `sharing` puts the team's own and the first competitor on one marketplace. */
const sitesOf = (n: number, sharing = false): BattleSite[] => Array.from({ length: n }, (_, i) => ({ id: i ? `c${i}` : "own", name: `S${i}`, url: sharing && i < 2 ? `https://stalls.example/shop/${i}` : `https://shop${i}.example`, own: i === 0 }));
/** How long somebody looks at a website, in steps: 14 for someone of middling patience, less with each one, and from half to one and a half of that by who they are. */
const steps = (buyer: number, nth: number) => Math.max(2, Math.round(14 * (FRESH[nth]! / 100) * (0.5 + ((buyer * 7) % 11) / 10)));
/** Everybody opens every website of their list, which is as crowded as it gets. A busy one is tried again after the others. */
async function battle(sites: BattleSite[], buyers: number, asked: number) {
  const turns = new Turns(), line = Array.from({ length: buyers }, (_, n) => n), firsts: Record<string, number> = {}, meant: Record<string, number> = {}, never: string[] = [], inside = new Map<string, number>(), from = Date.now();
  let busy = 0, strayed = 0, crowd = 0;
  const nap = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
  const work = async () => {
    for (let n = line.shift(); n !== undefined; n = line.shift()) {
      const list = placed(sites, n), left = [...list], seen = new Set<string>(), tried = new Set<string>();
      let taken = 0;
      meant[list[0]!.id] = (meant[list[0]!.id] ?? 0) + 1;
      while (left.length && taken < 60) {
        const s = left.shift()!, { host } = new URL(s.url);
        await nap(STEP); taken++; tried.add(s.id);
        const free = await turns.take(host, MOST_WAIT);
        if (!free) { busy++; left.push(s); continue; }
        if (!seen.size) { firsts[s.id] = (firsts[s.id] ?? 0) + 1; if (s !== list[0]) strayed++; }
        inside.set(host, (inside.get(host) ?? 0) + 1); crowd = Math.max(crowd, inside.get(host)!);
        const stay = Math.min(60 - taken, steps(n, seen.size));
        await nap(stay * STEP); taken += stay;
        seen.add(s.id); inside.set(host, inside.get(host)! - 1); free();
      }
      for (const id of tried) if (!seen.has(id)) never.push(`${n}:${id}`);
    }
  };
  const all = Promise.all(Array.from({ length: buyersAtOnce(sites.length, asked) }, work));
  await vi.runAllTimersAsync(); await all;
  return { meant, firsts, strayed, never, busy, crowd, minutes: Math.round((Date.now() - from) / 60_000) };
}
test("whoever is first on a buyer's list is opened first, nobody is turned away for good, and nobody shares a website, the team's own neither", async () => {
  for (const sites of [sitesOf(2), sitesOf(3), sitesOf(6), sitesOf(2, true), sitesOf(3, true)]) for (const buyers of [10, 25]) for (const asked of [1, 3, 4, 6]) {
    const got = await battle(sites, buyers, asked), which = `${sites.length} websites, ${buyers} buyers, ${asked} at once, ${got.minutes} minutes`;
    expect([which, got.firsts]).toEqual([which, got.meant]);
    expect([which, got.strayed, got.busy, got.never, got.crowd]).toEqual([which, 0, 0, [], 1]);
  }
});
