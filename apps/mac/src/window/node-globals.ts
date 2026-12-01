import { installNodeGlobals } from "@climbos/platform/globals";
import { netFetch } from "./net";

// Node's globals for the worker's packages (docs/mac-architecture-plan.md stage
// 5, step 2): Buffer and process.env, and a fetch whose outside requests go
// through the shell's HTTP plugin (a web view's own fetch is held to the page's
// origin rules; the page's own files keep the web view's fetch). Installed only
// when the worker's tasks load (tasks.ts), after the database is open, so
// nothing at start-up (PGlite's environment checks included) sees them.

let installed = false;
let internal: { prefix: string; handle: (request: Request) => Promise<Response> } | null = null;

/**
 * Requests to `origin` (the engine's ENGINE_INTERNAL_URL, the worker's SUPABASE_URL in window mode) are answered by
 * `handle` in this window instead of going out: the window owns the database, so journeys' REST and storage calls
 * never leave it.
 */
export function routeInternal(origin: string, handle: (request: Request) => Promise<Response>): void {
  internal = { prefix: `${origin.replace(/\/+$/, "")}/`, handle };
}

export function installWorkerGlobals(): void {
  if (installed) return;
  installed = true;
  installNodeGlobals({});
  // Only in the window (tests run this module under Node, where fetch is Node's own).
  if (typeof location === "undefined") return;
  const pageFetch = globalThis.fetch.bind(globalThis);
  const own = (url: string) => url.startsWith(location.origin) || !/^https?:\/\//i.test(url);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (internal && url.startsWith(internal.prefix)) return internal.handle(new Request(input, init));
    return own(url) ? pageFetch(input, init) : netFetch(input, init);
  }) as typeof fetch;
}
