// One store sync, shared by the web app (inline, WORKER_ENABLED off) and the
// worker (commerce_sync job), so both pull and write exactly the same thing.
// Storage goes through a small port: the web app passes Supabase RPC calls,
// the worker SQL run as the person who asked. Sealing and opening secrets
// stays with the caller, which holds CONNECTIONS_KEY.

import { fillCustomerTotals } from "./customers";
import { ordersToFacts } from "./facts";
import { CommerceApiError } from "./http";
import { productInsights, trimInsights } from "./insights";
import { shopifyNeedsRefresh, shopifyRefresh } from "./oauth";
import { DAY_MS, isoDay, PROVIDER_LABELS, type CommerceProvider, type CommerceSettings } from "./providers";
import { shopify } from "./shopify";
import { stripe } from "./stripe";
import type { Connector, Customer, HttpOptions, Order, Product } from "./types";
import { woocommerce } from "./woocommerce";

// What is sealed for each provider. Shopify: an expiring offline token from
// the app install (older tokens have no expiry). Stripe: the account that
// installed climbOS's Stripe App (read with the platform key), or for
// connections made before that, the account's own restricted key.
// WooCommerce: the read-only key pair the store handed over, plus the store
// address it was approved for.
export type CommerceSecret = {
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

/** The platform's own app credentials: Shopify's for renewing tokens, Stripe's secret key for Stripe App installs. */
export type CommerceApps = {
  shopify?: { clientId: string; clientSecret: string } | null;
  stripeSecretKey?: string | null;
};

/** The connection has to be made again (or a platform app isn't available); syncing again won't help. */
export class ReconnectError extends Error {
  override name = "ReconnectError";
}

/** The worker is shutting down: nothing was written after this point, so the sync can simply run again. */
export class SyncStoppedError extends Error {
  override name = "SyncStoppedError";
  constructor() {
    super("Stopped before finishing; it will run again.");
  }
}

/** Bounds that keep one sync inside a page request's 300 second limit. */
export const SYNC_LIMITS = {
  budgetMs: 230_000,
  maxOrders: 25_000,
  maxProducts: 5_000,
  maxCustomers: 20_000,
  factBatch: 2_000,
  insightDays: 90,
} as const;

export function commerceConnector(provider: CommerceProvider, s: CommerceSecret, settings: CommerceSettings, apps: CommerceApps, http: HttpOptions = {}): Connector {
  if (provider === "shopify") return shopify({ ...http, shop: settings.shop ?? "", accessToken: s.accessToken ?? "" });
  if (provider === "woocommerce") {
    // The store address is sealed with the keys, so editing the connection's settings can't
    // send them anywhere else. Connections made before that have to be connected again.
    if (!s.siteUrl) throw new ReconnectError("Disconnect WooCommerce and connect it again so climbOS can keep syncing.");
    return woocommerce({ ...http, siteUrl: s.siteUrl, consumerKey: s.consumerKey ?? "", consumerSecret: s.consumerSecret ?? "" });
  }
  if (s.stripeAccount) {
    if (!apps.stripeSecretKey) throw new ReconnectError("Stripe isn't available right now. Try again later.");
    return stripe({ ...http, secretKey: apps.stripeSecretKey, stripeAccount: s.stripeAccount });
  }
  return stripe({ ...http, secretKey: s.secretKey ?? "" });
}

/** What to tell the person when a sync fails. Never includes the platform's own error text. */
export function syncErrorMessage(provider: CommerceProvider, e: unknown): string {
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

/** True when running the same sync again can't succeed (access gone, store gone, bad request). */
export function isPermanentSyncError(e: unknown): boolean {
  if (e instanceof ReconnectError) return true;
  return e instanceof CommerceApiError && e.status >= 400 && e.status < 500 && e.status !== 429;
}

/** What to tell the person when reading orders for segments fails. */
export const segmentsErrorMessage = (provider: CommerceProvider) =>
  `We couldn't read orders from ${PROVIDER_LABELS[provider]}. Check the connection on the Money page, then try again.`;

/** Reading and saving a connection's secret. The caller opens and seals it. */
export type SecretPort = {
  secret(): Promise<CommerceSecret>;
  /** Stores a renewed secret straight away (Shopify's refresh token rotates). */
  saveSecret(next: CommerceSecret): Promise<void>;
};

/**
 * Renews a Shopify token that is about to expire and saves the new pair
 * straight away. Other secrets come back as they are.
 */
export async function freshCommerceSecret(
  provider: CommerceProvider,
  s: CommerceSecret,
  settings: CommerceSettings,
  apps: CommerceApps,
  save: (next: CommerceSecret) => Promise<void>,
  http: Pick<HttpOptions, "fetch"> = {},
): Promise<CommerceSecret> {
  if (provider !== "shopify" || !shopifyNeedsRefresh(s)) return s;
  const app = apps.shopify;
  if (!app) throw new ReconnectError("Shopify isn't available right now. Try again later.");
  let next: CommerceSecret;
  try {
    next = await shopifyRefresh({ shop: settings.shop ?? "", clientId: app.clientId, clientSecret: app.clientSecret, refreshToken: s.refreshToken! }, http.fetch ? { fetch: http.fetch } : {});
  } catch (e) {
    if (e instanceof CommerceApiError && e.status >= 400 && e.status < 500 && e.status !== 429) {
      throw new ReconnectError("Shopify asked climbOS to sign in again. Disconnect the store and connect it again.");
    }
    throw e;
  }
  await save(next);
  return next;
}

/** Opens the connection's secret (renewing a Shopify token when due) and builds its connector. */
export async function openConnector(o: { provider: CommerceProvider; settings: CommerceSettings; apps: CommerceApps; port: SecretPort; http?: HttpOptions }): Promise<Connector> {
  const stored = await o.port.secret();
  const s = await freshCommerceSecret(o.provider, stored, o.settings, o.apps, (next) => o.port.saveSecret(next), o.http);
  return commerceConnector(o.provider, s, o.settings, o.apps, o.http);
}

/** Collects from an async iterable until it ends, hits the cap, runs out of time or is told to stop. */
async function take<T>(it: AsyncIterable<T>, cap: number, deadline: number, now: () => number, stop: () => boolean): Promise<{ items: T[]; cut: boolean }> {
  const items: T[] = [];
  for await (const x of it) {
    items.push(x);
    if (items.length >= cap || now() > deadline || stop()) return { items, cut: true };
  }
  return { items, cut: false };
}

export type FactRow = { date: string; metric: string; dimension: string; value: number };

export type StoreSyncPort = SecretPort & {
  /** upsert_facts for one batch; returns the rows written. Also marks the connection connected. */
  upsertFacts(batch: FactRow[]): Promise<number>;
  /** set_connection_settings with the sync's results. */
  saveSettings(next: CommerceSettings): Promise<void>;
  /** record_connection_error. */
  recordError(message: string): Promise<void>;
};

export type StoreSyncOptions = {
  provider: CommerceProvider;
  settings: CommerceSettings;
  apps: CommerceApps;
  port: StoreSyncPort;
  http?: HttpOptions;
  now?: () => number;
  /** Checked between steps; when true the sync stops before its next write (SyncStoppedError). */
  shouldStop?: () => boolean;
};

export type StoreSyncResult =
  | { ok: true; orders: number; written: number; partial: boolean; settings: CommerceSettings }
  | { ok: false; message: string; permanent: boolean; error: unknown };

/**
 * Pulls the last 12 months of orders, products and customers, writes daily
 * facts and saves the sync's results on the connection. A failure is
 * recorded on the connection (record_connection_error) and returned with a
 * message for the person; a shutdown (shouldStop) throws SyncStoppedError
 * without recording anything.
 */
export async function syncStore(o: StoreSyncOptions): Promise<StoreSyncResult> {
  const now = o.now ?? Date.now;
  const stop = o.shouldStop ?? (() => false);
  const { provider, settings, port } = o;
  try {
    const c = await openConnector(o);

    const started = now();
    const deadline = started + SYNC_LIMITS.budgetMs;
    const sinceDay = isoDay(new Date(started - 365 * DAY_MS));
    const since = `${sinceDay}T00:00:00Z`;
    const orders = await take<Order>(c.fetchOrders(since), SYNC_LIMITS.maxOrders, deadline, now, stop);
    // Products and customers get what time is left, with a floor so a long order pull still leaves room for titles.
    const products = await take<Product>(c.fetchProducts(), SYNC_LIMITS.maxProducts, Math.max(deadline, now() + 20_000), now, stop);
    const customers = await take<Customer>(c.fetchCustomers(since), SYNC_LIMITS.maxCustomers, Math.max(deadline, now() + 15_000), now, stop);
    if (stop()) throw new SyncStoppedError();

    // Orders changed recently but created earlier would give partial old days; keep whole days only.
    const all = ordersToFacts(orders.items).filter((f) => f.date >= sinceDay);
    const counts = new Map<string, number>();
    for (const f of all) if (f.metric === "orders" && !f.dimension) counts.set(f.currency, (counts.get(f.currency) ?? 0) + f.value);
    const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? settings.currency ?? null;
    const kept = all.filter((f) => f.currency === currency);
    const facts: FactRow[] = kept.map((f) => ({ date: f.date, metric: f.metric, dimension: f.dimension ?? "", value: f.value }));

    let written = 0;
    for (let i = 0; i < facts.length; i += SYNC_LIMITS.factBatch) {
      // Facts are upserts, so stopping between batches and running again is safe.
      if (stop()) throw new SyncStoppedError();
      written += await port.upsertFacts(facts.slice(i, i + SYNC_LIMITS.factBatch));
    }

    const to = isoDay(new Date(now()));
    const from = isoDay(new Date(now() - (SYNC_LIMITS.insightDays - 1) * DAY_MS));
    const insights = trimInsights(productInsights(orders.items, products.items, { from, to, currency: currency ?? undefined }));
    const withTotals = fillCustomerTotals(customers.items, orders.items);
    const repeatCustomers = withTotals.length ? withTotals.filter((x) => x.ordersCount >= 2).length / withTotals.length : null;

    const next: CommerceSettings = {
      ...settings,
      currency,
      insights,
      insightsWindow: { from, to },
      sync: {
        at: new Date(now()).toISOString(),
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
    await port.saveSettings(next);
    return { ok: true, orders: orders.items.length, written, partial: next.sync!.partial, settings: next };
  } catch (e) {
    if (e instanceof SyncStoppedError) throw e;
    const message = syncErrorMessage(provider, e);
    await port.recordError(message).catch(() => undefined);
    return { ok: false, message, permanent: isPermanentSyncError(e), error: e };
  }
}

/** What the person is told after a sync that worked. */
export function syncDoneMessage(r: { orders: number; written: number; partial: boolean }): string {
  const partial = r.partial ? " The store is large, so this sync stopped early; sync again to continue." : "";
  return `Synced ${r.orders.toLocaleString("en-GB")} orders into ${r.written.toLocaleString("en-GB")} daily numbers.${partial}`;
}

/** Bounds of the order pull behind "Build segments" (the same as the sync's). */
export const SEGMENT_LIMITS = { budgetMs: 230_000, maxOrders: 25_000 } as const;

/**
 * The last 12 months of orders, for segments (read-only; orders aren't
 * stored). Orders changed recently but created earlier come back too; only
 * the 12-month window is kept.
 */
export async function pullRecentOrders(
  c: Connector,
  o: { now?: () => number; shouldStop?: () => boolean } = {},
): Promise<{ orders: Order[]; since: string; partial: boolean }> {
  const now = o.now ?? Date.now;
  const stop = o.shouldStop ?? (() => false);
  const started = now();
  const since = `${isoDay(new Date(started - 365 * DAY_MS))}T00:00:00Z`;
  const orders: Order[] = [];
  let partial = false;
  for await (const order of c.fetchOrders(since)) {
    if (order.createdAt >= since) orders.push(order);
    if (orders.length >= SEGMENT_LIMITS.maxOrders || now() - started > SEGMENT_LIMITS.budgetMs) {
      partial = true;
      break;
    }
    if (stop()) throw new SyncStoppedError();
  }
  return { orders, since, partial };
}
