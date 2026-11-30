import { describe, expect, it } from "vitest";
import { addMonths, bucketByDay, cleanChannels, dayIn, instantIn, localValueIn, timeIn, goesOut, isDay, monthGrid, shift, textFor, visibleRange, weekDays, weekStart } from "./content";

describe("calendar dates", () => {
  it("validates days", () => {
    expect(isDay("2026-11-29")).toBe(true);
    expect(isDay("2026-02-30")).toBe(false);
    expect(isDay("29/11/2026")).toBe(false);
  });

  it("starts weeks on Monday", () => {
    expect(weekStart("2026-11-29")).toBe("2026-11-23"); // a Sunday
    expect(weekStart("2026-11-23")).toBe("2026-11-23");
    expect(weekDays("2026-12-02")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
  });

  it("builds whole-week month grids", () => {
    const nov = monthGrid("2026-11-15");
    expect(nov[0]![0]).toBe("2026-10-26");
    expect(nov[nov.length - 1]![6]).toBe("2026-12-06");
    expect(nov.every((r) => r.length === 7)).toBe(true);
    expect(monthGrid("2021-02-01")).toHaveLength(4); // Feb 2021 starts on a Monday
  });

  it("moves by month without overflowing", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(shift("2026-11-29", "week", -1)).toBe("2026-11-22");
    expect(shift("2026-12-15", "month", 1)).toBe("2027-01-15");
    expect(visibleRange("2026-11-29", "week")).toEqual({ from: "2026-11-22", to: "2026-12-01" });
  });
});

describe("content helpers", () => {
  it("cleans channels and knows what goes out", () => {
    expect(cleanChannels(["x", "myspace", "bluesky", "x"])).toEqual(["bluesky", "x"]);
    expect(goesOut("blog", [])).toBe(false);
    expect(goesOut("blog", ["x"])).toBe(true);
    expect(goesOut("social", [])).toBe(true);
  });

  it("uses a channel's own text when it has one", () => {
    expect(textFor("Main", { x: "Short" }, "x")).toBe("Short");
    expect(textFor("Main", { x: "  " }, "x")).toBe("Main");
    expect(textFor("Main", {}, "bluesky")).toBe("Main");
  });
});

describe("calendar time zones", () => {
  it("puts an instant on the viewer's own day", () => {
    // 23:30 UTC on 30 Nov is already 1 Dec in Tokyo and still 30 Nov in New York.
    expect(dayIn("2026-11-30T23:30:00Z", "Asia/Tokyo")).toBe("2026-12-01");
    expect(dayIn("2026-11-30T23:30:00Z", "America/New_York")).toBe("2026-11-30");
    expect(timeIn("2026-11-30T23:30:00Z", "Asia/Tokyo")).toBe("08:30");
    expect(localValueIn("2026-07-01T08:00:00Z", "Europe/London")).toBe("2026-07-01T09:00");
  });

  it("turns a typed day and time into the right instant, across summer time", () => {
    expect(instantIn("2026-11-30", "09:00", "Europe/London")).toBe("2026-11-30T09:00:00.000Z");
    expect(instantIn("2026-07-01", "09:00", "Europe/London")).toBe("2026-07-01T08:00:00.000Z");
    expect(instantIn("2026-03-29", "12:00", "America/New_York")).toBe("2026-03-29T16:00:00.000Z");
    expect(instantIn("not a day", "09:00", "UTC")).toBe("");
  });

  it("buckets items by day in time order", () => {
    const items = [
      { id: "b", scheduledAt: "2026-12-01T10:00:00Z" },
      { id: "a", scheduledAt: "2026-11-30T23:30:00Z" },
    ];
    const byDay = bucketByDay(items, "Asia/Tokyo");
    expect(byDay.get("2026-12-01")?.map((i) => i.id)).toEqual(["a", "b"]);
    expect(bucketByDay(items, "UTC").get("2026-11-30")?.map((i) => i.id)).toEqual(["a"]);
  });
});
