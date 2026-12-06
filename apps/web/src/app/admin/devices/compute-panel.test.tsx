// @vitest-environment jsdom
// Admin › Devices › Background work (compute-panel.tsx) with a fake engine:
// this Mac's live state in words, each Mac's capabilities, who may change
// which Mac, pausing saves straight away, and the team budget.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputePanel } from "./compute-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const controls = (over: Record<string, unknown> = {}) => ({ paused: false, cpuShare: 50, hoursPerDay: 8, bandwidthMbPerDay: 2048, own: {}, teamPaused: false, updatedBy: null, updatedAt: null, ...over });

const VIEW = (canManage: boolean) => ({
  thisDevice: "aaaaaaaa00000001",
  canManage,
  team: controls(),
  devices: [
    { deviceId: "aaaaaaaa00000001", name: "Studio Mac", controls: controls(), capability: { tier: "24gb", memoryGb: 48, cores: 14, models: ["e5", "gliner"], diskFreeGb: 120, port25: { ok: false, at: 1 }, background: { mode: "keep_fast" } }, reportedAt: null },
    { deviceId: "bbbbbbbb00000002", name: "Laptop", controls: controls({ paused: true, own: { paused: true } }), capability: null, reportedAt: null },
  ],
  live: { mayWork: false, reasons: ["in_use", "on_battery"], reasonText: ["In use", "On battery"], calmSecs: 3, monitor: { cpuShare: 0.00004, avgSampleUs: 60, intervalMs: 2000 } },
  budget: [{ provider: "hunter", unit: "credits", cap: 50, spent: 12, held: 1, remaining: 37 }],
  lastRefusal: null,
});

function engine(canManage: boolean) {
  const posts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify(VIEW(canManage)), { status: 200 });
    }),
  );
  return posts;
}

describe("Background work", () => {
  it("says why this Mac isn't working, what each Mac can do, and the team budget", async () => {
    engine(false);
    render(<ComputePanel />);
    expect(await screen.findByText(/This Mac · Not working now: In use · On battery/)).toBeTruthy();
    expect(screen.getByText(/48 GB memory · 14 cores · 2 local AI models · Port 25 blocked on its network · 120\+ GB free · Keeps the Mac fast/)).toBeTruthy();
    expect(screen.getByText(/Paused · Hasn't reported what it can do yet/)).toBeTruthy();
    expect(screen.getByText("13 credits of 50 credits")).toBeTruthy();
    // A member: their own Mac's switch works, a teammate's doesn't, and no team defaults.
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(2);
    expect(switches[0]!.hasAttribute("data-disabled")).toBe(false);
    expect(switches[1]!.hasAttribute("data-disabled")).toBe(true);
    expect(screen.queryByText("Team defaults")).toBeNull();
  });

  it("pauses this Mac as soon as the switch is turned off", async () => {
    const posts = engine(false);
    render(<ComputePanel />);
    await screen.findByText(/This Mac ·/);
    await userEvent.click(screen.getAllByRole("switch")[0]!);
    await waitFor(() => expect(posts).toEqual([{ deviceId: "aaaaaaaa00000001", paused: true }]));
  });

  it("shows Owners and Admins the team defaults", async () => {
    engine(true);
    render(<ComputePanel />);
    expect(await screen.findByText("Team defaults")).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(3);
  });
});
