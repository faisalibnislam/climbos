// openoutreach_sync: sends approved outreach batches, two ways.
//
// 1. climbOS managed sending (the default). One OpenOutreach bridge
//    (infra/openoutreach/; OpenOutreach and OpenOutSend are Apache-2.0) serves
//    every workspace, with a pool of sending mailboxes the platform admin
//    manages in the admin console. The bridge URL and token and each mailbox's
//    app password are sealed with CONNECTIONS_KEY. Every 10 minutes:
//      health   ask the bridge whether it can send, and record each box's use.
//      pool     move warm-up stages (or pause a box with too many bounces or
//               opt-outs), then hand the bridge every box with its cap, and
//               the app password of any box it hasn't connected yet.
//      stop     stop people in cancelled batches, in batches whose approval
//               no longer matches, on the workspace's do-not-contact list,
//               unsubscribed, or on the platform list. A paused workspace's
//               people already with the bridge are held there (POST
//               /hold) until it is switched back on (DELETE /hold).
//      push     per workspace, approved batches whose approval still matches
//               (outreach_approval_matches(), right before): render each
//               person's emails and push at most the workspace's daily limit,
//               within what the pool can carry. "<Sender> via climbOS" is the
//               From name; the workspace's postal address ends every email.
//      send     one OpenOutSend pass for the whole pool.
//      results  each workspace's people only (the bridge filters by
//               workspace); opt-outs and bounces also go on the platform list.
// 2. The workspace's own Gmail or Outlook (own-mailbox.ts): the worker sends
//    each email itself through the Gmail API or Microsoft Graph, paced over
//    working hours, reading only headers for replies and bounces. Each send
//    is claimed on the item first (send_token, FOR UPDATE SKIP LOCKED) and
//    carries a Message-ID fixed for that person and step. An email whose
//    outcome is unknown (the run died, or the provider didn't answer) is
//    never sent again by itself: it waits for a person to check the Sent
//    folder (resolve_outreach_send).
//
// Daily limits count the workspace's own day (its time zone, as the sending
// window does), not UTC.
//
// Nothing is sent without an owner-approved batch, and nothing for a paused
// workspace. Customers never see the bridge, the pool or any token.

import {
  composeEmails,
  itemSteps,
  type PersonalMessage,
  firstEmailsThisRun,
  inSendWindow,
  itemStatusFromBridge,
  managedFromName,
  poolMailboxCap,
  TERMINAL_ITEM_STATUSES,
  warmupDecision,
  type BridgeLead,
  type OutreachItemStatus,
  type OutreachStep,
  type OutreachVars,
} from "@climbos/leads/outreach";
import { unsubscribeToken } from "@climbos/journeys";
import { randomUUID } from "@climbos/platform/crypto";
import type { Database, Queryable } from "../db";
import type { Log } from "../log";
import { open, parseKey, seal } from "../secrets";
import { PermanentError, runRequest, stopping, type JobContext } from "./context";
import {
  classifyThread,
  gmailProvider,
  stableMessageId,
  outlookProvider,
  ProviderError,
  ReconnectError,
  refreshAccessToken,
  RejectedError,
  type FetchLike,
  type MailProvider,
  type OAuthClient,
} from "./own-mailbox";

export type { FetchLike } from "./own-mailbox";

export const OUTREACH_NOT_AVAILABLE = "Outreach sending isn't set up for this workspace yet.";

// ---------------------------------------------------------------------------
// The bridge client
// ---------------------------------------------------------------------------

export type BridgeConfig = { url: string; token: string };

export type PoolBoxHealth = {
  address: string;
  cap?: number;
  measured_limit?: number;
  sent_today?: number;
  headroom?: number;
  paused_by_provider?: boolean;
  next_send_at?: string | null;
  error?: string;
};

export type BridgeHealth = {
  ok: boolean;
  /** True when OpenOutSend has what a send needs (a connected box, an operator). */
  ready: boolean;
  message?: string | null;
  mailboxes?: PoolBoxHealth[];
  /** Which climbOS wrappers are active in the bridge (caps, display names). */
  patches?: Record<string, boolean>;
  versions?: Record<string, string>;
};

export type PoolBox = {
  address: string;
  cap: number;
  display?: string;
  password?: string;
  smtp_host?: string;
  smtp_port?: number;
  imap_host?: string;
  imap_port?: number;
};

export type PushLead = {
  lead_id: string;
  email: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  title?: string;
  website?: string;
  linkedin_url?: string;
  climbos_subject: string;
  climbos_bodies: string[];
};

export type PushBody = { from_name: string; follow_up_days: number[]; leads: PushLead[] };
export type PushResult = { stored: string[]; suppressed: string[]; skipped: { lead_id: string; reason: string }[] };
export type SendResult = Record<string, number | string>;
export type StopLead = { lead_id: string; email: string; batch_id: string; suppress: boolean };

export interface Bridge {
  health(): Promise<BridgeHealth>;
  setMailboxes(boxes: PoolBox[]): Promise<{ mailboxes: { address: string; connected: boolean; error: string | null }[] }>;
  push(workspaceId: string, batchId: string, body: PushBody): Promise<PushResult>;
  /** suppress: also put the address on OpenOutSend's permanent, platform-wide list. */
  stop(workspaceId: string, leads: StopLead[], reason: string): Promise<{ stopped: number }>;
  send(): Promise<SendResult>;
  results(workspaceId: string, leadIds: string[]): Promise<BridgeLead[]>;
  /** Stops every send for the workspace until release (its people stay with the bridge). Idempotent. */
  hold(workspaceId: string, reason: string): Promise<unknown>;
  /** Lifts hold(); only what the hold stopped starts again. Idempotent. */
  release(workspaceId: string): Promise<unknown>;
}

export class BridgeError extends Error {
  override name = "BridgeError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The bridge's HTTP API (infra/openoutreach/bridge/server.py). Never logs or returns the token or a password. */
export function httpBridge(cfg: BridgeConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i)): Bridge {
  const base = cfg.url.replace(/\/+$/, "");
  async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new BridgeError(`Couldn't reach the OpenOutreach bridge (${e instanceof Error ? e.name : "network error"}).`, 0);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new BridgeError("The bridge refused the token. Save the current BRIDGE_TOKEN in the admin console.", res.status);
      const msg = (json as { error?: unknown } | null)?.error;
      throw new BridgeError(typeof msg === "string" ? msg.slice(0, 300) : `The bridge answered ${res.status}.`, res.status);
    }
    return json as T;
  }
  const ws = (id: string) => `/v1/workspaces/${encodeURIComponent(id)}`;
  return {
    health: () => call<BridgeHealth>("GET", "/v1/health"),
    // Connecting a new box makes an SMTP login; give it time.
    setMailboxes: (boxes) => call("PUT", "/v1/mailboxes", { mailboxes: boxes }, 120_000),
    push: (workspaceId, batchId, body) => call<PushResult>("POST", `${ws(workspaceId)}/batches/${encodeURIComponent(batchId)}/leads`, body, 60_000),
    stop: (workspaceId, leads, reason) => call<{ stopped: number }>("POST", `${ws(workspaceId)}/stop`, { leads, reason }),
    // One pass reads every pool mailbox and may send a few emails; give it time.
    send: () => call<SendResult>("POST", "/v1/send", {}, 170_000),
    results: async (workspaceId, leadIds) => (await call<{ leads?: BridgeLead[] }>("POST", `${ws(workspaceId)}/results`, { lead_ids: leadIds })).leads ?? [],
    hold: (workspaceId, reason) => call("POST", `${ws(workspaceId)}/hold`, { reason: reason.slice(0, 200) }),
    release: (workspaceId) => call("DELETE", `${ws(workspaceId)}/hold`),
  };
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export type OpenOutreachDeps = {
  db: Database;
  /** CONNECTIONS_KEY (32 bytes, base64); defaults to the environment. */
  connectionsKey?: string;
  fetch?: FetchLike;
  /** Tests replace the bridge. */
  bridge?: (cfg: BridgeConfig) => Bridge;
  /** Tests replace the Gmail / Outlook clients. */
  mailbox?: (p: { provider: "gmail" | "outlook"; address: string; accessToken: string }) => MailProvider;
  /** Tests replace the token refresh. */
  refresh?: (provider: "gmail" | "outlook", refreshToken: string) => Promise<{ accessToken: string; refreshToken?: string }>;
  /** GOOGLE_CLIENT_ID/SECRET and MICROSOFT_CLIENT_ID/SECRET by default. */
  oauth?: { google?: OAuthClient; microsoft?: OAuthClient };
  /** UNSUBSCRIBE_SECRET and APP_URL by default; null means no links (own-mailbox sending then waits). */
  unsubscribe?: { secret: string; appUrl: string } | null;
  now?: () => Date;
  /** The job's abort signal: no new send starts once it fires. */
  signal?: AbortSignal;
};

const aborted = (deps: OpenOutreachDeps) => deps.signal?.aborted === true;

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Unknown error").slice(0, 500);

function connectionsKey(deps: OpenOutreachDeps): Buffer | null {
  const raw = deps.connectionsKey ?? process.env.CONNECTIONS_KEY?.trim();
  if (!raw) return null;
  try {
    return parseKey(raw);
  } catch {
    return null;
  }
}

function unsubscribeConfig(deps: OpenOutreachDeps): { secret: string; appUrl: string } | null {
  if (deps.unsubscribe !== undefined) return deps.unsubscribe;
  const secret = process.env.UNSUBSCRIBE_SECRET?.trim() ?? "";
  const appUrl = process.env.APP_URL?.trim() ?? "";
  return secret.length >= 32 && /^https:\/\//.test(appUrl) ? { secret, appUrl } : null;
}

function unsubscribeUrl(cfg: { secret: string; appUrl: string } | null, ws: string, contactId: string): string | undefined {
  return cfg ? `${cfg.appUrl.replace(/\/+$/, "")}/u/${unsubscribeToken(cfg.secret, ws, contactId)}` : undefined;
}

function oauthClient(deps: OpenOutreachDeps, provider: "gmail" | "outlook"): OAuthClient | null {
  if (provider === "gmail") {
    const c = deps.oauth?.google ?? { clientId: process.env.GOOGLE_CLIENT_ID?.trim() ?? "", clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "" };
    return c.clientId && c.clientSecret ? c : null;
  }
  const c = deps.oauth?.microsoft ?? { clientId: process.env.MICROSOFT_CLIENT_ID?.trim() ?? "", clientSecret: process.env.MICROSOFT_CLIENT_SECRET?.trim() ?? "" };
  return c.clientId && c.clientSecret ? c : null;
}

// ---------------------------------------------------------------------------
// The task
// ---------------------------------------------------------------------------

export type ManagedSummary = {
  ready: boolean;
  enabled: boolean;
  boxes: number;
  stopped: number;
  pushed: number;
  skipped: number;
  updated: number;
  send?: SendResult;
  held?: string[];
};

export type ManagedOutcome = { kind: "not_configured" } | { kind: "unreachable"; message: string } | { kind: "ok"; summary: ManagedSummary };

export type OwnSummary = { provider: "gmail" | "outlook"; sent: number; followUps: number; checked: number; updated: number; held?: string[]; waiting?: string };
export type OwnOutcome = { kind: "not_connected" } | { kind: "reconnect"; message: string } | { kind: "ok"; summary: OwnSummary };

export function makeOpenOutreachSync(base: OpenOutreachDeps) {
  return async (payload: unknown, ctx: JobContext): Promise<void> => {
    const deps: OpenOutreachDeps = { ...base, signal: base.signal ?? ctx.signal };
    const p = (payload ?? {}) as Record<string, unknown>;
    if (typeof p.request_id === "string") {
      // A check for one workspace, result on its job request.
      return runRequest(deps.db, "openoutreach_sync", payload, ctx, async (req) => {
        const managed = await runManaged(deps, ctx.log, { workspaceId: req.workspaceId });
        const own = await runOwnMailbox(deps, req.workspaceId, ctx.log);
        if (own.kind === "not_connected" && managed.kind !== "ok") throw new PermanentError(OUTREACH_NOT_AVAILABLE);
        return { managed: managed.kind === "ok" ? managed.summary : { status: managed.kind }, own: own.kind === "ok" ? own.summary : { status: own.kind } };
      });
    }
    if (p.managed_check === true) {
      // "Check now" in the admin console: health and pool only.
      await runManaged(deps, ctx.log, { checkOnly: true });
      return;
    }
    try {
      const r = await runManaged(deps, ctx.log);
      if (r.kind === "ok" && (r.summary.pushed || r.summary.updated || r.summary.stopped)) ctx.log.info("managed outreach", { pushed: r.summary.pushed, updated: r.summary.updated, stopped: r.summary.stopped });
    } catch (e) {
      ctx.log.warn("managed outreach failed", { error: e });
    }
    const workspaces = await deps.db.asService(async (q) =>
      (
        await q.query<{ workspace_id: string }>(
          `select distinct c.workspace_id from public.connections c
           where c.provider in ('gmail', 'outlook') and c.status <> 'revoked' and c.secret_ciphertext is not null
             and exists (select 1 from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
                         where b.workspace_id = c.workspace_id and b.channel = c.provider and i.status in ('queued', 'emailed')
                           and b.status in ('approved', 'sending', 'cancelled'))
           limit 500`,
        )
      ).rows.map((r) => r.workspace_id),
    );
    for (const ws of workspaces) {
      if (stopping(ctx)) break;
      const log = ctx.log.child({ workspace_id: ws });
      try {
        const r = await runOwnMailbox(deps, ws, log);
        if (r.kind === "ok" && (r.summary.sent || r.summary.followUps || r.summary.updated)) log.info("own-mailbox outreach", { sent: r.summary.sent, follow_ups: r.summary.followUps, updated: r.summary.updated });
      } catch (e) {
        log.warn("own-mailbox outreach failed", { error: e });
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Managed sending
// ---------------------------------------------------------------------------

type ServiceRow = { enabled: boolean; bridge_ciphertext: string | null };
type PoolRow = {
  id: string;
  address: string;
  display_name: string | null;
  password_ciphertext: string | null;
  credentials_version: number;
  bridge_version: number;
  smtp_host: string | null;
  smtp_port: number | null;
  imap_host: string | null;
  imap_port: number | null;
  daily_cap: number;
  warmup_stage: number;
  stage_changed_at: string;
  status: "active" | "paused" | "retired";
  last_error: string | null;
  /** True when the last failed connect was under an hour ago (don't retry an SMTP login every run). */
  recently_failed: boolean;
  sent_7d: number;
  bounced_7d: number;
  opted_out_7d: number;
};

async function recordService(deps: OpenOutreachDeps, error: string | null, health?: BridgeHealth) {
  // Only what the console shows; never the token or URL.
  const shown = health
    ? { ok: health.ok === true, ready: health.ready === true, message: health.message ?? null, patches: health.patches ?? {}, versions: health.versions ?? {}, checked_at: new Date().toISOString() }
    : null;
  await deps.db.asService((q) =>
    q.query(
      `update public.outreach_managed_service set last_error = $1, last_checked_at = now(),
         health = case when $2::jsonb is null then health else $2::jsonb end
       where id`,
      [error, shown ? JSON.stringify(shown) : null],
    ),
  );
}

/**
 * The managed service, once: health, the pool, then (unless checkOnly) every
 * managed workspace's stops, pushes, the send pass and results. With
 * workspaceId, only that workspace's batches are pushed and pulled.
 */
export async function runManaged(deps: OpenOutreachDeps, log: Log, opts: { workspaceId?: string; checkOnly?: boolean } = {}): Promise<ManagedOutcome> {
  const svc = await deps.db.asService(async (q) => (await q.query<ServiceRow>(
    // The old OpenOutreach bridge: only for batches made before the outreach engine; the Mac app never sets one up
    // (managed sending is now the engine's, apps/worker/src/outreach/managed.ts). With the platform switch off the worker still stops and syncs people already at the bridge, but pushes no one new.
    "select s.enabled and coalesce((select p.value = 'true'::jsonb from public.platform_settings p where p.key = 'outreach_managed_enabled'), false) as enabled, s.bridge_ciphertext from public.outreach_managed_service s where s.id",
  )).rows[0]);
  if (!svc?.bridge_ciphertext) return { kind: "not_configured" };
  const key = connectionsKey(deps);
  if (!key) {
    const message = "CONNECTIONS_KEY isn't set on the worker, so it can't open the bridge token.";
    await recordService(deps, message);
    return { kind: "unreachable", message };
  }
  let cfg: BridgeConfig;
  try {
    const parsed = JSON.parse(open(svc.bridge_ciphertext, key)) as Partial<BridgeConfig>;
    if (typeof parsed.url !== "string" || typeof parsed.token !== "string") throw new Error("incomplete");
    cfg = { url: parsed.url, token: parsed.token };
  } catch {
    const message = "The saved bridge URL and token couldn't be opened. Save them again in the admin console.";
    await recordService(deps, message);
    return { kind: "unreachable", message };
  }
  const bridge = deps.bridge ? deps.bridge(cfg) : httpBridge(cfg, deps.fetch);

  // health
  let health: BridgeHealth;
  try {
    health = await bridge.health();
  } catch (e) {
    const message = errorText(e);
    await recordService(deps, message);
    return { kind: "unreachable", message };
  }
  const ready = health.ok === true && health.ready === true;
  const missingPatch = Object.entries(health.patches ?? {}).find(([, on]) => !on)?.[0];
  await recordService(deps, ready ? (missingPatch ? `The bridge couldn't apply the climbOS ${missingPatch.replace("_", " ")} wrapper; check the OpenOutSend version.` : null) : health.message || "Not ready to send.", health);

  // pool
  const boxes = await syncPool(deps, bridge, key, health, log);
  const summary: ManagedSummary = { ready, enabled: svc.enabled, boxes: boxes.filter((b) => b.status === "active").length, stopped: 0, pushed: 0, skipped: 0, updated: 0 };
  if (opts.checkOnly) return { kind: "ok", summary };

  const workspaces = await deps.db.asService(async (q) =>
    (
      await q.query<{ workspace_id: string }>(
        `select b.workspace_id
         from public.outreach_batches b
         where b.channel = 'managed' and ($1::uuid is null or b.workspace_id = $1)
           and exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status in ('queued', 'pushed', 'emailed'))
         group by b.workspace_id
         order by (select count(*) from public.outreach_items i join public.outreach_batches ob on ob.id = i.batch_id
                   where ob.workspace_id = b.workspace_id and ob.channel = 'managed'
                     and i.pushed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'), b.workspace_id
         limit 1000`,
        [opts.workspaceId ?? null],
      )
    ).rows.map((r) => r.workspace_id),
  );
  // Workspaces switched back on (or with nothing left at the bridge) get their hold lifted.
  for (const ws of await heldWorkspaces(deps, opts.workspaceId)) {
    if (workspaces.includes(ws)) continue;
    await holdIfPaused(deps, ws, bridge, await isPaused(deps, ws), log.child({ workspace_id: ws })).catch((e) => log.warn("couldn't lift a bridge hold", { workspace_id: ws, error: e }));
  }
  if (!workspaces.length) return { kind: "ok", summary };

  // What the pool can still start today: every active box's cap, less people already waiting for a first email.
  const waiting = await deps.db.asService(async (q) =>
    Number(
      (
        await q.query<{ n: string }>(
          "select count(*)::text as n from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.channel = 'managed' and i.status = 'pushed'",
        )
      ).rows[0]?.n ?? 0,
    ),
  );
  let poolAllowance = Math.max(0, boxes.reduce((n, b) => n + poolMailboxCap(b), 0) - waiting);
  const unsubscribe = unsubscribeConfig(deps);

  for (const ws of workspaces) {
    if (aborted(deps)) break;
    const wlog = log.child({ workspace_id: ws });
    try {
      summary.stopped += await stopManaged(deps, ws, bridge);
      const paused = await isPaused(deps, ws);
      await holdIfPaused(deps, ws, bridge, paused, wlog);
      if (ready && svc.enabled && !paused && poolAllowance > 0) {
        const r = await pushManaged(deps, ws, bridge, poolAllowance, unsubscribe, wlog);
        summary.pushed += r.pushed;
        summary.skipped += r.skipped;
        poolAllowance -= r.pushed;
        if (r.held.length) summary.held = [...(summary.held ?? []), ...r.held];
      }
    } catch (e) {
      wlog.warn("managed outreach for workspace failed", { error: e });
    }
  }

  const openCount = await deps.db.asService(async (q) =>
    Number(
      (
        await q.query<{ n: string }>(
          "select count(*)::text as n from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id where b.channel = 'managed' and i.status in ('pushed', 'emailed')",
        )
      ).rows[0]?.n ?? 0,
    ),
  );
  if (ready && svc.enabled && openCount > 0) {
    try {
      summary.send = await bridge.send();
    } catch (e) {
      log.warn("managed send pass failed", { error: e });
      await deps.db.asService((q) => q.query("update public.outreach_managed_service set last_error = $1 where id", [`Send pass failed: ${errorText(e)}`]));
    }
  }

  for (const ws of workspaces) {
    try {
      summary.updated += await pullManaged(deps, ws, bridge);
    } catch (e) {
      log.warn("managed results failed", { workspace_id: ws, error: e });
    }
    await markBatchesDone(deps, ws);
  }
  return { kind: "ok", summary };
}

/** Warm-up, then the pool as the bridge should see it. Returns the rows with any changes applied. */
async function syncPool(deps: OpenOutreachDeps, bridge: Bridge, key: Buffer, health: BridgeHealth, log: Log): Promise<PoolRow[]> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.db.asService(async (q) =>
    (
      await q.query<PoolRow>(
        `select m.id, m.address, m.display_name, m.password_ciphertext, m.credentials_version, m.bridge_version,
           m.smtp_host, m.smtp_port, m.imap_host, m.imap_port, m.daily_cap, m.warmup_stage, m.stage_changed_at, m.status, m.last_error,
           (m.last_error is not null and m.updated_at > now() - interval '1 hour') as recently_failed,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.emailed_at > now() - interval '7 days')::int as sent_7d,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'bounced' and i.updated_at > now() - interval '7 days')::int as bounced_7d,
           (select count(*) from public.outreach_items i where i.sent_from = m.address and i.status = 'opted_out' and i.updated_at > now() - interval '7 days')::int as opted_out_7d
         from public.outreach_pool_mailboxes m where m.status <> 'retired' order by m.address`,
      )
    ).rows,
  );
  const byAddress = new Map((health.mailboxes ?? []).map((h) => [h.address.toLowerCase(), h]));
  await deps.db.asService(async (q) => {
    for (const m of rows) {
      if (m.status === "active") {
        const d = warmupDecision({ ...m, now });
        if (d.action === "advance") {
          m.warmup_stage = d.stage;
          await q.query("update public.outreach_pool_mailboxes set warmup_stage = $2, stage_changed_at = now(), updated_at = now() where id = $1", [m.id, d.stage]);
        } else if (d.action === "pause") {
          m.status = "paused";
          await q.query("update public.outreach_pool_mailboxes set status = 'paused', status_reason = $2, updated_at = now() where id = $1", [m.id, d.reason]);
          log.warn("paused a pool mailbox", { mailbox_id: m.id, reason: d.reason });
        }
      }
      const h = byAddress.get(m.address);
      await q.query("update public.outreach_pool_mailboxes set health = $2::jsonb, last_synced_at = now() where id = $1", [
        m.id,
        JSON.stringify(h ? { ...h, checked_at: now.toISOString() } : { connected: false, checked_at: now.toISOString() }),
      ]);
    }
  });

  const listed: PoolBox[] = [];
  const sentPassword = new Set<string>();
  for (const m of rows) {
    const box: PoolBox = { address: m.address, cap: poolMailboxCap(m) };
    if (m.display_name) box.display = m.display_name;
    if (m.password_ciphertext && !m.recently_failed && (m.bridge_version < m.credentials_version || !byAddress.has(m.address))) {
      try {
        box.password = open(m.password_ciphertext, key);
        if (m.smtp_host) box.smtp_host = m.smtp_host;
        if (m.smtp_port) box.smtp_port = m.smtp_port;
        if (m.imap_host) box.imap_host = m.imap_host;
        if (m.imap_port) box.imap_port = m.imap_port;
        sentPassword.add(m.address);
      } catch {
        await deps.db.asService((q) => q.query("update public.outreach_pool_mailboxes set last_error = $2 where id = $1", [m.id, "The saved app password couldn't be opened. Save it again."]));
      }
    }
    listed.push(box);
  }
  try {
    const res = await bridge.setMailboxes(listed);
    await deps.db.asService(async (q) => {
      for (const r of res.mailboxes ?? []) {
        const m = rows.find((x) => x.address === r.address);
        if (!m) continue;
        if (r.error) {
          await q.query("update public.outreach_pool_mailboxes set last_error = $2, updated_at = now() where id = $1", [m.id, `The mailbox couldn't be connected: ${r.error}`.slice(0, 1000)]);
        } else if (r.connected) {
          await q.query(
            "update public.outreach_pool_mailboxes set bridge_version = case when $2 then credentials_version else bridge_version end, last_error = null where id = $1",
            [m.id, sentPassword.has(m.address)],
          );
        }
      }
    });
  } catch (e) {
    log.warn("couldn't hand the pool to the bridge", { error: e });
    await deps.db.asService((q) => q.query("update public.outreach_managed_service set last_error = $1 where id", [`Couldn't update the mailbox pool: ${errorText(e)}`]));
  }
  return rows;
}

async function heldWorkspaces(deps: OpenOutreachDeps, only?: string): Promise<string[]> {
  return deps.db.asService(async (q) =>
    (await q.query<{ workspace_id: string }>("select workspace_id from public.outreach_bridge_holds where $1::uuid is null or workspace_id = $1 limit 1000", [only ?? null])).rows.map(
      (r) => r.workspace_id,
    ),
  );
}

export const PAUSED_HOLD_REASON = "The workspace paused outreach in climbOS.";

/**
 * A paused workspace's people already with the bridge must not be emailed:
 * hold the workspace there (and remember it), and lift the hold once it is
 * switched back on.
 */
async function holdIfPaused(deps: OpenOutreachDeps, ws: string, bridge: Bridge, paused: boolean, log: Log) {
  const held = await deps.db.asService(async (q) => (await q.query("select 1 from public.outreach_bridge_holds where workspace_id = $1", [ws])).rows.length > 0);
  if (paused && !held) {
    const atBridge = await deps.db.asService(async (q) =>
      (
        await q.query(
          `select 1 from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed') limit 1`,
          [ws],
        )
      ).rows.length > 0,
    );
    if (!atBridge) return;
    await bridge.hold(ws, PAUSED_HOLD_REASON);
    await deps.db.asService((q) =>
      q.query("insert into public.outreach_bridge_holds (workspace_id, reason) values ($1, $2) on conflict (workspace_id) do nothing", [ws, PAUSED_HOLD_REASON]),
    );
    log.info("workspace paused; held at the bridge");
  } else if (!paused && held) {
    await bridge.release(ws);
    await deps.db.asService((q) => q.query("delete from public.outreach_bridge_holds where workspace_id = $1", [ws]));
    log.info("workspace switched back on; bridge hold lifted");
  }
}

async function isPaused(deps: OpenOutreachDeps, ws: string): Promise<boolean> {
  return deps.db.asService(async (q) => (await q.query<{ paused: boolean }>("select paused from public.outreach_settings where workspace_id = $1", [ws])).rows[0]?.paused === true);
}

/** Who this workspace's email is from, and its limit. */
async function senderOf(q: Queryable, ws: string) {
  const r = (
    await q.query<{ sender_name: string | null; postal_address: string | null; time_zone: string | null; daily_limit: number }>(
      "select f.sender_name, f.postal_address, f.time_zone, public.outreach_daily_limit($1) as daily_limit from public.outreach_sender($1) f",
      [ws],
    )
  ).rows[0];
  return { senderName: r?.sender_name ?? "", postalAddress: r?.postal_address ?? "", timeZone: r?.time_zone ?? null, dailyLimit: Number(r?.daily_limit ?? 0) };
}

const SUPPRESSED_SQL = `(exists (select 1 from public.suppressions s where s.workspace_id = i.workspace_id
                           and (s.value = i.email or s.value = split_part(i.email, '@', 2)))
                        or public.outreach_platform_suppressed(i.email))`;

async function stopManaged(deps: OpenOutreachDeps, ws: string, bridge: Bridge): Promise<number> {
  const rows = await deps.db.asService(async (q) =>
    (
      await q.query<{ id: string; email: string; batch_id: string; reason: string; platform: boolean }>(
        `select i.id, i.email, i.batch_id,
           case when b.status = 'cancelled' then 'cancelled'
                when c.unsubscribed_at is null and not ${SUPPRESSED_SQL} then 'approval_changed'
                else 'suppressed' end as reason,
           public.outreach_platform_suppressed(i.email) as platform
         from public.outreach_items i
         join public.outreach_batches b on b.id = i.batch_id
         join public.contacts c on c.id = i.contact_id
         where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed')
           and (b.status = 'cancelled' or c.unsubscribed_at is not null or ${SUPPRESSED_SQL}
                or (b.status in ('approved', 'sending') and not public.outreach_approval_matches(b.id)))
         limit 500`,
        [ws],
      )
    ).rows,
  );
  if (!rows.length) return 0;
  // Only the platform list is permanent in OpenOutSend; a workspace's own list stops only its own people.
  await bridge.stop(
    ws,
    rows.map((r) => ({ lead_id: r.id, email: r.email, batch_id: r.batch_id, suppress: r.platform })),
    "climbOS: cancelled, approval changed, unsubscribed or on a do-not-contact list",
  );
  await deps.db.asService(async (q) => {
    for (const r of rows) await setItemStatus(q, ws, r.id, { status: "stopped", outcome: r.reason });
  });
  return rows.length;
}

type BatchRow = { id: string; steps: OutreachStep[] };
type ItemRow = { id: string; contact_id: string; email: string; linkedin_url: string | null; vars: OutreachVars; message?: PersonalMessage | null };

const HOLD_MESSAGE = "The approval no longer matches this batch (did the sender details change?). Cancel it and build a new one.";

/** Moves queued people who may no longer be emailed to skipped, and returns the batch's next people, or null when its approval stopped matching. */
async function claimQueued(q: Queryable, ws: string, batchId: string, limit: number, managed: boolean): Promise<ItemRow[] | null> {
  const ok = (await q.query<{ ok: boolean }>("select public.outreach_approval_matches($1) as ok", [batchId])).rows[0]?.ok === true;
  if (!ok) {
    await q.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", [batchId, ws, HOLD_MESSAGE]);
    return null;
  }
  // Anyone put on a do-not-contact list since approval is skipped, never sent.
  await q.query(
    `update public.outreach_items i set status = 'skipped', outcome = 'suppressed', updated_at = now()
     where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and ${SUPPRESSED_SQL}`,
    [batchId, ws],
  );
  if (!managed) {
    // Own mailbox: anyone the contact or list changes rule out (outreach_item_stop_reason) is skipped too.
    await q.query(
      `update public.outreach_items i set status = 'skipped', outcome = public.outreach_item_stop_reason(i), updated_at = now()
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and i.send_token is null
         and public.outreach_item_stop_reason(i) is not null`,
      [batchId, ws],
    );
  }
  if (managed) {
    // One managed sequence per address at a time across climbOS: the shared pool must not mail the same person for two businesses in a month.
    await q.query(
      `update public.outreach_items i set status = 'skipped', outcome = 'contacted_recently', updated_at = now()
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and exists (
         select 1 from public.outreach_items o join public.outreach_batches ob on ob.id = o.batch_id
         where o.email = i.email and o.workspace_id <> $2 and ob.channel = 'managed' and o.pushed_at > now() - interval '30 days')`,
      [batchId, ws],
    );
  }
  return (
    await q.query<ItemRow>(
      `select i.id, i.contact_id, i.email, i.linkedin_url, i.vars, i.message from public.outreach_items i
       join public.contacts c on c.id = i.contact_id
       where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and c.unsubscribed_at is null
         and i.send_token is null and (i.send_after is null or i.send_after <= now())
       order by i.created_at, i.id limit $3`,
      [batchId, ws, limit],
    )
  ).rows;
}

/** Midnight where the business is (UTC when its time zone is unknown or not valid), as inSendWindow reads it. */
export function startOfLocalDay(now: Date, timeZone: string | null | undefined): Date {
  let tz = timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const parts = (d: Date) => {
    const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
  };
  // How far the zone is ahead of UTC at a moment.
  const offsetAt = (d: Date) => {
    const p = parts(d);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(d.getTime() / 1000) * 1000;
  };
  const p = parts(now);
  const midnight = Date.UTC(p.y, p.m - 1, p.d);
  let t = midnight - offsetAt(now);
  t = midnight - offsetAt(new Date(t));
  return new Date(t);
}

/**
 * First contacts since midnight where the business is, and people still
 * waiting for theirs. pushed_at comes from the database clock, so "now" here
 * is the real time, not deps.now.
 */
async function todayCounts(q: Queryable, ws: string, timeZone: string | null, now = new Date()): Promise<{ today: number; waiting: number }> {
  const r = (
    await q.query<{ today: string; waiting: string }>(
      `select count(*) filter (where pushed_at >= $2::timestamptz)::text as today,
              count(*) filter (where status = 'pushed')::text as waiting
       from public.outreach_items where workspace_id = $1 and pushed_at is not null`,
      [ws, startOfLocalDay(now, timeZone).toISOString()],
    )
  ).rows[0];
  return { today: Number(r?.today ?? 0), waiting: Number(r?.waiting ?? 0) };
}

async function pushManaged(
  deps: OpenOutreachDeps,
  ws: string,
  bridge: Bridge,
  poolAllowance: number,
  unsubscribe: { secret: string; appUrl: string } | null,
  log: Log,
): Promise<{ pushed: number; skipped: number; held: string[] }> {
  const out = { pushed: 0, skipped: 0, held: [] as string[] };
  const { sender, counts } = await deps.db.asService(async (q) => {
    const sender = await senderOf(q, ws);
    return { sender, counts: await todayCounts(q, ws, sender.timeZone) };
  });
  if (!sender.senderName.trim() || !sender.postalAddress.trim()) return out;
  const footer = { senderName: sender.senderName, postalAddress: sender.postalAddress };
  let allowance = Math.min(sender.dailyLimit - counts.today, sender.dailyLimit - counts.waiting, poolAllowance);
  if (allowance <= 0) return out;

  const batches = await deps.db.asService(async (q) =>
    (
      await q.query<BatchRow>(
        `select id, steps from public.outreach_batches
         where workspace_id = $1 and channel = 'managed' and status in ('approved', 'sending') order by approved_at, created_at limit 20`,
        [ws],
      )
    ).rows,
  );
  for (const b of batches) {
    if (allowance <= 0 || aborted(deps)) break;
    // Re-check the approval right before anything leaves climbOS.
    const items = await deps.db.asService((q) => claimQueued(q, ws, b.id, allowance, true));
    if (items === null) {
      out.held.push(b.id);
      log.warn("outreach approval no longer matches; holding batch", { batch_id: b.id });
      continue;
    }
    if (!items.length) continue;

    const leads: PushLead[] = [];
    const missing: { id: string; outcome: string }[] = [];
    for (const it of items) {
      const emails = composeEmails(itemSteps(b.steps, it.message), it.vars ?? {}, footer, { unsubscribeUrl: unsubscribeUrl(unsubscribe, ws, it.contact_id) });
      if ("missing" in emails) {
        missing.push({ id: it.id, outcome: `missing_${emails.missing[0]}` });
        continue;
      }
      const v = it.vars ?? {};
      leads.push({
        lead_id: it.id,
        email: it.email,
        first_name: v.first_name,
        last_name: v.last_name,
        company: v.company,
        title: v.title,
        website: v.website,
        linkedin_url: it.linkedin_url ?? undefined,
        climbos_subject: emails.subject,
        climbos_bodies: emails.bodies,
      });
    }
    if (missing.length) {
      await deps.db.asService(async (q) => {
        for (const m of missing) await setItemStatus(q, ws, m.id, { status: "skipped", outcome: m.outcome });
      });
      out.skipped += missing.length;
    }
    if (!leads.length) continue;

    const res = await bridge.push(ws, b.id, { from_name: managedFromName(sender.senderName), follow_up_days: b.steps.slice(1).map((s) => Number(s.delay_days)), leads });
    const stored = new Set(res.stored ?? []);
    const suppressed = new Set(res.suppressed ?? []);
    const skipped = new Map((res.skipped ?? []).map((s) => [s.lead_id, s.reason]));
    await deps.db.asService(async (q) => {
      for (const l of leads) {
        if (suppressed.has(l.lead_id)) {
          await setItemStatus(q, ws, l.lead_id, { status: "skipped", outcome: "suppressed_by_openoutreach" });
        } else if (stored.has(l.lead_id)) {
          const { rows } = await q.query(
            "update public.outreach_items set status = 'pushed', pushed_at = now(), updated_at = now() where id = $1 and workspace_id = $2 and status = 'queued' returning id",
            [l.lead_id, ws],
          );
          if (rows.length) out.pushed += 1;
        } else if (skipped.has(l.lead_id)) {
          await setItemStatus(q, ws, l.lead_id, { status: "skipped", outcome: (skipped.get(l.lead_id) ?? "rejected").slice(0, 60) });
        }
      }
      await q.query(
        `update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = null
         where id = $1 and workspace_id = $2 and status in ('approved', 'sending')`,
        [b.id, ws],
      );
    });
    out.skipped += suppressed.size + skipped.size;
    allowance -= stored.size;
  }
  return out;
}

async function pullManaged(deps: OpenOutreachDeps, ws: string, bridge: Bridge): Promise<number> {
  const ids = await deps.db.asService(async (q) =>
    (
      await q.query<{ id: string }>(
        `select i.id from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
         where i.workspace_id = $1 and b.channel = 'managed' and i.status in ('pushed', 'emailed') order by i.pushed_at limit 500`,
        [ws],
      )
    ).rows.map((r) => r.id),
  );
  if (!ids.length) return 0;
  const leads = await bridge.results(ws, ids);
  const wanted = new Set(ids);
  let updated = 0;
  await deps.db.asService(async (q) => {
    for (const l of leads) {
      if (!wanted.has(l.lead_id)) continue;
      if (l.mailbox) await q.query("update public.outreach_items set sent_from = $3 where id = $1 and workspace_id = $2 and sent_from is null", [l.lead_id, ws, l.mailbox.toLowerCase().slice(0, 320)]);
      const next = itemStatusFromBridge(l);
      if (next.status === "pushed") continue;
      if (await setItemStatus(q, ws, l.lead_id, { ...next, emailedAt: l.emailed_at, repliedAt: l.replied_at, excerpt: l.reply_excerpt, managed: true })) updated += 1;
    }
  });
  return updated;
}

async function markBatchesDone(deps: OpenOutreachDeps, ws: string) {
  await deps.db.asService((q) =>
    q.query(
      `update public.outreach_batches b set status = 'done', finished_at = now()
       where b.workspace_id = $1 and b.status = 'sending'
         and not exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status in ('queued', 'pushed', 'emailed'))`,
      [ws],
    ),
  );
}

// ---------------------------------------------------------------------------
// Own mailbox (Gmail, Outlook)
// ---------------------------------------------------------------------------

/** At most this many emails per workspace per 10-minute run, first emails and follow-ups together. */
const MAX_SENDS_PER_RUN = 5;
// When each next email is due (and when someone with no reply after the last
// step counts as finished) is public.outreach_next_send_at(), in SQL, so the
// worker and resolve_outreach_send() follow the same schedule.
/** How often each open thread is checked for replies and bounces. */
const CHECK_EVERY_MINUTES = 30;

type OwnConn = { id: string; provider: "gmail" | "outlook"; external_id: string; secret_ciphertext: string; status: string };
/** A follow-up sent with its own subject, in its own thread. */
type ExtraThread = { message_id: string; thread_ref: string | null };
type OwnItem = ItemRow & {
  batch_id: string;
  steps_sent: number;
  next_send_at: string | null;
  thread_ref: string | null;
  message_ids: string[];
  extra_threads: ExtraThread[];
  steps: OutreachStep[];
  batch_status: string;
};

/** The next email's due time for someone who has had `sent` emails, from the batch's steps (public.outreach_next_send_at). */
const NEXT_SEND_SQL = (at: string, sent: string) =>
  `public.outreach_next_send_at(${at}::timestamptz, (select ob.steps from public.outreach_batches ob where ob.id = outreach_items.batch_id), ${sent})`;

async function holdOwnBatches(deps: OpenOutreachDeps, ws: string, message: string) {
  await deps.db.asService((q) =>
    q.query(
      "update public.outreach_batches set last_error = $2 where workspace_id = $1 and channel in ('gmail', 'outlook') and status in ('approved', 'sending')",
      [ws, message],
    ),
  );
}

async function markReconnect(deps: OpenOutreachDeps, ws: string, conn: OwnConn, message: string) {
  await deps.db.asService(async (q) => {
    const { rows } = await q.query(
      "update public.connections set status = 'error', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2 and status <> 'error' returning id",
      [conn.id, ws, message],
    );
    if (rows.length) {
      await q.query("select public.notify($1, 'outreach.reconnect', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')", [
        ws,
        `Reconnect your ${conn.provider === "gmail" ? "Gmail" : "Outlook"} mailbox`,
        "Outreach from your mailbox is on hold until you connect it again.",
      ]);
    }
  });
}

/** One workspace's own-mailbox outreach: replies and bounces, due follow-ups, then today's first emails. */
export async function runOwnMailbox(deps: OpenOutreachDeps, ws: string, log: Log): Promise<OwnOutcome> {
  const now = deps.now?.() ?? new Date();
  const conn = await deps.db.asService(async (q) =>
    (
      await q.query<OwnConn>(
        `select id, provider, external_id, secret_ciphertext, status::text as status from public.connections
         where workspace_id = $1 and provider in ('gmail', 'outlook') and status <> 'revoked' and secret_ciphertext is not null
         -- A workspace may now connect many mailboxes: legacy batches go out from the one they were approved for.
         order by exists (select 1 from public.outreach_batches b where b.workspace_id = connections.workspace_id and b.engine = 'legacy'
                          and b.channel = connections.provider and b.sender_address = connections.external_id and b.status in ('approved', 'sending')) desc,
                  updated_at desc limit 1`,
        [ws],
      )
    ).rows[0],
  );
  if (!conn) {
    await holdOwnBatches(deps, ws, "Your mailbox was disconnected. Connect it again to keep sending, or cancel this batch.");
    return { kind: "not_connected" };
  }
  const summary: OwnSummary = { provider: conn.provider, sent: 0, followUps: 0, checked: 0, updated: 0 };

  // Batches approved for another mailbox wait; they never go out from this one.
  await deps.db.asService((q) =>
    q.query(
      `update public.outreach_batches set last_error = 'This batch was approved for a different mailbox. Cancel it and build a new one.'
       where workspace_id = $1 and channel in ('gmail', 'outlook') and status in ('approved', 'sending')
         and (channel <> $2 or sender_address is distinct from $3)`,
      [ws, conn.provider, conn.external_id],
    ),
  );

  // Stops need no call to the provider: nothing more is sent to these people.
  // Contact and list changes usually stop people at once (triggers in
  // 20261130130000_outreach_sequences.sql); this catches anything they missed.
  await deps.db.asService(async (q) => {
    const { rows } = await q.query<{ id: string; reason: string }>(
      `select x.id, x.reason from (
         select i.id, case when b.status = 'cancelled' then 'cancelled' else public.outreach_item_stop_reason(i) end as reason
         from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
         where i.workspace_id = $1 and b.channel in ('gmail', 'outlook') and i.status = 'emailed'
       ) x where x.reason is not null
       limit 500`,
      [ws],
    );
    for (const r of rows) await setItemStatus(q, ws, r.id, { status: "stopped", outcome: r.reason });
  });

  const key = connectionsKey(deps);
  const client = oauthClient(deps, conn.provider);
  if (!key || (!client && !deps.refresh)) {
    summary.waiting = "Sending from your mailbox isn't switched on yet.";
    await holdOwnBatches(deps, ws, summary.waiting);
    return { kind: "ok", summary };
  }
  let provider: MailProvider;
  try {
    const refreshToken = open(conn.secret_ciphertext, key);
    const t = deps.refresh ? await deps.refresh(conn.provider, refreshToken) : await refreshAccessToken(conn.provider, refreshToken, client!, deps.fetch ?? ((u, i) => fetch(u, i)));
    if (t.refreshToken) {
      const sealed = seal(t.refreshToken, key);
      await deps.db.asService((q) => q.query("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", [conn.id, ws, sealed]));
    }
    provider = deps.mailbox
      ? deps.mailbox({ provider: conn.provider, address: conn.external_id, accessToken: t.accessToken })
      : (conn.provider === "gmail" ? gmailProvider : outlookProvider)(t.accessToken, conn.external_id, deps.fetch ?? ((u, i) => fetch(u, i)));
  } catch (e) {
    if (e instanceof ReconnectError || !(e instanceof ProviderError)) {
      const message = e instanceof ReconnectError ? "Reconnect your mailbox: its sign-in expired or was revoked." : "Reconnect your mailbox: its saved sign-in couldn't be opened.";
      await markReconnect(deps, ws, conn, message);
      await holdOwnBatches(deps, ws, message);
      return { kind: "reconnect", message };
    }
    log.warn("mailbox sign-in failed; trying again next run", { error: e });
    return { kind: "ok", summary };
  }
  if (conn.status !== "connected") {
    await deps.db.asService((q) => q.query("update public.connections set status = 'connected', last_error = null, last_synced_at = now() where id = $1 and workspace_id = $2", [conn.id, ws]));
  }

  try {
    // 1. Replies and bounces on open threads (headers only).
    const openItems = await deps.db.asService(async (q) =>
      (
        await q.query<{ id: string; thread_ref: string | null; message_ids: string[]; extra_threads: ExtraThread[] }>(
          `select i.id, i.thread_ref, i.message_ids, i.extra_threads from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = $2 and i.status = 'emailed'
             and (i.checked_at is null or i.checked_at < now() - make_interval(mins => $3) or i.next_send_at <= now())
           order by i.next_send_at nulls last, i.checked_at nulls first limit 100`,
          [ws, conn.provider, CHECK_EVERY_MINUTES],
        )
      ).rows,
    );
    for (const it of openItems) {
      const extra = Array.isArray(it.extra_threads) ? it.extra_threads : [];
      const ownIds = new Set(extra.map((e) => e.message_id));
      const t = await provider.thread(it.thread_ref, (it.message_ids ?? []).filter((m) => !ownIds.has(m)));
      // Follow-ups sent with their own subject have their own threads: replies there count too.
      const others: ExtraThread[] = [];
      const messages = [...(t?.messages ?? [])];
      for (const e of extra) {
        const x = await provider.thread(e.thread_ref, [e.message_id]);
        others.push({ message_id: e.message_id, thread_ref: x?.threadRef ?? e.thread_ref });
        if (x) messages.push(...x.messages);
      }
      summary.checked += 1;
      await deps.db.asService(async (q) => {
        await q.query(
          "update public.outreach_items set checked_at = now(), thread_ref = coalesce($3, thread_ref), extra_threads = case when $4::jsonb = '[]'::jsonb then extra_threads else $4::jsonb end where id = $1 and workspace_id = $2",
          [it.id, ws, t?.threadRef ?? null, JSON.stringify(others)],
        );
        if (!t && !others.length) return;
        const v = classifyThread(messages, conn.external_id);
        if (v.kind === "bounced") {
          if (await setItemStatus(q, ws, it.id, { status: "bounced", outcome: "undeliverable" })) summary.updated += 1;
        } else if (v.kind === "replied") {
          if (await setItemStatus(q, ws, it.id, { status: "replied", outcome: null, repliedAt: v.at })) summary.updated += 1;
        }
      });
    }

    if (await isPaused(deps, ws)) return { kind: "ok", summary };
    const sender = await deps.db.asService((q) => senderOf(q, ws));
    const unsubscribe = unsubscribeConfig(deps);
    if (!unsubscribe) {
      summary.waiting = "Sending is waiting while climbOS finishes setting up unsubscribe links.";
      await holdOwnBatches(deps, ws, summary.waiting);
      return { kind: "ok", summary };
    }
    if (!sender.postalAddress.trim()) {
      // Every email, follow-ups included, has to show the business's postal address.
      summary.waiting = "Sending is waiting for your business's postal address: every email has to show it. Add it in Business profile.";
      await holdOwnBatches(deps, ws, summary.waiting);
      return { kind: "ok", summary };
    }
    await surfaceUnconfirmed(deps, ws);
    if (!inSendWindow(now, sender.timeZone)) return { kind: "ok", summary };
    const footer = { senderName: sender.senderName, postalAddress: sender.postalAddress };
    let budget = MAX_SENDS_PER_RUN;

    // 2. Due follow-ups (and finishing people who never replied).
    const due = await deps.db.asService(async (q) =>
      (
        await q.query<OwnItem>(
          `select i.id, i.contact_id, i.email, i.linkedin_url, i.vars, i.message, i.batch_id, i.steps_sent, i.next_send_at, i.thread_ref, i.message_ids,
                  i.extra_threads, b.steps, b.status as batch_status
           from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
           where i.workspace_id = $1 and b.channel = $2 and b.sender_address = $3 and i.status = 'emailed'
             and i.next_send_at <= now() and b.status in ('approved', 'sending') and i.send_token is null
           order by i.next_send_at limit 50`,
          [ws, conn.provider, conn.external_id],
        )
      ).rows,
    );
    const approved = new Map<string, boolean>();
    for (const it of due) {
      if (it.steps_sent >= it.steps.length) {
        await deps.db.asService((q) => setItemStatus(q, ws, it.id, { status: "finished", outcome: "no_reply" }));
        summary.updated += 1;
        continue;
      }
      if (budget <= 0 || aborted(deps)) break;
      if (!approved.has(it.batch_id)) {
        approved.set(it.batch_id, await deps.db.asService(async (q) => (await q.query<{ ok: boolean }>("select public.outreach_approval_matches($1) as ok", [it.batch_id])).rows[0]?.ok === true));
      }
      if (!approved.get(it.batch_id)) {
        await deps.db.asService((q) => q.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", [it.batch_id, ws, HOLD_MESSAGE]));
        continue;
      }
      const link = unsubscribeUrl(unsubscribe, ws, it.contact_id);
      const emails = composeEmails(itemSteps(it.steps, it.message), it.vars ?? {}, footer, { unsubscribeUrl: link });
      if ("missing" in emails) continue;
      const step = it.steps_sent;
      // The default "Re: <first subject>" goes in the first email's thread, as a reply to the emails there;
      // a follow-up with its own subject starts a new thread (Gmail threads only on a matching subject).
      const threaded = emails.threaded[step] !== false;
      const extra = Array.isArray(it.extra_threads) ? it.extra_threads : [];
      const references = threaded ? (it.message_ids ?? []).filter((m) => !extra.some((e) => e.message_id === m)) : [];
      const sent = await sendClaimed(
        deps,
        ws,
        provider,
        sender.senderName,
        { ...it, thread_ref: threaded ? it.thread_ref : null, step, status: "emailed" },
        emails.subjects[step] ?? emails.subject,
        emails.bodies[step]!,
        references,
        link,
      );
      if (sent.kind === "busy") continue;
      budget -= 1;
      if (sent.kind === "rejected") {
        await deps.db.asService((q) => setItemStatus(q, ws, it.id, { status: "stopped", outcome: "rejected_by_mailbox" }));
        continue;
      }
      await deps.db.asService(async (q) => {
        const { rows } = await q.query(
          `update public.outreach_items set steps_sent = steps_sent + 1, next_send_at = ${NEXT_SEND_SQL("$3", "$6 + 1")},
             thread_ref = case when $8 then coalesce($4, thread_ref) else thread_ref end,
             extra_threads = case when $8 then extra_threads else extra_threads || jsonb_build_array(jsonb_build_object('message_id', $5::text, 'thread_ref', $4::text)) end,
             message_ids = array_append(message_ids, $5), send_token = null, send_started_at = null, send_step = null, updated_at = now()
           where id = $1 and workspace_id = $2 and status = 'emailed' and steps_sent = $6 and send_token = $7 returning id`,
          [it.id, ws, now.toISOString(), sent.threadRef, sent.messageId.slice(0, 500), step, sent.token, threaded],
        );
        if (!rows.length) await releaseSend(q, ws, it.id, sent.token);
      });
      summary.followUps += 1;
    }

    // 3. Today's first emails, spread across the working day.
    const counts = await deps.db.asService((q) => todayCounts(q, ws, sender.timeZone));
    const remaining = Math.max(0, sender.dailyLimit - counts.today);
    let allowance = Math.min(budget, firstEmailsThisRun(remaining, now, sender.timeZone));
    if (allowance > 0 && sender.postalAddress) {
      const batches = await deps.db.asService(async (q) =>
        (
          await q.query<BatchRow>(
            `select id, steps from public.outreach_batches
             where workspace_id = $1 and channel = $2 and sender_address = $3 and status in ('approved', 'sending')
             order by approved_at, created_at limit 20`,
            [ws, conn.provider, conn.external_id],
          )
        ).rows,
      );
      for (const b of batches) {
        if (allowance <= 0 || aborted(deps)) break;
        const items = await deps.db.asService((q) => claimQueued(q, ws, b.id, allowance, false));
        if (items === null) {
          summary.held = [...(summary.held ?? []), b.id];
          continue;
        }
        for (const it of items) {
          if (allowance <= 0 || aborted(deps)) break;
          const link = unsubscribeUrl(unsubscribe, ws, it.contact_id);
          const emails = composeEmails(itemSteps(b.steps, it.message), it.vars ?? {}, footer, { unsubscribeUrl: link });
          if ("missing" in emails) {
            await deps.db.asService((q) => setItemStatus(q, ws, it.id, { status: "skipped", outcome: `missing_${emails.missing[0]}` }));
            continue;
          }
          const sent = await sendClaimed(deps, ws, provider, sender.senderName, { ...it, batch_id: b.id, thread_ref: null, step: 0, status: "queued" }, emails.subject, emails.bodies[0]!, [], link);
          if (sent.kind === "busy") continue;
          allowance -= 1;
          if (sent.kind === "rejected") {
            await deps.db.asService((q) => setItemStatus(q, ws, it.id, { status: "skipped", outcome: "rejected_by_mailbox" }));
            continue;
          }
          await deps.db.asService(async (q) => {
            const { rows } = await q.query<{ id: string }>(
              `update public.outreach_items set status = 'emailed', pushed_at = now(), emailed_at = now(), steps_sent = 1, next_send_at = ${NEXT_SEND_SQL("$3", "1")},
                 thread_ref = $4, message_ids = array[$5]::text[], sent_from = $6, checked_at = now(),
                 send_token = null, send_started_at = null, send_step = null, updated_at = now()
               where id = $1 and workspace_id = $2 and status = 'queued' and send_token = $7 returning id`,
              [it.id, ws, now.toISOString(), sent.threadRef, sent.messageId.slice(0, 500), conn.external_id, sent.token],
            );
            if (rows.length) await recordStatusChange(q, ws, it.id, "emailed", null, null);
            else await releaseSend(q, ws, it.id, sent.token);
            await q.query(
              `update public.outreach_batches set status = 'sending', started_at = coalesce(started_at, now()), last_error = case when exists (select 1 from public.outreach_items u where u.batch_id = $1 and u.send_token is not null and u.outcome = 'check_sent_folder') then last_error else null end
               where id = $1 and workspace_id = $2 and status in ('approved', 'sending')`,
              [b.id, ws],
            );
          });
          summary.sent += 1;
        }
      }
    }
  } catch (e) {
    if (e instanceof ReconnectError) {
      const message = "Reconnect your mailbox: it stopped letting climbOS send.";
      await markReconnect(deps, ws, conn, message);
      await holdOwnBatches(deps, ws, message);
      return { kind: "reconnect", message };
    }
    if (e instanceof ProviderError) {
      log.warn("mailbox provider error; trying again next run", { status: e.status, error: e });
      await deps.db.asService((q) => q.query("update public.connections set last_error = $3 where id = $1 and workspace_id = $2", [conn.id, ws, errorText(e)]));
    } else {
      throw e;
    }
  } finally {
    await markBatchesDone(deps, ws);
  }
  return { kind: "ok", summary };
}

/** A send claimed this long ago and never finished: a person has to check the Sent folder. */
export const UNCONFIRMED_AFTER_MINUTES = 15;
export const CHECK_SENT_FOLDER = "check_sent_folder";

const unconfirmedMessage = (email: string) =>
  `climbOS couldn't confirm whether its email to ${email} went out, so it won't send it again by itself. Check your mailbox's Sent folder.`;

/** Sends a run left mid-way (it died, or the provider never answered) are shown to people, once. */
async function surfaceUnconfirmed(deps: OpenOutreachDeps, ws: string) {
  await deps.db.asService(async (q) => {
    const { rows } = await q.query<{ id: string; batch_id: string; email: string }>(
      `update public.outreach_items set outcome = $3, updated_at = now()
       where workspace_id = $1 and send_token is not null and send_started_at < now() - make_interval(mins => $2)
         and outcome is distinct from $3
       returning id, batch_id, email`,
      [ws, UNCONFIRMED_AFTER_MINUTES, CHECK_SENT_FOLDER],
    );
    for (const r of rows) await q.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", [r.batch_id, ws, unconfirmedMessage(r.email)]);
  });
}

const releaseSend = (q: Queryable, ws: string, itemId: string, token: string) =>
  q.query("update public.outreach_items set send_token = null, send_started_at = null, send_step = null where id = $1 and workspace_id = $2 and send_token = $3", [itemId, ws, token]);

/** True when the provider refused before sending (so sending again is safe); false when nobody knows. */
function refusedBeforeSending(e: unknown): boolean {
  if (e instanceof ReconnectError || e instanceof RejectedError) return true;
  if (e instanceof ProviderError) return e.status >= 400 && e.status < 500 && e.status !== 408;
  return false;
}

type SendOutcome = { kind: "sent"; token: string; messageId: string; threadRef: string | null } | { kind: "rejected" } | { kind: "busy" };

/**
 * Claims the item for this send (nobody else holds it, and it is still at
 * this step), then sends. busy: another run has it, or an earlier send of it
 * was never confirmed. A provider error after which nobody knows whether the
 * email left keeps the claim, so it is never sent again by itself.
 */
async function sendClaimed(
  deps: OpenOutreachDeps,
  ws: string,
  provider: MailProvider,
  senderName: string,
  it: { id: string; email: string; batch_id: string; thread_ref?: string | null; step: number; status: "queued" | "emailed" },
  subject: string,
  body: string,
  references: string[],
  link: string | undefined,
): Promise<SendOutcome> {
  const token = randomUUID();
  const claimed = await deps.db.asService(async (q) =>
    (
      await q.query(
        `update public.outreach_items i set send_token = $3, send_started_at = now(), send_step = $4, updated_at = now()
         where i.id = (select o.id from public.outreach_items o
                       where o.id = $1 and o.workspace_id = $2 and o.status = $5 and o.steps_sent = $4 and o.send_token is null
                       for update skip locked)
         returning i.id`,
        [it.id, ws, token, it.step, it.status],
      )
    ).rows.length > 0,
  );
  if (!claimed) return { kind: "busy" };
  try {
    const sent = await provider.send(
      {
        fromName: senderName,
        fromAddress: provider.address,
        to: it.email,
        // Already final: follow-ups in the thread are "Re: <first subject>" (composeEmails).
        subject,
        body,
        // The same for this person and step every time, so a repeat is recognisably the same email.
        messageId: stableMessageId(provider.address, it.id, it.step),
        references,
        unsubscribeUrl: link,
      },
      it.thread_ref ?? null,
    );
    return { kind: "sent", token, ...sent };
  } catch (e) {
    if (refusedBeforeSending(e)) {
      await deps.db.asService((q) => releaseSend(q, ws, it.id, token));
      if (e instanceof RejectedError) return { kind: "rejected" };
      throw e;
    }
    await deps.db.asService(async (q) => {
      await q.query("update public.outreach_items set outcome = $3, updated_at = now() where id = $1 and workspace_id = $2", [it.id, ws, CHECK_SENT_FOLDER]);
      await q.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", [it.batch_id, ws, unconfirmedMessage(it.email)]);
    });
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Item status
// ---------------------------------------------------------------------------

const ACTIVITY_TITLE: Partial<Record<OutreachItemStatus, string>> = {
  emailed: "Outreach email sent",
  replied: "Replied to outreach",
  opted_out: "Asked to stop outreach emails",
  bounced: "Outreach email bounced",
  finished: "No reply to outreach",
  stopped: "Outreach stopped",
};

/**
 * Moves one item to a new status and records what that means for the person:
 * an activity, contacts.outreach_status, a suppression when they asked to stop,
 * email_status 'invalid' when the address bounced, and a notification for a
 * reply. On managed sending an opt-out or bounce also goes on the platform
 * list. False when nothing changed (same status, or the item already ended).
 */
async function setItemStatus(
  q: Queryable,
  ws: string,
  itemId: string,
  next: { status: OutreachItemStatus; outcome: string | null; emailedAt?: string | null; repliedAt?: string | null; excerpt?: string | null; managed?: boolean },
): Promise<boolean> {
  const terminal = TERMINAL_ITEM_STATUSES.includes(next.status);
  const { rows } = await q.query<{ id: string }>(
    `update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
       emailed_at = coalesce(emailed_at, $5::timestamptz, case when $3 = 'emailed' then now() end),
       replied_at = coalesce(replied_at, $6::timestamptz, case when $3 = 'replied' then now() end),
       reply_excerpt = coalesce(left($7, 600), reply_excerpt),
       finished_at = case when $8 then coalesce(finished_at, now()) else finished_at end,
       next_send_at = case when $8 then null else next_send_at end,
       updated_at = now()
     where id = $1 and workspace_id = $2 and status <> $3
       and status not in ('replied', 'opted_out', 'bounced', 'finished', 'stopped', 'skipped')
     returning id`,
    [itemId, ws, next.status, next.outcome ? next.outcome.slice(0, 60) : null, next.emailedAt ?? null, next.repliedAt ?? null, next.excerpt ?? null, terminal],
  );
  if (!rows[0]) return false;
  if (next.status === "skipped") return true;
  await recordStatusChange(q, ws, itemId, next.status, next.outcome, next.excerpt ?? null, next.managed === true);
  return true;
}

async function recordStatusChange(q: Queryable, ws: string, itemId: string, status: OutreachItemStatus, outcome: string | null, excerpt: string | null, managed = false) {
  const it = (
    await q.query<{ contact_id: string; company_id: string | null; batch_id: string; email: string; vars: OutreachVars }>(
      "select contact_id, company_id, batch_id, email, vars from public.outreach_items where id = $1 and workspace_id = $2",
      [itemId, ws],
    )
  ).rows[0];
  if (!it) return;
  await q.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", [it.contact_id, ws, status]);
  const title = ACTIVITY_TITLE[status];
  if (title) {
    await q.query(
      `insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
       values ($1, $2, $3, $4, $5, $6::jsonb)`,
      [ws, it.contact_id, it.company_id, `outreach.${status}`, title, JSON.stringify({ batch_id: it.batch_id, item_id: itemId, outcome, excerpt: excerpt ? excerpt.slice(0, 300) : undefined })],
    );
  }
  if (status === "replied") {
    const who = it.vars?.full_name || [it.vars?.first_name, it.vars?.last_name].filter(Boolean).join(" ") || it.email;
    await q.query("select public.notify($1, 'outreach.replied', $2, $3, public.workspace_path($1, $4), 'editors')", [
      ws,
      `${who} replied to your outreach`.slice(0, 200),
      excerpt ? excerpt.slice(0, 300) : `Reply to ${it.email} from your inbox.`,
      `outreach/campaigns/${it.batch_id}`,
    ]);
  }
  if (status === "opted_out") {
    await q.query(
      `insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)')
       on conflict (workspace_id, value) do nothing`,
      [ws, it.email],
    );
  }
  if (status === "bounced") {
    await q.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  }
  if (managed && (status === "opted_out" || status === "bounced")) {
    // The shared pool's reputation is everyone's: no managed email goes to this address again.
    await q.query(
      `insert into public.outreach_platform_suppressions (value, reason, source, workspace_id) values ($1, $2, $3, $4)
       on conflict (value) do nothing`,
      [it.email, status === "bounced" ? "bounced (managed sending)" : "asked to stop (managed sending)", status === "bounced" ? "bounce" : "opt_out", ws],
    );
  }
}
