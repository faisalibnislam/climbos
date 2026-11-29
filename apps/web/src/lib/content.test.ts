import { describe, expect, it } from "vitest";
import { addMonths, cleanChannels, goesOut, isDay, monthGrid, shift, textFor, visibleRange, weekDays, weekStart } from "./content";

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
