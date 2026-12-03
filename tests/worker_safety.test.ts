// Worker safety (supabase/migrations/20261129300000_worker_safety.sql and the
// worker tasks that use it): named queues, the ads launch claim and hold, ad
// spend per account, social posting one channel at a time, journeys
// attempts and paid enrichment reservations. Real migrations on in-memory
// Postgres, fake platforms; nothing reaches a real network or account.
// (Own-mailbox outreach claims are in tests/outreach.test.ts, "outreach safety".)
import { beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { BlueskyCredentials, BlueskySession, FetchLike, FetchResponse } from "@climbos/social";
import { as, createUser, freshDatabase } from "./db";
import { QUEUES } from "../apps/worker/src/crontab";
import { createDatabase, type Database, type Queryable } from "../apps/worker/src/db";
import { createLog, redactString } from "../apps/worker/src/log";
import { parseKey, seal } from "../apps/worker/src/secrets";
import type { JobContext } from "../apps/worker/src/tasks/context";
import { makeAdsGuard, makeAdsLaunch, makeAdsSync, STALE_LAUNCH_CLAIM_MINUTES, workspaceSpend, type Platform } from "../apps/worker/src/tasks/ads";
import { startOfLocalDay } from "../apps/worker/src/tasks/openoutreach-sync";
import { makePublishDuePosts } from "../apps/worker/src/tasks/publish-posts";
import { reservePaidCredits } from "../apps/worker/src/tasks/enrich-company";
import { redactMetaToken } from "../packages/ads/src/meta";
import type { CampaignDay } from "../packages/ads/src/index";

const quiet = createLog({ level: "error", write: () => {} });
const ctx: JobContext = { log: quiet, attempts: 1, maxAttempts: 1 };

const FAKE_GRAPHILE = `
  create schema graphile_worker;
  create table graphile_worker.calls (identifier text, payload json, queue_name text, max_attempts int, job_key text);
  create function graphile_worker.add_job(identifier text, payload json default null, queue_name text default null,
    run_at timestamptz default null, max_attempts int default null, job_key text default null,
    priority int default null, flags text[] default null, job_key_mode text default 'replace')
  returns void language sql as $$ insert into graphile_worker.calls values (identifier, payload, queue_name, max_attempts, job_key) $$;
`;

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;

const svc = { role: "service_role" as const };
type Who = { userId?: string; role?: "service_role" };
const run = <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T = Record<string, unknown>>(who: Who, sql: string, args: unknown[] = []) => (await run<T>(who, sql, args))[0] as T;
const workerDb = (): Database => createDatabase((fn) => db.transaction((tx) => fn(tx as unknown as Queryable)));

beforeEach(async () => {
  db = await freshDatabase();
  await db.exec(FAKE_GRAPHILE);
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('Acme', 'acme') as id")).id;
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
});

// ---------------------------------------------------------------------------
// Queues
// ---------------------------------------------------------------------------

describe("queues", () => {
  // The crontab's own queues are checked in apps/worker/src/worker.test.ts (graphile-worker resolves there).
  it("names a queue in every add_job the database makes", async () => {
    await run({ userId: owner }, "select public.enqueue_job($1, 'lead_search', '{\"category\": \"dentist\", \"place\": \"Leeds\"}')", [ws]);
    const req = (
      await one<{ id: string }>(svc, "insert into public.job_requests (workspace_id, kind, payload, requested_by) values ($1, 'enrich_company', '{}', $2) returning id", [ws, owner])
    ).id;
    await run(svc, "select public.dispatch_job_request($1)", [req]);
    await run(svc, "select public.enqueue_ads_job('ads_launch', gen_random_uuid(), $1)", [ws]);
    await run(svc, "select public.enqueue_ads_job('ads_guard', gen_random_uuid(), $1)", [ws]);
    const calls = (await db.query<{ identifier: string; queue_name: string | null }>("select identifier, queue_name from graphile_worker.calls order by identifier")).rows;
    expect(calls).toEqual([
      { identifier: "ads_guard", queue_name: "ads_guard" },
      { identifier: "ads_launch", queue_name: "ads" },
      { identifier: "enrich_company", queue_name: QUEUES.enrich(ws) },
      { identifier: "lead_search", queue_name: `lead_search:${ws}` },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Ads
// ---------------------------------------------------------------------------

describe("ads launch claim", () => {
  let account: string;

  beforeEach(async () => {
    account = (
      await one<{ id: string }>(
        { userId: editor },
        `insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency, settings) values ($1, 'meta', '123456789', 'Acme', 'GBP', '{"page_id": "999"}') returning id`,
        [ws],
      )
    ).id;
    await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
  });

  const CREATIVES = JSON.stringify([{ headlines: ["Oak tables"], descriptions: ["Solid oak."], primaryTexts: ["Spring sale"], imageUrl: "https://cdn.example.com/a.jpg" }]);

  async function approvedCampaign(name = "Spring sale") {
    const id = (
      await one<{ id: string }>(
        { userId: editor },
        `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, audience, creatives, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at)
         values ($1, $2, $3, '{"countries": ["GB"]}', $4, 'https://shop.example.com', 'GBP', 2000, 30000, now(), now() + interval '30 days') returning id`,
        [ws, account, name, CREATIVES],
      )
    ).id;
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_ad_campaign_launch($1) as id", [id])).id;
    await run({ userId: owner }, "select public.decide_approval($1, true)", [appr]);
    return id;
  }

  const row = (id: string) =>
    one<{ status: string; platform_campaign_id: string | null; platform_ids: Record<string, unknown>; launch_token: string | null; launch_hold: string | null; last_error: string | null }>(
      svc,
      "select status, platform_campaign_id, platform_ids, launch_token, launch_hold, last_error from public.ad_campaign_drafts where id = $1",
      [id],
    );

  function fakePlatform(opts: { days?: CampaignDay[]; launch?: () => Promise<{ platformCampaignId: string; ids: Record<string, unknown> }>; insights?: () => Promise<CampaignDay[]> } = {}) {
    const calls: string[] = [];
    const platform: Platform = {
      async launchPaused() {
        calls.push("launchPaused");
        if (opts.launch) return opts.launch();
        return { platformCampaignId: "c-1", ids: { campaignId: "c-1", adSetId: "s-1", adIds: ["a-1"], creativeIds: ["cr-1"] } };
      },
      async enable() {
        calls.push("enable");
      },
      async pause(id) {
        calls.push(`pause:${id}`);
      },
      async setBudget() {
        calls.push("setBudget");
      },
      async insights() {
        calls.push("insights");
        return opts.insights ? opts.insights() : (opts.days ?? []);
      },
    };
    return { platform, calls };
  }

  it("claims a campaign for one run only", async () => {
    const id = await approvedCampaign();
    const [a, b] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    expect((await one<{ ok: boolean }>(svc, "select public.ads_claim_launch($1, $2) as ok", [id, a])).ok).toBe(true);
    expect((await one<{ ok: boolean }>(svc, "select public.ads_claim_launch($1, $2) as ok", [id, b])).ok).toBe(false);
    expect((await one<{ ok: boolean }>(svc, "select public.ads_launch_still_ok($1, $2) as ok", [id, b])).ok).toBe(false);
    await run(svc, "select public.ads_release_launch($1, $2)", [id, a]);
    expect((await one<{ ok: boolean }>(svc, "select public.ads_claim_launch($1, $2) as ok", [id, b])).ok).toBe(true);
    await expect(run({ userId: owner }, "select public.ads_claim_launch($1, $2)", [id, a])).rejects.toThrow(/permission denied/);
  });

  it("launches once when two runs overlap", async () => {
    const id = await approvedCampaign();
    const fake = fakePlatform({ launch: async () => ({ platformCampaignId: "c-1", ids: { campaignId: "c-1", adSetId: "s-1", adIds: ["a-1"] } }) });
    const task = makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform });
    await Promise.all([task({}, ctx), task({ campaign_id: id }, ctx)]);
    expect(fake.calls.filter((c) => c === "launchPaused")).toHaveLength(1);
    expect(await row(id)).toMatchObject({ status: "live", platform_campaign_id: "c-1", launch_token: null });
  });

  it("never creates a campaign again once platform ids are recorded: an unfinished one is paused and held", async () => {
    const id = await approvedCampaign();
    await run(svc, "select public.ads_record_ids($1, 'c-old', '{\"partial\": {\"campaignId\": \"c-old\"}}')", [id]);
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["pause:c-old"]);
    const r = await row(id);
    expect(r).toMatchObject({ status: "approved", platform_campaign_id: "c-old" });
    expect(r.launch_hold).toMatch(/already started this campaign on Meta.*paused campaign c-old/);
    expect(await run(svc, "select title from public.notifications where kind = 'ads.launch_held'")).not.toHaveLength(0);
    // Held: later runs leave it alone.
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["pause:c-old"]);
  });

  it("switches on a complete copy made for this exact plan instead of making another", async () => {
    const id = await approvedCampaign();
    const { hash } = await one<{ hash: string }>(svc, "select public.ad_campaign_hash(d) as hash from public.ad_campaign_drafts d where id = $1", [id]);
    await run(svc, "select public.ads_record_ids($1, 'c-1', $2)", [id, JSON.stringify({ campaignId: "c-1", adSetId: "s-1", adIds: ["a-1"], partial: null, plan_hash: hash })]);
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["enable"]);
    expect((await row(id)).status).toBe("live");
  });

  it("records what a failed launch made, pauses it and holds the campaign instead of retrying", async () => {
    const id = await approvedCampaign();
    const fake = fakePlatform({ launch: async () => Promise.reject(Object.assign(new Error("Meta answered 500."), { partial: { campaignId: "c-9", adSetId: "s-9" } })) });
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["launchPaused", "pause:c-9"]);
    const r = await row(id);
    expect(r.platform_campaign_id).toBe("c-9");
    expect(r.platform_ids).toMatchObject({ partial: { campaignId: "c-9" } });
    expect(r.launch_hold).toMatch(/couldn't finish creating this campaign on Meta/);
  });

  it("holds a campaign whose launch run died, pausing what it recorded, and never relaunches it", async () => {
    const id = await approvedCampaign();
    await run(svc, "select public.ads_claim_launch($1, gen_random_uuid())", [id]);
    await run(svc, "select public.ads_record_ids($1, 'c-5', '{\"campaignId\": \"c-5\"}')", [id]);
    await run(svc, "update public.ad_campaign_drafts set launch_claimed_at = now() - make_interval(mins => $2) where id = $1", [id, STALE_LAUNCH_CLAIM_MINUTES + 1]);
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["pause:c-5"]);
    expect(await row(id)).toMatchObject({ status: "approved", launch_token: null, launch_hold: expect.stringMatching(/stopped part-way.*paused campaign c-5/) });
  });

  it("lets only an owner clear a hold; forgetting the platform copy allows a clean launch", async () => {
    const id = await approvedCampaign();
    await run(svc, "select public.ads_record_ids($1, 'c-old', '{\"partial\": {\"campaignId\": \"c-old\"}}')", [id]);
    await run(svc, "select public.ads_hold_launch($1, null, 'Check it.')", [id]);
    await expect(run({ userId: editor }, "select public.clear_ad_launch_hold($1, true)", [id])).rejects.toThrow(/Only an Owner or Admin/);
    await run({ userId: owner }, "select public.clear_ad_launch_hold($1, true)", [id]);
    expect(await row(id)).toMatchObject({ launch_hold: null, platform_campaign_id: null, platform_ids: {} });
    const fake = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => fake.platform })({}, ctx);
    expect(fake.calls).toEqual(["launchPaused", "enable"]);
    expect((await row(id)).status).toBe("live");
  });

  it("going back to draft drops the claim and the hold", async () => {
    const id = await approvedCampaign();
    await run(svc, "select public.ads_hold_launch($1, null, 'Check it.')", [id]);
    await run({ userId: editor }, "update public.ad_campaign_drafts set status = 'draft' where id = $1", [id]);
    expect(await row(id)).toMatchObject({ status: "draft", launch_hold: null, launch_token: null });
  });

  it("treats spend as unknown when an account fails to sync: no partial totals, people told once, launches wait", async () => {
    const live = await approvedCampaign();
    const ok = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => ok.platform })({}, ctx);
    expect((await row(live)).status).toBe("live");

    const failing = fakePlatform({ insights: async () => Promise.reject(new Error("Meta answered 500.")) });
    await makeAdsSync({ db: workerDb(), platform: async () => failing.platform })({}, ctx);
    expect(await one(svc, "select spend_sync_error from public.ad_accounts where id = $1", [account])).toMatchObject({ spend_sync_error: expect.stringMatching(/Sync failed/) });
    expect(await run(svc, "select 1 from public.daily_facts where workspace_id = $1", [ws])).toEqual([]);

    await makeAdsGuard({ db: workerDb(), platform: async () => ok.platform })({}, ctx);
    await makeAdsGuard({ db: workerDb(), platform: async () => ok.platform })({}, ctx);
    expect(await run(svc, "select title from public.notifications where kind = 'ads.spend_unknown'")).toHaveLength(2); // owner and editor, once
    expect((await one<{ r: string }>(svc, "select spend_unknown_reason as r from public.ad_spend_caps where workspace_id = $1", [ws])).r).toMatch(/Acme: Sync failed/);

    const next = await approvedCampaign("Summer sale");
    const later = fakePlatform();
    await makeAdsLaunch({ db: workerDb(), platform: async () => later.platform })({ campaign_id: next }, ctx);
    expect(later.calls).toEqual([]);
    expect((await row(next)).last_error).toMatch(/Waiting to launch until this month's ad spend can be checked/);

    // A good sync stores the account's own daily spend and makes spend known again.
    const today = new Date().toISOString().slice(0, 10);
    const good = fakePlatform({ days: [{ date: today, campaignId: "c-1", spendMinor: 1234, impressions: 1, clicks: 1, conversions: 0, revenue: 0 }] });
    await makeAdsSync({ db: workerDb(), platform: async () => good.platform })({}, ctx);
    expect(await one(svc, "select spend_minor::int as spend, currency from public.ad_account_daily_spend where ad_account_id = $1 and date = current_date", [account])).toEqual({ spend: 1234, currency: "GBP" });
    await makeAdsGuard({ db: workerDb(), platform: async () => good.platform })({}, ctx);
    expect((await one<{ r: string | null }>(svc, "select spend_unknown_reason as r from public.ad_spend_caps where workspace_id = $1", [ws])).r).toBeNull();
  });

  it("sums spend per currency and flags spend it can't add to the cap", async () => {
    await run(svc, "insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor) values ($1, $2, current_date, 'GBP', 500)", [account, ws]);
    const usd = (
      await one<{ id: string }>(svc, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'google', '1234567890', 'US', 'USD') returning id", [ws])
    ).id;
    await run(svc, "insert into public.ad_account_daily_spend (ad_account_id, workspace_id, date, currency, spend_minor) values ($1, $2, current_date, 'USD', 700)", [usd, ws]);
    const spend = await as(db, svc, (tx) => workspaceSpend(tx as unknown as Queryable, ws, new Date(), "GBP"));
    expect(spend.byCurrency.get("GBP")).toBe(500);
    expect(spend.byCurrency.get("USD")).toBe(700);
    expect(spend.unknown).toMatch(/Spend in USD can't be added to a monthly cap in GBP/);
  });
});

describe("redaction", () => {
  it("takes Meta tokens out of stored and logged errors", () => {
    const token = `EAAB${"x".repeat(40)}`;
    expect(redactMetaToken(`Malformed access token ${token}`, token)).toBe("Malformed access token [redacted]");
    expect(redactMetaToken(`see https://graph.facebook.com/v1?access_token=${token}&a=1`)).not.toContain(token);
    expect(redactString(`Invalid OAuth access token - Cannot parse access token: ${token}`)).not.toContain(token);
    expect(redactString("authorization: Bearer abcdefghijklmnop")).toBe("authorization: Bearer [redacted]");
  });
});

// ---------------------------------------------------------------------------
// Social posting
// ---------------------------------------------------------------------------

describe("social posting, one channel at a time", () => {
  async function duePost(channels: string[]) {
    const { id } = await one<{ id: string }>(
      svc,
      `insert into public.content_items (workspace_id, title, body, kind, channels, scheduled_at, status)
       values ($1, 'Launch', 'Open Saturday', 'social', $2, now() - interval '1 minute', 'draft') returning id`,
      [ws, channels],
    );
    const { hash } = await one<{ hash: string }>(svc, "select public.content_publish_hash(ci) as hash from public.content_items ci where id = $1", [id]);
    const { id: appr } = await one<{ id: string }>(
      svc,
      "insert into public.approvals (workspace_id, kind, title, payload_hash, status, decided_at) values ($1, 'content.publish', 'Launch', $2, 'approved', now()) returning id",
      [ws, hash],
    );
    await run(svc, "update public.content_items set status = 'scheduled', approval_id = $2 where id = $1", [id, appr]);
    return id;
  }
  const claim = () => one<{ content_id: string; claim_token: string } | undefined>(svc, "select * from public.claim_due_post('5 minutes')");
  const begin = (id: string, token: string, net: string) => one<{ s: string }>(svc, "select public.begin_post_channel($1, $2, $3, '5 minutes') as s", [id, token, net]).then((r) => r.s);
  const expire = (id: string) => run(svc, "update public.content_items set publish_lease_until = now() - interval '1 second' where id = $1", [id]);
  const attempts = (id: string) =>
    run<{ network: string; status: string; attempt_count: number; error: string | null; platform_post_id: string | null }>(
      svc,
      "select network, status, attempt_count, error, platform_post_id from public.post_attempts where content_id = $1 order by network",
      [id],
    );

  it("claims one post with a token, and marks a channel 'publishing' before the network is called", async () => {
    const a = await duePost(["x"]);
    const b = await duePost(["x"]);
    const first = (await claim())!;
    const second = (await claim())!;
    expect(new Set([first.content_id, second.content_id])).toEqual(new Set([a, b]));
    expect(await claim()).toBeUndefined();
    expect(await begin(a, first.content_id === a ? first.claim_token : second.claim_token, "x")).toBe("go");
    expect(await run(svc, "select state from public.post_channel_claims where content_id = $1", [a])).toEqual([{ state: "publishing" }]);
    // Another run's token doesn't hold the post.
    expect(await begin(a, "33333333-3333-4333-8333-333333333333", "x")).toBe("lost");
  });

  it("never retries a channel a dead run left mid-post: it becomes 'check manually'", async () => {
    const id = await duePost(["x", "bluesky"]);
    const c1 = (await claim())!;
    expect(await begin(id, c1.claim_token, "x")).toBe("go");
    // The run dies here. The lease runs out and a new run claims the post.
    await expire(id);
    const c2 = (await claim())!;
    expect(c2.content_id).toBe(id);
    expect(await begin(id, c2.claim_token, "x")).toBe("check");
    expect(await begin(id, c2.claim_token, "x")).toBe("check");
    expect(await begin(id, c1.claim_token, "bluesky")).toBe("lost");
    expect(await begin(id, c2.claim_token, "bluesky")).toBe("go");
    await run(svc, "select public.record_post_channel($1, $2)", [id, JSON.stringify({ network: "bluesky", status: "published", post_id: "at://p/1" })]);
    expect((await one<{ s: string }>(svc, "select public.finish_post($1, $2) as s", [id, c2.claim_token])).s).toBe("partial");
    expect(await attempts(id)).toEqual([
      { network: "bluesky", status: "published", attempt_count: 1, error: null, platform_post_id: "at://p/1" },
      { network: "x", status: "failed", attempt_count: 5, error: expect.stringMatching(/stopped while posting this to X.*Check X/), platform_post_id: null },
    ]);
    expect(await run(svc, "select 1 from public.notifications where kind = 'content.publish_partial'")).not.toHaveLength(0);

    // If the first run's result does arrive, a published channel is always recorded.
    await run(svc, "select public.record_post_channel($1, $2)", [id, JSON.stringify({ network: "x", status: "published", post_id: "x-1" })]);
    expect((await attempts(id)).find((r) => r.network === "x")).toMatchObject({ status: "published", platform_post_id: "x-1" });
  });

  it("records a published channel even after the post was taken back", async () => {
    const id = await duePost(["x"]);
    const c = (await claim())!;
    expect(await begin(id, c.claim_token, "x")).toBe("go");
    await run(svc, "update public.content_items set status = 'draft' where id = $1", [id]);
    await run(svc, "select public.record_post_channel($1, $2)", [id, JSON.stringify({ network: "x", status: "published", post_id: "x-7" })]);
    expect(await attempts(id)).toMatchObject([{ network: "x", status: "published", platform_post_id: "x-7" }]);
    expect((await one<{ s: string }>(svc, "select public.finish_post($1, $2) as s", [id, c.claim_token])).s).toBe("lost");
  });

  it("taking a post back settles channels left for a manual check, so scheduling it again tries them afresh", async () => {
    const id = await duePost(["x"]);
    const c1 = (await claim())!;
    await begin(id, c1.claim_token, "x");
    await expire(id);
    const c2 = (await claim())!;
    expect(await begin(id, c2.claim_token, "x")).toBe("check");
    await run(svc, "update public.content_items set status = 'draft' where id = $1", [id]);
    expect(await run(svc, "select * from public.post_channel_claims where content_id = $1", [id])).toEqual([]);
    expect((await attempts(id))[0]).toMatchObject({ status: "failed", attempt_count: 0 });
  });

  // The publish task end to end, with a Bluesky account and a fake network.
  const KEY = parseKey(Buffer.alloc(32, 7).toString("base64"));
  const opener =
    (fetch: FetchLike) =>
    async (c: BlueskyCredentials): Promise<BlueskySession> => ({ did: c.did, handle: c.handle, pds: "https://pds.test", xrpc: (path, init) => fetch(`https://pds.test${path}`, init) });
  function fakeFetch(json: unknown, hold?: Promise<void>) {
    const calls: string[] = [];
    const fetch: FetchLike = async (url) => {
      calls.push(url);
      if (hold) await hold;
      const res: FetchResponse = { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => json, text: async () => JSON.stringify(json), arrayBuffer: async () => new ArrayBuffer(0) };
      return res;
    };
    return { fetch, calls };
  }
  async function connectBluesky() {
    await run(
      svc,
      "insert into public.connections (workspace_id, provider, external_id, account_label, secret_ciphertext) values ($1, 'social_bluesky', 'did:plc:me', '@acme.bsky.social', $2)",
      [ws, seal(JSON.stringify({ network: "bluesky", did: "did:plc:me", handle: "acme.bsky.social", session: { tokenSet: {} } }), KEY)],
    );
  }

  it("counts a 2xx without a post id as published with an unknown id, never as failed", async () => {
    await connectBluesky();
    const id = await duePost(["bluesky"]);
    const { fetch } = fakeFetch({});
    await makePublishDuePosts({ db: workerDb(), connectionsKey: KEY, fetch, blueskySession: opener(fetch) })({}, ctx);
    expect(await attempts(id)).toEqual([{ network: "bluesky", status: "published", attempt_count: 1, error: expect.stringMatching(/accepted the post/), platform_post_id: "unknown" }]);
    expect((await one<{ status: string }>(svc, "select status from public.content_items where id = $1", [id])).status).toBe("published");
  });

  it("posts each channel once when two runs overlap, and never calls the network for a channel left mid-post", async () => {
    await connectBluesky();
    const id = await duePost(["bluesky"]);
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const { fetch, calls } = fakeFetch({ uri: "at://did:plc:me/app.bsky.feed.post/1", cid: "c" }, slow);
    const task = makePublishDuePosts({ db: workerDb(), connectionsKey: KEY, fetch, blueskySession: opener(fetch) });
    const runs = Promise.all([task({}, ctx), task({}, ctx)]);
    setTimeout(release, 50);
    await runs;
    expect(calls.filter((c) => c.includes("createRecord"))).toHaveLength(1);

    // A run died mid-post on this one: the next run records it for a manual check without posting.
    const left = await duePost(["bluesky"]);
    const c = (await claim())!;
    await begin(left, c.claim_token, "bluesky");
    await expire(left);
    const again = fakeFetch({ uri: "at://did:plc:me/app.bsky.feed.post/2", cid: "c" });
    await makePublishDuePosts({ db: workerDb(), connectionsKey: KEY, fetch: again.fetch, blueskySession: opener(again.fetch) })({}, ctx);
    expect(again.calls).toEqual([]);
    expect((await attempts(left))[0]).toMatchObject({ status: "failed", attempt_count: 5 });
    expect(id).toBeTruthy();
  });

  it("stops between posts when the worker is shutting down", async () => {
    await connectBluesky();
    await duePost(["bluesky"]);
    const { fetch, calls } = fakeFetch({ uri: "at://did:plc:me/app.bsky.feed.post/1", cid: "c" });
    const stopped = new AbortController();
    stopped.abort();
    await makePublishDuePosts({ db: workerDb(), connectionsKey: KEY, fetch, blueskySession: opener(fetch) })({}, { ...ctx, signal: stopped.signal });
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Journeys and enrichment
// ---------------------------------------------------------------------------

describe("journeys claim", () => {
  it("doesn't count claiming as an attempt", async () => {
    const j = (await one<{ id: string }>(svc, "insert into public.journeys (workspace_id, name, postal_address) values ($1, 'Welcome', '1 High St') returning id", [ws])).id;
    await run(svc, "insert into public.journey_steps (workspace_id, journey_id, subject, body) values ($1, $2, 'Hi', 'Hello')", [ws, j]);
    await run(svc, "update public.journeys set status = 'active' where id = $1", [j]);
    const contact = (await one<{ id: string }>(svc, "insert into public.contacts (workspace_id, full_name, email) values ($1, 'Ana', 'ana@example.com') returning id", [ws])).id;
    await run(svc, "insert into public.journey_enrollments (workspace_id, journey_id, contact_id) values ($1, $2, $3)", [ws, j, contact]);
    for (let n = 0; n < 7; n++) {
      const claimed = await run<{ attempts: number }>(svc, "select attempts from public.claim_due_enrollments(10, 30)");
      expect(claimed).toEqual([{ attempts: 0 }]);
      await run(svc, "update public.journey_enrollments set locked_until = null");
    }
  });
});

describe("paid enrichment reservations", () => {
  beforeEach(async () => {
    await run(svc, "insert into public.lead_settings (workspace_id, allow_paid_lookups, monthly_paid_cap_credits) values ($1, true, 10) on conflict (workspace_id) do update set allow_paid_lookups = true, monthly_paid_cap_credits = 10", [ws]);
  });
  const reserve = (wanted: number) => as(db, svc, (tx) => reservePaidCredits(tx as unknown as Queryable, ws, wanted));

  it("never reserves past the monthly cap, counting other jobs' reservations and what was spent", async () => {
    const a = await reserve(6);
    expect(a?.credits).toBe(6);
    expect((await reserve(6))?.credits).toBe(4);
    expect(await reserve(1)).toBeNull();
    await run(svc, "select public.release_paid_enrichment($1)", [a!.id]);
    expect((await reserve(3))?.credits).toBe(3);
    // Reservations left by a dead worker stop counting once they expire.
    await run(svc, "update public.enrichment_reservations set expires_at = now() - interval '1 second'");
    expect((await reserve(10))?.credits).toBe(10);
  });

  it("reserves nothing while paid lookups are off, and only for the service role", async () => {
    await run(svc, "update public.lead_settings set allow_paid_lookups = false where workspace_id = $1", [ws]);
    expect(await reserve(5)).toBeNull();
    await expect(run({ userId: owner }, "select * from public.reserve_paid_enrichment($1, 1)", [ws])).rejects.toThrow(/permission denied/);
  });
});

describe("outreach day", () => {
  it("starts the day at midnight where the business is", () => {
    const now = new Date("2026-12-02T03:30:00Z");
    expect(startOfLocalDay(now, "UTC").toISOString()).toBe("2026-12-02T00:00:00.000Z");
    // 03:30 UTC is still 1 December in New York (UTC-5).
    expect(startOfLocalDay(now, "America/New_York").toISOString()).toBe("2026-12-01T05:00:00.000Z");
    // And already 2 December in Sydney (UTC+11).
    expect(startOfLocalDay(now, "Australia/Sydney").toISOString()).toBe("2026-12-01T13:00:00.000Z");
    expect(startOfLocalDay(now, "Not/AZone").toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(startOfLocalDay(new Date("2026-07-01T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });
});
