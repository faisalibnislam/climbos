import { describe, expect, it } from "vitest";
import { CRONTAB } from "../../../worker/src/crontab";
import { cronMatches, parseCrontab } from "./jobs";

// The worker's CRONTAB is one string of lines; main.ts spread it into an array, which gave one "line" per character,
// so every minute's cron check threw and no scheduled work was queued in the Mac app (found 2026-12-01, fixed by
// splitting on newlines).
describe("the worker's crontab in the Mac app", () => {
  it("parses into whole lines that can be matched", () => {
    expect(typeof CRONTAB).toBe("string");
    const lines = parseCrontab(CRONTAB.split("\n"));
    expect(lines.length).toBeGreaterThan(20);
    for (const l of lines) expect(() => cronMatches(l, new Date("2026-12-01T03:17:00"))).not.toThrow();
    expect(lines.some((l) => l.task === "worker_cleanup")).toBe(true);
  });
});
