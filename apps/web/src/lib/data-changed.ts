"use client";

// "Something changed, reload what you show" (docs/action-results.md).
//
// Pages that read their data from loaders reload on router.refresh() (in the
// Mac window, refreshData()). Components that keep data in their own state
// (Leads › Find's results and person sheet, the bell, follow-up lists) don't,
// so an action that worked left them showing the old value until a reload.
// Every refresh now also announces a change here, and those components
// listen: after an action finishes, every view showing the record updates.
//
//   announceDataChanged({ source: "manual-run", directoryPersonIds: [42] })
//   useDataChanged((change) => reload(), [reload])

import { useEffect, useRef } from "react";

export const DATA_CHANGED_EVENT = "climbos:data-changed";

export type DataChange = {
  /** What changed it: "refresh", "manual-run", "sync", "assistant", … */
  source: string;
  /** Directory people the change touched, when known (Find reloads them). */
  directoryPersonIds?: number[];
};

/** Tells every listening view that data changed. Safe on the server (does nothing). */
export function announceDataChanged(change: DataChange): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<DataChange>(DATA_CHANGED_EVENT, { detail: change }));
}

/** Calls `onChange` whenever data changed (an action finished, a refresh, sync arrived). */
export function useDataChanged(onChange: (change: DataChange) => void): void {
  const ref = useRef(onChange);
  useEffect(() => {
    ref.current = onChange;
  });
  useEffect(() => {
    const on = (e: Event) => ref.current((e as CustomEvent<DataChange>).detail ?? { source: "refresh" });
    window.addEventListener(DATA_CHANGED_EVENT, on);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, on);
  }, []);
}

export const REFRESH_REQUEST_EVENT = "climbos:refresh-request";

/**
 * For code with no router at hand (the Mac window's sync icon): asks the Mac window to reload the open page's
 * loaders (desktop/data/cache.ts listens) and announces the change to views with their own state.
 */
export function requestRefresh(change: DataChange): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<DataChange>(REFRESH_REQUEST_EVENT, { detail: change }));
  announceDataChanged(change);
}

/** The Next.js router's refresh plus the announcement, for code that runs in both builds. */
export function refreshEverything(router: { refresh: () => void }, change: DataChange): void {
  router.refresh();
  // In the Mac window router.refresh() announces "refresh" itself; this one carries what changed.
  announceDataChanged(change);
}
