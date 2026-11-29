// @climbos/webhooks: outgoing webhooks signed the Standard Webhooks / Svix
// way, so receivers can verify them with any Svix or Standard Webhooks
// library. Pure functions; the caller passes fetch and DNS lookup in.
//
// Signature: HMAC-SHA256 over "<id>.<timestamp>.<body>" keyed with the
// base64-decoded part of the endpoint's "whsec_..." secret, sent as
// "v1,<base64>" in webhook-signature (and svix-signature).

import { createHmac } from "node:crypto";
import { isIP } from "node:net";

export const WEBHOOK_USER_AGENT = "climbOS-Webhooks/1.0 (+https://climbos.app/docs/api)";

/** Retry delays in seconds after each failed attempt (Svix's schedule; the database applies it). */
export const RETRY_SCHEDULE_SECONDS = [5, 300, 1800, 7200, 18000, 36000, 36000] as const;

function secretKey(secret: string): Buffer {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (key.length < 16) throw new Error("Webhook secret is too short.");
  return key;
}

/** "v1,<base64 HMAC-SHA256>" for one message. */
export function signWebhook(secret: string, id: string, timestamp: number | string, body: string): string {
  return `v1,${createHmac("sha256", secretKey(secret)).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

/** Message id as sent in headers: "msg_" + the delivery id without dashes. */
export function webhookMessageId(deliveryId: string): string {
  return `msg_${deliveryId.replace(/-/g, "")}`;
}

/** The signed headers for one attempt. */
export function webhookHeaders(secret: string, id: string, body: string, now: Date = new Date()): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000);
  const signature = signWebhook(secret, id, timestamp, body);
  return {
    "content-type": "application/json",
    "user-agent": WEBHOOK_USER_AGENT,
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": signature,
  };
}

// ---------------------------------------------------------------------------
// Address checks (no requests into private networks)
// ---------------------------------------------------------------------------

function ipv4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  const [a = 0, b = 0] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and reserved addresses. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return ipv4Private(ip);
  if (kind !== 6) return true;
  const v = ip.toLowerCase();
  if (v === "::" || v === "::1") return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Private(mapped[1]!);
  return /^(fc|fd|fe[89ab]|ff)/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8");
}

/** Why a webhook URL can't be used, or null if it can. Checks the address only, not DNS. */
export function checkWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That isn't a valid address.";
  }
  if (url.protocol !== "https:") return "Webhook addresses must start with https://.";
  if (url.username || url.password) return "Webhook addresses can't contain a username or password.";
  if (url.port && url.port !== "443" && url.port !== "8443") return "Use port 443 or 8443.";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return "Webhook addresses must be on the public internet.";
  }
  if (isIP(host) && isPrivateAddress(host)) return "Webhook addresses must be on the public internet.";
  if (!isIP(host) && !host.includes(".")) return "Webhook addresses must be on the public internet.";
  if (raw.length > 2000) return "That address is too long.";
  return null;
}

// ---------------------------------------------------------------------------
// Sending one delivery
// ---------------------------------------------------------------------------

export type WebhookDelivery = {
  /** Delivery id (uuid). Stays the same across retries, so receivers can de-duplicate. */
  id: string;
  url: string;
  secret: string;
  /** The JSON body: { type, timestamp, data }. */
  payload: unknown;
};

export type DeliverDeps = {
  fetch: typeof fetch;
  /** Resolves a host name to its addresses; when given, private addresses are refused. */
  lookup?: (host: string) => Promise<string[]>;
  now?: () => Date;
  timeoutMs?: number;
};

export type DeliveryResult = {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
};

/**
 * Sends one signed delivery. Any 2xx counts as delivered; redirects are not
 * followed (they count as failures). Never throws.
 */
export async function deliverWebhook(delivery: WebhookDelivery, deps: DeliverDeps): Promise<DeliveryResult> {
  const now = deps.now ?? (() => new Date());
  const started = Date.now();
  const done = (ok: boolean, statusCode: number | null, error: string | null): DeliveryResult => ({
    ok,
    statusCode,
    error: error ? error.slice(0, 500) : null,
    durationMs: Date.now() - started,
  });

  const problem = checkWebhookUrl(delivery.url);
  if (problem) return done(false, null, problem);
  const host = new URL(delivery.url).hostname.replace(/^\[|\]$/g, "");
  if (deps.lookup && !isIP(host)) {
    try {
      const addresses = await deps.lookup(host);
      if (addresses.length === 0) return done(false, null, "The host name didn't resolve.");
      if (addresses.some(isPrivateAddress)) return done(false, null, "The host name points to a private network address.");
    } catch {
      return done(false, null, "The host name didn't resolve.");
    }
  }

  const body = JSON.stringify(delivery.payload);
  const headers = webhookHeaders(delivery.secret, webhookMessageId(delivery.id), body, now());
  try {
    const res = await deps.fetch(delivery.url, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
    });
    // Drain a little of the body so the connection can be reused; ignore its content.
    await res.text().catch(() => "");
    if (res.status >= 200 && res.status < 300) return done(true, res.status, null);
    return done(false, res.status, `The endpoint answered ${res.status}.`);
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError") return done(false, null, "The endpoint didn't answer in time.");
    return done(false, null, "Couldn't connect to the endpoint.");
  }
}
