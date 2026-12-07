// Published landing pages (docs/gaps-2026-12.md G34): the part of the relay
// that keeps a team's published pages in R2, serves them to visitors, and
// queues their form posts for the team's sending Mac.
//
// - The Mac renders each page to static HTML with the same renderer as the
//   editor's preview, and uploads it with the team's relay token (the same
//   one as sync): `/v1/pages/<workspace>/publish`. One Durable Object per
//   workspace address keeps who owns it (the first publish records the
//   token's hash; afterwards only that token may change it), which pages are
//   live, each form's settings, the form queue and view counts.
// - R2 holds the files: pages/<workspace>/<page>.html and the page's assets
//   (CSS, fonts, images) under pages/<workspace>/_a/<content hash>.<ext>, so
//   assets can be cached for a year. A team's own domain maps to its
//   workspace in domains/<host>.
// - Visitors: /p/<workspace>/<page> on the relay's own address,
//   /<workspace>/<page> on the pages address (pages.climbos.app), and
//   /<page> on a team's own domain (a CNAME to the pages address, checked
//   when it is set). The HTML only links to relative paths, so one file
//   works on all three.
// - Forms post to <page address>/form: honeypot, a time check (the page's
//   script stamps when it loaded; under 2.5 s is a bot), rate limits per
//   page and per visitor (a salted hash of the address, kept in memory only,
//   never stored), at most 16 KB, only forms the published page has, only
//   the fields that form shows, marketing consent only where the form asks
//   for it. Nothing about the visitor is stored. The Mac pulls the queue and
//   files each response exactly as a form on the page would
//   (submit_landing_form), then acknowledges it.
// - Views: one per page per browser session (the page's script, which
//   keeps nothing but a sessionStorage flag), counted per day and pulled
//   with the forms.
//
// Plain code over SQLite- and R2-shaped interfaces, so it runs in the Worker
// and in tests (node:sqlite and a Map).

import { RateLimiter, type SqlLike } from "./site";

export const WS_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const PAGE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
export const ASSET_NAME = /^[a-f0-9]{16,64}\.(css|woff2|woff|ttf|png|jpg|jpeg|webp|gif|ico)$/;
const BLOCK_ID = /^[A-Za-z0-9_-]{1,80}$/;
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A partner tracking link's code (tracked_links.code). */
export const LINK_CODE = /^[A-Za-z0-9_-]{4,32}$/;

/** The page script's file name; every page links it as `_a/climbos-page.js` (served by the relay, never uploaded). */
export const SCRIPT_NAME = "climbos-page.js";

export const PAGE_LIMITS = {
  htmlBytes: 1_000_000,
  assetBytes: 3_000_000,
  totalBytes: 10_000_000,
  assets: 64,
  pages: 500,
  formBody: 16 * 1024,
  queued: 5_000,
  perPagePerMinute: 30,
  perVisitorPerMinute: 5,
  viewsPerPagePerMinute: 600,
  minFillMs: 2_500,
  maxOpenMs: 86_400_000,
  retentionMs: 60 * 86_400_000,
  pull: 200,
} as const;

const CONTENT_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
};

/** The R2 calls the pages need (an R2 bucket binding, or a Map in tests). */
export interface BucketObject {
  httpEtag: string;
  uploaded?: Date;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface BucketLike {
  put(key: string, value: string | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string): Promise<BucketObject | null>;
  head(key: string): Promise<{ httpEtag: string } | null>;
  delete(keys: string | string[]): Promise<unknown>;
}

/** Answers a CNAME question: the names `host` points to (lower case, no trailing dot), or null when it couldn't ask. */
export type CnameLookup = (host: string) => Promise<string[] | null>;

/** CNAME through DNS over HTTPS (Cloudflare's public resolver), for the Worker. */
export const dohCname: CnameLookup = async (host) => {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=CNAME`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) return null;
    const body = (await r.json()) as { Answer?: { type: number; data: string }[] };
    return (body.Answer ?? []).filter((a) => a.type === 5).map((a) => a.data.toLowerCase().replace(/\.$/, ""));
  } catch {
    return null;
  }
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** A form's settings from the published page: which fields it shows and what it says afterwards. */
export type FormManifest = { fields: string[]; marketing: boolean; success: string };

type PageRow = { slug: string; forms: string; assets: string; published_at: number };

export type PagesOptions = {
  now?: () => number;
  cname?: CnameLookup;
  /** The pages address (pages.climbos.app), when it is set up. */
  pagesHost?: string | null;
  /** The relay's own origin (https://sync.climbos.app), for /p/ addresses. */
  relayOrigin: string;
};

function b64bytes(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cleanManifest(input: unknown): Record<string, FormManifest> | null {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) return null;
  const out: Record<string, FormManifest> = {};
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!BLOCK_ID.test(id) || !raw || typeof raw !== "object") return null;
    const f = raw as { fields?: unknown; marketing?: unknown; success?: unknown };
    const fields = Array.isArray(f.fields) ? f.fields.filter((x): x is string => typeof x === "string" && ["name", "email", "phone", "message"].includes(x)) : ["email"];
    out[id] = { fields: [...new Set(["email", ...fields])], marketing: f.marketing === true, success: typeof f.success === "string" && f.success.trim() ? f.success.trim().slice(0, 500) : "Thanks, we'll be in touch soon." };
  }
  if (Object.keys(out).length > 20) return null;
  return out;
}

/** One workspace's published pages, form queue and view counts (one Durable Object per workspace address). */
export class PagesCore {
  private ready = false;
  private readonly now: () => number;
  private readonly formsPerPage = new RateLimiter(PAGE_LIMITS.perPagePerMinute);
  private readonly formsPerVisitor = new RateLimiter(PAGE_LIMITS.perVisitorPerMinute);
  private readonly viewsPerPage = new RateLimiter(PAGE_LIMITS.viewsPerPagePerMinute);

  constructor(
    private readonly sql: SqlLike,
    private readonly bucket: BucketLike,
    private readonly ws: string,
    private readonly opts: PagesOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  private init() {
    if (this.ready) return;
    this.sql.exec("create table if not exists meta (key text primary key, value text not null)");
    this.sql.exec("create table if not exists pages (slug text primary key, forms text not null, assets text not null, published_at integer not null)");
    this.sql.exec(
      "create table if not exists forms (id integer primary key autoincrement, page text not null, block text not null, fields text not null, enquiry integer not null, marketing integer not null, received_at integer not null)",
    );
    this.sql.exec("create table if not exists views (page text not null, day text not null, n integer not null, primary key (page, day))");
    this.sql.exec("create table if not exists clicks (id integer primary key autoincrement, code text not null, country text, referrer text, at integer not null)");
    this.ready = true;
  }

  private get(k: string): string | undefined {
    return this.sql.exec<{ value: string }>("select value from meta where key = ?", k).toArray()[0]?.value;
  }

  private set(k: string, v: string | null) {
    if (v === null) this.sql.exec("delete from meta where key = ?", k);
    else this.sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", k, v);
  }

  private page(slug: string): PageRow | undefined {
    return this.sql.exec<PageRow>("select slug, forms, assets, published_at from pages where slug = ?", slug).toArray()[0];
  }

  /** Where a page is for visitors: the team's own domain, else the pages address, else the relay's /p/. */
  url(page: string): string {
    this.init();
    const domain = this.get("domain");
    if (domain) return `https://${domain}/${page}`;
    if (this.opts.pagesHost) return `https://${this.opts.pagesHost}/${this.ws}/${page}`;
    return `${this.opts.relayOrigin.replace(/\/+$/, "")}/p/${this.ws}/${page}`;
  }

  /** Whether the workspace address has an owner yet (nothing is served before the first publish). */
  owned(): boolean {
    this.init();
    return Boolean(this.get("token"));
  }

  async manage(action: string, tokenHash: string, body: string): Promise<Response> {
    this.init();
    const owner = this.get("token");
    if (!owner) {
      if (action !== "publish" && action !== "domain" && action !== "links") return json(404, { error: "No pages here yet" });
      this.set("token", tokenHash);
    } else if (owner !== tokenHash) {
      return json(403, { error: "Another team publishes at this address" });
    }
    let input: Record<string, unknown>;
    try {
      const parsed: unknown = body ? JSON.parse(body) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { error: "Bad body" });
      input = parsed as Record<string, unknown>;
    } catch {
      return json(400, { error: "Bad JSON" });
    }
    switch (action) {
      case "publish":
        return this.publish(input);
      case "unpublish": {
        const page = typeof input.page === "string" ? input.page : "";
        if (!PAGE_SLUG.test(page)) return json(400, { error: "Bad page" });
        await this.remove(page);
        return json(200, { ok: true });
      }
      case "pull":
        return this.pull(input);
      case "ack":
        return this.ack(input);
      case "domain":
        return this.domain(input);
      case "links":
        return this.links(input);
      case "status": {
        const pages = this.sql.exec<{ slug: string; published_at: number }>("select slug, published_at from pages order by slug").toArray();
        const queued = this.sql.exec<{ n: number }>("select count(*) as n from forms").toArray()[0]!.n;
        return json(200, { pages: pages.map((p) => ({ page: p.slug, publishedAt: p.published_at, url: this.url(p.slug) })), domain: this.get("domain") ?? null, queued });
      }
      default:
        return json(404, { error: "Not found" });
    }
  }

  private async publish(input: Record<string, unknown>): Promise<Response> {
    const page = typeof input.page === "string" ? input.page : "";
    if (!PAGE_SLUG.test(page)) return json(400, { error: "Bad page" });
    if (typeof input.html !== "string" || !input.html.trim()) return json(400, { error: "No HTML" });
    const html = new TextEncoder().encode(input.html);
    if (html.byteLength > PAGE_LIMITS.htmlBytes) return json(413, { error: "The page is too large" });
    const forms = cleanManifest(input.forms);
    if (!forms) return json(400, { error: "Bad forms" });
    const list = Array.isArray(input.assets) ? input.assets : [];
    if (list.length > PAGE_LIMITS.assets) return json(413, { error: "Too many files" });
    const exists = this.page(page);
    if (!exists && (this.sql.exec<{ n: number }>("select count(*) as n from pages").toArray()[0]!.n >= PAGE_LIMITS.pages)) return json(413, { error: "Too many pages" });
    // Check every file before writing any.
    const files: { name: string; bytes: Uint8Array }[] = [];
    let total = html.byteLength;
    for (const a of list) {
      const { name, data } = (a ?? {}) as { name?: unknown; data?: unknown };
      if (typeof name !== "string" || !ASSET_NAME.test(name) || name === SCRIPT_NAME || typeof data !== "string") return json(400, { error: "Bad file" });
      const bytes = b64bytes(data);
      if (!bytes || bytes.byteLength > PAGE_LIMITS.assetBytes) return json(413, { error: `${name} is too large` });
      // Names are the content's hash, so a file can never be swapped under a page that links it.
      if (!name.startsWith((await sha256Hex(bytes)).slice(0, name.indexOf(".")))) return json(400, { error: `${name} doesn't match its content` });
      total += bytes.byteLength;
      files.push({ name, bytes });
    }
    if (total > PAGE_LIMITS.totalBytes) return json(413, { error: "The page and its files are too large" });
    for (const f of files) {
      const key = `pages/${this.ws}/_a/${f.name}`;
      if (await this.bucket.head(key)) continue;
      await this.bucket.put(key, f.bytes, { httpMetadata: { contentType: CONTENT_TYPES[f.name.split(".").pop()!]! } });
    }
    await this.bucket.put(`pages/${this.ws}/${page}.html`, html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
    const before = exists ? (JSON.parse(exists.assets) as string[]) : [];
    const names = files.map((f) => f.name);
    this.sql.exec(
      "insert into pages (slug, forms, assets, published_at) values (?, ?, ?, ?) on conflict (slug) do update set forms = excluded.forms, assets = excluded.assets, published_at = excluded.published_at",
      page,
      JSON.stringify(forms),
      JSON.stringify(names),
      this.now(),
    );
    await this.dropUnused(before.filter((n) => !names.includes(n)));
    // A renamed page: the old address goes.
    const previous = typeof input.previous === "string" && PAGE_SLUG.test(input.previous) && input.previous !== page ? input.previous : null;
    if (previous) await this.remove(previous);
    return json(200, { path: `${this.ws}/${page}`, url: this.url(page), publishedAt: this.now() });
  }

  /** Takes a page off the web (its queued responses stay until the Mac pulls them). */
  private async remove(page: string) {
    const row = this.page(page);
    await this.bucket.delete(`pages/${this.ws}/${page}.html`);
    if (!row) return;
    this.sql.exec("delete from pages where slug = ?", page);
    await this.dropUnused(JSON.parse(row.assets) as string[]);
  }

  /** Deletes files no live page links any more. */
  private async dropUnused(names: string[]) {
    if (!names.length) return;
    const used = new Set(this.sql.exec<{ assets: string }>("select assets from pages").toArray().flatMap((r) => JSON.parse(r.assets) as string[]));
    const gone = names.filter((n) => !used.has(n)).map((n) => `pages/${this.ws}/_a/${n}`);
    if (gone.length) await this.bucket.delete(gone);
  }

  private pull(input: Record<string, unknown>): Response {
    this.sql.exec("delete from forms where received_at < ?", this.now() - PAGE_LIMITS.retentionMs);
    const limit = Math.max(1, Math.min(PAGE_LIMITS.pull, Number(input.limit) || PAGE_LIMITS.pull));
    const rows = this.sql
      .exec<{ id: number; page: string; block: string; fields: string; enquiry: number; marketing: number; received_at: number }>(
        "select id, page, block, fields, enquiry, marketing, received_at from forms order by id limit ?",
        limit + 1,
      )
      .toArray();
    const views = this.sql.exec<{ page: string; day: string; n: number }>("select page, day, n from views order by day, page").toArray();
    this.sql.exec("delete from clicks where at < ?", this.now() - PAGE_LIMITS.retentionMs);
    const clicks = this.sql.exec<{ id: number; code: string; country: string | null; referrer: string | null; at: number }>("select id, code, country, referrer, at from clicks order by id limit ?", PAGE_LIMITS.pull).toArray();
    return json(200, {
      clicks,
      items: rows.slice(0, limit).map((r) => ({ id: r.id, page: r.page, block: r.block, fields: JSON.parse(r.fields) as Record<string, string>, enquiry: r.enquiry === 1, marketing: r.marketing === 1, at: r.received_at })),
      views,
      more: rows.length > limit,
    });
  }

  private ack(input: Record<string, unknown>): Response {
    const upTo = input.upTo === undefined || input.upTo === null ? null : Number(input.upTo);
    if (upTo !== null && (!Number.isSafeInteger(upTo) || upTo < 0)) return json(400, { error: "upTo" });
    if (upTo !== null) this.sql.exec("delete from forms where id <= ?", upTo);
    const clicksUpTo = Number(input.clicksUpTo);
    if (Number.isSafeInteger(clicksUpTo) && clicksUpTo > 0) this.sql.exec("delete from clicks where id <= ?", clicksUpTo);
    const views = Array.isArray(input.views) ? input.views : [];
    for (const v of views) {
      const { page, day, n } = (v ?? {}) as { page?: unknown; day?: unknown; n?: unknown };
      if (typeof page !== "string" || typeof day !== "string" || !Number.isSafeInteger(n)) continue;
      this.sql.exec("update views set n = n - ? where page = ? and day = ?", n, page, day);
    }
    this.sql.exec("delete from views where n <= 0");
    return json(200, { ok: true });
  }

  private async domain(input: Record<string, unknown>): Promise<Response> {
    const old = this.get("domain") ?? null;
    if (input.host === null || input.host === "") {
      if (old) await this.bucket.delete(`domains/${old}`);
      this.set("domain", null);
      return json(200, { host: null });
    }
    const host = typeof input.host === "string" ? input.host.trim().toLowerCase().replace(/\.$/, "") : "";
    if (!HOST.test(host) || host.length > 253) return json(400, { error: "That isn't a domain name." });
    const target = this.opts.pagesHost;
    if (!target) return json(409, { error: "Own domains need the pages address, which isn't set up on climbOS cloud yet." });
    if (host === target || host.endsWith(".climbos.app")) return json(400, { error: "Use a domain of your own." });
    const claimed = await this.bucket.get(`domains/${host}`);
    if (claimed && (await claimed.text()) !== this.ws) return json(409, { error: "Another team uses this domain." });
    // Checked here too, so a team can't take a domain that points somewhere else.
    const names = await (this.opts.cname ?? dohCname)(host);
    if (names === null) return json(502, { error: "We couldn't check the domain's DNS. Try again in a minute." });
    if (!names.includes(target)) return json(409, { error: `${host} doesn't point to ${target} yet.` });
    await this.bucket.put(`domains/${host}`, this.ws, { httpMetadata: { contentType: "text/plain" } });
    if (old && old !== host) await this.bucket.delete(`domains/${old}`);
    this.set("domain", host);
    return json(200, { host });
  }

  /** Partner tracking links (G35): adds or changes `links` ({ code, to }) and forgets `remove`. Codes another workspace has are refused. */
  private async links(input: Record<string, unknown>): Promise<Response> {
    const add = Array.isArray(input.links) ? input.links : [];
    const remove = Array.isArray(input.remove) ? input.remove : [];
    if (add.length + remove.length > 500) return json(400, { error: "Send at most 500 links" });
    const saved: string[] = [];
    const taken: string[] = [];
    for (const l of add) {
      const { code, to } = (l ?? {}) as { code?: unknown; to?: unknown };
      if (typeof code !== "string" || !LINK_CODE.test(code) || typeof to !== "string" || !/^https?:\/\/[^\s<>"]+$/i.test(to) || to.length > 2000) return json(400, { error: "Bad link" });
      const had = await this.bucket.get(`links/${code}`);
      if (had && (JSON.parse(await had.text()) as { ws?: string }).ws !== this.ws) {
        taken.push(code);
        continue;
      }
      await this.bucket.put(`links/${code}`, JSON.stringify({ ws: this.ws, to }), { httpMetadata: { contentType: "application/json" } });
      saved.push(code);
    }
    for (const code of remove) {
      if (typeof code !== "string" || !LINK_CODE.test(code)) continue;
      const had = await this.bucket.get(`links/${code}`);
      if (had && (JSON.parse(await had.text()) as { ws?: string }).ws === this.ws) await this.bucket.delete(`links/${code}`);
    }
    return json(200, { saved, taken });
  }

  /** One click on a partner link (country and referring site only, as follow_link always kept). */
  click(code: string, country: string | null, referrer: string | null): Response {
    this.init();
    if (LINK_CODE.test(code) && this.sql.exec<{ n: number }>("select count(*) as n from clicks").toArray()[0]!.n < PAGE_LIMITS.queued * 10) {
      this.sql.exec(
        "insert into clicks (code, country, referrer, at) values (?, ?, ?, ?)",
        code,
        country && /^[A-Z]{2}$/.test(country) ? country : null,
        referrer ? referrer.toLowerCase().slice(0, 120) : null,
        this.now(),
      );
    }
    return new Response(null, { status: 204 });
  }

  /** A visitor's form post. `visitor`: a salted hash of their address, for the rate limit only. */
  form(page: string, body: string, visitor: string): Response {
    this.init();
    const row = this.page(page);
    if (!row) return json(404, { error: "This page isn't taking responses right now." });
    if (new TextEncoder().encode(body).byteLength > PAGE_LIMITS.formBody) return json(413, { error: "That's too long to send." });
    const p = new URLSearchParams(body);
    const forms = JSON.parse(row.forms) as Record<string, FormManifest>;
    const manifest = forms[p.get("block") ?? ""];
    const thanks = (m?: FormManifest) => json(200, { ok: m?.success ?? "Thanks, we'll be in touch soon." });
    // Bots fill the hidden field: tell them it worked and keep nothing.
    if ((p.get("company_website") ?? "").trim()) return thanks(manifest);
    const loaded = Number(p.get("_t"));
    const now = this.now();
    if (!p.get("_t") || !Number.isFinite(loaded)) return json(400, { error: "Turn on JavaScript in your browser to send this form." });
    if (now - loaded > PAGE_LIMITS.maxOpenMs) return json(400, { error: "This page has been open a long time. Reload it and try again." });
    // Faster than a person can fill a form, or a clock from the future: a bot. Same answer, nothing kept.
    if (now - loaded < PAGE_LIMITS.minFillMs) return thanks(manifest);
    if (!manifest) return json(400, { error: "This form has changed. Reload the page and try again." });
    const limits: Record<string, number> = { name: 200, email: 254, phone: 40, message: 5000 };
    const fields: Record<string, string> = {};
    for (const k of manifest.fields) {
      const v = (p.get(k) ?? "").trim();
      if (!v) continue;
      if (v.length > limits[k]!) return json(400, { error: `The ${k} is too long.` });
      fields[k] = v;
    }
    if (!fields.email && !fields.phone) return json(400, { error: "Enter your email address." });
    if (fields.email && !EMAIL.test(fields.email)) return json(400, { error: "Enter a valid email address." });
    if (!this.formsPerVisitor.hit(visitor, now) || !this.formsPerPage.hit(page, now)) return json(429, { error: "Too many responses right now. Try again in a minute." });
    const queued = this.sql.exec<{ n: number }>("select count(*) as n from forms").toArray()[0]!.n;
    if (queued >= PAGE_LIMITS.queued) return json(503, { error: "We couldn't take this right now. Please try again later." });
    this.sql.exec(
      "insert into forms (page, block, fields, enquiry, marketing, received_at) values (?, ?, ?, ?, ?, ?)",
      page,
      p.get("block")!,
      JSON.stringify(fields),
      p.get("consent") === "on" ? 1 : 0,
      manifest.marketing && p.get("marketing") === "on" ? 1 : 0,
      now,
    );
    return thanks(manifest);
  }

  /** One view of a live page (the page's script sends at most one per browser session). */
  view(page: string): Response {
    this.init();
    const now = this.now();
    if (this.page(page) && this.viewsPerPage.hit(page, now)) {
      const day = new Date(now).toISOString().slice(0, 10);
      this.sql.exec("insert into views (page, day, n) values (?, ?, 1) on conflict (page, day) do update set n = n + 1", page, day);
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }
}

// ---------------------------------------------------------------- serving

/** The page script: stamps when the page loaded, sends the forms, counts one view per session. */
export const PAGE_SCRIPT = `(function () {
  var base = location.pathname.replace(/\\/+$/, "");
  var loaded = Date.now();
  try {
    var key = "climbos:viewed:" + base;
    if (!navigator.webdriver && !sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, "1");
      if (navigator.sendBeacon) navigator.sendBeacon(base + "/view");
    }
  } catch (e) {}
  var forms = document.querySelectorAll("form[data-climbos-form]");
  for (var i = 0; i < forms.length; i++) (function (form) {
    var stamp = form.querySelector('input[name="_t"]');
    if (stamp) stamp.value = String(loaded);
    var note = form.querySelector("[data-climbos-noscript]");
    if (note) note.hidden = true;
    var error = form.querySelector("[data-climbos-error]");
    var button = form.querySelector('button[type="submit"]');
    var thanks = form.parentNode.querySelector("[data-climbos-thanks]");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (button) { button.disabled = true; button.setAttribute("data-label", button.textContent); button.textContent = "Sending\\u2026"; }
      if (error) error.hidden = true;
      fetch(base + "/form", { method: "POST", body: new URLSearchParams(new FormData(form)), credentials: "omit" })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j && j.ok) {
            if (thanks) { thanks.textContent = j.ok; thanks.hidden = false; }
            form.hidden = true;
          } else throw new Error((j && j.error) || "We couldn't send that. Please try again.");
        })
        .catch(function (err) {
          if (error) { error.textContent = err && err.message ? err.message : "We couldn't send that. Please try again."; error.hidden = false; }
        })
        .then(function () { if (button) { button.disabled = false; button.textContent = button.getAttribute("data-label") || "Send"; } });
    });
  })(forms[i]);
})();
`;

const PAGE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  // Pages run only the relay's own script (uploads can't be scripts), embed https forms (Livoform) and https images.
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; frame-src https:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
  "permissions-policy": "interest-cohort=()",
};

const notFound = () =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Page not found</title></head><body style="font:16px/1.5 -apple-system,'Segoe UI',Helvetica,Arial,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1a1a1a"><main style="max-width:420px;padding:24px"><h1 style="font-size:20px;margin:0 0 8px">Page not found</h1><p style="margin:0;color:#5c5c57">This page doesn't exist or isn't published any more.</p></main></body></html>`,
    { status: 404, headers: { ...PAGE_HEADERS, "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=30" } },
  );

/** Serves a published page or one of its files from R2, with caching suited to each. */
export async function serveFile(bucket: BucketLike, ws: string, rest: string, req: Request): Promise<Response> {
  if (rest === `_a/${SCRIPT_NAME}`) {
    return new Response(PAGE_SCRIPT, { headers: { ...PAGE_HEADERS, "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600" } });
  }
  const asset = /^_a\/([^/]+)$/.exec(rest);
  if (asset) {
    if (!ASSET_NAME.test(asset[1]!)) return notFound();
    const obj = await bucket.get(`pages/${ws}/_a/${asset[1]}`);
    if (!obj) return notFound();
    // Named by their content, so they never change: a year, immutable.
    return new Response(await obj.arrayBuffer(), {
      headers: { ...PAGE_HEADERS, "content-type": CONTENT_TYPES[asset[1]!.split(".").pop()!]!, "cache-control": "public, max-age=31536000, immutable", etag: obj.httpEtag, "access-control-allow-origin": "*" },
    });
  }
  if (!PAGE_SLUG.test(rest)) return notFound();
  const obj = await bucket.get(`pages/${ws}/${rest}.html`);
  if (!obj) return notFound();
  const headers = {
    ...PAGE_HEADERS,
    "content-type": "text/html; charset=utf-8",
    // A minute in browsers and at the edge, then revalidated with the ETag (a new publish shows within a minute).
    "cache-control": "public, max-age=60, stale-while-revalidate=600",
    etag: obj.httpEtag,
  };
  if (req.headers.get("if-none-match") === obj.httpEtag) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : await obj.text(), { headers });
}

/** Which workspace and page a public request is for, or null when it isn't a pages request. */
export async function resolvePublic(url: URL, bucket: BucketLike, pagesHost: string | null | undefined): Promise<{ ws: string; rest: string } | null> {
  const host = url.hostname.toLowerCase();
  const p = /^\/p\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (p && WS_SLUG.test(p[1]!)) return { ws: p[1]!, rest: p[2]! };
  if (pagesHost && host === pagesHost) {
    const m = /^\/([^/]+)\/(.+)$/.exec(url.pathname);
    return m && WS_SLUG.test(m[1]!) ? { ws: m[1]!, rest: m[2]! } : null;
  }
  // A team's own domain: only once it was set and checked (domains/<host>).
  if (!HOST.test(host) || url.pathname === "/") return null;
  const mapped = await bucket.get(`domains/${host}`);
  if (!mapped) return null;
  const ws = (await mapped.text()).trim();
  return WS_SLUG.test(ws) ? { ws, rest: url.pathname.slice(1) } : null;
}

export { notFound as pageNotFound };

/** Where a partner link goes: `links/<code>` in R2, written by the owning workspace's object. */
export async function linkTarget(bucket: BucketLike, code: string): Promise<{ ws: string; to: string } | null> {
  if (!LINK_CODE.test(code)) return null;
  const obj = await bucket.get(`links/${code}`);
  if (!obj) return null;
  try {
    const v = JSON.parse(await obj.text()) as { ws?: unknown; to?: unknown };
    return typeof v.ws === "string" && WS_SLUG.test(v.ws) && typeof v.to === "string" && /^https?:\/\//i.test(v.to) ? { ws: v.ws, to: v.to } : null;
  } catch {
    return null;
  }
}

/** The referring site's host, or null. */
export function referrerHost(referer: string | null): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).hostname || null;
  } catch {
    return null;
  }
}
