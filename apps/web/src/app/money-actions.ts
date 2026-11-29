"use server";

import { refresh } from "next/cache";
import {
  CommerceApiError,
  fillCustomerTotals,
  ordersToFacts,
  productInsights,
  shopify,
  stripe,
  woocommerce,
  type Connector,
  type Customer,
  type Order,
  type Product,
} from "@climbos/commerce";
import { shopifyNeedsRefresh, shopifyRefresh } from "@climbos/commerce/oauth";
import { shopifyApp, stripeApp } from "@/lib/commerce-connect";
import { open, seal, WOO_SECRET_PURPOSE } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { DAY_MS, isCommerceProvider, isoDay, PROVIDER_LABELS, trimInsights, type CommerceProvider, type CommerceSettings } from "@/lib/money";
import type { FormState } from "./actions";

// Bounds that keep one sync inside the page's 300 second limit.
const SYNC_BUDGET_MS = 230_000;
const MAX_ORDERS = 25_000;
const MAX_PRODUCTS = 5_000;
const MAX_CUSTOMERS = 20_000;
const FACT_BATCH = 2_000;
const INSIGHT_DAYS = 90;

// What is sealed for each provider. Shopify: an expiring offline token from
// the app install (older tokens have no expiry). Stripe: the account that
// installed climbOS's Stripe App (read with the platform key), or for
// connections made before that, the account's own restricted key.
// WooCommerce: the read-only key pair the store handed over, plus the store
// address it was approved for.
type Secret = {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  refreshExpiresAt?: string;
  scope?: string;
  consumerKey?: string;
  consumerSecret?: string;
  siteUrl?: string;
  stripeAccount?: string;
  livemode?: boolean;
  secretKey?: string;
};

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

class ReconnectError extends Error {}

function connectorFor(provider: CommerceProvider, s: Secret, settings: CommerceSettings): Connector {
  if (provider === "shopify") return shopify({ shop: settings.shop ?? "", accessToken: s.accessToken ?? "" });
  if (provider === "woocommerce") {
    // The store address is sealed with the keys, so editing the connection's settings can't
    // send them anywhere else. Connections made before that have to be connected again.
    if (!s.siteUrl) throw new ReconnectError("Disconnect WooCommerce and connect it again so climbOS can keep syncing.");
    return woocommerce({ siteUrl: s.siteUrl, consumerKey: s.consumerKey ?? "", consumerSecret: s.consumerSecret ?? "" });
  }
  if (s.stripeAccount) {
    const app = stripeApp();
    if (!app) throw new ReconnectError("Stripe isn't available right now. Try again later.");
    return stripe({ secretKey: app.secretKey, stripeAccount: s.stripeAccount });
  }
  return stripe({ secretKey: s.secretKey ?? "" });
}

function friendly(provider: CommerceProvider, e: unknown): string {
  const name = PROVIDER_LABELS[provider];
  if (e instanceof ReconnectError) return e.message;
  if (e instanceof CommerceApiError) {
    if (e.status === 401 || e.status === 403) return `${name} stopped giving climbOS access. Disconnect it and connect again.`;
    if (e.status === 404) return `${name} couldn't find that store. Disconnect it and connect again.`;
    if (e.status === 429) return `${name} is rate limiting us. Try again in a few minutes.`;
    if (e.status >= 500) return `${name} had a problem on their side. Try again later.`;
  }
  return `We couldn't reach ${name}. Try again in a few minutes.`;
}

/**
 * Renews a Shopify token that is about to expire and saves the new pair
 * straight away (the refresh token rotates). Other secrets come back as they are.
 */
async function freshSecret(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ws: { id: string },
  conn: { provider: CommerceProvider; external_id: string | null; account_label: string | null; scopes: string[] | null },
  s: Secret,
  settings: CommerceSettings,
): Promise<Secret> {
  if (conn.provider !== "shopify" || !shopifyNeedsRefresh(s)) return s;
  const app = shopifyApp();
  if (!app) throw new ReconnectError("Shopify isn't available right now. Try again later.");
  let next: Secret;
  try {
    next = await shopifyRefresh({ shop: settings.shop ?? "", clientId: app.clientId, clientSecret: app.clientSecret, refreshToken: s.refreshToken! });
  } catch (e) {
    if (e instanceof CommerceApiError && e.status >= 400 && e.status < 500 && e.status !== 429) {
      throw new ReconnectError("Shopify asked climbOS to sign in again. Disconnect the store and connect it again.");
    }
    throw e;
  }
  const { error } = await supabase.rpc("save_connection", {
    ws: ws.id,
    provider_in: "shopify",
    external_id_in: conn.external_id,
    label: conn.account_label,
    scopes_in: conn.scopes ?? [],
    secret: seal(JSON.stringify(next)),
    settings_in: {},
  });
  if (error) throw new Error(`save refreshed token: ${error.message}`);
  return next;
}

/** Collects from an async iterable until it ends, hits the cap, or runs out of time. */
async function take<T>(it: AsyncIterable<T>, cap: number, deadline: number): Promise<{ items: T[]; cut: boolean }> {
  const items: T[] = [];
  for await (const x of it) {
    items.push(x);
    if (items.length >= cap || Date.now() > deadline) return { items, cut: true };
  }
  return { items, cut: false };
}

/** Pulls the last 12 months of orders, products and customers and writes daily facts. */
export async function syncCommerce(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can sync." };
  const id = text(fd, "id");
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("connections")
    .select("id, provider, settings, status, external_id, account_label, scopes")
    .eq("id", id)
    .eq("workspace_id", ws.id)
    .maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  if (conn.status === "revoked") return { error: `${PROVIDER_LABELS[conn.provider]} removed climbOS's access. Disconnect it and connect again.` };
  const provider = conn.provider;
  const settings = (conn.settings ?? {}) as CommerceSettings;

  try {
    const { data: sealed, error: secretError } = await supabase.rpc("connection_secret", { conn: id });
    if (secretError || !sealed) throw new Error(secretError?.message ?? "No secret stored");
    const stored = JSON.parse(open(String(sealed), provider === "woocommerce" ? WOO_SECRET_PURPOSE : undefined)) as Secret;
    const c = connectorFor(provider, await freshSecret(supabase, ws, { ...conn, provider }, stored, settings), settings);

    const started = Date.now();
    const deadline = started + SYNC_BUDGET_MS;
    const sinceDay = isoDay(new Date(started - 365 * DAY_MS));
    const since = `${sinceDay}T00:00:00Z`;
    const orders = await take<Order>(c.fetchOrders(since), MAX_ORDERS, deadline);
    // Products and customers get what time is left, with a floor so a long order pull still leaves room for titles.
    const products = await take<Product>(c.fetchProducts(), MAX_PRODUCTS, Math.max(deadline, Date.now() + 20_000));
    const customers = await take<Customer>(c.fetchCustomers(since), MAX_CUSTOMERS, Math.max(deadline, Date.now() + 15_000));

    // Orders changed recently but created earlier would give partial old days; keep whole days only.
    const all = ordersToFacts(orders.items).filter((f) => f.date >= sinceDay);
    const counts = new Map<string, number>();
    for (const f of all) if (f.metric === "orders" && !f.dimension) counts.set(f.currency, (counts.get(f.currency) ?? 0) + f.value);
    const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? settings.currency ?? null;
    const kept = all.filter((f) => f.currency === currency);
    const facts = kept.map((f) => ({ date: f.date, metric: f.metric, dimension: f.dimension ?? "", value: f.value }));

    let written = 0;
    for (let i = 0; i < facts.length; i += FACT_BATCH) {
      const { data: n, error } = await supabase.rpc("upsert_facts", { conn: id, facts: facts.slice(i, i + FACT_BATCH) });
      if (error) throw new Error(`upsert_facts: ${error.message}`);
      written += Number(n ?? 0);
    }

    const to = isoDay(new Date());
    const from = isoDay(new Date(Date.now() - (INSIGHT_DAYS - 1) * DAY_MS));
    const insights = trimInsights(productInsights(orders.items, products.items, { from, to, currency: currency ?? undefined }));
    const withTotals = fillCustomerTotals(customers.items, orders.items);
    const repeatCustomers = withTotals.length ? withTotals.filter((x) => x.ordersCount >= 2).length / withTotals.length : null;

    const next: CommerceSettings = {
      ...settings,
      currency,
      insights,
      insightsWindow: { from, to },
      sync: {
        at: new Date().toISOString(),
        orders: orders.items.length,
        products: products.items.length,
        customers: customers.items.length,
        repeatCustomers,
        partial: orders.cut || products.cut || customers.cut,
        otherCurrencies: [...counts.keys()].filter((k) => k !== currency).sort(),
        cogsEstimated: kept.some((f) => f.estimated),
        facts: written,
      },
    };
    // Only the sync results change here (set_connection_settings); upsert_facts already marked it connected.
    const { error: saveError } = await supabase.rpc("set_connection_settings", { conn: id, settings: next });
    if (saveError) throw new Error(`save settings: ${saveError.message}`);
    refresh();
    const partial = next.sync!.partial ? " The store is large, so this sync stopped early; sync again to continue." : "";
    return { ok: `Synced ${orders.items.length.toLocaleString("en-GB")} orders into ${written.toLocaleString("en-GB")} daily numbers.${partial}` };
  } catch (e) {
    console.error(`[money] ${provider} sync failed`, e instanceof Error ? e.message : e);
    const message = friendly(provider, e);
    await supabase.rpc("record_connection_error", { conn: id, message });
    refresh();
    return { error: message };
  }
}

/** Removes a commerce connection and its sealed key. Numbers already synced stay. */
export async function disconnectCommerce(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can disconnect services." };
  const supabase = await createClient();
  const { data: conn } = await supabase.from("connections").select("id, provider").eq("id", text(fd, "id")).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  const { error } = await supabase.from("connections").delete().eq("id", conn.id);
  if (error) {
    console.error("[money] disconnect failed", error.message);
    return { error: "We couldn't disconnect it. Please try again." };
  }
  refresh();
  return { ok: "Disconnected." };
}
