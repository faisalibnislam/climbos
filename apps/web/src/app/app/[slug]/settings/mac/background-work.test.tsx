// @vitest-environment jsdom
// Settings › This Mac › Background work: the four choices with a line each, the one in use ticked, a change saved at
// once (and put back when saving fails), and under it what runs now, at what speed and why, with a bar per job.
// Fixture values only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundState } from "@/lib/background-work";

const engine = vi.hoisted(() => ({ engineApi: vi.fn() }));
vi.mock("@/desktop/data/engine", () => engine);

import { BackgroundWork } from "./background-work";

afterEach(() => {
  cleanup();
  engine.engineApi.mockReset();
});

const slowed: BackgroundState = {
  available: true,
  mode: "keep_fast",
  decision: { speed: "slow", code: "in_use", why: "Slowed: you're using the Mac" },
  jobs: [
    { key: "directory_ai_clean", label: "Directory AI clean-up", stage: "Model pass", detail: "1,200 of 9,000 values · titles by e5", percent: 41, slow: null, paused: null, speed: "slow", why: "Slowed: you're using the Mac" },
    { key: "ranks", label: "Common Crawl rank file", stage: "Paused", detail: null, percent: 40, slow: null, paused: "Paused by you", speed: "stopped", why: "Paused by you" },
  ],
};

describe("background work", () => {
  it("shows the choices, the speed now and each job's bar", async () => {
    engine.engineApi.mockResolvedValue(slowed);
    render(<BackgroundWork />);
    const keep = await screen.findByRole("radio", { name: /Keep my Mac fast/ });
    expect(keep.getAttribute("aria-checked")).toBe("true");
    for (const name of [/^Paused/, /Balanced/, /High priority/]) expect(screen.getByRole("radio", { name }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Carries on slowly while you use the Mac, at full speed when it's idle and plugged in.")).toBeTruthy();
    expect(screen.getAllByText("Slowed: you're using the Mac").length).toBeGreaterThan(0);
    expect(screen.getByText("Model pass · 1,200 of 9,000 values · titles by e5")).toBeTruthy();
    expect(screen.getAllByRole("progressbar").length).toBe(2);
    expect(screen.getByText("Waiting: Paused by you")).toBeTruthy();
    expect(engine.engineApi).toHaveBeenCalledWith("/__climbos/background-work");
  });

  it("saves a new choice at once", async () => {
    engine.engineApi.mockResolvedValueOnce(slowed).mockResolvedValueOnce({ ...slowed, mode: "high", decision: { speed: "full", code: "high", why: "Full speed: high priority" } });
    render(<BackgroundWork />);
    fireEvent.click(await screen.findByRole("radio", { name: /High priority/ }));
    await waitFor(() => expect(engine.engineApi).toHaveBeenCalledWith("/__climbos/background-work", { mode: "high" }));
    await screen.findByText("Full speed: high priority");
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /High priority/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("puts the choice back when saving fails", async () => {
    engine.engineApi.mockResolvedValueOnce({ ...slowed, jobs: [] }).mockRejectedValueOnce(new Error("Couldn't save the setting: disk full"));
    render(<BackgroundWork />);
    fireEvent.click(await screen.findByRole("radio", { name: /^Paused/ }));
    await waitFor(() => expect(screen.getByRole("radio", { name: /Keep my Mac fast/ }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByText("Nothing is running in the background right now.")).toBeTruthy();
  });
});
