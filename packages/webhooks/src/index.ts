// @climbos/webhooks: outgoing webhooks signed the Standard Webhooks / Svix
// way, so receivers can verify them with any Svix or Standard Webhooks
// library. Pure functions; the caller passes fetch and DNS lookup in.
//
// Signature: HMAC-SHA256 over "<id>.<timestamp>.<body>" keyed with the
// base64-decoded part of the endpoint's "whsec_..." secret, sent as
// "v1,<base64>" in webhook-signature (and svix-signature).
//
// Deliveries resolve the host once, refuse private addresses, then connect
// to that same checked address (pinned.ts), so a second DNS answer can't
// point the request into a private network.

import { createHmac } from "@climbos/platform/crypto";
import { lookup as dnsLookup } from "@climbos/platform/dns";
import { isIP } from "@climbos/platform/net";
import { pinnedHttpsTransport, type Transport } from "./pinned";

export { pinnedHttpsTransport, pinnedLookup, PinnedAddressError, type PinnedRequest, type PinnedResponse, type Transport } from "./pinned";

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
  const [a = 0, b = 0, c = 0] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** The eight 16-bit groups of an IPv6 address (with any embedded IPv4 part), or null. */
function ipv6Groups(ip: string): number[] | null {
  let v = ip.toLowerCase();
  const zone = v.indexOf("%");
  if (zone >= 0) v = v.slice(0, zone);
  const tail = v.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number];
    v = `${v.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = v.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/**
 * True for loopback, private, link-local, carrier-grade NAT, multicast,
 * documentation and other reserved addresses, including IPv4 addresses
 * written inside IPv6 (::ffff:10.0.0.1, ::ffff:a00:1, 6to4, NAT64, Teredo)
 * and Fly's private network (fdaa::/16).
 */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return ipv4Private(ip);
  if (kind !== 6) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // :: and ::1, IPv4-compatible (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d).
  if (firstFiveZero && g5 === 0) return g6 === 0 || ipv4Private(v4From(g6, g7));
  if (firstFiveZero && g5 === 0xffff) return ipv4Private(v4From(g6, g7));
  if (g0 === 0x64 && g1 === 0xff9b) return true; // NAT64
  if (g0 === 0x2002) return ipv4Private(v4From(g1, g2)); // 6to4
  if (g0 === 0x2001 && g1 === 0) return true; // Teredo
  if (g0 === 0x2001 && g1 === 0xdb8) return true; // documentation
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local, includes Fly's fdaa::/16
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return g0 === 0; // anything else in ::/16 is reserved
}

const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"];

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
  const host = webhookHost(url);
  if (!host || host === "localhost" || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) {
    return "Webhook addresses must be on the public internet.";
  }
  if (isIP(host) && isPrivateAddress(host)) return "Webhook addresses must be on the public internet.";
  if (!isIP(host) && !host.includes(".")) return "Webhook addresses must be on the public internet.";
  if (raw.length > 2000) return "That address is too long.";
  return null;
}

/** The URL's host without IPv6 brackets or a trailing dot, lowercased. */
function webhookHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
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
  /**
   * Tests only: send through this fetch instead of the pinned transport.
   * fetch resolves the host again itself, so the address can't be pinned.
   */
  fetch?: typeof fetch;
  /** Sends to the checked address; defaults to node:https pinned to it. */
  transport?: Transport;
  /** Resolves a host name to its addresses; defaults to DNS with a 5 second limit. */
  lookup?: (host: string) => Promise<string[]>;
  now?: () => Date;
  /** Per request; defaults to 10 seconds. */
  timeoutMs?: number;
};

export type DeliveryResult = {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
};

/** At most this much of an endpoint's answer is read; its content is ignored. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const LOOKUP_TIMEOUT_MS = 5_000;

export async function defaultLookup(host: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("DNS lookup timed out.")), LOOKUP_TIMEOUT_MS);
  });
  try {
    const found = await Promise.race([dnsLookup(host, { all: true, verbatim: true }), timeout]);
    return found.map((a) => a.address);
  } finally {
    clearTimeout(timer);
  }
}

const defaultTransport = pinnedHttpsTransport((ip) => !isPrivateAddress(ip));

/** Reads at most maxBytes of a fetch response body, then cancels the rest. */
async function drainCapped(res: Response, maxBytes: number): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  let read = 0;
  try {
    while (read < maxBytes) {
      const { done, value } = await reader.read();
      if (done) return;
      read += value?.byteLength ?? 0;
    }
    await reader.cancel().catch(() => {});
  } catch {
    // The body is ignored; a broken stream doesn't change the status.
  }
}

/**
 * Sends one signed delivery. Any 2xx counts as delivered; redirects are not
 * followed (they count as failures). Never throws.
 */
export async function deliverWebhook(delivery: WebhookDelivery, deps: DeliverDeps): Promise<DeliveryResult> {
  const now = deps.now ?? (() => new Date());
  const started = Date.now();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const done = (ok: boolean, statusCode: number | null, error: string | null): DeliveryResult => ({
    ok,
    statusCode,
    error: error ? error.slice(0, 500) : null,
    durationMs: Date.now() - started,
  });

  const problem = checkWebhookUrl(delivery.url);
  if (problem) return done(false, null, problem);
  const url = new URL(delivery.url);
  const host = webhookHost(url);

  // Resolve once and check every answer; the request then goes to that address.
  let address: string;
  if (isIP(host)) {
    address = host;
  } else {
    let addresses: string[];
    try {
      addresses = await (deps.lookup ?? defaultLookup)(host);
    } catch {
      return done(false, null, "The host name didn't resolve.");
    }
    if (addresses.length === 0) return done(false, null, "The host name didn't resolve.");
    if (addresses.some(isPrivateAddress)) return done(false, null, "The host name points to a private network address.");
    address = addresses[0]!;
  }

  const body = JSON.stringify(delivery.payload);
  let headers: Record<string, string>;
  try {
    headers = webhookHeaders(delivery.secret, webhookMessageId(delivery.id), body, now());
  } catch {
    // A broken secret fails this delivery only, never the rest of the batch.
    return done(false, null, "The endpoint's signing secret isn't valid. Create the endpoint again.");
  }

  try {
    let status: number;
    if (deps.fetch) {
      const res = await deps.fetch(delivery.url, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      await drainCapped(res, MAX_RESPONSE_BYTES);
      status = res.status;
    } else {
      status = (await (deps.transport ?? defaultTransport)({ url, address, headers, body, timeoutMs, maxBodyBytes: MAX_RESPONSE_BYTES })).status;
    }
    if (status >= 200 && status < 300) return done(true, status, null);
    return done(false, status, `The endpoint answered ${status}.`);
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "TimeoutError" || name === "AbortError") return done(false, null, "The endpoint didn't answer in time.");
    if (name === "PinnedAddressError") return done(false, null, "The host name points to a private network address.");
    return done(false, null, "Couldn't connect to the endpoint.");
  }
}
