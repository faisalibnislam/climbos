// Names and shapes shared by everything that stores a commerce connection
// (the web app and the worker). No imports at run time, so client code can
// use the labels without pulling the connectors in.

import type { ProductInsights } from "./insights";

export const COMMERCE_PROVIDERS = ["shopify", "woocommerce", "stripe"] as const;
export type CommerceProvider = (typeof COMMERCE_PROVIDERS)[number];
export const isCommerceProvider = (p: string): p is CommerceProvider => (COMMERCE_PROVIDERS as readonly string[]).includes(p);

export const PROVIDER_LABELS: Record<CommerceProvider, string> = { shopify: "Shopify", woocommerce: "WooCommerce", stripe: "Stripe" };

export const DAY_MS = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The purpose (AES-GCM associated data, "v2" secrets) WooCommerce key pairs
 * and their store address are sealed for. The web app seals them; the web
 * app and the worker open them.
 */
export const WOO_SECRET_PURPOSE = "connection:woocommerce";

/** The purpose a provider's connection secret is sealed for, if any (older and other secrets are "v1", with none). */
export const commerceSecretPurpose = (provider: CommerceProvider): string | undefined => (provider === "woocommerce" ? WOO_SECRET_PURPOSE : undefined);

/** Settings a commerce sync writes onto its connection row (no secrets). */
export type CommerceSettings = {
  shop?: string;
  siteUrl?: string;
  currency?: string | null;
  insights?: ProductInsights | null;
  insightsWindow?: { from: string; to: string };
  sync?: {
    at: string;
    orders: number;
    products: number;
    customers: number;
    /** Share of customers with two or more orders, over all time where the platform reports it. */
    repeatCustomers: number | null;
    partial: boolean;
    otherCurrencies: string[];
    cogsEstimated: boolean;
    facts: number;
  };
};
