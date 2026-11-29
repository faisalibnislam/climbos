import { describe, expect, it } from "vitest";
import { syncStore, SyncStoppedError, type StoreSyncPort } from "./sync";

const order = (id: string, createdAt: string) => ({
  id,
  status: "completed",
  currency: "GBP",
  date_created_gmt: createdAt,
  customer_id: 1,
  billing: { email: "a@example.com" },
  discount_total: "0",
  shipping_total: "0",
  total_tax: "0",
  total: "10.00",
  line_items: [{ product_id: 1, variation_id: 0, name: "Mug", sku: null, quantity: 1, subtotal: "10.00", total: "10.00", price: 10 }],
});

const recent = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19);

function fakeFetch(status = 200) {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    const body = status !== 200 ? { code: "nope" } : url.includes("/orders") ? [order("1", recent)] : [];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

function port() {
  const calls: string[] = [];
  const p: StoreSyncPort = {
    secret: async () => ({ consumerKey: "ck", consumerSecret: "cs", siteUrl: "https://shop.example.com" }),
    saveSecret: async () => void calls.push("saveSecret"),
    upsertFacts: async (batch) => {
      calls.push("upsertFacts");
      return batch.length;
    },
    saveSettings: async () => void calls.push("saveSettings"),
    recordError: async (m) => void calls.push(`recordError:${m}`),
  };
  return { p, calls };
}

describe("syncStore", () => {
  it("writes facts, then the settings, and says what it did", async () => {
    const { p, calls } = port();
    const r = await syncStore({ provider: "woocommerce", settings: {}, apps: {}, port: p, http: { fetch: fakeFetch() } });
    expect(r).toMatchObject({ ok: true, orders: 1, partial: false });
    expect(calls).toEqual(["upsertFacts", "saveSettings"]);
  });

  it("stops before any write when the worker is shutting down, without recording an error", async () => {
    const { p, calls } = port();
    await expect(syncStore({ provider: "woocommerce", settings: {}, apps: {}, port: p, http: { fetch: fakeFetch() }, shouldStop: () => true })).rejects.toBeInstanceOf(SyncStoppedError);
    expect(calls).toEqual([]);
  });

  it("records a refused key on the connection and calls it permanent", async () => {
    const { p, calls } = port();
    const r = await syncStore({ provider: "woocommerce", settings: {}, apps: {}, port: p, http: { fetch: fakeFetch(401), maxRetries: 0 } });
    expect(r).toMatchObject({ ok: false, permanent: true, message: "WooCommerce stopped giving climbOS access. Disconnect it and connect again." });
    expect(calls).toEqual(["recordError:WooCommerce stopped giving climbOS access. Disconnect it and connect again."]);
  });

  it("asks for a reconnect when a Stripe App install has no platform key", async () => {
    const { p } = port();
    p.secret = async () => ({ stripeAccount: "acct_1" });
    const r = await syncStore({ provider: "stripe", settings: {}, apps: {}, port: p });
    expect(r).toMatchObject({ ok: false, permanent: true, message: "Stripe isn't available right now. Try again later." });
  });
});
