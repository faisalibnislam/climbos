// Verifies Svix-style webhook signatures, the scheme Resend uses:
// HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<raw body>" with the
// base64-decoded part of a "whsec_..." secret, sent as "v1,<base64>" entries
// (space-separated) in the svix-signature header, compared in constant time.
// Svix leaves the timestamp window to the receiver; 5 minutes is what its
// own libraries use.
// checked 2026-11-29 against https://docs.svix.com/receiving/verifying-payloads/how-manual
// and https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests
import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 5 * 60;

export function verifySvix(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  now: Date = new Date(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();

  for (const part of signature.split(" ")) {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) continue;
    const given = Buffer.from(sig, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}

/** Signs like Svix does. For tests. */
export function signSvix(secret: string, id: string, timestamp: string, body: string): string {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}
