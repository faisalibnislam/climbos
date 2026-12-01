// @vitest-environment jsdom
// Leads › Scoring › Opportunity scoring: Members see it read-only; for the Owner
// and Admins the running total shows, and weights that don't add up to 100
// aren't sent. Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ saveIntelligenceSettings: vi.fn(async () => ({ ok: "Saved" })) }));
vi.mock("@/app/intel-actions", () => actions);

import { ScoringSettingsForm, scoringProblem, type ScoringValues } from "./scoring-settings-form";

const FIXTURE_VALUES: ScoringValues = {
  weights: { fit: 30, intent: 30, signal: 25, timing: 15 },
  profiles: { default: [100, 85, 65, 40, 20, 5] },
  bands: { very_high: 80, high: 60, medium: 40, low: 20 },
  opportunityAi: true,
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  actions.saveIntelligenceSettings.mockClear();
});

describe("ScoringSettingsForm", () => {
  it("is read-only for Members, with a one-line note", () => {
    render(<ScoringSettingsForm slug="fixture-ws" values={FIXTURE_VALUES} canAdmin={false} />);
    expect(screen.getByText("Only the Owner and Admins can change scoring.")).toBeTruthy();
    expect((screen.getByLabelText("Fit weight") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText("Add a profile for one kind of signal")).toBeNull();
  });

  it("shows the running total and doesn't send weights that don't add up to 100", async () => {
    render(<ScoringSettingsForm slug="fixture-ws" values={FIXTURE_VALUES} canAdmin />);
    expect(screen.getByTestId("weight-total").textContent).toBe("Total 100 of 100");
    const fit = screen.getByLabelText("Fit weight") as HTMLInputElement;
    fireEvent.change(fit, { target: { value: "40" } });
    fireEvent.blur(fit);
    await waitFor(() => expect(screen.getByTestId("weight-total").textContent).toBe("Total 110 of 100"));
    await new Promise((r) => setTimeout(r, 1200));
    expect(actions.saveIntelligenceSettings).not.toHaveBeenCalled();
  });

  it("explains what's wrong", () => {
    expect(scoringProblem(FIXTURE_VALUES)).toBeNull();
    expect(scoringProblem({ ...FIXTURE_VALUES, weights: { fit: 50, intent: 30, signal: 25, timing: 15 } })).toMatch(/add up to 120/);
    expect(scoringProblem({ ...FIXTURE_VALUES, profiles: { default: [100, 90, 95, 40, 20, 5] } })).toMatch(/never rise/);
    expect(scoringProblem({ ...FIXTURE_VALUES, bands: { very_high: 50, high: 60, medium: 40, low: 20 } })).toMatch(/Bands/);
  });
});
