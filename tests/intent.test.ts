// Buying intent in the database (supabase/migrations/20261201000000_intent_signals.sql):
// the extended signal kinds and columns, de-duplication, who reads and
// writes intent, the SQL scorer matching packages/leads/src/intent/score.ts,
// settings, and the daily pass.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { DEFAULT_STRENGTH, SIGNAL_KINDS, scoreIntent, priorityScore, type IntentSignal, type SignalKind } from "../packages/leads/src/intent";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0]!.id);
const rows = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const addCompany = async (workspace: string, name: string, fit: number | null = null) =>
  (await svc<{ id: string }>("insert into public.companies (workspace_id, name, fit_score) values ($1, $2, $3) returning id", [workspace, name, fit]))[0]!.id;
const addSignal = async (workspace: string, company: string | null, s: { kind: SignalKind; strength?: number | null; at: string; reason: string; key?: string; contact?: string }) =>
  (
    await svc<{ id: string; detected_at: string }>(
      `insert into public.company_signals (workspace_id, company_id, contact_id, kind, title, strength, event_at, reason, dedupe_key, source)
       values ($1, $2, $3, $4, $5, $6, $7, $5, $8, 'test') returning id, detected_at`,
      [workspace, company, s.contact ?? null, s.kind, s.reason, s.strength ?? null, s.at, s.key ?? null],
    )
  )[0]!;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await newWorkspace(owner, "acme");
  // The owner is the team's Owner; the rival an Admin on the same team, the viewer a Member, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = await newWorkspace(rival, "rival");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("signal kinds and columns", () => {
  it("keeps the old kinds and adds the new ones, exactly the app's list", async () => {
    const def = (await svc<{ d: string }>("select pg_get_constraintdef(oid) d from pg_constraint where conname = 'company_signals_kind_check'"))[0]!.d;
    const kinds = (def.match(/'\{([a-z_,]*)\}'/)?.[1] ?? "").split(",").sort();
    expect(kinds).toEqual([...SIGNAL_KINDS].sort());
  });

  it("has the app's default strengths", async () => {
    for (const k of SIGNAL_KINDS) expect((await svc<{ s: number }>("select public.intent_default_strength($1) s", [k]))[0]!.s).toBeCloseTo(DEFAULT_STRENGTH[k], 6);
  });

  it("records an event once per company, and needs a company or a person", async () => {
    const c = await addCompany(ws, "Dedupe Co");
    await addSignal(ws, c, { kind: "funding", at: daysAgo(3), reason: "Raised $5M", key: "form_d:0001" });
    await expect(addSignal(ws, c, { kind: "funding", at: daysAgo(3), reason: "Raised $5M", key: "form_d:0001" })).rejects.toThrow(/duplicate key/);
    const other = await addCompany(ws, "Other Co");
    await addSignal(ws, other, { kind: "funding", at: daysAgo(3), reason: "Raised $5M", key: "form_d:0001" });
    await expect(svc("insert into public.company_signals (workspace_id, kind, title) values ($1, 'news', 'x')", [ws])).rejects.toThrow(/company_signals_subject/);
    await expect(svc("insert into public.company_signals (workspace_id, company_id, kind, title, source_url) values ($1, $2, 'news', 'x', 'javascript:alert(1)')", [ws, c])).rejects.toThrow(/check constraint/);
    await expect(svc("insert into public.company_signals (workspace_id, company_id, kind, title, strength) values ($1, $2, 'news', 'x', 1.5)", [ws, c])).rejects.toThrow(/check constraint/);
  });
});

describe("the intent score", () => {
  it("is written by the database on every signal change, and matches the TypeScript scorer", async () => {
    const c = await addCompany(ws, "Score Co", 80);
    const inputs = [
      { kind: "funding" as const, strength: 0.95, at: daysAgo(12), reason: "Raised $5M" },
      { kind: "hiring" as const, strength: null, at: daysAgo(3), reason: "Hiring 3 sales roles" },
      { kind: "engagement" as const, strength: 0.7, at: daysAgo(1), reason: "Opened your pricing page" },
      { kind: "engagement" as const, strength: 0.7, at: daysAgo(2), reason: "Opened your pricing page" },
      { kind: "news" as const, strength: 0.45, at: daysAgo(200), reason: "In the news" },
    ];
    const made: IntentSignal[] = [];
    for (const s of inputs) {
      const r = await addSignal(ws, c, s);
      made.push({ id: r.id, kind: s.kind, strength: s.strength, eventAt: s.at, detectedAt: r.detected_at, reason: s.reason, title: s.reason });
    }
    const expected = scoreIntent(made, { now: new Date() });
    const [row] = await svc<{ intent_signal: number; intent_score: number; intent_priority: number; intent_reasons: { text: string; count: number; signal_id: string }[]; intent_kinds: string[] }>(
      "select intent_signal, intent_score, intent_priority, intent_reasons, intent_kinds from public.companies where id = $1",
      [c],
    );
    expect(row!.intent_signal).toBeCloseTo(expected.signalScore, 3);
    expect(row!.intent_score).toBe(expected.score);
    expect(row!.intent_priority).toBe(priorityScore(expected.signalScore, 80));
    expect(row!.intent_reasons.map((r) => [r.text, r.count, r.signal_id])).toEqual(expected.reasons.map((r) => [r.text, r.count, r.signal_id]));
    expect(row!.intent_kinds).toEqual(["engagement", "funding", "hiring", "news"]);

    // Removing the signals clears the score (no evidence is not zero).
    await svc("delete from public.company_signals where company_id = $1", [c]);
    const [after] = await svc<{ intent_score: number | null; intent_priority: number }>("select intent_score, intent_priority from public.companies where id = $1", [c]);
    expect(after).toEqual({ intent_score: null, intent_priority: priorityScore(null, 80) });
  });

  it("scores a person on their own engagement, and their company too", async () => {
    const c = await addCompany(ws, "People Co");
    const person = (await svc<{ id: string }>("insert into public.contacts (workspace_id, company_id, full_name, email) values ($1, $2, 'Ann', 'ann@people.test') returning id", [ws, c]))[0]!.id;
    const loner = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Lone', 'lone@x.test') returning id", [ws]))[0]!.id;
    await addSignal(ws, c, { kind: "engagement", strength: 0.9, at: daysAgo(1), reason: "Replied to your email", key: "reply:1", contact: person });
    await addSignal(ws, null, { kind: "engagement", strength: 0.45, at: daysAgo(40), reason: "Clicked your link", key: "click:1", contact: loner });
    const people = await svc<{ id: string; intent_score: number }>("select id, intent_score from public.contacts where id = any($1) order by full_name", [[person, loner]]);
    expect(people).toEqual([
      { id: person, intent_score: 90 },
      // 0.45 x 0.65 (31-60 days in the default decay profile).
      { id: loner, intent_score: 29 },
    ]);
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(90);
  });

  it("members read intent but can't write it", async () => {
    const c = await addCompany(ws, "Guarded Co");
    await addSignal(ws, c, { kind: "funding", at: daysAgo(1), reason: "Raised $1M" });
    await rows(owner, "update public.companies set intent_score = 1, intent_reasons = '[]', intent_need = '{\"offering\":\"x\"}', name = 'Guarded Co 2' where id = $1", [c]);
    const [row] = await rows<{ name: string; intent_score: number; intent_need: unknown }>(viewer, "select name, intent_score, intent_need from public.companies where id = $1", [c]);
    expect(row).toEqual({ name: "Guarded Co 2", intent_score: 95, intent_need: null });
    const inserted = (await rows<{ intent_score: number | null }>(owner, "insert into public.companies (workspace_id, name, intent_score) values ($1, 'Forged', 99) returning intent_score", [ws]))[0]!;
    expect(inserted.intent_score).toBeNull();
    await expect(rows(owner, "update public.contacts set intent_score = 5")).rejects.toThrow(/permission denied/);
    expect(await rows(outsider, "select * from public.company_intent_history")).toEqual([]);
  });
});

describe("settings", () => {
  it("the team saves weights, watched kinds and keywords; the scores follow", async () => {
    const c = await addCompany(ws, "Weighted Co");
    await addSignal(ws, c, { kind: "news", strength: null, at: daysAgo(1), reason: "In the news" });
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(45);
    const saved = (
      await rows<{ s: { weights: Record<string, number>; watch: Record<string, boolean>; keywords: string[] } }>(owner, "select public.save_intent_settings($1, $2::jsonb, $3::jsonb, $4, true) s", [
        ws,
        JSON.stringify({ news: 0.9 }),
        JSON.stringify({ funding: false, hiring: true }),
        ["  payroll  ", "payroll", "x", "HR software"],
      ])
    )[0]!.s;
    expect(saved).toMatchObject({ weights: { news: 0.9 }, watch: { funding: false }, keywords: ["HR software", "payroll"] });
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(90);
    await expect(rows(outsider, "select public.save_intent_settings($1, '{}', '{}', '{}', true)", [ws])).rejects.toThrow(/Only owners and editors/);
    await expect(rows(owner, "select public.save_intent_settings($1, '{\"gossip\":1}', '{}', '{}', true)", [ws])).rejects.toThrow(/Unknown signal weight/);
    expect(await rows(viewer, "select keywords from public.intent_settings")).toEqual([{ keywords: ["HR software", "payroll"] }]);
    expect(await rows(outsider, "select * from public.intent_settings")).toEqual([]);
    // Learned weights apply when there's no manual one.
    await svc("update public.intent_settings set weights = '{}', learned = '{\"weights\":{\"news\":0.225}}' where workspace_id = $1", [ws]);
    await svc("select public.intent_recompute($1, null, null)", [ws]);
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(23);
    await svc("delete from public.intent_settings where workspace_id = $1", [ws]);
  });
});

describe("the daily pass", () => {
  it("rescores for decay and keeps today's history", async () => {
    const c = await addCompany(rivalWs, "Decay Co");
    const s = await addSignal(rivalWs, c, { kind: "funding", at: daysAgo(6), reason: "Raised $2M" });
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(95);
    // A week later (the event moves back in time), the daily pass decays it.
    await db.exec("alter table public.company_signals disable trigger company_signals_rescore");
    await db.query("update public.company_signals set event_at = $2 where id = $1", [s.id, daysAgo(9)]);
    await db.exec("alter table public.company_signals enable trigger company_signals_rescore");
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(95);
    expect((await svc<{ workspace_id: string }>("select * from public.intent_workspaces()")).map((r) => r.workspace_id)).toContain(rivalWs);
    await svc("select public.intent_daily($1)", [rivalWs]);
    expect((await svc<{ intent_score: number }>("select intent_score from public.companies where id = $1", [c]))[0]!.intent_score).toBe(81);
    expect(await rows<{ score: number }>(rival, "select score from public.company_intent_history where company_id = $1", [c])).toEqual([{ score: 81 }]);
  });
});
