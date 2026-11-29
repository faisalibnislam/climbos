import "server-only";
// Polar (polar.sh) billing: Polar is the merchant of record, so it takes the
// payment, sales tax and VAT; climbOS only creates checkouts, opens the
// customer portal and listens to webhooks.
//
// Talks to Polar's REST API with fetch and an organisation access token:
//   POLAR_ACCESS_TOKEN   organisation access token (server-only)
//   POLAR_SERVER         "sandbox" (default) or "production"
//   POLAR_WEBHOOK_SECRET webhook signing secret (server-only)
//   POLAR_PRODUCT_*      product ids (see .env.example); the platform setting
//                        `polar_products` fills any that are missing
//
// Nothing here calls Polar unless POLAR_ACCESS_TOKEN is set, and tests stub
// fetch. Request and payload fields were checked on 2026-11-29 against
// Polar's OpenAPI spec (https://api.polar.sh/openapi.json) and webhook docs
// (https://polar.sh/docs/integrate/webhooks/delivery).
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "./supabase/admin";
import { PLANS, TOPUP_PACKS, type PaidPlanId, type TopupPack } from "./plans";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type PolarServer = "sandbox" | "production";

export function polarServer(): PolarServer {
  return process.env.POLAR_SERVER === "production" ? "production" : "sandbox";
}

export function polarApiBase(server: PolarServer = polarServer()): string {
  // checked 2026-11-29 against https://api.polar.sh/openapi.json (servers)
  return server === "production" ? "https://api.polar.sh" : "https://sandbox-api.polar.sh";
}

export function polarConfigured(): boolean {
  return Boolean(process.env.POLAR_ACCESS_TOKEN);
}

export type ProductMap = {
  plans: Partial<Record<PaidPlanId, string>>;
  topups: Record<string, string>;
};

const PRODUCT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const clean = (v: unknown): string | undefined => (typeof v === "string" && PRODUCT_ID.test(v.trim()) ? v.trim() : undefined);

/** Env var holding a plan's or pack's Polar product id, e.g. POLAR_PRODUCT_STARTER, POLAR_PRODUCT_CREDITS_1000. */
export function productEnvName(id: string): string {
  return `POLAR_PRODUCT_${id.toUpperCase()}`;
}

/** Product ids from env, falling back to the `polar_products` platform setting ({plans: {...}, topups: {...}}). */
export function buildProductMap(env: Record<string, string | undefined>, setting?: unknown): ProductMap {
  const s = (setting && typeof setting === "object" ? setting : {}) as { plans?: Record<string, unknown>; topups?: Record<string, unknown> };
  const map: ProductMap = { plans: {}, topups: {} };
  for (const p of PLANS) {
    if (p.id === "free") continue;
    const id = clean(env[productEnvName(p.id)]) ?? clean(s.plans?.[p.id]);
    if (id) map.plans[p.id] = id;
  }
  for (const pack of TOPUP_PACKS) {
    const id = clean(env[productEnvName(pack.id)]) ?? clean(s.topups?.[pack.id]);
    if (id) map.topups[pack.id] = id;
  }
  return map;
}

/** The product map for this server. Reads platform_settings with the service-role client when it can. */
export async function productMap(): Promise<ProductMap> {
  let setting: unknown;
  const admin = createAdminClient();
  if (admin) {
    const { data } = await admin.from("platform_settings").select("value").eq("key", "polar_products").maybeSingle();
    setting = data?.value;
  }
  return buildProductMap(process.env, setting);
}

export function planForProduct(map: ProductMap, productId: string | null | undefined): PaidPlanId | undefined {
  if (!productId) return undefined;
  return (Object.entries(map.plans) as [PaidPlanId, string][]).find(([, id]) => id === productId)?.[0];
}

export function packForProduct(map: ProductMap, productId: string | null | undefined): TopupPack | undefined {
  if (!productId) return undefined;
  const packId = Object.entries(map.topups).find(([, id]) => id === productId)?.[0];
  return TOPUP_PACKS.find((p) => p.id === packId);
}

// ---------------------------------------------------------------------------
// REST calls
// ---------------------------------------------------------------------------

export class PolarError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "PolarError";
  }
}

async function polarFetch<T>(path: string, body: unknown): Promise<T> {
  const token = process.env.POLAR_ACCESS_TOKEN;
  if (!token) throw new PolarError("Billing isn't set up on this server.");
  const res = await fetch(`${polarApiBase()}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  if (!res.ok) {
    // Polar's error bodies can echo input; keep only the status.
    throw new PolarError(`Polar answered ${res.status}.`, res.status);
  }
  return (await res.json()) as T;
}

export type CheckoutInput = {
  productId: string;
  workspaceId: string;
  successUrl: string;
  customerEmail?: string | null;
  /** Extra metadata copied onto the order/subscription (strings only). */
  metadata?: Record<string, string>;
};

/** Creates a Polar checkout session and returns its hosted URL. */
export async function createCheckout(input: CheckoutInput): Promise<{ id: string; url: string }> {
  const out = await polarFetch<{ id?: string; url?: string }>("/v1/checkouts/", {
    products: [input.productId], // required, min 1. // checked 2026-11-29 against https://api.polar.sh/openapi.json (CheckoutProductsCreate)
    success_url: input.successUrl, // Polar replaces {CHECKOUT_ID} in it (same schema)
    external_customer_id: input.workspaceId, // links to, or creates, the Polar customer with this external id
    customer_email: input.customerEmail ?? undefined,
    metadata: { workspace_id: input.workspaceId, ...input.metadata }, // keys <= 40 chars, string values <= 500; copied to the order and subscription
  });
  if (!out.url || !out.id) throw new PolarError("Polar didn't return a checkout link.");
  return { id: out.id, url: out.url };
}

/** A short-lived link to Polar's customer portal (invoices, payment method, cancel). */
export async function createPortalLink(customer: { polarCustomerId?: string | null; workspaceId: string }): Promise<string> {
  const body = customer.polarCustomerId
    ? { customer_id: customer.polarCustomerId }
    : { external_customer_id: customer.workspaceId }; // checked 2026-11-29 against https://api.polar.sh/openapi.json (CustomerSessionCustomerExternalIDCreate)
  const out = await polarFetch<{ customer_portal_url?: string }>("/v1/customer-sessions/", body);
  if (!out.customer_portal_url) throw new PolarError("Polar didn't return a portal link.");
  return out.customer_portal_url;
}

// ---------------------------------------------------------------------------
// Webhooks (Standard Webhooks signatures)
// ---------------------------------------------------------------------------

const TOLERANCE_SECONDS = 5 * 60;

/**
 * The HMAC keys to try for a webhook secret. Polar shows a "whsec_…" secret.
 * Endpoints created on or after 2026-09-08 use Standard Webhooks, where the
 * key is the base64 part after "whsec_"; older endpoints use the UTF-8 bytes
 * of the whole "whsec_…" string. Polar's SDK tries both, and so do we.
 * checked 2026-11-29 against https://polar.sh/docs/integrate/webhooks/delivery
 */
function webhookKeys(secret: string): Buffer[] {
  const keys: Buffer[] = [];
  if (secret.startsWith("whsec_")) {
    const std = Buffer.from(secret.slice(6), "base64");
    if (std.length > 0) keys.push(std);
  }
  keys.push(Buffer.from(secret, "utf8"));
  return keys;
}

export type WebhookHeaders = { id: string | null; timestamp: string | null; signature: string | null };

/** Checks webhook-id / webhook-timestamp / webhook-signature, timing-safe, within 5 minutes. */
export function verifyPolarWebhook(secret: string, headers: WebhookHeaders, body: string, now: Date = new Date()): boolean {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const given = signature
    .split(" ")
    .map((part) => part.split(",", 2))
    .filter(([version, sig]) => version === "v1" && Boolean(sig))
    .map(([, sig]) => Buffer.from(sig, "base64"));
  for (const key of webhookKeys(secret)) {
    const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
    if (given.some((g) => g.length === expected.length && timingSafeEqual(g, expected))) return true;
  }
  return false;
}

/**
 * Signs like Polar does. For tests. `scheme` picks the Standard Webhooks key
 * (base64 after "whsec_") or the legacy key (UTF-8 of the whole secret).
 */
export function signPolarWebhook(secret: string, id: string, timestamp: string, body: string, scheme: "standard" | "legacy" = "standard"): string {
  const keys = webhookKeys(secret);
  const key = scheme === "legacy" ? keys[keys.length - 1] : keys[0];
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

// ---------------------------------------------------------------------------
// Webhook payloads
// ---------------------------------------------------------------------------

export const SUBSCRIPTION_EVENTS = [
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.revoked",
  "subscription.past_due",
  "subscription.paused",
  "subscription.resumed",
  "subscription.cycled",
] as const; // checked 2026-11-29 against https://api.polar.sh/openapi.json (webhooks)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// checked 2026-11-29 against https://api.polar.sh/openapi.json (SubscriptionStatus)
const SUB_STATUSES = ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused", "trial_ended"];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : null);
const time = (v: unknown): string | null => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

export type PolarEvent = { type: string; data: Obj };

export function parsePolarEvent(body: string): PolarEvent | null {
  try {
    const raw = obj(JSON.parse(body));
    const type = str(raw.type);
    return type ? { type, data: obj(raw.data) } : null;
  } catch {
    return null;
  }
}

/** The workspace an object belongs to: checkout metadata first, then the customer's external id. */
export function workspaceFrom(data: Obj): string | null {
  const meta = obj(data.metadata);
  const customer = obj(data.customer);
  for (const v of [meta.workspace_id, customer.external_id]) {
    if (typeof v === "string" && UUID.test(v)) return v.toLowerCase();
  }
  return null;
}

export function customerFrom(data: Obj): { id: string | null; email: string | null } {
  const customer = obj(data.customer);
  return { id: str(data.customer_id) ?? str(customer.id), email: str(customer.email) };
}

export type SubscriptionUpdate = {
  subId: string;
  status: string;
  productId: string | null;
  customerId: string | null;
  interval: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  cancelAt: string | null;
  canceledAt: string | null;
  endedAt: string | null;
  modifiedAt: string | null;
};

/** Reads a subscription.* payload. Returns null when it lacks an id or a known status. */
export function parseSubscription(type: string, data: Obj, now: Date = new Date()): SubscriptionUpdate | null {
  const subId = str(data.id);
  let status = str(data.status);
  if (!subId || !status || !SUB_STATUSES.includes(status)) return null;
  let endedAt = time(data.ended_at);
  // A revoked subscription ends now, even if the payload doesn't say so.
  if (type === "subscription.revoked") {
    status = "canceled";
    endedAt = endedAt ?? now.toISOString();
  }
  return {
    subId,
    status,
    productId: str(data.product_id) ?? str(obj(data.product).id),
    customerId: customerFrom(data).id,
    interval: str(data.recurring_interval), // "day" | "week" | "month" | "year". // checked 2026-11-29 against https://api.polar.sh/openapi.json (RecurringInterval)
    periodStart: time(data.current_period_start),
    periodEnd: time(data.current_period_end),
    cancelAtPeriodEnd: data.cancel_at_period_end === true,
    cancelAt: time(data.ends_at), // "the timestamp when the subscription will end". // checked 2026-11-29 against https://api.polar.sh/openapi.json (Subscription)
    canceledAt: time(data.canceled_at),
    endedAt,
    modifiedAt: time(data.modified_at),
  };
}

export type PaidOrder = { orderId: string; productId: string | null; billingReason: string | null; customerId: string | null };

/** Reads an order.paid payload. */
export function parseOrder(data: Obj): PaidOrder | null {
  const orderId = str(data.id);
  if (!orderId) return null;
  return {
    orderId,
    productId: str(data.product_id) ?? str(obj(data.product).id),
    billingReason: str(data.billing_reason), // "purchase" for one-off products; subscription_* otherwise. // checked 2026-11-29 against https://api.polar.sh/openapi.json (OrderBillingReason)
    customerId: customerFrom(data).id,
  };
}

/**
 * The refunded share (0 to 1] of an order.refunded payload: refunded_amount
 * over total_amount (or amount), both in minor units. Null when nothing was refunded.
 * verify: field names against https://api.polar.sh/openapi.json (Order) before relying on partial refunds.
 */
export function refundedShare(data: Obj): number | null {
  const refunded = typeof data.refunded_amount === "number" ? data.refunded_amount : null;
  const total = typeof data.total_amount === "number" ? data.total_amount : typeof data.amount === "number" ? data.amount : null;
  if (refunded === null || refunded <= 0) return null;
  if (total === null || total <= 0) return 1;
  return Math.min(1, refunded / total);
}
