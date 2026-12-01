// What the outreach engine needs from the outside world. Every part can be
// replaced in tests (fake Gmail and Graph clients, a fixed clock, no network).

import { reacherClient, type ReacherConfig, type ReacherVerdict } from "@climbos/leads";
import { loadReacherConfig } from "../platform-keys";
import { promises as dns } from "@climbos/platform/dns";
import type { Database, Queryable } from "../db";
import type { Log } from "../log";
import { open, parseKey, seal } from "../secrets";
import { refreshAccessToken, ReconnectError, type FetchLike, type OAuthClient } from "../tasks/own-mailbox";
import { gmailClient, graphClient, type MailClient } from "./providers";
import { imapClient, type ImapSecret, type SmtpImapFactories } from "./imap";
import type { OutreachAi } from "./ai";

export type Verdict = "valid" | "risky" | "invalid" | "unknown";

export type EngineDeps = {
  db: Database;
  log?: Log;
  now?: () => Date;
  rand?: () => number;
  /** CONNECTIONS_KEY by default. */
  connectionsKey?: string;
  fetch?: FetchLike;
  oauth?: { google?: OAuthClient; microsoft?: OAuthClient };
  /** Tests replace the token refresh and the provider clients. */
  refresh?: (provider: "gmail" | "outlook", refreshToken: string, scopes: string[]) => Promise<{ accessToken: string; refreshToken?: string }>;
  client?: (m: { provider: "gmail" | "outlook"; address: string; mailboxId: string }, accessToken: string) => MailClient;
  /**
   * UNSUBSCRIBE_SECRET and OUTREACH_PUBLIC_URL (else APP_URL, when https) by default; null holds cold sending
   * (every email needs a working link). The Mac app passes a function: its public address is the team's relay.
   */
  unsubscribe?: PublicLinks | null | (() => PublicLinks | null);
  /** Tests replace climbOS pool mailboxes' SMTP and IMAP connections. */
  pool?: SmtpImapFactories;
  /** Link and open tracking: the signing secret and climbOS's tracking host. */
  tracking?: { secret: string; base: string } | null;
  /** Address checks before a first email (Reacher). Without one, only addresses already checked are sent to. */
  verify?: ((email: string) => Promise<Verdict>) | null;
  /** MX lookups for provider matching. */
  mx?: (domain: string) => Promise<string[]>;
  /** Tests replace staff seed mailboxes' clients. */
  seedClient?: (s: { id: string; provider: "gmail" | "outlook" | "yahoo"; address: string }) => MailClient;
  /** Labels and drafted answers. */
  ai?: OutreachAi | null;
  /** Queues a Graphile job (graphile_worker.add_job by default). */
  enqueue?: (task: string, payload: Record<string, unknown>, opts: { queue: string; jobKey: string; runAt?: Date }) => Promise<void>;
  signal?: AbortSignal;
};

export const nowOf = (d: EngineDeps) => d.now?.() ?? new Date();
export const randOf = (d: EngineDeps) => d.rand ?? Math.random;

export function keyOf(d: EngineDeps): Buffer | null {
  const raw = d.connectionsKey ?? process.env.CONNECTIONS_KEY?.trim();
  if (!raw) return null;
  try {
    return parseKey(raw);
  } catch {
    return null;
  }
}

/** Where unsubscribe links point and the key that signs them. relay: the team's relay answers unsubscribes only (no click tracking). */
export type PublicLinks = { secret: string; appUrl: string; relay?: boolean };

export function unsubscribeOf(d: EngineDeps): PublicLinks | null {
  if (d.unsubscribe !== undefined) return typeof d.unsubscribe === "function" ? d.unsubscribe() : d.unsubscribe;
  const secret = process.env.UNSUBSCRIBE_SECRET?.trim() ?? "";
  const appUrl = process.env.OUTREACH_PUBLIC_URL?.trim() || process.env.APP_URL?.trim() || "";
  return secret.length >= 32 && /^https:\/\//.test(appUrl) ? { secret, appUrl, ...(process.env.OUTREACH_PUBLIC_URL?.trim() ? { relay: true } : {}) } : null;
}

export function trackingOf(d: EngineDeps): { secret: string; base: string } | null {
  if (d.tracking !== undefined) return d.tracking;
  const u = unsubscribeOf(d);
  if (!u) return null;
  const base = process.env.OUTREACH_TRACKING_BASE?.trim();
  // The relay answers unsubscribes only: without a tracking host, links stay as written.
  if (u.relay) return base ? { secret: u.secret, base } : null;
  return { secret: u.secret, base: base || u.appUrl };
}

function oauthOf(d: EngineDeps, provider: "gmail" | "outlook"): OAuthClient | null {
  const c =
    provider === "gmail"
      ? (d.oauth?.google ?? { clientId: process.env.GOOGLE_CLIENT_ID?.trim() ?? "", clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "" })
      : (d.oauth?.microsoft ?? { clientId: process.env.MICROSOFT_CLIENT_ID?.trim() ?? "", clientSecret: process.env.MICROSOFT_CLIENT_SECRET?.trim() ?? "" });
  return c.clientId && c.clientSecret ? c : null;
}

/**
 * Reacher (the admin console's "reacher" key, else REACHER_URL / REACHER_SECRET)
 * and DNS. With a database the key is read from the console and re-read every
 * five minutes; Reacher on Fly sleeps when idle, so the client waits for it to wake.
 */
export function engineDepsFromEnv(env: NodeJS.ProcessEnv = process.env, db?: Database): Pick<EngineDeps, "verify" | "mx"> {
  const url = env.REACHER_URL?.trim();
  const secret = env.REACHER_SECRET?.trim() || undefined;
  let cached: { at: number; client: ((email: string) => Promise<ReacherVerdict>) | null } | null = null;
  const fromEnv: ReacherConfig | null = url ? { baseUrl: url, ...(secret ? { secret } : {}) } : null;
  const client = async () => {
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.client;
    const config = db ? await db.asService((q) => loadReacherConfig(q, env)).catch(() => fromEnv) : fromEnv;
    cached = { at: Date.now(), client: config ? reacherClient(config) : null };
    return cached.client;
  };
  return {
    verify: db || url ? async (email) => {
      const verify = await client();
      // Not set up: the address stays unchecked, so the item is skipped as not verified.
      if (!verify) return "unknown";
      return (await verify(email)).status;
    } : null,
    mx: async (domain) => (await dns.resolveMx(domain).catch(() => [])).map((m) => m.exchange),
  };
}

export type MailboxRow = {
  id: string;
  workspace_id: string;
  connection_id: string | null;
  /** oauth: the team's own mailbox; managed: one of climbOS's pool mailboxes (pool_mailbox_id). */
  source: "oauth" | "provider" | "managed";
  pool_mailbox_id: string | null;
  provider: "gmail" | "outlook";
  address: string;
  sender_name: string | null;
  signature: string | null;
  daily_limit: number;
  min_gap_minutes: number;
  random_gap_minutes: number;
  send_days: number[];
  send_start_minute: number;
  send_end_minute: number;
  time_zone: string | null;
  status: "active" | "paused" | "error" | "warming";
  capabilities: string[];
  health: Record<string, unknown>;
  warmup_enabled: boolean;
  warmup_started_at: string | null;
  warmup_slow: boolean;
  warmup_target: number;
  next_send_at: string | null;
  last_sent_at: string | null;
  sync_cursor: string | null;
  last_synced_at: string | null;
  created_at: string;
};

export const MAILBOX_COLUMNS = `m.id, m.workspace_id, m.connection_id, m.source, m.pool_mailbox_id, m.provider, m.address, m.sender_name, m.signature, m.daily_limit, m.min_gap_minutes,
  m.random_gap_minutes, m.send_days::int[] as send_days, m.send_start_minute, m.send_end_minute, m.time_zone, m.status, m.capabilities, m.health,
  m.warmup_enabled, m.warmup_started_at, m.warmup_slow, m.warmup_target, m.next_send_at, m.last_sent_at, m.sync_cursor, m.last_synced_at, m.created_at`;

export async function loadMailbox(q: Queryable, id: string): Promise<MailboxRow | null> {
  return (await q.query<MailboxRow>(`select ${MAILBOX_COLUMNS} from public.outreach_mailboxes m where m.id = $1`, [id])).rows[0] ?? null;
}

const tokens = new Map<string, { token: string; until: number }>();

/** Forgets cached access tokens (tests). */
export function clearTokenCache() {
  tokens.clear();
}

export class NotReady extends Error {
  override name = "NotReady";
}

const PROVIDER = { gmail: "Gmail", outlook: "Outlook" } as const;

/** Marks a mailbox as needing a new sign-in, once, and tells the owners in plain words. */
export async function needsSignIn(d: EngineDeps, m: Pick<MailboxRow, "id" | "workspace_id" | "provider" | "address" | "connection_id"> & Partial<Pick<MailboxRow, "source" | "pool_mailbox_id">>) {
  if (m.source === "managed") return poolRefused(d, m);
  await d.db.asService(async (q) => {
    const { rows } = await q.query(
      `update public.outreach_mailboxes set status = 'error', status_reason = $3, updated_at = now() where id = $1 and workspace_id = $2 and status <> 'error' returning id`,
      [m.id, m.workspace_id, `${PROVIDER[m.provider]} needs you to sign in again.`],
    );
    if (m.connection_id) await q.query("update public.connections set status = 'error', last_error = $3, updated_at = now() where id = $1 and workspace_id = $2", [m.connection_id, m.workspace_id, `${PROVIDER[m.provider]} needs you to sign in again.`]);
    if (rows.length) {
      await q.query("select public.notify($1, 'outreach.reconnect', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')", [
        m.workspace_id,
        `Sign in to ${m.address} again`,
        `${PROVIDER[m.provider]} stopped letting climbOS use this mailbox. Sending from it is on hold until you sign in again.`,
      ]);
    }
  });
}

/**
 * A climbOS pool mailbox refused its password: staff fix it, not the team. The
 * pool mailbox is paused with the reason (its trigger pauses the team's mailbox
 * with "climbOS paused this sending mailbox"), and Admins are told once.
 */
async function poolRefused(d: EngineDeps, m: Pick<MailboxRow, "id" | "workspace_id" | "address"> & Partial<Pick<MailboxRow, "pool_mailbox_id">>) {
  if (!m.pool_mailbox_id) return;
  await d.db.asService(async (q) => {
    const { rows } = await q.query(
      `update public.outreach_pool_mailboxes set status = 'paused', status_reason = 'The mail server refused its password.', last_error = 'The mail server refused its password.', updated_at = now()
       where id = $1 and status = 'active' returning id`,
      [m.pool_mailbox_id],
    );
    if (rows.length) {
      await q.query("select public.notify($1, 'outreach.reconnect', $2, $3, '/admin/outreach', 'owners')", [
        m.workspace_id,
        `climbOS sending mailbox ${m.address} needs its password again`,
        "Its mail server refused the saved app password, so it's paused. An Admin can enter a new one in Admin › Managed sending.",
      ]);
    }
  });
}

type PoolRow = { id: string; status: string; password_ciphertext: string | null; smtp_host: string | null; smtp_port: number | null; imap_host: string | null; imap_port: number | null };

/** The SMTP and IMAP client for one of climbOS's pool mailboxes, or NotReady when managed sending can't use it now. */
async function openPoolClient(d: EngineDeps, m: MailboxRow, key: Buffer): Promise<MailClient> {
  const p = await d.db.asService(async (q) => {
    const on = (await q.query<{ on: boolean }>("select public.outreach_managed_enabled() as on")).rows[0]?.on === true;
    if (!on) throw new NotReady("climbOS managed sending is switched off.");
    return (
      await q.query<PoolRow>("select id, status, password_ciphertext, smtp_host, smtp_port, imap_host, imap_port from public.outreach_pool_mailboxes where id = $1", [m.pool_mailbox_id])
    ).rows[0];
  });
  if (!p) throw new NotReady("This climbOS sending mailbox was removed from the pool.");
  if (p.status !== "active") throw new NotReady("climbOS paused this sending mailbox.");
  if (!p.password_ciphertext) throw new NotReady("climbOS is reconnecting this sending mailbox.");
  let password: string;
  try {
    password = open(p.password_ciphertext, key);
  } catch {
    throw new NotReady("This climbOS sending mailbox's password was saved on another team key. An Admin enters it again in Admin › Managed sending.");
  }
  const secret: ImapSecret = {
    password,
    ...(p.smtp_host ? { smtp_host: p.smtp_host } : {}),
    ...(p.smtp_port ? { smtp_port: p.smtp_port } : {}),
    ...(p.imap_host ? { imap_host: p.imap_host } : {}),
    ...(p.imap_port ? { imap_port: p.imap_port } : {}),
  };
  return imapClient(m.provider, m.address, secret, d.pool ?? {});
}

/** A client for one mailbox, with a fresh access token (cached for 45 minutes). */
export async function openClient(d: EngineDeps, m: MailboxRow): Promise<MailClient> {
  if (m.source === "managed") {
    const key = keyOf(d);
    if (!key) throw new NotReady("Sending from mailboxes isn't switched on yet.");
    const c = await openPoolClient(d, m, key);
    // A refused password at any step pauses the pool mailbox for staff.
    const guard = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
      try {
        return await fn(...a);
      } catch (e) {
        if (e instanceof ReconnectError) await poolRefused(d, m);
        throw e;
      }
    };
    return {
      provider: c.provider,
      address: c.address,
      send: guard(c.send.bind(c)),
      changes: guard(c.changes.bind(c)),
      fetchRaw: guard(c.fetchRaw.bind(c)),
      findByRfcId: guard(c.findByRfcId.bind(c)),
      modify: guard(c.modify.bind(c)),
    };
  }
  const key = keyOf(d);
  const client = oauthOf(d, m.provider);
  if (!key || (!client && !d.refresh)) throw new NotReady("Sending from mailboxes isn't switched on yet.");
  const make = (token: string) => (d.client ? d.client({ provider: m.provider, address: m.address, mailboxId: m.id }, token) : (m.provider === "gmail" ? gmailClient : graphClient)(token, m.address, d.fetch ?? ((u, i) => fetch(u, i))));
  const cached = tokens.get(m.id);
  if (cached && cached.until > Date.now()) return make(cached.token);
  const conn = await d.db.asService(async (q) =>
    (await q.query<{ id: string; secret_ciphertext: string | null; scopes: string[] }>("select id, secret_ciphertext, scopes from public.connections where id = $1 and workspace_id = $2", [m.connection_id, m.workspace_id])).rows[0],
  );
  if (!conn?.secret_ciphertext) {
    await needsSignIn(d, m);
    throw new ReconnectError("The mailbox's sign-in is missing.");
  }
  let refreshToken: string;
  try {
    refreshToken = open(conn.secret_ciphertext, key);
  } catch {
    await needsSignIn(d, m);
    throw new ReconnectError("The mailbox's saved sign-in couldn't be opened.");
  }
  try {
    const t = d.refresh ? await d.refresh(m.provider, refreshToken, conn.scopes ?? []) : await refreshAccessToken(m.provider, refreshToken, client!, d.fetch ?? ((u, i) => fetch(u, i)), conn.scopes ?? []);
    if (t.refreshToken) {
      const sealed = seal(t.refreshToken, key);
      await d.db.asService((q) => q.query("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", [conn.id, m.workspace_id, sealed]));
    }
    tokens.set(m.id, { token: t.accessToken, until: Date.now() + 45 * 60_000 });
    return make(t.accessToken);
  } catch (e) {
    if (e instanceof ReconnectError) await needsSignIn(d, m);
    throw e;
  }
}
