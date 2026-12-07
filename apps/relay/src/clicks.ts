// Click tracking for a team's outreach (gap G10, owner decision 2026-12-07:
// clicks only, no open tracking). A tracked link is
//
//   https://<relay or the team's tracking CNAME>/o/<team tag>/t/c/<token>
//
// where the token is `<body>.<mac>`: body is base64url JSON
// [message id, "c", destination], mac the first 22 base64url characters of
// HMAC-SHA256(key = "<click key>:outreach-tracking", body) (the same token the
// Macs' rewrite_links writes). The click key is derived on the Macs from the
// team's unsubscribe secret and registered here by a Mac with the team token;
// it can't be turned back into that secret. So, unlike unsubscribes, the relay
// checks the signature itself and redirects only to a link climbOS put in an
// email: never an open redirect. A link with a bad signature gets an error
// page, not a redirect.
//
// Each click is queued for the sending Mac (same pull/ack shape as
// unsubscribes); the Mac checks the signature again and records it. Nothing
// else is kept: no address, no IP, no user agent. A HEAD request (link
// previews, some scanners) redirects without queueing, and requests that look
// like mail security scanners are queued marked `bot` so the Mac can leave
// them out of the counts.
//
// Plain code over a SQLite-shaped interface, so it runs in the Worker and in
// tests on node:sqlite.

import type { SqlLike } from "./site";

export const CLICK_TOKEN = /^[A-Za-z0-9_-]{8,3000}\.[A-Za-z0-9_-]{22}$/;

export const CLICK_LIMITS = {
  /** Clicks waiting at most; past this new clicks still redirect but aren't queued. */
  queued: 50_000,
  /** Kept at most this long if no Mac pulls them. */
  keepMs: 60 * 86_400_000,
  pull: 500,
  /** Click keys kept (the newest first), so links in emails sent before a key change keep working. */
  keys: 3,
} as const;

const HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const broken = () =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>This link doesn't work</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;padding:16px}main{max-width:420px}h1{font-size:19px;margin:0 0 8px}</style></head>
<body><main><h1>This link doesn't work</h1><p>The link is incomplete or was changed. Use the link in the original email.</p></main></body></html>`,
    { status: 400, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } },
  );

/** User agents of link scanners and previewers (matched case-insensitively; the agent itself is never stored). */
const BOT = /bot|crawler|spider|preview|scanner|safelinks|proofpoint|mimecast|barracuda|urldefense|python-requests|curl\/|wget|headless|go-http-client|okhttp|java\//i;

function fromB64url(s: string): Uint8Array | null {
  try {
    const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function toB64url(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The token's mac with one key (the Macs' tracking_token signature). */
export async function clickMac(key: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(`${key}:outreach-tracking`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toB64url(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body))).slice(0, 22);
}

function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The destination a click token stands for when one of `keys` signed it, else null. */
export async function readClickToken(keys: readonly string[], token: string): Promise<string | null> {
  if (!CLICK_TOKEN.test(token)) return null;
  const [body, mac] = token.split(".") as [string, string];
  let ok = false;
  for (const k of keys) if (same(await clickMac(k, body), mac)) ok = true;
  if (!ok) return null;
  const raw = fromB64url(body);
  if (!raw) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    if (!Array.isArray(v) || typeof v[0] !== "string" || v[1] !== "c" || typeof v[2] !== "string") return null;
    const url = new URL(v[2]);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export class ClickQueueCore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly now: () => number = Date.now,
  ) {}

  private init() {
    if (this.ready) return;
    this.sql.exec("create table if not exists clicks (id integer primary key autoincrement, token text not null, received_at integer not null, bot integer not null default 0)");
    this.sql.exec("create table if not exists click_keys (key text primary key, added_at integer not null)");
    this.ready = true;
  }

  private keys(): string[] {
    return this.sql.exec<{ key: string }>("select key from click_keys order by added_at desc").toArray().map((r) => r.key);
  }

  /** The public link: redirect when the signature is good (queueing a GET), else an error page. */
  async request(method: string, token: string, userAgent: string | null): Promise<Response> {
    if (method !== "GET" && method !== "HEAD") return new Response("GET only", { status: 405, headers: HEADERS });
    // Malformed (or a team that doesn't exist here): nothing to look up, nothing stored.
    if (!CLICK_TOKEN.test(token)) return broken();
    this.init();
    const url = await readClickToken(this.keys(), token);
    if (!url) return broken();
    if (method === "GET") {
      this.sql.exec("delete from clicks where received_at < ?", this.now() - CLICK_LIMITS.keepMs);
      const queued = this.sql.exec<{ n: number }>("select count(*) as n from clicks").toArray()[0]!.n;
      if (queued < CLICK_LIMITS.queued) this.sql.exec("insert into clicks (token, received_at, bot) values (?, ?, ?)", token, this.now(), BOT.test(userAgent ?? "") || !userAgent ? 1 : 0);
    }
    return new Response(null, { status: 302, headers: { ...HEADERS, location: url } });
  }

  /** The Macs (already authenticated by the team token): register the click key, pull a batch, or acknowledge up to an id. */
  manage(action: "click_key" | "clicks" | "clicks_ack", input: unknown): Response {
    this.init();
    if (action === "click_key") {
      const key = (input as { key?: unknown })?.key;
      if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return json(400, { error: "key" });
      this.sql.exec("insert into click_keys (key, added_at) values (?, ?) on conflict (key) do nothing", key, this.now());
      const keep = this.keys().slice(0, CLICK_LIMITS.keys);
      this.sql.exec(`delete from click_keys where key not in (${keep.map(() => "?").join(", ")})`, ...keep);
      return json(200, { ok: true });
    }
    if (action === "clicks") {
      const limit = Math.max(1, Math.min(CLICK_LIMITS.pull, Number((input as { limit?: unknown })?.limit) || CLICK_LIMITS.pull));
      const rows = this.sql.exec<{ id: number; token: string; received_at: number; bot: number }>("select id, token, received_at, bot from clicks order by id limit ?", limit + 1).toArray();
      return json(200, { items: rows.slice(0, limit).map((r) => ({ id: r.id, token: r.token, at: r.received_at, bot: r.bot === 1 })), more: rows.length > limit });
    }
    const upTo = Number((input as { upTo?: unknown })?.upTo);
    if (!Number.isSafeInteger(upTo) || upTo < 0) return json(400, { error: "upTo" });
    this.sql.exec("delete from clicks where id <= ?", upTo);
    return json(200, { ok: true });
  }
}
