// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminDataset } from "@/lib/directory";

// Cleaning up Admin › Directory's datasets on the Mac (owner, 2026-12-02): "Remove failed imports" for every failed
// import at once, and ticking several datasets to delete them together, each behind climbOS's own dialog.

const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/directory", useRouter: () => nav }));
vi.mock("@/app/admin-directory-actions", () => ({ deleteDataset: vi.fn(), startDirectoryEnrich: vi.fn(), stopDirectoryJob: vi.fn() }));

const calls: { name: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, (args: Record<string, unknown>) => unknown> = {};
vi.mock("./local-file", async (orig) => ({
  ...(await orig<typeof import("./local-file")>()),
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const f = answers[name];
    if (!f) throw new Error(`no fixture for ${name}`);
    return f(args);
  },
}));

import { ConfirmProvider } from "@/components/ui/confirm";
import { DatasetsSection } from "./datasets";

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
  answers = {};
  nav.refresh.mockReset();
});
afterEach(() => cleanup());

let n = 0;
const dataset = (over: Partial<AdminDataset> = {}): AdminDataset =>
  ({
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    name: `Dataset ${n}`,
    status: "ready",
    filename: "people.csv",
    file_bytes: 1_000_000,
    keep_blocked: true,
    rows_read: 10,
    rows_imported: 10,
    rows_merged: 0,
    rows_blocked: 0,
    rows_invalid: 0,
    rows_suppressed: 0,
    error: null,
    created_at: "2026-12-02T02:35:00Z",
    imported_at: "2026-12-02T02:36:00Z",
    ...over,
  }) as AdminDataset;

const failed = (name: string) => dataset({ name, status: "failed", rows_read: 0, rows_imported: 0, error: "Import stopped by staff.", imported_at: null });

describe("cleaning up datasets", () => {
  it("removes every failed import at once after climbOS's dialog", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_remove_failed_imports = () => ({ removed: 2, names: ["exactis-ab", "exactis-ac"] });
    render(
      <ConfirmProvider>
        <DatasetsSection datasets={[dataset({ name: "exactis-aa" }), failed("exactis-ab"), failed("exactis-ac")]} jobs={{}} owner local totalBytes={0} />
      </ConfirmProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Remove failed imports (2)" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Remove 2 failed imports?")).toBeTruthy();
    expect(calls.some((c) => c.name === "climbos_directory_remove_failed_imports")).toBe(false);
    await user.click(within(ask).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Removed 2 failed imports.")).toBeTruthy();
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("isn't offered without failed imports, to non-owners, or outside the Mac app", () => {
    const { rerender } = render(
      <ConfirmProvider>
        <DatasetsSection datasets={[dataset()]} jobs={{}} owner local totalBytes={0} />
      </ConfirmProvider>,
    );
    expect(screen.queryByRole("button", { name: /Remove failed imports/ })).toBeNull();
    rerender(
      <ConfirmProvider>
        <DatasetsSection datasets={[failed("x")]} jobs={{}} owner={false} local totalBytes={0} />
      </ConfirmProvider>,
    );
    expect(screen.queryByRole("button", { name: /Remove failed imports/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("ticks several datasets and deletes them together; busy ones can't be ticked", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_delete_datasets = () => ({ removed: 1, queued: 1, skipped: [] });
    const a = failed("exactis-ab");
    const b = dataset({ name: "exactis-aa" });
    const busy = dataset({ name: "Importing now", status: "importing" });
    const deleting = failed("Being deleted");
    render(
      <ConfirmProvider>
        <DatasetsSection datasets={[a, b, busy, deleting]} jobs={{ [deleting.id]: { deleting: true } }} owner local totalBytes={0} />
      </ConfirmProvider>,
    );
    expect(screen.queryByRole("checkbox", { name: "Select Importing now" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Select Being deleted" })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Select all datasets" }));
    const bar = screen.getByRole("region", { name: "Selected datasets" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    await user.click(within(bar).getByRole("button", { name: "Delete…" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Delete 2 datasets?")).toBeTruthy();
    // Deleting can't be undone, so the count is typed first.
    const go = within(ask).getByRole("button", { name: "Delete datasets" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.type(within(ask).getByLabelText("Type 2 to confirm"), "2");
    await user.click(go);
    await waitFor(() => expect(calls.find((c) => c.name === "climbos_directory_delete_datasets")?.args).toEqual({ ids: [a.id, b.id] }));
    expect(await screen.findByText("1 deleted · 1 deleting in the background (progress under Recent jobs).")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Selected datasets" })).toBeNull();
  });
});
