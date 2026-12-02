// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectoryMergeLog, type DirectoryLogEntry } from "./merge-log";

// Admin › Directory › Merge log (Mac app only): entries, Undo with climbOS's own dialog saying what comes back,
// inline and as a job with its bar, against fixtures for the engine's calls.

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

const now = new Date();
const later = new Date(now.getTime() + 20 * 86_400_000).toISOString();
const side = (key: string, name: string | null) => ({ key, name });
const single: DirectoryLogEntry = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "single",
  record_type: "person",
  made_at: now.toISOString(),
  made_by: { id: "u1", name: "Olive Owner" },
  pairs: 1,
  records: 2,
  undone_pairs: 0,
  undone_at: null,
  undone_by: null,
  undo_until: later,
  can_undo: true,
  examples: [{ record_type: "person", a: side("e:jo.ray@chain.com", "Jo Ray"), b: side("e:jray@chain.com", "Jo Ray") }],
};
const bulk: DirectoryLogEntry = { ...single, id: "22222222-2222-4222-8222-222222222222", kind: "bulk", pairs: 755, records: 1510 };
const old: DirectoryLogEntry = { ...single, id: "33333333-3333-4333-8333-333333333333", can_undo: false, undo_until: new Date(now.getTime() - 86_400_000).toISOString() };
const undone: DirectoryLogEntry = { ...single, id: "44444444-4444-4444-8444-444444444444", can_undo: false, undone_pairs: 1, undone_at: now.toISOString(), undone_by: { id: "u2", name: "Ada Admin" } };

beforeEach(() => {
  calls.length = 0;
  answers = {
    climbos_directory_merge_log: () => ({ total: 4, days: 30, entries: [single, bulk, old, undone] }),
    climbos_directory_jobs: () => [{ id: "j9", status: "running", progress: { stage: "Splitting records", detail: "Splitting 755 merges", percent: 40 }, error: null, started_at: now.toISOString() }],
    climbos_directory_unmerge: (a) =>
      a.dry_run
        ? { entry: a.entry, count: a.entry === bulk.id ? 755 : 1, people: a.entry === bulk.id ? 755 : 1, companies: 0, records: a.entry === bulk.id ? 1510 : 2, groups: a.entry === bulk.id ? 755 : 1, inline: a.entry !== bulk.id, examples: single.examples }
        : a.entry === bulk.id
          ? { mode: "job", job_id: "j9", count: 755 }
          : { mode: "inline", summary: "1 merge undone, 1 record back, 1 pair back in Possible duplicates" },
  };
});
afterEach(cleanup);

describe("the Directory merge log", () => {
  it("lists merges with who, when and whether Undo is still there", async () => {
    render(<DirectoryMergeLog />);
    await screen.findByText("Merge log (4)");
    expect(screen.getAllByText("Jo Ray (jray@chain.com) into Jo Ray (jo.ray@chain.com)").length).toBeGreaterThan(0);
    expect(screen.getByText("755 pairs merged in bulk: 1,510 records")).toBeTruthy();
    expect(screen.getAllByText(/Olive Owner/).length).toBe(4);
    expect(screen.getByText(/Undo ended/)).toBeTruthy();
    expect(screen.getByText(/Undone by Ada Admin/)).toBeTruthy();
    // Undo only where it's still possible.
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2);
  });

  it("undoes a single merge after its own dialog says what comes back, never the browser's", async () => {
    const native = vi.spyOn(window, "confirm");
    const onUndone = vi.fn();
    render(<DirectoryMergeLog onUndone={onUndone} />);
    await screen.findByText("Merge log (4)");
    await userEvent.click(screen.getAllByRole("button", { name: "Undo" })[0]!);
    const d = await screen.findByRole("alertdialog");
    expect(await within(d).findByText("Undo this merge?")).toBeTruthy();
    expect(d.textContent).toContain("Linked workspace contacts go back to the record they were added from.");
    expect(d.textContent).toContain("Edits made since the merge stay");
    expect(calls.filter((c) => c.name === "climbos_directory_unmerge").map((c) => c.args)).toEqual([{ entry: single.id, dry_run: true }]);
    await userEvent.click(within(d).getByRole("button", { name: "Undo merge" }));
    await screen.findByText("1 merge undone, 1 record back, 1 pair back in Possible duplicates");
    expect(calls.filter((c) => c.name === "climbos_directory_unmerge").at(-1)!.args).toEqual({ entry: single.id });
    expect(onUndone).toHaveBeenCalled();
    expect(native).not.toHaveBeenCalled();
  });

  it("undoes a bulk batch as a job with its live bar", async () => {
    render(<DirectoryMergeLog />);
    await screen.findByText("Merge log (4)");
    await userEvent.click(screen.getAllByRole("button", { name: "Undo" })[1]!);
    const d = await screen.findByRole("alertdialog");
    expect(await within(d).findByText("Undo 755 merges?")).toBeTruthy();
    expect(d.textContent).toContain("755 merged records split back into 1,510");
    expect(d.textContent).toContain("runs in the background with a progress bar");
    await userEvent.click(within(d).getByRole("button", { name: "Undo 755 merges" }));
    expect(await screen.findByText("Undoing 755 merges")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Splitting 755 merges/)).toBeTruthy());
  });
});
