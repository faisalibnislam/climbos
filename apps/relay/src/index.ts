import { DurableObject } from "cloudflare:workers";
import { LIMITS, SITE_KEY, SiteQueueCore, corsHeaders, readBodyLimited, renderScript } from "./site";
import { UnsubQueueCore } from "./unsubscribe";
import { ClickQueueCore } from "./clicks";
import { BudgetCore, type BudgetAction } from "./budget";
import { ledgerStep, paidLookupUsd, providerFromEnv, revealCompany, type LedgerAnswer, type PaidLookups } from "./reveal";
import { DEMO_LIMITS, DemoQueueCore, allowedOrigins, demoCors } from "./demo";
import { TeamAuthCore } from "./team-auth";
import { BackupClaimCore, BackupsCore, type BackupOp, type BucketLike } from "./backups";
import { PAGE_LIMITS, PAGE_SLUG, PagesCore, WS_SLUG, linkTarget, pageNotFound, referrerHost, resolvePublic, serveFile } from "./pages";

// climbOS sync relay. Each team has one Durable Object holding its change
// log: Macs push changes they have and pull ones they don't, so teammates on
// different networks (or with one laptop asleep) stay in sync. Every change
// body is sealed with the team key on the Macs; the relay sees only who made
// a change and when (origin + hybrid-clock value), never the data.
//
// Auth: a bearer token derived from the team key on the Macs. The first push
// for a team records the token's hash; afterwards only the same token works.
// When someone is removed the Macs change the team key and `rotate` the token
// (team-auth.ts): the old token then only gets the signed change-of-key record.
//
// Cloud copies of backups (backups.ts): encrypted on the Macs, kept in R2 under
// the team's prefix, behind the same token.

type Env = {
  TEAMS: DurableObjectNamespace<TeamLog>;
  SITES: DurableObjectNamespace<SiteQueue>;
  /** Visitor reveal (reveal.ts): "ipapi_is" (default) or "ipregistry", and the provider's key, as Worker secrets. */
  REVEAL_PROVIDER?: string;
  REVEAL_API_KEY?: string;
  /** Optional: what one paid lookup costs in dollars, for the team ledger (default: the provider's list price). */
  REVEAL_PAID_USD?: string;
  /** The relay tag (team_tag) of the team whose Macs get "Request a demo" (demo.ts). Unset: the form is closed. */
  INTAKE_TEAM?: string;
  /** More origins allowed to post the demo form, comma-separated (a preview, local development). */
  DEMO_ORIGINS?: string;
  /** Cloud copies of backups (backups.ts). */
  BACKUPS?: R2Bucket;
  // Published landing pages (pages.ts): one object per workspace address, files in R2.
  PAGE_SITES: DurableObjectNamespace<PageSite>;
  PAGES: R2Bucket;
  /** The pages address (pages.climbos.app); unset: pages are only at /p/ on the relay's own address. */
  PAGES_HOST?: string;
  /** The relay's own origin, for /p/ addresses (default https://sync.climbos.app). */
  RELAY_ORIGIN?: string;
};

/** A salt for the per-visitor rate limit on page forms: this isolate's only, so the hashes mean nothing elsewhere. */
const VISITOR_SALT = crypto.randomUUID();

type Sealed = { origin: string; hlc: string; blob: string };

const MAX_BATCH = 1000;
const MAX_BLOB = 512 * 1024;
const ID = /^[a-f0-9]{8,64}$/;
const HLC = /^\d{15}-\d{6}-[a-f0-9]{8,64}$/;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Published pages for visitors (pages.ts): the page, its files, its form and its view count. Cached at the edge. */
async function publicPage(req: Request, env: Env, ctx: ExecutionContext, ws: string, rest: string): Promise<Response> {
  const action = /^([^/]+)\/(form|view)$/.exec(rest);
  if (action) {
    if (req.method !== "POST" || !PAGE_SLUG.test(action[1]!)) return json(405, { error: "POST only" });
    // Same-site posts only (a browser always sends Origin with a POST).
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) return json(403, { error: "Wrong origin" });
    const stub = env.PAGE_SITES.get(env.PAGE_SITES.idFromName(`ws:${ws}`));
    if (action[2] === "view") return stub.view(action[1]!);
    const body = await readBodyLimited(req, PAGE_LIMITS.formBody);
    if (body === null) return json(413, { error: "That's too long to send." });
    // Only a salted hash of the address, held in memory for the rate limit (owner rule: no raw IPs).
    const visitor = await sha256(`${VISITOR_SALT}:${req.headers.get("cf-connecting-ip") ?? ""}`);
    return stub.form(action[1]!, body, visitor);
  }
  if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "GET only" });
  if (rest.endsWith("/")) {
    const to = new URL(req.url);
    to.pathname = to.pathname.replace(/\/+$/, "");
    return Response.redirect(to.toString(), 301);
  }
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = req.method === "GET" ? await cache.match(req) : undefined;
  if (hit) return hit;
  const res = await serveFile(env.PAGES, ws, rest, req);
  if (req.method === "GET" && res.status === 200) ctx.waitUntil(cache.put(req, res.clone()));
  return res;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // The pages address serves pages only.
    if (env.PAGES_HOST && url.hostname === env.PAGES_HOST) {
      const target = await resolvePublic(url, env.PAGES, env.PAGES_HOST);
      return target ? publicPage(req, env, ctx, target.ws, target.rest) : pageNotFound();
    }
    if (url.pathname === "/health") return json(200, { ok: true });
    // First-party website events (site.ts, docs/site-intent.md): one Durable Object per site key.
    const script = /^\/site\/(cs_[a-f0-9]{32})\.js$/.exec(url.pathname);
    if (script && req.method === "GET") return env.SITES.get(env.SITES.idFromName(script[1]!)).script(url.origin, script[1]!);
    const site = /^\/v1\/sites\/([^/]+)\/(collect|register|pull|ack|status|remove|rekey)$/.exec(url.pathname);
    if (site) {
      if (!SITE_KEY.test(site[1]!)) return json(404, { error: "Not found" });
      const stub = env.SITES.get(env.SITES.idFromName(site[1]!));
      if (site[2] === "collect") {
        const origin = req.headers.get("origin");
        if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
        if (req.method !== "POST") return json(405, { error: "POST only" });
        // Read at most the limit; a longer body is refused without reading the rest.
        const body = await readBodyLimited(req, LIMITS.bodyBytes);
        if (body === null) return json(413, { error: "Too large" });
        // The country goes on events. The address is handed to the site's object only for visitor reveal
        // (reveal.ts), which uses it for one cached lookup when the visitor consented and reveal is on,
        // and never stores or logs it.
        const country = typeof req.cf?.country === "string" ? req.cf.country : null;
        const asOrg = typeof req.cf?.asOrganization === "string" ? req.cf.asOrganization : null;
        return stub.collect(origin, body, country, req.headers.get("cf-connecting-ip"), asOrg);
      }
      if (req.method !== "POST") return json(404, { error: "Not found" });
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (token.length < 32) return json(401, { error: "Missing team token" });
      return stub.manage(site[2] as "register" | "pull" | "ack" | "status" | "remove" | "rekey", await sha256(token), await req.text());
    }
    // Partner tracking links (G35): redirect, and queue the click (country and referring site only) for the team's Mac.
    const link = /^\/l\/([A-Za-z0-9_-]{4,32})$/.exec(url.pathname);
    if (link && (req.method === "GET" || req.method === "HEAD")) {
      const target = await linkTarget(env.PAGES, link[1]!);
      if (!target) return pageNotFound();
      if (req.method === "GET") {
        const country = typeof req.cf?.country === "string" ? req.cf.country : null;
        const stub = env.PAGE_SITES.get(env.PAGE_SITES.idFromName(`ws:${target.ws}`));
        ctx.waitUntil(stub.click(link[1]!, country, referrerHost(req.headers.get("referer"))).then(() => undefined));
      }
      return new Response(null, { status: 302, headers: { location: target.to, "cache-control": "no-store", "referrer-policy": "no-referrer-when-downgrade" } });
    }
    // Pairing across networks: an owner's Mac leaves a sealed offer under a hash of the code; the joining Mac takes it once.
    const pair = /^\/v1\/pair\/([a-f0-9]{64})\/(offer|take)$/.exec(url.pathname);
    if (pair && req.method === "POST") {
      const stub = env.TEAMS.get(env.TEAMS.idFromName(`pair:${pair[1]}`));
      return stub.pairing(pair[2] as "offer" | "take", await req.text());
    }
    // "Request a demo" from climbos.app (demo.ts): public, kept in the intake team's object for its Macs.
    if (url.pathname === "/v1/demo-requests") {
      const origin = req.headers.get("origin") ?? "";
      const allowed = allowedOrigins(env.DEMO_ORIGINS).includes(origin);
      const cors = allowed ? demoCors(origin) : {};
      if (req.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
      if (req.method !== "POST") return json(405, { error: "POST only" });
      // Browsers always send Origin with this cross-site post; anything else isn't the landing page's form.
      if (!allowed) return json(403, { error: "Send the form from climbos.app." });
      const intake = env.INTAKE_TEAM ?? "";
      const withCors = (r: Response) => new Response(r.body, { status: r.status, headers: { ...Object.fromEntries(r.headers), ...cors } });
      if (!ID.test(intake)) return withCors(json(503, { error: "We can't take requests right now. Please try again later." }));
      const body = await readBodyLimited(req, DEMO_LIMITS.bodyBytes);
      if (body === null) return withCors(json(413, { error: "That's a bit long. Please shorten it." }));
      return withCors(await env.TEAMS.get(env.TEAMS.idFromName(intake)).demoRequest(body, req.headers.get("cf-connecting-ip")));
    }
    // Unsubscribe links in the team's outreach email (unsubscribe.ts): public, queued for the sending Mac.
    const unsub = /^\/o\/([a-f0-9]{12,64})\/u\/([A-Za-z0-9._-]{1,600})$/.exec(url.pathname);
    if (unsub) {
      const body = req.method === "POST" ? (await req.text()).slice(0, 4096) : "";
      return env.TEAMS.get(env.TEAMS.idFromName(unsub[1]!)).unsubscribe(req.method, unsub[2]!, body);
    }
    // Tracked links in the team's outreach email (clicks.ts): signed, checked here, queued for the sending Mac.
    // The same path answers on a team's own tracking CNAME (track.example.com → this Worker).
    const click = /^\/o\/([a-f0-9]{12,64})\/t\/c\/([A-Za-z0-9._-]{1,3100})$/.exec(url.pathname);
    if (click) return env.TEAMS.get(env.TEAMS.idFromName(click[1]!)).click(req.method, click[2]!, req.headers.get("user-agent"));
    // Cloud copies of backups: the team's Durable Object checks the token, then R2 does the rest here.
    const bk = /^\/v1\/teams\/([a-f0-9]{12,64})\/backups\/(start|part|complete|abort|list|get|delete)$/.exec(url.pathname);
    if (bk) {
      if (req.method !== "POST") return json(405, { error: "POST only" });
      if (!env.BACKUPS) return json(503, { error: "Cloud copies aren't set up on this relay yet" });
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (token.length < 32) return json(401, { error: "Missing team token" });
      const denied = await env.TEAMS.get(env.TEAMS.idFromName(bk[1]!)).authorize(await sha256(token));
      if (denied) return denied;
      return new BackupsCore(env.BACKUPS as unknown as BucketLike, `teams/${bk[1]}/backups/`).handle(bk[2] as BackupOp, url.searchParams, () => req.arrayBuffer());
    }
    // Published landing pages: the team's Mac publishes, takes down, pulls form posts and sets its own domain.
    const pages = /^\/v1\/pages\/([^/]+)\/(publish|unpublish|pull|ack|domain|links|status)$/.exec(url.pathname);
    if (pages) {
      if (req.method !== "POST" || !WS_SLUG.test(pages[1]!)) return json(404, { error: "Not found" });
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (token.length < 32) return json(401, { error: "Missing team token" });
      const body = await readBodyLimited(req, 16 * 1024 * 1024);
      if (body === null) return json(413, { error: "Too large" });
      return env.PAGE_SITES.get(env.PAGE_SITES.idFromName(`ws:${pages[1]}`)).manage(pages[2]!, await sha256(token), body, pages[1]!);
    }
    const m = /^\/v1\/teams\/([a-f0-9]{12,64})\/(push|pull|prune|status|lease|rotate|backup_claim|backup_done|unsubs|unsubs_ack|demo_requests|demo_requests_ack|click_key|clicks|clicks_ack|budget_reserve|budget_settle|budget_release|budget_caps|budget_status)$/.exec(url.pathname);
    if (!m || req.method !== "POST") {
      // /p/<workspace>/<page> here, and a team's own domain (a CNAME to the pages address) anywhere else.
      const target = await resolvePublic(url, env.PAGES, env.PAGES_HOST);
      if (target) return publicPage(req, env, ctx, target.ws, target.rest);
      return json(404, { error: "Not found" });
    }
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (token.length < 32) return json(401, { error: "Missing team token" });
    // Demo requests reach one team only (INTAKE_TEAM); any other team's Mac hears so, and whether intake is set up at all.
    if ((m[2] === "demo_requests" || m[2] === "demo_requests_ack") && m[1] !== env.INTAKE_TEAM) {
      return json(403, { error: "Demo requests go to another team.", intake: false, configured: ID.test(env.INTAKE_TEAM ?? "") });
    }
    const stub = env.TEAMS.get(env.TEAMS.idFromName(m[1]!));
    return stub.handle(m[2] as TeamAction, await sha256(token), await req.text());
  },
} satisfies ExportedHandler<Env>;

type TeamAction = "push" | "pull" | "prune" | "status" | "lease" | "rotate" | "backup_claim" | "backup_done" | "unsubs" | "unsubs_ack" | "demo_requests" | "demo_requests_ack" | "click_key" | "clicks" | "clicks_ack" | BudgetAction;

export class TeamLog extends DurableObject<Env> {
  private ready = false;
  private unsubs: UnsubQueueCore | null = null;
  private budgets: BudgetCore | null = null;
  private demos: DemoQueueCore | null = null;

  /** "Request a demo" (demo.ts), only in the intake team's object. */
  private get d(): DemoQueueCore {
    this.demos ??= new DemoQueueCore(this.ctx.storage.sql as never);
    return this.demos;
  }

  /** A visitor's demo request from the landing page (the Worker checked the origin and the size). */
  async demoRequest(body: string, address: string | null): Promise<Response> {
    return this.d.submit(body, address);
  }

  private clicks: ClickQueueCore | null = null;

  private get c(): ClickQueueCore {
    this.clicks ??= new ClickQueueCore(this.ctx.storage.sql as never);
    return this.clicks;
  }

  private authCore: TeamAuthCore | null = null;
  private claimCore: BackupClaimCore | null = null;

  /** The team's token and its retired ones (team-auth.ts). */
  private get auth(): TeamAuthCore {
    this.authCore ??= new TeamAuthCore(this.ctx.storage.sql as never);
    return this.authCore;
  }

  /** One Mac uploads each day's cloud copy (backups.ts). */
  private get claims(): BackupClaimCore {
    this.claimCore ??= new BackupClaimCore(this.ctx.storage.sql as never);
    return this.claimCore;
  }

  /** For the backup routes: null when `tokenHash` is the team's current token, else the refusal. */
  async authorize(tokenHash: string): Promise<Response | null> {
    this.init();
    const c = this.auth.check(tokenHash, false);
    return c.ok ? null : c.response;
  }

  private get u(): UnsubQueueCore {
    this.unsubs ??= new UnsubQueueCore(this.ctx.storage.sql as never);
    return this.unsubs;
  }

  /**
   * A website's paid company lookup (reveal.ts): holds one lookup's price on the team's monthly cap,
   * or settles or releases it. Only for a site whose token is this team's current one.
   */
  async revealLedger(siteTokenHash: string, op: "reserve" | "settle" | "release", a: { token?: string; amountUsd?: number; capUsd?: number; setAt?: number }): Promise<LedgerAnswer> {
    this.init();
    if (!this.auth.check(siteTokenHash, false).ok) return { granted: false, token: null, spent: null, cap: null, month: null };
    return ledgerStep(this.b, op, a);
  }

  /** The team budget ledger for paid providers (budget.ts, docs/local-compute-plan.md). */
  private get b(): BudgetCore {
    this.budgets ??= new BudgetCore(this.ctx.storage.sql as never);
    return this.budgets;
  }

  /** A recipient's unsubscribe (GET: the confirmation page; POST: queue it). Only for a team that exists here. */
  async unsubscribe(method: string, token: string, body: string): Promise<Response> {
    this.init();
    return this.u.request(method, token, body, this.auth.known());
  }

  /** A recipient's click on a tracked link: redirect (and queue) when signed with this team's click key. */
  async click(method: string, token: string, userAgent: string | null): Promise<Response> {
    this.init();
    const known = this.ctx.storage.sql.exec<{ value: string }>("select value from meta where key = 'token'").toArray().length > 0;
    if (!known) return this.c.request(method, "", userAgent);
    return this.c.request(method, token, userAgent);
  }

  private init() {
    if (this.ready) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`create table if not exists meta (key text primary key, value text not null)`);
    sql.exec(`create table if not exists changes (origin text not null, hlc text not null, blob text not null, received_at integer not null, primary key (origin, hlc))`);
    sql.exec(`create index if not exists changes_hlc on changes (hlc)`);
    this.ready = true;
  }

  async handle(action: TeamAction, tokenHash: string, body: string): Promise<Response> {
    this.init();
    const sql = this.ctx.storage.sql;
    const allowed = this.auth.check(tokenHash, action === "push");
    if (!allowed.ok) return allowed.response;

    let input: unknown;
    try {
      input = body ? JSON.parse(body) : {};
    } catch {
      return json(400, { error: "Bad JSON" });
    }

    // Someone was removed: the new key's token replaces this one, which keeps only the signed record (team-auth.ts).
    if (action === "rotate") return this.auth.rotate(tokenHash, input);

    // One Mac uploads each day's cloud copy of the backups (backups.ts).
    if (action === "backup_claim" || action === "backup_done") return this.claims.manage(action, input);

    // The sending Mac pulls queued unsubscribes and acknowledges them once applied.
    if (action === "unsubs" || action === "unsubs_ack") return this.u.manage(action, input);

    // The intake team's Mac pulls demo requests and acknowledges them once stored (demo.ts).
    if (action === "demo_requests" || action === "demo_requests_ack") return this.d.manage(action, input);
    // Click tracking: a Mac registers the team's click key; the sending Mac pulls queued clicks and acknowledges them.
    if (action === "click_key" || action === "clicks" || action === "clicks_ack") return this.c.manage(action, input);

    // Paid providers: reserve before a call, settle or release after (budget.ts). One request at a time here, so atomic.
    if (action.startsWith("budget_")) return this.b.manage(action as BudgetAction, input);

    if (action === "push") {
      const changes = (input as { changes?: Sealed[] }).changes;
      if (!Array.isArray(changes) || changes.length > MAX_BATCH) return json(400, { error: `Send 1 to ${MAX_BATCH} changes` });
      let stored = 0;
      const now = Date.now();
      for (const c of changes) {
        if (!ID.test(c.origin) || !HLC.test(c.hlc) || typeof c.blob !== "string" || c.blob.length > MAX_BLOB) return json(400, { error: "Bad change" });
        const before = sql.exec<{ n: number }>("select count(*) as n from changes where origin = ? and hlc = ?", c.origin, c.hlc).toArray()[0]!.n;
        if (before) continue;
        sql.exec("insert into changes (origin, hlc, blob, received_at) values (?, ?, ?, ?)", c.origin, c.hlc, c.blob, now);
        stored++;
      }
      // Highest value per origin now held, so the pusher knows what's safe.
      return json(200, { stored, vector: this.vector() });
    }

    if (action === "pull") {
      const { vector = {}, limit = 500 } = input as { vector?: Record<string, string>; limit?: number };
      const n = Math.max(1, Math.min(MAX_BATCH, Number(limit) || 500));
      const known = Object.entries(vector).filter(([o, h]) => ID.test(o) && HLC.test(h));
      // Everything newer than what the caller has from each origin (unknown origins: everything).
      const parts = known.map(() => "(origin = ? and hlc > ?)");
      const notIn = known.length ? `origin not in (${known.map(() => "?").join(", ")})` : "1 = 1";
      const where = known.length ? `(${parts.join(" or ")} or ${notIn})` : "1 = 1";
      const args: string[] = [...known.flat(), ...known.map(([o]) => o)];
      const rows = sql.exec<Sealed>(`select origin, hlc, blob from changes where ${where} order by hlc limit ?`, ...args, n + 1).toArray();
      return json(200, { changes: rows.slice(0, n), more: rows.length > n });
    }

    if (action === "prune") {
      // Changes the Macs replaced with newer ones (or dropped for an erasure): the Macs say which, since only they
      // can read the bodies. Each Mac asks only once the replacing change is here.
      const changes = (input as { changes?: { origin: string; hlc: string }[] }).changes;
      if (!Array.isArray(changes) || !changes.length || changes.length > MAX_BATCH) return json(400, { error: `Send 1 to ${MAX_BATCH} changes` });
      if (!changes.every((c) => c && ID.test(c.origin) && HLC.test(c.hlc))) return json(400, { error: "Bad change" });
      let removed = 0;
      for (const c of changes) removed += sql.exec("delete from changes where origin = ? and hlc = ?", c.origin, c.hlc).rowsWritten;
      return json(200, { removed });
    }

    if (action === "lease") {
      // The sending lease: only its holder runs scheduled outside-world work. The team's chosen
      // sending Mac (preferred) always gets it; anyone else only once the lease has run out.
      const { device, preferred = false, ttlMs = 60_000 } = input as { device?: string; preferred?: boolean; ttlMs?: number };
      if (!device || !ID.test(device)) return json(400, { error: "Bad device" });
      const get = (k: string) => sql.exec<{ value: string }>("select value from meta where key = ?", k).toArray()[0]?.value;
      const set = (k: string, v: string) => sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", k, v);
      // Never two holders: the preferred Mac doesn't snatch the lease; it waits, and a standby
      // holder is refused its next renewal (and steps down) once the preferred Mac is asking.
      const now = Date.now();
      const holder = get("lease_holder") ?? "";
      const until = Number(get("lease_until") ?? 0);
      const preferredWaiting = Number(get("preferred_waiting") ?? 0) > now - 45_000;
      const free = !holder || until < now || holder === device;
      if (free && !preferred && preferredWaiting && holder === device) {
        set("lease_holder", "");
        set("lease_until", "0");
        return json(200, { granted: false, holder: "", until: 0 });
      }
      if (free && !(preferredWaiting && !preferred && holder !== device)) {
        set("lease_holder", device);
        set("lease_until", String(now + Math.max(10_000, Math.min(5 * 60_000, Number(ttlMs) || 60_000))));
        if (preferred) set("preferred_waiting", "0");
        return json(200, { granted: true, holder: device, until: Number(get("lease_until")) });
      }
      if (preferred) set("preferred_waiting", String(now));
      return json(200, { granted: false, holder, until });
    }

    return json(200, { changes: sql.exec<{ n: number }>("select count(*) as n from changes").toArray()[0]!.n, vector: this.vector() });
  }

  /** One pairing offer: sealed with a key only the code opens, taken once, gone after its expiry. */
  async pairing(action: "offer" | "take", body: string): Promise<Response> {
    const store = this.ctx.storage;
    if (action === "offer") {
      const { blob, expiresAt } = JSON.parse(body || "{}") as { blob?: string; expiresAt?: number };
      if (typeof blob !== "string" || blob.length > 64 * 1024 || !Number.isFinite(expiresAt)) return json(400, { error: "Bad offer" });
      const until = Math.min(Number(expiresAt), Date.now() + 15 * 60_000);
      await store.put("offer", { blob, until, tries: 0 });
      await store.setAlarm(until);
      return json(200, { ok: true });
    }
    const offer = await store.get<{ blob: string; until: number; tries: number }>("offer");
    if (!offer || offer.until < Date.now()) return json(404, { error: "No such code" });
    await store.delete("offer");
    return json(200, { blob: offer.blob });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.delete("offer");
  }

  private vector(): Record<string, string> {
    const rows = this.ctx.storage.sql.exec<{ origin: string; hlc: string }>("select origin, max(hlc) as hlc from changes group by origin").toArray();
    return Object.fromEntries(rows.map((r) => [r.origin, r.hlc]));
  }
}

/** One website's event queue (site.ts has the rules; this only binds it to Durable Object storage and its alarm). */
export class SiteQueue extends DurableObject<Env> {
  private core: SiteQueueCore | null = null;

  private get q(): SiteQueueCore {
    this.core ??= new SiteQueueCore(this.ctx.storage.sql as never);
    return this.core;
  }

  async script(base: string, siteKey: string): Promise<Response> {
    const cfg = this.q.config();
    if (!cfg) return new Response("// climbOS: this site isn't registered.", { status: 404, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    return new Response(renderScript(siteKey, cfg, base), {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff", "access-control-allow-origin": "*" },
    });
  }

  async collect(origin: string | null, body: string, country: string | null, ip: string | null = null, asOrg: string | null = null): Promise<Response> {
    let company = null;
    if (ip && this.q.wantsReveal(origin, body)) {
      const cfg = this.q.config();
      const provider = providerFromEnv(this.env);
      const r = await revealCompany({ ip, asOrganization: asOrg, cache: this.q.reveal, provider, dailyMax: cfg?.revealDailyMax ?? 500, paid: this.paidLookups(provider?.id ?? null), fetcher: (u, i) => fetch(u, i) });
      company = r.company;
    }
    // From here on the address isn't used.
    const res = this.q.collect(origin, body, country, company);
    if (res.status === 204 && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 86_400_000);
    return res;
  }

  async manage(action: "register" | "pull" | "ack" | "status" | "remove" | "rekey", tokenHash: string, body: string): Promise<Response> {
    return this.q.manage(action, tokenHash, body, providerFromEnv(this.env)?.id ?? null);
  }

  /**
   * Paid lookups for this site, or null when they aren't turned on: each one holds its price on the
   * team's monthly cap in the team's own object (reveal.ts ledgerStep), which first checks that this
   * site's token is the team's.
   */
  private paidLookups(providerId: string | null): PaidLookups | null {
    const cfg = this.q.config();
    const owner = this.q.ownerHash();
    if (!cfg?.revealPaid || !owner) return null;
    const p = cfg.revealPaid;
    const team = this.env.TEAMS.get(this.env.TEAMS.idFromName(p.team));
    const amountUsd = paidLookupUsd(this.env, providerId);
    const note = (a: LedgerAnswer) => {
      if (a.spent !== null && a.cap !== null) this.q.reveal.setLedger({ spent: a.spent, cap: a.cap, month: a.month ?? new Date().toISOString().slice(0, 7) });
    };
    return {
      reserve: async () => {
        const a = await team.revealLedger(owner, "reserve", { amountUsd, capUsd: p.capUsd, setAt: p.setAt });
        note(a);
        return a;
      },
      settle: async (token) => note(await team.revealLedger(owner, "settle", { token, amountUsd })),
      release: async (token) => note(await team.revealLedger(owner, "release", { token })),
    };
  }

  /** Daily: events older than 30 days go. */
  async alarm(): Promise<void> {
    if (this.q.expire() > 0) await this.ctx.storage.setAlarm(Date.now() + 86_400_000);
  }
}

/** One workspace's published pages (pages.ts has the rules; this binds it to Durable Object storage and R2). */
export class PageSite extends DurableObject<Env> {
  private core: PagesCore | null = null;
  private ws = "";

  private c(ws: string): PagesCore {
    if (!this.core || this.ws !== ws) {
      this.ws = ws;
      this.core = new PagesCore(this.ctx.storage.sql as never, this.env.PAGES as never, ws, { pagesHost: this.env.PAGES_HOST ?? null, relayOrigin: this.env.RELAY_ORIGIN ?? "https://sync.climbos.app" });
    }
    return this.core;
  }

  /** The workspace address this object is for (its name is `ws:<address>`, kept on first use). */
  private async name(ws?: string): Promise<string> {
    const stored = await this.ctx.storage.get<string>("ws");
    if (stored) return stored;
    if (ws) await this.ctx.storage.put("ws", ws);
    return ws ?? "";
  }

  async manage(action: string, tokenHash: string, body: string, ws?: string): Promise<Response> {
    return this.c(await this.name(ws)).manage(action, tokenHash, body);
  }

  async form(page: string, body: string, visitor: string): Promise<Response> {
    const ws = await this.name();
    return ws ? this.c(ws).form(page, body, visitor) : json(404, { error: "This page isn't taking responses right now." });
  }

  async click(code: string, country: string | null, referrer: string | null): Promise<Response> {
    const ws = await this.name();
    return ws ? this.c(ws).click(code, country, referrer) : new Response(null, { status: 204 });
  }

  async view(page: string): Promise<Response> {
    const ws = await this.name();
    return ws ? this.c(ws).view(page) : new Response(null, { status: 204 });
  }
}
