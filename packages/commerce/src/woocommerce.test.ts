import { describe, expect, it } from "vitest";
import { woocommerce } from "./woocommerce";
import { collect, scriptedFetch } from "./test-helpers";

const wooOrder = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  status: "completed",
  currency: "gbp",
  date_created_gmt: "2026-11-01T09:30:00",
  customer_id: 7,
  billing: { email: "b@example.com" },
  discount_total: "2.00",
  shipping_total: "3.50",
  total_tax: "4.00",
  total: "25.50",
  line_items: [
    {
      product_id: 11,
      variation_id: 0,
      name: "Candle",
      sku: "C-1",
      quantity: 2,
      subtotal: "20.00",
      total: "18.00",
      price: 9,
      meta_data: [{ key: "_wc_cog_item_cost", value: "3.25" }],
    },
  ],
  refunds: [],
  ...extra,
});

const site = { siteUrl: "https://shop.example.com", consumerKey: "ck_abc", consumerSecret: "cs_def" };

describe("woocommerce connector", () => {
  it("refuses plain http sites", () => {
    expect(() => woocommerce({ ...site, siteUrl: "http://shop.example.com" })).toThrow(/HTTPS/);
  });

  it("refuses local and private store addresses, including over http", () => {
    for (const siteUrl of ["http://localhost:8080", "http://127.0.0.1", "https://localhost", "https://127.0.0.1", "https://10.0.0.5", "https://[::1]", "https://shop.internal", "https://shop.example.com:8443"]) {
      expect(() => woocommerce({ ...site, siteUrl }), siteUrl).toThrow();
    }
  });

  it("pages through orders with basic auth and retries a 429", async () => {
    const f = scriptedFetch([
      { status: 429, json: { code: "too_many" } },
      { json: [wooOrder(1)], headers: { "x-wp-totalpages": "2" } },
      {
        json: [
          wooOrder(2, {
            customer_id: 0,
            billing: { email: "" },
            refunds: [{ total: "-5.00" }],
            line_items: [
              { product_id: 12, variation_id: 99, name: "Soap", sku: "", quantity: 1, subtotal: "8.00", total: "8.00", price: 8 },
            ],
          }),
        ],
        headers: { "x-wp-totalpages": "2" },
      },
    ]);
    const c = woocommerce({ ...site, fetch: f.fetch, sleep: f.sleep });
    const orders = await collect(c.fetchOrders("2026-11-01T00:00:00Z"));

    expect(f.sleeps).toEqual([1000]);
    expect(f.remaining()).toBe(0);
    const u1 = new URL(f.calls[1]!.url);
    expect(u1.origin + u1.pathname).toBe("https://shop.example.com/wp-json/wc/v3/orders");
    expect(u1.searchParams.get("page")).toBe("1");
    expect(u1.searchParams.get("per_page")).toBe("100");
    expect(u1.searchParams.get("modified_after")).toBe("2026-11-01T00:00:00Z");
    expect(new URL(f.calls[2]!.url).searchParams.get("page")).toBe("2");
    expect(f.calls[1]!.headers.authorization).toBe(`Basic ${Buffer.from("ck_abc:cs_def").toString("base64")}`);

    expect(orders[0]).toEqual({
      id: "1",
      createdAt: "2026-11-01T09:30:00Z",
      customerId: "7",
      email: "b@example.com",
      currency: "GBP",
      subtotal: 20,
      discounts: 2,
      shipping: 3.5,
      tax: 4,
      refunds: 0,
      total: 25.5,
      lines: [
        { productId: "11", variantId: null, title: "Candle", sku: "C-1", quantity: 2, unitPrice: 10, unitCost: 3.25 },
      ],
      source: "woocommerce",
      status: "paid",
    });
    expect(orders[1]).toMatchObject({ customerId: null, email: null, refunds: 5, status: "partially_refunded" });
    expect(orders[1]!.lines[0]).toMatchObject({ variantId: "99", sku: null, unitCost: null });
  });

  it("stops on a short page without a total-pages header, and maps products", async () => {
    const f = scriptedFetch([
      {
        json: [
          {
            id: 11,
            name: "Candle",
            status: "publish",
            permalink: "https://shop.example.com/p/candle",
            price: "10.00",
            regular_price: "12.00",
            stock_quantity: 4,
            manage_stock: true,
            categories: [{ name: "Home" }],
            meta_data: [{ key: "_wc_cog_cost", value: "3.25" }],
          },
          {
            id: 12,
            name: "Soap",
            status: "draft",
            permalink: "",
            price: "",
            regular_price: "8.00",
            stock_quantity: null,
            manage_stock: false,
            cost_of_goods_sold: { total_value: 2 },
          },
        ],
      },
    ]);
    const c = woocommerce({ ...site, fetch: f.fetch, sleep: f.sleep });
    expect(await collect(c.fetchProducts())).toEqual([
      {
        id: "11",
        title: "Candle",
        type: "Home",
        vendor: null,
        price: 10,
        cost: 3.25,
        inventory: 4,
        url: "https://shop.example.com/p/candle",
        status: "active",
        source: "woocommerce",
      },
      {
        id: "12",
        title: "Soap",
        type: null,
        vendor: null,
        price: 8,
        cost: 2,
        inventory: null,
        url: null,
        status: "draft",
        source: "woocommerce",
      },
    ]);
    expect(f.calls).toHaveLength(1);
  });

  it("filters customers by last change", async () => {
    const f = scriptedFetch([
      {
        json: [
          { id: 1, email: "old@example.com", date_created_gmt: "2025-01-01T00:00:00", date_modified_gmt: "2025-02-01T00:00:00" },
          { id: 2, email: "new@example.com", date_created_gmt: "2026-11-05T00:00:00", date_modified_gmt: null },
        ],
      },
    ]);
    const c = woocommerce({ ...site, fetch: f.fetch, sleep: f.sleep });
    expect(await collect(c.fetchCustomers("2026-01-01T00:00:00Z"))).toEqual([
      { id: "2", email: "new@example.com", createdAt: "2026-11-05T00:00:00Z", ordersCount: 0, totalSpent: 0, source: "woocommerce" },
    ]);
  });
});
