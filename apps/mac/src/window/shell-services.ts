import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ShellClient, ShellEvent } from "../engine/shell";

// The shell's services for the background window's tasks (stage 5, step 4): the page reader,
// the local models and the Directory's DuckDB, through one command (`bg_shell`, background.rs),
// answered by the same Rust code that answers the engine's `{"event":"shell"}` lines (lib.rs
// `shell_command`). Shaped as the engine's ShellClient, so the engine's own adapters
// (page-reader.ts, models/service.ts, directory/overture.ts) work here unchanged.

const listeners = new Map<string, Set<(e: ShellEvent) => void>>();
let listening: Promise<unknown> | null = null;

function listenOnce(): void {
  listening ??= listen<ShellEvent>("climbos://shell-event", (e) => {
    for (const h of listeners.get(e.payload.topic) ?? []) {
      try {
        h(e.payload);
      } catch {
        // A listener's own error stays with it.
      }
    }
  }).catch(() => (listening = null));
}

export function windowShellClient(): ShellClient {
  return {
    available: true,
    request<T = unknown>(command: string, params: unknown = {}, timeoutMs = 120_000): Promise<T> {
      const call = invoke<T>("bg_shell", { command, params: params ?? {} });
      if (!Number.isFinite(timeoutMs) || timeoutMs >= 2 ** 31 - 1) return call;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The app didn't answer ${command} within ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
      });
      return Promise.race([call, late]).finally(() => clearTimeout(timer));
    },
    on(topic, handler) {
      listenOnce();
      let set = listeners.get(topic);
      if (!set) listeners.set(topic, (set = new Set()));
      set.add(handler);
      return () => void set.delete(handler);
    },
    handlers: {},
    close() {},
  };
}
