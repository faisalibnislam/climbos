// Recipes for the Journeys playbooks: welcome-new-customers,
// win-back-lapsed-customers, ask-for-reviews-after-visit,
// follow-up-unbooked-enquiries, remind-clients-to-rebook and
// guide-trial-users-to-first-win.
//
// Each one: (import the owner's list) -> a draft journey with its emails
// written in the business's voice -> the people it's for, added in the
// database with consent and suppressions applied -> one approval. The plan
// shows how many people can get the emails now, and why the rest can't.
//
// Where climbOS has no data source, the recipe says so and uses the closest
// real one: there are no bookings or visit dates (rebooking takes a client
// list with a last-visit column), no sign-up or activation events (trial
// onboarding takes a list of trial users), no per-person orders (journeys
// can't stop when someone buys), and replies to journey emails aren't seen.

import { z } from "zod";
import { JOURNEY_TEMPLATES } from "@climbos/messaging";
import { countsParam, datesParam, fileParam } from "../actions/journeys";
import { cleanText, count, flag, line, url } from "../schemas";
import type { AudienceCount, AudienceSpec, FileInputValue, InputSpec, JourneyKind, JourneyStepDraft, PlanContext, StepSpec } from "../types";
import { defineRecipe } from "./define";

const DAY = 24;

type Email = JourneyStepDraft & { aim: string };

/** The plan-time numbers; null when they can't be read (the estimate then says so plainly). */
async function countFor(ctx: PlanContext, spec: AudienceSpec): Promise<AudienceCount | null> {
  if (!spec.sources.length) return null;
  try {
    return await ctx.data.journeyAudience(spec);
  } catch {
    return null;
  }
}

/** The steps every journey recipe runs. */
function journeySteps(o: {
  key: string;
  name: string;
  kind: JourneyKind;
  purpose: string;
  link: string | null;
  linkLabel: string;
  facts?: Record<string, string>;
  emails: Email[];
  stopWhenBooked?: boolean;
  reuse: boolean;
  audience: AudienceSpec;
  counts: AudienceCount | null;
  file: FileInputValue | null;
  dates?: Record<string, string>;
  dueAfterDays?: number;
  olderThanDays?: number;
  needsDates?: boolean;
}): StepSpec[] {
  const file = o.file;
  return [
    ...(file ? [{ id: "import", action: "journeys.import", params: { file } }] : []),
    {
      id: "journey",
      action: "journeys.create",
      params: { playbook: o.key, name: o.name, kind: o.kind, purpose: o.purpose, linkUrl: o.link, linkLabel: o.linkLabel, facts: o.facts ?? {}, steps: o.emails, stopWhenBooked: !!o.stopWhenBooked, reuse: o.reuse },
    },
    {
      id: "enroll",
      action: "journeys.enroll",
      params: {
        from: "journey",
        audience: o.audience,
        counts: o.counts,
        fileFrom: file ? "import" : "",
        fileRows: file?.rows ?? 0,
        dates: o.dates ?? {},
        dueAfterDays: o.dueAfterDays ?? 0,
        olderThanDays: o.olderThanDays ?? 0,
        needsDates: !!o.needsDates,
      },
    },
    { id: "activate", action: "journeys.activate", params: { from: "journey" } },
  ];
}

const linkInput = (key: string, label: string, help: string): InputSpec => ({ key, kind: "text", label, help, required: true });
const daysInput = (key: string, label: string, min: number, max: number, help?: string): InputSpec => ({ key, kind: "number", label, min, max, unit: "days", ...(help ? { help } : {}) });

/** A short line about the numbers, for help text: "42 can get emails; 15 haven't agreed to marketing emails." */
function reachHelp(c: AudienceCount | null, who: string): string {
  if (!c) return "";
  if (!c.matched) return `climbOS found no ${who} yet.`;
  const blocked = c.blocked.reduce((n, b) => n + b.count, 0);
  return `${c.eligible.toLocaleString("en-US")} of ${c.matched.toLocaleString("en-US")} ${who} can get these emails now.${blocked && c.blocked[0] ? ` The most common reason the rest can't: ${c.blocked[0].reason.replace(/^This contact /, "they ").replace(/^This address /, "the address ")}` : ""}`;
}

const customerFile = (required: boolean, label: string, help: string, dates = false): InputSpec => ({ key: "file", kind: "file", label, help, accept: "csv", customers: true, ...(dates ? { dates: true } : {}), required });

const commonParams = {
  /** A weekly repeat: add to the journey the first run made. */
  reuse: flag(false),
  file: fileParam,
  dates: datesParam,
  dateColumn: line(80),
  counts: countsParam,
};

// ---------------------------------------------------------------------------
// welcome-new-customers
// ---------------------------------------------------------------------------

const welcomeParams = z.object({
  name: line(120, "Welcome new customers"),
  link: url(),
  withinDays: count(1, 90, 14),
  secondAfterDays: count(1, 30, 3),
  thirdAfterDays: count(1, 30, 4),
  ...commonParams,
});
export type WelcomeParams = z.output<typeof welcomeParams>;

const welcomeAudience = (p: Pick<WelcomeParams, "withinDays">): AudienceSpec => ({ sources: ["customers"], withinDays: p.withinDays });

export function welcomeEmails(p: Pick<WelcomeParams, "secondAfterDays" | "thirdAfterDays">): Email[] {
  return [
    {
      waitHours: 0,
      subject: "Thank you from {{business}}",
      body: "Hi {{firstName}},\n\nThank you for choosing {{business}}. We're glad to have you with us.\n\nIf anything is on its way to you, we'll be in touch about it. Everything else is here: {{link}}\n\nIf you have a question, just reply to this email. A real person reads every one.\n\n{{business}}",
      condition: "always",
      aim: "Thank the customer and tell them what happens next.",
    },
    {
      waitHours: p.secondAfterDays * DAY,
      subject: "A tip to get more from {{business}}",
      body: "Hi {{firstName}},\n\nA quick tip to get more from what you chose: tell us what you'd like next, and we'll point you to what suits you. You'll find ideas here: {{link}}\n\nIf anything isn't quite right, reply and we'll help.\n\n{{business}}",
      condition: "always",
      aim: "Give one practical tip that helps them get more from what they bought, based on what the business offers.",
    },
    {
      waitHours: p.thirdAfterDays * DAY,
      subject: "Any questions so far?",
      body: "Hi {{firstName}},\n\nWe wanted to check in. Is there anything you'd like to ask, or anything we could do better?\n\nJust reply to this email. We read every message and answer ourselves.\n\n{{business}}",
      condition: "always",
      aim: "Invite them to reply with any questions.",
    },
  ];
}

export const welcomeNewCustomers = defineRecipe<WelcomeParams>({
  key: "welcome-new-customers",
  title: "Welcome new customers with a short email series",
  params: welcomeParams,
  async defaults(ctx) {
    const p = welcomeParams.parse({ link: ctx.facts.profile.website });
    return { ...p, counts: await countFor(ctx, welcomeAudience(p)) };
  },
  async refresh(p, ctx) {
    return { ...p, counts: await countFor(ctx, welcomeAudience(p)) };
  },
  inputs(p) {
    const none = !p.counts?.eligible;
    return [
      linkInput("link", "Where the emails point", "Your website or shop. We filled in your website from Business profile."),
      daysInput("withinDays", "Start with customers added in the last", 1, 90, `${reachHelp(p.counts, "customers added then")} Customers are people marked as customers or on a won deal. Every week after that, climbOS can add new ones.`),
      daysInput("secondAfterDays", "Second email (a tip), after", 1, 30),
      daysInput("thirdAfterDays", "Third email (any questions?), after another", 1, 30),
      ...(none || p.file
        ? [customerFile(false, "Your customer list (optional)", "climbOS doesn't add store customers as people by itself. Upload a CSV of recent customers to welcome them too. Everyone in it is imported as your customer.")]
        : []),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "welcome-new-customers",
      name: p.name,
      kind: "welcome",
      purpose: "a short welcome series for new customers: thank them, help them get value from what they bought, and invite questions.",
      link: p.link,
      linkLabel: "the business's website or shop",
      emails: welcomeEmails(p),
      reuse: p.reuse,
      audience: welcomeAudience(p),
      counts: p.counts,
      file: p.file,
    }),
  repeatable: true,
  weekly: (p) => ({ ...p, reuse: true, withinDays: 8, file: null, dates: {}, counts: null }),
  weeklyNote: "Every week, the people who qualified that week join the same journey.",
});

// ---------------------------------------------------------------------------
// win-back-lapsed-customers
// ---------------------------------------------------------------------------

const winBackParams = z.object({
  name: line(120, "Win back lapsed customers"),
  link: url(),
  offer: line(200),
  secondAfterDays: count(3, 60, 14),
  /** File rows: only those whose last order is at least this old. */
  lapsedDays: count(30, 1095, 120),
  ...commonParams,
});
export type WinBackParams = z.output<typeof winBackParams>;

const winBackAudience: AudienceSpec = { sources: ["lapsed"] };

export function winBackEmails(p: Pick<WinBackParams, "offer" | "secondAfterDays">, business: string): Email[] {
  const t = JOURNEY_TEMPLATES.win_back({ name: business });
  const [first, second] = t.steps;
  const offer = cleanText(p.offer, 200).replace(/\.$/, "");
  const firstBody = offer ? first!.body.replace(/\n\n\{\{business\}\}$/, `\n\nAs a thank you for coming back: ${offer}.\n\n{{business}}`) : first!.body;
  return [
    { waitHours: 0, subject: first!.subject!, body: firstBody, condition: "always", aim: `Say hello, mention what's new, and ${offer ? "give the owner's offer exactly as written" : "give them a reason to come back without inventing an offer"}.` },
    { waitHours: p.secondAfterDays * DAY, subject: second!.subject!, body: second!.body, condition: "always", aim: "Ask kindly whether they'd like to keep hearing from the business, with no pressure." },
  ];
}

export const winBackLapsedCustomers = defineRecipe<WinBackParams>({
  key: "win-back-lapsed-customers",
  title: "Win back customers who have not ordered in a while",
  params: winBackParams,
  async defaults(ctx) {
    const p = winBackParams.parse({ link: ctx.facts.profile.website });
    return { ...p, counts: await countFor(ctx, winBackAudience) };
  },
  async refresh(p, ctx) {
    return { ...p, counts: await countFor(ctx, winBackAudience) };
  },
  inputs(p) {
    const store = p.counts?.store ?? null;
    const fromStore = p.counts?.eligible ?? 0;
    return [
      {
        key: "store",
        kind: "connection",
        label: "Your store (Shopify, WooCommerce or Stripe)",
        help: store
          ? `Your segments from ${store.at.slice(0, 10)} show ${store.lapsed.toLocaleString("en-US")} lapsed customers. climbOS keeps the 10 biggest spenders per group by name, and ${fromStore.toLocaleString("en-US")} of them can get emails now.`
          : "Connect your store and build segments in Money to find lapsed customers. Until then, upload a list.",
        providers: ["shopify", "woocommerce", "stripe"],
        required: false,
      },
      customerFile(
        !fromStore,
        fromStore ? "Your list of lapsed customers (optional)" : "Your list of lapsed customers",
        "To reach every lapsed customer, export them from your store as a CSV with an email column. With a “Last order” column, climbOS keeps only the ones who haven't ordered in a while. Everyone in it is imported as your customer.",
        true,
      ),
      ...(p.file && p.dateColumn ? [daysInput("lapsedDays", `Only people whose “${p.dateColumn}” is at least`, 30, 1095, "Days ago.")] : []),
      { key: "offer", kind: "text", label: "A small reason to come back (optional)", help: "For example free delivery on the next order. Leave it empty for no offer: climbOS never makes one up." },
      linkInput("link", "Where the emails point", "Your shop or website."),
      daysInput("secondAfterDays", "Second email, after", 3, 60),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "win-back-lapsed-customers",
      name: p.name,
      kind: "win_back",
      purpose: "a friendly note to past customers who haven't ordered in a while, with what's new and a small reason to come back.",
      link: p.link,
      linkLabel: "the business's shop or website",
      facts: p.offer ? { offer: p.offer } : {},
      emails: winBackEmails(p, "{{business}}"),
      reuse: p.reuse,
      audience: winBackAudience,
      counts: p.counts,
      file: p.file,
      dates: p.dates,
      olderThanDays: p.file && Object.keys(p.dates).length ? p.lapsedDays : 0,
    }),
});

// ---------------------------------------------------------------------------
// ask-for-reviews-after-visit
// ---------------------------------------------------------------------------

const reviewParams = z.object({
  name: line(120, "Ask for a review"),
  reviewUrl: url(),
  withinDays: count(1, 180, 30),
  firstAfterDays: count(0, 30, 1),
  reminderAfterDays: count(1, 30, 4),
  ...commonParams,
});
export type ReviewParams = z.output<typeof reviewParams>;

const reviewAudience = (p: Pick<ReviewParams, "withinDays">): AudienceSpec => ({ sources: ["customers"], withinDays: p.withinDays, excludeComplaints: true });

export function reviewEmails(p: Pick<ReviewParams, "firstAfterDays" | "reminderAfterDays">): Email[] {
  const [first, second] = JOURNEY_TEMPLATES.review_request({ name: "{{business}}" }).steps;
  return [
    { waitHours: p.firstAfterDays * DAY, subject: first!.subject!, body: first!.body, condition: "always", aim: "Thank them for their visit or order and ask for a review with the direct link. Ask everyone, happy or not; offer a private reply as an extra." },
    { waitHours: p.reminderAfterDays * DAY, subject: second!.subject!, body: second!.body, condition: "not_opened", aim: "One gentle reminder, only if they didn't open the first email." },
  ];
}

export const askForReviewsAfterVisit = defineRecipe<ReviewParams>({
  key: "ask-for-reviews-after-visit",
  title: "Ask happy customers for a review after each visit",
  params: reviewParams,
  async defaults(ctx) {
    const p = reviewParams.parse({});
    return { ...p, counts: await countFor(ctx, reviewAudience(p)) };
  },
  async refresh(p, ctx) {
    return { ...p, counts: await countFor(ctx, reviewAudience(p)) };
  },
  inputs(p) {
    const none = !p.counts?.eligible;
    return [
      linkInput(
        "reviewUrl",
        "Your review link",
        "The page where customers leave a review, like your Google review link: in Google Business Profile, choose “Ask for reviews” and copy it. climbOS can't look it up for you.",
      ),
      daysInput(
        "withinDays",
        "Start with customers from the last",
        1,
        180,
        `${reachHelp(p.counts, "recent customers")} climbOS has no visit or delivery dates, so it asks customers added (or won) in this time, then new ones every week. People with a low rating or a complaint are left out: contact them yourself.`,
      ),
      daysInput("firstAfterDays", "Ask after", 0, 30, "Days after they're added. Soon after the visit works best."),
      daysInput("reminderAfterDays", "One reminder, if they didn't open it, after", 1, 30),
      ...(none || p.file ? [customerFile(false, "Your recent customers (optional)", "Upload a CSV of customers who visited or ordered recently. Everyone in it is imported as your customer.")] : []),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "ask-for-reviews-after-visit",
      name: p.name,
      kind: "review_request",
      purpose: "a short request for a review after a visit or delivery, sent to every customer (never only the happy ones), with a direct link to the review page.",
      link: p.reviewUrl,
      linkLabel: "the business's review page",
      emails: reviewEmails(p),
      reuse: p.reuse,
      audience: reviewAudience(p),
      counts: p.counts,
      file: p.file,
    }),
  repeatable: true,
  weekly: (p) => ({ ...p, reuse: true, withinDays: 8, file: null, dates: {}, counts: null }),
  weeklyNote: "Every week, the people who qualified that week join the same journey.",
});

// ---------------------------------------------------------------------------
// follow-up-unbooked-enquiries
// ---------------------------------------------------------------------------

const followUpParams = z.object({
  name: line(120, "Follow up enquiries"),
  link: url(),
  answer: line(300),
  withinDays: count(1, 180, 30),
  secondAfterDays: count(1, 30, 3),
  ...commonParams,
});
export type FollowUpParams = z.output<typeof followUpParams>;

const followUpAudience = (p: Pick<FollowUpParams, "withinDays">): AudienceSpec => ({ sources: ["enquiries"], withinDays: p.withinDays, excludeBooked: true });

export function followUpEmails(p: Pick<FollowUpParams, "answer" | "secondAfterDays">): Email[] {
  const answer = cleanText(p.answer, 300).replace(/\.?$/, ".");
  return [
    {
      waitHours: 0,
      subject: "Thanks for getting in touch",
      body: `Hi {{firstName}},\n\nThanks again for getting in touch with {{business}}.${p.answer ? ` A question we hear a lot: ${answer}` : ""}\n\nWhen you're ready, you can book here: {{link}}\n\nIf you have any other questions, just reply. We're happy to help.\n\n{{business}}`,
      condition: "always",
      aim: `Thank them for their enquiry${p.answer ? ", answer the question people ask most using the owner's answer," : ""} and give the booking link.`,
    },
    {
      waitHours: p.secondAfterDays * DAY,
      subject: "Still thinking it over?",
      body: "Hi {{firstName}},\n\nA quick follow-up in case our last email got buried. Booking takes a minute: {{link}}\n\nIf now isn't the right time, that's fine. You don't need to do anything.\n\n{{business}}",
      condition: "always",
      aim: "A short, low-pressure reminder with a simple way to book.",
    },
  ];
}

export const followUpUnbookedEnquiries = defineRecipe<FollowUpParams>({
  key: "follow-up-unbooked-enquiries",
  title: "Follow up every enquiry that did not book",
  params: followUpParams,
  async defaults(ctx) {
    const p = followUpParams.parse({ link: ctx.facts.profile.website });
    return { ...p, counts: await countFor(ctx, followUpAudience(p)) };
  },
  async refresh(p, ctx) {
    return { ...p, counts: await countFor(ctx, followUpAudience(p)) };
  },
  inputs(p) {
    return [
      linkInput("link", "Your booking link", "Where people book or ask for a quote. We filled in your website from Business profile."),
      { key: "answer", kind: "longtext", label: "The question people ask most, and your answer (optional)", help: "The first email answers it in your words." },
      daysInput(
        "withinDays",
        "Enquiries from the last",
        1,
        180,
        `${reachHelp(p.counts, "enquiries")} Enquiries are people from your Livoform or landing page forms, or on a deal at Lead or Qualified. Only people who agreed to marketing emails can be in a journey: follow up the rest personally from Pipeline.`,
      ),
      daysInput("secondAfterDays", "Second email, after", 1, 30, "Moving someone's deal to Booked, Won or Lost stops their emails. climbOS can't see replies, so move the deal when someone answers."),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "follow-up-unbooked-enquiries",
      name: p.name,
      kind: "custom",
      purpose: "a polite follow-up to people who enquired but haven't booked: thank them, answer what holds people back, and make booking easy.",
      link: p.link,
      linkLabel: "the business's booking page",
      facts: p.answer ? { common_answer: p.answer } : {},
      emails: followUpEmails(p),
      stopWhenBooked: true,
      reuse: p.reuse,
      audience: followUpAudience(p),
      counts: p.counts,
      file: null,
    }),
  repeatable: true,
  weekly: (p) => ({ ...p, reuse: true, withinDays: 8, file: null, dates: {}, counts: null }),
  weeklyNote: "Every week, the people who qualified that week join the same journey.",
});

// ---------------------------------------------------------------------------
// remind-clients-to-rebook
// ---------------------------------------------------------------------------

const rebookParams = z.object({
  name: line(120, "Time to book again"),
  link: url(),
  everyDays: count(7, 365, 42),
  reminderAfterDays: count(2, 30, 7),
  ...commonParams,
});
export type RebookParams = z.output<typeof rebookParams>;

export function rebookEmails(p: Pick<RebookParams, "reminderAfterDays">): Email[] {
  return [
    {
      waitHours: 0,
      subject: "Time for your next visit?",
      body: "Hi {{firstName}},\n\nIt's about time for your next visit to {{business}}, so we wanted to make it easy. You can book here: {{link}}\n\nIf you've already booked, thank you, and please ignore this email.\n\n{{business}}",
      condition: "always",
      aim: "Remind a regular client that it's about time to book again, with the booking link.",
    },
    {
      waitHours: p.reminderAfterDays * DAY,
      subject: "A gentle reminder to book",
      body: "Hi {{firstName}},\n\nJust a reminder in case our last email got buried. Your next visit is a couple of clicks away: {{link}}\n\n{{business}}",
      condition: "not_opened",
      aim: "One short reminder, only if they didn't open the first email.",
    },
  ];
}

export const remindClientsToRebook = defineRecipe<RebookParams>({
  key: "remind-clients-to-rebook",
  title: "Remind regular clients when it is time to book again",
  params: rebookParams,
  async defaults(ctx) {
    return rebookParams.parse({ link: ctx.facts.profile.website });
  },
  inputs(p) {
    const dated = Object.keys(p.dates).length;
    return [
      customerFile(
        true,
        "Your client list with each client's last visit",
        p.file
          ? p.dateColumn
            ? `Using the “${p.dateColumn}” column: ${dated.toLocaleString("en-US")} clients have a date.`
            : "This file has no last-visit column, so climbOS can't time the reminders. Add a “Last visit” column and upload it again."
          : "climbOS has no booking system to read visits from. Export your clients from your booking tool as a CSV with an email and a “Last visit” column. Everyone in it is imported as your client.",
        true,
      ),
      daysInput("everyDays", "Clients usually come back every", 7, 365, "Each client gets the reminder this long after their last visit, or now if that's already passed."),
      linkInput("link", "Your booking link", "We filled in your website from Business profile."),
      daysInput("reminderAfterDays", "One reminder, if they didn't open it, after", 2, 30, "Clients with a deal at Booked are left out, and moving a deal to Booked stops their emails. climbOS can't see bookings in other tools: upload a fresh list when you want to add more."),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "remind-clients-to-rebook",
      name: p.name,
      kind: "custom",
      purpose: "a reminder for regular clients of a local service business, sent when it's time for their next visit, with a direct booking link.",
      link: p.link,
      linkLabel: "the business's booking page",
      facts: { usual_gap: `about every ${p.everyDays} days` },
      emails: rebookEmails(p),
      stopWhenBooked: true,
      reuse: false,
      audience: { sources: [], excludeBooked: true },
      counts: null,
      file: p.file,
      dates: p.dates,
      dueAfterDays: p.everyDays,
      needsDates: true,
    }),
});

// ---------------------------------------------------------------------------
// guide-trial-users-to-first-win
// ---------------------------------------------------------------------------

const trialParams = z.object({
  name: line(120, "Trial: first win"),
  firstWin: line(120),
  link: url(),
  secondAfterDays: count(1, 14, 2),
  thirdAfterDays: count(1, 14, 3),
  ...commonParams,
});
export type TrialParams = z.output<typeof trialParams>;

export function trialEmails(p: Pick<TrialParams, "firstWin" | "secondAfterDays" | "thirdAfterDays">): Email[] {
  const win = cleanText(p.firstWin, 120).replace(/\.$/, "") || "the one step that shows what we can do for you";
  const lower = win[0]!.toLowerCase() + win.slice(1);
  return [
    {
      waitHours: 0,
      subject: "Your first step with {{business}}",
      body: `Hi {{firstName}},\n\nThanks for trying {{business}}. The quickest way to see what it can do for you is one thing: ${lower}.\n\nYou can do it here: {{link}}\n\nIf you get stuck, reply to this email and we'll help.\n\n{{business}}`,
      condition: "always",
      aim: "Welcome the trial user and lead them to the one action that shows the product's value, with the link to that screen.",
    },
    {
      waitHours: p.secondAfterDays * DAY,
      subject: "Have you tried this yet?",
      body: `Hi {{firstName}},\n\nA quick nudge: the one step that shows what {{business}} can do for you is to ${lower.replace(/^to /, "")}. It's here: {{link}}\n\nIf you've already done it, well done, and please ignore this email.\n\n{{business}}`,
      condition: "always",
      aim: "A short nudge toward the same one action, pointing to the same screen.",
    },
    {
      waitHours: p.thirdAfterDays * DAY,
      subject: "Can we help?",
      body: "Hi {{firstName}},\n\nIs anything stopping you from getting started? Reply and tell us what you're trying to do, and we'll point you the right way.\n\nThe place to start is still here: {{link}}\n\n{{business}}",
      condition: "always",
      aim: "Offer help and invite a reply about what's in the way.",
    },
  ];
}

export const guideTrialUsersToFirstWin = defineRecipe<TrialParams>({
  key: "guide-trial-users-to-first-win",
  title: "Help new trial users reach their first success",
  params: trialParams,
  async defaults() {
    return trialParams.parse({});
  },
  inputs() {
    return [
      { key: "firstWin", kind: "text", label: "The one action that shows a new user your product works", help: "For example “Send your first invoice”. Every email leads to it.", required: true },
      linkInput("link", "The page in your product where they do it", "One screen, not a list of features."),
      customerFile(
        true,
        "Your trial users who haven't done it yet",
        "climbOS gets no sign-up or activation events from your product, so it can't add trial users or stop when someone takes the action. Export trial users from your product as a CSV with an email column; they're imported as your customers. Upload a new list whenever you like.",
      ),
      daysInput("secondAfterDays", "Second email, after", 1, 14),
      daysInput("thirdAfterDays", "Third email, after another", 1, 14),
    ];
  },
  steps: (p) =>
    journeySteps({
      key: "guide-trial-users-to-first-win",
      name: p.name,
      kind: "welcome",
      purpose: "an onboarding series for new trial users of a software product that leads each person to one action that shows the product's value.",
      link: p.link,
      linkLabel: "the screen in the product where they take that action",
      facts: p.firstWin ? { first_win: p.firstWin } : {},
      emails: trialEmails(p),
      reuse: false,
      audience: { sources: [] },
      counts: null,
      file: p.file,
    }),
});

export const journeyRecipes = [welcomeNewCustomers, winBackLapsedCustomers, askForReviewsAfterVisit, followUpUnbookedEnquiries, remindClientsToRebook, guideTrialUsersToFirstWin];

/** For tests: the audience each contact-based recipe uses. */
export const JOURNEY_AUDIENCES = { welcome: welcomeAudience, review: reviewAudience, followUp: followUpAudience, winBack: winBackAudience };
