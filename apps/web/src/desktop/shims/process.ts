// A minimal `process` for shared code and packages that touch it at load time
// (undici via @climbos/leads reads process.versions). Imported first by main.tsx.
// process.env.* reads are replaced at build time (vite.desktop.config.ts).
const g = globalThis as unknown as { process?: Record<string, unknown> };
g.process ??= {
  env: {},
  versions: {},
  version: "",
  platform: "browser",
  arch: "",
  browser: true,
  cwd: () => "/",
  emitWarning: () => {},
  nextTick: (fn: (...a: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => fn(...args)),
  on: () => {},
};
export {};
