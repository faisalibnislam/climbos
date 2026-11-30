import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let editor: string;
let viewer: string;
let rival: string;
let ws: string;
let rivalWs: string;
let account: string;
let rivalAccount: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };

const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0] as T);
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0]!.id);

type Campaign = {
  status: string;
  approval_id: string | null;
  budget_approval_id: string | null;
  daily_budget_minor: number;
  lifetime_cap_minor: number;
  pause_requested_at: string | null;
  platform_campaign_id: string | null;
};
const campaign = (id: string) =>
  one<Campaign>(svc, "select status, approval_id, budget_approval_id, daily_budget_minor, lifetime_cap_minor, pause_requested_at, platform_campaign_id from public.ad_campaign_drafts where id = $1", [id]);
const approval = (id: string) => one<{ status: string; kind: string; payload: Record<string, unknown>; estimated_cost_cents: number; summary: string }>(svc, "select status, kind, payload, estimated_cost_cents, summary from public.approvals where id = $1", [id]);

const future = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
const CREATIVES = JSON.stringify([{ headlines: ["Oak tables", "Made in Leeds", "Free delivery"], descriptions: ["Solid oak.", "Order today."], primaryTexts: ["Spring sale"] }]);

async function newCampaign(fields: { account?: string; currency?: string; daily?: number; cap?: number; who?: string } = {}) {
  return (
    await one<{ id: string }>(
      { userId: fields.who ?? editor },
      `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, objective, audience, creatives, landing_url, currency,
         daily_budget_minor, lifetime_cap_minor, start_at, end_at, created_by)
       values ($1, $2, 'Spring sale', 'traffic', '{"countries": ["GB"]}', $3, 'https://shop.example.com', $4, $5, $6, $7, $8, $9) returning id`,
      [ws, fields.account ?? account, CREATIVES, fields.currency ?? "GBP", fields.daily ?? 2000, fields.cap ?? 30000, future(1), future(30), fields.who ?? editor],
    )
  ).id;
}

const request = async (id: string, who = editor) => (await one<{ id: string }>({ userId: who }, "select public.request_ad_campaign_launch($1) as id", [id])).id;
const decide = (appr: string, yes: boolean, who = owner) => run({ userId: who }, "select public.decide_approval($1, $2)", [appr, yes]);
const launch = (id: string) => run(svc, "select public.ads_record_launch($1, '120000001', '{\"adset\": \"2\"}', 2000)", [id]);

async function liveCampaign() {
  const id = await newCampaign();
  const appr = await request(id);
  await decide(appr, true);
  await launch(id);
  return { id, appr };
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  viewer = await createUser(db, "v@example.com");
  rival = await createUser(db, "r@example.com");
  ws = await newWorkspace(owner, "acme");
  // One team: the rival is an Admin with a workspace of its own, the editor a
  // Member; "viewer" is now someone who isn't on the team (no read-only role).
  await joinTeam(db, rival, "admin");
  await joinTeam(db, editor, "member");
  rivalWs = await newWorkspace(rival, "rival");
  account = (
    await one<{ id: string }>({ userId: editor }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '123456789', 'Acme ads', 'GBP') returning id", [ws])
  ).id;
  rivalAccount = (
    await one<{ id: string }>({ userId: rival }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'google', '1234567890', 'Rival ads', 'GBP') returning id", [rivalWs])
  ).id;
  await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
});

describe("ad accounts and caps", () => {
  it("keeps people who aren't on the team out", async () => {
    expect((await run({ userId: viewer }, "select id from public.ad_accounts where workspace_id = $1", [ws])).rows).toHaveLength(0);
    expect((await run({ userId: rival }, "select id from public.ad_accounts where id = $1", [account])).rows).toHaveLength(1);
    await expect(run({ userId: viewer }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '555555', 'x', 'GBP')", [ws])).rejects.toThrow(/row-level security/);
    await expect(newCampaign({ who: viewer })).rejects.toThrow(/row-level security/);
  });

  it("checks account ids, currencies and connection links", async () => {
    await expect(run({ userId: editor }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'google', '12345', 'x', 'GBP')", [ws])).rejects.toThrow(/check constraint/);
    await expect(run({ userId: editor }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '7777777', 'x', 'JPY')", [ws])).rejects.toThrow(/check constraint/);
    await expect(run({ userId: editor }, "update public.ad_accounts set currency = 'USD' where id = $1", [account])).rejects.toThrow(/permission denied/);
    const conn = (await one<{ id: string }>(svc, "insert into public.connections (workspace_id, provider, external_id) values ($1, 'google_ads', 'x') returning id", [ws])).id;
    await expect(run({ userId: editor }, "update public.ad_accounts set connection_id = $2 where id = $1", [account, conn])).rejects.toThrow(/another workspace or platform/);
  });

  it("lets only Owners and Admins change the monthly cap", async () => {
    await expect(run({ userId: editor }, "select public.set_ad_spend_cap($1, 200000, 'GBP')", [ws])).rejects.toThrow(/Only an Owner or Admin can set or raise/);
    // A Member may lower it: that only reduces spending.
    await run({ userId: editor }, "select public.set_ad_spend_cap($1, 95000, 'GBP')", [ws]);
    await run({ userId: rival }, "select public.set_ad_spend_cap($1, 90000, 'GBP')", [ws]);
    await expect(run({ userId: viewer }, "select public.set_ad_spend_cap($1, 1000, 'GBP')", [ws])).rejects.toThrow(/Only people on the team/);
    await expect(run({ userId: owner }, "insert into public.ad_spend_caps (workspace_id, monthly_cap_minor, currency) values ($1, 1, 'GBP')", [ws])).rejects.toThrow(/permission denied/);
    await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
    expect(await one<{ monthly_cap_minor: number }>({ userId: editor }, "select monthly_cap_minor from public.ad_spend_caps where workspace_id = $1", [ws])).toEqual({ monthly_cap_minor: 100000 });
  });
});

describe("campaign drafts", () => {
  it("refuses another workspace's account and a currency the account doesn't bill in", async () => {
    await expect(newCampaign({ account: rivalAccount })).rejects.toThrow(/another workspace/);
    await expect(newCampaign({ currency: "USD" })).rejects.toThrow(/bills in GBP, not USD/);
    await expect(newCampaign({ daily: 5000, cap: 1000 })).rejects.toThrow(/check constraint/);
  });

  it("can't be inserted or set live, approved or pending by people", async () => {
    const id = await newCampaign();
    for (const s of ["pending", "approved", "live", "paused"]) {
      await expect(run({ userId: owner }, `update public.ad_campaign_drafts set status = '${s}' where id = $1`, [id])).rejects.toThrow(/only through an approval/);
    }
    await expect(run({ userId: owner }, "update public.ad_campaign_drafts set approval_id = null where id = $1", [id])).rejects.toThrow(/permission denied/);
    await expect(
      run({ userId: editor }, "insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at, status) values ($1, $2, 'x', 'GBP', 1, 1, now(), now() + interval '1 day', 'live')", [ws, account]),
    ).rejects.toThrow(/start as drafts/);
  });
});

describe("approvals gate spend", () => {
  it("pins budget, cap, dates, creatives and audience, and only an Owner or Admin can approve", async () => {
    const id = await newCampaign();
    await expect(request(id, viewer)).rejects.toThrow(/Campaign not found/);
    const appr = await request(id);
    const a = await approval(appr);
    expect(a).toMatchObject({ status: "pending", kind: "ads.launch", estimated_cost_cents: 30000 });
    expect(a.payload).toMatchObject({ daily_budget_minor: 2000, lifetime_cap_minor: 30000, currency: "GBP", audience: { countries: ["GB"] } });
    expect(a.summary).toMatch(/Up to GBP 20.00 a day, never more than GBP 300.00 in total/);
    expect((await campaign(id)).status).toBe("pending");
    await expect(decide(appr, true, editor)).rejects.toThrow(/Only an Owner or Admin can approve/);
    await decide(appr, true);
    expect(await campaign(id)).toMatchObject({ status: "approved", approval_id: appr });
  });

  it("expires a waiting request when anything approved changes, and drops an approved one back to draft", async () => {
    const id = await newCampaign();
    const appr = await request(id);
    await run({ userId: editor }, "update public.ad_campaign_drafts set audience = '{\"countries\": [\"GB\", \"US\"]}' where id = $1", [id]);
    expect((await approval(appr)).status).toBe("expired");
    expect((await campaign(id)).status).toBe("draft");
    // Renaming doesn't touch the approval.
    const appr2 = await request(id);
    await run({ userId: editor }, "update public.ad_campaign_drafts set name = 'Renamed' where id = $1", [id]);
    expect((await approval(appr2)).status).toBe("pending");
    await decide(appr2, true);
    await run({ userId: editor }, "update public.ad_campaign_drafts set daily_budget_minor = 2500 where id = $1", [id]);
    expect((await campaign(id)).status).toBe("draft");
    await expect(launch(id)).rejects.toThrow(/Only approved or paused/);
  });

  it("puts a rejected campaign back to draft", async () => {
    const id = await newCampaign();
    const appr = await request(id);
    await decide(appr, false);
    expect((await campaign(id)).status).toBe("draft");
  });

  it("refuses to go live without a matching approval, even for the worker", async () => {
    const id = await newCampaign();
    await expect(run(svc, "update public.ad_campaign_drafts set status = 'live' where id = $1", [id])).rejects.toThrow(/no approval that matches/);
    const appr = await request(id);
    await decide(appr, true);
    // The worker can't sneak in a bigger budget either.
    await expect(run(svc, "update public.ad_campaign_drafts set status = 'live', daily_budget_minor = 2001 where id = $1", [id])).rejects.toThrow(/no approval that matches/);
    await launch(id);
    expect(await campaign(id)).toMatchObject({ status: "live", platform_campaign_id: "120000001" });
    const notes = await run(svc, "select user_id from public.notifications where workspace_id = $1 and kind = 'ads.live'", [ws]);
    expect(notes.rows.length).toBeGreaterThanOrEqual(2);
  });

  it("needs a monthly cap in the same currency to request or go live", async () => {
    const other = await newWorkspace(rival, "rival2");
    const acc = (await one<{ id: string }>({ userId: rival }, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '99999', 'R', 'USD') returning id", [other])).id;
    const id = (
      await one<{ id: string }>(
        { userId: rival },
        `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, audience, creatives, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at)
         values ($1, $2, 'x', '{"countries": ["US"]}', $3, 'https://x.example', 'USD', 100, 1000, now(), now() + interval '5 days') returning id`,
        [other, acc, CREATIVES],
      )
    ).id;
    await expect(request(id, rival)).rejects.toThrow(/Set a monthly ad spend cap/);
    await run({ userId: rival }, "select public.set_ad_spend_cap($1, 5000, 'GBP')", [other]);
    await expect(request(id, rival)).rejects.toThrow(/monthly ad cap is in GBP; this campaign is in USD/);
  });
});

describe("launched campaigns", () => {
  it("are frozen except for lowering the budget", async () => {
    const { id } = await liveCampaign();
    await expect(run({ userId: editor }, "update public.ad_campaign_drafts set creatives = '[]' where id = $1", [id])).rejects.toThrow(/can't be changed/);
    await expect(run({ userId: editor }, "update public.ad_campaign_drafts set daily_budget_minor = 3000, lifetime_cap_minor = 40000 where id = $1", [id])).rejects.toThrow(/needs a new approval/);
    await run({ userId: editor }, "update public.ad_campaign_drafts set daily_budget_minor = 1500 where id = $1", [id]);
    expect((await campaign(id)).status).toBe("live");
    await expect(run({ userId: editor }, "delete from public.ad_campaign_drafts where id = $1", [id])).rejects.toThrow(/can't be deleted/);
  });

  it("raise the budget only through a new Owner or Admin approval", async () => {
    const { id } = await liveCampaign();
    expect((await one<{ id: string | null }>({ userId: editor }, "select public.request_ad_budget_change($1, 1000, 20000) as id", [id])).id).toBeNull();
    expect(await campaign(id)).toMatchObject({ daily_budget_minor: 1000, lifetime_cap_minor: 20000 });
    const appr = (await one<{ id: string }>({ userId: editor }, "select public.request_ad_budget_change($1, 3000, 50000) as id", [id])).id;
    expect((await approval(appr)).kind).toBe("ads.budget");
    expect((await campaign(id)).daily_budget_minor).toBe(1000);
    await expect(decide(appr, true, editor)).rejects.toThrow(/Only an Owner or Admin can approve/);
    await decide(appr, true);
    expect(await campaign(id)).toMatchObject({ status: "live", daily_budget_minor: 3000, lifetime_cap_minor: 50000, approval_id: appr, budget_approval_id: null });
    await expect(run({ userId: editor }, "select public.request_ad_budget_change($1, 3000, 500000)", [id])).resolves.toBeDefined();
    await expect(run({ userId: editor }, "select public.request_ad_budget_change($1, 200000, 500000)", [id])).rejects.toThrow(/more than the monthly cap/);
  });

  it("pause on request through the worker, notify, and resume only while the approval covers them", async () => {
    const { id } = await liveCampaign();
    expect((await one<{ s: string }>({ userId: editor }, "select public.request_ad_pause($1) as s", [id])).s).toBe("live");
    expect((await campaign(id)).pause_requested_at).not.toBeNull();
    await run(svc, "select public.ads_record_pause($1, 'Paused by the owner.')", [id]);
    expect(await campaign(id)).toMatchObject({ status: "paused", pause_requested_at: null });
    const n = await run(svc, "select title from public.notifications where workspace_id = $1 and kind = 'ads.paused'", [ws]);
    expect(n.rows.length).toBeGreaterThan(0);
    await run({ userId: editor }, "select public.request_ad_resume($1)", [id]);
    await launch(id);
    expect((await campaign(id)).status).toBe("live");
    await run(svc, "select public.ads_record_pause($1, 'Reached its end date.', true)", [id]);
    expect((await campaign(id)).status).toBe("ended");
    await expect(run({ userId: editor }, "select public.request_ad_resume($1)", [id])).rejects.toThrow(/Only paused/);
  });

  it("don't resume past the approved cap", async () => {
    const { id } = await liveCampaign();
    await run(svc, "select public.ads_record_sync($1, 30000)", [id]);
    await run(svc, "select public.ads_record_pause($1, 'Reached its cap.')", [id]);
    await expect(run({ userId: editor }, "select public.request_ad_resume($1)", [id])).rejects.toThrow(/reached its approved cap/);
    await expect(launch(id)).rejects.toThrow(/reached its approved cap/);
  });

  it("stopping a waiting request returns it to draft", async () => {
    const id = await newCampaign();
    const appr = await request(id);
    expect((await one<{ s: string }>({ userId: editor }, "select public.request_ad_pause($1) as s", [id])).s).toBe("draft");
    expect((await approval(appr)).status).toBe("expired");
  });
});

describe("worker functions", () => {
  it("are for the service role only", async () => {
    const id = await newCampaign();
    for (const sql of [
      "select public.ads_record_launch($1, 'x', '{}', 1)",
      "select public.ads_record_pause($1, 'x')",
      "select public.ads_record_sync($1, 0)",
      "select public.ads_record_ids($1, 'x', '{}')",
      "select public.ads_record_dry_run($1, '[]', 'x')",
      "select public.enqueue_ads_job('ads_launch', $1, $1)",
    ]) {
      await expect(run({ userId: owner }, sql, [id])).rejects.toThrow(/permission denied/);
    }
    await expect(run({ userId: owner }, "update public.ad_campaign_drafts set spent_minor = 0 where id = $1", [id])).rejects.toThrow(/permission denied/);
  });

  it("a failed platform pause leaves the status and tells editors", async () => {
    const { id } = await liveCampaign();
    await run(svc, "select public.ads_record_pause($1, 'Meta token expired.', false, false)", [id]);
    expect((await campaign(id)).status).toBe("live");
    const n = await run(svc, "select title from public.notifications where workspace_id = $1 and kind = 'ads.pause_failed'", [ws]);
    expect(n.rows.length).toBeGreaterThan(0);
  });
});
