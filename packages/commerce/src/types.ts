// The normalised commerce records every connector produces.
//
// Money is a plain number in major units (12.5 means 12.50) in the order's own
// currency. Totals are never added across currencies.

export type Source = "shopify" | "woocommerce" | "stripe";

export type OrderStatus = "paid" | "refunded" | "partially_refunded" | "pending" | "cancelled";

export type OrderLine = {
  productId: string;
  variantId: string | null;
  title: string;
  sku: string | null;
  quantity: number;
  /** Price per unit before order-level discounts. */
  unitPrice: number;
  /** Cost per unit when the platform knows it, else null. */
  unitCost: number | null;
};

export type Order = {
  id: string;
  /** ISO 8601 timestamp in UTC. */
  createdAt: string;
  customerId: string | null;
  email: string | null;
  /** ISO 4217 code, upper case. */
  currency: string;
  /** Sum of line prices before discounts, shipping and tax. */
  subtotal: number;
  discounts: number;
  /** Shipping charged to the customer. */
  shipping: number;
  tax: number;
  /** Amount refunded so far (positive number). */
  refunds: number;
  /** What the customer was charged: subtotal - discounts + shipping + tax (before refunds). */
  total: number;
  lines: OrderLine[];
  source: Source;
  status: OrderStatus;
};

export type Product = {
  id: string;
  title: string;
  type: string | null;
  vendor: string | null;
  price: number | null;
  cost: number | null;
  inventory: number | null;
  url: string | null;
  status: "active" | "draft" | "archived";
  source: Source;
};

export type Customer = {
  id: string;
  email: string | null;
  createdAt: string;
  ordersCount: number;
  totalSpent: number;
  source: Source;
};

export interface Connector {
  /** Orders created or changed since this ISO timestamp (see each connector for the exact filter). */
  fetchOrders(since: string): AsyncIterable<Order>;
  fetchProducts(): AsyncIterable<Product>;
  fetchCustomers(since: string): AsyncIterable<Customer>;
}

/** Options every connector accepts on top of its credentials. */
export type HttpOptions = {
  fetch?: typeof fetch;
  /** Injectable wait, for tests. Defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Retries per request on 429, 5xx and throttling. Default 5. */
  maxRetries?: number;
};
