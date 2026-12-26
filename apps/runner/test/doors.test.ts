// Who may open a page, by the memory that is left. On the server a heavy site takes 700 MB for each page, and with six open it stood still for eleven minutes.
import { describe, expect, test } from "vitest";
import { Doors, stoodStill } from "../src/doors.ts";

/** A machine of 3,200 MB free, where each page takes `page` MB once it is drawn, which takes `draws` milliseconds. */
function machine(page: number, free = 3200, draws = 5000) {
  let now = 0;
  const born: number[] = [], doors = new Doors({ free: () => free - born.filter((at) => now - at >= draws).length * page, clock: () => now, wait: async (ms) => { now += ms; await new Promise((go) => setTimeout(go, 0)); } });
  const leaves: (() => void)[] = [], shows: (() => void)[] = [];
  const come = () => { let inside = false; const p = doors.enter().then((place) => { inside = true; const at = now; born.push(at); shows.push(() => { if (now - at >= draws) place.drawn(); }); leaves.push(() => { born.splice(born.indexOf(at), 1); place.leave(); }); }); return { p, inside: () => inside }; };
  return { doors, come, leaves, after: async (ms: number) => { const end = now + ms; while (now < end) { now += 500; for (const s of shows) s(); await new Promise((go) => setTimeout(go, 1)); } }, count: () => born.length };
}
const settle = () => new Promise((go) => setTimeout(go, 5));

describe("opening pages", () => {
  test("a heavy site gets as many as fit, and the next goes in when one leaves", async () => {
    const m = machine(700), all = Array.from({ length: 8 }, m.come);
    await settle(); await m.after(60_000);
    expect(m.count()).toBe(3);
    m.leaves[0]!(); await m.after(20_000);
    expect(m.count()).toBe(3); expect(all.filter((v) => v.inside())).toHaveLength(4);
  });
  // The real server, 2026-12-26: with everyone busy a page took 40 seconds to be drawn, and until then the memory looked free.
  test("nobody goes in on memory that pages still being drawn are about to take", async () => {
    const m = machine(700, 3200, 40_000); Array.from({ length: 8 }, m.come);
    await settle(); await m.after(39_000); expect(m.count()).toBe(3);
    await m.after(20_000); expect(m.count()).toBe(3);
  });
  test("a page that is never drawn doesn't hold the line up for ever", async () => {
    const m = machine(0, 3200, 9e9); Array.from({ length: 6 }, m.come);
    await settle(); await m.after(60_000); expect(m.count()).toBe(3);
    await m.after(120_000); expect(m.count()).toBeGreaterThan(3);
  });
  test("a light site gets everyone in", async () => {
    const m = machine(150); Array.from({ length: 8 }, m.come);
    await settle(); await m.after(60_000);
    expect(m.count()).toBe(8);
  });
  test("one always goes in, however little is left, or nothing would ever move", async () => {
    const m = machine(700, 300), [a, b] = [m.come(), m.come()];
    await settle(); await m.after(30_000);
    expect([a!.inside(), b!.inside()]).toEqual([true, false]);
    m.leaves[0]!(); await m.after(5000); expect(b!.inside()).toBe(true);
  });
  test("they go in as they came, whichever test they are from", async () => {
    const m = machine(700, 300), order: string[] = [], one = (await m.doors.enter()).leave;
    for (const name of ["a", "b", "c"]) void m.doors.enter().then((place) => { order.push(name); place.leave(); });
    await settle(); one(); await m.after(10_000);
    expect(order).toEqual(["a", "b", "c"]);
  });
  test("a test that is stopped gives up its place in the line, and leaving twice counts once", async () => {
    const m = machine(700, 300), one = (await m.doors.enter()).leave, stop = new AbortController(), gone = m.doors.enter(stop.signal);
    stop.abort(new Error("stopped")); await expect(gone).rejects.toThrow("stopped");
    const next = m.doors.enter(); one(); one(); await m.after(5000); (await next).leave();
    expect(m.doors.inside).toBe(0);
  });
  test("where the memory can't be read, as on a Mac, nobody waits", async () => {
    const doors = new Doors({ free: () => null }); await Promise.all(Array.from({ length: 8 }, () => doors.enter()));
    expect(doors.inside).toBe(8);
  });
});

test("a machine that stood still is told of once, with how long and what was left", () => {
  const told: string[] = [], look = stoodStill((m) => told.push(m), () => 312.4);
  for (const now of [0, 5000, 10_100, 15_200]) look(now, 4);
  expect(told).toEqual([]);
  look(675_200, 6); look(680_200, 6);
  expect(told).toEqual(["climbOS’s server stood still for 655 seconds with 6 pages open. 312 MB of memory were left."]);
});
