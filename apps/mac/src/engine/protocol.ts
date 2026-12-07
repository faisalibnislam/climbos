// Messages between the app (Tauri shell and UI) and the engine process.
// One JSON object per line on the engine's stdin and stdout; no local port is
// opened (docs/Plan.md 10.4b). Shared by the engine and the UI (types only).

/** What the sync indicator shows (docs/Plan.md 10.5). */
export type SyncState =
  /** No sync service configured yet: everything is saved on this Mac. */
  | { kind: "not_set_up"; pending: number }
  | { kind: "synced"; at: number }
  | { kind: "syncing"; done: number; total: number; label: string }
  | { kind: "offline"; pending: number }
  | { kind: "retrying"; pending: number; attempt: number; nextAt: number; lastError: string }
  | { kind: "attention"; rejected: number; reason: string }
  | { kind: "update_required"; minimum: string }
  | { kind: "signed_out" };

export type LaunchStep = "starting" | "opening_workspace" | "updating_database" | "needs_signin" | "signing_in" | "joining_team" | "starting_web" | "ready";

/**
 * What launch is doing right now, for the launch screen's bar and details
 * (owner rule: always say what's slow). On the sign-in screen (`needs_signin`),
 * `notice` says why (signed out, team not set up, an error) and `notInvited`
 * is the Google email that has no invite. `error` is set once start-up has
 * stopped (the `launch` request's answer; the `error` event says it too).
 */
export type LaunchProgress = { step: LaunchStep; detail?: string; done?: number; total?: number; /** "bytes": done and total are bytes, shown in MB. */ unit?: "bytes"; notice?: string; notInvited?: string; error?: string; /** This Mac's person was removed from their team and the team's data erased (sync/wipe.rs). */ removed?: RemovedNotice };
export type RemovedNotice = { title: string; detail: string; erased: boolean; by: string };

export type LocalUser = { id: string; email: string; name: string };

export type EngineStatus = {
  version: string;
  dataDir: string;
  databasePath: string;
  databaseBytes: number;
  pendingChanges: number;
  startedAt: number;
  helpers: { name: string; pid: number; startedAt: number }[];
  baseUrl: string | null;
  user: LocalUser | null;
};

export type EngineEvent =
  | ({ event: "launch" } & LaunchProgress)
  | { event: "ready"; status: EngineStatus }
  | { event: "sync"; state: SyncState }
  | { event: "error"; message: string }
  /** The shell brings the window back to its own page (the sign-in screen), away from the web app. */
  | { event: "show_launch" }
  /** The shell brings the climbOS window to the front (after signing in in the browser). */
  | { event: "focus" }
  /**
   * For the shell only (window mode with the desktop bundle, stage 5 step 1): where the bundle is, its pages' Content
   * Security Policy, and the RPCs this engine answers itself; the shell serves the bundle on climbos:// with these.
   */
  | { event: "app_ui"; root: string; csp: string; rpc: string[] };

/** Ids are numbers from the launch page; the shell's own requests (`app.request`) use strings starting "app-", answered alike. */
export type EngineRequest = { id: number; method: string; params?: unknown };
export type EngineResponse = { id: number; result?: unknown; error?: string };

/** Anything the engine writes to stdout. */
export type EngineMessage = EngineEvent | EngineResponse;

export function isResponse(m: EngineMessage): m is EngineResponse {
  return "id" in m;
}
