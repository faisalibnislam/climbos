// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkBar, BulkConfirm, PossibleDuplicates, type Candidate, type Preview } from "./duplicates";

// Admin › Directory › Possible duplicates (Mac app only): the tick boxes, quick selections, the sticky
// action bar and climbOS's own confirmation, against fixtures for the engine's calls.

const SAME = "Same name at the same company";
const NICK = "Same surname at the same company, first names a nickname apart";
const person = (name: string, email: string) => ({ full_name: name, title: null, company_name: "Fuzz", company_domain: "fuzz.com", city: "Austin", state: null, country: "US", email, phone: null });
const cand = (i: number, pct: number, reasons = [SAME]): Candidate => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  record_type: "person",
  score: pct / 100,
  pct,
  reasons,
  a: person(`Jo Ray ${i}`, `jo${i}@fuzz.com`),
  b: person(`Jo Ray ${i}`, `jray${i}@fuzz.com`),
});
const PAGE_ONE = Array.from({ length: 50 }, (_, i) => cand(i + 1, i < 10 ? 92 : 90));
const list = { total: 755, matching: 755, pcts: [{ pct: 92, n: 10 }, { pct: 90, n: 700 }, { pct: 85, n: 45 }], reasons: [{ reason: SAME, n: 754 }, { reason: NICK, n: 1 }], candidates: PAGE_ONE };
const preview = (count: number, inline: boolean): Preview => ({ count, people: count, companies: 0, records: count * 2, groups: count, inline, examples: PAGE_ONE.slice(0, 3) });

const calls: { name: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, (args: Record<string, unknown>) => unknown> = {};

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/directory", useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./local-file", () => ({
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const f = answers[name];
    if (!f) throw new Error(`no fixture for ${name}`);
    return f(args);
  },
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  calls.length = 0;
  answers = {
    climbos_directory_candidates: () => list,
    climbos_directory_merge_log: () => ({ total: 0, days: 30, entries: [] }),
    climbos_directory_merge_checks: () => ({ open: 0, kept: 0, undone: 0, entries: [] }),
    climbos_directory_jobs: () => [{ id: "j1", status: "running", progress: { stage: "Recording decisions", detail: "500 of 755 pairs", percent: 20 }, error: null, started_at: new Date().toISOString() }],
    climbos_directory_bulk_decide: (a) => (a.dry_run ? preview(a.ids ? (a.ids as string[]).length : 755, !!a.ids) : a.ids ? { mode: "inline", result: {}, summary: "2 of 2 pairs merged" } : { mode: "job", job_id: "j1", count: 755 }),
  };
});
afterEach(cleanup);

describe("the action bar", () => {
  it("shows the count and its three actions", async () => {
    const merge = vi.fn();
    const separate = vi.fn();
    const clear = vi.fn();
    render(<BulkBar count={1234} onMerge={merge} onSeparate={separate} onClear={clear} />);
    const bar = screen.getByRole("region", { name: "Selected pairs" });
    expect(bar.textContent).toContain("1,234 selected");
    expect(bar.className).toContain("sticky");
    await userEvent.click(within(bar).getByRole("button", { name: "Merge" }));
    await userEvent.click(within(bar).getByRole("button", { name: "Not the same" }));
    await userEvent.click(within(bar).getByRole("button", { name: "Clear" }));
    expect([merge.mock.calls.length, separate.mock.calls.length, clear.mock.calls.length]).toEqual([1, 1, 1]);
  });
});

describe("the confirmation", () => {
  it("shows the count, examples, what merging does and that it can be undone for 30 days", async () => {
    const ok = vi.fn();
    render(<BulkConfirm open decision="merge" preview={preview(755, false)} onConfirm={ok} onCancel={() => {}} />);
    const d = await screen.findByRole("alertdialog");
    expect(within(d).getByText("Merge 755 pairs?")).toBeTruthy();
    expect(d.textContent).toContain("1,510 records become 755");
    expect(within(d).getByRole("list", { name: "Examples" }).textContent).toContain("jo1@fuzz.com");
    expect(d.textContent).toContain("and 752 pairs more");
    expect(d.textContent).toContain("smaller id");
    expect(d.textContent).toContain("a verified value wins, then the more trusted source, then the newer one");
    expect(d.textContent).toContain("You can undo this for 30 days in the merge log.");
    expect(d.textContent).toContain("runs in the background with a progress bar");
    await userEvent.click(within(d).getByRole("button", { name: "Merge 755 pairs" }));
    expect(ok).toHaveBeenCalledOnce();
  });

  it("asks for the count to be typed before merging a large 'all matching' selection", async () => {
    const ok = vi.fn();
    render(<BulkConfirm open decision="merge" preview={preview(755, false)} allMatching onConfirm={ok} onCancel={() => {}} />);
    const d = await screen.findByRole("alertdialog");
    const go = within(d).getByRole("button", { name: "Merge 755 pairs" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await userEvent.type(within(d).getByLabelText("Type 755 to confirm"), "75");
    expect(go.disabled).toBe(true);
    await userEvent.type(within(d).getByLabelText("Type 755 to confirm"), "5");
    expect(go.disabled).toBe(false);
    await userEvent.click(go);
    expect(ok).toHaveBeenCalledOnce();
  });

  it("shows a bar while it counts, and says when nothing is left to decide", async () => {
    const { rerender } = render(<BulkConfirm open decision="separate" preview={null} onConfirm={() => {}} onCancel={() => {}} />);
    const d = await screen.findByRole("alertdialog");
    expect(within(d).getByRole("progressbar")).toBeTruthy();
    expect((within(d).getByRole("button", { name: "Not the same" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<BulkConfirm open decision="separate" preview={{ ...preview(0, true), examples: [] }} onConfirm={() => {}} onCancel={() => {}} />);
    expect(d.textContent).toContain("None of the selected pairs is still waiting for a decision.");
  });
});

describe("Possible duplicates", () => {
  it("ticks pairs, merges them inline after confirming, and never uses the browser's own dialogs", async () => {
    const native = vi.spyOn(window, "confirm");
    render(<PossibleDuplicates />);
    await screen.findByText("Possible duplicates (755)");
    expect(screen.queryByRole("region", { name: "Selected pairs" })).toBeNull();
    const boxes = screen.getAllByRole("checkbox", { name: /^Select Jo Ray/ });
    expect(boxes).toHaveLength(50);
    await userEvent.click(boxes[0]!);
    await userEvent.click(boxes[1]!);
    const bar = screen.getByRole("region", { name: "Selected pairs" });
    expect(bar.textContent).toContain("2 selected");
    await userEvent.click(within(bar).getByRole("button", { name: "Merge" }));
    const d = await screen.findByRole("alertdialog");
    await userEvent.click(await within(d).findByRole("button", { name: "Merge 2 pairs" }));
    await screen.findByText("2 of 2 pairs merged. You can undo this for 30 days in the merge log.");
    const run = calls.filter((c) => c.name === "climbos_directory_bulk_decide");
    expect(run.map((c) => c.args)).toEqual([
      { decision: "merge", dry_run: true, ids: [PAGE_ONE[0]!.id, PAGE_ONE[1]!.id] },
      { decision: "merge", ids: [PAGE_ONE[0]!.id, PAGE_ONE[1]!.id] },
    ]);
    // The list reloads and the selection clears.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected pairs" })).toBeNull());
    expect(native).not.toHaveBeenCalled();
  });

  it("selects every pair across pages and starts a job for a big batch", async () => {
    render(<PossibleDuplicates />);
    await screen.findByText("Possible duplicates (755)");
    await userEvent.click(screen.getByRole("button", { name: "Select all 755 pairs" }));
    const bar = screen.getByRole("region", { name: "Selected pairs" });
    expect(bar.textContent).toContain("755 selected");
    // The page box is ticked, and unticking one row leaves 754.
    expect(screen.getByRole("checkbox", { name: "Select all on this page" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getAllByRole("checkbox", { name: /^Select Jo Ray/ })[3]!);
    expect(bar.textContent).toContain("754 selected");
    await userEvent.click(within(bar).getByRole("button", { name: "Merge" }));
    const d = await screen.findByRole("alertdialog");
    // A large "all matching" merge asks for the count to be typed first.
    await userEvent.type(await within(d).findByLabelText("Type 755 to confirm"), "755");
    await userEvent.click(await within(d).findByRole("button", { name: "Merge 755 pairs" }));
    const last = calls.filter((c) => c.name === "climbos_directory_bulk_decide").at(-1)!;
    expect(last.args).toEqual({ decision: "merge", filter: { record_type: null, min_pct: null, max_pct: null, reasons: null }, except: [PAGE_ONE[3]!.id], include: [] });
    // The job's bar takes the action bar's place.
    expect(await screen.findByText("Merging 755 pairs")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Selected pairs" })).toBeNull();
  });

  it("selects all pairs at or above a threshold, with its count, and pages through the list", async () => {
    render(<PossibleDuplicates />);
    await screen.findByText("Possible duplicates (755)");
    await userEvent.click(screen.getByRole("button", { name: "Select all 90% alike or more (710)" }));
    expect(screen.getByRole("region", { name: "Selected pairs" }).textContent).toContain("710 selected");
    expect(screen.getByText("1–50 of 755")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(calls.filter((c) => c.name === "climbos_directory_candidates").at(-1)!.args).toMatchObject({ lim: 50, offset: 50 }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Selected pairs" })).toBeNull();
  });
});
