import { describe, expect, it } from "vitest";
import { BACKGROUND_AFTER_LAUNCH_MS, BACKGROUND_IDLE_MS, backgroundModelWait } from "./background-gate";

describe("background model work", () => {
  const startedAt = 1_000_000;
  const later = startedAt + BACKGROUND_AFTER_LAUNCH_MS;
  it("waits the first 10 minutes after launch whatever the Mac is doing", () => {
    expect(backgroundModelWait({ startedAt, now: startedAt + 60_000, reading: { hidIdleMs: 3_600_000, onBattery: false } })).toMatch(/9 min after climbOS opens/);
  });
  it("then needs the Mac idle for 5 minutes and plugged in; unknown counts as wait", () => {
    expect(backgroundModelWait({ startedAt, now: later, reading: { hidIdleMs: BACKGROUND_IDLE_MS, onBattery: false } })).toBeNull();
    expect(backgroundModelWait({ startedAt, now: later, reading: { hidIdleMs: BACKGROUND_IDLE_MS - 1, onBattery: false } })).toMatch(/idle/);
    expect(backgroundModelWait({ startedAt, now: later, reading: { hidIdleMs: 3_600_000, onBattery: true } })).toMatch(/power/);
    expect(backgroundModelWait({ startedAt, now: later, reading: { hidIdleMs: null, onBattery: false } })).toMatch(/tell the Mac is idle/);
    expect(backgroundModelWait({ startedAt, now: later, reading: null })).toMatch(/plugged in/);
  });
});
