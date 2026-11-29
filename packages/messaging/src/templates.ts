import type { Journey } from "./types";

type Business = { name: string; reviewUrl?: string; storeUrl?: string };

const DAY = 24;

/**
 * Starting journeys. Placeholders are filled by `render` per contact:
 * {{firstName}}, {{business}} and {{link}} (the cart, product or store link).
 * Where the business gives a review or store URL, it is written in directly.
 * Templates set no quiet hours, because the business's time zone isn't known
 * here: set `quietHours` before running a journey.
 */
export const JOURNEY_TEMPLATES: Record<Journey["kind"], (business: Business) => Journey> = {
  welcome: (b) => ({
    id: "welcome",
    kind: "welcome",
    name: "Welcome",
    steps: [
      {
        id: "welcome-1",
        waitHours: 0,
        channel: "email",
        subject: "Welcome to {{business}}",
        body:
          "Hi {{firstName}},\n\nThanks for signing up. We're glad you're here.\n\n" +
          `You can see what's new any time at ${b.storeUrl ?? "{{link}}"}\n\n` +
          "If you have a question, just reply to this email. A real person reads every one.\n\n" +
          "{{business}}",
        condition: "always",
      },
      {
        id: "welcome-2",
        waitHours: 3 * DAY,
        channel: "email",
        subject: "A few things people like about {{business}}",
        body:
          "Hi {{firstName}},\n\nA quick note on where to start. Most people begin with our best sellers, " +
          `and you'll find them here: ${b.storeUrl ?? "{{link}}"}\n\n` +
          "Not sure what suits you? Reply and tell us what you're after, and we'll point you the right way.\n\n" +
          "{{business}}",
        condition: "not_purchased",
      },
    ],
  }),

  abandoned_cart: () => ({
    id: "abandoned_cart",
    kind: "abandoned_cart",
    name: "Abandoned cart",
    steps: [
      {
        id: "cart-1",
        waitHours: 1,
        channel: "email",
        subject: "You left something in your cart",
        body:
          "Hi {{firstName}},\n\nYour cart is saved, so you can pick up where you left off: {{link}}\n\n" +
          "If something stopped you, like a question about sizing or delivery, reply and we'll help.\n\n" +
          "{{business}}",
        condition: "not_purchased",
      },
      {
        id: "cart-2",
        waitHours: 23,
        channel: "email",
        subject: "Still thinking it over?",
        body:
          "Hi {{firstName}},\n\nWe're holding your cart for a little longer: {{link}}\n\n" +
          "No pressure. If now isn't the right time, you don't need to do anything.\n\n" +
          "{{business}}",
        condition: "not_purchased",
      },
    ],
  }),

  replenishment: (b) => ({
    id: "replenishment",
    kind: "replenishment",
    name: "Time to restock",
    steps: [
      {
        id: "restock-1",
        waitHours: 25 * DAY,
        channel: "email",
        subject: "Running low?",
        body:
          "Hi {{firstName}},\n\nIt's been a few weeks since your last order, so you might be running low. " +
          `You can reorder in a couple of clicks: ${b.storeUrl ?? "{{link}}"}\n\n` +
          "{{business}}",
        condition: "not_purchased",
      },
      {
        id: "restock-2",
        waitHours: 7 * DAY,
        channel: "email",
        subject: "A quick reminder to restock",
        body:
          "Hi {{firstName}},\n\nJust a reminder in case last week's note got buried. " +
          `Your usual order is here: ${b.storeUrl ?? "{{link}}"}\n\n` +
          "{{business}}",
        condition: "not_opened",
      },
    ],
  }),

  win_back: (b) => ({
    id: "win_back",
    kind: "win_back",
    name: "Win back",
    steps: [
      {
        id: "winback-1",
        waitHours: 0,
        channel: "email",
        subject: "It's been a while",
        body:
          "Hi {{firstName}},\n\nWe haven't seen you in a while, and we wanted to say hello. " +
          `Here's what's new at {{business}}: ${b.storeUrl ?? "{{link}}"}\n\n` +
          "If we got something wrong last time, reply and tell us. We'd like to fix it.\n\n" +
          "{{business}}",
        condition: "not_purchased",
      },
      {
        id: "winback-2",
        waitHours: 14 * DAY,
        channel: "email",
        subject: "Should we keep in touch?",
        body:
          "Hi {{firstName}},\n\nWe don't want to fill your inbox with emails you don't read. " +
          "If you'd rather not hear from us, use the unsubscribe link below and we'll stop. " +
          `If you'd like to stay, there's nothing to do. You can always find us at ${b.storeUrl ?? "{{link}}"}\n\n` +
          "{{business}}",
        condition: "not_purchased",
      },
    ],
  }),

  // The review link goes to every customer, happy or not (no review gating, as
  // Google's rules require). Replying privately is offered as an extra, not a filter.
  review_request: (b) => ({
    id: "review_request",
    kind: "review_request",
    name: "Review request",
    steps: [
      {
        id: "review-1",
        waitHours: 3 * DAY,
        channel: "email",
        subject: "How did we do?",
        body:
          "Hi {{firstName}},\n\nThanks for choosing {{business}}. If you have a minute, " +
          `would you leave us a review? It helps other people find us: ${b.reviewUrl ?? "{{link}}"}\n\n` +
          "If something wasn't right, you can also reply to this email. It comes straight to us, " +
          "and we'll do our best to put it right.\n\n" +
          "{{business}}",
        condition: "always",
      },
      {
        id: "review-2",
        waitHours: 4 * DAY,
        channel: "email",
        subject: "One quick favour",
        body:
          "Hi {{firstName}},\n\nIn case you missed our last note: a short review of {{business}} " +
          `would mean a lot to us: ${b.reviewUrl ?? "{{link}}"}\n\n` +
          "And if you'd rather tell us something privately, just reply. We read every message.\n\n" +
          "{{business}}",
        condition: "not_opened",
      },
    ],
  }),

  custom: () => ({
    id: "custom",
    kind: "custom",
    name: "Custom journey",
    steps: [
      {
        id: "custom-1",
        waitHours: 0,
        channel: "email",
        subject: "A note from {{business}}",
        body: "Hi {{firstName}},\n\n{{link}}\n\n{{business}}",
        condition: "always",
      },
    ],
  }),
};
