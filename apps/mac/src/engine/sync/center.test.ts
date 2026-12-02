import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import type { SyncState } from "../protocol";
import { SyncCenter, syncCenterApi, type Caller, type RelayFacts, type SyncCenterDeps } from "./center";
import { applyChanges, installSync } from "./store";
import { noteArrived, resetArrivals } from "./arrivals";
import { emptyDatabase } from "../../../../../tests/db";

const WS = "11111111-1111-1111-1111-111111111111";
const OTHER_WS = "22222222-2222-2222-2222-222222222222";
const ANA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const BEN = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const admin: Caller = { role: "authenticated", claims: { sub: ANA } };
const member: Caller = { role: "authenticated", claims: { sub: BEN } };

async function mac(device = "mac-a") {
  const db = await emptyDatabase();
  await db.exec(`
    create table public.workspaces (id uuid primary key, slug text not null);
    create table public.profiles (id uuid primary key, email text not null, full_name text, last_workspace_id uuid);
    create table public.workspace_members (workspace_id uuid, user_id uuid, created_at timestamptz not null default now(), primary key (workspace_id, user_id));
    create table public.notifications (id uuid primary key default gen_random_uuid(), workspace_id uuid not null, user_id uuid not null, kind text not null, title text not null, body text, link text, read_at timestamptz, created_at timestamptz not null default now());
    create table public.directory_jobs (id uuid primary key default gen_random_uuid(), kind text not null, status text not null, progress jsonb not null default '{}', created_at timestamptz not null default now(), started_at timestamptz);
    create table public.companies (id int primary key, name text not null, workspace_id uuid, updated_by uuid, score int check (score is null or score >= 0));
    create table public.activities (id int primary key, body text not null, workspace_id uuid);
    insert into public.workspaces values ('${WS}', 'acme'), ('${OTHER_WS}', 'other');
    insert into public.profiles values ('${ANA}', 'ana@example.com', 'Ana Ruiz', '${WS}'), ('${BEN}', 'ben@example.com', 'Ben Ode', null);
    insert into public.workspace_members (workspace_id, user_id) values ('${WS}', '${ANA}'), ('${WS}', '${BEN}');
  `);
  await installSync(db, device);
  // Starting rows count as sent (the cloud has them): only later changes wait.
  await db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, 'Ana’s MacBook', true), ('mac-b', 'Ben’s iMac', false)", [device]);
  await db.query("insert into climbos_sync.acks (peer, hlc) select 'cloud', max(hlc) from climbos_sync.changes");
  return db;
}

type Harness = { center: SyncCenter; deps: SyncCenterDeps; clock: { now: number }; cloud: RelayFacts; controller: { state: SyncState }; notified: { title: string; body: string; link: string }[]; retries: { n: number } };

async function harness(db: PGlite, over: Partial<SyncCenterDeps> = {}): Promise<Harness> {
  const clock = { now: Date.UTC(2026, 11, 1, 12) };
  const cloud: RelayFacts = { lastOk: clock.now, lastError: null, lastErrorAt: null, lastStatus: null, lastLatencyMs: 90, transfer: null };
  const controller = { state: { kind: "synced", at: clock.now } as SyncState };
  const notified: Harness["notified"] = [];
  const retries = { n: 0 };
  const deps: SyncCenterDeps = {
    db,
    deviceId: () => "mac-a",
    deviceName: "Ana’s MacBook",
    version: "1.1.03",
    platform: "darwin arm64",
    relayUrl: () => "https://sync.climbos.app",
    controller: () => controller.state,
    cloud: () => cloud,
    nearby: () => [],
    networkOn: () => true,
    isSender: () => true,
    sendingHere: () => true,
    leaseHolder: () => "mac-a",
    retryNow: () => void retries.n++,
    isAdmin: async (c) => c.claims.sub === ANA,
    userId: () => ANA,
    notify: async (n) => void notified.push(n),
    now: () => clock.now,
    ...over,
  };
  const center = new SyncCenter(deps);
  await center.install();
  return { center, deps, clock, cloud, controller, notified, retries };
}

describe("sync center: counts and items", () => {
  it("counts what's waiting to send by type and lists the records", async () => {
    const db = await mac();
    const h = await harness(db);
    expect((await h.center.status(admin)).state).toBe("synced");
    for (let i = 1; i <= 12; i++) await db.query("insert into public.companies (id, name, workspace_id, updated_by) values ($1, $2, $3, $4)", [i, `Company ${i}`, WS, ANA]);
    await db.query("insert into public.activities values (1, 'Called them', $1), (2, 'Sent a quote', $1), (3, 'Met', $1)", [WS]);
    await db.query("insert into public.companies (id, name, workspace_id) values (99, 'Secret Corp', $1)", [OTHER_WS]);
    const s = await h.center.status(admin);
    expect(s.state).toBe("waiting");
    expect(s.send.total).toBe(16);
    expect(s.send.byType).toEqual([
      { type: "public.companies", label: "company changes", count: 13 },
      { type: "public.activities", label: "notes", count: 3 },
    ]);
    const page = await h.center.items(admin, { list: "send", type: "public.companies" });
    expect(page.items).toHaveLength(13);
    expect(page.items[1]).toMatchObject({ label: "Company 12", byPerson: "Ana Ruiz", byMac: "Ana’s MacBook", op: "upsert" });
    expect(page.items[1]!.changedAt).toBeGreaterThan(Date.UTC(2026, 0, 1));
    // Another workspace's record: counted, but not named.
    expect(page.items[0]).toMatchObject({ label: null, byPerson: null });
    expect(page.next).toBeNull();
    // Once the cloud confirms them, nothing waits.
    await db.query("update climbos_sync.acks set hlc = (select max(hlc) from climbos_sync.changes)");
    expect((await h.center.status(admin)).send.total).toBe(0);
  });

  it("pages long lists", async () => {
    const db = await mac();
    const h = await harness(db);
    await db.query("insert into public.companies (id, name, workspace_id) select g, 'Co ' || g, $1 from generate_series(1, 120) g", [WS]);
    const one = await h.center.items(admin, { list: "send", type: "public.companies" });
    expect(one.items).toHaveLength(50);
    const two = await h.center.items(admin, { list: "send", type: "public.companies", cursor: one.next });
    const three = await h.center.items(admin, { list: "send", type: "public.companies", cursor: two.next });
    expect(three.items).toHaveLength(20);
    expect(three.next).toBeNull();
    expect(new Set([...one.items, ...two.items, ...three.items].map((i) => i.label)).size).toBe(120);
  });

  it("lists teammates' changes that couldn't be saved, in plain words, and retries them", async () => {
    const db = await mac();
    const h = await harness(db);
    const hlc = (n: number) => `${String(Date.UTC(2026, 11, 1, 11) + n).padStart(15, "0")}-000000-mac-b`;
    await applyChanges(db, [
      { hlc: hlc(1), origin: "mac-b", tbl: "public.companies", pk: { id: 500 }, op: "upsert", row: { id: 500, name: "Bad Score Ltd", workspace_id: WS, score: -1 } },
      { hlc: hlc(2), origin: "mac-b", tbl: "public.companies", pk: { id: 501 }, op: "upsert", row: { id: 501, name: "Fine Ltd", workspace_id: WS, score: 2 } },
    ]);
    const s = await h.center.status(member);
    expect(s.state).toBe("failed");
    expect(s.failed).toEqual({ total: 1, byType: [{ type: "public.companies", label: "company change", count: 1 }] });
    expect(s.problem).toMatchObject({ key: "failed_items", action: expect.stringMatching(/Retry/) });
    const { items } = await h.center.items(member, { list: "failed", type: "public.companies" });
    expect(items).toEqual([expect.objectContaining({ label: "Bad Score Ltd", byMac: "Ben’s iMac", reason: expect.stringMatching(/doesn't fit this Mac's rules/), technical: expect.stringMatching(/check constraint/) })]);
    // Still failing: kept, with the new error.
    expect(await h.center.retryFailed([{ origin: "mac-b", hlc: hlc(1) }])).toEqual({ saved: 0, cleared: 0, stillFailing: 1 });
    await db.exec("alter table public.companies drop constraint companies_score_check");
    expect(await h.center.retryFailed(null)).toEqual({ saved: 1, cleared: 0, stillFailing: 0 });
    expect((await db.query("select name from public.companies where id = 500")).rows).toEqual([{ name: "Bad Score Ltd" }]);
    expect((await h.center.status(member)).failed.total).toBe(0);
    expect(h.retries.n).toBeGreaterThan(0);
  });

  it("shows running Directory jobs and other downloads with progress", async () => {
    const db = await mac();
    const h = await harness(db, {
      downloads: () => [{ id: "model_e5", kind: "model", label: "Downloading e5-small", done: 50, total: 100, unit: "bytes", startedAt: 0, detail: null, slow: null }],
    });
    await db.query("insert into public.directory_jobs (kind, status, progress, started_at) values ('directory_import', 'running', '{\"percent\": 42, \"detail\": \"Reading rows\"}', now())");
    h.cloud.transfer = { direction: "send", done: 500, total: 2000, startedAt: h.clock.now - 5000, byType: { "public.companies": 500 } };
    h.cloud.lastLatencyMs = 2600;
    const s = await h.center.status(member);
    expect(s.state).toBe("syncing");
    expect(s.transfers).toEqual([
      expect.objectContaining({ kind: "sync_send", done: 500, total: 2000, detail: "Sending 500 company changes", slow: expect.stringMatching(/answering slowly \(2\.6 s/) }),
      expect.objectContaining({ kind: "directory", label: "Directory import", done: 42, total: 100, unit: "percent", detail: "Reading rows" }),
      expect.objectContaining({ kind: "model", done: 50, total: 100 }),
    ]);
  });

  it("names the Directory's AI clean-up and says why its model work waits", async () => {
    const db = await mac();
    const h = await harness(db, {});
    await db.query(
      `insert into public.directory_jobs (kind, status, progress, started_at) values ('directory_ai_clean', 'running', '{"percent": 50, "detail": "e5 on titles", "paused": "You''re using the Mac"}', now())`,
    );
    const s = await h.center.status(member);
    expect(s.transfers).toContainEqual(expect.objectContaining({ kind: "directory", label: "Directory AI clean-up", done: 50, slow: "Paused: You're using the Mac" }));
  });
});

describe("sync center: who sees what", () => {
  it("shows everyone the team's Macs, and only Owners and Admins their diagnostics and pause controls", async () => {
    const db = await mac();
    const h = await harness(db, { nearby: () => ["mac-b"] });
    await db.query("update climbos_team.devices set sync_report = $1::jsonb, app_version = '1.1.02' where device_id = 'mac-b'", [JSON.stringify({ state: "waiting", waitingToSend: 4, failed: 0, relayOk: true, latencyMs: 70, lastError: null, at: 1 })]);
    const asMember = await h.center.status(member);
    expect(asMember.macs.map((m) => [m.name, m.nearby, m.via])).toEqual([
      ["Ana’s MacBook", false, "this_mac"],
      ["Ben’s iMac", true, "network"],
    ]);
    expect(asMember.macs.every((m) => !("report" in m))).toBe(true);
    expect(asMember.can).toEqual({ seeDiagnostics: false, pauseOthers: false, pauseSharedWork: false });
    const asAdmin = await h.center.status(admin);
    expect(asAdmin.macs[1]).toMatchObject({ version: "1.1.02", report: { waitingToSend: 4 } });
    expect(asAdmin.can.pauseOthers).toBe(true);
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/pause", { for: "1h", deviceId: "mac-b" }, member)).toMatchObject({ status: 403 });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/pause", { for: "until_resumed", deviceId: "mac-b" }, admin)).toMatchObject({ status: 400 });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/pause", { for: "1h", deviceId: "mac-b" }, admin)).toMatchObject({ status: 200 });
    expect((await h.center.status(member)).macs[1]!.paused).toEqual({ until: h.clock.now + 3600_000, byName: "Ana Ruiz" });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/resume", { deviceId: "mac-b" }, member)).toMatchObject({ status: 403 });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/status", {}, { role: "anon", claims: {} })).toMatchObject({ status: 401 });
    expect(await syncCenterApi(h.center, "GET", "/__climbos/sync", {}, admin)).toBeNull();
  });
});

describe("sync center: pause and auto-resume", () => {
  it("says when teammates' rows (or Directory changes) last arrived, so the window reloads its views (docs/action-results.md)", async () => {
    resetArrivals();
    const db = await mac();
    const h = await harness(db);
    await h.center.round(async () => ({ nearby: 1, applied: 0 }));
    expect((await h.center.snapshot(true)).receive.lastAppliedAt).toBeNull();
    await h.center.round(async () => ({ nearby: 1, applied: 3 }));
    const first = (await h.center.snapshot(true)).receive.lastAppliedAt;
    expect(first).toBeGreaterThan(0);
    // Directory auto-apply folding in a teammate's change rows moves it too.
    noteArrived(2, first! + 5);
    expect((await h.center.snapshot(true)).receive.lastAppliedAt).toBe(first! + 5);
    resetArrivals();
  });

  it("skips rounds while paused and resumes by itself", async () => {
    const db = await mac();
    const h = await harness(db);
    let rounds = 0;
    const round = () => h.center.round(async () => (rounds++, { nearby: 0 }));
    await round();
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/pause", { for: "1h" }, member)).toMatchObject({ status: 200 });
    await round();
    expect(rounds).toBe(1);
    expect((await h.center.status(member))).toMatchObject({ state: "paused", paused: { by: "you", until: h.clock.now + 3600_000 } });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/now", {}, member)).toMatchObject({ status: 409 });
    // Survives a restart.
    const again = await harness(db);
    again.clock.now = h.clock.now;
    expect(again.center.paused()).toBe(true);
    h.clock.now += 3600_000 + 1;
    expect(h.center.paused()).toBe(false);
    await h.center.tick();
    expect((await db.query("select 1 from climbos_local.settings where key = 'sync_paused'")).rows).toEqual([]);
    await round();
    expect(rounds).toBe(2);
  });

  it("holds until resumed when asked, and a Mac paused by an Admin resumes at the set time", async () => {
    const db = await mac();
    const h = await harness(db);
    await h.center.pause(member, "until_resumed", null);
    h.clock.now += 30 * 24 * 3600_000;
    expect(h.center.paused()).toBe(true);
    await h.center.resume(member, null);
    expect(h.center.paused()).toBe(false);
    // An Admin on another Mac paused this one (the devices row arrived by sync).
    await db.query("update climbos_team.devices set paused_until = to_timestamp($1::double precision / 1000), paused_by = 'Ana Ruiz' where device_id = 'mac-a'", [h.clock.now + 600_000]);
    await h.center.round(async () => ({ nearby: 0 }));
    expect(h.center.paused()).toBe(true);
    expect((await h.center.status(member)).paused).toEqual({ until: h.clock.now + 600_000, by: "admin", byName: "Ana Ruiz" });
    // Its person can't overrule an Admin; an Admin can.
    expect(await h.center.resume(member, null)).toMatchObject({ status: 403 });
    expect(await h.center.resume(admin, null)).toMatchObject({ status: 200 });
    expect(h.center.paused()).toBe(false);
  });
});

describe("sync center: the 15-minute alerts", () => {
  it("alerts once through the bell and the Mac, then says resolved", async () => {
    const db = await mac();
    const h = await harness(db);
    const bell = async () => (await db.query<{ kind: string; title: string; link: string }>("select kind, title, link from public.notifications order by created_at, kind")).rows;
    h.cloud.lastError = "fetch failed";
    h.cloud.lastErrorAt = h.clock.now;
    await h.center.tick();
    expect((await h.center.status(member)).state).toBe("offline");
    h.clock.now += 10 * 60_000;
    await h.center.tick();
    expect(await bell()).toEqual([]);
    h.clock.now += 6 * 60_000;
    await h.center.tick();
    await h.center.tick();
    expect(await bell()).toEqual([{ kind: "sync_problem", title: "climbOS can't sync from this Mac", link: "/app/acme#sync" }]);
    expect(h.notified).toEqual([expect.objectContaining({ title: "climbOS can't sync from this Mac", body: expect.stringMatching(/Check this Mac's internet connection/) })]);
    // Still failing an hour later: no repeat.
    h.clock.now += 60 * 60_000;
    await h.center.tick();
    expect(await bell()).toHaveLength(1);
    h.cloud.lastError = null;
    h.cloud.lastOk = h.clock.now;
    await h.center.tick();
    expect((await bell()).map((n) => n.kind)).toEqual(["sync_problem", "sync_resolved"]);
    expect(h.notified[1]!.title).toBe("Resolved: climbOS can't sync from this Mac");
  });

  it("says when a teammate's Mac hasn't been seen for days", async () => {
    const db = await mac();
    const h = await harness(db);
    await db.query("update climbos_team.devices set last_seen_at = to_timestamp($1::double precision / 1000) where device_id = 'mac-b'", [h.clock.now - 4 * 24 * 3600_000]);
    await h.center.tick();
    expect(h.notified).toEqual([expect.objectContaining({ title: "Ben’s iMac hasn't synced for 4 days", body: expect.stringMatching(/Admin › Devices/) })]);
  });

  it("publishes this Mac's heartbeat in its devices row", async () => {
    const db = await mac();
    const h = await harness(db);
    await h.center.tick();
    const row = (await db.query<{ app_version: string; sync_report: { state: string } }>("select app_version, sync_report from climbos_team.devices where device_id = 'mac-a'")).rows[0]!;
    expect(row).toMatchObject({ app_version: "1.1.03", sync_report: { state: "synced" } });
  });
});

describe("sync center: diagnostics", () => {
  it("copies a report with no records, names or keys", async () => {
    const db = await mac();
    const h = await harness(db);
    await db.query("insert into public.companies (id, name, workspace_id) values (1, 'Acme Widgets', $1)", [WS]);
    h.cloud.lastError = "climbOS cloud answered 503 for ana@example.com";
    await h.center.round(async () => {
      throw new Error("push failed: Bearer abcdefghijklmnopqrstuvwxyz123456");
    }).catch(() => undefined);
    const r = await syncCenterApi(h.center, "POST", "/__climbos/sync/diagnostics", {}, member);
    const text = (r!.body as { text: string }).text;
    expect(text).toContain("Mac id: mac-a");
    expect(text).toContain("public.companies=1");
    expect(text).not.toMatch(/Acme|ana@|abcdefghijklmnop|Ana|Ben/);
  });
});

describe("sync center: performance", () => {
  it("answers the status well under 20 ms at 10,000 companies", async () => {
    const db = await mac();
    const h = await harness(db);
    await db.query("insert into public.companies (id, name, workspace_id) select g, 'Company ' || g, $1 from generate_series(1, 10000) g", [WS]);
    // Most sent already; a realistic backlog of 300 waiting.
    await db.query("update climbos_sync.acks set hlc = (select hlc from climbos_sync.changes order by hlc desc offset 300 limit 1)");
    const time = async () => {
      const t0 = performance.now();
      const s = await h.center.status(member);
      return [performance.now() - t0, s.send.total] as const;
    };
    const [first, waiting] = await time();
    expect(waiting).toBe(300);
    const runs: number[] = [];
    for (let i = 0; i < 20; i++) runs.push((await time())[0]);
    runs.sort((a, b) => a - b);
    const median = runs[10]!;
    console.log(`[sync center] status at 10k companies: first ${first.toFixed(1)} ms (recount), median ${median.toFixed(1)} ms, worst ${runs[19]!.toFixed(1)} ms`);
    expect(median).toBeLessThan(20);
    // Nothing acknowledged at all (a new Mac that never reached the cloud): the recount is still quick.
    await db.query("delete from climbos_sync.acks");
    const [cold, all] = await time();
    console.log(`[sync center] status with 10k unsent changes: ${cold.toFixed(1)} ms`);
    expect(all).toBeGreaterThan(10_000);
  });
});

describe("sync center: shared work and cloud backup", () => {
  it("hides both, and the shared-work pause, until the system reports them", async () => {
    const h = await harness(await mac());
    const s = await h.center.status(admin);
    expect(s.backup).toBeNull();
    expect(s.sharedWork).toBeNull();
    expect(s.can.pauseSharedWork).toBe(false);
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/shared-work/pause", { for: "1h" }, admin)).toMatchObject({ status: 409 });
  });

  it("shows them once providers exist, and lets Admins pause another Mac's work", async () => {
    const paused: [string, number | null][] = [];
    const h = await harness(await mac(), {
      backup: async () => ({ lastCopyAt: 1, bytes: 2048, nextRunAt: 3, restore: null, failingSince: null, error: null }),
      sharedWork: async () => ({ thisMac: { doing: "Reading 40 websites", paused: null }, teammates: [], queue: [{ kind: "tech_scan", label: "Website checks", count: 200 }], doneThisWeek: 12, canPause: true }),
      pauseSharedWork: async (id, until) => void paused.push([id, until]),
    });
    const s = await h.center.status(member);
    expect(s.backup).toMatchObject({ bytes: 2048 });
    expect(s.sharedWork?.queue[0]).toMatchObject({ count: 200 });
    expect(s.can.pauseSharedWork).toBe(true);
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/shared-work/pause", { for: "1h", deviceId: "mac-b" }, member)).toMatchObject({ status: 403 });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/shared-work/pause", { for: "1h", deviceId: "mac-b" }, admin)).toMatchObject({ status: 200 });
    expect(await syncCenterApi(h.center, "POST", "/__climbos/sync/shared-work/pause", { for: "resume" }, member)).toMatchObject({ status: 200 });
    expect(paused).toEqual([["mac-b", h.clock.now + 3600_000], ["mac-a", null]]);
  });
});
