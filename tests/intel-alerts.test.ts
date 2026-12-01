// Intelligence steps 4 and 5 in the database and on the worker (migrations 20261202500000-20261202502000):
// monitoring rules and what the scheduled checks look at, alerts from evidence, scores and tenders (once
// per event, across reruns), per-type rules, each person's channels, the daily digest, Admin › Data
// sources' reads (Owner and Admins only), key slots that never echo a key, and the SQL intent score
// counting tenders until their deadline. Every company and person is a fixture.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { alertsForWorkspace, makeAlertDigest, makeIntelAlerts } from "../apps/worker/src/tasks/alerts";
import { makeDigitalEstimates } from "../apps/worker/src/tasks/digital-estimates";
import { providerSpend } from "../apps/worker/src/intel-sources";

let db: PGlite;
let owner: string;
let member: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) => as(db, { userId: uid }, async (tx) => (await tx.query<T>(sql, params)).rows);
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });
const ctx = { log: quiet, attempts: 1, maxAttempts: 1 };

const addCompany = async (name: string, opts: { deal?: boolean; category?: string; country?: string } = {}) => {
  const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website, category, country) values ($1, $2, $3, $4, $5, $6) returning id", [ws, name, `${name.toLowerCase().replace(/\W+/g, "")}.example`, `https://${name.toLowerCase().replace(/\W+/g, "")}.example`, opts.category ?? null, opts.country ?? null]))[0]!.id;
  if (opts.deal !== false) await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, `${name} deal`, id]);
  return id;
};
const addSignal = async (company: string, kind: string, extra: { strength?: number; title?: string; detail?: Record<string, unknown>; eventAt?: string; relevance?: number } = {}) =>
  (
    await svc<{ id: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, detail, event_at, relevance, source) values ($1, $2, $3, $4, $4, $5, $6::jsonb, $7, $8, 'website') returning id",
      [ws, company, kind, extra.title ?? `${kind} fixture`, extra.strength ?? null, JSON.stringify(extra.detail ?? {}), extra.eventAt ?? new Date().toISOString(), extra.relevance ?? null],
    )
  )[0]!.id;
const runAlerts = () => as(db, { role: "service_role" }, (tx) => alertsForWorkspace(tx as unknown as Queryable, ws));
const alerts = () => svc<{ type: string; event_key: string; level: string; title: string }>("select type, event_key, level, title from public.intel_alerts where workspace_id = $1 order by created_at, event_key", [ws]);
const resetCursor = () => svc("update public.intent_settings set alerts_checked_at = now() - interval '2 hours' where workspace_id = $1", [ws]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test", "Olive Owner");
  member = await createUser(db, "fixture-member@example.test", "Max Member");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Co', 'fixture-co') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing", [ws, member]);
}, 120_000);

describe("monitoring rules", () => {
  it("only the Owner and Admins save them; members read them", async () => {
    await expect(asUser(member, "select public.save_monitoring_rules($1, '{\"scope\":\"all\"}', '{}')", [ws])).rejects.toThrow(/Owner and Admins/);
    await expect(asUser(member, "update public.intent_settings set monitor = '{\"scope\":\"all\"}' where workspace_id = $1", [ws])).rejects.toThrow();
    const saved = await asUser<{ s: { monitor: Record<string, unknown> } }>(owner, "select public.save_monitoring_rules($1, $2::jsonb, '{\"types\":{\"funding\":{\"on\":true,\"min\":\"medium\"}},\"score_jump\":15}', array['payroll']) as s", [
      ws,
      JSON.stringify({ frequency: "daily", competitors: ["Rival.example"] }),
    ]);
    expect(saved[0]!.s.monitor).toEqual({ frequency: "daily", competitors: ["rival.example"] });
    expect((await asUser<{ monitor: unknown }>(member, "select monitor from public.intent_settings where workspace_id = $1", [ws]))[0]!.monitor).toEqual({ frequency: "daily", competitors: ["rival.example"] });
    await expect(asUser(owner, "select public.save_monitoring_rules($1, '{\"scope\":\"everything\"}', '{}')", [ws])).rejects.toThrow(/Scope/);
    await expect(asUser(owner, "select public.save_monitoring_rules($1, '{}', '{\"types\":{\"weather\":{\"on\":true}}}')", [ws])).rejects.toThrow(/Unknown alert type/);
    await expect(asUser(owner, "select public.save_monitoring_rules($1, '{\"companies\":[\"00000000-0000-4000-8000-000000000000\"]}', '{}')", [ws])).rejects.toThrow(/isn't in this workspace/);
  });

  it("limit what the scheduled checks look at, and how often", async () => {
    const tracked = await addCompany("Fixture Bakery", { category: "Bakery", country: "GB" });
    const factory = await addCompany("Fixture Steelworks", { category: "Steel manufacturing", country: "DE" });
    const loose = await addCompany("Fixture Loose Ltd", { deal: false, category: "Steel manufacturing" });
    const watched = async () => (await svc<{ company_id: string }>("select company_id from public.signal_watch_targets(100, 100, '6 days')")).map((r) => r.company_id);
    // No rules beyond frequency: the tracked companies, as before.
    await svc("update public.intent_settings set monitor = '{}' where workspace_id = $1", [ws]);
    expect(await watched()).toEqual(expect.arrayContaining([tracked, factory]));
    expect(await watched()).not.toContain(loose);
    // Industries narrow; chosen companies are always in.
    await svc("update public.intent_settings set monitor = $2::jsonb where workspace_id = $1", [ws, JSON.stringify({ industries: ["manufacturing"], companies: [loose] })]);
    const now = await watched();
    expect(now).toContain(factory);
    expect(now).toContain(loose);
    expect(now).not.toContain(tracked);
    // Locations narrow too.
    await svc("update public.intent_settings set monitor = $2::jsonb where workspace_id = $1", [ws, JSON.stringify({ locations: ["GB"] })]);
    expect(await watched()).toEqual([tracked]);
    // Frequency: checked 2 days ago is due daily, not weekly.
    await svc("update public.intent_settings set monitor = '{\"frequency\":\"daily\"}' where workspace_id = $1", [ws]);
    await svc("update public.companies set signals_checked_at = now() - interval '2 days' where workspace_id = $1", [ws]);
    expect(await watched()).toContain(tracked);
    await svc("update public.intent_settings set monitor = '{\"frequency\":\"weekly\"}' where workspace_id = $1", [ws]);
    expect(await watched()).toEqual([]);
    // Signal categories decide which detectors run.
    await svc("update public.intent_settings set monitor = '{\"categories\":[\"funding\"]}' where workspace_id = $1", [ws]);
    const run = async (d: string) => (await svc<{ company_id: string }>("select company_id from public.intent_watch_targets($1, 100, 100, '6 days')", [d])).length;
    expect(await run("sec")).toBeGreaterThan(0);
    expect(await run("tools")).toBe(0);
    await svc("update public.intent_settings set monitor = '{}' where workspace_id = $1", [ws]);
    expect(await run("tools")).toBeGreaterThan(0);
  });
});

describe("alerts", () => {
  let acme: string;
  it("come from new evidence, once per event even across reruns", async () => {
    acme = await addCompany("Fixture Acme");
    await resetCursor();
    const funding = await addSignal(acme, "funding", { strength: 0.95, title: "Raised a $5m seed round" });
    await addSignal(acme, "hiring", { strength: 0.7, title: "Hiring a bookkeeper", relevance: 0.1 }); // not relevant: no alert
    await addSignal(acme, "hiring", { strength: 0.8, title: "Hiring a payroll manager" }); // keyword "payroll"
    await addSignal(acme, "tool_change", { strength: 0.8, detail: { change: "replaced", tool: "HubSpot", previous_tool: "Pipedrive" } });
    await addSignal(acme, "news", { strength: 0.3, title: "Small news" }); // below High: no high-value alert
    const first = await runAlerts();
    expect(first.created).toBe(3);
    const rows = await alerts();
    expect(rows.map((r) => r.type).sort()).toEqual(["funding", "job_post", "tech_replacement"]);
    expect(rows.find((r) => r.type === "funding")).toMatchObject({ event_key: `signal:${funding}`, level: "very_high", title: "Fixture Acme raised money" });
    expect(rows.find((r) => r.type === "tech_replacement")!.title).toBe("Fixture Acme replaced Pipedrive with HubSpot");
    // A rerun over the same window (cursor moved back) adds nothing, and the bell got one row per alert per member.
    await resetCursor();
    expect((await runAlerts()).created).toBe(0);
    expect(await alerts()).toHaveLength(3);
    const bell = await svc<{ n: number }>("select count(*)::int as n from public.notifications where workspace_id = $1 and user_id = $2 and kind like 'alert.%'", [ws, owner]);
    expect(bell[0]!.n).toBe(3);
  });

  it("still alert on evidence stamped before the cursor (a late commit or a row synced from another Mac), once", async () => {
    const late = await addCompany("Fixture Late Commit Ltd");
    await runAlerts();
    // Detected (its transaction began) an hour before the run that just moved the cursor, committed after it.
    const id = await addSignal(late, "funding", { strength: 0.95, title: "Raised a growth round" });
    await svc("update public.company_signals set detected_at = (select alerts_checked_at from public.intent_settings where workspace_id = $1) - interval '1 hour' where id = $2", [ws, id]);
    expect((await runAlerts()).created).toBe(1);
    expect((await alerts()).filter((a) => a.event_key === `signal:${id}`)).toHaveLength(1);
    expect((await runAlerts()).created).toBe(0);
  });

  it("follow per-type on/off and minimum strength", async () => {
    await asUser(owner, "select public.save_monitoring_rules($1, '{}', $2::jsonb)", [ws, JSON.stringify({ types: { expansion: { on: false }, leadership: { on: true, min: "very_high" }, high_value_signal: { on: true, min: "medium" } } })]);
    await resetCursor();
    await addSignal(acme, "expansion", { strength: 0.9 }); // type off
    await addSignal(acme, "leadership", { strength: 0.7 }); // High, below Very High
    await addSignal(acme, "launch", { strength: 0.55 }); // Medium high-value signal, now allowed
    await runAlerts();
    const types = (await alerts()).map((r) => r.type);
    expect(types).not.toContain("expansion");
    expect(types).not.toContain("leadership");
    expect(types).toContain("high_value_signal");
    // Watched categories: only funding alerts now.
    await asUser(owner, "select public.save_monitoring_rules($1, '{\"categories\":[\"funding\"]}', '{}')", [ws]);
    await resetCursor();
    await addSignal(acme, "launch", { strength: 0.95, title: "Launched a new product" });
    expect((await runAlerts()).created).toBe(0);
    await asUser(owner, "select public.save_monitoring_rules($1, '{}', '{}')", [ws]);
  });

  it("a company newly High on intent, a sharp opportunity jump and a new tender, each once", async () => {
    const beta = await addCompany("Fixture Beta");
    const today = (await svc<{ d: string }>("select (now() at time zone 'utc')::date::text as d"))[0]!.d;
    const day = (n: number) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);
    await svc("insert into public.company_score_history (company_id, workspace_id, day, intent, opportunity) values ($1, $2, $3, 30, 40), ($1, $2, $4, 35, 45)", [beta, ws, day(8), day(1)]);
    await svc("insert into public.company_scores (company_id, workspace_id, intent, opportunity, band, computed_at) values ($1, $2, 72, 70, 'high', now())", [beta, ws]);
    const tender = (await svc<{ id: string }>("insert into public.tenders (source, notice_id, title, buyer, status, url, deadline_at) values ('ted', 'fx-1', 'Payroll software for the fixture council', 'Fixture Council', 'open', 'https://ted.europa.eu/fx-1', now() + interval '20 days') returning id"))[0]!.id;
    await svc("insert into public.tender_matches (workspace_id, tender_id, score, terms, reason) values ($1, $2, 0.7, array['payroll'], 'Mentions payroll')", [ws, tender]);
    await resetCursor();
    await runAlerts();
    const rows = await alerts();
    expect(rows.find((r) => r.type === "intent_band")).toMatchObject({ event_key: `intent:${beta}:${today}`, title: "Fixture Beta is now High on intent" });
    expect(rows.find((r) => r.type === "score_jump")).toMatchObject({ event_key: `jump:${beta}:${today}`, title: "Fixture Beta's opportunity score rose 30 points" });
    expect(rows.find((r) => r.type === "tender")).toMatchObject({ event_key: `tender:${tender}`, level: "high" });
    const n = rows.length;
    await svc("update public.company_scores set computed_at = now() where company_id = $1", [beta]);
    await resetCursor();
    await runAlerts();
    expect(await alerts()).toHaveLength(n);
    // The worker task runs every workspace and keeps going.
    await makeIntelAlerts({ db: workerDb() })(null, ctx);
    expect(await alerts()).toHaveLength(n);
  });
});

describe("website intent", () => {
  it("a demo request on the team's own site (step 3, source 'site') alerts once, a low website day doesn't", async () => {
    const c = await addCompany("Fixture Visitor Co");
    await resetCursor();
    const demo = (
      await svc<{ id: string }>(
        "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, detail, event_at, source, dedupe_key) values ($1, $2, 'engagement', 'Asked for a demo', 'A form on the demo page', 1, $3::jsonb, now(), 'site', 'site:fixture:demo') returning id",
        [ws, c, JSON.stringify({ event: "site", signal: "demo_request", band: "very_high" })],
      )
    )[0]!.id;
    await svc(
      "insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, detail, event_at, source, dedupe_key) values ($1, $2, 'engagement', 'Read a blog post', 'Content', 0.4, $3::jsonb, now(), 'site', 'site:fixture:content')",
      [ws, c, JSON.stringify({ event: "site", signal: "content_visit", band: "low" })],
    );
    await runAlerts();
    const mine = (await alerts()).filter((a) => a.type === "website_intent");
    expect(mine).toEqual([{ type: "website_intent", event_key: `signal:${demo}`, level: "very_high", title: "Fixture Visitor Co asked for a demo on your website" }]);
    await resetCursor();
    await runAlerts();
    expect((await alerts()).filter((a) => a.type === "website_intent")).toHaveLength(1);
  });
});

describe("channels", () => {
  it("in-app off keeps alerts off that person's bell; mute holds back the Mac and the digest", async () => {
    await asUser(member, "select public.set_my_alert_prefs('{\"in_app\":false}')");
    const c = await addCompany("Fixture Gamma");
    await resetCursor();
    await addSignal(c, "funding", { strength: 0.95 });
    await runAlerts();
    const bell = async (uid: string) => (await svc<{ n: number }>("select count(*)::int as n from public.notifications where user_id = $1 and kind = 'alert.funding' and link like '%' || $2 || '%'", [uid, c]))[0]!.n;
    expect(await bell(owner)).toBe(1);
    expect(await bell(member)).toBe(0);
    const on = async (uid: string, ch: string) => (await svc<{ on: boolean }>("select public.alert_channel_on($1, $2) as on", [uid, ch]))[0]!.on;
    expect(await on(owner, "mac")).toBe(true);
    await asUser(owner, "select public.set_my_alert_prefs($1::jsonb)", [JSON.stringify({ mute_until: new Date(Date.now() + 3_600_000).toISOString() })]);
    expect(await on(owner, "mac")).toBe(false);
    expect(await on(owner, "digest")).toBe(false);
    expect(await on(owner, "in_app")).toBe(true);
    await asUser(owner, "select public.set_my_alert_prefs('{\"mute_until\":null}')");
    expect(await on(owner, "mac")).toBe(true);
    await expect(asUser(owner, "select public.set_my_alert_prefs('{\"digest_hour\":25}')")).rejects.toThrow(/hour/);
    await expect(asUser(owner, "select public.set_my_alert_prefs('{\"sms\":true}')")).rejects.toThrow(/Unknown/);
    // Alert notifications are never emailed one by one (the digest carries them).
    expect((await svc<{ w: boolean }>("select public.notification_wanted($1, 'alert.funding', 'email') as w", [owner]))[0]!.w).toBe(false);
  });
});

describe("the daily digest", () => {
  it("one email a day at the person's hour, with the alerts since the last one; skipped when empty", async () => {
    const hour = (await svc<{ h: number }>("select extract(hour from now() at time zone 'UTC')::int as h"))[0]!.h;
    await asUser(owner, "select public.set_my_alert_prefs($1::jsonb)", [JSON.stringify({ digest_hour: hour, digest: true })]);
    await asUser(member, "select public.set_my_alert_prefs($1::jsonb)", [JSON.stringify({ digest_hour: hour, digest: false })]);
    const sent: { to: string[]; subject: string; text: string }[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)));
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;
    const digest = makeAlertDigest({ db: workerDb(), apiKey: "re_fixture", from: "climbOS <notifications@climbos.app>", appUrl: "https://climbos.app", fetch });
    await digest(null, ctx);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(["fixture-owner@example.test"]);
    expect(sent[0]!.text).toContain("Hi Olive,");
    expect(sent[0]!.text).toContain("Fixture Acme raised money");
    expect(sent[0]!.text).toContain("https://climbos.app/app/fixture-co/leads/companies/");
    expect(sent[0]!.text).toContain("/app/fixture-co/settings/notifications");
    // Once a day.
    await digest(null, ctx);
    expect(sent).toHaveLength(1);
    // Nothing new since the last one: nothing sent, the day still recorded.
    await svc("delete from public.alert_digests where user_id = $1", [owner]);
    await svc("insert into public.alert_digests (user_id, day, since_at, until_at, alert_count) values ($1, '2000-01-01', now() - interval '1 day', now(), 3)", [owner]);
    await digest(null, ctx);
    expect(sent).toHaveLength(1);
    expect((await svc<{ alert_count: number }>("select alert_count from public.alert_digests where user_id = $1 and day <> '2000-01-01'", [owner]))[0]!.alert_count).toBe(0);
  });

  it("catches up later the same day when the sending Mac was off at the person's hour, and never before it", async () => {
    await svc("delete from public.alert_digests where user_id = $1", [owner]);
    await asUser(owner, "select public.set_my_alert_prefs('{\"digest_hour\":8,\"digest\":true}')");
    await svc("insert into public.user_settings (user_id, time_zone) values ($1, 'Asia/Kolkata') on conflict (user_id) do update set time_zone = excluded.time_zone", [owner]);
    const due = async (at: string) => (await svc<{ user_id: string; day: string }>("select user_id, day::text from public.alert_digest_due($1::timestamptz)", [at])).filter((r) => r.user_id === owner);
    // 07:35 in Kolkata (UTC+5:30): not yet. 08:35: due. 22:35: still due (missed at 8). Next day 00:35: not yet again.
    expect(await due("2026-12-01T02:05:00Z")).toEqual([]);
    expect(await due("2026-12-01T03:05:00Z")).toEqual([{ user_id: owner, day: "2026-12-01" }]);
    expect(await due("2026-12-01T17:05:00Z")).toEqual([{ user_id: owner, day: "2026-12-01" }]);
    expect(await due("2026-12-01T19:05:00Z")).toEqual([]);
    // Once the day's slot is taken, not again that day.
    await svc("select public.claim_alert_digest($1, '2026-12-01', '2026-11-30T17:05:00Z', '2026-12-01T17:05:00Z')", [owner]);
    expect(await due("2026-12-01T18:05:00Z")).toEqual([]);
    await svc("update public.user_settings set time_zone = null where user_id = $1", [owner]);
  });
});

describe("Admin › Data sources", () => {
  it("is for the Owner and Admins; members are refused", async () => {
    const data = (await asUser<{ d: Record<string, unknown[]> }>(owner, "select public.admin_data_sources() as d"))[0]!.d;
    expect(Object.keys(data).sort()).toEqual(["mention_caps", "searches", "spend", "status"]);
    expect(data.mention_caps).toEqual([expect.objectContaining({ slug: "fixture-co", cap: 25 })]);
    await expect(asUser(member, "select public.admin_data_sources()")).rejects.toThrow(/Owner or Admin/);
    await expect(asUser(member, "select public.admin_set_mention_cap($1, 10)", [ws])).rejects.toThrow(/Owner or Admin/);
    await asUser(owner, "select public.admin_set_mention_cap($1, 10)", [ws]);
    expect((await svc<{ c: number }>("select mention_searches_daily_cap as c from public.lead_settings where workspace_id = $1", [ws]))[0]!.c).toBe(10);
    await expect(asUser(owner, "select public.admin_set_mention_cap($1, 900)", [ws])).rejects.toThrow(/0 to 500/);
    expect(await asUser(member, "select * from public.intel_provider_spend")).toEqual([]);
  });

  it("key slots for Hunter and the SEC header; a saved key is never read back in full", async () => {
    const { seal, parseKey } = await import("../apps/worker/src/secrets");
    const k = parseKey("MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=");
    const hunter = seal("hunter-fixture-secret-f1x7", k);
    await asUser(owner, "select public.admin_add_secret('hunter', 'Fixture', $1, 'f1x7')", [hunter]);
    await asUser(owner, "select public.admin_add_secret('sec_user_agent', 'Fixture', $1, '.com')", [seal("climbOS fixture@example.test", k)]);
    const listed = await asUser<Record<string, unknown>>(owner, "select * from public.admin_list_secrets() where provider in ('hunter', 'sec_user_agent')");
    expect(listed).toHaveLength(2);
    for (const k of listed) expect(Object.keys(k)).not.toContain("ciphertext");
    expect(JSON.stringify(listed)).not.toContain(hunter);
    expect(JSON.stringify(listed)).not.toContain("hunter-fixture-secret");
    expect(listed.find((x) => x.provider === "hunter")).toMatchObject({ last4: "f1x7" });
    expect(JSON.stringify(await asUser(owner, "select public.admin_data_sources() as d"))).not.toContain(hunter);
    await expect(asUser(owner, "select ciphertext from public.platform_secrets")).rejects.toThrow();
  });
});

describe("DataForSEO estimates on the worker", () => {
  it("are off without a key, and stop at the monthly spend cap", async () => {
    let calls = 0;
    const lookup = (async () => {
      calls += 1;
      return { domain: "x", costUsd: 0.05, estimates: [{ metric: "organic_traffic" as const, value: 1200, detail: {} }] };
    }) as never;
    await makeDigitalEstimates({ db: workerDb(), lookup, env: {} })(null, ctx);
    expect(calls).toBe(0);
    // With a key (environment fallback is DATAFORSEO_* for search; the platform slot needs CONNECTIONS_KEY, so seal one here).
    const { seal, parseKey } = await import("../apps/worker/src/secrets");
    const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    await svc("delete from public.platform_secrets where provider = 'dataforseo'");
    await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ('dataforseo', 'Fixture', $1, 'ture')", [seal("fixture-login:fixture-password", parseKey(key))]);
    await svc("update public.platform_settings set value = '1'::jsonb where key = 'dataforseo_monthly_cap_usd'");
    await svc("insert into public.intel_provider_spend (provider, month, requests, cost_usd) values ('dataforseo', date_trunc('month', now())::date, 50, 0.9)");
    await makeDigitalEstimates({ db: workerDb(), lookup, env: { CONNECTIONS_KEY: key } })(null, ctx);
    // $1 cap, $0.90 spent, $0.06 reserved per company: one company, then the cap stops it.
    expect(calls).toBe(1);
    expect((await as(db, { role: "service_role" }, (tx) => providerSpend(tx as unknown as Queryable, "dataforseo"))).costUsd).toBeCloseTo(0.95, 4);
    const est = await svc<{ metric: string; basis: string; value: string }>("select metric, basis, value::text from public.company_digital_estimates where workspace_id = $1", [ws]);
    expect(est).toEqual([{ metric: "organic_traffic", basis: "estimated", value: "1200" }]);
    await expect(svc("update public.company_digital_estimates set basis = 'reported'")).rejects.toThrow(/check constraint/);
  });
});

describe("the SQL intent score and tenders", () => {
  it("counts a tender fully until its deadline, then not at all, however old it is", async () => {
    const fn = async (detail: unknown, at: string, now: string) =>
      (await svc<{ f: number }>("select public.intent_signal_freshness('tender', $2::timestamptz, $1::jsonb, $3::timestamptz) as f", [JSON.stringify(detail), at, now]))[0]!.f;
    expect(await fn({ deadline: "2027-03-01T12:00:00Z" }, "2026-06-01T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(1);
    expect(await fn({ deadline: "2026-11-01T12:00:00Z" }, "2026-10-30T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(0);
    // Without a deadline, the tender profile (100/100/95/85/50/10).
    expect(await fn({}, "2026-11-20T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(1);
    expect(await fn({}, "2026-07-01T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(0.5);
    // Other kinds keep the default decay.
    expect((await svc<{ f: number }>("select public.intent_signal_freshness('news', now() - interval '45 days', '{}', now()) as f"))[0]!.f).toBe(0.65);
    // And the company score uses it: an old tender with a future deadline still counts in full.
    const c = await addCompany("Fixture Tender Buyer");
    await addSignal(c, "tender", { strength: 0.9, eventAt: new Date(Date.now() - 120 * 86_400_000).toISOString(), detail: { deadline: new Date(Date.now() + 10 * 86_400_000).toISOString() } });
    const score = async () => (await svc<{ score: number }>("select score from public.intent_company_scores($1, array[$2]::uuid[])", [ws, c]))[0]!.score;
    expect(await score()).toBe(90);
    await svc("update public.company_signals set detail = jsonb_build_object('deadline', (now() - interval '1 day')::text) where company_id = $1", [c]);
    expect(await svc("select * from public.intent_company_scores($1, array[$2]::uuid[])", [ws, c])).toEqual([]);
  });
});
