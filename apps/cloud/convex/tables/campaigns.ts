// Segments, campaigns, what people agreed to, and sending.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const segmentKind = v.union(v.literal("live"), v.literal("fixed"));
/** asked: waits for an admin's yes. */
export const campaignState = v.union(v.literal("draft"), v.literal("asked"), v.literal("scheduled"), v.literal("sending"), v.literal("paused"), v.literal("sent"), v.literal("stopped"));
/** going: handed to the mail service, no answer yet. left: never sent, see `why`. */
export const sendState = v.union(v.literal("waiting"), v.literal("going"), v.literal("sent"), v.literal("delivered"), v.literal("bounced"), v.literal("complained"), v.literal("failed"), v.literal("left"));
export const sender = v.object({ name: v.string(), address: v.string() });

export const campaignsTables = {
  segments: defineTable({
    team: v.id("teams"), name: v.string(), kind: segmentKind, /** An AnyFilter from segments.ts, as JSON text. */ filter: v.string(),
    /** How many are in it, by mark: all, may, why:unknown, off:<topic>, blank:<field>. See campaign/members.ts. */ tally: v.record(v.string(), v.number()),
    /** Automations that want to hear who joins and leaves. */ watchers: v.array(v.string()),
    /** Everyone was looked at then. Missing until the first time is over. */ asOf: v.optional(v.number()), /** When to look again. */ next: v.number(),
    work: v.optional(v.object({ /** Only the runner with this number may save. */ turn: v.number(), phase: v.union(v.literal("seek"), v.literal("sweep")), cursor: v.optional(v.string()), piece: v.number(), seen: v.number(), total: v.number(), tries: v.number(), startedAt: v.number() })),
    problem: v.optional(v.string()), by: v.id("users"), editedBy: v.id("users"), at: v.number(), deletedAt: v.optional(v.number()),
  }).index("by_team", ["team", "deletedAt"]).index("by_next", ["next"]),
  segmentPeople: defineTable({
    team: v.id("teams"), segment: v.id("segments"), person: v.string(), /** Their main address, or "". */ email: v.string(), name: v.string(),
    in: v.boolean(), /** The filter found them. */ rule: v.boolean(), /** What a person decided, whatever the filter says. */ hand: v.optional(v.union(v.literal("in"), v.literal("out"))), /** Not in the CRM any more. */ gone: v.optional(v.boolean()),
    /** Why they can't be emailed: none (no address), unknown, stopped or dead. "" when they can. */ why: v.string(), /** Topics they turned off. */ off: v.array(v.string()), /** Fields with nothing in them. */ blank: v.array(v.string()),
    /** When they came in or went. */ at: v.number(),
  }).index("by_person", ["segment", "person"]).index("by_in", ["segment", "in", "at"]).index("by_email", ["team", "email"]).index("by_of", ["team", "person"]),
  /** Who the filter found, page by page, until those who left are known. */
  segmentSeen: defineTable({ team: v.id("teams"), segment: v.id("segments"), /** The work's startedAt. */ round: v.number(), people: v.array(v.string()) }).index("by_segment", ["segment", "round"]).index("by_team", ["team"]),
  segmentSizes: defineTable({ team: v.id("teams"), segment: v.id("segments"), /** Such as 2026-12-20. */ day: v.string(), people: v.number(), may: v.number() }).index("by_day", ["segment", "day"]).index("by_team", ["team"]),

  /** The kinds of email people choose between. */
  topics: defineTable({ team: v.id("teams"), name: v.string(), about: v.string(), /** For new people. */ first: v.boolean(), at: v.number() }).index("by_team", ["team", "at"]),
  /** How a team sends. One row each. */
  mailings: defineTable({
    team: v.id("teams"), /** The postal address at the foot of every email. */ postal: v.string(), addresses: v.array(sender), replyTo: v.optional(v.string()),
    domain: v.optional(v.object({ name: v.string(), /** The mail service's id. */ id: v.string(), state: v.union(v.literal("waiting"), v.literal("verified"), v.literal("failed")), /** Rows for DNS, as JSON text. */ records: v.string(), addedAt: v.number(), checkedAt: v.number() })),
    /** When to look at the domain again. */ look: v.number(),
    /** Sending stopped by itself. An admin starts it again. */ paused: v.optional(v.object({ why: v.union(v.literal("bounced"), v.literal("complained")), at: v.number() })),
    /** Counted from then, to see when too much goes wrong. */ since: v.number(), sent: v.number(), bounced: v.number(), complained: v.number(),
  }).index("by_team", ["team"]).index("by_look", ["look"]).index("by_domain", ["domain.name"]),
  /** How many emails a team handed over on a day (UTC). */
  mailDays: defineTable({ team: v.id("teams"), day: v.string(), sent: v.number() }).index("by_day", ["team", "day"]),

  campaigns: defineTable({
    team: v.id("teams"), name: v.string(), state: campaignState, segment: v.optional(v.id("segments")), topic: v.optional(v.id("topics")), from: v.optional(sender), replyTo: v.optional(v.string()), subject: v.string(), preview: v.string(),
    /** Missing until chosen. A null `at` is as soon as it's approved. */ when: v.optional(v.object({ at: v.union(v.number(), v.null()), zone: v.string() })),
    /** Goes up with every change, so a yes belongs to what was seen. */ rev: v.number(), by: v.id("users"), editedBy: v.id("users"), at: v.number(),
    ask: v.optional(v.object({ by: v.id("users"), of: v.optional(v.id("users")), note: v.string(), at: v.number() })),
    yes: v.optional(v.object({ by: v.id("users"), at: v.number(), /** How many would get it. */ people: v.number() })),
    sendAt: v.optional(v.number()), startedAt: v.optional(v.number()), finishedAt: v.optional(v.number()),
    phase: v.optional(v.union(v.literal("refresh"), v.literal("gather"), v.literal("send"))), cursor: v.optional(v.string()), turn: v.number(), tries: v.number(), /** When the clock must look at it. */ due: v.number(), /** Waits for the next day's limit. */ waitUntil: v.optional(v.number()), problem: v.optional(v.string()),
    counts: v.object({ to: v.number(), left: v.number(), sent: v.number(), delivered: v.number(), clicked: v.number(), stopped: v.number(), bounced: v.number(), complained: v.number(), failed: v.number() }),
    /** Clicks in each of the first 72 hours. */ hours: v.array(v.number()), /** For each link of the email. */ links: v.array(v.object({ people: v.number(), clicks: v.number() })),
  }).index("by_team", ["team", "at"]).index("by_state", ["team", "state", "at"]).index("by_segment", ["segment"]).index("by_due", ["due"]),
  /** The email of a campaign, apart because it's large. */
  campaignMails: defineTable({ team: v.id("teams"), campaign: v.id("campaigns"), /** An EmailDoc, as JSON text. "" until it's written. */ doc: v.string(), rev: v.number(), /** What was approved, as JSON text. Only this is ever sent. */ frozen: v.optional(v.string()) }).index("by_campaign", ["campaign"]).index("by_team", ["team"]),
  campaignPictures: defineTable({ team: v.id("teams"), file: v.id("_storage"), name: v.string(), width: v.number(), height: v.number(), by: v.id("users"), at: v.number() }).index("by_file", ["file"]).index("by_team", ["team", "at"]),
  /** One campaign for one address. Written before anything is sent. */
  sends: defineTable({
    team: v.id("teams"), campaign: v.optional(v.id("campaigns")), person: v.string(), email: v.string(), name: v.string(),
    /** Instead of a campaign: one email from an automation. */ one: v.optional(v.object({ automation: v.id("automations"), run: v.id("automationRuns"), step: v.string(), name: v.string(), chain: v.number(), mail: v.id("oneMails") })), /** Only for those: the same email once, the fields it uses as JSON text until it's gone, and when to look at it next. */ key: v.optional(v.string()), texts: v.optional(v.string()), due: v.optional(v.number()), /** In this email's links, and what the mail service knows it by. */ token: v.string(),
    state: sendState, why: v.optional(v.string()), provider: v.optional(v.string()), tries: v.number(), /** When it was first handed over. */ firstAt: v.optional(v.number()), at: v.number(),
    sentAt: v.optional(v.number()), deliveredAt: v.optional(v.number()), clickedAt: v.optional(v.number()), stoppedAt: v.optional(v.number()),
  }).index("by_state", ["campaign", "state", "at"]).index("by_email", ["campaign", "email"]).index("by_token", ["token"]).index("by_provider", ["provider"]).index("by_person", ["team", "person"])
    .index("by_delivered", ["campaign", "deliveredAt"]).index("by_clicked", ["campaign", "clickedAt"]).index("by_stopped", ["campaign", "stoppedAt"]).index("by_key", ["key"]).index("by_due", ["due"]),
  /** What automations send, as JSON text. Everyone who gets the same email shares one, and its links work as long as it's here. */
  oneMails: defineTable({ team: v.id("teams"), hash: v.string(), frozen: v.string() }).index("by_hash", ["team", "hash"]),
  /** What came of the emails of one step of an automation. */
  stepMails: defineTable({ team: v.id("teams"), automation: v.id("automations"), step: v.string(), sent: v.number(), delivered: v.number(), clicked: v.number(), stopped: v.number(), bounced: v.number(), complained: v.number(), failed: v.number(), left: v.number() }).index("by_step", ["automation", "step"]).index("by_team", ["team"]),
  clicks: defineTable({ team: v.id("teams"), campaign: v.optional(v.id("campaigns")), send: v.id("sends"), n: v.number(), at: v.number(), /** Missing until it's known whether a person clicked. */ real: v.optional(v.boolean()) }).index("by_send", ["send", "at"]).index("by_team", ["team"]),
};
