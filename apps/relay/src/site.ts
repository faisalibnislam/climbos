// First-party website events (docs/site-intent.md): the part of the relay
// that takes events from the climbOS script on a team's own websites and
// queues them for the team's sending Mac, one Durable Object per site key.
// Plain code over a SQLite-shaped interface, so it runs in the Worker
// (ctx.storage.sql) and in tests (node:sqlite).
//
// - Only registered site keys, only from their own domains (the Origin
//   header; a browser always sends it with a POST), at most 16 KB and 20
//   events a request, rate limited per site and per visitor.
// - No IP address is stored or logged: only the country Cloudflare gives
//   (cf.country), and only on events.
// - Events wait at most 30 days and are deleted as soon as the Mac confirms
//   it has them (ack).
// - The team's Mac registers each site with the team's relay token (the same
//   one as sync); the first registration records the token's hash, and only
//   that token may change, pull or remove the site afterwards.

import { SITE_SCRIPT } from "./site-script";
import { REVEAL, RevealCache, type RevealCompany } from "./reveal";

export type SiteConfig = {
  domains: string[];
  consent: "banner" | "external";
  strict: boolean;
  bannerText?: string | null;
  policyUrl?: string | null;
  /** Visitor reveal (reveal.ts): the workspace's Owner or an Admin turned it on. Off unless the Mac says so. */
  reveal?: boolean;
  /** At most this many free lookups a day for the site (the provider's free allowance). */
  revealDailyMax?: number;
  /**
   * Paid lookups past the free ones (an Owner or Admin turned them on): the team whose budget
   * ledger pays (its relay tag) and the team's monthly cap in dollars with the settings' time.
   * The team's object checks that the site's token is the team's before it reserves anything.
   */
  revealPaid?: { team: string; capUsd: number; setAt: number };
};

export const LIMITS = {
  bodyBytes: 16 * 1024,
  eventsPerRequest: 20,
  perSitePerMinute: 1200,
  perVisitorPerMinute: 60,
  queueMax: 200_000,
  retentionMs: 30 * 86_400_000,
  pullMax: 1000,
} as const;

export const SITE_KEY = /^cs_[a-f0-9]{32}$/;
const VISITOR = /^[a-z0-9]{16,32}$/;
const CLICK_ID = /^[a-f0-9]{24}$/;
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,189}\.[a-z]{2,63}$/i;

/** The SQLite calls the queue needs (Durable Object storage.sql, or a test adapter). */
export interface SqlLike {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(query: string, ...bindings: unknown[]): { toArray(): T[] };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** CORS for the collect endpoint: the site's own origin only. */
export const corsHeaders = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  vary: "Origin",
});

/**
 * A request body as text, reading at most `max` bytes: anything longer comes back as null without
 * the rest being read, so a huge body from a script can't fill the Worker's memory.
 */
export async function readBodyLimited(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Whether a request's Origin is one of the site's domains (or a subdomain of one), over http(s). */
export function originAllowed(origin: string | null, domains: readonly string[]): boolean {
  if (!origin) return false;
  let host: string;
  try {
    const u = new URL(origin);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    host = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** A fixed one-minute window per key. Kept in memory: a restarted object starts afresh, which only ever lets a little more through. */
export class RateLimiter {
  private counts = new Map<string, { window: number; n: number }>();
  constructor(private readonly limit: number, private readonly windowMs = 60_000) {}
  /** Counts `n` hits; false (and nothing counted) when that would pass the limit. */
  hit(key: string, now: number, n = 1): boolean {
    const window = Math.floor(now / this.windowMs);
    const c = this.counts.get(key);
    const used = c && c.window === window ? c.n : 0;
    if (used + n > this.limit) return false;
    this.counts.set(key, { window, n: used + n });
    if (this.counts.size > 10_000) for (const [k, v] of this.counts) if (v.window !== window) this.counts.delete(k);
    return true;
  }
}

/** What is stored per event (no IP address, no user agent, nothing the script didn't send). */
export type StoredEvent = { a?: string; t: "pv" | "lv" | "fm" | "ct"; p: string; r?: string; cid?: string; em?: string; l?: string; ms?: number; country?: string; co?: { d: string; n: string; k: string } };

export type ParseResult = { events: StoredEvent[]; visitor: string | null; rejected: number; beforeConsent: number } | { error: string; status: number };

/** Checks a collect body against the site's settings. Invalid events are dropped (and counted); a body without one valid event is refused. */
export function parseCollect(body: string, cfg: SiteConfig): ParseResult {
  if (new TextEncoder().encode(body).length > LIMITS.bodyBytes) return { error: "Too large", status: 413 };
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return { error: "Bad JSON", status: 400 };
  }
  if (!input || typeof input !== "object") return { error: "Bad body", status: 400 };
  const { a, e } = input as { a?: unknown; e?: unknown };
  if (!Array.isArray(e) || e.length === 0 || e.length > LIMITS.eventsPerRequest) return { error: `Send 1 to ${LIMITS.eventsPerRequest} events`, status: 400 };
  const visitor = typeof a === "string" && VISITOR.test(a) ? a : null;
  if (a !== undefined && !visitor) return { error: "Bad visitor id", status: 400 };
  const events: StoredEvent[] = [];
  let rejected = 0;
  let beforeConsent = 0;
  for (const raw of e) {
    if (!raw || typeof raw !== "object") {
      rejected++;
      continue;
    }
    const r = raw as Record<string, unknown>;
    const t = r.t;
    if ((t !== "pv" && t !== "lv" && t !== "fm" && t !== "ct") || typeof r.p !== "string" || !r.p.startsWith("/") || r.p.length > 300) {
      rejected++;
      continue;
    }
    if (!visitor) {
      // Before consent: nothing under the strict default; else an anonymous page view and nothing more.
      if (cfg.strict || t !== "pv") {
        beforeConsent++;
        continue;
      }
      const ev: StoredEvent = { t, p: r.p.split(/[?#]/, 1)[0]! };
      if (typeof r.r === "string" && /^[a-z0-9.-]{1,253}$/.test(r.r)) ev.r = r.r;
      events.push(ev);
      continue;
    }
    const ev: StoredEvent = { a: visitor, t, p: r.p.split(/[?#]/, 1)[0]! };
    if (typeof r.r === "string" && /^[a-z0-9.-]{1,253}$/.test(r.r)) ev.r = r.r;
    if (typeof r.cid === "string" && CLICK_ID.test(r.cid)) ev.cid = r.cid;
    if (t === "fm") {
      if (typeof r.em !== "string" || r.em.length > 254 || !EMAIL.test(r.em.trim())) {
        rejected++;
        continue;
      }
      ev.em = r.em.trim().toLowerCase();
    }
    if ((t === "fm" || t === "ct") && typeof r.l === "string" && r.l.trim()) ev.l = r.l.trim().slice(0, 80);
    if (t === "lv") {
      const ms = Number(r.ms);
      if (!Number.isFinite(ms) || ms < 0) {
        rejected++;
        continue;
      }
      ev.ms = Math.min(Math.round(ms), 30 * 60_000);
    }
    events.push(ev);
  }
  if (!events.length) return { error: beforeConsent ? "No consent" : "No valid events", status: beforeConsent ? 403 : 400 };
  return { events, visitor, rejected, beforeConsent };
}

/** A site's settings from the Mac's registration, checked. */
export function parseRegistration(body: string): SiteConfig | null {
  let input: unknown;
  try {
    input = JSON.parse(body || "{}");
  } catch {
    return null;
  }
  const r = (input ?? {}) as Record<string, unknown>;
  const domains = Array.isArray(r.domains) ? r.domains.filter((d): d is string => typeof d === "string").map((d) => d.toLowerCase()) : [];
  if (!domains.length || domains.length > 10 || !domains.every((d) => HOST.test(d))) return null;
  if (r.consent !== "banner" && r.consent !== "external") return null;
  const bannerText = typeof r.bannerText === "string" && r.bannerText.trim() ? r.bannerText.trim().slice(0, 300) : null;
  const policyUrl = typeof r.policyUrl === "string" && /^https:\/\/[^\s"'<>]{1,490}$/.test(r.policyUrl) ? r.policyUrl : null;
  const reveal = r.reveal === true;
  const max = Math.round(Number(r.revealDailyMax));
  const revealDailyMax = Number.isFinite(max) && max >= 1 ? Math.min(max, 10_000) : REVEAL.defaultDailyMax;
  const p = (r.revealPaid ?? null) as { team?: unknown; capUsd?: unknown; setAt?: unknown } | null;
  const cap = Number(p?.capUsd);
  const setAt = Number(p?.setAt);
  const revealPaid =
    reveal && p && typeof p.team === "string" && /^[a-f0-9]{12,64}$/.test(p.team) && Number.isFinite(cap) && cap >= 0 && cap <= 10_000 && Number.isFinite(setAt) && setAt >= 0
      ? { team: p.team, capUsd: cap, setAt: Math.floor(setAt) }
      : null;
  return { domains, consent: r.consent, strict: r.strict !== false, bannerText, policyUrl, ...(reveal ? { reveal, revealDailyMax } : {}), ...(revealPaid ? { revealPaid } : {}) };
}

/** The script for a site, with its settings and the address events go to. */
export function renderScript(siteKey: string, cfg: SiteConfig, base: string): string {
  const config = {
    k: siteKey,
    u: `${base.replace(/\/$/, "")}/v1/sites/${siteKey}/collect`,
    m: cfg.consent,
    s: cfg.strict ? 1 : 0,
    ...(cfg.bannerText ? { b: cfg.bannerText } : {}),
    ...(cfg.policyUrl ? { l: cfg.policyUrl } : {}),
  };
  // JSON in a script: "<" escaped so banner text can't close the tag or open a comment, and
  // U+2028/U+2029 escaped for older parsers. Replaced with a function: a string replacement would read
  // "$'", "$`", "$&" and "$$" in the banner text as patterns and break the script.
  const json = JSON.stringify(config).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return SITE_SCRIPT.replace("__CLIMBOS_CONFIG__", () => json);
}

type Meta = Record<string, string>;

/** One site's queue: registration, intake, pulls and acks, status and expiry. */
export class SiteQueueCore {
  private ready = false;
  private queued = 0;
  private readonly siteLimit = new RateLimiter(LIMITS.perSitePerMinute);
  private readonly visitorLimit = new RateLimiter(LIMITS.perVisitorPerMinute);

  readonly reveal: RevealCache;

  constructor(private readonly sql: SqlLike, private readonly now: () => number = Date.now) {
    this.reveal = new RevealCache(sql, now);
  }

  private init() {
    if (this.ready) return;
    this.sql.exec("create table if not exists meta (key text primary key, value text not null)");
    this.sql.exec("create table if not exists events (id integer primary key autoincrement, at integer not null, body text not null)");
    this.sql.exec("create index if not exists events_at on events (at)");
    this.queued = Number(this.sql.exec<{ n: number }>("select count(*) as n from events").toArray()[0]?.n ?? 0);
    this.ready = true;
  }

  private meta(): Meta {
    return Object.fromEntries(this.sql.exec<{ key: string; value: string }>("select key, value from meta").toArray().map((r) => [r.key, r.value]));
  }

  private set(key: string, value: string) {
    this.sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", key, value);
  }

  private bump(key: string, n = 1) {
    if (n <= 0) return;
    this.sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = cast(cast(value as integer) + ? as text)", key, String(n), n);
  }

  config(): SiteConfig | null {
    this.init();
    const raw = this.meta().config;
    return raw ? (JSON.parse(raw) as SiteConfig) : null;
  }

  /** The hash of the team token that owns the site (for the team ledger's check on paid lookups), or null. */
  ownerHash(): string | null {
    this.init();
    return this.meta().token ?? null;
  }

  /** Whether `tokenHash` may manage this site (records it on the first registration). */
  private owns(tokenHash: string, registering: boolean): Response | null {
    const owner = this.meta().token;
    if (!owner) {
      if (!registering) return json(404, { error: "No such site" });
      this.set("token", tokenHash);
      return null;
    }
    return owner === tokenHash ? null : json(403, { error: "Wrong team token" });
  }

  /**
   * Whether a collect request should have its visitor's company looked up (reveal.ts): reveal is on
   * for the site, the origin is the site's, and the body carries a visitor id, which the script sends
   * only after consent. Checked before the address is used at all.
   */
  wantsReveal(origin: string | null, body: string): boolean {
    this.init();
    const cfg = this.config();
    if (!cfg?.reveal || this.meta().removed || !origin || !originAllowed(origin, cfg.domains)) return false;
    if (new TextEncoder().encode(body).length > LIMITS.bodyBytes) return false;
    try {
      const a = (JSON.parse(body) as { a?: unknown } | null)?.a;
      return typeof a === "string" && VISITOR.test(a);
    } catch {
      return false;
    }
  }

  /** A browser's events. `country` is Cloudflare's two-letter code, or null; `company` the visitor's network's company (reveal.ts), or null. */
  collect(origin: string | null, body: string, country: string | null, company: RevealCompany | null = null): Response {
    this.init();
    const cfg = this.config();
    if (!cfg || this.meta().removed) return json(404, { error: "No such site" });
    if (!origin || !originAllowed(origin, cfg.domains)) {
      this.bump("rejected_origin");
      // Only the host, for Admin › Websites ("events came from …"): never a path or anything else.
      try {
        if (origin) this.set("last_rejected_origin", new URL(origin).host.slice(0, 253));
      } catch {
        // not a URL
      }
      return json(403, { error: "Origin not allowed" });
    }
    const cors = corsHeaders(origin);
    const parsed = parseCollect(body, cfg);
    if ("error" in parsed) {
      this.bump(parsed.status === 403 ? "rejected_consent" : "rejected_invalid");
      return json(parsed.status, { error: parsed.error }, cors);
    }
    const now = this.now();
    if (!this.siteLimit.hit("site", now, parsed.events.length) || (parsed.visitor && !this.visitorLimit.hit(parsed.visitor, now, parsed.events.length))) {
      this.bump("rejected_rate", parsed.events.length);
      return json(429, { error: "Slow down" }, { ...cors, "retry-after": "60" });
    }
    if (this.queued + parsed.events.length > LIMITS.queueMax) {
      this.bump("rejected_full", parsed.events.length);
      return json(503, { error: "Queue full" }, cors);
    }
    const cc = country && /^[A-Z]{2}$/.test(country) && country !== "XX" && country !== "T1" ? country : undefined;
    // The company goes only on a consenting visitor's events, and only while reveal is on.
    const co = company && cfg.reveal ? { d: company.domain, n: company.name, k: company.kind } : null;
    for (const ev of parsed.events) {
      const out: StoredEvent = cc ? { ...ev, country: cc } : { ...ev };
      if (co && out.a) out.co = co;
      this.sql.exec("insert into events (at, body) values (?, ?)", now, JSON.stringify(out));
    }
    this.queued += parsed.events.length;
    this.set("last_event_at", String(now));
    this.bump("accepted", parsed.events.length);
    this.bump("rejected_invalid", parsed.rejected);
    this.bump("rejected_consent", parsed.beforeConsent);
    return new Response(null, { status: 204, headers: { ...cors, "cache-control": "no-store" } });
  }

  /** The team's Mac: register or update, pull, ack, status, remove, rekey. */
  manage(action: "register" | "pull" | "ack" | "status" | "remove" | "rekey", tokenHash: string, body: string, revealProvider: string | null = null): Response {
    this.init();
    const denied = this.owns(tokenHash, action === "register");
    if (denied) return denied;
    let input: Record<string, unknown> = {};
    try {
      input = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    } catch {
      return json(400, { error: "Bad JSON" });
    }

    // The team's key changed (someone was removed, team-auth.ts): a Mac with the old token hands the site to the new
    // one. Only the current owner token can do it.
    if (action === "rekey") {
      const next = typeof input.tokenHash === "string" ? input.tokenHash : "";
      if (!/^[a-f0-9]{64}$/.test(next) || next === tokenHash) return json(400, { error: "Bad new token" });
      this.set("token", next);
      return json(200, { ok: true });
    }

    if (action === "register") {
      const cfg = parseRegistration(body);
      if (!cfg) return json(400, { error: "Bad site settings" });
      // Reveal turned off: the range cache and its salt go.
      if (!cfg.reveal) this.reveal.clear();
      this.set("config", JSON.stringify(cfg));
      this.sql.exec("delete from meta where key = 'removed'");
      return json(200, { ok: true });
    }

    if (action === "pull") {
      const n = Math.max(1, Math.min(LIMITS.pullMax, Number(input.limit) || 500));
      const rows = this.sql.exec<{ id: number; at: number; body: string }>("select id, at, body from events order by id limit ?", n + 1).toArray();
      const events = rows.slice(0, n).map((r) => ({ id: Number(r.id), at: Number(r.at), ...(JSON.parse(r.body) as StoredEvent) }));
      return json(200, { events, more: rows.length > n });
    }

    if (action === "ack") {
      const upTo = Number(input.upTo);
      if (!Number.isSafeInteger(upTo) || upTo < 0) return json(400, { error: "Bad upTo" });
      const before = this.queued;
      this.sql.exec("delete from events where id <= ?", upTo);
      this.queued = Number(this.sql.exec<{ n: number }>("select count(*) as n from events").toArray()[0]?.n ?? 0);
      return json(200, { deleted: before - this.queued, queued: this.queued });
    }

    if (action === "remove") {
      this.sql.exec("delete from events");
      this.reveal.clear();
      this.queued = 0;
      this.set("removed", String(this.now()));
      this.sql.exec("delete from meta where key = 'config'");
      return json(200, { ok: true });
    }

    const m = this.meta();
    const oldest = this.sql.exec<{ at: number | null }>("select min(at) as at from events").toArray()[0]?.at ?? null;
    const num = (k: string) => Number(m[k] ?? 0);
    return json(200, {
      registered: Boolean(m.config) && !m.removed,
      queued: this.queued,
      oldestAt: oldest === null ? null : Number(oldest),
      lastEventAt: m.last_event_at ? Number(m.last_event_at) : null,
      accepted: num("accepted"),
      rejected: { origin: num("rejected_origin"), consent: num("rejected_consent"), rate: num("rejected_rate"), invalid: num("rejected_invalid"), full: num("rejected_full") },
      lastRejectedOrigin: m.last_rejected_origin ?? null,
      reveal: (() => {
        const cfg = m.config ? (JSON.parse(m.config) as SiteConfig) : null;
        const c = this.reveal.counts();
        return {
          on: Boolean(cfg?.reveal),
          provider: revealProvider,
          ready: Boolean(cfg?.reveal && revealProvider),
          dailyMax: cfg?.revealDailyMax ?? REVEAL.defaultDailyMax,
          paid: Boolean(cfg?.revealPaid),
          ledger: cfg?.revealPaid ? this.reveal.ledger() : null,
          today: c,
        };
      })(),
    });
  }

  /** Deletes events older than the retention. Returns how many are left (so the caller knows whether to look again). */
  expire(): number {
    this.init();
    this.sql.exec("delete from events where at < ?", this.now() - LIMITS.retentionMs);
    this.reveal.expire();
    this.queued = Number(this.sql.exec<{ n: number }>("select count(*) as n from events").toArray()[0]?.n ?? 0);
    return this.queued;
  }
}
