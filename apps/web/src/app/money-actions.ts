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
import { open, seal } from "@/lib/secrets";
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

type Secret = { accessToken?: string; consumerKey?: string; consumerSecret?: string; secretKey?: string };

const text = (fd: FormData, k: string, max = 400) => String(fd.get(k) ?? "").trim().slice(0, max);

function connectorFor(provider: CommerceProvider, s: Secret, settings: CommerceSettings): Connector {
  if (provider === "shopify") return shopify({ shop: settings.shop ?? "", accessToken: s.accessToken ?? "" });
  if (provider === "woocommerce") return woocommerce({ siteUrl: settings.siteUrl ?? "", consumerKey: s.consumerKey ?? "", consumerSecret: s.consumerSecret ?? "" });
  return stripe({ secretKey: s.secretKey ?? "" });
}

function friendly(provider: CommerceProvider, e: unknown): string {
  const name = PROVIDER_LABELS[provider];
  if (e instanceof CommerceApiError) {
    if (e.status === 401 || e.status === 403) return `${name} refused the key. Check it has read access to orders, products and customers, then connect again.`;
    if (e.status === 404) return `${name} couldn't find that store. Check the address.`;
    if (e.status === 429) return `${name} is rate limiting us. Try again in a few minutes.`;
    if (e.status >= 500) return `${name} had a problem on their side. Try again later.`;
  }
  return `We couldn't reach ${name}. Check the details and try again.`;
}

/** Reads one page of products to prove the credentials work before saving them. */
async function probe(c: Connector) {
  const it = c.fetchProducts()[Symbol.asyncIterator]();
  await it.next();
  await it.return?.();
}

/** Saves a Shopify, WooCommerce or Stripe connection. The secret is sealed and never shown again. */
export async function connectCommerce(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await workspaceBySlug(text(fd, "slug"));
  if (!ws || ws.role === "viewer") return { error: "Only owners and editors can connect services." };
  const provider = text(fd, "provider");
  if (!isCommerceProvider(provider)) return { error: "Choose Shopify, WooCommerce or Stripe." };

  let secret: Secret;
  let settings: CommerceSettings = {};
  let externalId: string;
  let label: string;
  if (provider === "shopify") {
    const shop = text(fd, "shop").toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const full = shop.includes(".") ? shop : `${shop}.myshopify.com`;
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(full)) return { error: "Use your store's myshopify.com address, like yourstore.myshopify.com." };
    const token = text(fd, "accessToken");
    if (token.length < 20) return { error: "Paste the Admin API access token from your Shopify custom app." };
    secret = { accessToken: token };
    settings = { shop: full };
    externalId = full;
    label = full;
  } else if (provider === "woocommerce") {
    let url: URL;
    try {
      url = new URL(text(fd, "siteUrl"));
    } catch {
      return { error: "Enter your store's full address, starting with https://" };
    }
    if (url.protocol !== "https:") return { error: "WooCommerce keys are only sent over HTTPS. Use an https:// address." };
    const consumerKey = text(fd, "consumerKey");
    const consumerSecret = text(fd, "consumerSecret");
    if (!consumerKey.startsWith("ck_") || !consumerSecret.startsWith("cs_")) return { error: "Paste the consumer key (ck_…) and consumer secret (cs_…) from WooCommerce › Settings › Advanced › REST API." };
    secret = { consumerKey, consumerSecret };
    const siteUrl = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    settings = { siteUrl };
    externalId = url.host.toLowerCase();
    label = url.host.toLowerCase();
  } else {
    const key = text(fd, "secretKey");
    if (key.startsWith("pk_")) return { error: "That's a publishable key. Create a restricted key (rk_…) with read access instead." };
    if (!/^(rk|sk)_(live|test)_[A-Za-z0-9]{10,}$/.test(key)) return { error: "Paste a restricted key that starts with rk_live_ or rk_test_." };
    secret = { secretKey: key };
    externalId = key.includes("_test_") ? "test" : "live";
    label = key.includes("_test_") ? "Stripe (test mode)" : "Stripe";
  }

  try {
    await probe(connectorFor(provider, secret, settings));
  } catch (e) {
    console.error(`[money] ${provider} connection check failed`, e instanceof Error ? e.message : e);
    return { error: friendly(provider, e) };
  }

  let sealedSecret: string;
  try {
    sealedSecret = seal(JSON.stringify(secret));
  } catch (e) {
    console.error("[money] sealing failed", e instanceof Error ? e.message : e);
    return { error: "Connections aren't switched on for this copy of Climbos yet." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_connection", {
    ws: ws.id,
    provider_in: provider,
    external_id_in: externalId,
    label,
    scopes_in: ["read"],
    secret: sealedSecret,
    settings_in: settings,
  });
  if (error) {
    console.error("[money] save_connection failed", error.message);
    return { error: "We couldn't save the connection. Please try again." };
  }
  refresh();
  return { ok: `${PROVIDER_LABELS[provider]} connected. Now sync the last 12 months.` };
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
  const { data: conn } = await supabase.from("connections").select("id, provider, settings").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!conn || !isCommerceProvider(conn.provider)) return { error: "Connection not found." };
  const provider = conn.provider;
  const settings = (conn.settings ?? {}) as CommerceSettings;

  try {
    const { data: sealed, error: secretError } = await supabase.rpc("connection_secret", { conn: id });
    if (secretError || !sealed) throw new Error(secretError?.message ?? "No secret stored");
    const c = connectorFor(provider, JSON.parse(open(String(sealed))) as Secret, settings);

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
    const { error: saveError } = await supabase
      .from("connections")
      .update({ settings: next, status: "connected", updated_at: new Date().toISOString() })
      .eq("id", id);
    if (saveError) throw new Error(`save settings: ${saveError.message}`);
    refresh();
    const partial = next.sync!.partial ? " The store is large, so this sync stopped early; sync again to continue." : "";
    return { ok: `Synced ${orders.items.length.toLocaleString("en-GB")} orders into ${written.toLocaleString("en-GB")} daily numbers.${partial}` };
  } catch (e) {
    console.error(`[money] ${provider} sync failed`, e instanceof Error ? e.message : e);
    const message = friendly(provider, e);
    await supabase.from("connections").update({ status: "error", last_error: message }).eq("id", id);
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
