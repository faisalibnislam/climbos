// The Measure stat tiles: the last 28 days against the 28 before, per metric,
// from undimensioned daily facts. Pure, so it's unit tested.

import type { Fact } from "@climbos/metrics";
import { formatChange, preferCommerce, shiftDay } from "@/lib/money";

export type TileDef = { metric: string; label: string; kind: "count" | "money" | "position" };

/** Two groups of three, so each grid divides evenly (The No Orphan Rule). */
export const TILE_GROUPS: { title: string; tiles: TileDef[] }[] = [
  {
    title: "Search",
    tiles: [
      { metric: "search_clicks", label: "Search clicks", kind: "count" },
      { metric: "search_impressions", label: "Times shown in Google", kind: "count" },
      { metric: "search_position", label: "Average place in Google", kind: "position" },
    ],
  },
  {
    title: "Website",
    tiles: [
      { metric: "sessions", label: "Website visits", kind: "count" },
      { metric: "conversions", label: "Conversions", kind: "count" },
      { metric: "revenue", label: "Revenue", kind: "money" },
    ],
  },
];

export const TILE_METRICS = TILE_GROUPS.flatMap((g) => g.tiles.map((t) => t.metric));

export const WINDOW_DAYS = 28;

export type Tile = TileDef & {
  value: number;
  previous: number | null;
  /** "+12%" or "−1.4 places", with its meaning for the business. */
  delta: { label: string; tone: "good" | "bad" | "neutral" } | null;
  /** One value per day of the window, oldest first (0 where nothing was reported). */
  daily: number[];
};

/**
 * Builds the tiles. Revenue that both Google Analytics and a store report is
 * taken from the store only (preferCommerce), so it isn't counted twice.
 * Windows end on the newest day with any number (Google lags two days).
 */
export function measureTiles(facts: Fact[]): { tiles: Tile[]; to: string | null; dropped: string[] } {
  const { facts: kept, dropped } = preferCommerce(facts.filter((f) => (f.dimension ?? "") === "" && TILE_METRICS.includes(f.metric)));
  // metric -> date -> summed value, built once instead of filtering per tile and day.
  const by = new Map<string, Map<string, number>>();
  let to: string | null = null;
  for (const f of kept) {
    if (!Number.isFinite(f.value)) continue;
    const m = by.get(f.metric) ?? new Map<string, number>();
    m.set(f.date, (m.get(f.date) ?? 0) + f.value);
    by.set(f.metric, m);
    if (!to || f.date > to) to = f.date;
  }
  if (!to) return { tiles: [], to: null, dropped };
  const days = (end: string) => Array.from({ length: WINDOW_DAYS }, (_, i) => shiftDay(end, i - (WINDOW_DAYS - 1)));
  const current = days(to);
  const before = days(shiftDay(to, -WINDOW_DAYS));

  const tiles: Tile[] = [];
  for (const def of TILE_GROUPS.flatMap((g) => g.tiles)) {
    const m = by.get(def.metric);
    if (!m) continue;
    const cur = current.map((d) => m.get(d));
    const pre = before.map((d) => m.get(d));
    if (!cur.some((v) => v)) continue;
    const value = aggregate(def, cur);
    const previous = pre.some((v) => v !== undefined) ? aggregate(def, pre) : null;
    tiles.push({ ...def, value, previous, delta: deltaOf(def, value, previous), daily: cur.map((v) => v ?? 0) });
  }
  return { tiles, to, dropped };
}

/** Counts and money add up; the average place is the mean of the days Google reported one. */
function aggregate(def: TileDef, values: (number | undefined)[]): number {
  if (def.kind !== "position") return values.reduce<number>((t, v) => t + (v ?? 0), 0);
  const seen = values.filter((v): v is number => v !== undefined && v > 0);
  return seen.length ? seen.reduce((t, v) => t + v, 0) / seen.length : 0;
}

/** A lower place is better (1 is the top result), so it is good when it goes down. */
export function deltaOf(def: TileDef, value: number, previous: number | null): Tile["delta"] {
  if (previous === null || previous === 0) return null;
  if (def.kind === "position") {
    const moved = value - previous;
    if (Math.abs(moved) < 0.05) return { label: "No change", tone: "neutral" };
    return { label: `${moved > 0 ? "+" : "−"}${Math.abs(moved).toFixed(1)} places`, tone: moved < 0 ? "good" : "bad" };
  }
  const change = (value - previous) / previous;
  if (Math.abs(change) < 0.005) return { label: "No change", tone: "neutral" };
  return { label: formatChange(change), tone: change > 0 ? "good" : "bad" };
}
