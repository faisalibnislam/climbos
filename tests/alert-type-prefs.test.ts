// Per-person alert type filters (migration 20261204101000_alert_type_prefs.sql): each person turns alert
// types off per channel, within the workspace's types. The bell, the daily digest and the Mac notifier's
// query respect them; nothing off (the default) keeps today's behaviour. Every company and person is a fixture.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { makeAlertDigest } from "../apps/worker/src/tasks/alerts";
import { notifyNewAlerts } from "../apps/mac/src/engine/alert-notifier";
import { alertTypesOffOf } from "../apps/web/src/lib/user-settings";

let db: PGlite;
let owner: string;
let member: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) => as(db, { userId: uid }, async (tx) => (await tx.query<T>(sql, params)).rows);
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const ctx = { log: createLog({ level: "error", write: () => {} }), attempts: 1, maxAttempts: 1 };
const setType = (uid: string, channel: string, type: string, on: boolean) => asUser<{ p: Record<string, string[]> }>(uid, "select public.set_my_alert_type($1, $2, $3) as p", [channel, type, on]).then((r) => r[0]!.p);
let n = 0;
const record = async (type: string, level = "high") => {
  n += 1;
  return (await svc<{ n: number }>("select public.record_intel_alerts($1, $2::jsonb) as n", [ws, JSON.stringify([{ type, event_key: `fixture:${type}:${n}`, strength: 0.9, level, title: `Fixture ${type} ${n}`, body: "Fixture", page: "leads/signals" }])]))[0]!.n;
};
const bell = async (uid: string, type: string) => (await svc<{ n: number }>("select count(*)::int as n from public.notifications where user_id = $1 and kind = $2", [uid, `alert.${type}`]))[0]!.n;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test", "Olive Owner");
  member = await createUser(db, "fixture-member@example.test", "Max Member");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Co', 'fixture-co') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  await svc("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing", [ws, member]);
}, 120_000);

describe("alert type filters", () => {
  it("default: every type on every channel; a person turns one off and back on, per channel", async () => {
    expect((await svc<{ on: boolean }>("select public.alert_type_on($1, 'digest', 'funding') as on", [owner]))[0]!.on).toBe(true);
    expect(await setType(member, "in_app", "job_post", false)).toEqual({ in_app: ["job_post"] });
    expect(await setType(member, "in_app", "funding", false)).toEqual({ in_app: ["funding", "job_post"] });
    expect(await setType(member, "in_app", "funding", false)).toEqual({ in_app: ["funding", "job_post"] });
    expect(await setType(member, "mac", "tender", false)).toEqual({ in_app: ["funding", "job_post"], mac: ["tender"] });
    expect(await setType(member, "in_app", "funding", true)).toEqual({ in_app: ["job_post"], mac: ["tender"] });
    expect(alertTypesOffOf((await asUser<{ t: unknown }>(member, "select alert_types_off as t from public.user_settings where user_id = $1", [member]))[0]!.t)).toEqual({ in_app: ["job_post"], mac: ["tender"], digest: [] });
    await expect(setType(member, "sms", "funding", false)).rejects.toThrow(/Unknown alert channel/);
    await expect(setType(member, "in_app", "nonsense", false)).rejects.toThrow(/Unknown alert type/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.set_my_alert_type('in_app', 'funding', false)"))).rejects.toThrow();
  });

  it("the bell skips a type a person turned off in the app; others still get it", async () => {
    expect(await record("job_post")).toBe(1);
    expect(await bell(owner, "job_post")).toBe(1);
    expect(await bell(member, "job_post")).toBe(0);
    await record("funding");
    expect(await bell(member, "funding")).toBe(1);
  });

  it("the digest carries only the types a person keeps in it, and is skipped when that leaves nothing", async () => {
    const hour = (await svc<{ h: number }>("select extract(hour from now() at time zone 'UTC')::int as h"))[0]!.h;
    await asUser(owner, "select public.set_my_alert_prefs($1::jsonb)", [JSON.stringify({ digest_hour: hour, digest: true })]);
    await asUser(member, "select public.set_my_alert_prefs($1::jsonb)", [JSON.stringify({ digest_hour: hour, digest: true })]);
    for (const t of ["job_post", "funding", "tender"]) await setType(member, "digest", t, false);
    const items = async (uid: string) => (await svc<{ type: string }>("select type from public.alert_digest_items($1, now() - interval '1 hour', now())", [uid])).map((r) => r.type).sort();
    expect(await items(owner)).toEqual(["funding", "job_post"]);
    expect(await items(member)).toEqual([]);
    const sent: { to: string[]; text: string }[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => (sent.push(JSON.parse(String(init!.body))), new Response("{}", { status: 200 }))) as typeof globalThis.fetch;
    await makeAlertDigest({ db: workerDb(), apiKey: "re_fixture", from: "climbOS <notifications@climbos.app>", appUrl: "https://climbos.app", fetch })(null, ctx);
    expect(sent.map((s) => s.to[0])).toEqual(["fixture-owner@example.test"]);
    expect(sent[0]!.text).toContain("Fixture job_post");
  });

  it("the Mac notifier's query skips a type a person turned off for the Mac", async () => {
    const shown: string[] = [];
    const shell = { available: true, request: async <T>(_c: string, p?: unknown) => (shown.push((p as { title: string }).title), null as T) };
    await db.exec("create schema if not exists climbos_local; create table if not exists climbos_local.settings (key text primary key, value text)");
    const query = async (text: string, params?: unknown[]) => ({ rows: (await db.query<Record<string, unknown>>(text, params)).rows });
    const deps = { query, shell, userId: () => member };
    await notifyNewAlerts(deps); // first run starts from now
    await record("tender");
    await record("funding");
    await notifyNewAlerts(deps);
    expect(shown).toEqual([expect.stringContaining("Fixture funding")]);
  });
});
