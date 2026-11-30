// Totals the Grow pages read in one call (supabase/migrations/20261201010000_grow_totals.sql):
// partner money and clicks, and ad campaign results, summed in the database so
// they stay right past PostgREST's 1,000-row cap (docs/code-audit.md A11, A23).
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let rival: string;
let outsider: string;
let ws: string;
let rivalWs: string;
let partner: string;
let quiet: string;
let campaigns: string[];

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };
const rows = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const run = (who: Who, sql: string, args: unknown[] = []) => as(db, who, (tx) => tx.query(sql, args));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  rival = await createUser(db, "r@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Acme','acme') as id")).rows[0]!.id);
  // The owner's first workspace made them the team's Owner; the rival is an Admin on the same team, the outsider on none.
  await joinTeam(db, rival, "admin");
  rivalWs = await as(db, { userId: rival }, async (tx) => (await tx.query<{ id: string }>("select public.create_workspace('Rival','rival') as id")).rows[0]!.id);
  [partner, quiet] = (
    await rows<{ id: string }>(svc, "insert into public.partners (workspace_id, name, kind) values ($1, 'Jo Creates', 'creator'), ($1, 'Quiet Sam', 'affiliate') returning id", [ws])
  ).map((r) => r.id) as [string, string];

  // 1,200 links with 2 clicks each, and 1,500 ledger rows: 1,400 sales of £10, 100 payouts of £5.
  await run(svc, "insert into public.tracked_links (workspace_id, code, destination, partner_id, clicks) select $1, 'jo-' || g, 'https://acme.example/' || g, $2, 2 from generate_series(1, 1200) g", [ws, partner]);
  await run(
    svc,
    `insert into public.commissions (workspace_id, partner_id, amount_cents, kind, reference)
     select $1, $2, case when g <= 1400 then 1000 else -500 end, case when g <= 1400 then 'sale' else 'payout' end, 'ref-' || g
     from generate_series(1, 1500) g`,
    [ws, partner],
  );

  // 10 campaigns, each with 30 days of 4 metrics: 1,200 fact rows, 28 days of them in the window.
  const account = (
    await rows<{ id: string }>(svc, "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency) values ($1, 'meta', '123456789', 'Acme ads', 'GBP') returning id", [ws])
  )[0]!.id;
  campaigns = (
    await rows<{ id: string }>(
      svc,
      `insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at, status, platform_campaign_id)
       select $1, $2, 'Campaign ' || g, 'GBP', 1000, 100000, now() - interval '40 days', now() + interval '10 days', 'draft', (900000 + g)::text
       from generate_series(1, 10) g returning id`,
      [ws, account],
    )
  ).map((r) => r.id);
  await run(
    svc,
    `insert into public.daily_facts (workspace_id, date, metric, dimension, value, source)
     select $1, current_date - d, m.metric, 'campaign:' || (900000 + g), m.value, 'meta_ads'
     from generate_series(1, 10) g, generate_series(0, 29) d,
       (values ('ad_spend', 2.5), ('clicks', 10), ('conversions', 1), ('revenue', 7.5)) m(metric, value)`,
    [ws],
  );
});

describe("partner_totals", () => {
  it("sums clicks and money over more than 1,000 rows", async () => {
    const out = await rows<{ partner_id: string; clicks: string; earned_cents: string; paid_cents: string; balance_cents: string }>(
      { userId: owner },
      "select * from public.partner_totals($1) order by clicks desc",
      [ws],
    );
    const jo = out.find((r) => r.partner_id === partner)!;
    expect(Number(jo.clicks)).toBe(2400);
    expect(Number(jo.earned_cents)).toBe(1_400_000);
    expect(Number(jo.paid_cents)).toBe(50_000);
    expect(Number(jo.balance_cents)).toBe(1_350_000);
    // A partner with nothing yet still gets a row of zeros.
    const sam = out.find((r) => r.partner_id === quiet)!;
    expect([sam.clicks, sam.earned_cents, sam.paid_cents, sam.balance_cents].map(Number)).toEqual([0, 0, 0, 0]);
  });

  it("refuses people outside the workspace", async () => {
    await expect(rows({ userId: outsider }, "select * from public.partner_totals($1)", [ws])).rejects.toThrow(/Workspace not found/);
    await expect(rows({ role: "anon" }, "select * from public.partner_totals($1)", [ws])).rejects.toThrow(/permission denied/);
    expect(await rows({ userId: rival }, "select * from public.partner_totals($1)", [rivalWs])).toEqual([]);
  });
});

describe("ad_campaign_totals", () => {
  it("sums each campaign's last 28 days over more than 1,000 fact rows", async () => {
    const since = (await rows<{ d: string }>(svc, "select (current_date - 27)::text as d"))[0]!.d;
    const out = await rows<{ campaign_id: string; spend: string; clicks: string; conversions: string; revenue: string; impressions: string }>(
      { userId: owner },
      "select * from public.ad_campaign_totals($1, $2::date)",
      [ws, since],
    );
    expect(out).toHaveLength(10);
    for (const r of out) {
      expect(campaigns).toContain(r.campaign_id);
      expect(Number(r.spend)).toBe(70);
      expect(Number(r.clicks)).toBe(280);
      expect(Number(r.conversions)).toBe(28);
      expect(Number(r.revenue)).toBe(210);
      expect(Number(r.impressions)).toBe(0);
    }
  });

  it("refuses people outside the workspace", async () => {
    await expect(rows({ userId: outsider }, "select * from public.ad_campaign_totals($1, current_date - 27)", [ws])).rejects.toThrow(/Workspace not found/);
  });
});

describe("ad_campaign_days", () => {
  it("lists one campaign's days, newest first, with the metrics side by side", async () => {
    const out = await rows<{ day: string; spend: string; clicks: string }>({ userId: owner }, "select day::text, spend, clicks from public.ad_campaign_days($1, 14)", [campaigns[0]]);
    expect(out).toHaveLength(14);
    expect(out[0]!.day > out[13]!.day).toBe(true);
    expect(out.every((r) => Number(r.spend) === 2.5 && Number(r.clicks) === 10)).toBe(true);
  });

  it("refuses people outside the campaign's workspace", async () => {
    await expect(rows({ userId: outsider }, "select * from public.ad_campaign_days($1)", [campaigns[0]])).rejects.toThrow(/Campaign not found/);
  });
});
