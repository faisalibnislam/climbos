import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosaver, type AutosaveState, type SaveResult } from "./autosave";

function setup(opts: { initial?: string; validate?: (v: string) => string | null; results?: SaveResult[] } = {}) {
  const saves: string[] = [];
  const states: AutosaveState["status"][] = [];
  const results = [...(opts.results ?? [])];
  let release: (() => void) | null = null;
  let hold = false;
  const saver = createAutosaver<string>({
    initial: opts.initial ?? "",
    validate: opts.validate,
    onState: (s) => states.push(s.status),
    save: async (v) => {
      saves.push(v);
      if (hold) await new Promise<void>((r) => (release = r));
      return results.shift() ?? { ok: true };
    },
  });
  return {
    saver,
    saves,
    states,
    holdSaves: () => (hold = true),
    releaseSave: () => {
      hold = false;
      release?.();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("autosave", () => {
  it("waits for a pause in typing, then saves the last value once", async () => {
    const { saver, saves } = setup();
    saver.change("A");
    await vi.advanceTimersByTimeAsync(500);
    saver.change("Ac");
    await vi.advanceTimersByTimeAsync(500);
    saver.change("Acme");
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(799);
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(saves).toEqual(["Acme"]);
    expect(saver.state().status).toBe("saved");
  });

  it("saves at once on blur (flush) and doesn't save again when the timer would have fired", async () => {
    const { saver, saves } = setup();
    saver.change("Acme");
    expect(saver.dirty()).toBe(true);
    await saver.flush();
    expect(saves).toEqual(["Acme"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(saves).toEqual(["Acme"]);
    expect(saver.dirty()).toBe(false);
  });

  it("doesn't send a value that is already saved", async () => {
    const { saver, saves } = setup({ initial: "Acme" });
    saver.change("Acm");
    saver.change("Acme");
    await vi.advanceTimersByTimeAsync(1000);
    await saver.flush();
    await saver.commit("Acme");
    expect(saves).toEqual([]);
  });

  it("keeps an invalid value unsent and shows why", async () => {
    const { saver, saves } = setup({ validate: (v) => (v.includes("@") ? null : "Enter an email address.") });
    saver.change("ann");
    await vi.advanceTimersByTimeAsync(1000);
    await saver.flush();
    expect(saves).toEqual([]);
    expect(saver.state()).toEqual({ status: "invalid", message: "Enter an email address." });
    saver.change("ann@acme.co");
    await vi.advanceTimersByTimeAsync(800);
    expect(saves).toEqual(["ann@acme.co"]);
  });

  it("reports a failed save, stays dirty, and retries the same value", async () => {
    const { saver, saves } = setup({ results: [{ error: "Couldn't save" }] });
    await saver.commit("on");
    expect(saver.state()).toEqual({ status: "error", message: "Couldn't save" });
    expect(saver.dirty()).toBe(true);
    await saver.retry();
    expect(saves).toEqual(["on", "on"]);
    expect(saver.state().status).toBe("saved");
    expect(saver.dirty()).toBe(false);
  });

  it("treats a thrown save as a failure, never silently", async () => {
    const saver = createAutosaver<string>({ initial: "", save: () => Promise.reject(new Error("offline")) });
    await saver.commit("x");
    expect(saver.state()).toEqual({ status: "error", message: "Couldn't save" });
  });

  it("runs one save at a time and then saves only the newest value", async () => {
    const t = setup();
    t.holdSaves();
    const first = t.saver.commit("one");
    await settle();
    t.saver.change("two");
    t.saver.change("three");
    await vi.advanceTimersByTimeAsync(800);
    expect(t.saves).toEqual(["one"]);
    t.releaseSave();
    await first;
    await settle();
    expect(t.saves).toEqual(["one", "three"]);
    expect(t.saver.state().status).toBe("saved");
  });

  it("goes pending, saving, saved", async () => {
    const { saver, states } = setup();
    saver.change("x");
    await vi.advanceTimersByTimeAsync(800);
    expect(states).toEqual(["pending", "saving", "saved"]);
  });
});

describe("a value stored elsewhere (docs/action-results.md)", () => {
  it("is taken as the saved value when nothing waits here, so the next edit builds on it", async () => {
    const { saver, saves } = setup({ initial: "logistics" });
    expect(saver.reset("logistics, couriers")).toBe(true);
    // Typing back the stored value saves nothing; a real edit saves on top of it.
    saver.change("logistics, couriers");
    await saver.flush();
    expect(saves).toEqual([]);
    await saver.commit("logistics, couriers, freight");
    expect(saves).toEqual(["logistics, couriers, freight"]);
  });

  it("never replaces a change that is waiting or failed", async () => {
    const { saver, saves } = setup({ initial: "a", results: [{ error: "Couldn't save" }] });
    saver.change("typed");
    expect(saver.reset("from elsewhere")).toBe(false);
    await saver.flush();
    expect(saves).toEqual(["typed"]);
    expect(saver.reset("from elsewhere")).toBe(false);
  });
});

