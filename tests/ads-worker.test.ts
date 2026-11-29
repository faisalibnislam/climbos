// The ads worker tasks (apps/worker/src/tasks/ads.ts) against in-memory
// Postgres with the real migrations and a fake ad platform. Nothing here
// reaches Meta or Google.
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog } from "../apps/worker/src/log";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makeAdsGuard, makeAdsLaunch, makeAdsSync, unseal, type Platform } from "../apps/worker/src/tasks/ads";
import type { CampaignDay } from "../packages/ads/src/index";
import { createCipheriv, randomBytes } from "node:crypto";

const quiet = createLog({ level: "error", write: () => {} });
const ctx: JobContext = { log: quiet, attempts: 1, maxAttempts: 5 };
const workerDb = (db: PGlite): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

const FAKE_GRAPHILE = `
  create schema graphile_worker;
  create table graphile_worker.calls (identifier text, payload json, job_key text);
  create function graphile_worker.add_job(identifier text, payload json default null, queue_name text default null,
    run_at timestamptz default null, max_attempts int default null, job_key text default null,
    priority int default null, flags text[] default null, job_key_mode text default 'replace')
  returns void language sql as $$ insert into graphile_worker.calls values (identifier, payload, job_key) $$;
`;

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;
let account: string;

const svc = { role: "service_role" as const };
const q1 = async <T>(who: { userId?: string; role?: "service_role" }, sql: string, args: unknown[] = []) =>
  as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0] as T);

const CREATIVES = JSON.stringify([{ headlines: ["Oak tables"], descriptions: ["Solid oak."], primaryTexts: ["Spring sale"], imageUrl: "https://cdn.example.com/a.jpg" }]);

async function approvedCampaign(daily = 2000, cap = 30000) {
  const id = (
    await q1<{ id: string }>(
      { userId: editor },
      `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, audience, creatives, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at)
       values ($1, $2, 'Spring sale', '{"countries": ["GB"]}', $3, 'https://shop.example.com', 'GBP', $4, $5, now(), now() + interval '30 days') returning id`,
      [ws, account, CREATIVES, daily, cap],
    )
  ).id;
  const appr = (await q1<{ id: string }>({ userId: editor }, "select public.request_ad_campaign_launch($1) as id", [id])).id;
  await as(db, { userId: owner }, (tx) => tx.query("select public.decide_approval($1, true)", [appr]));
  return id;
}

const row = (id: string) =>
  q1<{ status: string; platform_campaign_id: string | null; platform_ids: Record<string, unknown>; last_dry_run: any; spent_minor: number; platform_budget_minor: number | null; last_error: string | null }>(
    svc,
    "select status, platform_campaign_id, platform_ids, last_dry_run, spent_minor, platform_budget_minor, last_error from public.ad_campaign_drafts where id = $1",
    [id],
  );

function fakePlatform(days: CampaignDay[] = []) {
  const calls: string[] = [];
  const platform: Platform = {
    async launchPaused(plan) {
      calls.push(`launchPaused:${plan.dailyBudgetMinor}:${plan.lifetimeCapMinor}`);
      return { platformCampaignId: "c-1", ids: { campaignId: "c-1", adSetId: "s-1", adIds: ["a-1"], creativeIds: ["cr-1"] } };
    },
    async enable() {
      calls.push("enable");
    },
    async pause(id) {
      calls.push(`pause:${id}`);
    },
    async setBudget(_ids, minor) {
      calls.push(`setBudget:${minor}`);
    },
    async insights(p) {
      calls.push(`insights:${p.campaignIds ? "managed" : "all"}`);
      return days;
    },
  };
  return { platform, calls };
}

beforeEach(async () => {
  db = await freshDatabase();
  await db.exec(FAKE_GRAPHILE);
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme', 'acme') as id")).rows[0]!.id);
  await as(db, svc, (tx) => tx.query("insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]));
  account = (
    await q1<{ id: string }>(
      { userId: editor },
      `insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency, settings) values ($1, 'meta', '123456789', 'Acme', 'GBP', '{"page_id": "999"}') returning id`,
      [ws],
    )
  ).id;
  await as(db, { userId: owner }, (tx) => tx.query("select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]));
});

describe("ads_launch", () => {
  it("queues itself when the owner approves", async () => {
    const id = await approvedCampaign();
    const calls = await db.query<{ identifier: string; payload: { campaign_id: string } }>("select identifier, payload from graphile_worker.calls");
    expect(calls.rows).toContainEqual(expect.objectContaining({ identifier: "ads_launch", payload: expect.objectContaining({ campaign_id: id }) }));
  });

  it("is a dry run without credentials: records the calls it would make and stays approved", async () => {
    const id = await approvedCampaign();
    await makeAdsLaunch({ db: workerDb(db), env: {} })({ campaign_id: id }, ctx);
    const r = await row(id);
    expect(r.status).toBe("approved");
    expect(r.last_dry_run.note).toMatch(/Dry run: No connected ad account/);
    const urls = r.last_dry_run.calls.map((c: { url: string }) => c.url.split("/").pop());
    expect(urls.slice(0, 4)).toEqual(["campaigns", "adsets", "adcreatives", "ads"]);
    expect(r.last_dry_run.calls[0].body).toMatchObject({ status: "PAUSED", spend_cap: "30000" });
    expect(JSON.stringify(r.last_dry_run)).not.toContain("dry-run\""); // no token-looking values recorded
  });

  it("creates paused, enables, then records live", async () => {
    const id = await approvedCampaign();
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["launchPaused:2000:30000", "enable"]);
    expect(await row(id)).toMatchObject({ status: "live", platform_campaign_id: "c-1", platform_budget_minor: 2000 });
  });

  it("never touches the platform once the campaign changed after approval", async () => {
    const id = await approvedCampaign();
    await as(db, { userId: editor }, (tx) => tx.query("update public.ad_campaign_drafts set daily_budget_minor = 2500 where id = $1", [id]));
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual([]);
    expect((await row(id)).status).toBe("draft");
  });
});

describe("ads_guard", () => {
  it("pauses a campaign a worst-case day would push past its cap, and notifies", async () => {
    const id = await approvedCampaign(2000, 30000);
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    await as(db, svc, (tx) => tx.query("select public.ads_record_sync($1, 27000)", [id]));
    await makeAdsGuard({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls.at(-1)).toBe("pause:c-1");
    expect((await row(id)).status).toBe("paused");
    const n = await as(db, svc, (tx) => tx.query("select body from public.notifications where kind = 'ads.paused'"));
    expect(n.rows.length).toBeGreaterThan(0);
  });

  it("pauses on request and for the monthly cap; without credentials it tells people to pause by hand", async () => {
    const a = await approvedCampaign(2000, 30000);
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    // This month's synced spend (per account, in its currency) is close to the 1,000.00 cap.
    await as(db, svc, (tx) =>
      tx.query("insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor) values ($1, $2, current_date, 'GBP', 98000)", [account, ws]),
    );
    await makeAdsGuard({ db: workerDb(db), platform: async () => ({ dryRun: "No credentials." }) })({}, ctx);
    expect((await row(a)).status).toBe("live");
    const n = await as(db, svc, (tx) => tx.query<{ title: string }>("select title from public.notifications where kind = 'ads.pause_failed'"));
    expect(n.rows[0]?.title).toMatch(/Pause your campaign by hand/);
    await makeAdsGuard({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    expect((await row(a)).status).toBe("paused");
  });
});

describe("ads_sync", () => {
  it("writes daily facts, records spend, and pushes a lowered budget", async () => {
    const id = await approvedCampaign();
    const days: CampaignDay[] = [{ date: new Date().toISOString().slice(0, 10), campaignId: "c-1", spendMinor: 1234, impressions: 900, clicks: 30, conversions: 2, revenue: 80 }];
    const fake = fakePlatform(days);
    await makeAdsLaunch({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    await as(db, { userId: editor }, (tx) => tx.query("select public.request_ad_budget_change($1, 1500, 30000)", [id]));
    await makeAdsSync({ db: workerDb(db), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toContain("setBudget:1500");
    expect(await row(id)).toMatchObject({ spent_minor: 1234, platform_budget_minor: 1500, last_error: null });
    const facts = await as(db, svc, (tx) => tx.query<{ metric: string; dimension: string; value: string; source: string }>("select metric, dimension, value::text, source from public.daily_facts where workspace_id = $1 order by metric, dimension", [ws]));
    expect(facts.rows).toContainEqual({ metric: "ad_spend", dimension: "", value: "12.34", source: "meta_ads" });
    expect(facts.rows).toContainEqual({ metric: "clicks", dimension: "campaign:c-1", value: "30", source: "meta_ads" });
  });
});

describe("sealed tokens", () => {
  it("opens tokens sealed the way the web app seals them", () => {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([c.update('{"access_token":"t"}', "utf8"), c.final()]);
    const sealed = ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
    expect(JSON.parse(unseal(sealed, key.toString("base64")))).toEqual({ access_token: "t" });
    expect(() => unseal(sealed, randomBytes(32).toString("base64"))).toThrow();
  });
});
