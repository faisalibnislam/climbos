// WooCommerce connector: REST API v3 (/wp-json/wc/v3), read-only key.
//
// Auth is HTTP Basic with the consumer key and secret, which WooCommerce only
// accepts over HTTPS, so plain http:// sites are refused, as are IP literals,
// ports and local names. Pagination is page/per_page; we stop at X-WP-TotalPages,
// or when a page comes back shorter than per_page.
//
// WooCommerce has no built-in product cost. We read the common cost-of-goods
// fields when present: core `cost_of_goods_sold.total_value` (WooCommerce 9.x
// COGS feature) and the `_wc_cog_cost` / `_alg_wc_cog_cost` meta keys from the
// popular COGS plugins (`_wc_cog_item_cost` / `_alg_wc_cog_item_cost` on lines).

import { num, requestJson } from "./http";
import type { Connector, Customer, HttpOptions, Order, OrderLine, OrderStatus, Product } from "./types";

export type WooCommerceOptions = HttpOptions & {
  siteUrl: string;
  consumerKey: string;
  consumerSecret: string;
};

type Meta = { key: string; value: unknown }[] | undefined;

type WooLine = {
  product_id: number;
  variation_id: number;
  name: string;
  sku: string | null;
  quantity: number;
  subtotal: string;
  total: string;
  price: number | string;
  meta_data?: Meta;
  cost_of_goods_sold?: { total_value?: number | string } | null;
};
type WooOrder = {
  id: number;
  status: string;
  currency: string;
  date_created_gmt: string;
  customer_id: number;
  billing?: { email?: string | null };
  discount_total: string;
  shipping_total: string;
  total_tax: string;
  total: string;
  line_items: WooLine[];
  refunds?: { total: string }[];
};
type WooProduct = {
  id: number;
  name: string;
  status: string;
  permalink: string | null;
  price: string;
  regular_price: string;
  stock_quantity: number | null;
  manage_stock: boolean;
  categories?: { name: string }[];
  brands?: { name: string }[];
  meta_data?: Meta;
  cost_of_goods_sold?: { total_value?: number | string } | null;
};
type WooCustomer = {
  id: number;
  email: string | null;
  date_created_gmt: string;
  date_modified_gmt?: string | null;
  orders_count?: number;
  total_spent?: string;
};

const PER_PAGE = 100;

/** WooCommerce GMT dates have no zone suffix; mark them as UTC. */
export const wooDate = (d: string) => (/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}Z`);

const metaNum = (meta: Meta, keys: string[]) => {
  for (const k of keys) {
    const hit = meta?.find((m) => m.key === k);
    const n = num(hit?.value);
    if (n !== null) return n;
  }
  return null;
};

export function wooStatus(status: string, refunds: number): OrderStatus {
  switch (status) {
    case "completed":
    case "processing":
      return refunds > 0 ? "partially_refunded" : "paid";
    case "refunded":
      return "refunded";
    case "cancelled":
    case "failed":
    case "trash":
      return "cancelled";
    default:
      // pending, on-hold, checkout-draft and custom statuses
      return "pending";
  }
}

function toLine(l: WooLine): OrderLine {
  const qty = l.quantity || 0;
  const lineSubtotal = num(l.subtotal) ?? 0;
  const cogs = num(l.cost_of_goods_sold?.total_value);
  return {
    productId: String(l.product_id),
    variantId: l.variation_id ? String(l.variation_id) : null,
    title: l.name,
    sku: l.sku || null,
    quantity: qty,
    // `subtotal` is the line total before discounts.
    unitPrice: qty ? lineSubtotal / qty : (num(l.price) ?? 0),
    unitCost:
      cogs !== null && qty ? cogs / qty : metaNum(l.meta_data, ["_wc_cog_item_cost", "_alg_wc_cog_item_cost"]),
  };
}

export function wooOrder(o: WooOrder): Order {
  const lines = o.line_items.map(toLine);
  const refunds = (o.refunds ?? []).reduce((s, r) => s + Math.abs(num(r.total) ?? 0), 0);
  return {
    id: String(o.id),
    createdAt: wooDate(o.date_created_gmt),
    customerId: o.customer_id ? String(o.customer_id) : null,
    email: o.billing?.email || null,
    currency: o.currency.toUpperCase(),
    subtotal: lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0),
    discounts: num(o.discount_total) ?? 0,
    shipping: num(o.shipping_total) ?? 0,
    tax: num(o.total_tax) ?? 0,
    refunds,
    total: num(o.total) ?? 0,
    lines,
    source: "woocommerce",
    status: wooStatus(o.status, refunds),
  };
}

export function woocommerce(opts: WooCommerceOptions): Connector {
  const site = new URL(opts.siteUrl);
  if (site.protocol !== "https:") {
    throw new Error("WooCommerce keys are only sent over HTTPS; the site URL must start with https://");
  }
  const host = site.hostname.toLowerCase();
  if (site.port || site.username || site.password || !host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || /(^|\.)(localhost|local|internal|test)$/.test(host)) {
    throw new Error("WooCommerce keys are only sent to a public store address.");
  }
  const base = `${site.origin}${site.pathname.replace(/\/+$/, "")}/wp-json/wc/v3`;
  const auth = `Basic ${Buffer.from(`${opts.consumerKey}:${opts.consumerSecret}`).toString("base64")}`;

  async function* pages<T>(path: string, params: Record<string, string>): AsyncGenerator<T> {
    for (let page = 1; ; page++) {
      const qs = new URLSearchParams({ ...params, per_page: String(PER_PAGE), page: String(page) });
      const { body, headers } = await requestJson<T[]>(
        `${base}/${path}?${qs}`,
        { headers: { authorization: auth, accept: "application/json" } },
        { fetch: opts.fetch, sleep: opts.sleep, maxRetries: opts.maxRetries, label: "WooCommerce" },
      );
      yield* body;
      const total = num(headers.get("x-wp-totalpages"));
      if (total !== null ? page >= total : body.length < PER_PAGE) return;
    }
  }

  return {
    async *fetchOrders(since) {
      // modified_after so later refunds come through on an incremental sync.
      const params = { modified_after: since, dates_are_gmt: "true", orderby: "id", order: "asc" };
      for await (const o of pages<WooOrder>("orders", params)) yield wooOrder(o);
    },

    async *fetchProducts() {
      for await (const p of pages<WooProduct>("products", { status: "any", orderby: "id", order: "asc" })) {
        const product: Product = {
          id: String(p.id),
          title: p.name,
          type: p.categories?.[0]?.name ?? null,
          vendor: p.brands?.[0]?.name ?? null,
          price: num(p.price) ?? num(p.regular_price),
          cost: num(p.cost_of_goods_sold?.total_value) ?? metaNum(p.meta_data, ["_wc_cog_cost", "_alg_wc_cog_cost"]),
          inventory: p.manage_stock ? (p.stock_quantity ?? null) : null,
          url: p.permalink || null,
          status: p.status === "publish" ? "active" : p.status === "trash" ? "archived" : "draft",
          source: "woocommerce",
        };
        yield product;
      }
    },

    async *fetchCustomers(since) {
      // The customers endpoint has no modified filter, so filter here.
      const sinceMs = Date.parse(since);
      for await (const c of pages<WooCustomer>("customers", { role: "all", orderby: "id", order: "asc" })) {
        const changed = Date.parse(wooDate(c.date_modified_gmt || c.date_created_gmt));
        if (Number.isFinite(sinceMs) && changed < sinceMs) continue;
        const customer: Customer = {
          id: String(c.id),
          email: c.email || null,
          createdAt: wooDate(c.date_created_gmt),
          // Not part of wc/v3 on current versions; fill from orders with fillCustomerTotals().
          ordersCount: c.orders_count ?? 0,
          totalSpent: num(c.total_spent) ?? 0,
          source: "woocommerce",
        };
        yield customer;
      }
    },
  };
}
