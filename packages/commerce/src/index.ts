// @climbos/commerce: slice 5 "Money". Read-only connectors for Shopify,
// WooCommerce and Stripe that normalise orders, products and customers, plus
// daily Facts for the metric layer and product/service intelligence.
//
// Connectors take credentials as arguments (the app stores them encrypted)
// and an injectable fetch. Nothing here writes to a store.

export type { Connector, Customer, HttpOptions, Order, OrderLine, OrderStatus, Product, Source } from "./types";
export { shopify, type ShopifyOptions } from "./shopify";
export { woocommerce, type WooCommerceOptions } from "./woocommerce";
export { stripe, STRIPE_API, STRIPE_VERSION, type StripeOptions } from "./stripe";
export { ordersToFacts, DAILY_METRICS, type CommerceFact } from "./facts";
export { productInsights, trimInsights, type InsightOptions, type ProductInsights } from "./insights";
export { fillCustomerTotals } from "./customers";
export { DEFAULT_COGS_RATE, customerKey, isSale, lineCost, lineNet, mainCurrency, orderRevenue, utcDate } from "./common";
export { CommerceApiError } from "./http";

/** Collect an async iterable into an array (handy for small syncs and tests). */
export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
