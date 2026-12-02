import type { SyncState } from "../protocol";

// The sync center's rules, with no database or network (center.ts runs them):
// the one overall state behind the top bar's icon, what each kind of record is
// called, every error in plain words with what to do, the pause times, the
// diagnostics report with secrets and personal data removed, and the
// 15-minute alert rule. The web app mirrors the status shape in
// apps/web/src/lib/sync-center.ts.

/** The icon's states (owner, 2026-12-01): green check, spinning arrows, amber count, red, grey slash; plus paused and not in a team. */
export type SyncOverall = "synced" | "syncing" | "waiting" | "failed" | "offline" | "paused" | "local";

export type TypeCount = { type: string; label: string; count: number };

export type Transfer = {
  id: string;
  kind: "sync_send" | "sync_receive" | "model" | "rank_file" | "directory" | "directory_snapshot";
  label: string;
  done: number;
  /** null: the size isn't known yet (the bar moves without a percent). */
  total: number | null;
  unit: "changes" | "bytes" | "percent";
  startedAt: number;
  /** What's happening, in words. */
  detail: string | null;
  /** What's slow, in words, when something is (the progress rule). */
  slow: string | null;
};

/** What each Mac publishes about its own sync in its synced devices row, every few minutes (Owner and Admin see it). */
export type MacReport = {
  state: SyncOverall;
  waitingToSend: number;
  failed: number;
  relayOk: boolean | null;
  latencyMs: number | null;
  lastError: string | null;
  at: number;
};

export type MacStatus = {
  deviceId: string;
  name: string;
  thisMac: boolean;
  isSender: boolean;
  /** Seen on this network right now. */
  nearby: boolean;
  lastContactAt: number | null;
  via: "this_mac" | "network" | "cloud" | null;
  version: string | null;
  paused: { until: number | null; byName: string | null } | null;
  /** Owner and Admin only. */
  report?: MacReport | null;
};

export type PauseState = {
  /** null: until someone resumes it. */
  until: number | null;
  /** "you": this Mac's person paused it here; "admin": an Owner or Admin paused it from another Mac. */
  by: "you" | "admin";
  byName: string | null;
};

export type Problem = { key: string; since: number; title: string; message: string; action: string };

/** Cloud backup (local compute phase 3). Shown only once a provider reports it. */
export type BackupStatus = {
  lastCopyAt: number | null;
  bytes: number | null;
  nextRunAt: number | null;
  restore: { state: "ready" | "restoring" | "failed"; detail: string | null } | null;
  failingSince: number | null;
  error: string | null;
};

/** Shared work (local compute phases 1 and 2). Shown only once a provider reports it. */
export type SharedWorkStatus = {
  thisMac: { doing: string | null; paused: { until: number | null; reason: string } | null };
  teammates: { deviceId: string; name: string; doing: string | null; paused: boolean }[];
  queue: { kind: string; label: string; count: number }[];
  doneThisWeek: number;
  /** The per-Mac pause switch exists (phase 1). */
  canPause: boolean;
};

export type SyncCenterStatus = {
  at: number;
  state: SyncOverall;
  thisMac: { deviceId: string | null; name: string; version: string; isSender: boolean; sendingHere: boolean; leaseHolder: string | null };
  lastSyncedAt: number | null;
  send: { total: number; byType: TypeCount[] };
  /** lastAppliedAt: when rows from another Mac (or Directory changes) last arrived here (arrivals.ts). */
  receive: { inProgress: number; byType: TypeCount[]; lastCheckedAt: number | null; lastAppliedAt?: number | null };
  failed: { total: number; byType: TypeCount[] };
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

// ---------------------------------------------------------------- record types

const LABELS: Record<string, [string, string]> = {
  "public.companies": ["company change", "company changes"],
  "public.contacts": ["contact change", "contact changes"],
  "public.activities": ["note", "notes"],
  "public.deals": ["deal change", "deal changes"],
  "public.opportunities": ["opportunity change", "opportunity changes"],
  "public.opportunity_tasks": ["task", "tasks"],
  "public.lead_lists": ["list change", "list changes"],
  "public.lead_list_members": ["list entry", "list entries"],
  "public.company_signals": ["signal", "signals"],
  "public.company_scores": ["score", "scores"],
  "public.notifications": ["notification", "notifications"],
  "public.approvals": ["approval", "approvals"],
  "public.outreach_messages": ["outreach message", "outreach messages"],
  "public.outreach_items": ["outreach step", "outreach steps"],
  "public.content_items": ["content change", "content changes"],
  "public.campaigns": ["campaign change", "campaign changes"],
  "public.workspaces": ["workspace setting", "workspace settings"],
  "public.workspace_members": ["membership change", "membership changes"],
  "public.profiles": ["profile change", "profile changes"],
  "public.user_settings": ["setting", "settings"],
  "climbos_team.devices": ["Mac setting", "Mac settings"],
  "auth.users": ["account change", "account changes"],
};

/** "public.lead_imports" → "lead import change": what a type of record is called in counts. */
export function typeLabel(tbl: string, n: number): string {
  const known = LABELS[tbl];
  if (known) return n === 1 ? known[0] : known[1];
  const name = (tbl.split(".")[1] ?? tbl).replace(/_/g, " ").replace(/ies$/, "y").replace(/(?<!s)s$/, "");
  return `${name} ${n === 1 ? "change" : "changes"}`;
}

export function countsByType(rows: { tbl: string; n: number }[]): TypeCount[] {
  return rows
    .filter((r) => r.n > 0)
    .map((r) => ({ type: r.tbl, label: typeLabel(r.tbl, r.n), count: r.n }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** "12 company changes and 3 notes": the first few types, then "and N more". */
export function countsSentence(byType: TypeCount[], max = 3): string {
  const parts = byType.slice(0, max).map((t) => `${t.count.toLocaleString("en-US")} ${t.label}`);
  const rest = byType.slice(max).reduce((n, t) => n + t.count, 0);
  if (rest) parts.push(`${rest.toLocaleString("en-US")} other ${rest === 1 ? "change" : "changes"}`);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

// ---------------------------------------------------------------- the overall state

export type StateFacts = {
  inTeam: boolean;
  paused: boolean;
  controller: SyncState;
  failed: number;
  waiting: number;
  relay: { lastOk: number | null; error: string | null; status: number | null };
  nearby: number;
  /** A round is moving changes right now. */
  transferring: boolean;
};

/** Whether the relay turned this Mac away (not a network hiccup): it needs the person. */
export const relayRefused = (status: number | null) => status === 401 || status === 403;

export function overallState(f: StateFacts): SyncOverall {
  if (!f.inTeam) return "local";
  if (f.paused) return "paused";
  if (f.controller.kind === "signed_out" || f.controller.kind === "update_required" || f.controller.kind === "attention") return "failed";
  if (f.failed > 0) return "failed";
  if (f.relay.error && relayRefused(f.relay.status) && f.nearby === 0) return "failed";
  if (f.transferring) return "syncing";
  if (f.relay.error && f.nearby === 0) return "offline";
  if (f.waiting > 0) return "waiting";
  // Not reached the cloud (or a teammate) yet since starting: still connecting.
  if (f.relay.lastOk === null && f.nearby === 0) return "syncing";
  return "synced";
}

// ---------------------------------------------------------------- errors in plain words

/** A relay or network error, in words, with what to do. */
export function plainSyncError(raw: string | null, status: number | null = null): string | null {
  if (!raw) return null;
  const code = status ?? Number(/answered (\d{3})/.exec(raw)?.[1] ?? 0);
  if (code === 401 || code === 403) return "The climbOS cloud didn't accept this Mac. Sign out and sign in again from the account menu.";
  if (code === 404) return "The climbOS cloud doesn't know your team yet. It's set up with the next change; if this stays, tell your Owner.";
  if (code === 413) return "A change was too large for the climbOS cloud. Copy diagnostics and send them to your Owner.";
  if (code === 429) return "The climbOS cloud asked this Mac to slow down. climbOS tries again shortly; nothing is lost.";
  if (code >= 500) return "The climbOS cloud is having trouble. climbOS keeps trying; your work is saved on this Mac.";
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|timed? ?out|aborted|offline|Load failed/i.test(raw)) {
    return "Can't reach the climbOS cloud. Check this Mac's internet connection; your work is saved here and syncs when it's back.";
  }
  return "Sync stopped with an unexpected error. climbOS keeps trying; if it lasts, Copy diagnostics and send them to your Owner.";
}

/** Why a teammate's change couldn't be saved on this Mac (a database error), in words, with what to do. */
export function plainApplyError(raw: string): string {
  if (/column .* does not exist|relation .* does not exist|undefined column|undefined table/i.test(raw)) {
    return "This change came from a newer version of climbOS. Update climbOS on this Mac, then Retry.";
  }
  if (/foreign key/i.test(raw)) return "This change refers to something this Mac doesn't have yet. Retry after the next sync.";
  if (/duplicate key|unique constraint/i.test(raw)) return "This change clashes with a record already on this Mac. Retry; if it stays, the record on this Mac is kept.";
  if (/check constraint|not-null|null value/i.test(raw)) return "This change doesn't fit this Mac's rules for that record. Update climbOS, then Retry.";
  if (/invalid input|out of range|malformed/i.test(raw)) return "This change has a value this Mac can't read. Update climbOS, then Retry.";
  return "This change couldn't be saved on this Mac. Retry; if it stays, Copy diagnostics and send them to your Owner.";
}

// ---------------------------------------------------------------- pausing

export type PauseChoice = "1h" | "tomorrow" | "until_resumed";

/** When a pause ends: in an hour, tomorrow at 8 AM (this Mac's time), or null (until someone resumes it). */
export function pauseEnd(choice: PauseChoice, now: number): number | null {
  if (choice === "1h") return now + 3600_000;
  if (choice === "tomorrow") {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(8, 0, 0, 0);
    return d.getTime();
  }
  return null;
}

/** A pause still holds (an automatic resume time that has passed ends it). */
export const pauseActive = (p: { until: number | null } | null, now: number) => Boolean(p && (p.until === null || p.until > now));

// ---------------------------------------------------------------- the 15-minute alert rule

export const ALERT_AFTER_MS = 15 * 60_000;

export type AlertLedger = Record<string, { since: number; notified: number | null; title: string }>;
export type AlertOut = { key: string; kind: "problem" | "resolved"; title: string; body: string };

/**
 * One step of the rule: a problem that has lasted 15 minutes is announced once; when it clears, a "resolved"
 * notice follows (only for problems that were announced). Short hiccups only ever show on the icon.
 */
export function stepAlerts(ledger: AlertLedger, active: Problem[], now: number, afterMs = ALERT_AFTER_MS): { ledger: AlertLedger; send: AlertOut[] } {
  const next: AlertLedger = {};
  const send: AlertOut[] = [];
  for (const p of active) {
    const had = ledger[p.key];
    const entry = had ? { ...had, title: p.title } : { since: Math.min(p.since, now), notified: null, title: p.title };
    if (entry.notified === null && now - entry.since >= afterMs) {
      entry.notified = now;
      send.push({ key: p.key, kind: "problem", title: p.title, body: `${p.message} ${p.action}`.trim() });
    }
    next[p.key] = entry;
  }
  for (const [key, e] of Object.entries(ledger)) {
    if (next[key] || e.notified === null) continue;
    send.push({ key, kind: "resolved", title: resolvedTitle(e.title), body: "It's working again; nothing more to do." });
  }
  return { ledger: next, send };
}

const resolvedTitle = (title: string) => `Resolved: ${title.charAt(0).toLowerCase()}${title.slice(1)}`;

// ---------------------------------------------------------------- diagnostics

/** Takes secrets and personal data out of a line of text: emails, tokens and keys, ids, addresses, paths, URLs' paths and queries. */
export function redact(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b(bearer|token|key|secret|password|authorization)(\s*[:=]\s*|\s+)\S+/gi, "$1 [redacted]")
    .replace(/(https?:\/\/[^/\s?#]+)[^\s]*/gi, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "[address]")
    .replace(/\/(Users|home)\/[^/\s]+/g, "/$1/[user]")
    .replace(/\b[A-Za-z0-9+/_-]{24,}={0,2}/g, "[redacted]");
}

export type DiagnosticsInput = {
  status: SyncCenterStatus;
  /** Raw recent errors (relay, rounds, failed changes), newest first. */
  errors: { at: number; source: string; message: string }[];
  platform: string;
};

/** A plain report for support: versions, this Mac's id, relay status, counts and recent errors. No records, names, emails or keys. */
export function diagnosticsReport(d: DiagnosticsInput): string {
  const s = d.status;
  const iso = (ms: number | null) => (ms === null ? "never" : new Date(ms).toISOString());
  const counts = (xs: TypeCount[]) => (xs.length ? xs.map((t) => `${t.type}=${t.count}`).join(", ") : "none");
  // Teammates' Macs by number, not by name (Mac names are usually people's names).
  const macs = s.macs.map((m, i) => {
    const r = m.report;
    const parts = [
      m.thisMac ? "this Mac" : `Mac ${i + 1}`,
      `version ${m.version ?? "unknown"}`,
      `last contact ${iso(m.lastContactAt)} via ${m.via ?? "unknown"}`,
      m.isSender ? "sends scheduled work" : null,
      m.paused ? `paused until ${m.paused.until === null ? "resumed" : iso(m.paused.until)}` : null,
      r ? `state ${r.state}, ${r.waitingToSend} waiting, ${r.failed} failed, relay ${r.relayOk === null ? "unknown" : r.relayOk ? "ok" : "failing"}${r.latencyMs !== null ? ` ${r.latencyMs} ms` : ""}` : null,
    ];
    return `  - ${parts.filter(Boolean).join("; ")}`;
  });
  const lines = [
    "climbOS sync diagnostics",
    `Created: ${iso(s.at)}`,
    `climbOS version: ${s.thisMac.version}`,
    `Platform: ${redact(d.platform)}`,
    `Mac id: ${s.thisMac.deviceId ?? "not in a team"}`,
    `State: ${s.state}`,
    `Last synced: ${iso(s.lastSyncedAt)}`,
    `Paused: ${s.paused ? `until ${s.paused.until === null ? "resumed" : iso(s.paused.until)} (by ${s.paused.by})` : "no"}`,
    `Sends scheduled work: ${s.thisMac.isSender ? "yes" : "no"}; holds the sending lease: ${s.thisMac.sendingHere ? "yes" : "no"}`,
    `Relay: ${s.relay.host}; reachable ${s.relay.reachable === null ? "unknown" : s.relay.reachable ? "yes" : "no"}; latency ${s.relay.latencyMs === null ? "unknown" : `${s.relay.latencyMs} ms`}; last ok ${iso(s.relay.lastOk)}`,
    `Local network: ${s.network.on ? "on" : "off"}; Macs nearby ${s.network.nearby}`,
    `Waiting to send: ${s.send.total} (${counts(s.send.byType)})`,
    `Receiving now: ${s.receive.inProgress} (${counts(s.receive.byType)})`,
    `Couldn't be saved here: ${s.failed.total} (${counts(s.failed.byType)})`,
    `Transfers: ${s.transfers.length ? s.transfers.map((t) => `${t.kind} ${t.done}/${t.total ?? "?"} ${t.unit}`).join(", ") : "none"}`,
    `Problem: ${s.problem ? `${s.problem.key} since ${iso(s.problem.since)}` : "none"}`,
    `Macs (${s.macs.length}):`,
    ...macs,
    "Recent errors:",
    ...(d.errors.length ? d.errors.slice(0, 20).map((e) => `  - ${iso(e.at)} ${e.source}: ${redact(e.message).slice(0, 300)}`) : ["  none"]),
  ];
  return lines.join("\n");
}
