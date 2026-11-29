import { describe, expect, it } from "vitest";
import { shopify } from "./shopify";
import { collect, scriptedFetch } from "./test-helpers";

const money = (amount: string, currencyCode = "USD") => ({ shopMoney: { amount, currencyCode } });
const cost = (available: number, requested = 200) => ({
  cost: {
    requestedQueryCost: requested,
    actualQueryCost: requested,
    throttleStatus: { maximumAvailable: 2000, currentlyAvailable: available, restoreRate: 100 },
  },
});
const line = (title: string, productId: string | null, price: string, qty: number, unitCost: string | null) => ({
  quantity: qty,
  sku: `SKU-${title}`,
  title,
  product: productId ? { id: productId } : null,
  variant: { id: `${productId}-v`, inventoryItem: { unitCost: unitCost ? { amount: unitCost } : null } },
  originalUnitPriceSet: money(price),
});
const order = (id: string, extra: Record<string, unknown>, lines: unknown[], hasNextLines = false) => ({
  id,
  createdAt: "2026-11-01T10:00:00Z",
  cancelledAt: null,
  displayFinancialStatus: "PAID",
  email: "a@example.com",
  customer: { id: "gid://shopify/Customer/1" },
  subtotalPriceSet: money("36.00"),
  totalDiscountsSet: money("4.00"),
  totalShippingPriceSet: money("5.00"),
  totalTaxSet: money("3.00"),
  totalRefundedSet: money("0.00"),
  totalPriceSet: money("44.00"),
  lineItems: { pageInfo: { hasNextPage: hasNextLines, endCursor: hasNextLines ? "l1" : null }, nodes: lines },
  ...extra,
});

describe("shopify connector", () => {
  it("rejects a shop that isn't a myshopify.com domain", () => {
    expect(() => shopify({ shop: "evil.example.com", accessToken: "t" })).toThrow(/myshopify/);
  });

  it("paginates orders and line items, waits out THROTTLED and 429", async () => {
    const f = scriptedFetch([
      // 1. throttled: needs 500, has 100, restores 100/s -> wait 4000ms
      {
        json: { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: cost(100, 500) },
      },
      // 2. first page of orders, one order with more line items to fetch
      {
        json: {
          data: {
            orders: {
              pageInfo: { hasNextPage: true, endCursor: "c1" },
              nodes: [order("gid://shopify/Order/1", {}, [line("Mug", "gid://shopify/Product/1", "10.00", 2, "4.00")], true)],
            },
          },
          extensions: cost(1800),
        },
      },
      // 3. remaining line items of order 1; bucket low (50 < 200) -> proactive wait 1500ms
      {
        json: {
          data: {
            order: {
              lineItems: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [line("Tee", "gid://shopify/Product/2", "20.00", 1, null)],
              },
            },
          },
          extensions: cost(50),
        },
      },
      // 4. HTTP 429 with Retry-After: 2
      { status: 429, headers: { "retry-after": "2" }, json: { errors: "Too many requests" } },
      // 5. second page: a cancelled order whose product was deleted
      {
        json: {
          data: {
            orders: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                order(
                  "gid://shopify/Order/2",
                  { cancelledAt: "2026-11-02T00:00:00Z", displayFinancialStatus: "REFUNDED", email: "", customer: null },
                  [line("Old", null, "5.00", 1, null)],
                ),
              ],
            },
          },
          extensions: cost(1900),
        },
      },
    ]);
    const c = shopify({ shop: "demo.myshopify.com", accessToken: "shpat_x", fetch: f.fetch, sleep: f.sleep });
    const orders = await collect(c.fetchOrders("2026-11-01T00:00:00Z"));

    expect(f.remaining()).toBe(0);
    expect(f.sleeps).toEqual([4000, 1500, 2000]);
    expect(f.calls[0]!.url).toBe("https://demo.myshopify.com/admin/api/2025-10/graphql.json");
    expect(f.calls[0]!.headers["x-shopify-access-token"]).toBe("shpat_x");
    expect(f.calls[0]!.body.variables).toEqual({ query: "updated_at:>='2026-11-01T00:00:00Z'", cursor: null });
    expect(f.calls[2]!.body.variables).toEqual({ id: "gid://shopify/Order/1", cursor: "l1" });
    expect(f.calls[4]!.body.variables.cursor).toBe("c1");

    expect(orders).toHaveLength(2);
    expect(orders[0]).toEqual({
      id: "gid://shopify/Order/1",
      createdAt: "2026-11-01T10:00:00Z",
      customerId: "gid://shopify/Customer/1",
      email: "a@example.com",
      currency: "USD",
      subtotal: 40,
      discounts: 4,
      shipping: 5,
      tax: 3,
      refunds: 0,
      total: 44,
      lines: [
        {
          productId: "gid://shopify/Product/1",
          variantId: "gid://shopify/Product/1-v",
          title: "Mug",
          sku: "SKU-Mug",
          quantity: 2,
          unitPrice: 10,
          unitCost: 4,
        },
        {
          productId: "gid://shopify/Product/2",
          variantId: "gid://shopify/Product/2-v",
          title: "Tee",
          sku: "SKU-Tee",
          quantity: 1,
          unitPrice: 20,
          unitCost: null,
        },
      ],
      source: "shopify",
      status: "paid",
    });
    expect(orders[1]).toMatchObject({ status: "cancelled", email: null, customerId: null });
    expect(orders[1]!.lines[0]!.productId).toBe("deleted:Old");
  });

  it("gives up after maxRetries when still throttled", async () => {
    const throttled = {
      json: { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: cost(0, 100) },
    };
    const f = scriptedFetch([throttled, throttled, throttled]);
    const c = shopify({ shop: "demo.myshopify.com", accessToken: "t", fetch: f.fetch, sleep: f.sleep, maxRetries: 2 });
    await expect(collect(c.fetchProducts())).rejects.toThrow(/throttled/i);
  });

  it("maps products and customers", async () => {
    const f = scriptedFetch([
      {
        json: {
          data: {
            products: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Product/1",
                  title: "Mug",
                  productType: "Kitchen",
                  vendor: "Acme",
                  status: "ACTIVE",
                  onlineStoreUrl: "https://demo.com/products/mug",
                  totalInventory: 12,
                  tracksInventory: true,
                  variants: { nodes: [{ price: "10.00", inventoryItem: { unitCost: { amount: "4.00" } } }] },
                },
                {
                  id: "gid://shopify/Product/2",
                  title: "Gift card",
                  productType: "",
                  vendor: "",
                  status: "DRAFT",
                  onlineStoreUrl: null,
                  totalInventory: 0,
                  tracksInventory: false,
                  variants: { nodes: [{ price: "25.00", inventoryItem: null }] },
                },
              ],
            },
          },
          extensions: cost(1900),
        },
      },
      {
        json: {
          data: {
            customers: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "gid://shopify/Customer/1",
                  createdAt: "2026-01-01T00:00:00Z",
                  numberOfOrders: "3",
                  defaultEmailAddress: { emailAddress: "a@example.com" },
                  amountSpent: { amount: "120.50", currencyCode: "USD" },
                },
              ],
            },
          },
          extensions: cost(1900),
        },
      },
    ]);
    const c = shopify({ shop: "demo.myshopify.com", accessToken: "t", fetch: f.fetch, sleep: f.sleep });
    expect(await collect(c.fetchProducts())).toEqual([
      {
        id: "gid://shopify/Product/1",
        title: "Mug",
        type: "Kitchen",
        vendor: "Acme",
        price: 10,
        cost: 4,
        inventory: 12,
        url: "https://demo.com/products/mug",
        status: "active",
        source: "shopify",
      },
      {
        id: "gid://shopify/Product/2",
        title: "Gift card",
        type: null,
        vendor: null,
        price: 25,
        cost: null,
        inventory: null,
        url: null,
        status: "draft",
        source: "shopify",
      },
    ]);
    expect(await collect(c.fetchCustomers("2026-01-01T00:00:00Z"))).toEqual([
      {
        id: "gid://shopify/Customer/1",
        email: "a@example.com",
        createdAt: "2026-01-01T00:00:00Z",
        ordersCount: 3,
        totalSpent: 120.5,
        source: "shopify",
      },
    ]);
    expect(f.sleeps).toEqual([]);
  });
});
