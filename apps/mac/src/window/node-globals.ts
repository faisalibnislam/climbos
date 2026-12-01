import { installNodeGlobals } from "@climbos/platform/globals";
import { netFetch } from "./net";

// Imported first by background.ts, before any module that reads Node's
// globals at load time: Buffer and process.env for the worker's packages
// (docs/mac-architecture-plan.md stage 5, step 2), and a fetch whose outside
// requests go through the shell's HTTP plugin (a web view's own fetch is held
// to the page's origin rules). The page's own files (tauri://, the dev server)
// keep the web view's fetch.

installNodeGlobals({});

const pageFetch = globalThis.fetch.bind(globalThis);
const own = (url: string) => url.startsWith(location.origin) || !/^https?:\/\//i.test(url);
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  return own(url) ? pageFetch(input, init) : netFetch(input, init);
}) as typeof fetch;
