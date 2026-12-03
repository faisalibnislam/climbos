import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase } from "./db";

// 20261129210000_ads_connect.sql: OAuth ad connections can't be removed or
// unlinked while a campaign on them is approved or live.

let db: PGlite;
let owner: string;
let editor: string;
let ws: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };
const one = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows[0] as T);
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));
const future = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();
const CREATIVES = JSON.stringify([{ headlines: ["Oak tables", "Made in Leeds", "Free delivery"], descriptions: ["Solid oak.", "Order today."], primaryTexts: ["Spring sale"] }]);

const newWorkspace = (userId: string, slug: string) =>
  as(db, { userId }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace($1, $1) as id", [slug])).rows[0]!.id);

async function connectedAccount(workspace: string, externalId: string, who = editor) {
  // Ad sign-ins are owner-only; the workspace's owner connects, editors manage accounts.
  const connector = who === editor ? owner : who;
  const conn = (
    await one<{ id: string }>({ userId: connector }, "select public.save_connection($1, 'meta_ads', $2, 'Sam', '{ads_management}', 'v1.a.b.c', '{}') as id", [workspace, `user-${externalId}`])
  ).id;
  const account = (
    await one<{ id: string }>(
      { userId: who },
      "insert into public.ad_accounts (workspace_id, platform, connection_id, external_account_id, name, currency, time_zone, settings) values ($1, 'meta', $2, $3, 'Main', 'GBP', 'Europe/London', '{\"page_id\": \"900001\"}') returning id",
      [workspace, conn, externalId],
    )
  ).id;
  return { conn, account };
}

async function liveCampaign(workspace: string, account: string, who = editor, approver = owner) {
  const id = (
    await one<{ id: string }>(
      { userId: who },
      `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, objective, audience, creatives, landing_url, currency,
         daily_budget_minor, lifetime_cap_minor, start_at, end_at, created_by)
       values ($1, $2, 'Spring sale', 'traffic', '{"countries": ["GB"]}', $3, 'https://shop.example.com', 'GBP', 2000, 30000, $4, $5, $6) returning id`,
      [workspace, account, CREATIVES, future(1), future(30), who],
    )
  ).id;
  const appr = (await one<{ id: string }>({ userId: who }, "select public.request_ad_campaign_launch($1) as id", [id])).id;
  await run({ userId: approver }, "select public.decide_approval($1, true)", [appr]);
  await run(svc, "select public.ads_record_launch($1, '120000001', '{\"adset\": \"2\"}', 2000)", [id]);
  return id;
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  editor = await createUser(db, "e@example.com");
  ws = await newWorkspace(owner, "acme");
  await run(svc, "insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')", [ws, editor]);
  await run({ userId: owner }, "select public.set_ad_spend_cap($1, 100000, 'GBP')", [ws]);
});

describe("ad connections", () => {
  it("links a connected account and disconnects freely when nothing is live", async () => {
    const { conn, account } = await connectedAccount(ws, "111111");
    await run({ userId: editor }, "update public.ad_accounts set connection_id = null where id = $1", [account]);
    await run({ userId: editor }, "update public.ad_accounts set connection_id = $2 where id = $1", [account, conn]);
    // Only owners remove ad sign-ins (migration 20261129320000).
    expect((await run({ userId: editor }, "delete from public.connections where id = $1 returning id", [conn])).rows).toHaveLength(0);
    await run({ userId: owner }, "delete from public.connections where id = $1", [conn]);
    expect((await one<{ connection_id: string | null }>(svc, "select connection_id from public.ad_accounts where id = $1", [account])).connection_id).toBeNull();
  });

  it("refuses to disconnect or unlink while a campaign is live, and allows it once paused", async () => {
    const { conn, account } = await connectedAccount(ws, "222222");
    const id = await liveCampaign(ws, account);
    await expect(run({ userId: owner }, "delete from public.connections where id = $1", [conn])).rejects.toThrow(/Pause or end live ad campaigns/);
    await expect(run(svc, "delete from public.connections where id = $1", [conn])).rejects.toThrow(/Pause or end live ad campaigns/);
    await expect(run({ userId: editor }, "update public.ad_accounts set connection_id = null where id = $1", [account])).rejects.toThrow(/Pause or end live ad campaigns/);
    // Reconnecting (a new connection of the same provider) is fine.
    // Ad account sign-ins are owner-only (migration 20261129320000).
    await expect(run({ userId: editor }, "select public.save_connection($1, 'meta_ads', 'user-new', 'Sam', '{}', 'v1.a.b.c', '{}')", [ws])).rejects.toThrow(/Owner or Admin/);
    const other = (await one<{ id: string }>({ userId: owner }, "select public.save_connection($1, 'meta_ads', 'user-new', 'Sam', '{}', 'v1.a.b.c', '{}') as id", [ws])).id;
    await run({ userId: editor }, "update public.ad_accounts set connection_id = $2 where id = $1", [account, other]);
    await run({ userId: editor }, "update public.ad_accounts set connection_id = $2 where id = $1", [account, conn]);

    await run(svc, "update public.ad_campaign_drafts set status = 'paused' where id = $1", [id]);
    await run({ userId: owner }, "delete from public.connections where id = $1", [conn]);
  });

  it("doesn't block other providers or deleting the workspace", async () => {
    const other = await newWorkspace(owner, "other");
    await connectedAccount(other, "333333", owner);
    const g = (await one<{ id: string }>({ userId: owner }, "select public.save_connection($1, 'google', 'a@example.com', 'a', '{}', 'v1.a.b.c', '{}') as id", [other])).id;
    await run({ userId: owner }, "delete from public.connections where id = $1", [g]);
    await run(svc, "delete from public.workspaces where id = $1", [other]);
    expect((await one<{ n: number }>(svc, "select count(*)::int as n from public.connections where workspace_id = $1", [other])).n).toBe(0);
  });

  it("keeps the helper away from people", async () => {
    await expect(run({ userId: editor }, "select public.ad_connection_in_use(gen_random_uuid())")).rejects.toThrow(/permission denied/);
  });
});
