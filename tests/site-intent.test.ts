// First-party website intent end to end on a throwaway database, with the
// relay's real queue (apps/relay/src/site.ts on node:sqlite) standing in for
// sync.climbos.app: Owner/Admin-only setup with audit entries, registration,
// pulls with acks (deleted once pulled) and no double counting, aggregation
// and sessions, anonymous visitors kept as stats only, identification by form
// and by outreach click id with earlier visits attached, strength bands and
// their settings, dedupe per visitor/day/signal, deletion with the contact,
// retention, and removing a site. Fixtures are named as fixtures.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { pruneSiteData, runSitePull, type SiteRelay } from "../apps/worker/src/tasks/site-intent";
import { SiteQueueCore, type SqlLike } from "../apps/relay/src/site";
import { siteClickId } from "../packages/outreach/src/tracking";

let db: PGlite;
let ws: string;
let owner: string;
let admin: string;
let member: string;
let siteId: string;
let siteKey: string;
let acme: string;
const quiet = createLog({ level: "error", write: () => {} });
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const asUser = <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);

// ---------------------------------------------------------------- the relay, in memory

const TEAM_TOKEN_HASH = "f".repeat(64);
const ORIGIN = "https://www.fixture-site.test";
let clock = Date.parse("2026-12-01T09:00:00Z");
const queues = new Map<string, SiteQueueCore>();
function sqlite(): SqlLike {
  const d = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...b: unknown[]) {
      const st = d.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(b as never[])) as never[]) : (st.run(...(b as never[])), [] as never[]);
      return { toArray: () => rows };
    },
  };
}
const queue = (key: string) => {
  let q = queues.get(key);
  if (!q) queues.set(key, (q = new SiteQueueCore(sqlite(), () => clock)));
  return q;
};
const call = async (r: Response) => {
  if (!r.ok) throw new Error(`relay answered ${r.status}`);
  return r.json() as Promise<Record<string, unknown>>;
};
const relay: SiteRelay = {
  register: async (key, cfg) => void (await call(queue(key).manage("register", TEAM_TOKEN_HASH, JSON.stringify(cfg)))),
  pull: async (key, limit) => (await call(queue(key).manage("pull", TEAM_TOKEN_HASH, JSON.stringify({ limit })))) as never,
  ack: async (key, upTo) => void (await call(queue(key).manage("ack", TEAM_TOKEN_HASH, JSON.stringify({ upTo })))),
  status: async (key) => (await call(queue(key).manage("status", TEAM_TOKEN_HASH, ""))) as never,
  remove: async (key) => void (await call(queue(key).manage("remove", TEAM_TOKEN_HASH, "{}"))),
};
/** A browser on the site sending events (what climbos-site.js sends). */
const visit = (visitor: string | null, events: Record<string, unknown>[], country: string | null = "GB") => {
  const r = queue(siteKey).collect(ORIGIN, JSON.stringify(visitor ? { a: visitor, e: events } : { e: events }), country);
  expect(r.status).toBe(204);
};
const pull = () => runSitePull(workerDb(), relay, quiet);
const at = (iso: string) => (clock = Date.parse(iso));

const ANON = "anonvisitor000000001";
const JO = "jovisitor00000000001";
const SAM = "samvisitor0000000001";

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test");
  admin = await createUser(db, "fixture-admin@example.test");
  member = await createUser(db, "fixture-member@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Sites', 'fixture-sites') as id")).rows[0]!.id);
  await joinTeam(db, admin, "admin");
  await joinTeam(db, member, "member");
  acme = (await one<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, 'Fixture Acme Ltd', 'acme-fixture.test') returning id", [ws])).id;
});

const save = (user: string, o: { site?: string | null; domains?: string[]; strict?: boolean; rules?: unknown[]; add?: boolean; retention?: number } = {}) =>
  asUser<{ id: string }>(user, "select public.save_workspace_site($1, $2, 'Fixture site', $3, 'banner', $4, $5::jsonb, $6, $7) as id", [
    ws,
    o.site ?? null,
    o.domains ?? ["fixture-site.test"],
    o.strict ?? true,
    JSON.stringify(o.rules ?? []),
    o.add ?? true,
    o.retention ?? 90,
  ]);

describe("setup (Owner and Admins only)", () => {
  it("refuses Members and bad settings, saves for Admins with an audit entry", async () => {
    await expect(save(member)).rejects.toThrow(/Only the Owner and Admins/);
    await expect(save(admin, { domains: ["https://not a domain/"] })).rejects.toThrow(/isn't a domain/);
    await expect(save(admin, { rules: [{ prefix: "pricing", kind: "pricing" }] })).rejects.toThrow(/page rule/);
    await expect(save(admin, { retention: 10 })).rejects.toThrow(/30 to 365/);
    siteId = (await save(admin, { domains: ["https://WWW.Fixture-Site.test/pricing", "fixture-site.test"], strict: false, rules: [{ prefix: "/offer", kind: "pricing" }] }))[0]!.id;
    const site = await one<{ domains: string[]; site_key: string; relay_synced_at: string | null }>("select domains, site_key, relay_synced_at from public.workspace_sites where id = $1", [siteId]);
    expect(site.domains).toEqual(["fixture-site.test"]);
    expect(site.site_key).toMatch(/^cs_[a-f0-9]{32}$/);
    expect(site.relay_synced_at).toBeNull();
    siteKey = site.site_key;
    await expect(save(owner, { domains: ["fixture-site.test"] })).rejects.toThrow(/already set up/);
    const audit = await svc<{ action: string; actor_id: string }>("select action, actor_id from public.audit_log where target_id = $1", [siteId]);
    expect(audit).toEqual([{ action: "site.registered", actor_id: admin }]);
    // Members read the site (the key is public, it's in the snippet) but can't write it.
    expect(await asUser(member, "select name from public.workspace_sites where id = $1", [siteId])).toHaveLength(1);
    await expect(asUser(member, "update public.workspace_sites set strict = true where id = $1 returning id", [siteId])).rejects.toThrow(/permission denied/);
  });

  it("registers the site with the relay on the next round", async () => {
    const r = await pull();
    expect(r).toMatchObject({ sites: 1, registered: 1, events: 0, errors: [] });
    expect(queue(siteKey).config()).toMatchObject({ domains: ["fixture-site.test"], consent: "banner", strict: false });
    expect((await pull()).registered).toBe(0);
  });
});

describe("ingestion", () => {
  it("folds page views, time on page and sessions; anonymous visitors stay stats", async () => {
    at("2026-12-01T09:00:00Z");
    visit(null, [{ t: "pv", p: "/pricing" }]);
    visit(ANON, [{ t: "pv", p: "/offer/gold" }, { t: "lv", p: "/offer/gold", ms: 30_000 }]);
    at("2026-12-01T09:10:00Z");
    visit(ANON, [{ t: "pv", p: "/offer/gold" }]);
    at("2026-12-01T11:00:00Z");
    visit(ANON, [{ t: "pv", p: "/careers" }]);
    const r = await pull();
    expect(r).toMatchObject({ events: 5, identified: 0, signals: 0 });
    expect(await svc("select path, page_kind, views, seconds from public.site_page_views where visitor_id = $1 order by path", [ANON])).toEqual([
      { path: "/careers", page_kind: "careers", views: 1, seconds: 0 },
      { path: "/offer/gold", page_kind: "pricing", views: 2, seconds: 30 },
    ]);
    expect(await one("select sessions, country, contact_id from public.site_visitors where visitor_id = $1", [ANON])).toEqual({ sessions: 2, country: "GB", contact_id: null });
    expect(await svc("select page_kind, views, visitors, identified, anonymous_views from public.site_daily_stats where site_id = $1 order by page_kind", [siteId])).toEqual([
      { page_kind: "careers", views: 1, visitors: 1, identified: 0, anonymous_views: 0 },
      { page_kind: "pricing", views: 2, visitors: 1, identified: 0, anonymous_views: 1 },
    ]);
    expect(await svc("select id from public.company_signals where source = 'site'")).toEqual([]);
    // Pulled events are gone from the relay.
    expect((await relay.status(siteKey)).queued).toBe(0);
  });

  it("a batch pulled twice (ack lost) is folded in once", async () => {
    at("2026-12-01T12:00:00Z");
    visit(ANON, [{ t: "pv", p: "/docs/start" }]);
    const lost: SiteRelay = { ...relay, ack: async () => undefined };
    await runSitePull(workerDb(), lost, quiet);
    await runSitePull(workerDb(), lost, quiet);
    await pull();
    expect(await one("select views from public.site_page_views where visitor_id = $1 and path = '/docs/start'", [ANON])).toEqual({ views: 1 });
    expect((await relay.status(siteKey)).queued).toBe(0);
  });

  it("a form identifies the visitor: the person is added (with their company by domain) and earlier visits attach", async () => {
    at("2026-11-20T10:00:00Z");
    visit(JO, [{ t: "pv", p: "/compare/acme-vs-them" }]);
    at("2026-11-28T10:00:00Z");
    visit(JO, [{ t: "pv", p: "/blog/post" }]);
    await pull();
    expect(await svc("select id from public.company_signals where source = 'site'")).toEqual([]);
    at("2026-12-01T14:00:00Z");
    visit(JO, [{ t: "pv", p: "/pricing" }, { t: "pv", p: "/book-a-demo" }, { t: "fm", p: "/book-a-demo", em: "Jo@Acme-Fixture.test", l: "Demo form" }]);
    const r = await pull();
    expect(r).toMatchObject({ identified: 1, contactsAdded: 1 });
    const jo = await one<{ id: string; company_id: string; source: Record<string, unknown>; consent: string }>("select id, company_id, source, consent from public.contacts where email = 'jo@acme-fixture.test'");
    expect(jo.company_id).toBe(acme);
    expect(jo.source).toMatchObject({ kind: "website_form", site: "Fixture site", path: "/book-a-demo" });
    expect(jo.consent).toBe("none");
    expect(await one("select contact_id, email, identified_by, backfill from public.site_visitors where visitor_id = $1", [JO])).toEqual({ contact_id: jo.id, email: "jo@acme-fixture.test", identified_by: "form", backfill: false });
    expect((await svc("select distinct contact_id from public.site_page_views where visitor_id = $1", [JO])).map((x) => x.contact_id)).toEqual([jo.id]);
    const signals = await svc<{ title: string; strength: number; company_id: string; contact_id: string; event_at: string; source_url: string; verification: string; category: string; signal: string }>(
      "select title, strength, company_id, contact_id, event_at, source_url, verification, category, detail ->> 'signal' as signal from public.company_signals where source = 'site' order by event_at, title",
    );
    // Three visit days within two weeks: coming back to evaluate.
    expect(signals.map((s) => [new Date(s.event_at).toISOString().slice(0, 10), s.signal, s.strength])).toEqual([
      ["2026-11-20", "comparison_visit", 0.8],
      ["2026-11-28", "content_visit", 0.4],
      ["2026-12-01", "demo_request", 1],
      ["2026-12-01", "repeat_visits", 0.8],
      ["2026-12-01", "pricing_visit", 0.8],
    ]);
    expect(new Set(signals.map((s) => s.company_id))).toEqual(new Set([acme]));
    expect(signals[0]).toMatchObject({ title: "Read a comparison page", source_url: "https://fixture-site.test/compare/acme-vs-them", verification: "verified", category: "engagement" });
    // The form's contents never reach the database: only its name.
    expect(await svc("select kind, label, page_kind from public.site_actions where visitor_id = $1", [JO])).toEqual([{ kind: "form", label: "Demo form", page_kind: "demo" }]);
  });

  it("more visits the same day update that day's signals instead of adding new ones (one per visitor, day and signal)", async () => {
    at("2026-12-01T16:00:00Z");
    visit(JO, [{ t: "pv", p: "/pricing" }, { t: "pv", p: "/pricing" }]);
    await pull();
    const rows = await svc<{ n: number; views: string }>("select count(*)::int as n, max(detail ->> 'views') as views from public.company_signals where source = 'site' and detail ->> 'signal' = 'pricing_visit'");
    expect(rows[0]).toEqual({ n: 1, views: "3" });
  });

  it("an outreach click id identifies the visitor as the email's recipient", async () => {
    const mailbox = (await one<{ id: string }>("insert into public.outreach_mailboxes (workspace_id, provider, address) values ($1, 'gmail', 'me@fixture-sites.test') returning id", [ws])).id;
    const sam = (await one<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Fixture Sam', 'sam@other-fixture.test') returning id", [ws])).id;
    const rfc = "<climbos.fixture.0@fixture-sites.test>";
    await svc("insert into public.outreach_messages (workspace_id, mailbox_id, contact_id, direction, kind, status, idempotency_key, rfc_message_id) values ($1, $2, $3, 'out', 'campaign', 'sent', 'fixture-k1', $4)", [ws, mailbox, sam, rfc]);
    const cid = siteClickId(rfc);
    expect(cid).toBe((await one<{ c: string }>("select public.site_click_id($1) as c", [rfc])).c);
    at("2026-12-02T09:00:00Z");
    visit(SAM, [{ t: "pv", p: "/integrations/slack", cid }]);
    // Someone else's made-up click id identifies nobody.
    visit("strangervisitor00001", [{ t: "pv", p: "/pricing", cid: "0".repeat(24) }]);
    await pull();
    expect(await one("select contact_id, identified_by, email from public.site_visitors where visitor_id = $1", [SAM])).toEqual({ contact_id: sam, identified_by: "click", email: null });
    expect(await one("select contact_id from public.site_visitors where visitor_id = 'strangervisitor00001'")).toEqual({ contact_id: null });
    expect(await svc("select detail ->> 'signal' as s, company_id from public.company_signals where contact_id = $1", [sam])).toEqual([{ s: "integration_visit", company_id: null }]);
  });

  it("without 'add people from forms', an unknown email waits until that person is in Leads", async () => {
    await save(owner, { site: siteId, domains: ["fixture-site.test"], strict: false, rules: [{ prefix: "/offer", kind: "pricing" }], add: false });
    expect(await one("select action from public.audit_log where target_id = $1 order by id desc limit 1", [siteId])).toEqual({ action: "site.updated" });
    at("2026-12-02T10:00:00Z");
    visit("kimvisitor0000000001", [{ t: "pv", p: "/contact" }, { t: "fm", p: "/contact", em: "kim@later-fixture.test" }]);
    expect((await pull()).registered).toBe(1);
    expect(await svc("select id from public.contacts where email = 'kim@later-fixture.test'")).toEqual([]);
    expect(await one("select contact_id, email from public.site_visitors where visitor_id = 'kimvisitor0000000001'")).toEqual({ contact_id: null, email: "kim@later-fixture.test" });
    const kim = (await one<{ id: string }>("insert into public.contacts (workspace_id, email) values ($1, 'kim@later-fixture.test') returning id", [ws])).id;
    await pull();
    expect(await svc("select detail ->> 'signal' as s, strength from public.company_signals where contact_id = $1", [kim])).toEqual([{ s: "contact_request", strength: 1 }]);
  });
});

describe("privacy policy link (1.1.02)", () => {
  it("is refused when the relay would drop it (quotes, angle brackets), kept when it would keep it", async () => {
    const savePolicy = (policy: string) =>
      asUser(admin, "select public.save_workspace_site($1, $2, 'Fixture site', array['fixture-site.test'], 'banner', false, '[]'::jsonb, false, 90, null, $3)", [ws, siteId, policy]);
    for (const bad of ['https://fixture-site.test/privacy"onload="x', "https://fixture-site.test/<script>", "https://fixture-site.test/it's"]) {
      await expect(savePolicy(bad)).rejects.toThrow(/can't contain spaces, quotes or angle brackets/);
    }
    await savePolicy("https://fixture-site.test/privacy?lang=en#top");
    expect(await one("select policy_url from public.workspace_sites where id = $1", [siteId])).toEqual({ policy_url: "https://fixture-site.test/privacy?lang=en#top" });
    await svc("update public.workspace_sites set policy_url = null where id = $1", [siteId]);
  });
});

describe("daily limit on people added from forms (1.1.02)", () => {
  it("only the Owner and Admins set it, within 1 to 1,000, with an audit entry", async () => {
    await expect(asUser(member, "select public.set_site_form_cap($1, 10)", [siteId])).rejects.toThrow(/Only the Owner and Admins/);
    await expect(asUser(admin, "select public.set_site_form_cap($1, 0)", [siteId])).rejects.toThrow(/1 to 1,000/);
    await expect(asUser(admin, "select public.set_site_form_cap($1, 5000)", [siteId])).rejects.toThrow(/1 to 1,000/);
    expect(await one("select form_contacts_daily_max from public.workspace_sites where id = $1", [siteId])).toEqual({ form_contacts_daily_max: 50 });
    await asUser(admin, "select public.set_site_form_cap($1, 2)", [siteId]);
    expect(await one("select action, details from public.audit_log where target_id = $1 order by id desc limit 1", [siteId])).toEqual({ action: "site.updated", details: { form_contacts_daily_max: 2, was: 50 } });
  });

  it("adds at most the limit a day; past it visitors keep their email, and the next day counts again", async () => {
    await svc("update public.workspace_sites set add_contacts = true, form_contacts_day = null, form_contacts_added = 0, form_contacts_held = 0 where id = $1", [siteId]);
    at("2026-12-02T11:00:00Z");
    const flood = [1, 2, 3, 4].map((n) => ({ visitor: `capvisitor000000000${n}`, email: `flood-${n}@flood-fixture.test` }));
    for (const f of flood) visit(f.visitor, [{ t: "pv", p: "/contact" }, { t: "fm", p: "/contact", em: f.email }]);
    const r = await pull();
    expect(r).toMatchObject({ contactsAdded: 2, contactsHeld: 2 });
    expect((await svc("select email from public.contacts where email like 'flood-%' order by email")).map((x) => x.email)).toEqual(["flood-1@flood-fixture.test", "flood-2@flood-fixture.test"]);
    const today = new Date().toISOString().slice(0, 10);
    expect(await one("select form_contacts_day::text as day, form_contacts_added as added, form_contacts_held as held from public.workspace_sites where id = $1", [siteId])).toEqual({ day: today, added: 2, held: 2 });
    expect(await one("select contact_id, email from public.site_visitors where visitor_id = 'capvisitor0000000003'")).toEqual({ contact_id: null, email: "flood-3@flood-fixture.test" });
    // A person already in Leads is still linked past the limit (nobody new is added).
    await svc("insert into public.contacts (workspace_id, email) values ($1, 'known@flood-fixture.test')", [ws]);
    visit("capvisitor0000000005", [{ t: "fm", p: "/contact", em: "known@flood-fixture.test" }]);
    expect(await pull()).toMatchObject({ identified: 1, contactsAdded: 0, contactsHeld: 0 });
    // A new day: the counts start again.
    await svc("update public.workspace_sites set form_contacts_day = current_date - 1 where id = $1", [siteId]);
    visit("capvisitor0000000006", [{ t: "fm", p: "/contact", em: "flood-6@flood-fixture.test" }]);
    expect(await pull()).toMatchObject({ contactsAdded: 1, contactsHeld: 0 });
    expect(await one("select form_contacts_added as added, form_contacts_held as held from public.workspace_sites where id = $1", [siteId])).toEqual({ added: 1, held: 0 });
    // Leave the site as the later tests expect it.
    await svc("update public.workspace_sites set add_contacts = false, form_contacts_daily_max = 50 where id = $1", [siteId]);
    await svc("delete from public.site_visitors where site_id = $1 and visitor_id like 'capvisitor%'", [siteId]);
    await svc("delete from public.site_page_views where site_id = $1 and visitor_id like 'capvisitor%'", [siteId]);
    await svc("delete from public.site_actions where site_id = $1 and visitor_id like 'capvisitor%'", [siteId]);
    await svc("delete from public.contacts where workspace_id = $1 and email like '%@flood-fixture.test'", [ws]);
    await svc("delete from public.site_daily_stats where site_id = $1 and day = '2026-12-02'", [siteId]);
  });
});

describe("bands", () => {
  it("only the Owner and Admins change them; signals follow, and 'off' removes them", async () => {
    await expect(asUser(member, "select public.save_site_bands($1, $2::jsonb)", [ws, JSON.stringify({ pricing_visit: "low" })])).rejects.toThrow(/Only the Owner and Admins/);
    await expect(asUser(member, "insert into public.intent_settings (workspace_id, site_bands) values ($1, '{\"pricing_visit\":\"low\"}') on conflict (workspace_id) do update set site_bands = excluded.site_bands", [ws])).rejects.toThrow();
    await expect(asUser(owner, "select public.save_site_bands($1, $2::jsonb)", [ws, JSON.stringify({ pricing_visit: "loud" })])).rejects.toThrow(/Very High to Very Low/);
    await asUser(owner, "select public.save_site_bands($1, $2::jsonb)", [ws, JSON.stringify({ pricing_visit: "very_low", content_visit: "off" })]);
    await pull();
    const jo = (await one<{ id: string }>("select id from public.contacts where email = 'jo@acme-fixture.test'")).id;
    expect(await svc("select detail ->> 'signal' as s, strength from public.company_signals where contact_id = $1 order by event_at, detail ->> 'signal'", [jo])).toEqual([
      { s: "comparison_visit", strength: 0.8 },
      { s: "demo_request", strength: 1 },
      { s: "pricing_visit", strength: 0.2 },
      { s: "repeat_visits", strength: 0.8 },
    ]);
    await asUser(owner, "select public.save_site_bands($1, '{}'::jsonb)", [ws]);
    await pull();
    expect((await one<{ n: number }>("select count(*)::int as n from public.company_signals where contact_id = $1", [jo])).n).toBe(5);
  });
});

describe("reads", () => {
  it("website visits for a company and a person, and the workspace summary", async () => {
    const out = (await asUser<{ v: Record<string, unknown> }>(member, "select public.site_visits($1, $2) as v", [ws, acme]))[0]!.v;
    expect(out.totals).toMatchObject({ views: 6, days: 3, people: 1 });
    expect((out.pages as { path: string; views: number; domain: string }[]).map((p) => [p.path, p.views])).toEqual([
      ["/pricing", 3],
      ["/book-a-demo", 1],
      ["/blog/post", 1],
      ["/compare/acme-vs-them", 1],
    ]);
    expect(out.forms).toBe(1);
    const summary = (await asUser<{ s: Record<string, number> }>(member, "select public.site_summary($1, 30) as s", [ws]))[0]!.s;
    expect(summary).toMatchObject({ sites: 1, identified: 3 });
    const outsider = await createUser(db, "fixture-outsider@example.test");
    await expect(asUser(outsider, "select public.site_visits($1, $2)", [ws, acme])).rejects.toThrow(/Workspace not found/);
  });
});

describe("privacy", () => {
  it("erasing a person deletes their visitor rows, page views, actions and signals, including email-only matches", async () => {
    const jo = (await one<{ id: string }>("select id from public.contacts where email = 'jo@acme-fixture.test'")).id;
    // A second browser that gave the same email while no contact was linked.
    await svc("insert into public.site_visitors (site_id, visitor_id, workspace_id, email, first_seen_at, last_seen_at) values ($1, 'jootherbrowser000001', $2, 'jo@acme-fixture.test', now(), now())", [siteId, ws]);
    await asUser(owner, "select public.erase_contact($1)", [jo]);
    expect(await svc("select visitor_id from public.site_visitors where visitor_id in ($1, 'jootherbrowser000001')", [JO])).toEqual([]);
    expect(await svc("select 1 from public.site_page_views where visitor_id = $1", [JO])).toEqual([]);
    expect(await svc("select 1 from public.site_actions where visitor_id = $1", [JO])).toEqual([]);
    expect(await svc("select 1 from public.company_signals where contact_id = $1", [jo])).toEqual([]);
    // Others' rows stay.
    expect((await svc("select 1 from public.site_page_views where visitor_id = $1", [ANON])).length).toBeGreaterThan(0);
  });

  it("an erased person isn't added back by a form still queued at the relay, and their email isn't kept", async () => {
    await save(owner, { site: siteId, domains: ["fixture-site.test"], strict: false, add: true });
    at("2026-12-02T12:00:00Z");
    visit(JO, [{ t: "pv", p: "/contact" }, { t: "fm", p: "/contact", em: "jo@acme-fixture.test" }]);
    await pull();
    expect(await svc("select id from public.contacts where email = 'jo@acme-fixture.test'")).toEqual([]);
    expect(await one("select contact_id, email from public.site_visitors where visitor_id = $1", [JO])).toEqual({ contact_id: null, email: null });
    // Someone never erased is still added from a form.
    visit("newvisitor0000000001", [{ t: "fm", p: "/contact", em: "new@acme-fixture.test" }]);
    await pull();
    expect(await svc("select id from public.contacts where email = 'new@acme-fixture.test'")).toHaveLength(1);
  });

  it("prunes raw rows past the site's retention; daily stats stay", async () => {
    await svc("update public.site_page_views set day = day - 120, first_at = first_at - interval '120 days', last_at = last_at - interval '120 days' where visitor_id = $1", [ANON]);
    await svc("update public.site_visitors set last_seen_at = now() - interval '120 days' where visitor_id = $1", [ANON]);
    const r = await pruneSiteData(workerDb());
    expect(r.page_views).toBeGreaterThan(0);
    expect(await svc("select 1 from public.site_page_views where visitor_id = $1", [ANON])).toEqual([]);
    expect(await svc("select 1 from public.site_visitors where visitor_id = $1", [ANON])).toEqual([]);
    expect((await svc("select 1 from public.site_daily_stats where site_id = $1", [siteId])).length).toBeGreaterThan(0);
  });

  it("removing a site takes it off the relay and deletes its data", async () => {
    await expect(asUser(member, "select public.remove_workspace_site($1)", [siteId])).rejects.toThrow(/Only the Owner and Admins/);
    await asUser(admin, "select public.remove_workspace_site($1)", [siteId]);
    expect(await one("select action from public.audit_log where target_id = $1 order by id desc limit 1", [siteId])).toEqual({ action: "site.removed" });
    const r = await pull();
    expect(r.removed).toBe(1);
    expect(queue(siteKey).collect(ORIGIN, JSON.stringify({ e: [{ t: "pv", p: "/" }] }), null).status).toBe(404);
    expect(await svc("select 1 from public.workspace_sites where id = $1", [siteId])).toEqual([]);
    expect(await svc("select 1 from public.site_daily_stats where site_id = $1", [siteId])).toEqual([]);
  });
});

it("the click id matches between outreach and the database", () => {
  expect(siteClickId("<a@b>")).toBe(createHash("md5").update("climbos-cid:<a@b>").digest("hex").slice(0, 24));
});
