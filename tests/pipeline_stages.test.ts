// Pipeline basics (supabase/migrations/20261227200600_pipeline_stages.sql, gap G13): editable stages with a
// probability, a lost reason, and the numbers for Pipeline › Reports.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let member: string;
let ws: string;

type Stage = { key: string; name: string; position: number; probability: number };

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) => as(db, { userId: uid }, async (tx) => (await tx.query<T>(sql, params)).rows);
const stages = async () => svc<Stage>("select key, name, position, probability from public.pipeline_stages where workspace_id = $1 order by position, created_at", [ws]);

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@acme.test");
  member = await createUser(db, "member@acme.test");
  ws = (await asUser<{ id: string }>(owner, "select public.create_workspace('Acme', 'acme') as id"))[0]!.id;
  await joinTeam(db, member, "member");
});

describe("pipeline stages", () => {
  it("start as Lead, Qualified, Booked or quoted, Won and Lost", async () => {
    expect((await stages()).map((s) => [s.key, s.name, s.probability])).toEqual([
      ["lead", "Lead", 10],
      ["qualified", "Qualified", 30],
      ["booked", "Booked or quoted", 60],
      ["won", "Won", 100],
      ["lost", "Lost", 0],
    ]);
  });

  it("can be renamed, reordered, added and deleted by Owners and Admins only", async () => {
    const save = (uid: string, list: unknown[]) => asUser<Stage>(uid, "select key, name, position, probability from public.save_pipeline_stages($1, $2::jsonb)", [ws, JSON.stringify(list)]);
    const list = [
      { key: "lead", name: "New", probability: 5 },
      { key: null, name: "Demo done", probability: 45 },
      { key: "qualified", name: "Qualified", probability: 30 },
      { key: "booked", name: "Quoted", probability: 70 },
      { key: "won", name: "Won", probability: 100 },
      { key: "lost", name: "Lost", probability: 0 },
    ];
    await expect(save(member, list)).rejects.toThrow(/Only Owners and Admins/);
    const saved = await save(owner, list);
    expect(saved.map((s) => s.name)).toEqual(["New", "Demo done", "Qualified", "Quoted", "Won", "Lost"]);
    const demo = saved[1]!.key;
    expect(demo).toMatch(/^s[0-9a-f]{10}$/);
    await expect(save(owner, list.filter((s) => s.key !== "won"))).rejects.toThrow(/Lead, Won and Lost always stay/);
    await expect(save(owner, [...list.slice(0, 2), { key: "qualified", name: "New", probability: 1 }, ...list.slice(3)])).rejects.toThrow(/same name/);

    // A deal can sit in the new stage; deleting the stage moves it.
    const deal = (await asUser<{ id: string }>(owner, "insert into public.deals (workspace_id, title, stage) values ($1, 'Smile', $2) returning id", [ws, demo]))[0]!.id;
    await expect(asUser(owner, "update public.deals set stage = 'nowhere' where id = $1", [deal])).rejects.toThrow(/stage doesn't exist/);
    await expect(asUser(owner, "select public.delete_pipeline_stage($1, 'lead', 'won')", [ws])).rejects.toThrow(/always stay/);
    expect((await asUser<{ n: number }>(owner, "select public.delete_pipeline_stage($1, $2, 'qualified') as n", [ws, demo]))[0]!.n).toBe(1);
    expect((await svc<{ stage: string }>("select stage from public.deals where id = $1", [deal]))[0]!.stage).toBe("qualified");
    expect((await stages()).map((s) => s.key)).not.toContain(demo);
  });

  it("log moves by the stage's name and keep a lost reason only while lost", async () => {
    const deal = (await asUser<{ id: string }>(owner, "insert into public.deals (workspace_id, title, value_cents) values ($1, 'Bright', 50000) returning id", [ws]))[0]!.id;
    await asUser(owner, "update public.deals set stage = 'booked' where id = $1", [deal]);
    await asUser(owner, "update public.deals set stage = 'lost', lost_reason = 'price', lost_note = 'Went cheaper' where id = $1", [deal]);
    expect((await svc("select stage, lost_reason, lost_note, closed_at is not null as closed from public.deals where id = $1", [deal]))[0]).toEqual({ stage: "lost", lost_reason: "price", lost_note: "Went cheaper", closed: true });
    await expect(asUser(owner, "update public.deals set lost_reason = 'weather' where id = $1", [deal])).rejects.toThrow(/check constraint/);
    await asUser(owner, "update public.deals set stage = 'lead' where id = $1", [deal]);
    expect((await svc("select lost_reason, lost_note from public.deals where id = $1", [deal]))[0]).toEqual({ lost_reason: null, lost_note: null });
    const titles = (await svc<{ title: string }>("select title from public.activities where deal_id = $1 and kind = 'deal.stage' order by id", [deal])).map((a) => a.title);
    expect(titles).toEqual(["Moved to Quoted", "Moved to Lost", "Moved to New"]);
  });

  it("report win rate, stage reach, won value, the weighted forecast, campaigns and lost reasons", async () => {
    // A fresh workspace so earlier tests don't count.
    const other = (await asUser<{ id: string }>(owner, "select public.create_workspace('Beta', 'beta') as id"))[0]!.id;
    const add = async (title: string, value: number, extra: Record<string, unknown> = {}) => {
      const cols = ["workspace_id", "title", "value_cents", ...Object.keys(extra)];
      const vals = [other, title, value, ...Object.values(extra)];
      return (await svc<{ id: string }>(`insert into public.deals (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals))[0]!.id;
    };
    const contact = (await svc<{ id: string }>("insert into public.contacts (workspace_id, full_name, email, kind) values ($1, 'Bob', 'bob@smile.test', 'business') returning id", [other]))[0]!.id;
    const batch = (await svc<{ id: string }>("insert into public.outreach_batches (workspace_id, name, steps, engine, settings) values ($1, 'Dentists', '[]', 'v2', '{}') returning id", [other]))[0]!.id;
    await svc("insert into public.outreach_items (workspace_id, batch_id, contact_id, email, created_at) values ($1, $2, $3, 'bob@smile.test', now() - interval '2 days')", [other, batch, contact]);

    const a = await add("A", 100000, { contact_id: contact, source: "outreach" });
    const b = await add("B", 40000);
    const c = await add("C", 20000, { probability: 90 });
    await add("D", 10000);
    await svc("update public.deals set stage = 'qualified' where id = any($1::uuid[])", [[a, b, c]]);
    await svc("update public.deals set stage = 'won' where id = $1", [a]);
    await svc("update public.deals set stage = 'lost', lost_reason = 'timing' where id = $1", [b]);

    const r = (await asUser<{ r: Record<string, unknown> }>(owner, "select public.pipeline_report($1, 90) as r", [other]))[0]!.r as {
      win_rate: { won: number; lost: number };
      created: number;
      stages: { key: string; now: number; reached: number; avg_days: number | null }[];
      won_by_month: { value_cents: number; deals: number }[];
      won_by_source: { source: string; value_cents: number }[];
      by_campaign: { name: string; deals: number; won: number; value_cents: number }[];
      forecast: { deals: number; value_cents: number; weighted_cents: number }[];
      lost_reasons: { reason: string; deals: number }[];
    };
    expect(r.win_rate).toEqual({ won: 1, lost: 1 });
    expect(r.created).toBe(4);
    const st = Object.fromEntries(r.stages.map((s) => [s.key, s]));
    expect([st.lead!.reached, st.qualified!.reached, st.won!.reached, st.lost!.reached]).toEqual([4, 3, 1, 1]);
    expect([st.lead!.now, st.qualified!.now]).toEqual([1, 1]);
    expect(st.lead!.avg_days).toBe(0);
    expect(r.won_by_month.map((m) => [m.deals, Number(m.value_cents)])).toEqual([[1, 100000]]);
    expect(r.won_by_source.map((m) => [m.source, Number(m.value_cents)])).toEqual([["outreach", 100000]]);
    expect(r.by_campaign.map((m) => [m.name, m.deals, m.won, Number(m.value_cents)])).toEqual([["Dentists", 1, 1, 100000]]);
    // Open: C (20,000 at its own 90%) and D (10,000 at Lead's 10%).
    expect(r.forecast.map((f) => [f.deals, Number(f.value_cents), Number(f.weighted_cents)])).toEqual([[2, 30000, 19000]]);
    expect(r.lost_reasons).toEqual([{ reason: "timing", deals: 1 }]);
    await expect(asUser(member, "select public.pipeline_report($1, 90)", [ws])).resolves.toBeTruthy();
  });
});
