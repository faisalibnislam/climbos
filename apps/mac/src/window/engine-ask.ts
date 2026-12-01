import { shell } from "./shell";

// Questions from this window to the Node engine, for what only the engine holds until it goes
// (stage 5): the Directory's domain for a company name, asked by enrichment here. The question goes
// as a bridge event (`engine.ask`), the answer comes back as the engine's `window.answer` request
// (bridge.ts). Unanswered questions fail after `timeoutMs`.

const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
let next = 1;

export function askEngine<T>(method: string, params: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
  const id = `ask${next++}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`The engine didn't answer ${method} in time.`));
    }, timeoutMs);
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    shell.bridgeEvent({ topic: "engine.ask", id, method, params }).catch((e: unknown) => {
      clearTimeout(timer);
      waiting.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

/** The engine's answer (bridge.ts `window.answer`). */
export function engineAnswered(p: { id: string; result?: unknown; error?: string | null }): void {
  const w = waiting.get(p.id);
  if (!w) return;
  waiting.delete(p.id);
  clearTimeout(w.timer);
  if (p.error) w.reject(new Error(p.error));
  else w.resolve(p.result ?? null);
}
