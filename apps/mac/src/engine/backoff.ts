// Retry waits for sync (docs/Plan.md 10.5): 1 s, 2 s, 4 s ... capped at 60 s,
// with up to 20% jitter either way so several Macs don't retry in step.

export const MAX_RETRY_MS = 60_000;

/** Wait before retry number `attempt` (1-based). `random` is in [0, 1). */
export function retryDelayMs(attempt: number, random: number = Math.random()): number {
  const base = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.max(0, attempt - 1));
  const jitter = 1 + (random * 2 - 1) * 0.2;
  return Math.min(MAX_RETRY_MS, Math.round(base * jitter));
}
