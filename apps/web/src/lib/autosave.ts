// Autosave for one setting: typing waits for a pause (debounce), leaving the
// field saves at once (flush), a failed save can be retried, and an invalid
// value is never sent. Saves run one at a time; if the value changes while
// one is in flight, only the newest value is saved after it. A value equal to
// the last saved one isn't sent again. Framework-free so it can be tested
// with fake timers; components/autosave.tsx wraps it in a React hook.

export type SaveResult = { ok: true } | { ok?: false; error: string };

export type AutosaveState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "saving" }
  | { status: "saved" }
  | { status: "invalid"; message: string }
  | { status: "error"; message: string };

export type AutosaveOptions<V> = {
  /** Sends the value. Resolve { error } (or throw) when it didn't save. */
  save: (value: V) => Promise<SaveResult>;
  /** The value already saved, so an unchanged field isn't sent. */
  initial: V;
  /** A message when the value can't be saved; it is kept but not sent. */
  validate?: (value: V) => string | null;
  /** Milliseconds to wait after the last change. */
  delay?: number;
  onState?: (state: AutosaveState) => void;
  equals?: (a: V, b: V) => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export const AUTOSAVE_DELAY = 800;
export const SAVE_FAILED = "Couldn't save";

export type Autosaver<V> = {
  /** A change from typing: saves after the pause. */
  change: (value: V) => void;
  /** A change from a toggle, select or upload: saves now. */
  commit: (value: V) => Promise<void>;
  /** Saves a waiting change now (blur, leaving the page). */
  flush: () => Promise<void>;
  /** Tries the last failed value again. */
  retry: () => Promise<void>;
  /** A change not yet saved (waiting, saving or failed). */
  dirty: () => boolean;
  /**
   * The stored value changed elsewhere (an accepted suggestion, the assistant, a teammate's sync): take it as the
   * saved value when nothing is waiting to be saved here. False (and nothing changes) while a change is waiting.
   */
  reset: (value: V) => boolean;
  state: () => AutosaveState;
  dispose: () => void;
};

export function createAutosaver<V>(opts: AutosaveOptions<V>): Autosaver<V> {
  const delay = opts.delay ?? AUTOSAVE_DELAY;
  const equals = opts.equals ?? ((a: V, b: V) => Object.is(a, b));
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let saved = opts.initial;
  let latest = opts.initial;
  let timer: unknown = null;
  let inflight: Promise<void> | null = null;
  let current: AutosaveState = { status: "idle" };
  let disposed = false;

  const set = (s: AutosaveState) => {
    current = s;
    if (!disposed) opts.onState?.(s);
  };
  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const invalid = (v: V) => opts.validate?.(v) ?? null;

  // Saves `latest` (if it is valid and differs from `saved`), then anything that changed meanwhile.
  const run = async (): Promise<void> => {
    stopTimer();
    if (inflight) {
      await inflight;
      // The previous save may already have covered this value.
      if (!equals(latest, saved) && current.status !== "error" && current.status !== "invalid") return run();
      return;
    }
    const value = latest;
    const message = invalid(value);
    if (message) return set({ status: "invalid", message });
    if (equals(value, saved)) {
      if (current.status !== "idle") set({ status: "saved" });
      return;
    }
    set({ status: "saving" });
    inflight = (async () => {
      let result: SaveResult;
      try {
        result = await opts.save(value);
      } catch {
        result = { error: SAVE_FAILED };
      }
      if ("error" in result && result.error) {
        set({ status: "error", message: result.error });
        return;
      }
      saved = value;
      if (equals(latest, saved)) set({ status: "saved" });
    })();
    try {
      await inflight;
    } finally {
      inflight = null;
    }
    if (current.status !== "error" && !equals(latest, saved)) return run();
  };

  return {
    change(value) {
      latest = value;
      stopTimer();
      const message = invalid(value);
      if (message) return set({ status: "invalid", message });
      if (equals(value, saved) && !inflight) return set(current.status === "idle" ? current : { status: "saved" });
      set({ status: "pending" });
      timer = setTimer(() => {
        timer = null;
        void run();
      }, delay);
    },
    commit(value) {
      latest = value;
      return run();
    },
    flush() {
      if (timer === null && !inflight && current.status !== "pending") return Promise.resolve();
      return run();
    },
    retry() {
      return run();
    },
    dirty: () => timer !== null || inflight !== null || (!equals(latest, saved) && current.status !== "invalid"),
    reset(value) {
      if (timer !== null || inflight !== null || current.status === "pending" || current.status === "error" || current.status === "invalid") return false;
      if (!equals(latest, saved)) return false;
      saved = value;
      latest = value;
      return true;
    },
    state: () => current,
    dispose() {
      disposed = true;
      stopTimer();
    },
  };
}
