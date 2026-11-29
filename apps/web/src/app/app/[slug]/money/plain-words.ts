// Turns the metric engine's internal names and notes into plain English for customers.

export const FACT_LABELS: Record<string, string> = {
  ad_spend: "ad spend",
  cogs: "product costs",
  conversions: "conversions",
  customers_churned: "cancelled customers",
  customers_start: "customers at the start",
  deals_lost: "lost deals",
  deals_won: "won deals",
  leads: "leads",
  mrr: "monthly recurring revenue",
  new_customers: "new customers",
  orders: "orders",
  payment_fees: "payment fees",
  refunds: "refunds",
  returning_customers: "returning customers",
  revenue: "sales",
  sessions: "website visits",
  shipping_costs: "shipping costs",
  "net revenue": "sales after refunds",
};

export const factLabel = (key: string) => FACT_LABELS[key] ?? key.replace(/_/g, " ");

/** "Needs monthly recurring revenue and cancelled customers" — never a raw key. */
export function needsText(missing: string[]): string {
  const parts = missing.filter((m) => m !== "non-finite result").map(factLabel);
  if (!parts.length) return "Not enough data yet";
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `Needs ${list}`;
}

/**
 * A plain sentence for an engine note, or null when the note is bookkeeping
 * the customer doesn't need (date windows, which day a level came from).
 */
export function plainNote(note: string): string | null {
  let m = /^([a-z_ ]+): no data, treated as 0$/.exec(note);
  if (m) return `No ${factLabel(m[1]!)} reported, so counted as zero.`;
  m = /^cogs: no data, estimated as revenue x ([\d.]+)$/.exec(note);
  if (m) return `No product costs reported, so costs are estimated at ${Math.round(Number(m[1]) * 100)}% of sales.`;
  if (note === "conversions: no data, used orders") return "Uses orders as conversions.";
  if (/^ltv: 12-month window/.test(note)) return null;
  if (/^[a-z_ ]+: (latest|earliest) value, from \d{4}-\d{2}-\d{2}$/.test(note)) return null;
  return null;
}
