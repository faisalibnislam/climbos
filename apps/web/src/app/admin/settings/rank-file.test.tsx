// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ rankFileState: vi.fn(), downloadRankFile: vi.fn(), removeRankFile: vi.fn() }));
vi.mock("@/app/admin/rank-file-actions", () => actions);
vi.mock("@/app/admin-actions", () => ({ saveSetting: vi.fn() }));

import { ConfirmProvider } from "@/components/ui/confirm";
import { RankFileControl } from "./rank-file";
import type { RankFileState } from "@/app/admin/rank-file-actions";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
  actions.downloadRankFile.mockResolvedValue({ ok: "Downloading" });
  actions.rankFileState.mockResolvedValue({ available: true, status: { state: "downloading", release: "r", percent: 5, detail: "Downloading Common Crawl's rank file: 0.12 of 2.5 GB", updatedAt: "", startedAt: new Date().toISOString() } });
});
afterEach(cleanup);

const view = (initial: RankFileState, canChange = true) =>
  render(
    <ConfirmProvider>
      <RankFileControl initial={initial} canChange={canChange} />
    </ConfirmProvider>,
  );

describe("RankFileControl", () => {
  it("offers the download with its size, and starts it only after the Admin confirms", async () => {
    view({ available: true, status: { state: "missing" } });
    expect(screen.getByText(/Download 2\.5 GB, about 1\.2 GB on disk/)).toBeTruthy();
    expect(screen.getByText(/Not downloaded/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(actions.downloadRankFile).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/downloads 2\.5 GB/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(actions.downloadRankFile).toHaveBeenCalledTimes(1));
  });

  it("shows the bar and the time while it downloads, and the size and time taken once ready", () => {
    view({ available: true, status: { state: "building", release: "r", percent: 60, detail: "Indexing the rank file: 90 million names read", updatedAt: "", startedAt: new Date(Date.now() - 125_000).toISOString() } });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText(/90 million names read/)).toBeTruthy();
    expect(screen.getByText("2 min 05 s")).toBeTruthy();
    cleanup();
    view({ available: true, status: { state: "ready", release: "cc-main-2026-sep-oct-nov", level: "domain", count: 145_593_231, indexBytes: 1_165_007_996, builtAt: "", tookSeconds: 712 } });
    expect(screen.getByText(/145\.6 million/)).toBeTruthy();
    expect(screen.getByText("1.2 GB")).toBeTruthy();
    expect(screen.getByText("11 min 52 s")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("explains it's Mac-only where there's no data folder, and offers nothing to change to non-admins", () => {
    view({ available: false, status: { state: "missing" } });
    expect(screen.getByText(/Only in the Mac app/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    view({ available: true, status: { state: "missing" } }, false);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
