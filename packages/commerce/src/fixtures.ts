// Hand-built order set for the facts and insights tests. Expected numbers are
// worked out by hand in facts.test.ts and insights.test.ts.

import type { Order, OrderLine, Product } from "./types";

const ln = (productId: string, title: string, quantity: number, unitPrice: number, unitCost: number | null = null): OrderLine => ({
  productId,
  variantId: null,
  title,
  sku: null,
  quantity,
  unitPrice,
  unitCost,
});

const mug = (q: number, price = 10) => ln("p1", "Mug", q, price, 4); // line cost known
const tee = (q: number) => ln("p2", "Tee", q, 20); // no cost anywhere
const cap = (q: number) => ln("p3", "Cap", q, 15); // product cost 5 only

function order(
  id: string,
  createdAt: string,
  who: { email?: string; customerId?: string },
  lines: OrderLine[],
  m: Partial<Pick<Order, "discounts" | "shipping" | "tax" | "refunds" | "status" | "currency">> = {},
): Order {
  const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const discounts = m.discounts ?? 0;
  const shipping = m.shipping ?? 0;
  const tax = m.tax ?? 0;
  return {
    id,
    createdAt,
    customerId: who.customerId ?? null,
    email: who.email ?? null,
    currency: m.currency ?? "USD",
    subtotal,
    discounts,
    shipping,
    tax,
    refunds: m.refunds ?? 0,
    total: subtotal - discounts + shipping + tax,
    lines,
    source: "shopify",
    status: m.status ?? "paid",
  };
}

export const ORDERS: Order[] = [
  order("o8", "2026-09-01T12:00:00Z", { email: "bob@example.com" }, [ln("p5", "Socks", 1, 8)]),
  order("o1", "2026-11-01T09:00:00Z", { email: "Alice@Example.com" }, [mug(2), tee(1)], { discounts: 4, shipping: 5, tax: 3 }),
  order("o2", "2026-11-01T15:00:00Z", { email: "bob@example.com" }, [mug(1), tee(1)], { shipping: 5 }),
  order("o3", "2026-11-02T10:00:00Z", { email: "alice@example.com" }, [mug(1), tee(1), cap(1)], {
    refunds: 15,
    status: "partially_refunded",
  }),
  order("o4", "2026-11-02T11:00:00Z", {}, [cap(2)]),
  order("o5", "2026-11-03T08:00:00Z", { customerId: "c-carol" }, [mug(1), tee(2)], { refunds: 50, status: "refunded" }),
  order("o6", "2026-11-03T09:00:00Z", { email: "dave@example.com" }, [tee(1)], { status: "pending" }),
  order("o7", "2026-11-03T10:00:00Z", { email: "erin@example.com" }, [mug(1, 9)], { currency: "EUR" }),
];

const product = (id: string, title: string, cost: number | null, status: Product["status"] = "active", inventory: number | null = null): Product => ({
  id,
  title,
  type: null,
  vendor: null,
  price: null,
  cost,
  inventory,
  url: null,
  status,
  source: "shopify",
});

export const PRODUCTS: Product[] = [
  product("p1", "Mug", null, "active", 30),
  product("p2", "Tee", null, "active", 10),
  product("p3", "Cap", 5, "active", 5),
  product("p4", "Poster", null, "active", 20),
  product("p5", "Socks", null, "active", 7),
  product("p6", "Draft hat", null, "draft", 3),
];
