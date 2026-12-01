// Intelligence quality pass (step 6): who may read and change the intelligence engine's rows.
//
// - Someone signed in but not on the team reads nothing and changes nothing: opportunities, signals,
//   scores, topics, offers, tenders, mentions, alerts, digests, websites and their visits.
// - A Member reads and works the rows (status, notes, tasks) but can't change settings that are the
//   Owner's and Admins': monitoring and alert rules, scoring weights, websites, site bands, data sources.
// - An id from one workspace passed with another workspace's id does nothing to either.
// - Opportunities and alerts never start outreach by themselves.
//
// Every company and person is a fixture.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let outsider: string;
let wsA: string;
let wsB: string;
const ids: Record<string, string> = {};

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) => as(db, { userId: uid }, async (tx) => (await tx.query<T>(sql, params)).rows);
const MARK = "Fixture Isolation Works";

/** Either refused, or answered without anything from workspace A. */
async function seesNothing(p: Promise<unknown>) {
  const r = await p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );
  if (r.ok) {
    const text = JSON.stringify(r.v);
    expect(text).not.toContain(MARK);
    for (const id of Object.values(ids)) expect(text).not.toContain(id);
  }
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-iso-owner@example.test", "Iso Owner");
  member = await createUser(db, "fixture-iso-member@example.test", "Iso Member");
  outsider = await createUser(db, "fixture-iso-outsider@example.test", "Iso Outsider");
  wsA = (await asUser<{ id: string }>(owner, "select public.create_workspace('Fixture Iso A', 'fixture-iso-a') as id"))[0]!.id;
  wsB = (await asUser<{ id: string }>(owner, "select public.create_workspace('Fixture Iso B', 'fixture-iso-b') as id"))[0]!.id;
  await joinTeam(db, member, "member");

  ids.company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain) values ($1, $2, 'fixture-iso.example') returning id", [wsA, MARK]))[0]!.id;
  ids.contact = (await svc<{ id: string }>("insert into public.contacts (workspace_id, company_id, email, full_name) values ($1, $2, 'buyer@fixture-iso.example', 'Fixture Buyer') returning id", [wsA, ids.company]))[0]!.id;
  ids.signal = (await svc<{ id: string }>("insert into public.company_signals (workspace_id, company_id, kind, title, strength, source) values ($1, $2, 'funding', $3, 0.9, 'website') returning id", [wsA, ids.company, `${MARK} raised a round`]))[0]!.id;
  ids.opportunity = (
    await svc<{ id: string }>(
      "insert into public.opportunities (workspace_id, company_id, problem, problem_key, evidence_ids, score) values ($1, $2, $3, 'fixture-iso', array[$4::uuid], 70) returning id",
      [wsA, ids.company, `${MARK} needs bookkeeping`, ids.signal],
    )
  )[0]!.id;
  ids.task = (await svc<{ id: string }>("insert into public.opportunity_tasks (workspace_id, opportunity_id, company_id, title) values ($1, $2, $3, $4) returning id", [wsA, ids.opportunity, ids.company, `${MARK} task`]))[0]!.id;
  await svc("insert into public.company_scores (workspace_id, company_id, intent, opportunity, explanation) values ($1, $2, 60, 70, '{}') on conflict do nothing", [wsA, ids.company]).catch(() => undefined);
  ids.offer = (await svc<{ id: string }>("insert into public.workspace_offers (workspace_id, name) values ($1, $2) returning id", [wsA, `${MARK} offer`]))[0]!.id;
  ids.topic = (await asUser<{ id: string }>(owner, "select public.save_intent_topic($1, null, null, 'problem', $2, null, array['bookkeeping']) as id", [wsA, `${MARK} topic`]))[0]!.id;
  ids.tender = (await svc<{ id: string }>("insert into public.tenders (source, notice_id, title, status, url) values ('ted', 'fixture-iso-1', $1, 'open', 'https://ted.example/fixture') returning id", [`${MARK} tender`]))[0]!.id;
  await svc("insert into public.tender_matches (workspace_id, tender_id, score, reason) values ($1, $2, 0.8, 'Mentions bookkeeping')", [wsA, ids.tender]);
  ids.mention = (
    await svc<{ id: string }>(
      "insert into public.market_mentions (workspace_id, platform, kind, topic, title, url, url_key, query) values ($1, 'reddit', 'looking', 'bookkeeping', $2, 'https://reddit.example/r/x', 'reddit.example/r/x', 'q') returning id",
      [wsA, `${MARK} mention`],
    )
  )[0]!.id;
  await svc("select public.record_intel_alerts($1, $2::jsonb)", [
    wsA,
    JSON.stringify([{ type: "funding", event_key: `signal:${ids.signal}`, strength: 0.9, level: "very_high", company_id: ids.company, signal_id: ids.signal, title: `${MARK} raised money`, body: null, page: `leads/companies/${ids.company}`, evidence: {} }]),
  ]);
  ids.site = (await asUser<{ id: string }>(owner, "select public.save_workspace_site($1, null, $2, array['fixture-iso.example'], 'banner', true, '[]'::jsonb, true, 90) as id", [wsA, `${MARK} site`]))[0]!.id;
  await svc("insert into public.site_visitors (site_id, visitor_id, workspace_id, contact_id, first_seen_at, last_seen_at) values ($1, 'fixtureisovisitor01', $2, $3, now(), now())", [ids.site, wsA, ids.contact]);
  await svc("insert into public.site_page_views (site_id, visitor_id, day, path, workspace_id, page_kind, views, first_at, last_at, contact_id) values ($1, 'fixtureisovisitor01', current_date, '/pricing', $2, 'pricing', 2, now(), now(), $3)", [ids.site, wsA, ids.contact]);
}, 120_000);

describe("someone signed in but not on the team", () => {
  it("reads none of the engine's rows", async () => {
    for (const table of [
      "company_signals", "company_signal_history", "company_scores", "company_score_history", "opportunities", "opportunity_history", "opportunity_tasks",
      "workspace_offers", "tender_matches", "tenders", "market_mentions", "intel_alerts", "alert_digests", "workspace_sites", "site_visitors",
      "site_page_views", "site_actions", "site_daily_stats", "intel_source_status", "intel_provider_spend", "company_financials", "company_digital_estimates",
    ]) {
      expect(await asUser(outsider, `select * from public.${table}`), table).toEqual([]);
    }
    // Built-in topics are shared; the workspace's own are not.
    expect(await asUser(outsider, "select id from public.intent_topics where workspace_id is not null")).toEqual([]);
  });

  it("gets nothing from the screens' reads", async () => {
    await seesNothing(asUser(outsider, "select * from public.signal_search($1, '{}', 'newest', 50, 0)", [wsA]));
    await seesNothing(asUser(outsider, "select * from public.intent_search($1, '{}', 'intent', 50, 0)", [wsA]));
    await seesNothing(asUser(outsider, "select * from public.opportunity_search($1, '{}', 'score', 50, 0)", [wsA]));
    await seesNothing(asUser(outsider, "select * from public.tender_search($1, '{}', 'deadline', 50, 0)", [wsA]));
    await seesNothing(asUser(outsider, "select public.intel_overview($1)", [wsA]));
    await seesNothing(asUser(outsider, "select public.site_visits($1, $2, null, 30)", [wsA, ids.company]));
    await seesNothing(asUser(outsider, "select public.site_summary($1, 7)", [wsA]));
    await seesNothing(asUser(outsider, "select public.admin_data_sources()"));
  });

  it("changes nothing", async () => {
    const refused = [
      ["select public.set_signal_status($1, 'dismissed')", [ids.signal]],
      ["select public.update_opportunity($1, 'won')", [ids.opportunity]],
      ["select public.create_opportunity_task($1, 'Call them')", [ids.opportunity]],
      ["select public.set_opportunity_task_done($1, true)", [ids.task]],
      ["select public.set_tender_status($1, $2, 'dismissed')", [wsA, ids.tender]],
      ["select public.set_market_mention_status($1, 'dismissed')", [ids.mention]],
      ["select public.save_intent_topic($1, $2, null, 'problem', 'Renamed', null, '{}')", [wsA, ids.topic]],
      ["select public.archive_intent_topic($1, true)", [ids.topic]],
      ["select public.save_monitoring_rules($1, '{\"scope\":\"all\"}', '{}')", [wsA]],
      ["select public.save_intelligence_settings($1, '{}', '{}', '{}', true)", [wsA]],
      ["select public.save_workspace_site($1, $2, 'Renamed', array['fixture-iso.example'], 'banner', true, '[]'::jsonb, true, 90)", [wsA, ids.site]],
      ["select public.remove_workspace_site($1)", [ids.site]],
      ["select public.save_site_bands($1, '{}')", [wsA]],
      ["select public.admin_set_mention_cap($1, 5)", [wsA]],
    ] as const;
    for (const [sql, params] of refused) await expect(asUser(outsider, sql, [...params]), sql).rejects.toThrow();
    // Direct writes are refused or touch nothing.
    await asUser(outsider, "update public.workspace_offers set name = 'Hijacked' where id = $1", [ids.offer]).catch(() => undefined);
    await asUser(outsider, "delete from public.workspace_offers where id = $1", [ids.offer]).catch(() => undefined);
    await expect(asUser(outsider, "insert into public.workspace_offers (workspace_id, name) values ($1, 'Planted')", [wsA])).rejects.toThrow();
    expect(await svc<{ name: string }>("select name from public.workspace_offers where workspace_id = $1", [wsA])).toEqual([{ name: `${MARK} offer` }]);
    expect(await svc<{ status: string }>("select status from public.opportunities where id = $1", [ids.opportunity])).toEqual([{ status: "new" }]);
    expect(await svc<{ removed_at: string | null }>("select removed_at from public.workspace_sites where id = $1", [ids.site])).toEqual([{ removed_at: null }]);
  });
});

describe("a Member", () => {
  it("reads the rows and works them", async () => {
    expect(await asUser(member, "select id from public.opportunities where id = $1", [ids.opportunity])).toHaveLength(1);
    expect(await asUser(member, "select event_key from public.intel_alerts where workspace_id = $1", [wsA])).toHaveLength(1);
    await asUser(member, "select public.update_opportunity($1, 'reviewed', null, 'Fixture note')", [ids.opportunity]);
    await asUser(member, "select public.set_tender_status($1, $2, 'saved')", [wsA, ids.tender]);
  });

  it("can't change the Owner's and Admins' settings, nor read the data source records", async () => {
    for (const [sql, params] of [
      ["select public.save_monitoring_rules($1, '{\"scope\":\"all\"}', '{}')", [wsA]],
      ["select public.save_intelligence_settings($1, '{\"fit\":25,\"intent\":25,\"signal\":25,\"timing\":25}', '{}', '{}', true)", [wsA]],
      ["select public.save_workspace_site($1, null, 'Member site', array['fixture-member.example'], 'banner', true, '[]'::jsonb, true, 90)", [wsA]],
      ["select public.remove_workspace_site($1)", [ids.site]],
      ["select public.save_site_bands($1, '{\"pricing\":\"low\"}')", [wsA]],
      ["select public.admin_data_sources()", []],
      ["select public.admin_set_mention_cap($1, 5)", [wsA]],
    ] as const) {
      await expect(asUser(member, sql, [...params]), sql).rejects.toThrow();
    }
    expect(await asUser(member, "select * from public.intel_source_status")).toEqual([]);
    expect(await asUser(member, "select * from public.intel_provider_spend")).toEqual([]);
  });
});

describe("an id from one workspace with another workspace's id", () => {
  it("does nothing to either", async () => {
    await expect(asUser(owner, "select public.set_tender_status($1, $2, 'dismissed')", [wsB, ids.tender])).rejects.toThrow(/isn't in this workspace/);
    await expect(asUser(owner, "select public.save_monitoring_rules($1, $2::jsonb, '{}')", [wsB, JSON.stringify({ companies: [ids.company] })])).rejects.toThrow(/isn't in this workspace/);
    await expect(asUser(owner, "select public.save_intent_topic($1, $2, null, 'problem', 'Moved', null, '{}')", [wsB, ids.topic])).rejects.toThrow();
    const visits = (await asUser<{ v: { totals: { views: number } } }>(owner, "select public.site_visits($1, $2, null, 30) as v", [wsB, ids.company]))[0]!.v;
    expect(visits.totals.views).toBe(0);
    // An opportunity task can't point at a person in another workspace.
    const elsewhere = (await svc<{ id: string }>("insert into public.contacts (workspace_id, email) values ($1, 'other@fixture-iso-b.example') returning id", [wsB]))[0]!.id;
    await expect(asUser(owner, "select public.create_opportunity_task($1, 'Call them', $2)", [ids.opportunity, elsewhere])).rejects.toThrow(/another workspace/);
  });
});

describe("opportunities and alerts", () => {
  it("never start outreach by themselves", async () => {
    const before = await svc<{ items: number; messages: number; batches: number }>(
      "select (select count(*)::int from public.outreach_items) as items, (select count(*)::int from public.outreach_messages) as messages, (select count(*)::int from public.outreach_batches) as batches",
    );
    await asUser(owner, "select public.create_opportunity_task($1, 'Email the buyer', $2)", [ids.opportunity, ids.contact]);
    await asUser(owner, "select public.update_opportunity($1, 'saved')", [ids.opportunity]);
    await svc("select public.record_intel_alerts($1, $2::jsonb)", [
      wsA,
      JSON.stringify([{ type: "tender", event_key: `tender:${ids.tender}`, strength: 0.9, level: "very_high", company_id: null, tender_id: ids.tender, title: "New tender", body: null, page: "leads/tenders", evidence: {} }]),
    ]);
    const after = await svc("select (select count(*)::int from public.outreach_items) as items, (select count(*)::int from public.outreach_messages) as messages, (select count(*)::int from public.outreach_batches) as batches");
    expect(after).toEqual(before);
  });
});
