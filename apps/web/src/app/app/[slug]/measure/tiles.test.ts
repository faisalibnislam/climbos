import { describe, expect, it } from "vitest";
import type { Fact } from "@climbos/metrics";
import { shiftDay } from "@/lib/money";
import { deltaOf, measureTiles, WINDOW_DAYS } from "./tiles";

const TO = "2026-11-28";
const fact = (daysAgo: number, metric: string, value: number, source = "google", dimension = ""): Fact => ({ date: shiftDay(TO, -daysAgo), metric, dimension, value, source });
const tile = (facts: Fact[], metric: string) => measureTiles(facts).tiles.find((t) => t.metric === metric);

describe("measureTiles", () => {
  it("counts revenue once when Analytics and the store both report it", () => {
    const facts = [
      ...Array.from({ length: WINDOW_DAYS }, (_, d) => fact(d, "revenue", 100, "google")),
      ...Array.from({ length: WINDOW_DAYS }, (_, d) => fact(d, "revenue", 120, "shopify")),
    ];
    const r = measureTiles(facts);
    expect(r.tiles.find((t) => t.metric === "revenue")!.value).toBe(120 * WINDOW_DAYS);
    expect(r.dropped).toEqual(["revenue from google"]);
  });

  it("keeps Analytics revenue when no store reports it", () => {
    expect(tile([fact(0, "revenue", 50), fact(1, "revenue", 25)], "revenue")!.value).toBe(75);
  });

  it("uses every row it is given (more than 1,000), newest days included", () => {
    // 56 days x 6 metrics x 3 sources ≈ 1,000 rows, plus a dimensioned copy that must be ignored.
    const facts: Fact[] = [];
    for (let d = 0; d < 56; d++)
      for (const m of ["search_clicks", "search_impressions", "sessions", "conversions"])
        for (const s of ["google", "google_ads", "meta"]) {
          facts.push(fact(d, m, 1, s));
          facts.push(fact(d, m, 99, s, "page:/"));
        }
    expect(facts.length).toBeGreaterThan(1000);
    const r = measureTiles(facts);
    expect(r.to).toBe(TO);
    const clicks = r.tiles.find((t) => t.metric === "search_clicks")!;
    expect(clicks.value).toBe(3 * WINDOW_DAYS);
    expect(clicks.previous).toBe(3 * WINDOW_DAYS);
    expect(clicks.daily).toHaveLength(WINDOW_DAYS);
    expect(clicks.daily.at(-1)).toBe(3);
  });

  it("ends both windows on the newest day with a number", () => {
    const r = measureTiles([fact(0, "sessions", 10), fact(WINDOW_DAYS, "sessions", 5)]);
    expect(r.to).toBe(TO);
    const s = r.tiles[0]!;
    expect(s).toMatchObject({ value: 10, previous: 5, delta: { label: "+100%", tone: "good" } });
  });

  it("averages the place over the days Google reported one", () => {
    const t = tile([fact(0, "search_position", 4), fact(1, "search_position", 6), fact(WINDOW_DAYS, "search_position", 8)], "search_position")!;
    expect(t.value).toBe(5);
    expect(t.delta).toEqual({ label: "−3.0 places", tone: "good" });
  });

  it("leaves out metrics with nothing in the window", () => {
    const r = measureTiles([fact(0, "sessions", 10), fact(0, "conversions", 0)]);
    expect(r.tiles.map((t) => t.metric)).toEqual(["sessions"]);
    expect(measureTiles([]).tiles).toEqual([]);
  });
});

describe("deltaOf", () => {
  const count = { metric: "sessions", label: "Visits", kind: "count" } as const;
  const place = { metric: "search_position", label: "Place", kind: "position" } as const;
  it("colours by meaning: fewer visits is bad, a lower place is good", () => {
    expect(deltaOf(count, 80, 100)).toEqual({ label: "−20%", tone: "bad" });
    expect(deltaOf(place, 12, 9)).toEqual({ label: "+3.0 places", tone: "bad" });
    expect(deltaOf(place, 9, 12)).toEqual({ label: "−3.0 places", tone: "good" });
  });

  it("has no delta without a previous number, and says when nothing moved", () => {
    expect(deltaOf(count, 10, null)).toBeNull();
    expect(deltaOf(count, 10, 0)).toBeNull();
    expect(deltaOf(count, 100, 100)).toEqual({ label: "No change", tone: "neutral" });
  });
});
