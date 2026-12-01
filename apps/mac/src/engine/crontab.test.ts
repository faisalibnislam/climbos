import { describe, expect, it } from "vitest";
import { CRONTAB } from "../../../worker/src/crontab";
import { cronMatches, parseCrontab } from "./jobs-core";

// The worker's CRONTAB is one string of lines; spreading it into an array gave one "line" per character, and
// every minute's cron check threw (fixed in main.ts and the window runtime, 2026-12-01).
describe("the worker's crontab in the Mac app", () => {
  it("parses into whole lines that can be matched", () => {
    const lines = parseCrontab(CRONTAB.split("\n"));
    expect(lines.length).toBeGreaterThan(20);
    for (const l of lines) {
      expect(l.fields).toHaveLength(5);
      expect(() => cronMatches(l, new Date("2026-12-01T03:17:00"))).not.toThrow();
    }
    expect(lines.some((l) => l.task === "worker_cleanup" && cronMatches(l, new Date("2026-12-01T03:17:00")))).toBe(true);
  });
});
