import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { limitsFor, type BoostSource, type Limits } from "../compute/boost";
import { openDuck, rows, type Duck } from "./duck";

// Boost in DuckDB (compute/boost.ts, duck.ts): while a heavy job runs and the governor says boost, the database gets
// more threads and a larger cap at once; they go back the moment the governor drops back or the last heavy job ends,
// and an import's thread ceiling (limitThreads) holds either way.

const MB = 1024 ** 2;
const everyday = limitsFor({ cores: 4, memory: 16 * 1024 ** 3 }, false);
const boosted: Limits = { ...everyday, profile: "boost", duckThreads: 4, duckMemory: 512 * MB };

function fakeGovernor() {
  let l: Limits = everyday;
  let holds = 0;
  const fns = new Set<(l: Limits) => void>();
  const source: BoostSource = {
    current: () => l,
    hold: () => {
      holds++;
      let done = false;
      return () => {
        if (!done) holds--;
        done = true;
      };
    },
    onChange: (fn) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
  return {
    source,
    set(next: Limits) {
      l = next;
      for (const fn of fns) fn(l);
    },
    holds: () => holds,
    listeners: () => fns.size,
  };
}

describe("boost in DuckDB", () => {
  let tmp: string;
  let duck: Duck;
  const gov = fakeGovernor();
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), "dir-boost-"));
    duck = await openDuck({ tempDir: join(tmp, "spill"), threads: 2, memoryLimit: "256MB", everydayLimit: "128MB", boost: gov.source });
  }, 120_000);
  afterAll(() => {
    duck?.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const settings = async () => {
    const c = await duck.connect();
    try {
      const [r] = await rows<{ t: string; m: string }>(c, "select current_setting('threads')::varchar as t, current_setting('memory_limit') as m");
      return { threads: Number(r!.t), memory: r!.m };
    } finally {
      c.closeSync();
    }
  };

  it("applies the boost while a heavy job runs and restores everything after", async () => {
    const outside = await settings();
    expect(outside.threads).toBe(2);
    let heavyEveryday = { threads: 0, memory: "" };
    let heavyBoosted = { threads: 0, memory: "" };
    let ceiling = 0;
    let backToEveryday = { threads: 0, memory: "" };
    await duck.heavy(async () => {
      expect(gov.holds()).toBe(1);
      heavyEveryday = await settings();
      expect(duck.threadsNow).toBe(2);
      expect(duck.heavyLimitNow).toBe("256MB");

      gov.set(boosted);
      await vi.waitFor(async () => expect((await settings()).threads).toBe(4), { timeout: 10_000 });
      heavyBoosted = await settings();
      expect(duck.threadsNow).toBe(4);
      expect(duck.heavyLimitNow).toBe("512MB");
      // Sizing stays on the everyday numbers (safe to drop back mid-step).
      expect(duck.threads).toBe(2);
      expect(duck.memoryLimit).toBe("256MB");

      // An import's read under a small cap: the ceiling wins over the boost, and goes when released.
      const release = await duck.limitThreads(3);
      ceiling = (await settings()).threads;
      await release();
      expect((await settings()).threads).toBe(4);

      gov.set(everyday);
      await vi.waitFor(async () => expect((await settings()).threads).toBe(2), { timeout: 10_000 });
      backToEveryday = await settings();

      // Boosted again when the job ends: the end restores everything anyway.
      gov.set(boosted);
      await vi.waitFor(async () => expect((await settings()).threads).toBe(4), { timeout: 10_000 });
    });
    expect(heavyEveryday.threads).toBe(2);
    expect(heavyEveryday.memory).not.toBe(outside.memory);
    expect(heavyBoosted.memory).not.toBe(heavyEveryday.memory);
    expect(ceiling).toBe(3);
    expect(backToEveryday).toEqual(heavyEveryday);
    // Job over: the everyday cap and threads, the governor let go and no longer followed.
    expect(await settings()).toEqual(outside);
    expect(gov.holds()).toBe(0);
    expect(gov.listeners()).toBe(0);
    expect(duck.threadsNow).toBe(2);
    gov.set(everyday);
  }, 60_000);

  it("opens a restarted database with the boost of the moment", async () => {
    await duck.heavy(async () => {
      gov.set(boosted);
      await vi.waitFor(async () => expect((await settings()).threads).toBe(4), { timeout: 10_000 });
      // DuckDB's process restarts between steps of a long job (relieve / recycle); it comes back boosted.
      duck.recycle();
      expect((await settings()).threads).toBe(4);
      gov.set(everyday);
      await vi.waitFor(async () => expect((await settings()).threads).toBe(2), { timeout: 10_000 });
    });
    expect((await settings()).threads).toBe(2);
  }, 60_000);

  it("never boosts without a governor", async () => {
    const tmp2 = mkdtempSync(join(tmpdir(), "dir-noboost-"));
    const plain = await openDuck({ tempDir: join(tmp2, "spill"), threads: 2, memoryLimit: "256MB", boost: null });
    try {
      await plain.heavy(async () => {
        expect(plain.threadsNow).toBe(2);
        expect(plain.heavyLimitNow).toBe("256MB");
      });
    } finally {
      plain.close();
      rmSync(tmp2, { recursive: true, force: true });
    }
  }, 60_000);
});
