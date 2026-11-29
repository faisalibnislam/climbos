export type Contact = {
  id: string;
  email: string | null;
  phone: string | null;
  firstName: string | null;
  consent: "opted_in" | "customer" | "legitimate_interest" | "none";
  kind: "business" | "consumer";
  /** ISO 3166-1 alpha-2 code, for example "GB", "US", "CA", "AU". */
  country: string | null;
  unsubscribed: boolean;
  /**
   * Channels the person opted in to marketing on (contacts.marketing_channels,
   * from recorded consent). Null or missing for contacts from before per-channel
   * consent, where `consent` alone decides.
   */
  marketingChannels?: Channel[] | null;
};

export type Channel = "email" | "sms" | "whatsapp";

export type Step = {
  id: string;
  /** Hours after the previous step's scheduled time (or the journey start for the first step). */
  waitHours: number;
  channel: Channel;
  subject?: string;
  /** Plain text with {{firstName}}, {{business}}, {{link}} placeholders. */
  body: string;
  condition?: "not_purchased" | "not_opened" | "always";
};

export type Journey = {
  id: string;
  kind: "welcome" | "abandoned_cart" | "replenishment" | "win_back" | "review_request" | "custom";
  name: string;
  steps: Step[];
  /** Local hours 0-23 in `tz` (IANA name). start > end means the window crosses midnight. */
  quietHours?: { start: number; end: number; tz: string };
};

export type Result = { ok: true } | { ok: false; reason: string };

export interface Sender {
  email(m: {
    from: string;
    replyTo?: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
    idempotencyKey: string;
  }): Promise<{ id: string }>;
  sms(m: { to: string; body: string; idempotencyKey: string }): Promise<{ id: string }>;
  whatsapp(m: {
    to: string;
    templateName: string;
    variables: string[];
    idempotencyKey: string;
  }): Promise<{ id: string }>;
}
