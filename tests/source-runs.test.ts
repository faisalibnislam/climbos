// Admin › Data sources "Run now" (migration 20261204100000_intel_source_run_now.sql): who may run a
// source, the refusals (switched off, no key, a run already going, enrichment-only sources), the job it
// queues (task, queue, filter), the run rows the worker keeps current, and the one list of switches.
// Every workspace, company and key is a fixture.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import { JOBS_SCHEMA } from "../apps/mac/src/engine/jobs-core";
import { SOURCE_RUN_TASKS, trackSourceRun } from "../apps/worker/src/tasks/source-runs";
import { makeIntentWatch, type IntentTarget } from "../apps/worker/src/tasks/intent-watch";
import { INTEL_SETTING } from "../apps/worker/src/intel-sources";
import { DATA_SOURCES, DATA_SOURCE_SETTINGS, RUN_TASK, runBlocked } from "../apps/web/src/lib/data-sources";
import { SOURCE_SETTING } from "../packages/leads/src/company-sources";
import { SITE_METRIC_SETTINGS } from "../packages/seo/src/site-metrics";
import { COMMON_CRAWL_SETTING } from "../packages/leads/src/commoncrawl";

let db: PGlite;
let admin: string;
let member: string;
let ws: string;

const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => as(db, { role: "service_role" }, async (tx) => (await tx.query<T>(sql, params)).rows);
const asUser = async <T = Record<string, unknown>>(uid: string, sql: string, params: unknown[] = []) => as(db, { userId: uid }, async (tx) => (await tx.query<T>(sql, params)).rows);
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));
const ctx = { log: createLog({ level: "error", write: () => {} }), attempts: 1, maxAttempts: 1 };
const runSource = (uid: string, src: string) => asUser<{ r: { id: string; task: string } }>(uid, "select public.admin_run_source($1) as r", [src]).then((x) => x[0]!.r);
// The jobs table belongs to the engine (no API role reads it): read as the database owner.
const jobs = async () =>
  (await db.query<{ task_identifier: string; queue_name: string; payload: Record<string, unknown>; max_attempts: number }>("select task_identifier, queue_name, payload, max_attempts from graphile_worker.local_jobs order by id")).rows;
const finishAll = () => svc("update public.intel_source_runs set status = 'done', finished_at = now() where status in ('queued', 'running')");

beforeAll(async () => {
  db = await freshDatabase();
  await db.exec(JOBS_SCHEMA);
  admin = await createUser(db, "fixture-admin@example.test", "Ada Admin");
  member = await createUser(db, "fixture-member@example.test", "Max Member");
  ws = await as(db, { userId: admin }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Fixture Co', 'fixture-co') as id")).rows[0]!.id);
  await joinTeam(db, member, "member");
}, 120_000);

describe("Run now in the database", () => {
  it("queues the source's task once, on its own queue, and refuses a second run while it is going", async () => {
    await expect(runSource(member, "ted")).rejects.toThrow(/Owner or Admin/);
    const r = await runSource(admin, "ted");
    expect(r.task).toBe("tender_watch");
    const [job] = await jobs();
    expect(job).toMatchObject({ task_identifier: "tender_watch", queue_name: "tenders", max_attempts: 1, payload: { only: "ted", source: "ted", run_id: r.id } });
    // A second press, or another tender source, while it waits or runs.
    await expect(runSource(admin, "ted")).rejects.toThrow(/already going \(waiting to start\)/);
    await expect(runSource(admin, "find_a_tender")).rejects.toThrow(/already going/);
    await svc("update public.intel_source_runs set status = 'running', started_at = now() where id = $1", [r.id]);
    await expect(runSource(admin, "ted")).rejects.toThrow(/already going \(started/);
    const runs = (await asUser<{ r: { source: string; status: string }[] }>(admin, "select public.admin_source_runs() as r"))[0]!.r;
    expect(runs).toEqual([expect.objectContaining({ task: "tender_watch", source: "ted", status: "running" })]);
    await expect(asUser(member, "select public.admin_source_runs()")).rejects.toThrow(/Owner or Admin/);
    await expect(asUser(admin, "select * from public.intel_source_runs")).rejects.toThrow();
    // A run that stopped reporting no longer blocks, and shows as failed.
    await svc("update public.intel_source_runs set updated_at = now() - interval '2 hours' where id = $1", [r.id]);
    const stale = (await asUser<{ r: { status: string; error: string }[] }>(admin, "select public.admin_source_runs() as r"))[0]!.r;
    expect(stale[0]).toMatchObject({ status: "failed", error: "It stopped reporting before it finished." });
    await runSource(admin, "contracts_finder");
    await finishAll();
  });

  it("refuses when the switch is off, the key is missing, or the source only runs inside enrichment", async () => {
    await svc("insert into public.platform_settings (key, value) values ('source_compliance', 'false') on conflict (key) do update set value = excluded.value");
    await expect(runSource(admin, "compliance")).rejects.toThrow(/switched off/);
    await svc("update public.platform_settings set value = 'true' where key = 'source_compliance'");
    await svc("delete from public.platform_secrets where provider = 'sam_gov'");
    await expect(runSource(admin, "sam_gov")).rejects.toThrow(/needs its key/);
    for (const src of ["hunter", "phones", "crux", "common_crawl", "nonsense"]) await expect(runSource(admin, src)).rejects.toThrow(/runs as part of enrichment/);
  });

  it("every source the page offers Run now for maps to the same task in the database", async () => {
    for (const provider of ["dataforseo", "serper", "sam_gov", "sec_user_agent", "companies_house", "abr_guid", "usajobs"]) {
      await svc("insert into public.platform_secrets (provider, label, ciphertext, last4) values ($1, 'Fixture', 'sealed-fixture', 'ture')", [provider]);
    }
    await svc("update public.platform_settings set value = 'true' where key like 'source_%'");
    for (const [src, task] of Object.entries(RUN_TASK)) {
      expect((await runSource(admin, src)).task, src).toBe(task);
      await finishAll();
    }
    // And no source without Run now on the page is accepted.
    for (const s of DATA_SOURCES.filter((x) => !RUN_TASK[x.id])) await expect(runSource(admin, s.id)).rejects.toThrow(/enrichment/);
    expect(new Set(Object.values(RUN_TASK))).toEqual(new Set(SOURCE_RUN_TASKS));
  }, 60_000);
});

describe("runs on the worker", () => {
  it("a Run now job marks its row running, keeps its stage current and records how it ended", async () => {
    const r = await runSource(admin, "dns");
    const stages: string[] = [];
    const task = trackSourceRun(workerDb(), "intent_watch", async (_payload, c) => {
      c.report?.({ stage: "Checking DNS records", detail: "Fixture Co, 1 of 1", percent: 40 });
      await new Promise((ok) => setTimeout(ok, 5));
      const row = (await svc<{ status: string; stage: string }>("select status, stage from public.intel_source_runs where id = $1", [r.id]))[0]!;
      stages.push(`${row.status}:${row.stage}`);
    });
    await task({ run_id: r.id, only: ["dns"] }, ctx);
    expect(stages).toEqual(["running:Checking DNS records"]);
    expect((await svc("select status, stage, detail, percent, finished_at is not null as finished from public.intel_source_runs where id = $1", [r.id]))[0]).toEqual({
      status: "done",
      stage: "Checking DNS records",
      detail: "Fixture Co, 1 of 1",
      percent: 100,
      finished: true,
    });
  });

  it("a scheduled run is recorded too, and a failure is recorded before it is rethrown", async () => {
    await expect(
      trackSourceRun(workerDb(), "mention_watch", async () => {
        throw new Error("Search service refused the fixture key.");
      })({ _cron: { ts: new Date().toISOString() } }, ctx),
    ).rejects.toThrow(/refused/);
    const [row] = await svc<{ source: string | null; status: string; error: string }>("select source, status, error from public.intel_source_runs where task = 'mention_watch' order by created_at desc limit 1");
    expect(row).toEqual({ source: null, status: "failed", error: "Search service refused the fixture key." });
  });

  it("intent_watch runs only the detectors a Run now names", async () => {
    const company = (await svc<{ id: string }>("insert into public.companies (workspace_id, name, domain, website, country) values ($1, 'Fixture Robotics', 'fixture-robotics.example', 'https://fixture-robotics.example', 'US') returning id", [ws]))[0]!.id;
    await svc("insert into public.deals (workspace_id, title, company_id) values ($1, 'Fixture deal', $2)", [ws, company]);
    const asked: string[] = [];
    const detect = Object.fromEntries(["sec", "companies_house", "npi", "news", "dns"].map((d) => [d, async (t: IntentTarget) => (asked.push(`${d}:${t.name}`), { signals: [] })]));
    const reports: string[] = [];
    await makeIntentWatch({ db: workerDb(), detect, gaps: { sec: 0, companies_house: 0, npi: 0, news: 0, dns: 0 }, companiesHouseKey: async () => "k" })({ only: ["dns"] }, { ...ctx, report: (u) => reports.push(u.stage) });
    expect(asked).toEqual(["dns:Fixture Robotics"]);
    expect(reports).toContain("Checking DNS records");
  });
});

describe("one list of source switches", () => {
  it("Data sources holds every switch the worker reads, and Settings lists none of them", () => {
    const read = [...Object.values(SOURCE_SETTING), ...Object.values(INTEL_SETTING), SITE_METRIC_SETTINGS.crux, SITE_METRIC_SETTINGS.commonCrawl, COMMON_CRAWL_SETTING, "source_hunter", "source_dataforseo_estimates"];
    const switches = new Set(DATA_SOURCES.flatMap((s) => (s.switchKey ? [s.switchKey] : [])));
    expect(read.filter((k) => !switches.has(k))).toEqual([]);
    expect([...switches].filter((k) => !DATA_SOURCE_SETTINGS.includes(k))).toEqual([]);
  });

  it("the page refuses the same cases as the database", () => {
    const ted = DATA_SOURCES.find((s) => s.id === "ted")!;
    const sam = DATA_SOURCES.find((s) => s.id === "sam_gov")!;
    const hunter = DATA_SOURCES.find((s) => s.id === "hunter")!;
    expect(runBlocked(ted, { switchOn: false, hasKey: false, running: null })).toMatch(/Switched off/);
    expect(runBlocked(sam, { switchOn: true, hasKey: false, running: null })).toMatch(/Needs its key/);
    expect(runBlocked(hunter, { switchOn: true, hasKey: true, running: null })).toMatch(/enrichment/);
    expect(runBlocked(ted, { switchOn: true, hasKey: false, running: null })).toBeNull();
  });
});
