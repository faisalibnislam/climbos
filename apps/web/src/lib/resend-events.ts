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
