// Async server components in the window.
//
// Next.js renders `async function Page()` and other async components on the
// server. React can't render an async component in the browser, so the
// desktop bundle's JSX runtime (./jsx-runtime.ts) wraps every async function
// component in AsyncServer: it calls the function once per distinct props,
// suspends until its element tree is ready (the nearest <Suspense> fallback
// shows, as when the server streams), then renders that tree. A refresh or a
// navigation reloads it in the background (src/desktop/data/cache.ts).
//
// Props that are React elements (children, slots) or functions are passed to
// the component as stable "holes" that always render or call the current
// value, so an async layout keeps showing the current page.
import { createElement, isValidElement, useLayoutEffect, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { hasLoad, useLoad } from "../data/cache";

const AsyncFunction = (async () => {}).constructor;

export function isAsyncComponent(type: unknown): type is (props: Record<string, unknown>) => Promise<ReactNode> {
  return typeof type === "function" && type instanceof AsyncFunction;
}

type Store = { props: Record<string, unknown>; listeners: Set<() => void> };
const stores = new Map<string, Store>();
/**
 * Each distinct set of props (every company page, filter or cursor visited) makes a store holding its props, page
 * elements included. Past this many, stores whose load the cache has let go and that nothing on screen reads are
 * dropped (oldest first), so a long session doesn't keep every page it ever showed.
 */
let maxStores = 400;

function pruneStores(): void {
  for (const [k, s] of stores) {
    if (stores.size <= maxStores) break;
    if (s.listeners.size === 0 && !hasLoad(k)) stores.delete(k);
  }
}

/** For tests: how many stores there are, and a smaller limit. */
export const storeCount = (): number => stores.size;
export function limitStores(n: number): void {
  maxStores = n;
}
const wrappers = new WeakMap<object, ComponentType<Record<string, unknown>>>();
const fnIds = new WeakMap<object, number>();
let nextFnId = 0;

function Hole({ store, name }: { store: Store; name: string }) {
  const value = useSyncExternalStore(
    (l) => {
      store.listeners.add(l);
      return () => store.listeners.delete(l);
    },
    () => store.props[name],
    () => store.props[name],
  );
  return (value ?? null) as ReactNode;
}

/** What a hole holds, by kind only ("<Outlet>", "fn"), so two uses of one component with different slots don't share a load. */
function shapeOf(v: unknown): string {
  if (typeof v === "function") return "fn";
  if (Array.isArray(v)) return `[${v.map(shapeOf).join(",")}]`;
  if (isValidElement(v)) {
    const t = v.type as string | { displayName?: string; name?: string };
    const name = typeof t === "string" ? t : (t?.displayName ?? t?.name ?? "?");
    return `<${name}${v.key != null ? `#${v.key}` : ""}>`;
  }
  return stableKey(v);
}

function hasElement(v: unknown): boolean {
  if (isValidElement(v)) return true;
  if (Array.isArray(v)) return v.some(hasElement);
  return false;
}

/** Promises from the router carry their value (src/desktop/routes.tsx resolved()), so params count in the key. */
export function stableKey(v: unknown, seen = new WeakSet<object>()): string {
  if (v === undefined) return "u";
  if (v === null || typeof v === "number" || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "function" || typeof v === "symbol") return "f";
  if (v instanceof Date) return `d${v.toISOString()}`;
  if (v instanceof Promise) return "__value" in v ? `p${stableKey((v as { __value: unknown }).__value, seen)}` : "p?";
  if (isValidElement(v)) return "e";
  if (typeof v !== "object") return "?";
  if (seen.has(v)) return "c";
  seen.add(v);
  if (Array.isArray(v)) return `[${v.map((x) => stableKey(x, seen)).join(",")}]`;
  if (v instanceof Map) return `M${stableKey([...v.entries()], seen)}`;
  if (v instanceof Set) return `S${stableKey([...v.values()], seen)}`;
  if (v instanceof URLSearchParams) return `Q${v.toString()}`;
  return `{${Object.keys(v)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableKey((v as Record<string, unknown>)[k], seen)}`)
    .join(",")}}`;
}

/** The async component as a client component (memoised per function, so its identity is stable for React). */
export function asyncServer<T>(type: T): T {
  if (!isAsyncComponent(type)) return type;
  const existing = wrappers.get(type);
  if (existing) return existing as T;
  let id = fnIds.get(type);
  if (id === undefined) fnIds.set(type, (id = nextFnId++));
  const fnId = id;
  const fn = type;
  function AsyncServer(props: Record<string, unknown>) {
    // Keyed by the function and its props (not the tree position: React gives a component that suspends before it
    // first shows a new id on every try). Two uses with the same props share one load, which is the same data.
    const holes: string[] = [];
    const keyed: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (typeof v === "function" || hasElement(v)) holes.push(k);
      else keyed[k] = v;
    }
    const key = `${fnId}|${fn.name}|${holes.map((h) => `${h}=${shapeOf(props[h])}`).join(",")}|${stableKey(keyed)}`;
    let store = stores.get(key);
    if (!store) {
      stores.set(key, (store = { props, listeners: new Set() }));
      if (stores.size > maxStores) pruneStores();
    }
    // The holes read the latest props; set here so the first render already has them.
    store.props = props;
    const s = store;
    const node = useLoad(key, () => {
      const call: Record<string, unknown> = { ...keyed };
      for (const h of holes) {
        call[h] = typeof props[h] === "function" ? (...args: unknown[]) => (s.props[h] as (...a: unknown[]) => unknown)(...args) : createElement(Hole, { store: s, name: h });
      }
      return fn(call);
    });
    useLayoutEffect(() => {
      for (const l of s.listeners) l();
    });
    return node;
  }
  AsyncServer.displayName = `Async(${fn.name || "component"})`;
  wrappers.set(type, AsyncServer as ComponentType<Record<string, unknown>>);
  return AsyncServer as T;
}
