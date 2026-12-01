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
 * set. Returns the stop function.
 */
export function startVisiblePoll(tick: () => unknown, ms: number, page: PageVisibility = documentVisibility): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = stopped || page.hidden() ? null : setTimeout(run, ms);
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

/** `startVisiblePoll` for a component: `tick` may change between renders; `ms` null pauses. */
export function useVisiblePoll(tick: () => unknown, ms: number | null): void {
  const latest = useRef(tick);
  useEffect(() => {
    latest.current = tick;
  });
  useEffect(() => {
    if (ms === null) return;
    return startVisiblePoll(() => latest.current(), ms);
  }, [ms]);
}
