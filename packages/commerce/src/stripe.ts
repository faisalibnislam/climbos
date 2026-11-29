// Stripe connector: REST API, read-only.
//
// A customer's account is reached through climbOS's Stripe App (installed with
// one click, see ./oauth.ts): requests use the platform's secret key with a
// Stripe-Account header naming the installed account, as Stripe recommends
// for server-side calls on behalf of an app's users.
// checked 2026-11-29 against https://docs.stripe.com/stripe-apps/build-backend#authenticating-requests
// The app's manifest asks for read permissions only: charge_read,
// invoice_read, product_read, plan_read (prices) and customer_read.
//
// Orders for service and subscription businesses come from two lists:
//   - paid, open, void and uncollectible invoices (subscriptions and invoiced
//     work), one order per invoice with its lines' prices and products;
//   - charges that don't belong to an invoice (one-off payments), one order
//     each with a single line. Its product is metadata.product_id when the
//     business set one, else "one_off_payment".
// Charges that belong to an invoice are skipped so nothing counts twice.
// Invoices with a total of zero (trials, 100% coupons) are skipped.
//
// We pin Stripe-Version 2024-06-20 so `charge.invoice`, `invoice.charge` and
// `invoice.tax` keep the shapes read here. Amounts arrive in minor units and
// are converted using the currency's exponent (0 for JPY and other
// zero-decimal currencies, 3 for BHD, JOD, KWD, OMR, TND, else 2).
// Pagination is starting_after=<last id> while has_more is true.

import { num, requestJson } from "./http";
import type { Connector, Customer, HttpOptions, Order, OrderLine, OrderStatus, Product } from "./types";

export type StripeOptions = HttpOptions & {
  /** The platform's secret key (or, for connections made before the Stripe App, the account's own restricted key). */
  secretKey: string;
  /** The installed account (acct_...), sent as the Stripe-Account header. */
  stripeAccount?: string;
};

export const STRIPE_API = "https://api.stripe.com/v1";
export const STRIPE_VERSION = "2024-06-20";

const ZERO_DECIMAL = new Set(
  "bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf".split(" "),
);
const THREE_DECIMAL = new Set("bhd jod kwd omr tnd".split(" "));

/** Minor units to major units for a currency. */
export function fromMinor(amount: number | null | undefined, currency: string): number {
  if (!amount) return 0;
  const c = currency.toLowerCase();
  const exp = ZERO_DECIMAL.has(c) ? 0 : THREE_DECIMAL.has(c) ? 3 : 2;
  return amount / 10 ** exp;
}

const iso = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === "string" ? v : (v?.id ?? null));

type StripeList<T> = { data: T[]; has_more: boolean };
type Charge = {
  id: string;
  created: number;
  currency: string;
  amount: number;
  amount_refunded: number;
  refunded: boolean;
  status: "succeeded" | "pending" | "failed";
  customer: string | { id: string } | null;
  invoice: string | { id: string } | null;
  receipt_email: string | null;
  billing_details?: { email: string | null } | null;
  description: string | null;
  metadata?: Record<string, string>;
};
type InvoiceLine = {
  amount: number;
  quantity: number | null;
  description: string | null;
  price: { id: string; product: string | { id: string; name?: string }; unit_amount: number | null } | null;
  discount_amounts?: { amount: number }[];
};
type Invoice = {
  id: string;
  created: number;
  currency: string;
  status: "draft" | "open" | "paid" | "void" | "uncollectible";
  customer: string | { id: string } | null;
  customer_email: string | null;
  subtotal: number;
  total: number;
  tax: number | null;
  total_discount_amounts?: { amount: number }[] | null;
  charge: string | Charge | null;
  lines: { data: InvoiceLine[] };
};
type StripeProduct = {
  id: string;
  name: string;
  active: boolean;
  url: string | null;
  metadata?: Record<string, string>;
  default_price: string | { unit_amount: number | null; currency: string; recurring: object | null } | null;
};
type StripeCustomer = { id: string; email: string | null; created: number };

export function chargeStatus(c: Pick<Charge, "status" | "refunded" | "amount_refunded">): OrderStatus {
  if (c.status === "failed") return "cancelled";
  if (c.status === "pending") return "pending";
  if (c.refunded) return "refunded";
  return c.amount_refunded > 0 ? "partially_refunded" : "paid";
}

export function chargeToOrder(c: Charge): Order {
  const total = fromMinor(c.amount, c.currency);
  const title = c.description || "One-off payment";
  return {
    id: c.id,
    createdAt: iso(c.created),
    customerId: idOf(c.customer),
    email: c.billing_details?.email || c.receipt_email || null,
    currency: c.currency.toUpperCase(),
    subtotal: total,
    discounts: 0,
    shipping: 0,
    tax: 0,
    refunds: fromMinor(c.amount_refunded, c.currency),
    total,
    lines: [
      {
        productId: c.metadata?.product_id || "one_off_payment",
        variantId: null,
        title,
        sku: null,
        quantity: 1,
        unitPrice: total,
        unitCost: null,
      },
    ],
    source: "stripe",
    status: chargeStatus(c),
  };
}

export function invoiceToOrder(inv: Invoice): Order {
  const cur = inv.currency;
  const charge = typeof inv.charge === "object" ? inv.charge : null;
  const refunds = fromMinor(charge?.amount_refunded ?? 0, cur);
  const lines: OrderLine[] = inv.lines.data.map((l) => {
    const qty = l.quantity ?? 1;
    const product = l.price?.product;
    return {
      productId: idOf(product) ?? l.price?.id ?? "invoice_item",
      variantId: l.price?.id ?? null,
      title: (typeof product === "object" ? product.name : undefined) ?? l.description ?? "Invoice item",
      sku: null,
      quantity: qty,
      // `amount` is the line total before discounts (proration lines included).
      unitPrice: fromMinor(l.amount, cur) / (qty || 1),
      unitCost: null,
    };
  });
  const discounts = fromMinor((inv.total_discount_amounts ?? []).reduce((s, d) => s + d.amount, 0), cur);
  let status: OrderStatus;
  if (inv.status === "paid") {
    status = charge?.refunded ? "refunded" : refunds > 0 ? "partially_refunded" : "paid";
  } else if (inv.status === "void" || inv.status === "uncollectible") {
    status = "cancelled";
  } else {
    status = "pending";
  }
  return {
    id: inv.id,
    createdAt: iso(inv.created),
    customerId: idOf(inv.customer),
    email: inv.customer_email || null,
    currency: cur.toUpperCase(),
    subtotal: fromMinor(inv.subtotal, cur),
    discounts,
    shipping: 0,
    tax: fromMinor(inv.tax ?? 0, cur),
    refunds,
    total: fromMinor(inv.total, cur),
    lines,
    source: "stripe",
    status,
  };
}

export function stripe(opts: StripeOptions): Connector {
  const headers = {
    authorization: `Bearer ${opts.secretKey}`,
    "stripe-version": STRIPE_VERSION,
    accept: "application/json",
    ...(opts.stripeAccount ? { "stripe-account": opts.stripeAccount } : {}),
  };

  async function* list<T extends { id: string }>(path: string, params: [string, string][]): AsyncGenerator<T> {
    let after: string | null = null;
    for (;;) {
      const pairs: [string, string][] = [["limit", "100"], ...params];
      if (after) pairs.push(["starting_after", after]);
      const qs = new URLSearchParams(pairs);
      const { body }: { body: StripeList<T> } = await requestJson<StripeList<T>>(
        `${STRIPE_API}/${path}?${qs}`,
        { headers },
        { fetch: opts.fetch, sleep: opts.sleep, maxRetries: opts.maxRetries, label: "Stripe" },
      );
      yield* body.data;
      const last: T | undefined = body.data[body.data.length - 1];
      if (!body.has_more || !last) return;
      after = last.id;
    }
  }

  const sinceParam = (since: string): [string, string] => {
    const ms = Date.parse(since);
    if (Number.isNaN(ms)) throw new Error(`Invalid since date "${since}"`);
    return ["created[gte]", String(Math.floor(ms / 1000))];
  };

  return {
    async *fetchOrders(since) {
      const created = sinceParam(since);
      // Product names come from fetchProducts(); expanding them here would exceed Stripe's expand depth.
      for await (const inv of list<Invoice>("invoices", [created, ["expand[]", "data.charge"]])) {
        if (inv.status === "draft" || inv.total === 0) continue;
        yield invoiceToOrder(inv);
      }
      for await (const c of list<Charge>("charges", [created])) {
        if (c.invoice) continue;
        yield chargeToOrder(c);
      }
    },

    async *fetchProducts() {
      for await (const p of list<StripeProduct>("products", [["expand[]", "data.default_price"]])) {
        const price = typeof p.default_price === "object" ? p.default_price : null;
        const product: Product = {
          id: p.id,
          title: p.name,
          type: price ? (price.recurring ? "subscription" : "one_time") : null,
          vendor: null,
          price: price?.unit_amount != null ? fromMinor(price.unit_amount, price.currency) : null,
          // Stripe has no cost field; businesses can store one (major units) in metadata.cost.
          cost: num(p.metadata?.cost),
          inventory: null,
          url: p.url || null,
          status: p.active ? "active" : "archived",
          source: "stripe",
        };
        yield product;
      }
    },

    async *fetchCustomers(since) {
      for await (const c of list<StripeCustomer>("customers", [sinceParam(since)])) {
        const customer: Customer = {
          id: c.id,
          email: c.email || null,
          createdAt: iso(c.created),
          // Stripe customers carry no order totals; fill them with fillCustomerTotals().
          ordersCount: 0,
          totalSpent: 0,
          source: "stripe",
        };
        yield customer;
      }
    },
  };
}
