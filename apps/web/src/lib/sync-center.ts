// The Mac app's sync center (the sync icon beside the bell): the engine's
// status (apps/mac/src/engine/sync/center-core.ts, mirrored here) and what the
// icon and popup say about it. The words never rely on colour alone.

export type SyncOverall = "synced" | "syncing" | "waiting" | "failed" | "offline" | "paused" | "local";
export type TypeCount = { type: string; label: string; count: number };
export type Transfer = {
  id: string;
  kind: "sync_send" | "sync_receive" | "model" | "rank_file" | "directory" | "directory_snapshot";
  label: string;
  done: number;
  total: number | null;
  unit: "changes" | "bytes" | "percent";
  startedAt: number;
  detail: string | null;
  slow: string | null;
};
export type MacReport = { state: SyncOverall; waitingToSend: number; failed: number; relayOk: boolean | null; latencyMs: number | null; lastError: string | null; at: number };
export type MacStatus = {
  deviceId: string;
  name: string;
  thisMac: boolean;
  isSender: boolean;
  /** "cloud": the headless climbOS engine (Fly.io) that sends only while no Mac does. Older Macs leave it out. */
  kind?: "mac" | "cloud";
  /** Holds the team's sending lease right now (sends scheduled work). */
  sending?: boolean;
  nearby: boolean;
  lastContactAt: number | null;
  via: "this_mac" | "network" | "cloud" | null;
  version: string | null;
  paused: { until: number | null; byName: string | null } | null;
  report?: MacReport | null;
};
export type PauseState = { until: number | null; by: "you" | "admin"; byName: string | null };
export type Problem = { key: string; since: number; title: string; message: string; action: string };
export type BackupStatus = {
  lastCopyAt: number | null;
  bytes: number | null;
  nextRunAt: number | null;
  restore: { state: "ready" | "restoring" | "failed"; detail: string | null } | null;
  failingSince: number | null;
  error: string | null;
};
export type SharedWorkStatus = {
  thisMac: { doing: string | null; paused: { until: number | null; reason: string } | null };
  teammates: { deviceId: string; name: string; doing: string | null; paused: boolean }[];
  queue: { kind: string; label: string; count: number }[];
  doneThisWeek: number;
  canPause: boolean;
};
export type SyncCenterStatus = {
  at: number;
  state: SyncOverall;
  thisMac: { deviceId: string | null; name: string; version: string; isSender: boolean; sendingHere: boolean; leaseHolder: string | null };
  lastSyncedAt: number | null;
  send: { total: number; byType: TypeCount[] };
  /** lastAppliedAt: when rows from another Mac (or Directory changes) last arrived here; the window reloads its views when it moves. */
  receive: { inProgress: number; byType: TypeCount[]; lastCheckedAt: number | null; lastAppliedAt?: number | null };
  failed: { total: number; byType: TypeCount[] };
  /** Edits that lost to a teammate's edit of the same field made at the same time (1.5.10; optional for older engines). */
  conflicts?: { total: number; byType: TypeCount[] };
  relay: { reachable: boolean | null; lastOk: number | null; latencyMs: number | null; error: string | null; host: string };
  network: { on: boolean; nearby: number };
  macs: MacStatus[];
  transfers: Transfer[];
  paused: PauseState | null;
  problem: Problem | null;
  lastError: { message: string; at: number } | null;
  backup: BackupStatus | null;
  sharedWork: SharedWorkStatus | null;
  can: { seeDiagnostics: boolean; pauseOthers: boolean; pauseSharedWork: boolean };
};
/** One edit that lost to a teammate's edit of the same field made at the same time. `side` "theirs": a teammate's
 *  edit replaced one made here; "mine": this Mac's value stayed and the teammate's didn't apply. */
export type SyncConflict = {
  id: string;
  type: string;
  field: string;
  label: string | null;
  kept: string | null;
  lost: string | null;
  keptBy: string;
  lostBy: string;
  side: "theirs" | "mine";
  at: number;
  canRestore: boolean;
};
export type SyncItem = {
  origin: string;
  hlc: string;
  type: string;
  op: "upsert" | "delete";
  label: string | null;
  changedAt: number;
  byPerson: string | null;
  byMac: string;
  reason?: string;
  technical?: string;
};

const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${plural(Math.round(h / 24), "day")} ago`;
}

/** "for 20 min": how long a problem has lasted. */
export function lasted(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : plural(Math.round(h / 24), "day");
}

/** "3:00 PM", or "tomorrow at 8:00 AM", or "Dec 4 at 8:00 AM". */
export function clockTime(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  if (diff === 0) return time;
  if (diff === 1) return `tomorrow at ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} at ${time}`;
}

export function pausedUntil(p: { until: number | null }, now: number): string {
  return p.until === null ? "until you resume" : `until ${clockTime(p.until, now)}`;
}

/** "12 company changes and 3 notes" (the first three types, then the rest together). */
export function countsSentence(byType: TypeCount[], max = 3): string {
  const parts = byType.slice(0, max).map((t) => `${n(t.count)} ${t.label}`);
  const rest = byType.slice(max).reduce((x, t) => x + t.count, 0);
  if (rest) parts.push(`${n(rest)} other ${rest === 1 ? "change" : "changes"}`);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export type IconTone = "good" | "busy" | "warn" | "bad" | "quiet";
export type IconView = {
  glyph: "check" | "arrows" | "slash" | "pause";
  tone: IconTone;
  spinning: boolean;
  /** The amber count (waiting) or the red count (failed); null: no badge. */
  count: number | null;
  /** 0–100 for a big transfer's thin ring; null: no ring. */
  ring: number | null;
  /** The screen reader's label: the status in words. */
  label: string;
};

/** A transfer big enough for the ring: over 200 changes, or any download with a known size. */
const BIG = 200;

export function iconView(s: SyncCenterStatus): IconView {
  const sync = s.transfers.find((t) => t.kind === "sync_send" || t.kind === "sync_receive");
  const big = sync && sync.total !== null && sync.total > BIG ? sync : s.transfers.find((t) => t.kind !== "sync_send" && t.kind !== "sync_receive" && t.total);
  const ring = big && big.total ? Math.min(100, Math.round((big.done / big.total) * 100)) : null;
  const h = headline(s, s.at).title;
  switch (s.state) {
    case "synced":
      return { glyph: "check", tone: "good", spinning: false, count: null, ring, label: `Sync status: ${h}` };
    case "syncing":
      return { glyph: "arrows", tone: "busy", spinning: true, count: null, ring, label: `Sync status: ${h}` };
    case "waiting":
      return { glyph: "arrows", tone: "warn", spinning: false, count: s.send.total, ring, label: `Sync status: ${h}` };
    case "failed":
      return { glyph: "arrows", tone: "bad", spinning: false, count: s.failed.total || null, ring: null, label: `Sync status: ${h}. Needs you.` };
    case "offline":
      return { glyph: "slash", tone: "quiet", spinning: false, count: s.send.total || null, ring: null, label: `Sync status: ${h}` };
    case "paused":
      return { glyph: "pause", tone: "quiet", spinning: false, count: null, ring: null, label: `Sync status: ${h}` };
    case "local":
      return { glyph: "slash", tone: "quiet", spinning: false, count: null, ring: null, label: `Sync status: ${h}` };
  }
}

/** The popup's title and its one-line subtitle. */
export function headline(s: SyncCenterStatus, now: number): { title: string; subtitle: string } {
  const since = s.problem ? ` · for ${lasted(now - s.problem.since)}` : "";
  switch (s.state) {
    case "synced":
      return { title: "All synced", subtitle: s.lastSyncedAt ? `Last synced ${ago(now - s.lastSyncedAt)}` : "Everything here has reached your team" };
    case "syncing": {
      const t = s.transfers.find((x) => x.kind === "sync_send" || x.kind === "sync_receive");
      if (t) return { title: "Syncing", subtitle: t.detail ?? t.label };
      return { title: "Syncing", subtitle: "Connecting to the climbOS cloud" };
    }
    case "waiting":
      return { title: `${plural(s.send.total, "change")} waiting to send`, subtitle: "They go out with the next sync, in a few seconds" };
    case "failed":
      if (s.problem?.key === "signed_out") return { title: "Sign in again to keep syncing", subtitle: "Your changes stay on this Mac until you do" };
      if (s.failed.total > 0) return { title: `${plural(s.failed.total, "change")} couldn't be saved here`, subtitle: `Open the list below and press Retry${since}` };
      return { title: "Sync needs you", subtitle: `${s.relay.error ?? s.lastError?.message ?? "Copy diagnostics and send them to your Owner."}${since}` };
    case "offline":
      return {
        title: "Offline",
        subtitle: s.send.total > 0 ? `${plural(s.send.total, "change")} saved on this Mac until it's back online${since}` : `Can't reach the climbOS cloud; your work is saved here${since}`,
      };
    case "paused":
      return { title: `Sync paused ${pausedUntil(s.paused ?? { until: null }, now)}`, subtitle: s.paused?.by === "admin" ? `Paused by ${s.paused.byName ?? "an Owner or Admin"}; changes stay on this Mac` : "Changes stay on this Mac until it resumes" };
    case "local":
      return { title: "Only on this Mac", subtitle: "This Mac isn't in a team, so nothing syncs" };
  }
}

/** Another Mac, in one line: "Nearby", "Seen 3 min ago through the cloud", "Paused until 3:00 PM". */
export function macLine(m: MacStatus, now: number): string {
  if (m.thisMac) return "This Mac";
  if (m.kind === "cloud") {
    if (m.lastContactAt === null) return "Cloud device · not seen yet";
    return `Cloud device · seen ${ago(now - m.lastContactAt)}`;
  }
  if (m.paused) return `Paused ${pausedUntil(m.paused, now)}`;
  if (m.nearby) return "On this network now";
  if (m.lastContactAt === null) return "Not seen yet";
  return `Seen ${ago(now - m.lastContactAt)}${m.via === "cloud" ? " through the cloud" : m.via === "network" ? " on this network" : ""}`;
}

/** How often to ask: fast while syncing or open, slower when idle, slowest after a run of unchanged answers. Hidden windows don't ask at all (visible-poll). */
export function pollMs(s: SyncCenterStatus | null, open: boolean, unchanged: number): number {
  if (!s) return 5000;
  if (s.state === "syncing" || s.transfers.length) return 1000;
  if (open) return 2000;
  if (s.state === "waiting" || s.state === "offline" || s.state === "failed") return 5000;
  return unchanged >= 4 ? 30_000 : 15_000;
}

export function bytes(b: number): string {
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
}

/** A transfer's percent (null: not known). */
export const percentOf = (t: Transfer) => (t.total ? Math.min(100, (t.done / t.total) * 100) : null);
