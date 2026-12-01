import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startVisiblePoll, type PageVisibility } from "./visible-poll";

function fakePage() {
  let hidden = false;
  const listeners = new Set<() => void>();
  const page: PageVisibility = {
    hidden: () => hidden,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    page,
    listeners,
    set(h: boolean) {
      hidden = h;
      for (const l of listeners) l();
    },
  };
}

describe("startVisiblePoll", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("polls while visible, stops while hidden and catches up when shown", async () => {
    const p = fakePage();
    const tick = vi.fn();
    const stop = startVisiblePoll(tick, 2000, p.page);
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(tick).toHaveBeenCalledTimes(3);
    p.set(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    p.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).toHaveBeenCalledTimes(4);
    expect(p.listeners.size).toBe(0);
  });

  it("never overlaps a slow call", async () => {
    const p = fakePage();
    let active = 0;
    let most = 0;
    const tick = vi.fn(async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 5000));
      active--;
    });
    const stop = startVisiblePoll(tick, 1000, p.page);
    await vi.advanceTimersByTimeAsync(0);
    p.set(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(most).toBe(1);
    expect(tick.mock.calls.length).toBeGreaterThanOrEqual(3);
    stop();
  });

  it("keeps polling after a failed call", async () => {
    const p = fakePage();
    const tick = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const stop = startVisiblePoll(tick, 1000, p.page);
    await vi.advanceTimersByTimeAsync(2500);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it("asks a function for the next wait after each round (speeding up and backing off)", async () => {
    const p = fakePage();
    const tick = vi.fn();
    const waits = [1000, 5000];
    const stop = startVisiblePoll(tick, () => waits.shift() ?? 30_000, p.page);
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4999);
    expect(tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(3);
    p.set(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });
});
