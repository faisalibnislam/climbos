import { invoke } from "@tauri-apps/api/core";
import type { Caller } from "../engine/local-supabase/gateway";
import type { LaunchProgress, LocalUser, SyncState } from "../engine/protocol";
import type { Team } from "../engine/sync/team-core";
import { shell } from "./shell";
import { forwardArrivals } from "../engine/sync/arrivals";

// Team sync, sign-in and the launch steps in Rust (src-tauri/src/runtime/, docs/native-rust-plan.md Phase 3). In
// "rust" mode (the default on native PostgreSQL; CLIMBOS_SYNC_RUNTIME=window keeps the TypeScript) this window keeps
// its database, gateway and jobs, and asks the Rust runtime for the team, the person, the sending lease and the
// sync, team and device endpoints. The runtime's launch steps, person and sync state arrive as climbos://rt events and
// go on to the engine as before (runtime.ts events).

type RtStatus = {
  mode: "rust" | "window";
  started: boolean;
  launch?: LaunchProgress;
  user?: LocalUser | null;
  team?: { teamId: string; deviceId: string; isSender: boolean } | null;
  relayTeam?: (Team & { relayUrl: string }) | null;
  sync?: SyncState;
  pending?: number;
  sendingHere?: boolean;
  leaseHolder?: string | null;
  teammatesOnline?: number;
  cloud?: { lastOk: number | null; error: string | null };
  keys?: { connectionsKey: string; unsubscribeSecret: string };
  relayUrl?: string;
};

type RtEvent = { topic: "launch" | "user" | "sync" | "team" | "started"; [k: string]: unknown };

const call = <T>(command: string, params: Record<string, unknown> = {}) => invoke<T>("rt_call", { command, params });

export type RustRuntime = {
  status(): RtStatus;
  team(): Team | null;
  user(): LocalUser | null;
  relayUrl(): string;
  syncState(): SyncState;
  holdsLease(): boolean;
  /** Asks the relay for the lease now (the job runner's cron gate). */
  leaseTick(): Promise<boolean>;
  localApi(method: string, path: string, body: unknown, caller: Caller): Promise<{ status: number; body: unknown } | null>;
  startSignIn(): Promise<LaunchProgress>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  retrySync(): Promise<SyncState>;
  noteArrived(count: number): void;
  /** This window's gateway and jobs are up: the launch screen may open the interface once it's "ready". */
  windowStarted(): void;
  stop(): void;
};

/** null: this Mac runs team sync and sign-in in this window (window mode). Otherwise waits until the Rust runtime has started. */
export async function connectRustRuntime(events: { launch(p: LaunchProgress): void; sync(s: SyncState): void; user(u: LocalUser | null): void }): Promise<RustRuntime | null> {
  const mode = await call<{ mode: string }>("mode").catch(() => ({ mode: "window" }));
  if (mode.mode !== "rust") return null;
  let status: RtStatus = { mode: "rust", started: false };
  const refresh = async () => void (status = await call<RtStatus>("status"));
  const off = await shell.on<RtEvent>("climbos://rt", (e) => {
    if (e.topic === "launch") {
      const { topic: _t, ...p } = e;
      status.launch = p as unknown as LaunchProgress;
      events.launch(status.launch);
    } else if (e.topic === "user") {
      status.user = (e.user as LocalUser | null) ?? null;
      events.user(status.user);
    } else if (e.topic === "sync") {
      status.sync = e.state as SyncState;
      events.sync(status.sync);
    }
    // Everything else (team, lease, started): read again.
    void refresh().catch(() => {});
  });
  // Started: the team, keys and person are settled (it writes local-keys.json, which this window reads next).
  for (let i = 0; !status.started; i++) {
    await refresh().catch(() => {});
    if (status.started) break;
    if (i % 50 === 49) console.log("[sync] waiting for team sync and sign-in to start (Rust)");
    await new Promise((r) => setTimeout(r, 100));
  }
  if (status.launch) events.launch(status.launch);
  events.user(status.user ?? null);
  if (status.sync) events.sync(status.sync);
  // The lease, pending count and teammates move without events: read every few seconds.
  const timer = setInterval(() => void refresh().catch(() => {}), 5000);
  console.log("[sync] team sync and sign-in run in Rust");
  // Rows that arrive here other than through sync (Directory changes) move the Rust sync center's "last applied".
  forwardArrivals((count) => void call("note_arrived", { count }).catch(() => {}));
  return {
    status: () => status,
    team: () => (status.relayTeam ? (({ relayUrl: _r, ...t }) => ({ ...t, ...(status.relayTeam!.relayUrl ? { relayUrl: status.relayTeam!.relayUrl } : {}) }))(status.relayTeam) : null),
    user: () => status.user ?? null,
    relayUrl: () => status.relayUrl ?? "https://sync.climbos.app",
    syncState: () => status.sync ?? { kind: "not_set_up", pending: 0 },
    holdsLease: () => status.sendingHere === true,
    async leaseTick() {
      const r = await call<{ holds: boolean }>("lease").catch(() => ({ holds: status.sendingHere === true }));
      status.sendingHere = r.holds;
      return r.holds;
    },
    localApi: (method, path, body, caller) => call<{ status: number; body: unknown } | null>("local_api", { method, path, body: body ?? null, caller }),
    startSignIn: () => call<LaunchProgress>("sign_in"),
    cancelSignIn: () => call<void>("cancel_sign_in"),
    signOut: () => call<void>("sign_out"),
    retrySync: () => call<SyncState>("retry_sync"),
    noteArrived: (count) => void call("note_arrived", { count }).catch(() => {}),
    windowStarted: () => void call("window_started").catch(() => {}),
    stop() {
      forwardArrivals(null);
      clearInterval(timer);
      off();
    },
  };
}
