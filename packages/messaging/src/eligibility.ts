import type { Channel, Contact, Result } from "./types";

/**
 * Countries whose law needs consent before any marketing message, so
 * legitimate interest is never enough there (Canada's CASL, Australia's Spam Act).
 */
const CONSENT_ONLY_COUNTRIES = new Set(["CA", "AU"]);

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_SHAPE = /^\+[1-9]\d{6,14}$/;

/**
 * Decides whether a marketing or review message may go to this contact on this channel.
 *
 * `sharedDomain` says whether the email would leave from the shared climbOS sending
 * domain on Resend. It defaults to true, the safe assumption.
 */
export function eligibility(
  contact: Contact,
  channel: Channel,
  opts: { suppressed: boolean; sharedDomain?: boolean },
): Result {
  if (contact.unsubscribed) return no("This contact has unsubscribed.");
  if (opts.suppressed) return no("This address is on the suppression list (an earlier bounce or complaint).");
  // Per-channel consent, when recorded: an opt-in counts only for the channel it was given on.
  const channels = Array.isArray(contact.marketingChannels) ? contact.marketingChannels : null;
  const optedIn = channels ? channels.includes(channel) : contact.consent === "opted_in";
  if (contact.consent === "none" && !optedIn) return no("This contact hasn't agreed to hear from you.");

  if (channel === "email") {
    if (!contact.email || !EMAIL_SHAPE.test(contact.email.trim())) {
      return no("This contact has no valid email address.");
    }
    if (optedIn) return { ok: true };
    if (contact.consent === "customer") return { ok: true };
    if (contact.consent === "opted_in" || contact.consent === "none") {
      return no("This contact hasn't agreed to marketing emails.");
    }
    // legitimate_interest
    if (contact.kind !== "business") {
      return no("Consumers need to opt in or be customers before you can email them.");
    }
    const country = contact.country?.trim().toUpperCase() ?? null;
    if (country && CONSENT_ONLY_COUNTRIES.has(country)) {
      return no(`Contacts in ${country} need to opt in first: legitimate interest isn't enough there.`);
    }
    if (opts.sharedDomain ?? true) {
      return no(
        "Business contacts without opt-in can't be emailed from the shared sending domain. Verify your own domain, or send from your own mailbox.",
      );
    }
    return { ok: true };
  }

  // SMS and WhatsApp
  const label = channel === "sms" ? "text messages" : "WhatsApp messages";
  if (!optedIn) {
    return no(`This contact needs to opt in to ${label} first.`);
  }
  if (!contact.phone || !PHONE_SHAPE.test(contact.phone.replace(/[\s()-]/g, ""))) {
    return no("This contact has no valid mobile number (use the +country code format).");
  }
  return { ok: true };
}

function no(reason: string): Result {
  return { ok: false, reason };
}
