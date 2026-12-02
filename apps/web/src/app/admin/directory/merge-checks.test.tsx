// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MergesToCheck, type MergeCheck } from "./merge-checks";

// Admin › Directory › Duplicates › Merges to check (Mac app only): automatic merges the new duplicate rules wouldn't
// make, kept or undone one at a time or many at once, against fixtures for the engine's calls.

const entry = (i: number): MergeCheck => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  made_at: "2026-11-20T10:00:00Z",
  pct_then: 97,
  pct_now: 0,
  reasons: ["Same phone and a similar name"],
  why: "One of the names is a placeholder or junk",
  a: { key: `e:r${i}@acmeone.com`, name: "Robert Robert" },
  b: { key: `e:rr${i}@acmetwo.com`, name: "Robert Robert" },
  can_undo: true,
  undo_note: null,
});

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
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  calls.length = 0;
  answers = {
    climbos_directory_merge_checks: () => ({ open: 25, kept: 0, undone: 0, entries: Array.from({ length: 20 }, (_, i) => entry(i + 1)) }),
    climbos_directory_merge_check_decide: (a) => ({ mode: "inline", summary: a.decision === "keep" ? "1 merge kept" : "25 merges undone, 25 records back" }),
  };
});
afterEach(cleanup);

describe("Merges to check", () => {
  it("is hidden when there is nothing to check", async () => {
    answers.climbos_directory_merge_checks = () => ({ open: 0, kept: 3, undone: 1, entries: [] });
    const { container } = render(<MergesToCheck />);
    await waitFor(() => expect(calls.some((c) => c.name === "climbos_directory_merge_checks")).toBe(true));
    expect(container.textContent).toBe("");
  });

  it("lists each merge with why, and keeps one", async () => {
    const changed = vi.fn();
    render(<MergesToCheck onChanged={changed} />);
    expect(await screen.findByRole("heading", { name: "Merges to check (25)" })).toBeTruthy();
    expect(screen.getAllByText("One of the names is a placeholder or junk").length).toBe(20);
    expect(screen.getAllByText(/Merged automatically at 97%/).length).toBe(20);
    await userEvent.click(screen.getAllByRole("button", { name: "Keep" })[0]!);
    await waitFor(() => expect(calls.find((c) => c.name === "climbos_directory_merge_check_decide")?.args).toEqual({ decision: "keep", ids: [entry(1).id] }));
    expect(await screen.findByText("1 merge kept")).toBeTruthy();
    expect(changed).toHaveBeenCalled();
  });

  it("undoes every open merge after climbOS's own confirmation", async () => {
    render(<MergesToCheck />);
    await screen.findByRole("heading", { name: "Merges to check (25)" });
    await userEvent.click(screen.getByRole("button", { name: "Select all 25 merges" }));
    const bar = screen.getByRole("region", { name: "Selected merges" });
    expect(bar.textContent).toContain("25 selected");
    await userEvent.click(screen.getAllByRole("button", { name: "Undo" }).find((b) => bar.contains(b))!);
    expect(await screen.findByText("Undo 25 merges?")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Undo 25 merges" }));
    await waitFor(() => expect(calls.find((c) => c.name === "climbos_directory_merge_check_decide")?.args).toEqual({ decision: "undo", all: true, except: [] }));
    expect(await screen.findByText("25 merges undone, 25 records back")).toBeTruthy();
  });
});
