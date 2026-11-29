import { describe, expect, it } from "vitest";
import { fromMinor, STRIPE_VERSION, stripe } from "./stripe";
import { collect, scriptedFetch } from "./test-helpers";

const invoice = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  created: 1793520000, // 2026-11-01T08:00:00Z
  currency: "usd",
  status: "paid",
  customer: "cus_1",
  customer_email: "c@example.com",
  subtotal: 5000,
  total: 4950,
  tax: 450,
  total_discount_amounts: [{ amount: 500 }],
  charge: { id: "ch_inv", amount_refunded: 0, refunded: false },
  lines: {
    data: [
      {
        amount: 5000,
        quantity: 2,
        description: "2 × Pro plan",
        price: { id: "price_pro", product: "prod_pro", unit_amount: 2500 },
      },
    ],
  },
  ...extra,
});

const charge = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  created: 1793606400, // 2026-11-02T08:00:00Z
  currency: "usd",
  amount: 12000,
  amount_refunded: 0,
  refunded: false,
  status: "succeeded",
  customer: null,
  invoice: null,
  receipt_email: "d@example.com",
  billing_details: { email: null },
  description: "Consultation",
  metadata: {},
  ...extra,
});

describe("stripe connector", () => {
  it("converts minor units by currency exponent", () => {
    expect(fromMinor(1234, "usd")).toBe(12.34);
    expect(fromMinor(1234, "JPY")).toBe(1234);
    expect(fromMinor(1234, "kwd")).toBe(1.234);
  });

  it("turns invoices and standalone charges into orders, paginating and retrying", async () => {
    const f = scriptedFetch([
      { json: { data: [invoice("in_1"), invoice("in_zero", { total: 0 })], has_more: true } },
      { status: 503, json: { error: { message: "busy" } } },
      {
        json: {
          data: [
            invoice("in_2", {
              charge: { id: "ch_2", amount_refunded: 4950, refunded: true },
              customer: { id: "cus_2" },
            }),
            invoice("in_draft", { status: "draft" }),
          ],
          has_more: false,
        },
      },
      {
        json: {
          data: [
            charge("ch_inv", { invoice: "in_1" }),
            charge("ch_1", { metadata: { product_id: "svc_consult" }, amount_refunded: 2000 }),
            charge("ch_jpy", { currency: "jpy", amount: 5000, description: null, status: "pending" }),
          ],
          has_more: false,
        },
      },
    ]);
    const c = stripe({ secretKey: "rk_test_x", fetch: f.fetch, sleep: f.sleep });
    const orders = await collect(c.fetchOrders("2026-11-01T00:00:00Z"));

    expect(f.remaining()).toBe(0);
    expect(f.sleeps).toEqual([1000]);
    expect(f.calls[0]!.headers.authorization).toBe("Bearer rk_test_x");
    expect(f.calls[0]!.headers["stripe-version"]).toBe(STRIPE_VERSION);
    expect(f.calls[0]!.headers["stripe-account"]).toBeUndefined();
    const first = new URL(f.calls[0]!.url);
    expect(first.pathname).toBe("/v1/invoices");
    expect(first.searchParams.get("created[gte]")).toBe("1793491200");
    expect(first.searchParams.getAll("expand[]")).toEqual(["data.charge"]);
    expect(first.searchParams.get("starting_after")).toBeNull();
    expect(new URL(f.calls[2]!.url).searchParams.get("starting_after")).toBe("in_zero");
    expect(new URL(f.calls[3]!.url).pathname).toBe("/v1/charges");

    expect(orders.map((o) => o.id)).toEqual(["in_1", "in_2", "ch_1", "ch_jpy"]);
    expect(orders[0]).toEqual({
      id: "in_1",
      createdAt: "2026-11-01T08:00:00.000Z",
      customerId: "cus_1",
      email: "c@example.com",
      currency: "USD",
      subtotal: 50,
      discounts: 5,
      shipping: 0,
      tax: 4.5,
      refunds: 0,
      total: 49.5,
      lines: [
        { productId: "prod_pro", variantId: "price_pro", title: "2 × Pro plan", sku: null, quantity: 2, unitPrice: 25, unitCost: null },
      ],
      source: "stripe",
      status: "paid",
    });
    expect(orders[1]).toMatchObject({ customerId: "cus_2", refunds: 49.5, status: "refunded" });
    expect(orders[2]).toMatchObject({ total: 120, refunds: 20, status: "partially_refunded", email: "d@example.com" });
    expect(orders[2]!.lines[0]).toMatchObject({ productId: "svc_consult", title: "Consultation", unitPrice: 120 });
    expect(orders[3]).toMatchObject({ currency: "JPY", total: 5000, status: "pending" });
    expect(orders[3]!.lines[0]).toMatchObject({ productId: "one_off_payment", title: "One-off payment" });
  });

  it("maps products with their default price, and customers", async () => {
    const f = scriptedFetch([
      {
        json: {
          data: [
            {
              id: "prod_pro",
              name: "Pro plan",
              active: true,
              url: null,
              metadata: { cost: "6.5" },
              default_price: { unit_amount: 2500, currency: "usd", recurring: { interval: "month" } },
            },
            { id: "prod_old", name: "Old", active: false, url: "https://x.example", metadata: {}, default_price: null },
          ],
          has_more: false,
        },
      },
      { json: { data: [{ id: "cus_1", email: "c@example.com", created: 1793520000 }], has_more: false } },
    ]);
    const c = stripe({ secretKey: "rk_test_x", fetch: f.fetch, sleep: f.sleep });
    expect(await collect(c.fetchProducts())).toEqual([
      {
        id: "prod_pro",
        title: "Pro plan",
        type: "subscription",
        vendor: null,
        price: 25,
        cost: 6.5,
        inventory: null,
        url: null,
        status: "active",
        source: "stripe",
      },
      {
        id: "prod_old",
        title: "Old",
        type: null,
        vendor: null,
        price: null,
        cost: null,
        inventory: null,
        url: "https://x.example",
        status: "archived",
        source: "stripe",
      },
    ]);
    expect(new URL(f.calls[0]!.url).searchParams.getAll("expand[]")).toEqual(["data.default_price"]);
    expect(await collect(c.fetchCustomers("2026-11-01T00:00:00Z"))).toEqual([
      { id: "cus_1", email: "c@example.com", createdAt: "2026-11-01T08:00:00.000Z", ordersCount: 0, totalSpent: 0, source: "stripe" },
    ]);
  });
});

describe("stripe connector through the Stripe App", () => {
  it("reads the installed account with the platform key and a Stripe-Account header", async () => {
    const f = scriptedFetch([{ json: { object: "list", data: [], has_more: false } }]);
    await collect(stripe({ secretKey: "sk_test_platform", stripeAccount: "acct_123456789", fetch: f.fetch, sleep: f.sleep }).fetchProducts());
    expect(f.calls[0]!.headers.authorization).toBe("Bearer sk_test_platform");
    expect(f.calls[0]!.headers["stripe-account"]).toBe("acct_123456789");
  });
});
