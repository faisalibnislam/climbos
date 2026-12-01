// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// The Node globals the packages read, for the Mac app's background window:
// Buffer (buffer.ts), process.env (the settings the Node engine passes the
// worker), process.nextTick and setImmediate. Installed once before the worker's
// code runs; never replaces a global that exists (Node keeps its own).

import { PlatformBuffer } from "./buffer";

type Env = Record<string, string | undefined>;
type ProcessLike = { env: Env; nextTick(fn: (...a: unknown[]) => void, ...args: unknown[]): void; platform: string; versions: Record<string, string>; cwd(): string; emitWarning(w: string): void };

export function installNodeGlobals(env: Env): void {
  const g = globalThis as unknown as { Buffer?: unknown; process?: ProcessLike; setImmediate?: unknown; global?: unknown };
  g.Buffer ??= PlatformBuffer;
  g.global ??= globalThis;
  g.setImmediate ??= (fn: (...a: unknown[]) => void, ...args: unknown[]) => setTimeout(() => fn(...args), 0);
  if (!g.process) {
    g.process = {
      env: { ...env },
      nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
      platform: "darwin",
      versions: {},
      cwd: () => "/",
      emitWarning: (w) => console.warn(w),
    };
  } else {
    Object.assign(g.process.env, env);
  }
}

/** Replaces the window's settings (a new team key after joining, say). */
export function setProcessEnv(env: Env): void {
  const p = (globalThis as unknown as { process?: ProcessLike }).process;
  if (p) Object.assign(p.env, env);
}
