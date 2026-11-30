// What the Mac app's sync indicator says for each state (docs/Plan.md 10.5).
// The status is always written out, never shown by colour alone.

/** The engine's sync state (apps/mac/src/engine/protocol.ts). */
export type SyncState =
  | { kind: "not_set_up"; pending: number }
  | { kind: "synced"; at: number }
  | { kind: "syncing"; done: number; total: number; label: string }
  | { kind: "offline"; pending: number }
  | { kind: "retrying"; pending: number; attempt: number; nextAt: number; lastError: string }
  | { kind: "attention"; rejected: number; reason: string }
  | { kind: "update_required"; minimum: string }
  | { kind: "signed_out" };

export type SyncTone = "good" | "busy" | "warn" | "bad" | "quiet";
export type SyncAction = "retry" | "update" | "sign_in" | "open" | null;
export type SyncLabel = { text: string; detail: string; tone: SyncTone; action: SyncAction };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return plural(Math.round(h / 24), "day") + " ago";
}

export function syncLabel(state: SyncState, now: number): SyncLabel {
  switch (state.kind) {
    case "not_set_up":
      return {
        text: "Saved on this Mac",
        detail: state.pending > 0 ? `Sync isn't set up yet · ${plural(state.pending, "change")} waiting` : "Sync isn't set up yet",
        tone: "quiet",
        action: null,
      };
    case "synced":
      return { text: `Synced · ${ago(now - state.at)}`, detail: "Everything on this Mac matches climbOS", tone: "good", action: "open" };
    case "syncing":
      return {
        text: state.total > 0 ? `Syncing ${state.done.toLocaleString("en-US")} of ${plural(state.total, state.label.replace(/s$/, ""), state.label)}` : "Syncing",
        detail: "Keep working; changes are saved on this Mac first",
        tone: "busy",
        action: "open",
      };
    case "offline":
      return { text: `Offline · ${plural(state.pending, "change")} saved on this Mac`, detail: "They sync when this Mac is back online", tone: "warn", action: "retry" };
    case "retrying": {
      const wait = Math.max(0, Math.ceil((state.nextAt - now) / 1000));
      return { text: `Can't reach climbOS · retrying in ${wait} s`, detail: `${state.lastError} · attempt ${state.attempt}`, tone: "warn", action: "retry" };
    }
    case "attention":
      return { text: `${plural(state.rejected, "change")} wasn't accepted`, detail: state.reason, tone: "bad", action: "open" };
    case "update_required":
      return { text: "Update climbOS to keep syncing", detail: `This version is older than ${state.minimum}`, tone: "bad", action: "update" };
    case "signed_out":
      return { text: "Sign in again to sync", detail: "Changes stay on this Mac until then", tone: "warn", action: "sign_in" };
  }
}
