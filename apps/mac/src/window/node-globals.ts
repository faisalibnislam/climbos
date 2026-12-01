import { installNodeGlobals } from "@climbos/platform/globals";
import { netFetch } from "./net";

// Node's globals for the worker's packages (docs/mac-architecture-plan.md stage
// 5, step 2): Buffer and process.env, and a fetch whose outside requests go
// through the shell's HTTP plugin (a web view's own fetch is held to the page's
// origin rules; the page's own files keep the web view's fetch). Installed only
// when the worker's tasks load (tasks.ts), after the database is open: PGlite
// picks its file locations differently when a global `process` exists, and the
// window then held ~900 MB instead of ~240.

let installed = false;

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
    return own(url) ? pageFetch(input, init) : netFetch(input, init);
  }) as typeof fetch;
}
