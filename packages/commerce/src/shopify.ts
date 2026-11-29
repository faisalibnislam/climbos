// Shopify connector: Admin GraphQL API, read-only.
//
// Scopes needed: read_orders (plus read_all_orders for orders older than 60
// days), read_products, read_inventory (unit costs), read_customers (protected
// customer data approval applies to email).
//
// Money comes from `shopMoney`, the shop's own currency, so every order from
// one store shares a currency even when customers paid in another.
//
// Rate limits: Shopify meters GraphQL by query cost. Every response carries
// extensions.cost.throttleStatus { currentlyAvailable, restoreRate }. When a
// response says THROTTLED we wait
//   (requestedQueryCost - currentlyAvailable) / restoreRate seconds
// and retry; after a successful response we wait the same amount before the
// next page if the bucket can't cover the last query's cost. HTTP 429 and 5xx
// are retried with Retry-After or exponential backoff.

import { CommerceApiError, defaultSleep, num, requestJson } from "./http";
import type { Connector, Customer, HttpOptions, Order, OrderLine, OrderStatus, Product } from "./types";

export type ShopifyOptions = HttpOptions & {
  /** The store's x.myshopify.com domain. */
  shop: string;
  accessToken: string;
  /** Admin API version. Default "2025-10". */
  apiVersion?: string;
};

type Money = { shopMoney: { amount: string; currencyCode: string } } | null;
type PageInfo = { hasNextPage: boolean; endCursor: string | null };
type Cost = {
  requestedQueryCost?: number;
  actualQueryCost?: number | null;
  throttleStatus?: { maximumAvailable: number; currentlyAvailable: number; restoreRate: number };
};
type GqlResponse<T> = {
  data?: T;
  errors?: { message: string; extensions?: { code?: string } }[];
  extensions?: { cost?: Cost };
};

type LineNode = {
  quantity: number;
  sku: string | null;
  title: string;
  product: { id: string } | null;
  variant: { id: string; inventoryItem: { unitCost: { amount: string } | null } | null } | null;
  originalUnitPriceSet: Money;
};
type OrderNode = {
  id: string;
  createdAt: string;
  cancelledAt: string | null;
  displayFinancialStatus: string | null;
  email: string | null;
  customer: { id: string } | null;
  subtotalPriceSet: Money;
  totalDiscountsSet: Money;
  totalShippingPriceSet: Money;
  totalTaxSet: Money;
  totalRefundedSet: Money;
  totalPriceSet: Money;
  lineItems: { pageInfo: PageInfo; nodes: LineNode[] };
};

const ORDER_PAGE = 10;
const LINE_PAGE = 10;

const LINE_FIELDS = `
  quantity sku title
  product { id }
  variant { id inventoryItem { unitCost { amount } } }
  originalUnitPriceSet { shopMoney { amount currencyCode } }`;

const MONEY = "{ shopMoney { amount currencyCode } }";

export const ORDERS_QUERY = `query Orders($cursor: String, $query: String) {
  orders(first: ${ORDER_PAGE}, after: $cursor, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id createdAt cancelledAt displayFinancialStatus email
      customer { id }
      subtotalPriceSet ${MONEY}
      totalDiscountsSet ${MONEY}
      totalShippingPriceSet ${MONEY}
      totalTaxSet ${MONEY}
      totalRefundedSet ${MONEY}
      totalPriceSet ${MONEY}
      lineItems(first: ${LINE_PAGE}) { pageInfo { hasNextPage endCursor } nodes { ${LINE_FIELDS} } }
    }
  }
}`;

export const ORDER_LINES_QUERY = `query OrderLines($id: ID!, $cursor: String) {
  order(id: $id) {
    lineItems(first: 50, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { ${LINE_FIELDS} } }
  }
}`;

export const PRODUCTS_QUERY = `query Products($cursor: String) {
  products(first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title productType vendor status onlineStoreUrl totalInventory tracksInventory
      variants(first: 1) { nodes { price inventoryItem { unitCost { amount } } } }
    }
  }
}`;

export const CUSTOMERS_QUERY = `query Customers($cursor: String, $query: String) {
  customers(first: 100, after: $cursor, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes { id createdAt numberOfOrders defaultEmailAddress { emailAddress } amountSpent { amount currencyCode } }
  }
}`;

const amount = (m: Money) => num(m?.shopMoney.amount) ?? 0;

/** Shopify displayFinancialStatus to our status. A cancelled order is always "cancelled". */
export function shopifyStatus(financial: string | null, cancelledAt: string | null): OrderStatus {
  if (cancelledAt) return "cancelled";
  switch (financial) {
    case "PAID":
      return "paid";
    case "PARTIALLY_REFUNDED":
      return "partially_refunded";
    case "REFUNDED":
      return "refunded";
    case "VOIDED":
      return "cancelled";
    default:
      // PENDING, AUTHORIZED, PARTIALLY_PAID, EXPIRED, null
      return "pending";
  }
}

function toLine(n: LineNode): OrderLine {
  return {
    productId: n.product?.id ?? `deleted:${n.title}`,
    variantId: n.variant?.id ?? null,
    title: n.title,
    sku: n.sku || null,
    quantity: n.quantity,
    unitPrice: amount(n.originalUnitPriceSet),
    unitCost: num(n.variant?.inventoryItem?.unitCost?.amount),
  };
}

/** Quote a value for Shopify search syntax. */
const q = (v: string) => `'${v.replace(/'/g, "\\'")}'`;

export function shopify(opts: ShopifyOptions): Connector {
  const shop = opts.shop.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    throw new Error(`Shopify shop must be a x.myshopify.com domain, got "${opts.shop}"`);
  }
  const url = `https://${shop}/admin/api/${opts.apiVersion ?? "2025-10"}/graphql.json`;
  const sleep = opts.sleep ?? defaultSleep;
  const maxRetries = opts.maxRetries ?? 5;
  /** Wait before the next call, set from the last response's throttle status. */
  let pendingWaitMs = 0;

  const waitFor = (cost: Cost | undefined, needed: number) => {
    const t = cost?.throttleStatus;
    if (!t || t.restoreRate <= 0) return 1000;
    const short = needed - t.currentlyAvailable;
    return short > 0 ? Math.ceil((short / t.restoreRate) * 1000) : 0;
  };

  async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (pendingWaitMs > 0) {
        await sleep(pendingWaitMs);
        pendingWaitMs = 0;
      }
      const { body } = await requestJson<GqlResponse<T>>(
        url,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "x-shopify-access-token": opts.accessToken,
          },
          body: JSON.stringify({ query, variables }),
        },
        { fetch: opts.fetch, sleep, maxRetries, label: "Shopify" },
      );
      const cost = body.extensions?.cost;
      const throttled = body.errors?.some((e) => e.extensions?.code === "THROTTLED" || /throttled/i.test(e.message));
      if (throttled) {
        if (attempt >= maxRetries) throw new CommerceApiError("Shopify: still throttled after retries", 429);
        pendingWaitMs = Math.max(1000, waitFor(cost, cost?.requestedQueryCost ?? 100));
        continue;
      }
      if (body.errors?.length) {
        throw new CommerceApiError(`Shopify: ${body.errors.map((e) => e.message).join("; ").slice(0, 300)}`, 200);
      }
      if (!body.data) throw new CommerceApiError("Shopify: response had no data", 200);
      // Proactive: if the bucket can't pay for another query like this one, wait first.
      pendingWaitMs = waitFor(cost, cost?.requestedQueryCost ?? 0);
      return body.data;
    }
  }

  async function* paginate<N>(
    query: string,
    vars: Record<string, unknown>,
    pick: (data: any) => { pageInfo: PageInfo; nodes: N[] },
  ): AsyncGenerator<N> {
    let cursor: string | null = null;
    do {
      const conn = pick(await gql(query, { ...vars, cursor }));
      yield* conn.nodes;
      cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    } while (cursor);
  }

  return {
    async *fetchOrders(since) {
      // updated_at so later refunds and cancellations come through on an incremental sync.
      for await (const n of paginate<OrderNode>(ORDERS_QUERY, { query: `updated_at:>=${q(since)}` }, (d) => d.orders)) {
        const lines = n.lineItems.nodes.map(toLine);
        let cursor = n.lineItems.pageInfo.hasNextPage ? n.lineItems.pageInfo.endCursor : null;
        while (cursor) {
          const data = await gql<{ order: { lineItems: { pageInfo: PageInfo; nodes: LineNode[] } } | null }>(
            ORDER_LINES_QUERY,
            { id: n.id, cursor },
          );
          const conn = data.order?.lineItems;
          if (!conn) break;
          lines.push(...conn.nodes.map(toLine));
          cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
        }
        const discounts = amount(n.totalDiscountsSet);
        const order: Order = {
          id: n.id,
          createdAt: n.createdAt,
          customerId: n.customer?.id ?? null,
          email: n.email || null,
          currency: (n.totalPriceSet?.shopMoney.currencyCode ?? "").toUpperCase(),
          // Shopify's subtotalPriceSet is after discounts; add them back.
          subtotal: amount(n.subtotalPriceSet) + discounts,
          discounts,
          shipping: amount(n.totalShippingPriceSet),
          tax: amount(n.totalTaxSet),
          refunds: amount(n.totalRefundedSet),
          total: amount(n.totalPriceSet),
          lines,
          source: "shopify",
          status: shopifyStatus(n.displayFinancialStatus, n.cancelledAt),
        };
        yield order;
      }
    },

    async *fetchProducts() {
      type P = {
        id: string;
        title: string;
        productType: string | null;
        vendor: string | null;
        status: string;
        onlineStoreUrl: string | null;
        totalInventory: number | null;
        tracksInventory: boolean | null;
        variants: { nodes: { price: string; inventoryItem: { unitCost: { amount: string } | null } | null }[] };
      };
      for await (const p of paginate<P>(PRODUCTS_QUERY, {}, (d) => d.products)) {
        const v = p.variants.nodes[0];
        const product: Product = {
          id: p.id,
          title: p.title,
          type: p.productType || null,
          vendor: p.vendor || null,
          price: num(v?.price),
          cost: num(v?.inventoryItem?.unitCost?.amount),
          inventory: p.tracksInventory === false ? null : (p.totalInventory ?? null),
          url: p.onlineStoreUrl ?? null,
          status: p.status === "DRAFT" ? "draft" : p.status === "ARCHIVED" ? "archived" : "active",
          source: "shopify",
        };
        yield product;
      }
    },

    async *fetchCustomers(since) {
      type C = {
        id: string;
        createdAt: string;
        numberOfOrders: string | number;
        defaultEmailAddress: { emailAddress: string | null } | null;
        amountSpent: { amount: string } | null;
      };
      for await (const c of paginate<C>(CUSTOMERS_QUERY, { query: `updated_at:>=${q(since)}` }, (d) => d.customers)) {
        const customer: Customer = {
          id: c.id,
          email: c.defaultEmailAddress?.emailAddress ?? null,
          createdAt: c.createdAt,
          ordersCount: num(c.numberOfOrders) ?? 0,
          totalSpent: num(c.amountSpent?.amount) ?? 0,
          source: "shopify",
        };
        yield customer;
      }
    },
  };
}
