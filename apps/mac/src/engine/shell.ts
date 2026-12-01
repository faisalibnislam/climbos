import { randomBytes } from "node:crypto";
import type { Handler } from "./rpc";

// Requests from the engine to the Tauri shell, over the same stdin/stdout
// lines as everything else (rpc.ts, docs/mac-architecture-plan.md stage 1).
//
//   engine → shell (stdout): {"event":"shell","requestId":"…","command":"render_page","params":{…}}
//   shell → engine (stdin):  method "shell.result" {requestId, result} or {requestId, error}
//   shell → engine (stdin):  method "shell.event"  {topic, …} (mDNS found/lost, streamed)
//
// The shell answers these itself; they never reach the window.

export type ShellEvent = Record<string, unknown> & { topic: string };

export type ShellClient = {
  /** False when the engine runs without the Tauri shell (tests, a bare `node dist-engine/main.mjs`). */
  readonly available: boolean;
  request<T = unknown>(command: string, params?: unknown, timeoutMs?: number): Promise<T>;
  /** Subscribes to streamed shell events of one topic; returns the unsubscribe function. */
  on(topic: string, handler: (event: ShellEvent) => void): () => void;
  /** The engine RPC methods the shell calls back on (spread into serveRpc's handlers). */
  readonly handlers: Record<string, Handler>;
  /** Fails every request still waiting, and every later one (the engine is stopping, or the app has gone). */
  close(reason?: string): void;
};

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export function createShellClient(write: (line: string) => void, available: boolean): ShellClient {
  const pending = new Map<string, Pending>();
  const listeners = new Map<string, Set<(e: ShellEvent) => void>>();
  let closed: string | null = null;

  const settle = (requestId: string, error: string | null, result?: unknown) => {
    const p = pending.get(requestId);
    if (!p) return;
    pending.delete(requestId);
    clearTimeout(p.timer);
    if (error !== null) p.reject(new Error(error));
    else p.resolve(result);
  };

  return {
    available,
    request<T>(command: string, params: unknown = {}, timeoutMs = 30_000): Promise<T> {
      if (!available) return Promise.reject(new Error("climbOS isn't running inside its app window, so the app can't do this."));
      if (closed) return Promise.reject(new Error(closed));
      const requestId = randomBytes(8).toString("hex");
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => settle(requestId, `The app didn't answer ${command} in time.`), timeoutMs);
        timer.unref?.();
        pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
        write(`${JSON.stringify({ event: "shell", requestId, command, params })}\n`);
      });
    },
    on(topic, handler) {
      let set = listeners.get(topic);
      if (!set) listeners.set(topic, (set = new Set()));
      set.add(handler);
      return () => void set.delete(handler);
    },
    handlers: {
      "shell.result": (p) => {
        const { requestId, result, error } = (p ?? {}) as { requestId?: string; result?: unknown; error?: string | null };
        if (requestId) settle(requestId, typeof error === "string" ? error : null, result);
        return null;
      },
      "shell.event": (p) => {
        const event = (p ?? {}) as ShellEvent;
        for (const handler of listeners.get(event.topic) ?? []) {
          try {
            handler(event);
          } catch {
            // One listener's mistake doesn't stop the others.
          }
        }
        return null;
      },
    },
    close(reason = "climbOS is stopping.") {
      closed ??= reason;
      for (const id of [...pending.keys()]) settle(id, reason);
    },
  };
}
