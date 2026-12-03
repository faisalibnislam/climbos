// @vitest-environment jsdom
// The manual run dialog: the estimate (with a progress bar when it takes
// longer than half a second), "Include paid lookups" with the estimate by
// provider and the refusal when it doesn't fit, Owners and Admins only,
// "Force everything" asking again, the run's progress with Cancel, and the
// summary when it's done. The job requests are stubbed.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobProgress } from "@/lib/use-job-request";
import type { EstimateResult, RunResult } from "@/lib/manual-run";

const actions = vi.hoisted(() => ({
  startManualRun: vi.fn(),
  cancelManualRun: vi.fn(async () => ({ ok: "Cancelling…" })),
}));
const jobs = vi.hoisted(() => ({ byId: new Map<string, unknown>() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/app/manual-run-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), useParams: () => ({ slug: "fixture" }) }));
vi.mock("@/lib/use-job-request", () => ({
  useJobRequest: (id: string | null) => (id ? ((jobs.byId.get(id) as JobProgress) ?? { state: "waiting", status: "queued", retrying: false, progress: null }) : { state: "idle" }),
}));

import { ManualRunDialog } from "./manual-run-dialog";

const estimate = (over: Partial<EstimateResult["estimate"]> = {}): JobProgress => ({
  state: "done",
  result: {
    dry_run: true,
    kind: "enrich",
    include_paid_allowed: true,
    message: "1 of 1 to enrich, 2 parts still fresh.",
    preview: ["Website read 2 days ago, skipped", "Email verified 4 days ago, skipped"],
    estimate: {
      targets: 1,
      toRun: 1,
      fresh: 2,
      notSetUp: [],
      fits: true,
      refusal: null,
      rows: [
        { provider: "hunter", label: "Hunter", unit: "credits", calls: 2, amount: 2, remaining: 40, cap: 50, source: "team", fits: true },
        { provider: "web_search", label: "Web search (Serper or DataForSEO)", unit: "searches", calls: 8, amount: 8, remaining: 120, cap: 300, source: "workspace", fits: true },
      ],
      ...over,
    },
  } satisfies EstimateResult,
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  jobs.byId.clear();
  actions.startManualRun.mockReset();
  actions.cancelManualRun.mockClear();
  let n = 0;
  actions.startManualRun.mockImplementation(async (input: { dryRun: boolean }) => ({ requestId: `${input.dryRun ? "est" : "run"}-${++n}` }));
});
afterEach(cleanup);

const open = (p: Partial<Parameters<typeof ManualRunDialog>[0]> = {}) =>
  render(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={{ company_ids: ["c1"] }} what="Fixture Smile" count={1} canPay {...p} />);

describe("ManualRunDialog", () => {
  it("asks for an estimate when it opens, and shows a progress bar if that takes longer than half a second", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(actions.startManualRun).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true, includePaid: false, force: false, target: { company_ids: ["c1"] } }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByRole("progressbar", { name: "Working out what's fresh" })).toBeTruthy();
    vi.useRealTimers();
  });

  it("shows what's fresh, and the paid estimate by provider against what's left once ticked", async () => {
    const user = userEvent.setup();
    const r = open();
    await waitFor(() => expect(actions.startManualRun).toHaveBeenCalled());
    jobs.byId.set("est-1", estimate());
    r.rerender(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={{ company_ids: ["c1"] }} what="Fixture Smile" count={1} canPay />);
    expect(await screen.findByText("Email verified 4 days ago, skipped")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /Include paid lookups/ }));
    // A small run stays quiet: one line, the table behind Details, no extra tick.
    expect(screen.getByText("Up to 2 Hunter credits and 8 web searches, well within what's left this month.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /I've checked the cost/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Details" }));
    const table = screen.getByRole("table");
    expect(table.textContent).toContain("Hunter");
    expect(table.textContent).toContain("2 credits");
    expect(table.textContent).toContain("40 (team budget)");
    expect(table.textContent).toContain("120 (this workspace)");
    expect((screen.getByRole("button", { name: "Enrich 1" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("refuses to start with paid lookups when the estimate doesn't fit", async () => {
    const user = userEvent.setup();
    jobs.byId.set("est-1", estimate({ fits: false, refusal: "This would need up to 2 Hunter credits with 0 left this month." }));
    open();
    await user.click(await screen.findByRole("checkbox", { name: /Include paid lookups/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/0 left this month/);
    expect((screen.getByRole("button", { name: "Enrich 1" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a large run that uses a real share of the budget shows the table and needs a look at the cost first", async () => {
    const user = userEvent.setup();
    jobs.byId.set(
      "est-1",
      estimate({ targets: 120, toRun: 120, rows: [{ provider: "hunter", label: "Hunter", unit: "credits", calls: 120, amount: 120, remaining: 300, cap: 500, source: "team", fits: true }] }),
    );
    open({ target: { query: "q=dentist" }, what: "all 120 matching", count: 120 });
    await user.click(await screen.findByRole("checkbox", { name: /Include paid lookups/ }));
    expect(screen.getByRole("table").textContent).toContain("120 credits");
    const go = screen.getByRole("button", { name: "Enrich 120" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: /I've checked the cost/ }));
    expect(go.disabled).toBe(false);
  });

  it("only an Owner or Admin can tick paid lookups", async () => {
    jobs.byId.set("est-1", estimate());
    open({ canPay: false });
    const box = await screen.findByRole("checkbox", { name: /Include paid lookups/ });
    expect(box.getAttribute("aria-disabled") === "true" || (box as HTMLButtonElement).disabled || box.hasAttribute("data-disabled")).toBe(true);
    expect(screen.getByText("Only an Owner or Admin can include paid lookups.")).toBeTruthy();
  });

  it("asks again with Force everything", async () => {
    const user = userEvent.setup();
    jobs.byId.set("est-1", estimate());
    open();
    await user.click(await screen.findByRole("checkbox", { name: /Force everything/ }));
    await waitFor(() => expect(actions.startManualRun).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true, force: true })));
  });

  it("runs with the options chosen, follows progress with Cancel, and shows the summary when done", async () => {
    const user = userEvent.setup();
    jobs.byId.set("est-1", estimate());
    const r = open();
    await user.click(await screen.findByRole("checkbox", { name: /Include paid lookups/ }));
    await user.click(screen.getByRole("button", { name: "Enrich 1" }));
    expect(actions.startManualRun).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: false, includePaid: true, force: false }));
    jobs.byId.set("run-2", { state: "waiting", status: "running", retrying: false, progress: { stage: "Enriching", detail: "Fixture Smile: verify emails · the website is the slow part", percent: 40 }, startedAt: Date.now() });
    r.rerender(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={{ company_ids: ["c1"] }} what="Fixture Smile" count={1} canPay />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByText(/the website is the slow part/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel run" }));
    expect(actions.cancelManualRun).toHaveBeenCalledWith("run-2");

    const result: RunResult = {
      kind: "enrich",
      message: "Enrichment done: 1 updated. Paid: 2 Hunter credits.",
      totals: { targets: 1, updated: 1, unchanged: 0, allFresh: 0, failed: 0, freshParts: 1, paidOffParts: 0, paid: { hunter: 2 }, newSignals: 0 },
      paid_used: { hunter: 2 },
      include_paid: true,
      items: [
        {
          ref: "company:c1",
          label: "Fixture Smile",
          paid: { hunter: 2 },
          outcomes: [
            { part: "website", status: "fresh", text: "Website read 2 days ago, skipped" },
            { part: "email_find", status: "updated", text: "Found 1 of 2 missing emails" },
            { part: "firmographics", status: "failed", text: "Company profile failed: timed out" },
          ],
        },
      ],
    };
    jobs.byId.set("run-2", { state: "done", result });
    r.rerender(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={{ company_ids: ["c1"] }} what="Fixture Smile" count={1} canPay />);
    expect(screen.getByRole("status").textContent).toBe("Enrichment done: 1 updated. Paid: 2 Hunter credits.");
    expect(screen.getByText("Found 1 of 2 missing emails")).toBeTruthy();
    expect(screen.getByText("Company profile failed: timed out").closest("li")!.className).toContain("text-red");
    expect(refresh).toHaveBeenCalled();
  });

  it("runs again on only the records that didn't finish, after a fresh estimate", async () => {
    const user = userEvent.setup();
    jobs.byId.set("est-1", estimate({ targets: 3, toRun: 3 }));
    const target = { company_ids: ["c1", "c2", "c3"] };
    const r = open({ target, what: "3 companies", count: 3 });
    await user.click(await screen.findByRole("button", { name: "Enrich 3" }));
    const item = (ref: string, status: "updated" | "failed" | "capped") => ({ ref, label: ref, paid: {}, outcomes: [{ part: "website" as const, status, text: `${ref} ${status}` }] });
    const result: RunResult = {
      kind: "enrich",
      message: "Enrichment done: 1 updated, 2 failed.",
      totals: { targets: 3, updated: 1, unchanged: 0, allFresh: 0, failed: 2, freshParts: 0, paidOffParts: 0, paid: {}, newSignals: 0 },
      paid_used: {},
      include_paid: false,
      items: [item("company:c1", "updated"), item("company:c2", "failed"), item("company:c3", "capped")],
    };
    jobs.byId.set("run-2", { state: "done", result });
    r.rerender(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={target} what="3 companies" count={3} canPay />);
    await user.click(screen.getByRole("button", { name: "Run again on the 2 that didn't finish" }));
    // A new estimate on just those two; the one that worked isn't run again.
    await waitFor(() => expect(actions.startManualRun).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true, target: { company_ids: ["c2", "c3"] } })));
    expect(screen.getByRole("dialog").textContent).toContain("Enrich: the 2 that didn't finish");
  });

  it("Directory people: says the record is updated for the whole team, not added to leads", async () => {
    jobs.byId.set("est-1", estimate());
    open({ target: { person_ids: [7] }, what: "Fixture Person" });
    expect(await screen.findByText(/Updates the Directory record for the whole team/)).toBeTruthy();
  });

  it("bulk runs go to the background", async () => {
    const user = userEvent.setup();
    jobs.byId.set("est-1", estimate({ targets: 40, toRun: 40 }));
    const r = open({ target: { query: "q=dentist" }, what: "all 40 matching", count: 40 });
    await user.click(await screen.findByRole("button", { name: "Enrich 40" }));
    r.rerender(<ManualRunDialog open onOpenChange={() => {}} slug="fixture" kind="enrich" target={{ query: "q=dentist" }} what="all 40 matching" count={40} canPay />);
    expect(screen.getByText(/runs in the background/)).toBeTruthy();
  });
});
