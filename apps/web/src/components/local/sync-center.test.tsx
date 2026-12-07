// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const toastFn = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ toast: toastFn }));

import { at, statusFixture } from "@/lib/sync-center.fixture";
import type { SyncCenterStatus } from "@/lib/sync-center";
import { SyncCenter, SyncPanel } from "./sync-center";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});

type Call = { path: string; body: unknown };
let calls: Call[] = [];
let answers: Record<string, unknown> = {};

beforeEach(() => {
  calls = [];
  answers = {};
  toastFn.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, body });
      const a = answers[path] ?? {};
      const out = typeof a === "function" ? (a as (b: unknown) => unknown)(body) : a;
      return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reload = vi.fn();
const waiting = { total: 15, byType: [{ type: "public.companies", label: "company changes", count: 12 }, { type: "public.activities", label: "notes", count: 3 }] };
const teammate = { deviceId: "mac-b", name: "Ben's iMac", thisMac: false, isSender: false, nearby: false, lastContactAt: at - 180_000, via: "cloud" as const, version: "1.1.02", paused: null };

async function mountIcon(status: SyncCenterStatus) {
  answers["/__climbos/sync/status"] = status;
  render(<SyncCenter />);
  return screen.findByRole("button", { name: /^Sync status:/ });
}

describe("the sync icon", () => {
  it.each([
    ["synced", statusFixture(), "check", "good", null],
    ["syncing", statusFixture({ state: "syncing" }), "arrows", "busy", null],
    ["waiting", statusFixture({ state: "waiting", send: waiting }), "arrows", "warn", "15"],
    ["failed", statusFixture({ state: "failed", failed: { total: 2, byType: [] } }), "arrows", "bad", "2"],
    ["offline", statusFixture({ state: "offline", send: waiting }), "slash", "quiet", "15"],
    ["paused", statusFixture({ state: "paused", paused: { until: null, by: "you", byName: null } }), "pause", "quiet", null],
  ] as const)("shows %s", async (_name, status, glyph, tone, count) => {
    const button = await mountIcon(status);
    const g = button.querySelector("[data-glyph]")!;
    expect(g.getAttribute("data-glyph")).toBe(glyph);
    expect(g.getAttribute("data-tone")).toBe(tone);
    expect(button.querySelector("[data-count]")?.textContent ?? null).toBe(count);
    expect(button.getAttribute("aria-label")).toMatch(/^Sync status: \S/);
  });

  it("reloads the open views when teammates' changes arrive, not on its first look (docs/action-results.md)", async () => {
    const asked: string[] = [];
    const on = (e: Event) => asked.push((e as CustomEvent<{ source: string }>).detail.source);
    window.addEventListener("climbos:refresh-request", on);
    try {
      const first = statusFixture();
      first.receive = { ...first.receive, lastAppliedAt: at - 60_000 };
      const button = await mountIcon(first);
      expect(asked).toEqual([]);
      const next = statusFixture();
      next.receive = { ...next.receive, lastAppliedAt: at };
      answers["/__climbos/sync/status"] = next;
      // Opening the popup asks at once (the idle poll would, a little later).
      await userEvent.click(button);
      await waitFor(() => expect(asked).toEqual(["sync"]));
    } finally {
      window.removeEventListener("climbos:refresh-request", on);
    }
  });

  it("draws a progress ring while a big transfer runs", async () => {
    const button = await mountIcon(statusFixture({ state: "syncing", transfers: [{ id: "s", kind: "sync_send", label: "Sending", done: 1000, total: 4000, unit: "changes", startedAt: at, detail: "Sending 1,000 company changes", slow: null }] }));
    expect(button.querySelector("[data-ring]")?.getAttribute("data-ring")).toBe("25");
    expect(button.querySelector("svg.motion-safe\\:animate-\\[spin_1\\.6s_linear_infinite\\]")).not.toBeNull();
  });

  it("opens from the keyboard, says the status, and closes with Escape", async () => {
    const user = userEvent.setup();
    await mountIcon(statusFixture({ state: "waiting", send: waiting }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Sync status: 15 changes waiting to send" }));
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Sync status" });
    expect(within(dialog).getByText("15 changes waiting to send")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens from a notification's #sync link", async () => {
    window.history.replaceState(null, "", "/app/acme#sync");
    answers["/__climbos/sync/status"] = statusFixture();
    render(<SyncCenter />);
    expect(await screen.findByRole("dialog", { name: "Sync status" })).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("doesn't ask the engine while the window is hidden", async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      answers["/__climbos/sync/status"] = statusFixture();
      render(<SyncCenter />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(calls.filter((c) => c.path === "/__climbos/sync/status")).toHaveLength(0);
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      vi.useRealTimers();
    }
  });
});

describe("the sync popup", () => {
  it("shows counts by type, the cloud and the network, and hides backup and shared work until they exist", () => {
    render(<SyncPanel status={statusFixture({ state: "waiting", send: waiting })} reload={reload} />);
    expect(screen.getByRole("button", { name: /12 company changes/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /3 notes/ })).toBeTruthy();
    expect(screen.getByText("Connected · 90 ms")).toBeTruthy();
    expect(screen.getByText("No teammates nearby")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Cloud backup" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Shared work" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Downloads" })).toBeNull();
  });

  it("shows downloads with progress and what's slow", () => {
    render(
      <SyncPanel
        status={statusFixture({ transfers: [{ id: "m", kind: "model", label: "Downloading e5-small", done: 120e6, total: 480e6, unit: "bytes", startedAt: at, detail: "120 MB of 480 MB · about 3 min left", slow: "Downloading slowly (90 KB/s). It carries on in the background." }] })}
        reload={reload}
      />,
    );
    const region = screen.getByRole("region", { name: "Downloads" });
    expect(within(region).getByRole("progressbar", { name: "Downloading e5-small" }).getAttribute("aria-valuenow")).toBe("25");
    expect(within(region).getByText(/about 3 min left/)).toBeTruthy();
    expect(within(region).getByText(/Downloading slowly/)).toBeTruthy();
  });

  it("shows the cloud backup and shared work once the system reports them", () => {
    render(
      <SyncPanel
        status={statusFixture({
          backup: { lastCopyAt: at - 3600_000, bytes: 2.5e9, nextRunAt: new Date(2026, 11, 2, 2).getTime(), restore: { state: "ready", detail: null }, failingSince: null, error: null },
          sharedWork: { thisMac: { doing: "Reading 40 websites", paused: null }, teammates: [{ deviceId: "mac-b", name: "Ben's iMac", doing: null, paused: true }], queue: [{ kind: "tech_scan", label: "website checks", count: 200 }], doneThisWeek: 1240, canPause: true },
          can: { seeDiagnostics: false, pauseOthers: false, pauseSharedWork: true },
        })}
        reload={reload}
      />,
    );
    const backup = screen.getByRole("region", { name: "Cloud backup" });
    expect(within(backup).getByText("1 h ago")).toBeTruthy();
    expect(within(backup).getByText("2.5 GB")).toBeTruthy();
    const work = screen.getByRole("region", { name: "Shared work" });
    expect(within(work).getByText("Reading 40 websites")).toBeTruthy();
    expect(within(work).getByText("200 website checks")).toBeTruthy();
    expect(within(work).getByRole("button", { name: "Pause shared work" })).toBeTruthy();
  });

  it("shows members the team's Macs, without other Macs' diagnostics or pause controls", () => {
    const report = { state: "waiting" as const, waitingToSend: 4, failed: 0, relayOk: true, latencyMs: 70, lastError: null, at };
    render(<SyncPanel status={statusFixture({ macs: [statusFixture().macs[0]!, { ...teammate }] })} reload={reload} />);
    const macs = screen.getByRole("region", { name: "Team Macs" });
    expect(within(macs).getByText("Ben's iMac")).toBeTruthy();
    expect(within(macs).getByText("Seen 3 min ago through the cloud")).toBeTruthy();
    expect(within(macs).queryByTestId("mac-report")).toBeNull();
    expect(within(macs).queryByRole("button", { name: "Pause" })).toBeNull();
    cleanup();
    render(<SyncPanel status={statusFixture({ macs: [statusFixture().macs[0]!, { ...teammate, report }], can: { seeDiagnostics: true, pauseOthers: true, pauseSharedWork: false } })} reload={reload} />);
    const asAdmin = screen.getByRole("region", { name: "Team Macs" });
    expect(within(asAdmin).getByTestId("mac-report").textContent).toMatch(/4 waiting · 0 not saved · cloud ok 70 ms/);
    expect(within(asAdmin).getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("shows the cloud device and whether it holds the sending lease (docs/cloud-engine.md)", () => {
    const cloud = { deviceId: "cloud-1", name: "climbOS cloud", thisMac: false, isSender: false, kind: "cloud" as const, sending: true, nearby: false, lastContactAt: at - 60_000, via: "cloud" as const, version: null, paused: null };
    render(<SyncPanel status={statusFixture({ macs: [{ ...statusFixture().macs[0]!, sending: false }, cloud] })} reload={reload} />);
    const macs = screen.getByRole("region", { name: "Team Macs and cloud" });
    const lines = within(macs).getAllByTestId("mac-line").map((l) => l.textContent);
    expect(lines).toContain("Cloud device · seen 1 min ago · sending now");
    cleanup();
    render(<SyncPanel status={statusFixture({ macs: [{ ...statusFixture().macs[0]!, sending: true }, { ...cloud, sending: false }] })} reload={reload} />);
    const standby = within(screen.getByRole("region", { name: "Team Macs and cloud" })).getAllByTestId("mac-line").map((l) => l.textContent);
    expect(standby).toContain("This Mac · sending now");
    expect(standby).toContain("Cloud device · seen 1 min ago · sends only while no Mac does");
  });

  it("pauses for an hour from the menu", async () => {
    const user = userEvent.setup();
    render(<SyncPanel status={statusFixture()} reload={reload} />);
    await user.click(screen.getByRole("button", { name: "Pause sync" }));
    await user.click(await screen.findByRole("menuitem", { name: "For 1 hour" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "/__climbos/sync/pause", body: { for: "1h" } }));
  });

  it("lists the records behind a count, then retries a failed one", async () => {
    const user = userEvent.setup();
    answers["/__climbos/sync/items"] = (b: unknown) => ({
      items: (b as { list: string }).list === "failed" ? [{ origin: "mac-b", hlc: "h1", type: "public.companies", op: "upsert", label: "Bad Score Ltd", changedAt: Date.now() - 120_000, byPerson: "Ben Ode", byMac: "Ben's iMac", reason: "This change doesn't fit this Mac's rules for that record. Update climbOS, then Retry." }] : [{ origin: "mac-a", hlc: "h2", type: "public.companies", op: "upsert", label: "Acme Widgets", changedAt: Date.now() - 60_000, byPerson: "Ana Ruiz", byMac: "Ana's MacBook" }],
      next: null,
    });
    answers["/__climbos/sync/retry-failed"] = { saved: 1, cleared: 0, stillFailing: 0 };
    render(<SyncPanel status={statusFixture({ state: "failed", send: waiting, failed: { total: 1, byType: [{ type: "public.companies", label: "company change", count: 1 }] } })} reload={reload} />);
    await user.click(screen.getByRole("button", { name: /12 company changes/ }));
    expect(await screen.findByText("Acme Widgets")).toBeTruthy();
    expect(screen.getByText(/Changed 1 min ago by Ana Ruiz on Ana's MacBook/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back to sync status" }));
    await user.click(screen.getByRole("button", { name: /1 company change/ }));
    expect(await screen.findByText("Bad Score Ltd")).toBeTruthy();
    expect(screen.getByText(/doesn't fit this Mac's rules/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "/__climbos/sync/retry-failed", body: { origin: "mac-b", hlc: "h1" } }));
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith("Saved", { tone: "success" }));
  });

  it("shows edits two people made to one field at once, and puts the overwritten value back", async () => {
    const user = userEvent.setup();
    answers["/__climbos/sync/conflicts"] = {
      items: [{ id: "7", type: "public.contacts", field: "Job title", label: "Ana Ruiz", kept: "Head of Sales", lost: "VP Sales", keptBy: "Ben's iMac", lostBy: "Ana's MacBook", side: "theirs", at: Date.now() - 60_000, canRestore: true }],
      next: null,
    };
    answers["/__climbos/sync/conflict"] = { ok: true };
    render(<SyncPanel status={statusFixture({ conflicts: { total: 1, byType: [{ type: "public.contacts", label: "contact change", count: 1 }] } })} reload={reload} />);
    expect(screen.getByText("Edits overwritten")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /1 contact change/ }));
    expect(await screen.findByText("Ana Ruiz · Job title")).toBeTruthy();
    expect(screen.getByText("Head of Sales")).toBeTruthy();
    expect(screen.getByText("VP Sales")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Use overwritten" }));
    await waitFor(() => expect(calls).toContainEqual({ path: "/__climbos/sync/conflict", body: { id: "7", use: "lost" } }));
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith("Put back. Your teammates get it at the next sync.", { tone: "success" }));
  });

  it("copies diagnostics", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    answers["/__climbos/sync/diagnostics"] = { text: "climbOS sync diagnostics\nMac id: mac-a" };
    render(<SyncPanel status={statusFixture()} reload={reload} />);
    await user.click(screen.getByRole("button", { name: "Copy diagnostics" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("climbOS sync diagnostics\nMac id: mac-a"));
    expect(toastFn).toHaveBeenCalledWith("Diagnostics copied", expect.objectContaining({ tone: "success" }));
  });

  it("says how long a problem has lasted and what to do", () => {
    render(
      <SyncPanel
        status={statusFixture({ state: "offline", send: waiting, relay: { reachable: false, lastOk: at - 3600_000, latencyMs: null, error: "Can't reach the climbOS cloud. Check this Mac's internet connection.", host: "sync.climbos.app" }, problem: { key: "offline", since: at - 20 * 60_000, title: "climbOS can't sync from this Mac", message: "Can't reach the climbOS cloud. Check this Mac's internet connection.", action: "15 changes are saved here until then." } })}
        reload={reload}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/climbOS can't sync from this Mac · for 20 min/);
    expect(alert.textContent).toMatch(/Check this Mac's internet connection/);
    expect(screen.getByRole("button", { name: "Retry now" })).toBeTruthy();
  });
});
