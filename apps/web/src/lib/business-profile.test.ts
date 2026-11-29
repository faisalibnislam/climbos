import { describe, expect, it } from "vitest";
import { COMMON_TIME_ZONES, normaliseColor, timeZoneOptions } from "./business-profile";

describe("normaliseColor", () => {
  it("accepts hex colours with or without # and short forms", () => {
    expect(normaliseColor("#AABBCC")).toBe("#aabbcc");
    expect(normaliseColor("abc")).toBe("#aabbcc");
  });
  it("rejects anything else", () => {
    expect(normaliseColor("red")).toBeNull();
    expect(normaliseColor("#12345")).toBeNull();
    expect(normaliseColor("")).toBeNull();
  });
});

describe("timeZoneOptions", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  it("labels zones by city and offset", () => {
    const opts = timeZoneOptions(["America/New_York", "Europe/London", "America/Argentina/Buenos_Aires", "Asia/Kolkata"], winter);
    const by = Object.fromEntries(opts.map((o) => [o.value, o]));
    expect(by["Europe/London"]!.label).toBe("London (GMT+0)");
    expect(by["America/New_York"]!.label).toBe("New York (GMT-5)");
    expect(by["America/Argentina/Buenos_Aires"]!.label).toBe("Buenos Aires, Argentina (GMT-3)");
    expect(by["Asia/Kolkata"]!.minutes).toBe(330);
  });
  it("puts common zones first, then groups the rest by region", () => {
    const opts = timeZoneOptions(["Asia/Tokyo", "Africa/Cairo", "America/New_York", "Europe/London"], winter);
    expect(opts.map((o) => o.value)).toEqual(["Europe/London", "America/New_York", "Africa/Cairo", "Asia/Tokyo"]);
    expect(COMMON_TIME_ZONES[0]).toBe("Europe/London");
  });
});
