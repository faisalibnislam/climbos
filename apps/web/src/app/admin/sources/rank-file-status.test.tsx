// @vitest-environment jsdom
// Admin › Data sources › Link ranks (Common Crawl): this Mac's copy as it downloads on idle time (the bar with what
// is happening and what is slow), pauses with the reason, waits for disk space, is ready or off, and every other
// team Mac's copy. Fixture statuses only; nothing downloads.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RankFileState } from "@/lib/rank-file";

const actions = vi.hoisted(() => ({ rankFileState: vi.fn() }));
vi.mock("@/app/admin/rank-file-actions", () => actions);

import { RankFileStatus } from "./rank-file-status";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  actions.rankFileState.mockReset();
});

const ready = { release: "cc-main-2026-sep-oct-nov", count: 412_300_000, indexBytes: 1_200_000_000, builtAt: "2026-12-01T10:00:00.000Z" };

describe("RankFileStatus", () => {
  it("shows the bar, what is happening and what is slow while it downloads, and reads again every 3 s", async () => {
    const detail = "Downloading Common Crawl's rank file: 0.40 of 2.50 GB, 0.6 MB/s, about 58 min left. Slow: Common Crawl is sending under 1 MB/s";
    const initial: RankFileState = { available: true, switchOn: true, status: { state: "downloading", release: "r", percent: 16, detail, updatedAt: "", startedAt: new Date(Date.now() - 65_000).toISOString() } };
    actions.rankFileState.mockResolvedValue({ ...initial, status: { ...initial.status, percent: 17 } });
    render(<RankFileStatus initial={initial} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("16");
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.getByText("1 min 05 s")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(actions.rankFileState).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("17");
  });

  it("says why it paused and that it resumes where it stopped, with the index still in use", () => {
    render(
      <RankFileStatus
        initial={{ available: true, status: { state: "paused", release: "cc-main-2027-jan-feb-mar", percent: 48, detail: "Paused at 1.20 of 2.50 GB: Waits until the Mac is idle", reason: "Waits until the Mac is idle", updatedAt: "", startedAt: "", current: ready } }}
      />,
    );
    expect(screen.getByText("Paused at 1.20 of 2.50 GB: Waits until the Mac is idle. Resumes where it stopped.")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("48");
    expect(screen.getByText(/In use meanwhile:/).textContent).toContain("412.3 million sites from cc-main-2026-sep-oct-nov, 1.2 GB on this Mac");
  });

  it("explains the disk guard and the network rule", () => {
    const why = "Waits for disk space: needs 15.6 GB free (2.5 GB to download, 3.1 GB to unpack, and the Directory's 10.0 GB reserve); 9.2 GB free";
    const { rerender } = render(<RankFileStatus initial={{ available: true, status: { state: "waiting", reason: why, detail: why } }} />);
    expect(screen.getByText(`${why}.`)).toBeTruthy();
    const metered = "Waits for Wi-Fi or Ethernet (this network is metered or a hotspot)";
    rerender(<RankFileStatus key="2" initial={{ available: true, status: { state: "waiting", reason: metered, detail: metered } }} />);
    expect(screen.getByText(`${metered}.`)).toBeTruthy();
  });

  it("shows the copy in use, when it was checked, and the other team Macs", () => {
    render(
      <RankFileStatus
        initial={{
          available: true,
          switchOn: true,
          status: { state: "ready", level: "domain", checkedAt: "2026-12-02T09:00:00.000Z", ...ready },
          team: [
            { deviceId: "a", name: "MacBook Pro", thisMac: true, state: "ready", release: ready.release, reportedAt: null },
            { deviceId: "b", name: "Mac mini", thisMac: false, state: "paused", release: ready.release, reportedAt: null },
            { deviceId: "c", name: "iMac", thisMac: false, state: null, release: null, reportedAt: null },
          ],
        }}
      />,
    );
    expect(screen.getByText(/In use:/).textContent).toMatch(/412\.3 million sites from cc-main-2026-sep-oct-nov, 1\.2 GB on this Mac, updated .+\. Checked for a new file /);
    const others = screen.getByRole("list", { name: "Other team Macs" });
    expect(others.textContent).toContain("Mac mini: Paused (cc-main-2026-sep-oct-nov)");
    expect(others.textContent).toContain("iMac: No report yet");
    expect(others.textContent).not.toContain("MacBook Pro");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("says what off means, and on the website that it's only in the Mac app", async () => {
    const { rerender } = render(<RankFileStatus initial={{ available: true, switchOn: false, status: { state: "off" } }} />);
    expect(screen.getByText(/Off: no Mac keeps the rank file/)).toBeTruthy();
    rerender(<RankFileStatus key="web" initial={{ available: false, status: { state: "missing" } }} />);
    expect(screen.getByText(/Only in the Mac app/)).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(actions.rankFileState).not.toHaveBeenCalled();
  });
});
