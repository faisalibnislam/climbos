// The desktop bundle's request cache and refresh.
//
// On the server, React's cache() remembers a call for one request, and
// router.refresh() / revalidatePath() re-render the page with fresh data. In
// the window:
// - cache(fn) remembers each call until the next navigation or refresh (the
//   build swaps React's cache() for this one in shared server code);
// - refreshData() forgets those, re-runs the open page's loaders and reloads
//   every useLoad() value in the background, keeping what's on screen until
//   the new data arrives.
import { useSyncExternalStore } from "react";
import { announceDataChanged, REFRESH_REQUEST_EVENT } from "@/lib/data-changed";

type Router = { invalidate: () => Promise<unknown>; navigate?: (options: never) => Promise<unknown> };
let router: Router | null = null;

/** Called once by the app (src/desktop/main.tsx). */
export function attachRouter(r: Router): void {
  router = r;
}

/** Follows a redirect an action threw (its TanStack redirect options), replacing the current entry unless it asks for a push. */
export function followRedirect(options: Record<string, unknown>): void {
  if (router?.navigate) void router.navigate({ replace: true, ...options } as never);
  else if (typeof options.href === "string") window.location.assign(options.href);
}

// ---- cache(): per navigation ----

type Node = { value?: { v: unknown }; prim: Map<unknown, Node>; obj: WeakMap<object, Node> };
const newNode = (): Node => ({ prim: new Map(), obj: new WeakMap() });
let roots = new WeakMap<object, Node>();

/** React's cache() for the window: one call per distinct arguments until the next navigation or refresh. Failed promises aren't kept. */
export function cache<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return (...args: A): R => {
    let node: Node = roots.get(fn) ?? newNode();
    roots.set(fn, node);
    for (const a of args) {
      const isObj = (typeof a === "object" && a !== null) || typeof a === "function";
      const map: Map<unknown, Node> = isObj ? (node.obj as unknown as Map<unknown, Node>) : node.prim;
      let next: Node | undefined = map.get(a);
      if (!next) map.set(a, (next = newNode()));
      node = next;
    }
    if (node.value) return node.value.v as R;
    const v = fn(...args);
    const holder: Node = node;
    holder.value = { v };
    if (v instanceof Promise) v.catch(() => (holder.value = undefined));
    return v;
  };
}

/** Forget every cache() result (a navigation started, or something changed). */
export function clearRequestCache(): void {
  roots = new WeakMap();
}

// ---- useLoad(): data inside a page, for what were async server components ----

type Entry = { status: "pending" | "done" | "error"; promise: Promise<void>; value?: unknown; error?: unknown; fn: () => Promise<unknown>; loading: boolean; generation: number };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const MAX_ENTRIES = 400;
let version = 0;
/** Bumped on every navigation: values from before are shown at once and reloaded in the background. */
let generation = 0;

function notify() {
  version++;
  for (const l of listeners) l();
}

function start(key: string, fn: () => Promise<unknown>, previous?: Entry): Entry {
  const entry: Entry = previous ?? { status: "pending", promise: Promise.resolve(), fn, loading: true, generation };
  entry.fn = fn;
  entry.loading = true;
  entry.generation = generation;
  entry.promise = fn().then(
    (value) => {
      entry.status = "done";
      entry.value = value;
      entry.error = undefined;
      entry.loading = false;
      notify();
    },
    (error: unknown) => {
      // A background reload that fails keeps the old value on screen.
      if (entry.status !== "done") {
        entry.status = "error";
        entry.error = error;
      }
      entry.loading = false;
      notify();
    },
  );
  entries.delete(key);
  entries.set(key, entry);
  if (entries.size > MAX_ENTRIES) {
    for (const [k, e] of entries) {
      if (entries.size <= MAX_ENTRIES) break;
      if (!e.loading) entries.delete(k);
    }
  }
  return entry;
}

/**
 * The value of an async load inside a component, suspending the first time
 * (wrap it in <Suspense> with the same fallback the server page used). Keyed:
 * the same key shares one load. After a navigation or refreshData() the last
 * value shows at once and reloads in the background.
 *
 *   const week = useLoad(["this-week", workspaceId], () => loadThisWeek(workspaceId));
 */
export function useLoad<T>(key: readonly unknown[] | string, fn: () => Promise<T>): T {
  useSyncExternalStore(subscribe, () => version, () => version);
  const k = typeof key === "string" ? key : JSON.stringify(key);
  let entry = entries.get(k);
  if (!entry) entry = start(k, fn);
  else if (entry.status === "done" && !entry.loading && entry.generation < generation) start(k, fn, entry);
  if (entry.status === "pending") throw entry.promise;
  if (entry.status === "error") {
    const error = entry.error;
    // Let a retry (the error boundary's Try again) load again.
    entries.delete(k);
    throw error;
  }
  return entry.value as T;
}

/** Whether a useLoad() value for `key` is still kept (runtime/async-server.ts lets its props go when not). */
export function hasLoad(key: string): boolean {
  return entries.has(key);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** A navigation started: forget cache() results; useLoad() values reload when next shown. */
export function navigationStarted(): void {
  clearRequestCache();
  generation++;
}

/** Re-run the open page's loaders and reload every useLoad() value (Next's router.refresh() and revalidatePath()). */
let queued: Promise<void> | null = null;
/** The refresh in flight (queued or reloading), until what's on screen has its new data. */
let inflight: Promise<void> | null = null;
export function refreshData(): Promise<void> {
  // Several revalidatePath() calls in one action make one refresh.
  if (queued) return queued;
  const run: Promise<void> = Promise.resolve().then(async () => {
    queued = null;
    clearRequestCache();
    // Whatever is on screen re-renders and reloads in the background (useLoad sees the older generation).
    generation++;
    notify();
    // Components that keep data in their own state reload too (lib/data-changed.ts: Find, the bell, …).
    announceDataChanged({ source: "refresh" });
    await router?.invalidate();
  });
  queued = run;
  const settled = run
    .then(async () => {
      // The re-render starts the useLoad() reloads; wait for those that are loading (at most 5 s).
      await new Promise((r) => setTimeout(r, 0));
      const loading = [...entries.values()].filter((e) => e.loading).map((e) => e.promise);
      await Promise.race([Promise.all(loading), new Promise((r) => setTimeout(r, 5_000))]);
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflight === settled) inflight = null;
    });
  inflight = settled;
  return run;
}

/**
 * Resolves once the refresh in flight (if any) has put its new data on screen. desktopAction() waits for it, so an
 * action's transition ends with the fresh values: useOptimistic doesn't snap back to the old value in between
 * (as Next applies the refreshed page inside the action's transition).
 */
export function refreshSettled(): Promise<void> {
  return inflight ?? Promise.resolve();
}

/** For tests. */
export function resetDesktopCache(): void {
  entries.clear();
  queued = null;
  inflight = null;
  clearRequestCache();
}

// Code without a router (the sync icon, when teammates' changes arrive) asks for a refresh with an event.
if (typeof window !== "undefined") window.addEventListener(REFRESH_REQUEST_EVENT, () => void refreshData());

// Inspect loads from the window's developer tools: __climbosLoads.
if (typeof window !== "undefined") (window as unknown as { __climbosLoads: unknown }).__climbosLoads = entries;
