// openoutreach_sync: the bridge to each workspace's OpenOutreach copy.
//
// OpenOutreach (https://github.com/eracle/OpenOutreach, Apache-2.0) runs as a
// private Fly app per workspace (infra/openoutreach/), with a small
// authenticated HTTP bridge in front of its sending half, OpenOutSend. It mails
// from the owner's own mailbox (SMTP with an app password the owner sets as a
// Fly secret; climbOS never sees it) and reads replies over IMAP. Upstream
// dropped all LinkedIn automation in July 2026: nothing here, or there, signs in
// to LinkedIn, visits profiles or sends connection requests.
//
// Every 10 minutes (and when someone presses "Check now"), per workspace with an
// `openoutreach` connection (URL and token sealed in connections):
//   1. health    ask the bridge whether it can send; record it on the connection.
//   2. stop      tell it to stop people in cancelled batches or on the
//                do-not-contact list (added after they were pushed).
//   3. push      for approved batches whose approval still matches (re-checked
//                with outreach_approval_matches() right before), render each
//                person's emails and push at most the owner's daily limit of new
//                people (UTC day), and never more while earlier ones still wait
//                for their first email.
//   4. send      run one OpenOutSend pass (read mail, send what is due).
//   5. results   pull each open person's state into outreach_items, activities,
//                contacts.outreach_status, suppressions (someone asked to stop)
//                and contacts.email_status (bounced).
// Nothing is sent without an owner-approved batch, and pausing outreach in
// settings stops steps 3 and 4.

import {
  composeEmails,
  itemStatusFromBridge,
  TERMINAL_ITEM_STATUSES,
  type BridgeLead,
  type OutreachItemStatus,
  type OutreachStep,
  type OutreachVars,
} from "@climbos/leads/outreach";
import type { Database, Queryable } from "../db";
import type { Log } from "../log";
import { open, parseKey } from "../secrets";
import { PermanentError, runRequest, type JobContext } from "./context";

export const OPENOUTREACH_NOT_SET_UP =
  "OpenOutreach isn't set up yet. Deploy your private copy (infra/openoutreach) and connect it under Leads → Outreach.";

// ---------------------------------------------------------------------------
// The bridge client
// ---------------------------------------------------------------------------

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type BridgeConfig = { url: string; token: string };

export type BridgeHealth = {
  ok: boolean;
  /** True when OpenOutSend has what a send needs (mailbox connected, operator named). */
  ready: boolean;
  missing?: string[];
  message?: string;
  mailbox?: string | null;
  versions?: Record<string, string>;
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

export type PushBody = { follow_up_days: number[]; leads: PushLead[] };
export type PushResult = { stored: string[]; suppressed: string[]; skipped: { lead_id: string; reason: string }[] };
export type SendResult = Record<string, number | string>;

export interface Bridge {
  health(): Promise<BridgeHealth>;
  push(batchId: string, body: PushBody): Promise<PushResult>;
  /** suppress: also put the address on OpenOutSend's permanent list (climbOS do-not-contact), not just stop this batch. */
  stop(leads: { lead_id: string; email: string; batch_id: string; suppress: boolean }[], reason: string): Promise<{ stopped: number }>;
  send(): Promise<SendResult>;
  results(leadIds: string[]): Promise<BridgeLead[]>;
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

/** The bridge's HTTP API (infra/openoutreach/bridge/server.py). Never logs or returns the token. */
export function httpBridge(cfg: BridgeConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i)): Bridge {
  const base = cfg.url.replace(/\/+$/, "");
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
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
      if (res.status === 401 || res.status === 403) throw new BridgeError("The bridge refused the token. Paste the current BRIDGE_TOKEN again.", res.status);
      const msg = (json as { error?: unknown } | null)?.error;
      throw new BridgeError(typeof msg === "string" ? msg.slice(0, 300) : `The bridge answered ${res.status}.`, res.status);
    }
    return json as T;
  }
  return {
    health: () => call<BridgeHealth>("GET", "/v1/health"),
    push: (batchId, body) => call<PushResult>("POST", `/v1/batches/${encodeURIComponent(batchId)}/leads`, body, 60_000),
    stop: (leads, reason) => call<{ stopped: number }>("POST", "/v1/stop", { leads, reason }),
    // One pass reads the mailbox and may send a few emails; give it time.
    send: () => call<SendResult>("POST", "/v1/send", {}, 170_000),
    results: async (leadIds) => (await call<{ leads?: BridgeLead[] }>("POST", "/v1/results", { lead_ids: leadIds })).leads ?? [],
  };
}

// ---------------------------------------------------------------------------
// The task
// ---------------------------------------------------------------------------

export type OpenOutreachDeps = {
  db: Database;
  /** CONNECTIONS_KEY (32 bytes, base64); defaults to the environment. */
  connectionsKey?: string;
  fetch?: FetchLike;
  /** Tests replace the bridge. */
  bridge?: (cfg: BridgeConfig) => Bridge;
};

export type SyncSummary = {
  ready: boolean;
  paused: boolean;
  stopped: number;
  pushed: number;
  skipped: number;
  updated: number;
  send?: SendResult;
  held?: string[];
};

export type SyncOutcome = { kind: "not_connected" } | { kind: "unreachable"; message: string } | { kind: "ok"; summary: SyncSummary };

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Unknown error").slice(0, 500);

export function makeOpenOutreachSync(deps: OpenOutreachDeps) {
  return async (payload: unknown, ctx: JobContext): Promise<void> => {
    const p = (payload ?? {}) as Record<string, unknown>;
    if (typeof p.request_id === "string") {
      // "Check now" from the app: one workspace, result on its job request.
      return runRequest(deps.db, "openoutreach_sync", payload, ctx, async (req) => {
        const r = await syncWorkspace(deps, req.workspaceId, ctx.log);
        if (r.kind === "not_connected") throw new PermanentError(OPENOUTREACH_NOT_SET_UP);
        if (r.kind === "unreachable") throw new PermanentError(r.message);
        return r.summary;
      });
    }
    // Cron: every connected workspace.
    const workspaces = await deps.db.asService(async (q) =>
      (
        await q.query<{ workspace_id: string }>(
          `select distinct workspace_id from public.connections
           where provider = 'openoutreach' and status <> 'revoked' and secret_ciphertext is not null
           limit 500`,
        )
      ).rows.map((r) => r.workspace_id),
    );
    for (const ws of workspaces) {
      const log = ctx.log.child({ workspace_id: ws });
      try {
        const r = await syncWorkspace(deps, ws, log);
        if (r.kind === "ok") log.info("openoutreach sync", { pushed: r.summary.pushed, updated: r.summary.updated, stopped: r.summary.stopped });
      } catch (e) {
        log.warn("openoutreach sync failed", { error: e });
      }
    }
  };
}

type ConnRow = { id: string; secret_ciphertext: string | null };

async function recordHealth(deps: OpenOutreachDeps, ws: string, connId: string, ok: boolean, error: string | null, health?: BridgeHealth) {
  // Only what the page shows; never the token or URL.
  const shown = { ok: health?.ok ?? false, ready: health?.ready ?? false, missing: health?.missing ?? [], mailbox: health?.mailbox ?? null, versions: health?.versions ?? {} };
  await deps.db.asService((q) =>
    q.query(
      `update public.connections set status = $3::public.connection_status, last_error = $4,
         settings = settings || jsonb_build_object('health', $5::jsonb),
         last_synced_at = case when $3 = 'connected' then now() else last_synced_at end, updated_at = now()
       where id = $1 and workspace_id = $2`,
      [connId, ws, ok ? "connected" : "error", error, JSON.stringify({ ...shown, checked_at: new Date().toISOString() })],
    ),
  );
}

export async function syncWorkspace(deps: OpenOutreachDeps, ws: string, log: Log): Promise<SyncOutcome> {
  const conn = await deps.db.asService(async (q) =>
    (
      await q.query<ConnRow>(
        `select id, secret_ciphertext from public.connections
         where workspace_id = $1 and provider = 'openoutreach' and status <> 'revoked'
         order by updated_at desc limit 1`,
        [ws],
      )
    ).rows[0],
  );
  if (!conn?.secret_ciphertext) return { kind: "not_connected" };

  const rawKey = deps.connectionsKey ?? process.env.CONNECTIONS_KEY?.trim();
  if (!rawKey) {
    const message = "CONNECTIONS_KEY isn't set on the worker, so it can't open the bridge token.";
    await recordHealth(deps, ws, conn.id, false, message);
    return { kind: "unreachable", message };
  }
  let cfg: BridgeConfig;
  try {
    const parsed = JSON.parse(open(conn.secret_ciphertext, parseKey(rawKey))) as Partial<BridgeConfig>;
    if (typeof parsed.url !== "string" || typeof parsed.token !== "string") throw new Error("incomplete");
    cfg = { url: parsed.url, token: parsed.token };
  } catch {
    const message = "The saved bridge URL and token couldn't be opened. Connect the bridge again.";
    await recordHealth(deps, ws, conn.id, false, message);
    return { kind: "unreachable", message };
  }
  const bridge = deps.bridge ? deps.bridge(cfg) : httpBridge(cfg, deps.fetch);

  // 1. health
  let health: BridgeHealth;
  try {
    health = await bridge.health();
  } catch (e) {
    const message = errorText(e);
    await recordHealth(deps, ws, conn.id, false, message);
    return { kind: "unreachable", message };
  }
  const ready = health.ok === true && health.ready === true;
  const notReady = ready
    ? null
    : health.message || (health.missing?.length ? `Not ready to send: set ${health.missing.join(", ")} on the OpenOutreach app.` : "Not ready to send.");
  await recordHealth(deps, ws, conn.id, health.ok === true, notReady, health);

  const settings = await deps.db.asService(async (q) =>
    (
      await q.query<{ daily_limit: number; paused: boolean; sender_name: string | null; postal_address: string | null }>(
        "select daily_limit, paused, sender_name, postal_address from public.outreach_settings where workspace_id = $1",
        [ws],
      )
    ).rows[0],
  );
  const paused = settings?.paused ?? false;
  const summary: SyncSummary = { ready, paused, stopped: 0, pushed: 0, skipped: 0, updated: 0 };

  // 2. stop people in cancelled batches, or put on the do-not-contact list after they were pushed
  summary.stopped = await stopWhereNeeded(deps, ws, bridge);

  // 3. push, within the daily limit
  if (ready && !paused && settings) {
    const pushed = await pushDue(deps, ws, bridge, settings, log);
    summary.pushed = pushed.pushed;
    summary.skipped = pushed.skipped;
    if (pushed.held.length) summary.held = pushed.held;
  }

  // 4. one send pass, only when someone is waiting on one
  const openCount = await deps.db.asService(async (q) =>
    Number(
      (await q.query<{ n: string }>("select count(*)::text as n from public.outreach_items where workspace_id = $1 and status in ('pushed', 'emailed')", [ws]))
        .rows[0]?.n ?? 0,
    ),
  );
  if (ready && !paused && openCount > 0) {
    try {
      summary.send = await bridge.send();
    } catch (e) {
      log.warn("openoutreach send pass failed", { error: e });
      await deps.db.asService((q) =>
        q.query("update public.connections set last_error = $3 where id = $1 and workspace_id = $2", [conn.id, ws, `Send pass failed: ${errorText(e)}`]),
      );
    }
  }

  // 5. results
  if (openCount > 0) summary.updated = await pullResults(deps, ws, bridge);

  await deps.db.asService((q) =>
    q.query(
      `update public.outreach_batches b set status = 'done', finished_at = now()
       where b.workspace_id = $1 and b.status = 'sending'
         and not exists (select 1 from public.outreach_items i where i.batch_id = b.id and i.status in ('queued', 'pushed', 'emailed'))`,
      [ws],
    ),
  );
  return { kind: "ok", summary };
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function stopWhereNeeded(deps: OpenOutreachDeps, ws: string, bridge: Bridge): Promise<number> {
  const rows = await deps.db.asService(async (q) =>
    (
      await q.query<{ id: string; email: string; batch_id: string; reason: string }>(
        `select i.id, i.email, i.batch_id,
           case when b.status = 'cancelled' then 'cancelled' else 'suppressed' end as reason
         from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
         where i.workspace_id = $1 and i.status in ('pushed', 'emailed')
           and (b.status = 'cancelled' or exists (
             select 1 from public.suppressions s where s.workspace_id = $1
               and (s.value = i.email or s.value = split_part(i.email, '@', 2))))
         limit 500`,
        [ws],
      )
    ).rows,
  );
  if (!rows.length) return 0;
  await bridge.stop(
    rows.map((r) => ({ lead_id: r.id, email: r.email, batch_id: r.batch_id, suppress: r.reason === "suppressed" })),
    "climbOS: cancelled or on the do-not-contact list",
  );
  await deps.db.asService(async (q) => {
    for (const r of rows) await setItemStatus(q, ws, r.id, { status: "stopped", outcome: r.reason });
  });
  return rows.length;
}

type BatchRow = { id: string; steps: OutreachStep[] };
type ItemRow = { id: string; email: string; linkedin_url: string | null; vars: OutreachVars };

async function pushDue(
  deps: OpenOutreachDeps,
  ws: string,
  bridge: Bridge,
  settings: { daily_limit: number; sender_name: string | null; postal_address: string | null },
  log: Log,
): Promise<{ pushed: number; skipped: number; held: string[] }> {
  const out = { pushed: 0, skipped: 0, held: [] as string[] };
  if (!settings.sender_name?.trim() || !settings.postal_address?.trim()) return out;
  const footer = { senderName: settings.sender_name, postalAddress: settings.postal_address };

  const counts = await deps.db.asService(async (q) =>
    (
      await q.query<{ today: string; waiting: string }>(
        `select count(*) filter (where pushed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc')::text as today,
                count(*) filter (where status = 'pushed')::text as waiting
         from public.outreach_items where workspace_id = $1 and pushed_at is not null`,
        [ws],
      )
    ).rows[0],
  );
  let allowance = Math.min(settings.daily_limit - Number(counts?.today ?? 0), settings.daily_limit - Number(counts?.waiting ?? 0));
  if (allowance <= 0) return out;

  const batches = await deps.db.asService(async (q) =>
    (
      await q.query<BatchRow>(
        `select id, steps from public.outreach_batches
         where workspace_id = $1 and status in ('approved', 'sending') order by approved_at, created_at limit 20`,
        [ws],
      )
    ).rows,
  );
  for (const b of batches) {
    if (allowance <= 0) break;
    // Re-check the approval right before anything leaves climbOS.
    const items = await deps.db.asService(async (q) => {
      const ok = (await q.query<{ ok: boolean }>("select public.outreach_approval_matches($1) as ok", [b.id])).rows[0]?.ok === true;
      if (!ok) {
        await q.query("update public.outreach_batches set last_error = $3 where id = $1 and workspace_id = $2", [
          b.id,
          ws,
          "The approval no longer matches this batch (did the sender details change?). Cancel it and build a new one.",
        ]);
        return null;
      }
      // Anyone put on the do-not-contact list since approval is skipped, never pushed.
      await q.query(
        `update public.outreach_items i set status = 'skipped', outcome = 'suppressed', updated_at = now()
         where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and exists (
           select 1 from public.suppressions s where s.workspace_id = $2
             and (s.value = i.email or s.value = split_part(i.email, '@', 2)))`,
        [b.id, ws],
      );
      return (
        await q.query<ItemRow>(
          `select i.id, i.email, i.linkedin_url, i.vars from public.outreach_items i
           join public.contacts c on c.id = i.contact_id
           where i.batch_id = $1 and i.workspace_id = $2 and i.status = 'queued' and c.unsubscribed_at is null
           order by i.created_at, i.id limit $3`,
          [b.id, ws, allowance],
        )
      ).rows;
    });
    if (items === null) {
      out.held.push(b.id);
      log.warn("outreach approval no longer matches; holding batch", { batch_id: b.id });
      continue;
    }
    if (!items.length) continue;

    const leads: PushLead[] = [];
    const missing: { id: string; outcome: string }[] = [];
    for (const it of items) {
      const emails = composeEmails(b.steps, it.vars ?? {}, footer);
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

    const res = await bridge.push(b.id, { follow_up_days: b.steps.slice(1).map((s) => Number(s.delay_days)), leads });
    const stored = new Set(res.stored ?? []);
    const suppressed = new Set(res.suppressed ?? []);
    const skipped = new Map((res.skipped ?? []).map((s) => [s.lead_id, s.reason]));
    await deps.db.asService(async (q) => {
      for (const l of leads) {
        if (suppressed.has(l.lead_id)) {
          await setItemStatus(q, ws, l.lead_id, { status: "skipped", outcome: "suppressed_by_openoutreach" });
        } else if (stored.has(l.lead_id)) {
          const { rows } = await q.query(
            "update public.outreach_items set status = 'pushed', pushed_at = now(), updated_at = now() where id = $1 and workspace_id = $2 and status = 'queued' returning contact_id",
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

async function pullResults(deps: OpenOutreachDeps, ws: string, bridge: Bridge): Promise<number> {
  const ids = await deps.db.asService(async (q) =>
    (
      await q.query<{ id: string }>(
        "select id from public.outreach_items where workspace_id = $1 and status in ('pushed', 'emailed') order by pushed_at limit 500",
        [ws],
      )
    ).rows.map((r) => r.id),
  );
  if (!ids.length) return 0;
  const leads = await bridge.results(ids);
  const wanted = new Set(ids);
  let updated = 0;
  await deps.db.asService(async (q) => {
    for (const l of leads) {
      if (!wanted.has(l.lead_id)) continue;
      const next = itemStatusFromBridge(l);
      if (next.status === "pushed") continue;
      if (await setItemStatus(q, ws, l.lead_id, { ...next, emailedAt: l.emailed_at, repliedAt: l.replied_at, excerpt: l.reply_excerpt })) updated += 1;
    }
  });
  return updated;
}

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
 * email_status 'invalid' when the address bounced. False when nothing changed
 * (same status, or the item already ended).
 */
async function setItemStatus(
  q: Queryable,
  ws: string,
  itemId: string,
  next: { status: OutreachItemStatus; outcome: string | null; emailedAt?: string | null; repliedAt?: string | null; excerpt?: string | null },
): Promise<boolean> {
  const terminal = TERMINAL_ITEM_STATUSES.includes(next.status);
  const { rows } = await q.query<{ contact_id: string; company_id: string | null; batch_id: string; email: string }>(
    `update public.outreach_items set status = $3, outcome = coalesce($4, outcome),
       emailed_at = coalesce(emailed_at, $5::timestamptz, case when $3 = 'emailed' then now() end),
       replied_at = coalesce(replied_at, $6::timestamptz),
       reply_excerpt = coalesce(left($7, 600), reply_excerpt),
       finished_at = case when $8 then coalesce(finished_at, now()) else finished_at end,
       updated_at = now()
     where id = $1 and workspace_id = $2 and status <> $3
       and status not in ('replied', 'opted_out', 'bounced', 'finished', 'stopped', 'skipped')
     returning contact_id, company_id, batch_id, email`,
    [itemId, ws, next.status, next.outcome ? next.outcome.slice(0, 60) : null, next.emailedAt ?? null, next.repliedAt ?? null, next.excerpt ?? null, terminal],
  );
  const it = rows[0];
  if (!it) return false;
  if (next.status === "skipped") return true;
  await q.query("update public.contacts set outreach_status = $3, outreach_at = now() where id = $1 and workspace_id = $2", [it.contact_id, ws, next.status]);
  const title = ACTIVITY_TITLE[next.status];
  if (title) {
    await q.query(
      `insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
       values ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        ws,
        it.contact_id,
        it.company_id,
        `outreach.${next.status}`,
        title,
        JSON.stringify({ batch_id: it.batch_id, item_id: itemId, outcome: next.outcome, excerpt: next.excerpt ? next.excerpt.slice(0, 300) : undefined }),
      ],
    );
  }
  if (next.status === "opted_out") {
    await q.query(
      `insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'asked to stop (outreach reply)')
       on conflict (workspace_id, value) do nothing`,
      [ws, it.email],
    );
  }
  if (next.status === "bounced") {
    await q.query("update public.contacts set email_status = 'invalid' where id = $1 and workspace_id = $2", [it.contact_id, ws]);
  }
  return true;
}
