"use client";

import { useEffect, useRef } from "react";

// Polling that stops while nobody can see the page: the Mac app's window keeps
// running when it is minimised or hidden, and a poll there only costs the
// engine work and the window memory. Calls never overlap, and a page that
// becomes visible again is brought up to date at once.

/** What the poller needs from the page (the real document, or a stand-in in tests). */
export type PageVisibility = {
  hidden(): boolean;
  /** Calls `fn` whenever visibility changes; returns the unsubscribe function. */
  onChange(fn: () => void): () => void;
};

export const documentVisibility: PageVisibility = {
  hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  onChange(fn) {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  },
};

/**
 * Runs `tick` now and then every `ms` while the page is visible; while it is hidden nothing runs and no timer is
 * set. `ms` may be a function, asked after each round (a poll that speeds up and backs off). Returns the stop function.
 */
export function startVisiblePoll(tick: () => unknown, ms: number | (() => number), page: PageVisibility = documentVisibility): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = stopped || page.hidden() ? null : setTimeout(run, typeof ms === "function" ? ms() : ms);
  };
  const run = async () => {
    timer = null;
    if (stopped || page.hidden() || running) return;
    running = true;
    try {
      await tick();
    } catch {
      // The next round tries again.
    } finally {
      running = false;
      schedule();
    }
  };
  const off = page.onChange(() => {
    if (page.hidden()) {
      if (timer) clearTimeout(timer);
      timer = null;
    } else if (!running) void run();
  });
  void run();
  return () => {
    stopped = true;
    off();
    if (timer) clearTimeout(timer);
  };
}

/**
 * `startVisiblePoll` for a component: `tick` may change between renders; `ms` null pauses. A function `ms` is
 * read after each round (it may change between renders too), so the poll adapts without restarting. A new
 * `restartKey` asks at once and starts the waits again (a popup that opened, say).
 */
export function useVisiblePoll(tick: () => unknown, ms: number | null | (() => number), restartKey?: unknown): void {
  const latest = useRef(tick);
  const interval = useRef(ms);
  useEffect(() => {
    latest.current = tick;
    interval.current = ms;
  });
  const fixed = typeof ms === "function" ? "adaptive" : ms;
  useEffect(() => {
    if (fixed === null) return;
    return startVisiblePoll(
      () => latest.current(),
      fixed === "adaptive" ? () => (typeof interval.current === "function" ? interval.current() : (interval.current ?? 60_000)) : fixed,
    );
  }, [fixed, restartKey]);
}
