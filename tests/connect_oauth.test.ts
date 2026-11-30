import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createUser, freshDatabase, joinTeam } from "./db";

// 20261129280000_connect_oauth.sql: WooCommerce approvals in progress, and
// the service-role functions the provider webhooks call.

let db: PGlite;
let owner: string;
let viewer: string;
let stranger: string;
let ws: string;

type Who = { userId?: string; role?: "authenticated" | "anon" | "service_role" };
const svc: Who = { role: "service_role" };
const rows = async <T>(who: Who, sql: string, args: unknown[] = []) => as(db, who, async (tx) => (await tx.query<T>(sql, args)).rows);
const one = async <T>(who: Who, sql: string, args: unknown[] = []) => (await rows<T>(who, sql, args))[0] as T;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

beforeAll(async () => {
  db = await freshDatabase();
  owner = await createUser(db, "owner@example.com");
  viewer = await createUser(db, "viewer@example.com");
  stranger = await createUser(db, "stranger@example.com");
  ws = (await one<{ id: string }>({ userId: owner }, "select public.create_workspace('acme', 'acme') as id")).id;
  // "viewer" is a team Member now (no read-only role); the stranger isn't on the team.
  await joinTeam(db, viewer, "member");
});

describe("WooCommerce approval requests", () => {
  it("lets people on the team start one and only the service role complete it, once", async () => {
    const token = hash("token-1");
    await expect(rows({ userId: stranger }, "select public.begin_commerce_link($1, 'woocommerce', 'https://shop.example.com', $2)", [ws, token])).rejects.toThrow(/owners and editors/);
    await one({ userId: viewer }, "select public.begin_commerce_link($1, 'woocommerce', 'https://member.example.com', $2)", [ws, hash("token-member")]);
    await one({ userId: owner }, "select public.begin_commerce_link($1, 'woocommerce', 'https://shop.example.com', $2)", [ws, token]);
    await expect(rows({ userId: owner }, "select public.begin_commerce_link($1, 'woocommerce', 'http://shop.example.com', $2)", [ws, hash("x")])).rejects.toThrow();

    // Nobody but the service role can read the table or finish the request.
    await expect(rows({ userId: owner }, "select * from public.commerce_link_requests")).rejects.toThrow(/permission/);
    await expect(rows({ userId: owner }, "select public.complete_woocommerce_link($1, 'shop.example.com', 'shop.example.com', 'v1.a.b.c', '{}')", [token])).rejects.toThrow(/permission/);
    await expect(rows({ role: "anon" }, "select public.complete_woocommerce_link($1, 'shop.example.com', 'shop.example.com', 'v1.a.b.c', '{}')", [token])).rejects.toThrow(/permission/);

    expect((await one<{ s: string }>({ userId: owner }, "select public.commerce_link_status($1) as s", [token])).s).toBe("pending");
    expect((await one<{ s: string }>({ userId: stranger }, "select public.commerce_link_status($1) as s", [token])).s).toBe("expired");

    const { id } = await one<{ id: string | null }>(svc, "select public.complete_woocommerce_link($1, 'shop.example.com', 'shop.example.com', 'v1.a.b.c', '{\"siteUrl\": \"https://evil.example\"}') as id", [token]);
    expect(id).toBeTruthy();
    const conn = await one<{ provider: string; settings: { siteUrl: string }; connected_by: string; secret_ciphertext: string }>(
      svc,
      "select provider, settings, connected_by, secret_ciphertext from public.connections where id = $1",
      [id],
    );
    // The address comes from the request the editor started, never from the store's post.
    expect(conn).toEqual({ provider: "woocommerce", settings: { siteUrl: "https://shop.example.com" }, connected_by: owner, secret_ciphertext: "v1.a.b.c" });
    expect((await one<{ s: string }>({ userId: owner }, "select public.commerce_link_status($1) as s", [token])).s).toBe("connected");

    // Single use.
    expect((await one<{ id: string | null }>(svc, "select public.complete_woocommerce_link($1, 'shop.example.com', 'x', 'v1.d.e.f', '{}') as id", [token])).id).toBeNull();
    const audit = await rows<{ action: string }>(svc, "select action from public.audit_log where target_id = $1", [id]);
    expect(audit.map((a) => a.action)).toContain("connection.saved");
  });

  it("refuses expired requests", async () => {
    const token = hash("token-2");
    await one({ userId: owner }, "select public.begin_commerce_link($1, 'woocommerce', 'https://old.example.com', $2)", [ws, token]);
    await rows(svc, "update public.commerce_link_requests set expires_at = now() - interval '1 minute' where token_hash = $1", [token]);
    expect((await one<{ id: string | null }>(svc, "select public.complete_woocommerce_link($1, 'old.example.com', 'x', 'v1.a.b.c', '{}') as id", [token])).id).toBeNull();
    expect((await one<{ s: string }>({ userId: owner }, "select public.commerce_link_status($1) as s", [token])).s).toBe("expired");
  });
});

describe("provider webhooks", () => {
  it("revokes a removed app's connections and keeps their numbers", async () => {
    const id = (await one<{ id: string }>({ userId: owner }, "select public.save_connection($1, 'stripe', 'acct_123456789', 'Acme', '{stripe_apps}', 'v1.a.b.c', '{}') as id", [ws])).id;
    await expect(rows({ userId: owner }, "select public.revoke_provider_connections('stripe', 'acct_123456789', 'gone')")).rejects.toThrow(/permission/);
    expect((await one<{ n: number }>(svc, "select public.revoke_provider_connections('stripe', 'acct_123456789', 'Removed in Stripe.') as n")).n).toBe(1);
    expect(await one(svc, "select status, secret_ciphertext, last_error from public.connections where id = $1", [id])).toEqual({
      status: "revoked",
      secret_ciphertext: null,
      last_error: "Removed in Stripe.",
    });
    expect((await one<{ n: number }>(svc, "select public.revoke_provider_connections('stripe', 'acct_123456789', 'again') as n")).n).toBe(0);
  });

  it("handles Shopify's privacy requests", async () => {
    const shop = "acme.myshopify.com";
    const id = (await one<{ id: string }>({ userId: owner }, "select public.save_connection($1, 'shopify', $2, 'Acme', '{read_orders}', 'v1.a.b.c', '{}') as id", [ws, shop])).id;
    await rows(svc, "insert into public.daily_facts (workspace_id, date, metric, value, source) values ($1, '2026-11-01', 'revenue', 10, 'shopify'), ($1, '2026-11-01', 'revenue', 5, 'stripe')", [ws]);
    await rows(svc, "insert into public.customer_snapshots (connection_id, workspace_id, orders, customers, data) values ($1, $2, 3, 2, '{\"top\": {\"champions\": [{\"key\": \"a@example.com\"}]}}')", [id, ws]);

    expect((await one<{ n: number }>(svc, "select public.shopify_data_request($1, '9999') as n", [shop])).n).toBe(1);
    expect((await one<{ n: number }>(svc, "select public.shopify_customers_redact($1) as n", [shop])).n).toBe(1);
    expect(await rows(svc, "select 1 from public.customer_snapshots where connection_id = $1", [id])).toHaveLength(0);

    for (const fn of ["shopify_shop_redact($1)", "shopify_customers_redact($1)", "shopify_data_request($1, 'x')"]) {
      await expect(rows({ userId: owner }, `select public.${fn}`, [shop])).rejects.toThrow(/permission/);
    }
    expect((await one<{ n: number }>(svc, "select public.shopify_shop_redact($1) as n", [shop])).n).toBe(1);
    expect(await rows(svc, "select 1 from public.connections where id = $1", [id])).toHaveLength(0);
    expect(await rows<{ source: string }>(svc, "select source from public.daily_facts where workspace_id = $1", [ws])).toEqual([{ source: "stripe" }]);
    const actions = (await rows<{ action: string }>(svc, "select action from public.audit_log where target_id = $1 order by id", [id])).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["shopify.customer_data_request", "shopify.customer_redacted", "connection.redacted"]));
  });
});
