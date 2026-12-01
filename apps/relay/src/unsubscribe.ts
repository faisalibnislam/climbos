// Unsubscribe links for a team's outreach (docs/outreach.md "Unsubscribe
// links from the Mac app"). The Macs sign each link with the team's
// unsubscribe secret; the relay can't check the signature (it never has the
// secret), so it only keeps well-formed tokens in a queue in the team's
// Durable Object, and the sending Mac pulls them, checks each signature and
// unsubscribes the person (forged tokens are dropped there). Nothing else is
// stored: no address, no IP, no user agent.
//
// GET shows a confirmation page (link scanners open GETs, so a GET never
// unsubscribes). POST queues: our own button, or the mailbox's one-click
// request (RFC 8058, body "List-Unsubscribe=One-Click"). Same rules and
// wording as the web app's /u/[token].
//
// Plain code over a SQLite-shaped interface, so it runs in the Worker and in
// tests on node:sqlite.

import type { SqlLike } from "./site";

/** v1.<workspace b64url>.<contact b64url>.<signature b64url> (packages/messaging unsubscribeToken). */
export const UNSUB_TOKEN = /^v1\.[A-Za-z0-9_-]{4,200}\.[A-Za-z0-9_-]{4,200}\.[A-Za-z0-9_-]{20,100}$/;

export const UNSUB_LIMITS = {
  /** Tokens waiting at most; more than this and the relay asks the person to try later (the Mac is far behind). */
  queued: 20_000,
  /** Kept at most this long if no Mac pulls them. */
  keepMs: 60 * 86_400_000,
  pull: 500,
} as const;

const HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function page(status: number, title: string, body: string, form = ""): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f7f4; --card:#fff; --fg:#1a1a1a; --muted:#5c5c57; --line:#e4e4de; --btn:#C3EF88; --btn-ink:#1f2a12; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111110; --card:#1b1b19; --fg:#f2f2ee; --muted:#a3a39c; --line:#2c2c29; } }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--fg);
    font:15px/1.5 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; padding:16px; box-sizing:border-box; }
  main { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:28px; max-width:420px; width:100%; }
  h1 { font-size:19px; margin:0 0 8px; } p { margin:0 0 16px; color:var(--muted); }
  button { font:inherit; font-weight:600; border:0; border-radius:8px; padding:9px 16px; background:var(--btn); color:var(--btn-ink); cursor:pointer; }
</style></head>
<body><main><h1>${title}</h1><p>${body}</p>${form}</main></body></html>`;
  return new Response(html, { status, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
}

const invalid = () => page(400, "This link doesn't work", "The unsubscribe link is incomplete or was changed. Use the link in the latest email, or reply to it and ask to be removed.");
const later = () => page(503, "Try again shortly", "We couldn't process this right now. Please try the link again in a few minutes, or reply to the email and ask to be removed.");

export class UnsubQueueCore {
  private ready = false;

  constructor(private readonly sql: SqlLike, private readonly now: () => number = Date.now) {}

  private init() {
    if (this.ready) return;
    this.sql.exec("create table if not exists unsubs (id integer primary key autoincrement, token text not null unique, received_at integer not null)");
    this.ready = true;
  }

  /** The public link. `known`: the team exists on this relay (a Mac has pushed to it). */
  request(method: string, token: string, body: string, known: boolean): Response {
    if (method === "GET") {
      if (!known || !UNSUB_TOKEN.test(token)) return invalid();
      return page(
        200,
        "Unsubscribe from these emails?",
        "You'll stop getting emails from this business. It takes effect within a few minutes.",
        `<form method="post"><input type="hidden" name="confirm" value="1"><button type="submit">Unsubscribe</button></form>`,
      );
    }
    if (method !== "POST") return new Response("POST or GET", { status: 405, headers: HEADERS });
    const oneClick = new URLSearchParams(body.slice(0, 2000)).get("List-Unsubscribe") === "One-Click";
    if (!known || !UNSUB_TOKEN.test(token)) return oneClick ? new Response("Invalid link", { status: 400, headers: HEADERS }) : invalid();
    this.init();
    this.prune();
    const queued = this.sql.exec<{ n: number }>("select count(*) as n from unsubs").toArray()[0]!.n;
    if (queued >= UNSUB_LIMITS.queued) return oneClick ? new Response("Unavailable", { status: 503, headers: HEADERS }) : later();
    this.sql.exec("insert into unsubs (token, received_at) values (?, ?) on conflict (token) do nothing", token, this.now());
    if (oneClick) return new Response("Unsubscribed", { status: 200, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8" } });
    return page(200, "You're unsubscribed", "You won't get any more emails from this business. If this was a mistake, reply to one of their emails and ask to be added back.");
  }

  /** The sending Mac (already authenticated by the team token): pull a batch, or acknowledge up to an id. */
  manage(action: "unsubs" | "unsubs_ack", input: unknown): Response {
    this.init();
    if (action === "unsubs") {
      const limit = Math.max(1, Math.min(UNSUB_LIMITS.pull, Number((input as { limit?: unknown })?.limit) || UNSUB_LIMITS.pull));
      const rows = this.sql.exec<{ id: number; token: string; received_at: number }>("select id, token, received_at from unsubs order by id limit ?", limit + 1).toArray();
      return json(200, { items: rows.slice(0, limit).map((r) => ({ id: r.id, token: r.token, at: r.received_at })), more: rows.length > limit });
    }
    const upTo = Number((input as { upTo?: unknown })?.upTo);
    if (!Number.isSafeInteger(upTo) || upTo < 0) return json(400, { error: "upTo" });
    this.sql.exec("delete from unsubs where id <= ?", upTo);
    return json(200, { ok: true });
  }

  private prune() {
    this.sql.exec("delete from unsubs where received_at < ?", this.now() - UNSUB_LIMITS.keepMs);
  }
}
