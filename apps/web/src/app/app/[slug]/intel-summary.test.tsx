// @vitest-environment jsdom
// Overview's Intelligence card (intel-summary.tsx) with named fixtures: empty
// workspaces get no card, real counts and the top opportunity show, and the
// chart is drawn only from the weeks given.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/app/actions", () => ({ decideApproval: async () => undefined, remindApprovers: async () => undefined }));

import { IntelSummaryCard, lastWeeks, weeklySeries, type IntelOverview } from "./intel-summary";

afterEach(cleanup);

const NOW = new Date("2026-12-02T12:00:00Z");
const EMPTY_FIXTURE: IntelOverview = { signals_week: 0, signals_total: 0, scored: 0, open_opportunities: 0, new_opportunities: 0, weeks: [], bands: {}, statuses: {}, top: [] };
const FIXTURE: IntelOverview = {
  signals_week: 3,
  signals_total: 17,
  scored: 9,
  open_opportunities: 4,
  new_opportunities: 2,
  weeks: [
    { week: "2026-11-30", category: "hiring", n: 2 },
    { week: "2026-11-30", category: "funding", n: 1 },
    { week: "2026-11-16", category: "hiring", n: 5 },
    // Outside the last 12 weeks: never drawn.
    { week: "2025-01-06", category: "news", n: 40 },
  ],
  bands: { high: 3, low: 6 },
  statuses: { new: 2, saved: 2 },
  top: [{ id: "fixture-opp-1", company_id: "fixture-co-1", company_name: "Fixture Factory Ltd", problem: "Replacing a legacy system", score: 72, status: "new" }],
};

describe("Intelligence card", () => {
  it("renders nothing when there are no signals and no opportunities", () => {
    const { container } = render(<IntelSummaryCard slug="fixture-ws" data={EMPTY_FIXTURE} now={NOW} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the counts, the bands and the top opportunity with its link", () => {
    render(<IntelSummaryCard slug="fixture-ws" data={FIXTURE} now={NOW} />);
    expect(screen.getByText("Intelligence")).toBeTruthy();
    expect(screen.getByText("Open opportunities").previousSibling?.textContent).toBe("4");
    expect(screen.getByText("Signals this week").previousSibling?.textContent).toBe("3");
    expect(screen.getByText("Companies scored").previousSibling?.textContent).toBe("9");
    const top = screen.getByText("Fixture Factory Ltd").closest("a");
    expect(top?.getAttribute("href")).toBe("/app/fixture-ws/leads/opportunities/fixture-opp-1");
    expect(screen.getByRole("img", { name: "High 3, Low 6" })).toBeTruthy();
  });

  it("draws the chart only from the weeks given, with empty weeks at 0", () => {
    const periods = lastWeeks(NOW);
    expect(periods).toHaveLength(12);
    expect(periods.at(-1)).toBe("2026-11-30");
    const series = weeklySeries(FIXTURE.weeks, periods);
    expect(series.map((s) => s.name)).toEqual(["Hiring", "Funding"]);
    expect(series[0]!.values.reduce((a, b) => a + b, 0)).toBe(7);
    expect(series[0]!.values.at(-1)).toBe(2);
    expect(series[0]!.values.filter((v) => v === 0)).toHaveLength(10);
    expect(series.some((s) => s.name === "News")).toBe(false);
  });
});
