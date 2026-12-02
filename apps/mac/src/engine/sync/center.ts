import { lastArrival, noteArrived } from "./arrivals";
import type { PGlite } from "@electric-sql/pglite";
import type { SyncState } from "../protocol";
import type { RelayTransfer } from "./cloud";
import { retryFailed } from "./store";
import {
  countsByType,
  countsSentence,
  diagnosticsReport,
  overallState,
  pauseActive,
  pauseEnd,
  plainApplyError,
  plainSyncError,
  relayRefused,
  stepAlerts,
  type AlertLedger,
  type BackupStatus,
  type MacReport,
  type MacStatus,
  type PauseChoice,
  type PauseState,
  type Problem,
  type SharedWorkStatus,
  type SyncCenterStatus,
  type Transfer,
  type TypeCount,
} from "./center-core";

// The sync center behind the top bar's sync icon (HANDOFF.md, "Sync center"): one
// cheap status for the icon and its popup, the item lists behind each count,
// Sync now, Retry, Pause (this Mac, or another Mac for Owners and Admins),
// Copy diagnostics, and the 15-minute alert rule through the bell and the
// Mac notifier. Both runtimes run it (main.ts, the Node engine; and
// window/runtime.ts, the background window): no Node modules here.
//
// Cost: the status reads a few small tables (the Macs, the failed changes,
// running Directory jobs) and, only when the change log or the acks have
// moved, recounts what's waiting to send by type, using the (origin, hlc)
// index. Measured in center.test.ts.

export type Caller = { role: string; claims: { sub?: string; email?: string; [k: string]: unknown } };
export type Answer = { status: number; body: unknown };

/** What the center reads from the relay client (sync/cloud.ts). */
export type RelayFacts = {
  lastOk: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  lastStatus: number | null;
  lastLatencyMs: number | null;
  transfer: RelayTransfer | null;
};

export type SyncCenterDeps = {
  db: PGlite;
  /** This Mac's id in the team (null: not in a team). */
  deviceId: () => string | null;
  deviceName: string;
  version: string;
  platform?: string;
  relayUrl: () => string;
  controller: () => SyncState;
  cloud: () => RelayFacts | null;
  /** Teammates' Macs found on this network right now. */
  nearby: () => string[];
  networkOn: () => boolean;
  isSender: () => boolean;
  sendingHere: () => boolean;
  leaseHolder: () => string | null;
  retryNow: () => void;
  /** Owner or Admin, checked as the caller. */
  isAdmin: (caller: Caller) => Promise<boolean>;
  /** The person signed in on this Mac (alerts go to them). */
  userId: () => string | null;
  /** A macOS notification (the shell's notify command); absent without the shell. */
  notify?: (n: { title: string; body: string; link: string }) => Promise<void>;
  /** Downloads this runtime knows about (local models, the rank file). */
  downloads?: () => Promise<Transfer[]> | Transfer[];
  /** Cloud backup (local compute phase 3): absent or null until it exists. */
  backup?: () => Promise<BackupStatus | null>;
  /** Shared work (local compute phases 1 and 2): absent or null until it exists. */
  sharedWork?: () => Promise<SharedWorkStatus | null>;
  /** Pauses shared work on a Mac until a time (Number.MAX_SAFE_INTEGER: until resumed), or resumes it (null). Phase 1's switch: absent until it exists. */
  pauseSharedWork?: (deviceId: string, until: number | null) => Promise<void>;
  now?: () => number;
  log?: (m: string) => void;
};

/** What the sync center calls each running Directory job. */
const DIRECTORY_JOB_LABEL: Record<string, string> = {
  directory_import: "Directory import",
  directory_company_import: "Company dataset import",
  directory_enrich: "Directory enrichment",
  directory_rebuild: "Directory rebuild",
  directory_delete: "Directory deletion",
  directory_bulk_decide: "Duplicates, merging in bulk",
  directory_unmerge: "Duplicates, undoing a merge",
  directory_ai_clean: "Directory AI clean-up",
  directory_promote_extras: "Directory, promoting kept columns",
};

const SETTING_PAUSE = "sync_paused";
const SETTING_ALERTS = "sync_center_alerts";
/** A teammate's Mac not seen for this long is a problem. */
export const AWAY_AFTER_MS = 3 * 24 * 3600_000;
/** Each Mac publishes its heartbeat and report this often (and sooner when its state changes). */
const HEARTBEAT_MS = 15 * 60_000;
const HEARTBEAT_MIN_MS = 2 * 60_000;
const ITEMS_PAGE = 50;

const ms = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
};

export type SyncItem = {
  origin: string;
  hlc: string;
  type: string;
  op: "upsert" | "delete";
  /** The record's name (company name, title…), or null when it can't be shown (a deleted record, another workspace's). */
  label: string | null;
  changedAt: number;
  /** Who changed it: the person when the record says, and the Mac it came from. */
  byPerson: string | null;
  byMac: string;
  /** Failed items: why, in words, and the database's own message (for diagnostics). */
  reason?: string;
  technical?: string;
};

export class SyncCenter {
  private readonly now: () => number;
  private ownPause: { until: number | null } | null = null;
  private remotePause: { until: number | null; byName: string | null } | null = null;
  private countsCache: { key: string; send: TypeCount[]; failed: TypeCount[]; failedSince: number | null } | null = null;
  private adminCache = new Map<string, { at: number; ok: boolean }>();
  private tables: { profiles: boolean; directoryJobs: boolean; notifications: boolean; members: boolean } | null = null;
  private errors: { at: number; source: string; message: string }[] = [];
  private lastSyncedAt: number | null = null;
  private lastNetworkPullAt: number | null = null;
  private lastHeartbeat: { at: number; state: string } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(private readonly deps: SyncCenterDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Adds the devices row's sync columns (synced to every Mac; older Macs ignore them) and reads the pause. */
  async install(): Promise<void> {
    const { db } = this.deps;
    await db.exec(`
      create schema if not exists climbos_local;
      create table if not exists climbos_local.settings (key text primary key, value text not null);
      alter table climbos_team.devices add column if not exists last_seen_at timestamptz;
      alter table climbos_team.devices add column if not exists app_version text;
      alter table climbos_team.devices add column if not exists sync_report jsonb;
      alter table climbos_team.devices add column if not exists paused_until timestamptz;
      alter table climbos_team.devices add column if not exists paused_by text;
    `);
    const saved = (await db.query<{ value: string }>("select value from climbos_local.settings where key = $1", [SETTING_PAUSE])).rows[0]?.value;
    this.ownPause = saved ? (JSON.parse(saved) as { until: number | null }) : null;
    await this.readRemotePause();
  }

  private async readRemotePause(): Promise<void> {
    const me = this.deps.deviceId();
    if (!me) return void (this.remotePause = null);
    const r = await this.deps.db.query<{ until: string | null; by: string | null }>(
      "select (extract(epoch from paused_until) * 1000)::bigint::text as until, paused_by as by from climbos_team.devices where device_id = $1",
      [me],
    );
    const row = r.rows[0];
    this.remotePause = row?.until ? { until: Number(row.until), byName: row.by } : null;
  }

  /** Whether sync is paused on this Mac right now (checked before every round; no database call). */
  paused(): boolean {
    const now = this.now();
    return pauseActive(this.ownPause, now) || pauseActive(this.remotePause, now);
  }

  private pauseState(): PauseState | null {
    const now = this.now();
    // The later of the two holds.
    const own = pauseActive(this.ownPause, now) ? this.ownPause : null;
    const remote = pauseActive(this.remotePause, now) ? this.remotePause : null;
    if (own && (own.until === null || !remote || (remote.until !== null && own.until >= remote.until))) return { until: own.until, by: "you", byName: null };
    if (remote) return { until: remote.until, by: "admin", byName: remote.byName };
    return null;
  }

  /** Runs one sync round unless sync is paused, and notes how it went. */
  async round(run: () => Promise<{ nearby: number; applied?: number }>): Promise<void> {
    if (this.paused()) return;
    try {
      const { nearby, applied } = await run();
      // Teammates' rows written here: the window reloads its views (arrivals.ts).
      noteArrived(applied ?? 0, this.now());
      const now = this.now();
      if (nearby > 0) this.lastNetworkPullAt = now;
      if (nearby > 0 || this.deps.cloud()?.lastError === null) this.lastSyncedAt = now;
    } catch (e) {
      this.noteError("sync", e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      await this.readRemotePause().catch(() => undefined);
    }
  }

  private noteError(source: string, message: string) {
    const last = this.errors[0];
    if (last && last.source === source && last.message === message) return void (last.at = this.now());
    this.errors.unshift({ at: this.now(), source, message });
    this.errors.length = Math.min(this.errors.length, 20);
  }

  private async tableFlags() {
    if (this.tables) return this.tables;
    const r = await this.deps.db.query<{ p: boolean; d: boolean; n: boolean; m: boolean }>(
      `select to_regclass('public.profiles') is not null as p, to_regclass('public.directory_jobs') is not null as d,
              to_regclass('public.notifications') is not null as n, to_regclass('public.workspace_members') is not null as m`,
    );
    const f = r.rows[0]!;
    this.tables = { profiles: f.p, directoryJobs: f.d, notifications: f.n, members: f.m };
    return this.tables;
  }

  private async isAdmin(caller: Caller): Promise<boolean> {
    const key = String(caller.claims.sub ?? "");
    const hit = this.adminCache.get(key);
    if (hit && this.now() - hit.at < 30_000) return hit.ok;
    const ok = await this.deps.isAdmin(caller).catch(() => false);
    this.adminCache.set(key, { at: this.now(), ok });
    return ok;
  }

  /** What's waiting to send and what couldn't be saved here, by type: recounted only when the log or the acks move. */
  private async counts(me: string | null): Promise<{ send: TypeCount[]; failed: TypeCount[]; failedSince: number | null }> {
    const { db } = this.deps;
    const k = await db.query<{ seq: string | null; ack: string | null; failed: number; fat: string | null }>(
      `select (select max(seq) from climbos_sync.changes)::text as seq, (select max(hlc) from climbos_sync.acks) as ack,
              (select count(*)::int from climbos_sync.failed) as failed, (select max(at) from climbos_sync.failed)::text as fat`,
    );
    const f = k.rows[0]!;
    const key = `${me}|${f.seq}|${f.ack}|${f.failed}|${f.fat}`;
    if (this.countsCache?.key === key) return this.countsCache;
    const send = me
      ? (
          await db.query<{ tbl: string; n: number }>(
            "select tbl, count(*)::int as n from climbos_sync.changes where origin = $1 and hlc > coalesce($2, '') group by tbl",
            [me, f.ack],
          )
        ).rows
      : [];
    const failed = f.failed
      ? (await db.query<{ tbl: string; n: number; since: string }>("select tbl, count(*)::int as n, (extract(epoch from min(at)) * 1000)::bigint::text as since from climbos_sync.failed group by tbl")).rows
      : [];
    this.countsCache = {
      key,
      send: countsByType(send),
      failed: countsByType(failed),
      failedSince: failed.length ? Math.min(...failed.map((r) => Number(r.since))) : null,
    };
    return this.countsCache;
  }

  private async macs(me: string | null, admin: boolean, now: number): Promise<MacStatus[]> {
    const nearby = new Set(this.deps.nearby());
    const r = await this.deps.db.query<{
      device_id: string;
      name: string;
      is_sender: boolean;
      added: string;
      seen: string | null;
      lan: string | null;
      ack: string | null;
      app_version: string | null;
      sync_report: MacReport | null;
      paused_until: string | null;
      paused_by: string | null;
    }>(
      `select d.device_id, d.name, d.is_sender, (extract(epoch from d.added_at) * 1000)::bigint::text as added,
              (extract(epoch from d.last_seen_at) * 1000)::bigint::text as seen,
              (extract(epoch from s.at) * 1000)::bigint::text as lan,
              (extract(epoch from a.at) * 1000)::bigint::text as ack,
              d.app_version, d.sync_report, (extract(epoch from d.paused_until) * 1000)::bigint::text as paused_until, d.paused_by
         from climbos_team.devices d
         left join climbos_sync.seen s on s.device_id = d.device_id
         left join climbos_sync.acks a on a.peer = d.device_id
        order by d.added_at`,
    );
    return r.rows.map((d) => {
      const thisMac = d.device_id === me;
      const lan = Math.max(ms(d.lan) ?? 0, ms(d.ack) ?? 0) || null;
      const seen = ms(d.seen);
      const near = nearby.has(d.device_id);
      let lastContactAt: number | null;
      let via: MacStatus["via"];
      if (thisMac) [lastContactAt, via] = [now, "this_mac"];
      else if (near) [lastContactAt, via] = [now, "network"];
      else if (lan !== null && (seen === null || lan >= seen)) [lastContactAt, via] = [lan, "network"];
      else [lastContactAt, via] = [seen, seen === null ? null : "cloud"];
      const pausedUntil = ms(d.paused_until);
      const out: MacStatus = {
        deviceId: d.device_id,
        name: d.name,
        thisMac,
        isSender: d.is_sender,
        nearby: near,
        lastContactAt,
        via,
        version: thisMac ? this.deps.version : d.app_version,
        paused: pausedUntil !== null && pausedUntil > now ? { until: pausedUntil, byName: d.paused_by } : null,
      };
      if (thisMac && this.paused()) {
        const p = this.pauseState()!;
        out.paused = { until: p.until, byName: p.byName };
      }
      // Other Macs' diagnostics: Owners and Admins only (owner rule).
      if (admin) out.report = thisMac ? null : (d.sync_report ?? null);
      return Object.assign(out, { addedAt: Number(d.added) });
    });
  }

  private async transfers(now: number): Promise<Transfer[]> {
    const out: Transfer[] = [];
    const t = this.deps.cloud()?.transfer;
    if (t && t.done + (t.total ?? 0) > 0) {
      const latency = this.deps.cloud()?.lastLatencyMs ?? null;
      const types = countsByType(Object.entries(t.byType).map(([tbl, n]) => ({ tbl, n })));
      out.push({
        id: `sync_${t.direction}`,
        kind: t.direction === "send" ? "sync_send" : "sync_receive",
        label: t.direction === "send" ? "Sending your changes" : "Receiving teammates' changes",
        done: t.done,
        total: t.total,
        unit: "changes",
        startedAt: t.startedAt,
        detail: types.length ? `${t.direction === "send" ? "Sending" : "Receiving"} ${countsSentence(types)}` : null,
        slow: latency !== null && latency > 2000 ? `The climbOS cloud is answering slowly (${(latency / 1000).toFixed(1)} s a batch). It carries on by itself.` : null,
      });
    }
    if ((await this.tableFlags()).directoryJobs) {
      const r = await this.deps.db.query<{ id: string; kind: string; status: string; progress: Record<string, unknown>; started: string | null; created: string }>(
        `select id::text, kind, status, progress, (extract(epoch from started_at) * 1000)::bigint::text as started, (extract(epoch from created_at) * 1000)::bigint::text as created
           from public.directory_jobs where status in ('queued', 'running') order by created_at limit 5`,
      );
      for (const j of r.rows) {
        const p = j.progress ?? {};
        const pct = typeof p.percent === "number" ? p.percent : null;
        out.push({
          id: `directory_${j.id}`,
          kind: "directory",
          label: DIRECTORY_JOB_LABEL[j.kind] ?? "Directory job",
          done: pct ?? 0,
          total: pct === null ? null : 100,
          unit: "percent",
          startedAt: ms(j.started) ?? ms(j.created) ?? now,
          detail: j.status === "queued" ? "Waiting to start" : typeof p.detail === "string" ? p.detail : typeof p.stage === "string" ? p.stage : null,
          // The AI clean-up says why its model work waits (the Mac in use, battery, memory).
          slow: typeof p.paused === "string" ? `Paused: ${p.paused}` : typeof p.slow === "string" ? p.slow : null,
        });
      }
    }
    if (this.deps.downloads) out.push(...(await this.deps.downloads()));
    return out;
  }

  /** Everything the icon and the popup show. `admin`: the caller is an Owner or Admin. */
  async snapshot(admin: boolean): Promise<SyncCenterStatus> {
    const now = this.now();
    const me = this.deps.deviceId();
    const cloud = this.deps.cloud();
    const controller = this.deps.controller();
    const [counts, macs, transfers, backup, sharedWork] = await Promise.all([
      this.counts(me),
      this.macs(me, admin, now),
      this.transfers(now),
      this.deps.backup?.().catch(() => null) ?? Promise.resolve(null),
      this.deps.sharedWork?.().catch(() => null) ?? Promise.resolve(null),
    ]);
    const nearby = this.deps.nearby().length;
    const sendTotal = counts.send.reduce((n, t) => n + t.count, 0);
    const failedTotal = counts.failed.reduce((n, t) => n + t.count, 0);
    const receiving = cloud?.transfer?.direction === "receive" ? cloud.transfer : null;
    const state = overallState({
      inTeam: me !== null,
      paused: this.paused(),
      controller,
      failed: failedTotal,
      waiting: sendTotal,
      relay: { lastOk: cloud?.lastOk ?? null, error: cloud?.lastError ?? null, status: cloud?.lastStatus ?? null },
      nearby,
      transferring: transfers.some((t) => t.kind === "sync_send" || t.kind === "sync_receive"),
    });
    const relayError = plainSyncError(cloud?.lastError ?? null, cloud?.lastStatus ?? null);
    const status: SyncCenterStatus = {
      at: now,
      state,
      thisMac: { deviceId: me, name: this.deps.deviceName, version: this.deps.version, isSender: this.deps.isSender(), sendingHere: this.deps.sendingHere(), leaseHolder: this.leaseHolderName(macs) },
      lastSyncedAt: this.lastSyncedAt ?? cloud?.lastOk ?? null,
      send: { total: sendTotal, byType: counts.send },
      receive: {
        inProgress: receiving?.done ?? 0,
        byType: receiving ? countsByType(Object.entries(receiving.byType).map(([tbl, n]) => ({ tbl, n }))) : [],
        lastCheckedAt: Math.max(cloud?.lastOk ?? 0, this.lastNetworkPullAt ?? 0) || null,
        lastAppliedAt: lastArrival().at,
      },
      failed: { total: failedTotal, byType: counts.failed },
      relay: { reachable: cloud ? (cloud.lastError ? false : cloud.lastOk !== null ? true : null) : null, lastOk: cloud?.lastOk ?? null, latencyMs: cloud?.lastLatencyMs ?? null, error: relayError, host: host(this.deps.relayUrl()) },
      network: { on: this.deps.networkOn(), nearby },
      macs,
      transfers,
      paused: this.pauseState(),
      problem: null,
      lastError: cloud?.lastError ? { message: relayError!, at: cloud.lastErrorAt ?? now } : (this.errors[0] ? { message: plainSyncError(this.errors[0].message)!, at: this.errors[0].at } : null),
      backup,
      sharedWork,
      can: { seeDiagnostics: admin, pauseOthers: admin, pauseSharedWork: Boolean(sharedWork?.canPause && this.deps.pauseSharedWork) },
    };
    status.problem = this.problems(status, controller, counts.failedSince, cloud)[0] ?? null;
    return status;
  }

  private leaseHolderName(macs: MacStatus[]): string | null {
    const id = this.deps.leaseHolder();
    if (!id) return null;
    return macs.find((m) => m.deviceId === id)?.name ?? null;
  }

  /** The problems right now, most pressing first, each with when it started (for the 15-minute rule and "for 20 min"). */
  problems(s: SyncCenterStatus, controller: SyncState, failedSince: number | null, cloud: RelayFacts | null): Problem[] {
    const out: Problem[] = [];
    const now = s.at;
    if (s.state === "paused" || s.state === "local") return out;
    if (controller.kind === "signed_out") {
      out.push({ key: "signed_out", since: now, title: "Sign in again to keep syncing", message: "Your changes stay on this Mac until you do.", action: "Open climbOS and sign in." });
    }
    if (s.failed.total > 0) {
      out.push({
        key: "failed_items",
        since: failedSince ?? now,
        title: `${s.failed.total.toLocaleString("en-US")} ${s.failed.total === 1 ? "change" : "changes"} from teammates couldn't be saved on this Mac`,
        message: `${countsSentence(s.failed.byType)} are waiting.`,
        action: "Open the sync status in the top bar and press Retry.",
      });
    }
    if (cloud?.lastError && s.network.nearby === 0 && (s.state === "offline" || s.state === "failed")) {
      const refused = relayRefused(cloud.lastStatus);
      out.push({
        key: refused ? "relay_refused" : "offline",
        since: cloud.lastErrorAt ?? now,
        title: refused ? "The climbOS cloud isn't accepting this Mac" : "climbOS can't sync from this Mac",
        message: s.relay.error ?? "",
        action: s.send.total > 0 ? `${s.send.total.toLocaleString("en-US")} ${s.send.total === 1 ? "change is" : "changes are"} saved here until then.` : "",
      });
    }
    for (const m of s.macs) {
      if (m.thisMac || m.paused) continue;
      const last = m.lastContactAt ?? (m as MacStatus & { addedAt?: number }).addedAt ?? null;
      if (last === null || now - last < AWAY_AFTER_MS) continue;
      const days = Math.floor((now - last) / (24 * 3600_000));
      out.push({
        key: `mac_away:${m.deviceId}`,
        since: last + AWAY_AFTER_MS,
        title: `${m.name} hasn't synced for ${days} days`,
        message: "Work done there hasn't reached the team, and it isn't getting the team's changes.",
        action: "Ask its person to open climbOS on it, or remove it in Admin › Devices.",
      });
    }
    if (s.backup?.failingSince) {
      out.push({ key: "backup", since: s.backup.failingSince, title: "The cloud backup isn't working", message: s.backup.error ?? "", action: "Copy diagnostics and send them to your Owner." });
    }
    return out;
  }

  async status(caller: Caller): Promise<SyncCenterStatus> {
    const s = await this.snapshot(await this.isAdmin(caller));
    // Macs' added time is only for the away rule.
    for (const m of s.macs) delete (m as MacStatus & { addedAt?: number }).addedAt;
    return s;
  }

  // ------------------------------------------------------------ item lists

  /** One page of the records behind a count: what's waiting to send, or what couldn't be saved here. */
  async items(caller: Caller, req: { list: "send" | "failed"; type: string; cursor?: string | null }): Promise<{ items: SyncItem[]; next: string | null }> {
    const { db } = this.deps;
    const me = this.deps.deviceId();
    const flags = await this.tableFlags();
    const names = new Map((await db.query<{ device_id: string; name: string }>("select device_id, name from climbos_team.devices")).rows.map((d) => [d.device_id, d.name]));
    // Records from workspaces the caller isn't in show without their name.
    const mine = flags.members
      ? new Set((await db.query<{ id: string }>("select workspace_id::text as id from public.workspace_members where user_id::text = $1", [caller.claims.sub ?? ""])).rows.map((r) => r.id))
      : null;
    const labelSql = `coalesce(c.row->>'name', c.row->>'title', c.row->>'subject', c.row->>'full_name', c.row->>'domain', c.row->>'email', c.row->>'label', c.row->>'body')`;
    const personSql = flags.profiles
      ? `(select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id::text = coalesce(c.row->>'updated_by', c.row->>'created_by', c.row->>'author_id', c.row->>'owner_id', c.row->>'user_id'))`
      : "null::text";
    const cursor = req.cursor ?? null;
    let rows: { origin: string; hlc: string; tbl: string; op: "upsert" | "delete"; label: string | null; ws: string | null; person: string | null; error?: string }[];
    if (req.list === "send") {
      if (!me) return { items: [], next: null };
      const ack = (await db.query<{ ack: string | null }>("select max(hlc) as ack from climbos_sync.acks")).rows[0]?.ack ?? "";
      rows = (
        await db.query<(typeof rows)[number]>(
          `select c.origin, c.hlc, c.tbl, c.op, left(${labelSql}, 200) as label, c.row->>'workspace_id' as ws, ${personSql} as person
             from climbos_sync.changes c
            where c.origin = $1 and c.hlc > $2 and c.tbl = $3 and ($4::text is null or c.hlc < $4)
            order by c.hlc desc limit ${ITEMS_PAGE + 1}`,
          [me, ack, req.type, cursor],
        )
      ).rows;
    } else {
      rows = (
        await db.query<(typeof rows)[number]>(
          `select f.origin, f.hlc, f.tbl, coalesce(c.op, 'upsert') as op, left(${labelSql}, 200) as label, c.row->>'workspace_id' as ws, ${personSql} as person, f.error
             from climbos_sync.failed f
             left join climbos_sync.changes c on c.origin = f.origin and c.hlc = f.hlc
            where f.tbl = $1 and ($2::text is null or f.hlc < $2)
            order by f.hlc desc limit ${ITEMS_PAGE + 1}`,
          [req.type, cursor],
        )
      ).rows;
    }
    const page = rows.slice(0, ITEMS_PAGE);
    return {
      items: page.map((r) => {
        const hidden = mine !== null && r.ws !== null && !mine.has(r.ws);
        const item: SyncItem = {
          origin: r.origin,
          hlc: r.hlc,
          type: r.tbl,
          op: r.op,
          label: hidden || r.op === "delete" ? null : (r.label ?? null),
          changedAt: Number(r.hlc.split("-")[0]),
          byPerson: hidden ? null : r.person,
          byMac: r.origin === me ? this.deps.deviceName : (names.get(r.origin) ?? "A Mac no longer in the team"),
        };
        if (r.error !== undefined) Object.assign(item, { reason: plainApplyError(r.error), technical: r.error.slice(0, 300) });
        return item;
      }),
      next: rows.length > ITEMS_PAGE ? page[page.length - 1]!.hlc : null,
    };
  }

  /** Sync now: the sync loop's own retry, which skips the wait. */
  syncNow(): void {
    this.deps.retryNow();
  }

  /** Retry for changes that couldn't be saved here: one (origin and HLC) or all of them. Then syncs. */
  async retryFailed(keys: { origin: string; hlc: string }[] | null) {
    const out = await retryFailed(this.deps.db, keys);
    this.countsCache = null;
    this.deps.retryNow();
    return out;
  }

  // ------------------------------------------------------------ pausing

  /** Pauses sync on this Mac, or (Owners and Admins) on another Mac. */
  async pause(caller: Caller, choice: PauseChoice, deviceId: string | null): Promise<Answer> {
    const me = this.deps.deviceId();
    const now = this.now();
    if (deviceId && deviceId !== me) {
      if (!(await this.isAdmin(caller))) return { status: 403, body: { message: "Only Owners and Admins can pause another Mac." } };
      // A paused Mac can't hear a resume, so another Mac's pause always ends by itself.
      if (choice === "until_resumed") return { status: 400, body: { message: "Another Mac's pause needs an end time: 1 hour or until tomorrow." } };
      const until = pauseEnd(choice, now)!;
      const r = await this.deps.db.query(
        "update climbos_team.devices set paused_until = to_timestamp($2::double precision / 1000), paused_by = $3 where device_id = $1 returning device_id",
        [deviceId, until, await this.personName(caller)],
      );
      if (!r.rows.length) return { status: 404, body: { message: "That Mac isn't in the team any more." } };
      this.deps.retryNow();
      return { status: 200, body: { ok: true, until } };
    }
    const until = pauseEnd(choice, now);
    this.ownPause = { until };
    await this.saveSetting(SETTING_PAUSE, JSON.stringify(this.ownPause));
    return { status: 200, body: { ok: true, until } };
  }

  async resume(caller: Caller, deviceId: string | null): Promise<Answer> {
    const me = this.deps.deviceId();
    const admin = await this.isAdmin(caller);
    if (deviceId && deviceId !== me) {
      if (!admin) return { status: 403, body: { message: "Only Owners and Admins can resume another Mac." } };
      await this.deps.db.query("update climbos_team.devices set paused_until = null, paused_by = null where device_id = $1", [deviceId]);
      this.deps.retryNow();
      return { status: 200, body: { ok: true } };
    }
    if (pauseActive(this.remotePause, this.now())) {
      if (!admin) {
        return { status: 403, body: { message: `${this.remotePause!.byName ?? "An Owner or Admin"} paused sync on this Mac. It resumes by itself at the time shown.` } };
      }
      await this.deps.db.query("update climbos_team.devices set paused_until = null, paused_by = null where device_id = $1", [me]);
      this.remotePause = null;
    }
    this.ownPause = null;
    await this.deps.db.query("delete from climbos_local.settings where key = $1", [SETTING_PAUSE]);
    this.deps.retryNow();
    return { status: 200, body: { ok: true } };
  }

  /** Pauses (or, with null, resumes) shared work on this Mac or, for Owners and Admins, another one: only once phase 1's switch exists. */
  async pauseSharedWork(caller: Caller, choice: PauseChoice | null, deviceId: string | null): Promise<Answer> {
    const me = this.deps.deviceId();
    const pauseIt = this.deps.pauseSharedWork;
    if (!pauseIt || !me) return { status: 409, body: { message: "Shared work isn't running on this Mac." } };
    const target = deviceId ?? me;
    if (target !== me && !(await this.isAdmin(caller))) return { status: 403, body: { message: "Only Owners and Admins can pause another Mac's work." } };
    await pauseIt(target, choice === null ? null : (pauseEnd(choice, this.now()) ?? Number.MAX_SAFE_INTEGER));
    return { status: 200, body: { ok: true } };
  }

  private async personName(caller: Caller): Promise<string | null> {
    if (!(await this.tableFlags()).profiles) return null;
    const r = await this.deps.db.query<{ name: string | null }>("select coalesce(nullif(full_name, ''), split_part(email, '@', 1)) as name from public.profiles where id::text = $1", [caller.claims.sub ?? ""]);
    return r.rows[0]?.name ?? null;
  }

  private saveSetting(key: string, value: string) {
    return this.deps.db.query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]);
  }

  // ------------------------------------------------------------ diagnostics

  async diagnostics(caller: Caller): Promise<string> {
    const status = await this.status(caller);
    const failed = (await this.deps.db.query<{ at: string; error: string }>("select (extract(epoch from at) * 1000)::bigint::text as at, error from climbos_sync.failed order by at desc limit 5")).rows;
    const errors = [...this.errors, ...failed.map((f) => ({ at: Number(f.at), source: "save", message: f.error }))].sort((a, b) => b.at - a.at);
    return diagnosticsReport({ status, errors, platform: this.deps.platform ?? "unknown" });
  }

  // ------------------------------------------------------------ heartbeat and alerts (once a minute)

  start(everyMs = 60_000): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), everyMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass: publishes this Mac's heartbeat when due, ends an expired pause, and applies the 15-minute alert rule. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.readRemotePause();
      const now = this.now();
      if (this.ownPause && !pauseActive(this.ownPause, now)) {
        this.ownPause = null;
        await this.deps.db.query("delete from climbos_local.settings where key = $1", [SETTING_PAUSE]);
        this.deps.retryNow();
      }
      const s = await this.snapshot(false);
      await this.heartbeat(s);
      await this.alerts(s);
    } catch (e) {
      this.deps.log?.(`sync center check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async heartbeat(s: SyncCenterStatus): Promise<void> {
    const me = s.thisMac.deviceId;
    if (!me) return;
    const now = s.at;
    const due = !this.lastHeartbeat || now - this.lastHeartbeat.at >= HEARTBEAT_MS || (this.lastHeartbeat.state !== s.state && now - this.lastHeartbeat.at >= HEARTBEAT_MIN_MS);
    if (!due) return;
    const report: MacReport = {
      state: s.state,
      waitingToSend: s.send.total,
      failed: s.failed.total,
      relayOk: s.relay.reachable,
      latencyMs: s.relay.latencyMs,
      lastError: s.lastError?.message ?? null,
      at: now,
    };
    await this.deps.db.query("update climbos_team.devices set last_seen_at = to_timestamp($2::double precision / 1000), app_version = $3, sync_report = $4::jsonb where device_id = $1", [
      me,
      now,
      this.deps.version,
      JSON.stringify(report),
    ]);
    this.lastHeartbeat = { at: now, state: s.state };
  }

  private async alerts(s: SyncCenterStatus): Promise<void> {
    const uid = this.deps.userId();
    if (!uid) return;
    const { db } = this.deps;
    const saved = (await db.query<{ value: string }>("select value from climbos_local.settings where key = $1", [SETTING_ALERTS])).rows[0]?.value;
    const ledger = saved ? (JSON.parse(saved) as AlertLedger) : {};
    const cloud = this.deps.cloud();
    const failedSince = s.failed.total ? ((await this.counts(s.thisMac.deviceId)).failedSince ?? s.at) : null;
    const { ledger: next, send } = stepAlerts(ledger, this.problems(s, this.deps.controller(), failedSince, cloud), s.at);
    // Saved first: a notice that fails to show is never repeated every minute.
    if (JSON.stringify(next) !== JSON.stringify(ledger)) await this.saveSetting(SETTING_ALERTS, JSON.stringify(next));
    if (!send.length) return;
    const ws = await this.alertWorkspace(uid);
    const link = ws ? `/app/${ws.slug}#sync` : "/app#sync";
    for (const a of send) {
      if (ws && (await this.tableFlags()).notifications) {
        await db.query("insert into public.notifications (workspace_id, user_id, kind, title, body, link) values ($1, $2, $3, $4, $5, $6)", [
          ws.id,
          uid,
          a.kind === "problem" ? "sync_problem" : "sync_resolved",
          a.title,
          a.body,
          link,
        ]);
      }
      await this.deps.notify?.({ title: a.title, body: a.body, link }).catch((e: unknown) => this.deps.log?.(`notification not shown: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  /** The workspace the person last opened (else their first): the bell is per workspace. */
  private async alertWorkspace(uid: string): Promise<{ id: string; slug: string } | null> {
    const flags = await this.tableFlags();
    if (!flags.members) return null;
    const r = await this.deps.db.query<{ id: string; slug: string }>(
      `select w.id::text, w.slug from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
        where m.user_id::text = $1
        order by (w.id = ${flags.profiles ? "(select last_workspace_id from public.profiles where id::text = $1)" : "null"}) desc nulls last, m.created_at
        limit 1`,
      [uid],
    );
    return r.rows[0] ?? null;
  }
}

// ---------------------------------------------------------------- the endpoints

const SYNC_CENTER_PATHS = new Set(["/__climbos/sync/status", "/__climbos/sync/items", "/__climbos/sync/now", "/__climbos/sync/retry-failed", "/__climbos/sync/pause", "/__climbos/sync/resume", "/__climbos/sync/diagnostics", "/__climbos/sync/shared-work/pause"]);
const CHOICES = new Set<PauseChoice>(["1h", "tomorrow", "until_resumed"]);

/** The sync center's /__climbos/sync/… endpoints, the same in both runtimes. null: not one of them. */
export async function syncCenterApi(center: SyncCenter | null, method: string, path: string, body: unknown, caller: Caller): Promise<Answer | null> {
  if (!SYNC_CENTER_PATHS.has(path)) return null;
  if (caller.role !== "authenticated" || !caller.claims.sub) return { status: 401, body: { message: "Sign in first." } };
  if (!center) return { status: 503, body: { message: "climbOS is still starting. Try again in a moment." } };
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length <= 200 ? v : null);
  if (path === "/__climbos/sync/status") return { status: 200, body: await center.status(caller) };
  if (method !== "POST") return { status: 405, body: { message: "Use POST." } };
  switch (path) {
    case "/__climbos/sync/items": {
      const list = b.list === "failed" ? "failed" : b.list === "send" ? "send" : null;
      const type = str(b.type);
      if (!list || !type) return { status: 400, body: { message: "Say which list and which type." } };
      return { status: 200, body: await center.items(caller, { list, type, cursor: str(b.cursor) }) };
    }
    case "/__climbos/sync/now":
      if (center.paused()) return { status: 409, body: { message: "Sync is paused on this Mac. Resume it first." } };
      // Sync now is the sync loop's own retry: it skips the wait.
      center.syncNow();
      return { status: 200, body: { ok: true } };
    case "/__climbos/sync/retry-failed": {
      const keys = b.all === true ? null : str(b.origin) && str(b.hlc) ? [{ origin: str(b.origin)!, hlc: str(b.hlc)! }] : undefined;
      if (keys === undefined) return { status: 400, body: { message: "Say which change to retry, or all." } };
      return { status: 200, body: await center.retryFailed(keys) };
    }
    case "/__climbos/sync/pause": {
      const choice = b.for as PauseChoice;
      if (!CHOICES.has(choice)) return { status: 400, body: { message: "Choose how long: 1 hour, until tomorrow, or until you resume." } };
      return center.pause(caller, choice, str(b.deviceId));
    }
    case "/__climbos/sync/resume":
      return center.resume(caller, str(b.deviceId));
    case "/__climbos/sync/diagnostics":
      return { status: 200, body: { text: await center.diagnostics(caller) } };
    case "/__climbos/sync/shared-work/pause": {
      const choice = b.for === "resume" ? null : (b.for as PauseChoice);
      if (choice !== null && !CHOICES.has(choice)) return { status: 400, body: { message: "Choose how long: 1 hour, until tomorrow, or until you resume." } };
      return center.pauseSharedWork(caller, choice, str(b.deviceId));
    }
  }
  return null;
}
