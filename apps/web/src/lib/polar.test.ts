import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./supabase/admin", () => ({ createAdminClient: () => null }));
vi.mock("./platform-cache", () => ({ platformSettings: async () => ({}) }));

const polar = await import("./polar");

const WS = "3f2b6a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  delete process.env.POLAR_ACCESS_TOKEN;
  delete process.env.POLAR_SERVER;
});
afterEach(() => vi.unstubAllGlobals());

describe("verifyPolarWebhook", () => {
  const secret = "polar_whs_test_secret";
  const body = JSON.stringify({ type: "order.paid", data: { id: "ord_1" } });
  const now = new Date("2026-11-29T12:00:00Z");
  const ts = String(Math.floor(now.getTime() / 1000));

  it("accepts a valid signature, also among several", () => {
    const sig = polar.signPolarWebhook(secret, "msg_1", ts, body);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, now)).toBe(true);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: `v1,AAAA ${sig}` }, body, now)).toBe(true);
  });

  it("accepts both Polar schemes for a whsec_ secret", () => {
    const s = `whsec_${Buffer.from("k".repeat(24)).toString("base64")}`;
    // Standard Webhooks (endpoints from 2026-09-08): key is the base64 after whsec_.
    const std = polar.signPolarWebhook(s, "msg_1", ts, body, "standard");
    expect(polar.verifyPolarWebhook(s, { id: "msg_1", timestamp: ts, signature: std }, body, now)).toBe(true);
    // Legacy endpoints: key is the UTF-8 of the whole whsec_ string.
    const legacy = createHmac("sha256", Buffer.from(s, "utf8")).update(`msg_1.${ts}.${body}`).digest("base64");
    expect(polar.signPolarWebhook(s, "msg_1", ts, body, "legacy")).toBe(`v1,${legacy}`);
    expect(polar.verifyPolarWebhook(s, { id: "msg_1", timestamp: ts, signature: `v1,${legacy}` }, body, now)).toBe(true);
    expect(std).not.toBe(`v1,${legacy}`);
  });

  it("rejects a changed body, id, wrong secret, missing headers and old timestamps", () => {
    const sig = polar.signPolarWebhook(secret, "msg_1", ts, body);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: sig }, `${body} `, now)).toBe(false);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_2", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(polar.verifyPolarWebhook("other", { id: "msg_1", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: null }, body, now)).toBe(false);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: "abc", signature: sig }, body, now)).toBe(false);
    const later = new Date(now.getTime() + 6 * 60 * 1000);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, later)).toBe(false);
    const within = new Date(now.getTime() + 4 * 60 * 1000);
    expect(polar.verifyPolarWebhook(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, within)).toBe(true);
  });
});

describe("product map", () => {
  it("reads env first, then the platform setting, and ignores junk", () => {
    const map = polar.buildProductMap(
      { POLAR_PRODUCT_STARTER: "prod_s", POLAR_PRODUCT_CREDITS_1000: "prod_c1", POLAR_PRODUCT_PRO: "bad id!" },
      { plans: { starter: "prod_other", growth: "prod_g", pro: "prod_p" }, topups: { credits_5000: "prod_c5" } },
    );
    expect(map.plans).toEqual({ starter: "prod_s", growth: "prod_g", pro: "prod_p" });
    expect(map.topups).toEqual({ credits_1000: "prod_c1", credits_5000: "prod_c5" });
    expect(polar.planForProduct(map, "prod_g")).toBe("growth");
    expect(polar.planForProduct(map, "prod_zzz")).toBeUndefined();
    expect(polar.packForProduct(map, "prod_c5")?.credits).toBe(5000);
    expect(polar.packForProduct(map, null)).toBeUndefined();
  });
});

describe("payloads", () => {
  it("finds the workspace from metadata or the customer's external id", () => {
    expect(polar.workspaceFrom({ metadata: { workspace_id: WS } })).toBe(WS);
    expect(polar.workspaceFrom({ customer: { external_id: WS.toUpperCase() } })).toBe(WS);
    expect(polar.workspaceFrom({ metadata: { workspace_id: "not-a-uuid" } })).toBeNull();
  });

  it("reads a subscription and treats revoked as ended", () => {
    const data = {
      id: "sub_1",
      status: "active",
      product_id: "prod_s",
      customer_id: "cus_1",
      recurring_interval: "month",
      current_period_start: "2026-11-10T00:00:00Z",
      current_period_end: "2026-12-10T00:00:00Z",
      cancel_at_period_end: true,
      ends_at: "2026-12-10T00:00:00Z",
      modified_at: "2026-11-11T00:00:00Z",
    };
    const s = polar.parseSubscription("subscription.canceled", data)!;
    expect(s).toMatchObject({ subId: "sub_1", status: "active", cancelAtPeriodEnd: true, cancelAt: "2026-12-10T00:00:00.000Z", endedAt: null });
    const now = new Date("2026-11-20T00:00:00Z");
    const r = polar.parseSubscription("subscription.revoked", data, now)!;
    expect(r).toMatchObject({ status: "canceled", endedAt: now.toISOString() });
    expect(polar.parseSubscription("subscription.updated", { ...data, status: "weird" })).toBeNull();
    // Polar's newer statuses are kept (they grant no access in the database).
    expect(polar.parseSubscription("subscription.paused", { ...data, status: "paused" })?.status).toBe("paused");
    expect(polar.parseSubscription("subscription.updated", { ...data, status: "trial_ended" })?.status).toBe("trial_ended");
    expect(polar.SUBSCRIPTION_EVENTS).toContain("subscription.cycled");
  });

  it("reads orders and rejects bad JSON", () => {
    expect(polar.parseOrder({ id: "ord_1", product_id: "prod_c1", billing_reason: "purchase", customer: { id: "cus_1" } })).toEqual({
      orderId: "ord_1",
      productId: "prod_c1",
      billingReason: "purchase",
      customerId: "cus_1",
    });
    expect(polar.parsePolarEvent("{nope")).toBeNull();
    expect(polar.parsePolarEvent(JSON.stringify({ type: "order.paid", data: { id: "x" } }))?.type).toBe("order.paid");
  });

  it("reads the refunded share of an order", () => {
    expect(polar.refundedShare({ id: "ord_1", total_amount: 1000, refunded_amount: 250 })).toBe(0.25);
    expect(polar.refundedShare({ id: "ord_1", amount: 1000, refunded_amount: 2000 })).toBe(1);
    expect(polar.refundedShare({ id: "ord_1", refunded_amount: 300 })).toBe(1);
    expect(polar.refundedShare({ id: "ord_1", total_amount: 1000, refunded_amount: 0 })).toBeNull();
    expect(polar.refundedShare({ id: "ord_1" })).toBeNull();
  });
});

describe("REST calls", () => {
  it("never calls Polar without an access token", async () => {
    expect(polar.polarConfigured()).toBe(false);
    await expect(polar.createCheckout({ productId: "p", workspaceId: WS, successUrl: "https://x" })).rejects.toThrow(/isn't set up/);
    await expect(polar.createPortalLink({ workspaceId: WS })).rejects.toThrow(/isn't set up/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates a checkout on the sandbox by default, tagged with the workspace", async () => {
    process.env.POLAR_ACCESS_TOKEN = "polar_oat_test";
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "chk_1", url: "https://sandbox.polar.sh/checkout/chk_1" })));
    const out = await polar.createCheckout({ productId: "prod_s", workspaceId: WS, successUrl: "https://app/ok", customerEmail: "o@example.com" });
    expect(out.url).toContain("chk_1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://sandbox-api.polar.sh/v1/checkouts/");
    expect(init.headers.Authorization).toBe("Bearer polar_oat_test");
    expect(JSON.parse(init.body)).toMatchObject({ products: ["prod_s"], external_customer_id: WS, metadata: { workspace_id: WS } });
  });

  it("uses production only when asked, and hides error bodies", async () => {
    process.env.POLAR_ACCESS_TOKEN = "polar_oat_test";
    process.env.POLAR_SERVER = "production";
    fetchMock.mockResolvedValue(new Response("secret details", { status: 422 }));
    await expect(polar.createPortalLink({ polarCustomerId: "cus_1", workspaceId: WS })).rejects.toThrow("Polar answered 422.");
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.polar.sh/v1/customer-sessions/");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ customer_id: "cus_1" });
  });
});
