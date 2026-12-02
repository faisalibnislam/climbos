import { describe, expect, it } from "vitest";
import { CHECK_EVERY_MS, CHECKPOINT_AFTER_BYTES, CHECKPOINT_AFTER_MS, checkpointDue, startCheckpoints } from "./checkpoint";

function fakeClock() {
  let t = 0;
  let tick: (() => void) | null = null;
  return {
    now: () => t,
    every: (fn: () => void) => {
      tick = fn;
      return () => (tick = null);
    },
    advance(ms: number) {
      t += ms;
      tick?.();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("checkpoints", () => {
  it("are due after enough log or enough time, never with no log written", () => {
    expect(checkpointDue(0, 60 * 60_000)).toBe(false);
    expect(checkpointDue(1, 1000)).toBe(false);
    expect(checkpointDue(CHECKPOINT_AFTER_BYTES, 1000)).toBe(true);
    expect(checkpointDue(1, CHECKPOINT_AFTER_MS)).toBe(true);
  });

  it("run once on open, then when the log grows, and on demand", async () => {
    const sql: string[] = [];
    let wal = 0;
    const clock = fakeClock();
    const c = startCheckpoints({ exec: async (s) => void sql.push(s) }, () => wal, () => {}, clock);
    await flush();
    expect(sql).toEqual(["checkpoint"]);

    clock.advance(CHECK_EVERY_MS); // nothing written: none
    await flush();
    expect(sql.length).toBe(1);

    wal += CHECKPOINT_AFTER_BYTES;
    clock.advance(CHECK_EVERY_MS);
    await flush();
    expect(sql.length).toBe(2);

    wal += 10; // a little, then time passes
    clock.advance(CHECKPOINT_AFTER_MS);
    await flush();
    expect(sql.length).toBe(3);

    c.stop();
    wal += CHECKPOINT_AFTER_BYTES;
    clock.advance(CHECK_EVERY_MS);
    await c.now();
    expect(sql.length).toBe(4);
  });

  it("without a log count, checkpoint on the interval", async () => {
    let n = 0;
    const clock = fakeClock();
    startCheckpoints({ exec: async () => void n++ }, null, () => {}, clock);
    await flush();
    clock.advance(CHECKPOINT_AFTER_MS);
    await flush();
    expect(n).toBe(2);
  });

  it("log a failed checkpoint and keep going", async () => {
    const lines: string[] = [];
    const clock = fakeClock();
    startCheckpoints({ exec: async () => Promise.reject(new Error("busy")) }, () => 0, (m) => lines.push(m), clock);
    await flush();
    expect(lines).toEqual(["checkpoint failed: busy"]);
  });
});
