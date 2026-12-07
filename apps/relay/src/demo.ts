// "Request a demo" from climbos.app's landing page (docs/gaps-2026-12.md G38, owner decision 2026-12-07). climbOS is
// invite-only: a visitor asks, the request waits here, and the team's Mac holding the sending lease pulls it into
// Admin › Demo requests, where an Owner or Admin approves (the invite goes through the sign-in service) or declines.
//
// The requests live in the intake team's Durable Object (the team whose relay tag is INTAKE_TEAM), in their own
// table, and leave the relay once a Mac acknowledges them. Spam resistance without CAPTCHA services:
//   * a honeypot field people never see (filled: a quiet "thanks", nothing stored);
//   * a time check: the form says when it was shown; under 3 seconds or over a day is refused;
//   * at most 5 requests an hour from one address and 60 an hour in all;
//   * one waiting request per email (asking again updates it), and a cap on how many wait.
// The address is only kept as a salted hash for the hour the rate limit needs; nothing else about the visitor is.
//
// Plain code over a SQLite-shaped interface, so it runs in the Worker and in tests on node:sqlite.

import type { SqlLike } from "./site";

export const DEMO_LIMITS = {
  bodyBytes: 8 * 1024,
  minFillMs: 3_000,
  maxFillMs: 24 * 3_600_000,
  perAddressHour: 5,
  perHour: 60,
  /** Requests waiting at most (the Macs are far behind if this fills up). */
  queued: 2_000,
  /** Kept at most this long if no Mac pulls them. */
  keepMs: 90 * 86_400_000,
  pull: 200,
} as const;

/** Where the landing page lives. More origins (a preview, local development) come from DEMO_ORIGINS. */
export const DEMO_ORIGINS = ["https://climbos.app", "https://www.climbos.app"];

export function allowedOrigins(extra: string | undefined): string[] {
  const more = (extra ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter((o) => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o));
  return [...DEMO_ORIGINS, ...more];
}

export const demoCors = (origin: string): Record<string, string> => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  vary: "Origin",
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** Trimmed text without control characters (new lines kept where `lines`), or null when empty. */
function clean(v: unknown, lines = false): string | null {
  if (typeof v !== "string") return null;
  const t = v
    .replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, lines ? "" : " ")
    .trim();
  return t ? t : null;
}

export type DemoInput = { name?: unknown; email?: unknown; company?: unknown; website?: unknown; message?: unknown; company_url?: unknown; t?: unknown };
export type DemoRow = { seq: number; id: string; name: string; email: string; company: string | null; website: string | null; message: string | null; created_at: number; updated_at: number; asked: number };

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class DemoQueueCore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly now: () => number = Date.now,
    private readonly uuid: () => string = () => crypto.randomUUID(),
  ) {}

  private init() {
    if (this.ready) return;
    this.sql.exec(
      `create table if not exists demo_requests (seq integer primary key autoincrement, id text not null unique, email text not null unique,
        name text not null, company text, website text, message text, created_at integer not null, updated_at integer not null, asked integer not null default 1)`,
    );
    this.sql.exec("create table if not exists demo_hits (at integer not null, who text not null)");
    this.sql.exec("create index if not exists demo_hits_at on demo_hits (at)");
    this.sql.exec("create table if not exists demo_meta (key text primary key, value text not null)");
    this.ready = true;
  }

  /** A salt for this relay's address hashes, made once; the hashes themselves are gone within the hour. */
  private salt(): string {
    const have = this.sql.exec<{ value: string }>("select value from demo_meta where key = 'salt'").toArray()[0]?.value;
    if (have) return have;
    const s = this.uuid() + this.uuid();
    this.sql.exec("insert into demo_meta (key, value) values ('salt', ?)", s);
    return s;
  }

  /** A visitor's request (the body is the form as JSON). `address`: the visitor's IP, only hashed. */
  async submit(body: string, address: string | null): Promise<Response> {
    let input: DemoInput;
    try {
      input = JSON.parse(body) as DemoInput;
    } catch {
      return json(400, { error: "That didn't go through. Please reload the page and try again." });
    }
    if (!input || typeof input !== "object") return json(400, { error: "That didn't go through. Please reload the page and try again." });
    // Only bots fill the hidden field: they get the same answer as people, and nothing is kept.
    if (clean(input.company_url)) return json(200, { ok: true });

    const shownAt = Number(input.t);
    const now = this.now();
    if (!Number.isFinite(shownAt) || shownAt <= 0) return json(400, { error: "That didn't go through. Please reload the page and try again." });
    if (now - shownAt < DEMO_LIMITS.minFillMs) return json(400, { error: "That was quick. Please check your details and send again." });
    if (now - shownAt > DEMO_LIMITS.maxFillMs) return json(400, { error: "This page has been open a long time. Please reload it and send again." });

    const name = clean(input.name);
    const email = (clean(input.email) ?? "").toLowerCase();
    const company = clean(input.company);
    const website = clean(input.website);
    const message = clean(input.message, true);
    if (!name || name.length > 120) return json(400, { error: "Enter your name." });
    if (email.length > 254 || !EMAIL.test(email)) return json(400, { error: "Enter a valid email address." });
    if ((company?.length ?? 0) > 160 || (website?.length ?? 0) > 300 || (message?.length ?? 0) > 2000) return json(400, { error: "That's a bit long. Please shorten it." });

    this.init();
    this.sql.exec("delete from demo_hits where at < ?", now - 3_600_000);
    this.sql.exec("delete from demo_requests where updated_at < ?", now - DEMO_LIMITS.keepMs);
    const who = address ? await sha256(`${this.salt()}:${address}`) : "unknown";
    const fromHere = this.sql.exec<{ n: number }>("select count(*) as n from demo_hits where who = ?", who).toArray()[0]!.n;
    if (fromHere >= DEMO_LIMITS.perAddressHour) return json(429, { error: "You've sent a few requests already. We'll be in touch soon." });
    const all = this.sql.exec<{ n: number }>("select count(*) as n from demo_hits").toArray()[0]!.n;
    if (all >= DEMO_LIMITS.perHour) return json(429, { error: "We're getting a lot of requests right now. Please try again in an hour." });

    const existing = this.sql.exec<{ id: string; created_at: number; asked: number }>("select id, created_at, asked from demo_requests where email = ?", email).toArray()[0];
    if (!existing) {
      const waiting = this.sql.exec<{ n: number }>("select count(*) as n from demo_requests").toArray()[0]!.n;
      if (waiting >= DEMO_LIMITS.queued) return json(503, { error: "We can't take requests right now. Please try again later." });
    }
    this.sql.exec("insert into demo_hits (at, who) values (?, ?)", now, who);
    // Asking again before a Mac collected it: the same request with the new details, queued again (a new seq).
    if (existing) this.sql.exec("delete from demo_requests where email = ?", email);
    this.sql.exec(
      "insert into demo_requests (id, email, name, company, website, message, created_at, updated_at, asked) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      existing?.id ?? this.uuid(),
      email,
      name,
      company,
      website,
      message,
      existing?.created_at ?? now,
      now,
      (existing?.asked ?? 0) + 1,
    );
    return json(200, { ok: true });
  }

  /** The team's Mac (already checked against the team token): a batch to pull, or an acknowledgement up to a seq. */
  manage(action: "demo_requests" | "demo_requests_ack", input: unknown): Response {
    this.init();
    if (action === "demo_requests") {
      const limit = Math.max(1, Math.min(DEMO_LIMITS.pull, Number((input as { limit?: unknown })?.limit) || DEMO_LIMITS.pull));
      const rows = this.sql.exec<DemoRow>("select seq, id, name, email, company, website, message, created_at, updated_at, asked from demo_requests order by seq limit ?", limit + 1).toArray();
      return json(200, {
        items: rows.slice(0, limit).map((r) => ({ seq: r.seq, id: r.id, name: r.name, email: r.email, company: r.company, website: r.website, message: r.message, createdAt: r.created_at, updatedAt: r.updated_at, asked: r.asked })),
        more: rows.length > limit,
      });
    }
    const upTo = Number((input as { upTo?: unknown })?.upTo);
    if (!Number.isSafeInteger(upTo) || upTo < 0) return json(400, { error: "upTo" });
    this.sql.exec("delete from demo_requests where seq <= ?", upTo);
    return json(200, { ok: true });
  }
}
