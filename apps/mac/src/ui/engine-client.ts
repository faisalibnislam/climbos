import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isResponse, type EngineEvent, type EngineMessage } from "../engine/protocol";

// Talks to the engine through the Tauri shell: requests go out with
// `engine_send`, every line the engine prints comes back as an "engine" event.

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

let nextId = 1;
const pending = new Map<number, Pending>();
const listeners = new Set<(e: EngineEvent) => void>();
const exitListeners = new Set<(code: number | null) => void>();
let started = false;
/** Both listeners registered: an answer to a request sent before that would be lost. */
let listening: Promise<unknown> = Promise.resolve();

export function startEngineClient(): void {
  if (started) return;
  started = true;
  const engine = listen<string>("engine", ({ payload }) => {
    let msg: EngineMessage;
    try {
      msg = JSON.parse(payload) as EngineMessage;
    } catch {
      return;
    }
    if (isResponse(msg)) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
      return;
    }
    for (const fn of listeners) fn(msg);
  });
  const exit = listen<number | null>("engine-exit", ({ payload }) => {
    for (const p of pending.values()) p.reject(new Error("The engine stopped."));
    pending.clear();
    for (const fn of exitListeners) fn(payload);
  });
  listening = Promise.all([engine, exit]).catch(() => {});
}

export function onEngineEvent(fn: (e: EngineEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function onEngineExit(fn: (code: number | null) => void): () => void {
  exitListeners.add(fn);
  return () => exitListeners.delete(fn);
}

export async function request<T>(method: string, params?: unknown): Promise<T> {
  await listening;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    invoke("engine_send", { line: JSON.stringify({ id, method, params }) }).catch((e: unknown) => {
      pending.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

/** Restarts the engine (after it stopped, or from the launch screen's Retry). */
export function restartEngine(): Promise<void> {
  return invoke("engine_restart");
}
