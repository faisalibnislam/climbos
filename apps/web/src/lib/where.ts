"use client";
// Where a page belongs: a test report or live test says which project (website) it is part of, so the sidebar can keep that project's row lit and the page can link back to it.
import { useEffect, useSyncExternalStore } from "react";

export const projectHref = (host: string) => `/app/projects/${encodeURIComponent(host)}`;

/** Is the sidebar row for this host the current page: its project page, or a test or comparison that belongs to it. */
export const projectActive = (path: string, host: string, belongsTo: string | null) => path === projectHref(host) || (belongsTo !== null && belongsTo === host);

let current: string | null = null;
const listeners = new Set<() => void>();
const set = (host: string | null) => { if (current !== host) { current = host; listeners.forEach((l) => l()); } };
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };

/** The page being shown says it is part of this project, for as long as it is shown. */
export function useBelongsTo(host: string | undefined) {
  useEffect(() => {
    if (!host) return;
    set(host);
    return () => { if (current === host) set(null); };
  }, [host]);
}
/** The project the page being shown belongs to, if it says so. */
export const useBelonging = () => useSyncExternalStore(subscribe, () => current, () => null);
