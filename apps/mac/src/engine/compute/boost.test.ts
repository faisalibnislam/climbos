import { afterEach, describe, expect, it, vi } from "vitest";
import { BoostGovernor, decideBoost, durationText, indexResources, limitsFor, profileFor, stepTime, type Conditions, type Machine } from "./boost";

const GB = 1024 ** 3;
const owners: Machine = { cores: 18, memory: 48 * GB };
const idle: Conditions = { power: "ac", hidIdleMs: 10 * 60_000, lowPower: false, thermal: "nominal" };

describe("the boost decision", () => {
  it("boosts the owner's Mac (18 cores, 48 GB) when plugged in and idle, to the agreed limits", () => {
    const p = profileFor(owners, idle);
    expect(p.profile).toBe("boost");
    expect(p.why).toBe("plugged in and nobody has used the Mac for 10 min");
    expect(p).toMatchObject({ duckThreads: 16, duckMemory: 12 * GB, modelThreads: 8, indexThreads: 8, indexMemory: 512 * 1024 ** 2 });
    // Today's limits, unchanged, the rest of the time.
    expect(limitsFor(owners, false)).toEqual({ profile: "everyday", duckThreads: 8, duckMemory: 6 * GB, modelThreads: 4, indexThreads: 4, indexMemory: 256 * 1024 ** 2 });
  });

  it("keeps the everyday limits whenever it can't be sure the Mac is plugged in and idle", () => {
    const cases: [Conditions, string][] = [
      [null, "can't read whether the Mac is plugged in and idle"],
      [{ ...idle!, power: "battery" }, "the Mac is on battery"],
      [{ ...idle!, power: "ups" }, "the Mac is on battery"],
      [{ ...idle!, power: "unknown" }, "can't tell whether the Mac is plugged in"],
      [{ ...idle!, lowPower: true }, "Low Power Mode is on"],
      [{ ...idle!, thermal: "serious" }, "the Mac is running hot"],
      [{ ...idle!, thermal: "critical" }, "the Mac is running hot"],
      [{ ...idle!, hidIdleMs: null }, "can't tell when the Mac was last used"],
      [{ ...idle!, hidIdleMs: 2_000 }, "someone is using the Mac"],
      [{ ...idle!, hidIdleMs: 3 * 60_000 - 1 }, "someone is using the Mac"],
    ];
    for (const [c, why] of cases) {
      const p = profileFor(owners, c);
      expect(p.profile, why).toBe("everyday");
      expect(p.why).toBe(why);
      expect(p.duckThreads).toBe(8);
    }
    // Three quiet minutes are enough.
    expect(decideBoost(owners, { ...idle!, hidIdleMs: 3 * 60_000 }).boost).toBe(true);
    // A fair temperature is fine.
    expect(decideBoost(owners, { ...idle!, thermal: "fair" }).boost).toBe(true);
  });

  it("scales with the Mac and never goes below the everyday limits", () => {
    // 8 GB: no boost at all.
    expect(decideBoost({ cores: 8, memory: 8 * GB }, idle)).toEqual({ boost: false, why: "this Mac has less than 16 GB of memory" });
    // 16 GB, 10 cores: same threads (8), twice the cap.
    expect(limitsFor({ cores: 10, memory: 16 * GB }, false)).toMatchObject({ duckThreads: 8, duckMemory: 2 * GB, modelThreads: 4 });
    expect(limitsFor({ cores: 10, memory: 16 * GB }, true)).toMatchObject({ duckThreads: 8, duckMemory: 4 * GB, modelThreads: 5, indexThreads: 5 });
    // A big Mac: at most 16 threads and 16 GB.
    expect(limitsFor({ cores: 32, memory: 128 * GB }, true)).toMatchObject({ duckThreads: 16, duckMemory: 16 * GB, modelThreads: 8, indexThreads: 8 });
    expect(limitsFor({ cores: 32, memory: 128 * GB }, false)).toMatchObject({ duckThreads: 8, duckMemory: 8 * GB });
    // A few cores: never below one thread, never below everyday.
    for (const m of [{ cores: 1, memory: 16 * GB }, { cores: 4, memory: 64 * GB }, { cores: 64, memory: 512 * GB }]) {
      const e = limitsFor(m, false);
      const b = limitsFor(m, true);
      expect(b.duckThreads).toBeGreaterThanOrEqual(e.duckThreads);
      expect(b.duckMemory).toBeGreaterThanOrEqual(e.duckMemory);
      expect(b.modelThreads).toBeGreaterThanOrEqual(e.modelThreads);
      expect(e.duckThreads).toBeGreaterThanOrEqual(1);
      expect(b.duckThreads).toBeLessThanOrEqual(16);
      expect(b.duckMemory).toBeLessThanOrEqual(16 * GB);
      expect(b.modelThreads).toBeLessThanOrEqual(8);
    }
  });
});

describe("the governor", () => {
  afterEach(() => vi.useRealTimers());

  const setup = (first: Conditions = idle) => {
    let now = 1_000_000;
    let reading: Conditions = first;
    const lines: string[] = [];
    const shell: number[] = [];
    let input: (() => void) | null = null;
    const g = new BoostGovernor({ machine: owners, now: () => now, log: (m) => lines.push(m), everyMs: 15_000, boostedEveryMs: 5_000 });
    g.configure({
      read: async () => reading,
      onInput: (fn) => {
        input = fn;
        return () => (input = null);
      },
      applyShell: async (l) => shell.push(l.modelThreads),
    });
    return {
      g,
      lines,
      shell,
      at: (t: number) => (now = t),
      advance: (ms: number) => (now += ms),
      now: () => now,
      read: (c: Conditions) => (reading = c),
      touch: () => input?.(),
      listening: () => input !== null,
    };
  };

  it("stays everyday while no heavy job holds it, whatever the Mac is doing", async () => {
    const t = setup();
    expect((await t.g.check()).profile).toBe("everyday");
    expect(t.lines).toEqual([]);
    expect(indexResources(t.g)).toEqual({});
  });

  it("boosts while held, drops back the moment someone touches the Mac, and when the last job ends", async () => {
    const t = setup();
    const changes: string[] = [];
    t.g.onChange((l) => changes.push(l.profile));
    const release = t.g.hold();
    await t.g.check();
    expect(t.g.current().profile).toBe("boost");
    expect(t.lines.at(-1)).toBe("[boost] Boost on (plugged in and nobody has used the Mac for 10 min): DuckDB 16 threads, 12 GB; AI models 8 threads; keyword index 8 threads, 512 MB");
    expect(t.shell).toEqual([8]);
    expect(indexResources(t.g)).toEqual({ threads: 8, memory: 512 * 1024 ** 2 });
    expect(t.listening()).toBe(true);

    // Someone moves the mouse: the shell's stop event makes it read again at once.
    t.read({ ...idle!, hidIdleMs: 200 });
    t.touch();
    await t.g.check();
    expect(t.g.current().profile).toBe("everyday");
    expect(t.lines.at(-1)).toBe("[boost] Back to everyday limits (someone is using the Mac): DuckDB 8 threads, 6 GB; AI models 4 threads; keyword index 4 threads, 256 MB");
    expect(t.shell).toEqual([8, 4]);

    // Idle again, then the job ends: everyday at once, and the shell's event isn't followed any more.
    t.read(idle);
    await t.g.check();
    expect(t.g.current().profile).toBe("boost");
    release();
    await t.g.check();
    expect(t.g.current().profile).toBe("everyday");
    expect(t.g.why()).toBe("no heavy job is running");
    expect(t.listening()).toBe(false);
    expect(changes).toEqual(["boost", "everyday", "boost", "everyday"]);
    // A second release changes nothing.
    release();
    expect(t.lines.filter((l) => l.startsWith("[boost]"))).toHaveLength(4);
  });

  it("checks again on a timer while held: every 15 s on everyday limits, every 5 s while boosted", async () => {
    vi.useFakeTimers();
    const t = setup({ ...idle!, hidIdleMs: 1_000 });
    const release = t.g.hold();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.g.current().profile).toBe("everyday");
    t.read(idle);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(t.g.current().profile).toBe("everyday");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.g.current().profile).toBe("boost");
    // While boosted, input is caught within 5 s even without the shell's event.
    t.read({ ...idle!, hidIdleMs: 500 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.g.current().profile).toBe("everyday");
    release();
    t.read(idle);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.g.current().profile).toBe("everyday");
  });

  it("treats a reading that fails as \"don't boost\"", async () => {
    const g = new BoostGovernor({ machine: owners, log: () => {} });
    g.configure({ read: () => Promise.reject(new Error("no shell")) });
    const release = g.hold();
    expect((await g.check()).profile).toBe("everyday");
    release();
    // Not wired at all (tests, the bench, no shell): everyday.
    const bare = new BoostGovernor({ machine: owners, log: () => {} });
    const r2 = bare.hold();
    expect((await bare.check()).profile).toBe("everyday");
    r2();
  });

  it("says how long a step ran boosted, for the import log", async () => {
    const t = setup({ ...idle!, hidIdleMs: 1_000 });
    const release = t.g.hold();
    await t.g.check();
    const step = stepTime(t.g, t.now);
    t.advance(60_000);
    t.read(idle);
    await t.g.check();
    t.advance(3 * 60_000 + 12_000);
    expect(step.done("merging people found more than once", 12_300_000)).toBe(
      "merging people found more than once 12.3M rows in 4m12s (boost for 3m12s of it: 16 threads, 12 GB; else 8 threads, 6 GB)",
    );
    t.advance(30_000);
    expect(step.done("writing the directory")).toBe("writing the directory in 30s (boost: 16 threads, 12 GB)");
    release();
    await t.g.check();
    t.advance(1_500);
    expect(step.done("finding people", 900)).toBe("finding people 900 rows in 1.5s (everyday: 8 threads, 6 GB)");
  });

  it("writes durations plainly", () => {
    expect(durationText(12_345)).toBe("12.3s");
    expect(durationText(252_000)).toBe("4m12s");
    expect(durationText(3_840_000)).toBe("1h04m");
  });
});
