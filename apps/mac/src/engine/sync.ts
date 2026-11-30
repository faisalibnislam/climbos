import { retryDelayMs } from "./backoff";
import type { SyncState } from "./protocol";

// The sync connection's state machine, behind the sync indicator
// (docs/Plan.md 10.5). The transport is injected, so this is testable and the
// Cloudflare and local-network transports (10.8) plug in later.

export type SyncTransport = {
  /** Connects and sends what's pending; resolves when everything is acknowledged. */
  syncOnce(report: (done: number, total: number) => void): Promise<void>;
};

export type SyncDeps = {
  transport: SyncTransport | null;
  pendingChanges: () => number;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export class SyncController {
  private state: SyncState;
  private attempt = 0;
  private timer: unknown = null;
  private running = false;
  private stopped = false;
  private listeners = new Set<(s: SyncState) => void>();
  private readonly deps: Required<Omit<SyncDeps, "transport">> & { transport: SyncTransport | null };

  constructor(deps: SyncDeps) {
    this.deps = {
      now: Date.now,
      random: Math.random,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...deps,
    };
    this.state = deps.transport ? { kind: "offline", pending: deps.pendingChanges() } : { kind: "not_set_up", pending: deps.pendingChanges() };
  }

  get current(): SyncState {
    return this.state;
  }

  onChange(fn: (s: SyncState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Starts syncing if a transport is set; otherwise just reports local-only. */
  start(): void {
    if (!this.deps.transport) {
      this.set({ kind: "not_set_up", pending: this.deps.pendingChanges() });
      return;
    }
    void this.run();
  }

  /** "Retry now": skips the wait. */
  retryNow(): void {
    if (this.timer) this.deps.clearTimer(this.timer);
    this.timer = null;
    this.start();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private async run(): Promise<void> {
    const transport = this.deps.transport;
    if (!transport || this.running || this.stopped) return;
    this.running = true;
    try {
      await transport.syncOnce((done, total) => this.set({ kind: "syncing", done, total, label: "changes" }));
      this.attempt = 0;
      // "Synced" only once the server has acknowledged every local change.
      if (this.deps.pendingChanges() === 0) this.set({ kind: "synced", at: this.deps.now() });
      else this.set({ kind: "offline", pending: this.deps.pendingChanges() });
    } catch (e) {
      this.attempt += 1;
      const wait = retryDelayMs(this.attempt, this.deps.random());
      this.set({
        kind: "retrying",
        pending: this.deps.pendingChanges(),
        attempt: this.attempt,
        nextAt: this.deps.now() + wait,
        lastError: e instanceof Error ? e.message : String(e),
      });
      if (!this.stopped) this.timer = this.deps.setTimer(() => void this.run(), wait);
    } finally {
      this.running = false;
    }
  }

  private set(next: SyncState): void {
    this.state = next;
    for (const fn of this.listeners) fn(next);
  }
}
