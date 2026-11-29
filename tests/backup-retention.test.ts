// infra/backup/retention.sh: which nightly backups get deleted.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = join(__dirname, "..", "infra", "backup", "retention.sh");

function toDelete(keys: string[], counts: [number, number, number] = [14, 8, 12]): string[] {
  const out = execFileSync("sh", [SCRIPT, ...counts.map(String)], { input: keys.join("\n") + "\n", encoding: "utf8" });
  return out.split("\n").filter(Boolean).sort();
}

const key = (day: string, time = "031700") => `prod/climbos-${day}T${time}Z.dump.age`;

/** One backup a day from start to end (inclusive), as YYYY-MM-DD. */
function days(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

describe("backup retention", () => {
  it("keeps 14 daily, 8 weekly and 12 monthly backups from two years of nightly backups", () => {
    const all = days("2025-01-01", "2026-11-29").map((d) => key(d));
    const doomed = new Set(toDelete(all));
    const kept = all.filter((k) => !doomed.has(k)).map((k) => k.slice(13, 23));
    expect(kept).toEqual([
      // monthly: the last backup of each month (November is covered by the newest)
      "2025-12-31", "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31",
      "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30",
      // weekly: Sundays (week ends), back 8 weeks
      "2026-10-11", "2026-10-18", "2026-10-25",
      "2026-10-31", // monthly (October)
      "2026-11-01", "2026-11-08", "2026-11-15",
      // daily: the newest 14 days
      ...days("2026-11-16", "2026-11-29"),
    ]);
  });

  it("keeps only the newest backup of a day, and counts days with backups rather than calendar days", () => {
    // Three backups on one day, then a 40-day gap: nothing older is lost to the gap.
    const keys = [key("2026-11-29", "031700"), key("2026-11-29", "120000"), key("2026-11-29", "235959"), key("2026-10-01"), key("2026-09-30")];
    expect(toDelete(keys, [14, 0, 0])).toEqual([key("2026-11-29", "031700"), key("2026-11-29", "120000")]);
    expect(toDelete(keys, [2, 0, 0])).toEqual([key("2026-09-30"), key("2026-11-29", "031700"), key("2026-11-29", "120000")]);
  });

  it("always keeps the newest backup and never touches other files", () => {
    const keys = [key("2026-11-28"), key("2026-11-29"), "prod/notes.txt", "prod/climbos-latest.dump.age", "prod/climbos-2026-11-01.dump", "prod/"];
    expect(toDelete(keys, [0, 0, 0])).toEqual([key("2026-11-28")]);
    expect(toDelete([], [14, 8, 12])).toEqual([]);
  });

  it("puts a Sunday and the following Monday in different weeks", () => {
    // 2026-11-22 is a Sunday, 2026-11-23 a Monday.
    expect(toDelete([key("2026-11-22"), key("2026-11-23"), key("2026-11-24")], [0, 2, 0])).toEqual([key("2026-11-23")]);
  });

  it("handles leap days and year ends in monthly buckets", () => {
    const keys = [key("2024-02-28"), key("2024-02-29"), key("2024-12-31"), key("2025-01-01")];
    expect(toDelete(keys, [0, 0, 3])).toEqual([key("2024-02-28")]);
  });

  it("refuses counts that aren't whole numbers", () => {
    expect(() => execFileSync("sh", [SCRIPT, "x"], { input: "", stdio: "pipe" })).toThrow();
  });
});
