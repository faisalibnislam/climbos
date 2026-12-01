// The intelligence evidence model, scores, opportunities and their permissions
// (supabase/migrations/20261202100000_intelligence.sql), on a throwaway database.
// Fixture names say what they are: nothing here reaches a real screen.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { SIGNAL_KINDS } from "../packages/leads/src/intent/kinds";
import { categoryOf, verificationOf } from "../packages/leads/src/intel/taxonomy";

let db: PGlite;
let ws: string;
let owner: string;
let admin: string;
let member: string;
let company: string;
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await svc<T>(sql, params))[0]!;
const asUser = async <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) => as(db, { userId: user }, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Workspace', 'fixture-ws') as id")).rows[0]!.id);
  admin = await createUser(db, "fixture-admin@example.test");
  member = await createUser(db, "fixture-member@example.test");
  await joinTeam(db, admin, "admin");
  await joinTeam(db, member, "member");
  company = (await one<{ id: string }>("insert into public.companies (workspace_id, name, website) values ($1, 'Fixture Manufacturing Ltd', 'https://fixture-mfg.example.test') returning id", [ws])).id;
}, 120_000);

describe("evidence model", () => {
  it("fills category, verification, confidence and first/last seen from the kind and source", async () => {
    const s = await one<{ category: string; verification: string; confidence: number; first_seen_at: string; last_seen_at: string; status: string }>(
      `insert into public.company_signals (workspace_id, company_id, kind, title, source, source_url, dedupe_key)
       values ($1, $2, 'funding', 'Fixture raised $2M (Form D)', 'sec_form_d', 'https://sec.example.test/a', 'fd-1') returning *`,
      [ws, company],
    );
    expect(s.category).toBe("funding");
    expect(s.verification).toBe("verified");
    expect(s.confidence).toBeCloseTo(0.9);
    expect(s.status).toBe("active");
    expect(s.first_seen_at).toBeTruthy();
    const news = await one<{ verification: string; category: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, source) values ($1, $2, 'news', 'Fixture in the news', 'gdelt') returning *",
      [ws, company],
    );
    expect(news).toMatchObject({ verification: "reported", category: "news" });
    const inferred = await one<{ verification: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, source, detail) values ($1, $2, 'expansion', 'Fixture opens a plant', 'gdelt', '{\"classified_by\":\"ai\"}') returning *",
      [ws, company],
    );
    expect(inferred.verification).toBe("inferred");
  });

  it("records a repeat without a dedupe key once, moving last_seen_at", async () => {
    const first = await svc<{ id: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, source_url) values ($1, $2, 'website_change', 'Pricing page changed', 'https://www.fixture-mfg.example.test/pricing?x=1') returning id",
      [ws, company],
    );
    const again = await svc<{ id: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, source_url) values ($1, $2, 'website_change', 'Pricing changed again', 'http://fixture-mfg.example.test/pricing/') returning id",
      [ws, company],
    );
    expect(first).toHaveLength(1);
    expect(again).toHaveLength(0);
    const n = await one<{ n: number }>("select count(*)::int as n from public.company_signals where company_id = $1 and kind = 'website_change'", [company]);
    expect(n.n).toBe(1);
  });

  it("appends status changes to the history and drops dismissed signals from the intent score", async () => {
    const s = await one<{ id: string }>(
      "insert into public.company_signals (workspace_id, company_id, kind, title, strength, event_at, dedupe_key) values ($1, $2, 'leadership', 'New managing director', 0.85, now(), 'md-1') returning id",
      [ws, company],
    );
    const before = await one<{ intent_score: number }>("select intent_score from public.companies where id = $1", [company]);
    await asUser(member, "select public.set_signal_status($1, 'dismissed', 'Wrong company')", [s.id]);
    const hist = await svc<{ field: string; old_value: string; new_value: string; note: string; changed_by: string }>(
      "select field, old_value, new_value, note, changed_by from public.company_signal_history where signal_id = $1 order by id",
      [s.id],
    );
    expect(hist.map((h) => h.field)).toEqual(["recorded", "status"]);
    expect(hist[1]).toMatchObject({ old_value: "active", new_value: "dismissed", note: "Wrong company", changed_by: member });
    await expect(svc("update public.company_signal_history set note = 'x' where signal_id = $1", [s.id])).rejects.toThrow(/History can't be changed/);
    const after = await one<{ intent_score: number }>("select intent_score from public.companies where id = $1", [company]);
    expect(after.intent_score).toBeLessThanOrEqual(before.intent_score);
  });

  it("decays intent with the default profile (100/85/65/40/20/5)", async () => {
    const r = await one<Record<string, number>>(
      `select public.intent_recency(now() - interval '3 days', now()) as d3, public.intent_recency(now() - interval '20 days', now()) as d20,
        public.intent_recency(now() - interval '45 days', now()) as d45, public.intent_recency(now() - interval '75 days', now()) as d75,
        public.intent_recency(now() - interval '120 days', now()) as d120, public.intent_recency(now() - interval '400 days', now()) as d400`,
    );
    expect([r.d3, r.d20, r.d45, r.d75, r.d120, r.d400]).toEqual([1, 0.85, 0.65, 0.4, 0.2, 0.05]);
  });
});

describe("topics", () => {
  it("seeds a multi-industry starter set with a hierarchy", async () => {
    const industries = await svc<{ slug: string }>("select slug from public.intent_topics where workspace_id is null and kind = 'industry' order by slug");
    expect(industries.map((i) => i.slug)).toEqual(
      expect.arrayContaining(["manufacturing", "retail", "professional-services", "healthcare", "finance", "logistics", "construction", "hospitality", "technology-industry", "education"]),
    );
    const kids = await one<{ n: number }>("select count(*)::int as n from public.intent_topics c join public.intent_topics p on p.id = c.parent_id where p.slug = 'healthcare' and p.workspace_id is null");
    expect(kids.n).toBeGreaterThanOrEqual(3);
  });

  it("lets the team add its own topics under a built-in parent, readable only in its workspace", async () => {
    const parent = (await one<{ id: string }>("select id from public.intent_topics where slug = 'technology' and workspace_id is null")).id;
    const [{ id }] = await asUser<{ id: string }>(member, "select public.save_intent_topic($1, null, $2, 'competitor', 'Fixture Rival CRM', null, array['Fixture Rival']) as id", [ws, parent]);
    expect(id).toBeTruthy();
    const other = await createUser(db, "fixture-outsider@example.test");
    const seen = await asUser(other, "select id from public.intent_topics where id = $1", [id]);
    expect(seen).toHaveLength(0);
  });
});

describe("weights and roles", () => {
  it("only the Owner and Admins change scoring weights", async () => {
    await expect(asUser(member, "select public.save_intelligence_settings($1, '{\"fit\":40,\"intent\":30,\"signal\":20,\"timing\":10}', '{}', '{}', true)", [ws])).rejects.toThrow(/Owner and Admins/);
    // Nor through the older signal settings: weights are guarded on the table itself.
    await expect(asUser(member, "select public.save_intent_settings($1, '{\"funding\":0.5}', '{}', '{}', true)", [ws])).rejects.toThrow(/Owner and Admins/);
    const saved = (await asUser<{ r: Record<string, unknown> }>(admin, "select public.save_intelligence_settings($1, '{\"fit\":40,\"intent\":30,\"signal\":20,\"timing\":10}', '{\"default\":[100,80,60,40,20,0]}', '{\"very_high\":85,\"high\":65}', true) as r", [ws]))[0]!.r;
    expect(saved.score_weights).toEqual({ fit: 40, intent: 30, signal: 20, timing: 10 });
    // Members still save keywords when they leave weights alone.
    await asUser(member, "select public.save_intent_settings($1, '{}', '{}', array['payroll'], true)", [ws]);
    await expect(asUser(owner, "select public.save_intelligence_settings($1, '{\"fit\":50,\"intent\":30,\"signal\":20,\"timing\":10}', '{}', '{}', true)", [ws])).rejects.toThrow(/add up to 100/);
    await expect(asUser(owner, "select public.save_intelligence_settings($1, '{}', '{\"default\":[100,80,90,40,20,0]}', '{}', true)", [ws])).rejects.toThrow(/never rise/);
  });
});

describe("the database and the app agree", () => {
  it("on each kind's category and each source's verification", async () => {
    for (const k of [...SIGNAL_KINDS, "a_kind_added_later"]) {
      expect((await one<{ c: string }>("select public.signal_category($1) c", [k])).c).toBe(categoryOf(k));
    }
    const cases: [string | null, string, Record<string, unknown>, string | null][] = [
      ["sec_form_d", "funding", {}, null],
      ["gdelt", "news", {}, null],
      ["gdelt", "news", { ambiguous: true }, null],
      ["serper_news", "expansion", { classified_by: "ai" }, null],
      ["usaspending", "budget", {}, "Probable match: Fixture Corp"],
      [null, "hiring", {}, null],
      [null, "news", {}, null],
      ["a_new_source", "news", {}, null],
      ["dataforseo", "advertising", { estimated: true }, null],
      ["outreach", "engagement", {}, null],
      ["find_a_tender", "tender", {}, null],
      ["sec_edgar", "financials", {}, null],
      ["team_page", "leadership", {}, null],
      ["serper_reddit", "mention", {}, null],
      ["serper_linkedin", "hiring", {}, null],
      ["website", "compliance", {}, null],
    ];
    for (const [source, kind, detail, reason] of cases) {
      const db = (await one<{ v: string }>("select public.signal_verification($1, $2, $3::jsonb, $4) v", [source, kind, JSON.stringify(detail), reason])).v;
      expect([source, kind, db]).toEqual([source, kind, verificationOf(source, kind, detail, reason)]);
    }
  });
});
