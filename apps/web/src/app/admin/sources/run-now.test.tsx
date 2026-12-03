// @vitest-environment jsdom
// Admin › Data sources "Run now": starts a run and shows its progress bar with what is happening and
// why it is slow, refuses with a reason (switched off, no key, Members), says when another source on
// the same task is running, and shows how the last run ended. Fixture runs only.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceRun } from "@/lib/data-sources";

const actions = vi.hoisted(() => ({
  runSourceNow: vi.fn(async (_source: string): Promise<{ run?: SourceRun; error?: string }> => ({ error: "unset" })),
  sourceRuns: vi.fn(async (): Promise<SourceRun[]> => []),
}));
vi.mock("@/app/admin-actions", () => actions);
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import { RunNow, SourceRunsProvider } from "./run-now";

afterEach(() => {
  cleanup();
  actions.runSourceNow.mockReset();
  actions.sourceRuns.mockReset();
  refresh.mockReset();
});

const run = (o: Partial<SourceRun> = {}): SourceRun => ({
  id: "00000000-0000-4000-8000-000000000001",
  task: "tender_watch",
  source: "ted",
  status: "running",
  stage: "Reading TED",
  detail: "TED is asked once a second for each of your offer phrases",
  percent: 25,
  error: null,
  created_at: new Date(Date.now() - 20_000).toISOString(),
  started_at: new Date(Date.now() - 15_000).toISOString(),
  finished_at: null,
  updated_at: new Date().toISOString(),
  ...o,
});

const page = (runs: SourceRun[], props: Partial<Parameters<typeof RunNow>[0]> = {}) =>
  render(
    <SourceRunsProvider initial={runs}>
      <RunNow sourceId="ted" name="TED tenders" blocked={null} canChange {...props} />
      <RunNow sourceId="find_a_tender" name="Find a Tender" blocked={null} canChange />
    </SourceRunsProvider>,
  );

describe("Run now", () => {
  it("starts a run, then shows the bar, the stage and what is slow, and refreshes the page when it ends", async () => {
    actions.runSourceNow.mockResolvedValueOnce({ run: run({ status: "queued", stage: null, detail: null, percent: null, started_at: null }) });
    actions.sourceRuns.mockResolvedValueOnce([run()]).mockResolvedValue([run({ status: "done", stage: "Matching TED notices to your offers", detail: "12 notices read", percent: 100, finished_at: new Date().toISOString() })]);
    page([]);
    const [ted] = screen.getAllByRole("button", { name: /^Run now/ });
    fireEvent.click(ted!);
    await waitFor(() => expect(actions.runSourceNow).toHaveBeenCalledWith("ted"));
    // Queued: the bar and why it waits.
    expect(await screen.findByRole("progressbar", { name: "Running TED tenders" })).toBeTruthy();
    expect(await screen.findByText(/Waiting for the tender queue/, undefined, { timeout: 4_000 })).toBeTruthy();
    // The other tender source shares the task: it can't start and says why.
    expect(screen.getAllByRole("button", { name: /^Run now/ })[1]!.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/TED tenders is running/)).toBeTruthy();
    // The poller brings the stage and the slow part.
    await waitFor(() => expect(screen.getAllByText(/Reading TED/).length).toBe(2), { timeout: 4_000 });
    expect(screen.getByText(/once a second for each of your offer phrases/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Finished/)).toBeTruthy(), { timeout: 5_000 });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole("progressbar")).toBeNull();
  }, 15_000);

  it("refuses with the database's reason, or the page's", async () => {
    actions.runSourceNow.mockResolvedValueOnce({ error: "A run is already going (waiting to start). Try again when it finishes." });
    page([]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Run now/ })[0]!);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "A run is already going (waiting to start). Try again when it finishes.");
    cleanup();
    page([], { blocked: "Switched off. Turn it on to run it." });
    expect(screen.getAllByRole("button", { name: /^Run now/ })[0]!.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Switched off. Turn it on to run it.")).toBeTruthy();
    cleanup();
    page([], { canChange: false });
    expect(screen.getByText("Only the Owner and Admins can run sources.")).toBeTruthy();
  });

  it("shows how the last run ended", () => {
    act(() => void page([run({ status: "failed", error: "TED didn't answer.", finished_at: new Date().toISOString() })]));
    expect(screen.getByText(/Last run failed .*: TED didn't answer\./)).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("enrichment-only sources get no control", () => {
    const { container } = render(
      <SourceRunsProvider initial={[]}>
        <RunNow sourceId="hunter" name="Hunter" blocked={null} canChange />
      </SourceRunsProvider>,
    );
    expect(container.textContent).toBe("");
  });
});
