// Resend webhook payloads, reduced to what climbOS records.
export type ResendEvent = {
  type?: string;
  created_at?: string;
  data?: { email_id?: string; to?: string[] | string; bounce?: { type?: string } };
};

/** Maps Resend's event names to ours; null means ignore. */
export function eventType(e: ResendEvent): string | null {
  switch (e.type) {
    case "email.bounced":
      // Soft (transient) bounces are retried by Resend; only permanent ones suppress.
      return e.data?.bounce?.type && e.data.bounce.type.toLowerCase() !== "permanent" ? "soft_bounced" : "bounced";
    case "email.complained":
      return "complained";
    case "email.opened":
      return "opened";
    case "email.delivered":
      return "delivered";
    case "email.clicked":
      return "clicked";
    case "email.delivery_delayed":
      return "delayed";
    default:
      return null;
  }
}

/** Event types that change a receipt (and may suppress an address). */
const ACTS_ON_RECEIPT = new Set(["bounced", "complained", "opened"]);

/**
 * Resend can report a bounce before the send runner has saved the message's
 * receipt (the id is only known once Resend answers the send). Such an event
 * is answered 503 so Resend retries it (after 5 s, 5 min, 30 min, ...); once it
 * is two hours old it is recorded as it is, since by then the message wasn't
 * sent by a journey (Supabase sign-in emails, for example).
 */
export const RECEIPT_WAIT_MS = 2 * 60 * 60 * 1000;

export function waitForReceipt(type: string, eventCreatedAt: string | null | undefined, now = Date.now()): boolean {
  if (!ACTS_ON_RECEIPT.has(type)) return false;
  const t = eventCreatedAt ? Date.parse(eventCreatedAt) : Number.NaN;
  if (!Number.isFinite(t)) return false;
  return now - t < RECEIPT_WAIT_MS;
}
