import { describe, expect, it } from "vitest";
import { startupReport, startupStep, StartupStepTimeout } from "./startup-steps";

describe("startupStep", () => {
  it("passes the step's value through and logs its time", async () => {
    const lines: string[] = [];
    await expect(startupStep("opening_database", 1000, async () => 42, (l) => lines.push(l))).resolves.toBe(42);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[engine\] step opening_database \d+ ms$/);
  });

  it("fails a step that never finishes, with a message for the launch screen", async () => {
    const lines: string[] = [];
    // A promise tied to nothing (the shape of the hang: no timer, no socket, nothing left to settle it).
    const stuck = startupStep("opening_directory", 50, () => new Promise<never>(() => {}), (l) => lines.push(l));
    await expect(stuck).rejects.toBeInstanceOf(StartupStepTimeout);
    await expect(stuck).rejects.toThrow("climbOS got stuck while opening directory (no answer in 0 s).");
    expect(lines[0]).toMatch(/^\[engine\] step opening_directory \d+ ms timed out$/);
  });

  it("logs a failing step with its error and rethrows it", async () => {
    const lines: string[] = [];
    const boom = new Error('check constraint "directory_jobs_kind_check" of relation "directory_jobs" is violated by some row');
    await expect(
      startupStep("opening_directory", 1000, () => {
        throw boom;
      }, (l) => lines.push(l)),
    ).rejects.toBe(boom);
    expect(lines[0]).toMatch(/^\[engine\] step opening_directory \d+ ms failed: check constraint/);
  });

  it("reports the steps running now and the ones finished, for the window's startup view", async () => {
    let release!: () => void;
    const running = startupStep("starting_jobs", 1000, () => new Promise<void>((r) => (release = r)), () => {});
    await Promise.resolve();
    expect(startupReport().running.map((s) => s.name)).toContain("starting_jobs");
    release();
    await running;
    const after = startupReport();
    expect(after.running.map((s) => s.name)).not.toContain("starting_jobs");
    expect(after.finished.at(-1)?.name).toBe("starting_jobs");
  });
});
