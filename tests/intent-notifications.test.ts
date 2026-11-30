// Buying-intent notifications (supabase/migrations/20261201004000_intent_notifications.sql):
// the "intent" category, "X just raised money" for watched companies, the
// weekly digest, and Overview's "Hot this week".
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { NOTIFICATION_CATEGORIES } from "../apps/web/src/lib/user-settings";

let db: PGlite;
let owner: string;
let viewer: string;
let rival: string;
let ws: string;
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const rows = async <T = Record<string, unknown>>(userId: string, sql: string, params: unknown[] = []) => as(db, { userId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const company = async (name: string, watched: boolean) => {
  const id = (await svc<{ id: string }>("insert into public.companies (workspace_id, name) values ($1, $2) returning id", [ws, name]))[0]!.id;
  if (watched) await svc("insert into public.deals (workspace_id, title, company_id) values ($1, $2, $3)", [ws, name, id]);
  return id;
};
const signal = (c: string, kind: string, reason: string, key: string, strength = 0.95) =>
  svc("insert into public.company_signals (workspace_id, company_id, kind, title, reason, strength, event_at, dedupe_key) values ($1, $2, $3, $4, $4, $5, now(), $6)", [ws, c, kind, reason, strength, key]);
const mine = (userId: string) => rows<{ kind: string; title: string; body: string; link: string }>(userId, "select kind, title, body, link from public.notifications where kind like 'intent.%' order by created_at, title");

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('acme', 'acme') as id")).rows[0]!.id);
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, viewer]);
});

describe("intent notifications", () => {
  it("has an intent category, on by default, matching the app's list", async () => {
    const defaults = (await svc<{ d: Record<string, { email: boolean; push: boolean }> }>("select public.notification_defaults() as d"))[0]!.d;
    expect(Object.keys(defaults).sort()).toEqual(NOTIFICATION_CATEGORIES.map((c) => c.id).sort());
    for (const c of NOTIFICATION_CATEGORIES) expect(defaults[c.id]).toEqual(c.defaults);
    expect((await svc<{ c: string }>("select public.notification_category('intent.signal') as c"))[0]!.c).toBe("intent");
    expect((await svc<{ c: string }>("select public.notification_category('weekly.summary') as c"))[0]!.c).toBe("weekly");
  });

  it("tells members when a watched company raises money, once in three days", async () => {
    const watched = await company("Acme Robotics", true);
    const other = await company("Not Watched", false);
    await signal(watched, "funding", "Raised $5M", "f1");
    await signal(watched, "hiring", "Hiring 3 sales roles", "h1", 0.7);
    await signal(other, "funding", "Raised $1M", "f2");
    await signal(watched, "news", "In the news", "n1", 0.45);
    const got = await mine(viewer);
    expect(got).toEqual([{ kind: "intent.signal", title: "Acme Robotics just raised money", body: "Raised $5M", link: `/app/acme/leads/companies/${watched}` }]);
    expect(await mine(owner)).toHaveLength(1);
    expect(await mine(rival)).toEqual([]);
  });

  it("sends the weekly digest once and lists the week's hot companies", async () => {
    const jumped = await company("Jumped Co", false);
    await signal(jumped, "funding", "Raised $9M", "f3");
    await svc("insert into public.company_intent_history (company_id, workspace_id, day, score) values ($1, $2, (now() at time zone 'utc')::date - 8, 20)", [jumped, ws]);
    expect((await svc<{ n: number }>("select public.intent_weekly_digest($1) as n", [ws]))[0]!.n).toBe(3);
    expect((await svc<{ n: number }>("select public.intent_weekly_digest($1) as n", [ws]))[0]!.n).toBe(0);
    const digest = (await mine(viewer)).find((n) => n.kind === "intent.digest")!;
    expect(digest.title).toBe("3 companies became hot this week");
    expect(digest.link).toBe("/app/acme/leads/companies?intent=hot");
    const hot = await rows<{ name: string; score: number; previous: number | null }>(viewer, "select name, score, previous from public.intent_hot_this_week($1, 5)", [ws]);
    expect(hot.map((h) => h.name)).toContain("Jumped Co");
    expect(hot.find((h) => h.name === "Jumped Co")).toEqual({ name: "Jumped Co", score: 95, previous: 20 });
    expect(await rows(rival, "select * from public.intent_hot_this_week($1, 5)", [ws])).toEqual([]);
  });
});
