// Billing: Polar customers, subscriptions, webhook events and plan/top-up credits
// (supabase/migrations/20261129170000_billing.sql).
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

let db: PGlite;
let owner: string;
let viewer: string;
let outsider: string;
let ws: string;
let other: string;

type Tx = Parameters<Parameters<typeof as>[2]>[0];
const service = <T>(fn: (tx: Tx) => Promise<T>) => as(db, { role: "service_role" }, fn);
const one = async <T>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0];

const balance = (w: string) =>
  service(async (tx) => Number((await one<{ b: string }>(tx, "select coalesce(sum(delta), 0) as b from public.credit_ledger where workspace_id = $1", [w])).b));
const planOf = (w: string) => service(async (tx) => (await one<{ plan: string }>(tx, "select plan from public.workspaces where id = $1", [w])).plan);

type Sub = {
  sub?: string;
  plan?: string;
  status?: string;
  start?: string | null;
  end?: string | null;
  cancelAtPeriodEnd?: boolean;
  endedAt?: string | null;
  modified?: string | null;
  w?: string;
};
const apply = (s: Sub = {}) =>
  service(async (tx) =>
    (
      await one<{ p: string }>(
        tx,
        `select public.apply_subscription(
           ws => $1, sub_id => $2, plan_in => $3, status_in => $4, customer_id => 'cus_1', product_id_in => 'prod_x',
           interval_in => 'month', period_start => $5, period_end => $6, cancel_at_period_end_in => $7,
           ended_at_in => $8, modified_at_in => $9) as p`,
        [
          s.w ?? ws,
          s.sub ?? "sub_1",
          s.plan ?? "starter",
          s.status ?? "active",
          s.start === undefined ? "2026-11-10T00:00:00Z" : s.start,
          s.end === undefined ? "2026-12-10T00:00:00Z" : s.end,
          s.cancelAtPeriodEnd ?? false,
          s.endedAt ?? null,
          s.modified ?? null,
        ],
      )
    ).p,
  );

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "o@example.com");
  viewer = await createUser(db, "v@example.com");
  outsider = await createUser(db, "x@example.com");
  ws = await as(db, { userId: owner }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Acme', 'acme') as id")).id);
  // One team: an Admin owns the second workspace and "viewer" is a Member;
  // the outsider isn't on the team.
  const admin = await createUser(db, "a@example.com");
  await joinTeam(db, admin, "admin");
  await joinTeam(db, viewer, "member");
  other = await as(db, { userId: admin }, async (tx) => (await one<{ id: string }>(tx, "select public.create_workspace('Other', 'other') as id")).id);
});

beforeEach(async () => {
  await service(async (tx) => {
    await tx.query("delete from public.subscriptions");
    await tx.query("delete from public.billing_customers");
    await tx.query("delete from public.billing_events");
    await tx.query("delete from public.credit_ledger");
    await tx.query("update public.workspaces set plan = 'free', plan_free_until = null, suspended_at = null");
  });
});

describe("plan allowances", () => {
  it("seeds the placeholder monthly credits from plans.ts", async () => {
    const v = await service(async (tx) => (await one<{ value: Record<string, number> }>(tx, "select value from public.platform_settings where key = 'monthly_credits'")).value);
    expect(v).toEqual({ free: 0, starter: 1000, growth: 3000, pro: 10000, agency: 30000 });
  });
});

describe("apply_subscription", () => {
  it("moves the workspace to the plan, links the customer and grants the period's credits once", async () => {
    expect(await apply()).toBe("starter");
    expect(await planOf(ws)).toBe("starter");
    expect(await balance(ws)).toBe(1000);
    // The same state again (a webhook retry or subscription.updated) grants nothing more.
    await apply();
    expect(await balance(ws)).toBe(1000);
    const cust = await service(async (tx) => one<{ polar_customer_id: string }>(tx, "select polar_customer_id from public.billing_customers where workspace_id = $1", [ws]));
    expect(cust.polar_customer_id).toBe("cus_1");
  });

  it("grants again when a new period starts", async () => {
    await apply();
    await apply({ start: "2026-12-10T00:00:00Z", end: "2027-01-10T00:00:00Z" });
    expect(await balance(ws)).toBe(2000);
  });

  it("adds only the difference on an upgrade within a period", async () => {
    await apply({ plan: "starter" });
    await apply({ plan: "pro" });
    expect(await planOf(ws)).toBe("pro");
    expect(await balance(ws)).toBe(10000);
    // Downgrading and upgrading back in the same period adds nothing.
    await apply({ plan: "starter" });
    await apply({ plan: "pro" });
    expect(await balance(ws)).toBe(10000);
  });

  it("doesn't grant for trials or unpaid subscriptions", async () => {
    await apply({ status: "trialing" });
    expect(await planOf(ws)).toBe("starter");
    expect(await balance(ws)).toBe(0);
    await apply({ status: "past_due" });
    expect(await balance(ws)).toBe(0);
  });

  it("keeps the plan until a cancelled subscription ends, then goes back to free", async () => {
    await apply();
    await apply({ cancelAtPeriodEnd: true });
    expect(await planOf(ws)).toBe("starter");
    await apply({ status: "canceled", endedAt: "2026-12-10T00:00:00Z" });
    expect(await planOf(ws)).toBe("free");
  });

  it("keeps a plan staff gave for free while it lasts", async () => {
    await service((tx) => tx.query("update public.workspaces set plan = 'growth', plan_free_until = now() + interval '30 days' where id = $1", [ws]));
    await apply({ status: "canceled", endedAt: "2026-11-20T00:00:00Z" });
    expect(await planOf(ws)).toBe("growth");
  });

  it("ignores deliveries older than the stored state", async () => {
    await apply({ modified: "2026-11-12T00:00:00Z", status: "active" });
    await apply({ modified: "2026-11-11T00:00:00Z", status: "canceled", endedAt: "2026-11-11T00:00:00Z" });
    const s = await service(async (tx) => one<{ status: string }>(tx, "select status from public.subscriptions where id = 'sub_1'"));
    expect(s.status).toBe("active");
    expect(await planOf(ws)).toBe("starter");
  });

  it("keeps the first workspace linked when Polar reuses a customer", async () => {
    await apply();
    await apply({ w: other, sub: "sub_2" });
    const rows = await service(async (tx) => (await tx.query<{ workspace_id: string }>("select workspace_id from public.billing_customers")).rows);
    expect(rows.map((r) => r.workspace_id)).toEqual([ws]);
    expect(await planOf(other)).toBe("starter");
  });

  it("won't move a subscription to another workspace", async () => {
    await apply();
    await expect(apply({ w: other })).rejects.toThrow(/another workspace/);
  });

  it("writes an audit row for plan changes", async () => {
    await apply();
    const row = await service(async (tx) => one<{ n: string }>(tx, "select count(*) as n from public.audit_log where workspace_id = $1 and action = 'billing.plan_changed'", [ws]));
    expect(Number(row.n)).toBeGreaterThan(0);
  });
});

describe("grant_plan_credits", () => {
  it("is idempotent per period and does nothing on free or suspended workspaces", async () => {
    expect(await service(async (tx) => (await one<{ n: number }>(tx, "select public.grant_plan_credits($1, '2026-11') as n", [ws])).n)).toBe(0);
    await service((tx) => tx.query("update public.workspaces set plan = 'growth' where id = $1", [ws]));
    const grant = () => service(async (tx) => (await one<{ n: number }>(tx, "select public.grant_plan_credits($1, '2026-11') as n", [ws])).n);
    expect(await grant()).toBe(3000);
    expect(await grant()).toBe(0);
    await service((tx) => tx.query("update public.workspaces set suspended_at = now() where id = $1", [ws]));
    expect(await service(async (tx) => (await one<{ n: number }>(tx, "select public.grant_plan_credits($1, '2026-12') as n", [ws])).n)).toBe(0);
  });

  it("rejects a malformed period", async () => {
    await expect(service((tx) => tx.query("select public.grant_plan_credits($1, 'soon')", [ws]))).rejects.toThrow(/Period/);
  });
});

describe("add_topup_credits", () => {
  it("adds credits once per order", async () => {
    const add = () => service(async (tx) => (await one<{ n: number }>(tx, "select public.add_topup_credits($1, 'ord_1', 5000) as n", [ws])).n);
    expect(await add()).toBe(5000);
    expect(await add()).toBe(0);
    expect(await balance(ws)).toBe(5000);
  });

  it("rejects zero, negative and unknown workspaces", async () => {
    await expect(service((tx) => tx.query("select public.add_topup_credits($1, 'ord_2', 0)", [ws]))).rejects.toThrow(/positive/);
    await expect(service((tx) => tx.query("select public.add_topup_credits($1, 'ord_2', -5)", [ws]))).rejects.toThrow(/positive/);
    await expect(
      service((tx) => tx.query("select public.add_topup_credits('00000000-0000-0000-0000-000000000000', 'ord_2', 5)")),
    ).rejects.toThrow(/not found/);
  });
});

describe("refresh_plan_credits", () => {
  it("grants staff-set plans by calendar month and active subscriptions by their period, once", async () => {
    await service((tx) => tx.query("update public.workspaces set plan = 'pro' where id = $1", [other]));
    await service(async (tx) => {
      await tx.query(
        `insert into public.subscriptions (id, workspace_id, plan, status, current_period_start)
         values ('sub_9', $1, 'starter', 'active', now() - interval '3 days')`,
        [ws],
      );
      await tx.query("update public.workspaces set plan = 'starter' where id = $1", [ws]);
    });
    const run = () => service(async (tx) => (await one<{ n: number }>(tx, "select public.refresh_plan_credits() as n")).n);
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    expect(await balance(ws)).toBe(1000);
    expect(await balance(other)).toBe(10000);
  });

  it("skips past-due subscriptions and expired free plans", async () => {
    await service(async (tx) => {
      await tx.query(
        "insert into public.subscriptions (id, workspace_id, plan, status, current_period_start) values ('sub_8', $1, 'starter', 'past_due', now())",
        [ws],
      );
      await tx.query("update public.workspaces set plan = 'starter' where id = $1", [ws]);
      await tx.query("update public.workspaces set plan = 'pro', plan_free_until = now() - interval '1 day' where id = $1", [other]);
    });
    expect(await service(async (tx) => (await one<{ n: number }>(tx, "select public.refresh_plan_credits() as n")).n)).toBe(0);
  });
});

describe("billing events", () => {
  it("tells a retry of a processed event apart from a new or unfinished one", async () => {
    const rec = () => service(async (tx) => (await one<{ ok: boolean }>(tx, "select public.record_billing_event('evt_1', 'order.paid', $1, '{}') as ok", [ws])).ok);
    expect(await rec()).toBe(true);
    expect(await rec()).toBe(true); // not finished yet: handle again
    await service((tx) => tx.query("select public.finish_billing_event('evt_1')"));
    expect(await rec()).toBe(false);
  });
});

describe("access", () => {
  it("lets everyone on the team read billing, and nobody else", async () => {
    await apply();
    const read = (userId: string) =>
      as(db, { userId }, async (tx) => ({
        subs: (await tx.query("select id from public.subscriptions")).rows.length,
        customers: (await tx.query("select workspace_id from public.billing_customers")).rows.length,
      }));
    const all = await read(owner);
    expect(all.subs).toBeGreaterThan(0);
    expect(await read(viewer)).toEqual(all);
    expect(await read(outsider)).toEqual({ subs: 0, customers: 0 });
  });

  it("keeps billing events away from signed-in users and anon", async () => {
    await expect(as(db, { userId: owner }, (tx) => tx.query("select * from public.billing_events"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select * from public.subscriptions"))).rejects.toThrow(/permission denied/);
  });

  it("only lets the service role write", async () => {
    await expect(
      as(db, { userId: owner }, (tx) =>
        tx.query("insert into public.subscriptions (id, workspace_id, plan, status) values ('s', $1, 'pro', 'active')", [ws]),
      ),
    ).rejects.toThrow(/permission denied/);
    for (const sql of [
      "select public.grant_plan_credits($1, '2026-11')",
      "select public.add_topup_credits($1, 'o', 10)",
      "select public.apply_subscription($1, 's', 'pro', 'active')",
      "select public.record_billing_event('e', 't', $1)",
      "select public.sync_workspace_plan($1)",
    ]) {
      await expect(as(db, { userId: owner }, (tx) => tx.query(sql, [ws]))).rejects.toThrow(/permission denied/);
    }
    await expect(as(db, { userId: owner }, (tx) => tx.query("select public.refresh_plan_credits()"))).rejects.toThrow(/permission denied/);
    await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.refresh_plan_credits()"))).rejects.toThrow(/permission denied/);
  });
});
