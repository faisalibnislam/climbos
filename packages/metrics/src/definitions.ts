// The metric catalogue: one definition per metric, used by every dashboard,
// forecast, experiment and the AI. Formulas here describe exactly what
// compute() does; keep them in step.

export type MetricId =
  | "revenue"
  | "orders"
  | "aov"
  | "new_customers"
  | "returning_customers"
  | "repeat_rate"
  | "ad_spend"
  | "cac"
  | "roas"
  | "mer"
  | "gross_margin"
  | "contribution_profit"
  | "contribution_margin"
  | "ltv"
  | "conversion_rate"
  | "sessions"
  | "leads"
  | "cost_per_lead"
  | "won_deals"
  | "win_rate"
  | "mrr"
  | "churn_rate";

/** Names of the daily base facts that metrics are computed from. */
export const BASE_FACTS = [
  "revenue",
  "orders",
  "new_customers",
  "returning_customers",
  "refunds",
  "cogs",
  "shipping_costs",
  "payment_fees",
  "ad_spend",
  "sessions",
  "conversions",
  "leads",
  "deals_won",
  "deals_lost",
  "mrr",
  "churned_mrr",
  "customers_start",
  "customers_churned",
] as const;

export type BaseFact = (typeof BASE_FACTS)[number];

export type MetricUnit = "money" | "count" | "ratio" | "percent";

export type MetricDefinition = {
  label: string;
  /** "percent" values are fractions (0.25 means 25%); "ratio" values are multiples (3 means 3x). */
  unit: MetricUnit;
  description: string;
  higherIsBetter: boolean;
  /** Base facts that must exist in the range for a value. Optional inputs are listed in the formula. */
  needs: string[];
  formula: string;
};

export const METRICS: Record<MetricId, MetricDefinition> = {
  revenue: {
    label: "Revenue",
    unit: "money",
    description: "Gross sales revenue in the period, before refunds.",
    higherIsBetter: true,
    needs: ["revenue"],
    formula: "sum(revenue)",
  },
  orders: {
    label: "Orders",
    unit: "count",
    description: "Number of orders (or paid sales) in the period.",
    higherIsBetter: true,
    needs: ["orders"],
    formula: "sum(orders)",
  },
  aov: {
    label: "Average order value",
    unit: "money",
    description: "Gross revenue per order.",
    higherIsBetter: true,
    needs: ["revenue", "orders"],
    formula: "sum(revenue) / sum(orders)",
  },
  new_customers: {
    label: "New customers",
    unit: "count",
    description: "Customers who bought for the first time in the period.",
    higherIsBetter: true,
    needs: ["new_customers"],
    formula: "sum(new_customers)",
  },
  returning_customers: {
    label: "Returning customers",
    unit: "count",
    description: "Customers who bought in the period and had bought before.",
    higherIsBetter: true,
    needs: ["returning_customers"],
    formula: "sum(returning_customers)",
  },
  repeat_rate: {
    label: "Repeat rate",
    unit: "percent",
    description: "Share of the period's buying customers who had bought before.",
    higherIsBetter: true,
    needs: ["new_customers", "returning_customers"],
    formula: "sum(returning_customers) / (sum(new_customers) + sum(returning_customers))",
  },
  ad_spend: {
    label: "Ad spend",
    unit: "money",
    description: "Money spent on paid advertising in the period.",
    higherIsBetter: false,
    needs: ["ad_spend"],
    formula: "sum(ad_spend)",
  },
  cac: {
    label: "Customer acquisition cost",
    unit: "money",
    description: "Blended ad spend per new customer.",
    higherIsBetter: false,
    needs: ["ad_spend", "new_customers"],
    formula: "sum(ad_spend) / sum(new_customers)",
  },
  roas: {
    label: "Return on ad spend",
    unit: "ratio",
    description:
      "Revenue per unit of ad spend within one dimension (for example a channel whose revenue facts carry the same dimension). Without a dimension it equals MER.",
    higherIsBetter: true,
    needs: ["revenue", "ad_spend"],
    formula: "sum(revenue[dimension]) / sum(ad_spend[dimension])",
  },
  mer: {
    label: "Marketing efficiency ratio",
    unit: "ratio",
    description: "Total revenue per unit of total ad spend, across all channels. Ignores the dimension option.",
    higherIsBetter: true,
    needs: ["revenue", "ad_spend"],
    formula: "sum(revenue) / sum(ad_spend), totals only",
  },
  gross_margin: {
    label: "Gross margin",
    unit: "percent",
    description: "Share of net revenue left after the cost of goods.",
    higherIsBetter: true,
    needs: ["revenue", "cogs"],
    formula:
      "(sum(revenue) - sum(refunds) - cogs) / (sum(revenue) - sum(refunds)); cogs = sum(cogs), or sum(revenue) * cogsRate when there are no cogs facts; refunds default 0",
  },
  contribution_profit: {
    label: "Contribution profit",
    unit: "money",
    description: "What is left of revenue after refunds, product costs, shipping, payment fees and ad spend.",
    higherIsBetter: true,
    needs: ["revenue", "cogs"],
    formula:
      "sum(revenue) - sum(refunds) - cogs - sum(shipping_costs) - sum(payment_fees) - sum(ad_spend); cogs as in gross margin; refunds, shipping, fees and ad spend default 0",
  },
  contribution_margin: {
    label: "Contribution margin",
    unit: "percent",
    description: "Contribution profit as a share of net revenue.",
    higherIsBetter: true,
    needs: ["revenue", "cogs"],
    formula: "contribution_profit / (sum(revenue) - sum(refunds))",
  },
  ltv: {
    label: "Customer lifetime value (12 months)",
    unit: "money",
    description:
      "Gross profit per new customer over the 12 months ending on the range's last day. Assumes the window's orders come from the customers acquired in it, so it overstates LTV for businesses with many customers acquired before the window.",
    higherIsBetter: true,
    needs: ["revenue", "orders", "new_customers", "cogs"],
    formula:
      "net AOV x purchase frequency x gross margin over 12 months ending range.to = ((revenue - refunds) / orders) x (orders / new_customers) x ((revenue - refunds - cogs) / (revenue - refunds))",
  },
  conversion_rate: {
    label: "Conversion rate",
    unit: "percent",
    description: "Share of sessions that converted. Uses orders when there are no conversion facts.",
    higherIsBetter: true,
    needs: ["conversions", "sessions"],
    formula: "sum(conversions) / sum(sessions), or sum(orders) / sum(sessions) when there are no conversion facts",
  },
  sessions: {
    label: "Sessions",
    unit: "count",
    description: "Website visits in the period.",
    higherIsBetter: true,
    needs: ["sessions"],
    formula: "sum(sessions)",
  },
  leads: {
    label: "Leads",
    unit: "count",
    description: "New leads (enquiries, form responses, booked calls) in the period.",
    higherIsBetter: true,
    needs: ["leads"],
    formula: "sum(leads)",
  },
  cost_per_lead: {
    label: "Cost per lead",
    unit: "money",
    description: "Ad spend per new lead.",
    higherIsBetter: false,
    needs: ["ad_spend", "leads"],
    formula: "sum(ad_spend) / sum(leads)",
  },
  won_deals: {
    label: "Won deals",
    unit: "count",
    description: "Deals marked won in the period.",
    higherIsBetter: true,
    needs: ["deals_won"],
    formula: "sum(deals_won)",
  },
  win_rate: {
    label: "Win rate",
    unit: "percent",
    description: "Share of deals closed in the period that were won.",
    higherIsBetter: true,
    needs: ["deals_won", "deals_lost"],
    formula: "sum(deals_won) / (sum(deals_won) + sum(deals_lost))",
  },
  mrr: {
    label: "Monthly recurring revenue",
    unit: "money",
    description: "Recurring revenue on the last day in the range that has data (a level, not a sum).",
    higherIsBetter: true,
    needs: ["mrr"],
    formula: "mrr on the latest date in range",
  },
  churn_rate: {
    label: "Customer churn rate",
    unit: "percent",
    description: "Customers lost in the period as a share of customers at its start.",
    higherIsBetter: false,
    needs: ["customers_churned", "customers_start"],
    formula: "sum(customers_churned) / customers_start on the earliest date in range",
  },
};

export type BusinessModel = "ecommerce" | "local_services" | "agency" | "saas" | "b2b" | "other";

/** The handful of numbers that define growth for each business model (plan section 3.2). */
export const METRIC_PACKS: Record<BusinessModel, MetricId[]> = {
  ecommerce: [
    "revenue",
    "orders",
    "aov",
    "conversion_rate",
    "repeat_rate",
    "cac",
    "mer",
    "roas",
    "gross_margin",
    "contribution_profit",
    "contribution_margin",
    "ltv",
  ],
  local_services: ["leads", "cost_per_lead", "won_deals", "win_rate", "revenue", "ad_spend", "cac", "contribution_profit"],
  agency: ["leads", "won_deals", "win_rate", "revenue", "mrr", "churn_rate", "contribution_margin"],
  saas: ["mrr", "churn_rate", "new_customers", "cac", "ltv", "conversion_rate", "sessions"],
  b2b: ["leads", "cost_per_lead", "won_deals", "win_rate", "revenue", "cac"],
  other: ["revenue", "orders", "new_customers", "ad_spend", "conversion_rate", "contribution_profit"],
};
