// The Mac side of website intent: the relay client (team token, addresses,
// errors) against the relay's real queue code, and Admin › Websites'
// endpoints (Owner and Admins only; only the pulling Mac pulls), in the Node
// engine and in the experimental window runtime (CLIMBOS_RUNTIME=window).
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { SiteQueueCore, type SqlLike } from "../apps/relay/src/site";
import { newTeam, relayToken } from "../apps/mac/src/engine/sync/team-core";
import { parseCrontab } from "../apps/mac/src/engine/jobs-core";
import { siteIntent } from "../apps/mac/src/engine/site/index";
import { HttpSiteRelay } from "../apps/mac/src/engine/site/relay";
import { windowLocalApi } from "../apps/mac/src/engine/site/window-api";
import { IS_TEAM_ADMIN_SQL } from "../apps/mac/src/engine/team-roles";

const team = newTeam("abcdef0123456789", "k".repeat(44), "u".repeat(32));
const sqlite = (): SqlLike => {
  const d = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...b: unknown[]) {
      const st = d.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(b as never[])) as never[]) : (st.run(...(b as never[])), [] as never[]);
      return { toArray: () => rows };
    },
  };
};
const queues = new Map<string, SiteQueueCore>();
const calls: { url: string; auth: string | null }[] = [];
/** sync.climbos.app in memory: the Worker's routing for the owner endpoints, over the real queue. */
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const auth = new Headers(init?.headers).get("authorization");
  calls.push({ url, auth });
  const m = /\/v1\/sites\/(cs_[a-f0-9]{32})\/(register|pull|ack|status|remove)$/.exec(url)!;
  if (!queues.has(m[1]!)) queues.set(m[1]!, new SiteQueueCore(sqlite()));
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(auth!.replace(/^Bearer /, "")))).toString("hex");
  return queues.get(m[1]!)!.manage(m[2] as never, hash, String(init?.body ?? ""));
}) as typeof fetch;

let db: PGlite;
let ws: string;
let owner: string;
let member: string;
let siteId: string;
let siteKey: string;
const workerDb = () => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const quiet = createLog({ level: "error", write: () => {} });

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "fixture-owner@example.test");
  member = await createUser(db, "fixture-member@example.test");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Mac Sites', 'fixture-mac-sites') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
  siteId = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.save_workspace_site($1, null, 'Fixture', '{fixture-mac.test}', 'external', true, '[]', true, 90) as id", [ws])).rows[0]!.id);
  siteKey = (await db.query<{ site_key: string }>("select site_key from public.workspace_sites where id = $1", [siteId])).rows[0]!.site_key;
});

describe("relay client", () => {
  it("registers with the team's relay token and reads the status", async () => {
    const relay = new HttpSiteRelay(() => team, () => "https://relay.example/", fakeFetch);
    await relay.register(siteKey, { domains: ["fixture-mac.test"], consent: "external", strict: true, bannerText: null, policyUrl: null });
    expect(calls.at(-1)).toEqual({ url: `https://relay.example/v1/sites/${siteKey}/register`, auth: `Bearer ${await relayToken(team)}` });
    expect(await relay.status(siteKey)).toMatchObject({ registered: true, queued: 0 });
    // Another team can't take the site over; removing an unknown site is fine.
    const other = new HttpSiteRelay(() => newTeam("0123456789abcdef", "z".repeat(44), "u".repeat(32)), () => "https://relay.example", fakeFetch);
    await expect(other.register(siteKey, { domains: ["evil.test"], consent: "banner", strict: true, bannerText: null, policyUrl: null })).rejects.toThrow(/Another team/);
    await expect(other.remove(`cs_${"9".repeat(32)}`)).resolves.toBeUndefined();
    await expect(new HttpSiteRelay(() => null, () => "https://relay.example", fakeFetch).status(siteKey)).rejects.toThrow(/isn't in a team/);
  });
});

describe("Admin › Websites endpoints", () => {
  const make = (pulls: boolean) => siteIntent({ db: workerDb(), relay: new HttpSiteRelay(() => team, () => "https://relay.example", fakeFetch), log: quiet, pulls: () => pulls, relayUrl: () => "https://relay.example" });
  const yes = async () => true;
  const no = async () => false;

  it("are for the Owner and Admins, about a known site", async () => {
    const s = make(true);
    expect(await s.api("POST", "/__climbos/sites/status", { siteId }, no)).toMatchObject({ status: 403 });
    expect(await s.api("POST", "/__climbos/sites/status", { siteId: "x" }, yes)).toMatchObject({ status: 400 });
    expect(await s.api("POST", "/__climbos/sites/status", { siteId: "00000000-0000-0000-0000-000000000000" }, yes)).toMatchObject({ status: 404 });
    expect(await s.api("POST", "/__climbos/other", {}, yes)).toBeNull();
  });

  it("check: a Mac that doesn't pull only registers; the pulling Mac pulls and acks", async () => {
    const queue = queues.get(siteKey)!;
    const collect = () => expect(queue.collect("https://fixture-mac.test", JSON.stringify({ a: "abcdefghij0123456789", e: [{ t: "pv", p: "/pricing" }] }), "US").status).toBe(204);
    collect();
    expect(await make(false).api("POST", "/__climbos/sites/check", { siteId }, yes)).toEqual({ status: 200, body: { pulled: 0, pulls: false, errors: [] } });
    expect((await new HttpSiteRelay(() => team, () => "https://relay.example", fakeFetch).status(siteKey)).queued).toBe(1);
    const r = await make(true).api("POST", "/__climbos/sites/check", { siteId }, yes);
    expect(r).toEqual({ status: 200, body: { pulled: 1, pulls: true, errors: [] } });
    const st = (await make(true).api("POST", "/__climbos/sites/status", { siteId }, yes))!.body as { relay: { queued: number; lastEventAt: number }; pulledAt: string };
    expect(st.relay.queued).toBe(0);
    expect(st.relay.lastEventAt).toBeGreaterThan(0);
    expect(st.pulledAt).not.toBeNull();
    expect((await db.query("select views from public.site_page_views where site_id = $1", [siteId])).rows).toEqual([{ views: 1 }]);
  });

  it("status registers a new or changed site straight away and gives the relay's address for the snippet", async () => {
    await as(db, { userId: owner }, (tx) => tx.query("select public.save_workspace_site($1, $2, 'Fixture', '{fixture-mac.test}', 'banner', false, '[]', true, 90)", [ws, siteId]));
    const r = (await make(false).api("POST", "/__climbos/sites/status", { siteId }, yes))!.body as { base: string; synced: string | null; error: string | null };
    expect(r.base).toBe("https://relay.example");
    expect(r.synced).not.toBeNull();
    expect(r.error).toBeNull();
    expect(queues.get(siteKey)!.config()).toMatchObject({ consent: "banner", strict: false });
  });

  it("cron tasks are listed with their schedule", () => {
    const s = make(true);
    expect(Object.keys(s.tasks).sort()).toEqual(["site_events_pull", "site_prune"]);
    expect(parseCrontab(s.crontab).map((l) => l.task)).toEqual(["site_events_pull", "site_prune"]);
    void member;
  });
});

describe("Admin › Websites in the window runtime", () => {
  it("the engine answers /__climbos/sites/ with the window's sending lease and the caller's role; the rest goes to the window", async () => {
    let sendingHere = false;
    const forwarded: string[] = [];
    const refreshed: number[] = [];
    const sites = siteIntent({ db: workerDb(), relay: new HttpSiteRelay(() => team, () => "https://relay.example", fakeFetch), log: quiet, pulls: () => sendingHere, relayUrl: () => "https://relay.example" });
    let ready = false;
    const api = windowLocalApi({
      sites: () => (ready ? sites : null),
      // As window-main.ts: the team role checked as the caller.
      isAdmin: async (caller) => (await as(db, { userId: caller.claims.sub }, (tx) => tx.query<{ ok: boolean }>(IS_TEAM_ADMIN_SQL))).rows[0]?.ok === true,
      refresh: async () => {
        refreshed.push(1);
        sendingHere = true; // the window says this Mac now holds the sending lease
      },
      forward: async (_m, path) => (forwarded.push(path), { status: 200, body: { from: "window" } }),
    });
    const caller = (uid: string) => ({ role: "authenticated", claims: { sub: uid } });
    expect(await api("GET", "/__climbos/sync", null, caller(owner))).toEqual({ status: 200, body: { from: "window" } });
    expect(forwarded).toEqual(["/__climbos/sync"]);
    // Before background jobs have started, and without a session.
    expect(await api("POST", "/__climbos/sites/status", { siteId }, caller(owner))).toMatchObject({ status: 503 });
    ready = true;
    expect(await api("POST", "/__climbos/sites/status", { siteId }, { role: "anon", claims: {} })).toMatchObject({ status: 401 });
    expect(await api("POST", "/__climbos/sites/status", { siteId }, caller(member))).toMatchObject({ status: 403 });
    const st = await api("POST", "/__climbos/sites/status", { siteId }, caller(owner));
    expect(st).toMatchObject({ status: 200, body: { base: "https://relay.example", pulls: true } });
    // Check now pulls here once the window reports the lease.
    queues.get(siteKey)!.collect("https://fixture-mac.test", JSON.stringify({ a: "abcdefghij0123456789", e: [{ t: "pv", p: "/pricing" }] }), "US");
    expect(await api("POST", "/__climbos/sites/check", { siteId }, caller(owner))).toEqual({ status: 200, body: { pulled: 1, pulls: true, errors: [] } });
    expect(refreshed.length).toBeGreaterThanOrEqual(2);
    expect(await api("POST", "/__climbos/sites/nope", { siteId }, caller(owner))).toMatchObject({ status: 404 });
    expect(forwarded).toEqual(["/__climbos/sync"]);
  });
});
