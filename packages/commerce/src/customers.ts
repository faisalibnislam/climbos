// Stripe and current WooCommerce don't report order counts or spend per
// customer. fillCustomerTotals() derives them from orders:
//   ordersCount = number of sales (paid, partially refunded, refunded)
//   totalSpent  = Σ (total - refunds) over those sales
// matching orders to the customer by source + customer id, else by email.
// Customers that already have a non-zero count or spend keep theirs.
// totalSpent adds the customer's orders in their main currency only (the one
// most of their orders use), since Customer has no currency field.

import { isSale } from "./common";
import { round } from "./http";
import type { Customer, Order } from "./types";

export function fillCustomerTotals(customers: Customer[], orders: Order[]): Customer[] {
  const byId = new Map<string, Order[]>();
  const byEmail = new Map<string, Order[]>();
  for (const o of orders.filter(isSale)) {
    if (o.customerId) {
      const k = `${o.source}:${o.customerId}`;
      byId.set(k, [...(byId.get(k) ?? []), o]);
    }
    const e = o.email?.trim().toLowerCase();
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), o]);
  }
  return customers.map((c) => {
    if (c.ordersCount > 0 || c.totalSpent > 0) return c;
    const mine =
      byId.get(`${c.source}:${c.id}`) ?? (c.email ? byEmail.get(c.email.trim().toLowerCase()) : undefined) ?? [];
    if (mine.length === 0) return c;
    const perCurrency = new Map<string, Order[]>();
    for (const o of mine) perCurrency.set(o.currency, [...(perCurrency.get(o.currency) ?? []), o]);
    const main = [...perCurrency.values()].sort((a, b) => b.length - a.length)[0] ?? [];
    return {
      ...c,
      ordersCount: mine.length,
      totalSpent: round(main.reduce((s, o) => s + o.total - o.refunds, 0)),
    };
  });
}
