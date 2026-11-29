// @climbos/messaging: email journeys, review requests and SMS/WhatsApp to
// opted-in contacts, with the consent, footer, pacing and idempotency rules
// enforced in code. Sending is always an approved Action (docs/Plan.md section 3).

export type { Channel, Contact, Journey, Result, Sender, Step } from "./types";
export { eligibility } from "./eligibility";
export { escapeHtml, render, SMS_OPT_OUT } from "./render";
export { afterQuietHours, inQuietHours, schedule } from "./schedule";
export { SHARED_DOMAIN_LIMITS, sendGuard } from "./guard";
export { idempotencyKey, unsubscribeToken, verifyUnsubscribeToken } from "./tokens";
export { ProviderError, resendSender, twilioSender, unsubscribeHeaders, whatsappCloudSender } from "./providers";
export { JOURNEY_TEMPLATES } from "./templates";
