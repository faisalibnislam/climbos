// undici in the desktop bundle: the packages' pinned fetch (@climbos/leads,
// @climbos/seo) is loaded with pages that never call it. Network work belongs
// to background jobs (the engine today, Tauri's HTTP plugin later); here it
// falls back to the window's fetch, which other sites' CORS rules will refuse.
/* eslint-disable @typescript-eslint/no-unused-vars -- the signatures match what callers pass */
export class Agent {
  constructor(_opts?: unknown) {}
  close(): Promise<void> {
    return Promise.resolve();
  }
  destroy(): Promise<void> {
    return Promise.resolve();
  }
}

export const fetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);
