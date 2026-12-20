// Visits to our own websites, and reports.
import { defineTable } from "convex/server";
import { v } from "convex/values";

const team = v.id("teams"), site = v.id("trafficSites");
export const device = v.union(v.literal("computer"), v.literal("phone"), v.literal("tablet"));
/** Where a visit came from, in seven groups. The website or campaign itself is in `from`. */
export const source = v.union(v.literal("direct"), v.literal("search"), v.literal("email"), v.literal("social"), v.literal("ads"), v.literal("ai"), v.literal("site"));
/** What the day totals are split by. "all" has one row a day. */
export const part = v.union(v.literal("all"), v.literal("page"), v.literal("source"), v.literal("from"), v.literal("campaign"), v.literal("device"), v.literal("country"), v.literal("click"), v.literal("form"));
export const words = v.object({ question: v.string(), yes: v.string(), no: v.string(), /** The site's privacy page. */ link: v.optional(v.string()) });

export const trafficTables = {
  /** A website whose visits we count. `key` is in its script and is no secret: the door also looks at where a visit comes from. */
  trafficSites: defineTable({
    team, host: v.string(), key: v.string(),
    /** Counts nothing until the visitor agrees. Without it, visits are counted without remembering anyone. */ ask: v.boolean(),
    /** The website asks with its own banner and calls climbos.agree(). */ own: v.boolean(), words,
    by: v.id("users"), at: v.number(), /** The last visit that arrived, to within five minutes. */ seen: v.optional(v.number()),
    /** The last look for the script in the page. */ looked: v.optional(v.object({ at: v.number(), found: v.boolean() })),
    /** Its new hits are being added up. */ rolling: v.optional(v.number()), /** Which of its problems were matched to pages, see trafficProblems. */ matched: v.optional(v.number()),
  }).index("by_team", ["team"]).index("by_key", ["key"]).index("by_host", ["team", "host"]).index("by_matched", ["matched"]),

  /** One thing that happened on a page, for 90 days. Holds nothing about who it was. */
  trafficHits: defineTable({
    team, site, /** From the script, so one that arrives twice counts once. */ hit: v.string(), kind: v.union(v.literal("view"), v.literal("time"), v.literal("click"), v.literal("form")), page: v.string(),
    /** The name of a button or form. */ name: v.optional(v.string()), seconds: v.optional(v.number()), at: v.number(), /** In the team's time zone. */ day: v.string(),
    /** A visit began with it. */ first: v.boolean(), /** The first one that day of someone who agreed. */ fresh: v.boolean(),
    source, from: v.optional(v.string()), campaign: v.optional(v.string()), device, country: v.optional(v.string()), added: v.boolean(),
  }).index("by_hit", ["site", "hit"]).index("by_added", ["added", "site", "at"]).index("by_time", ["at"]).index("by_team", ["team"]),

  /** Someone who agreed to be counted. The id in their browser is kept as a hash. */
  trafficVisitors: defineTable({ team, site, hash: v.string(), person: v.optional(v.string()), company: v.optional(v.string()), email: v.optional(v.string()), /** How we know who they are. */ how: v.optional(v.union(v.literal("email"), v.literal("server"))), first: v.number(), last: v.number(), day: v.string() })
    .index("by_hash", ["site", "hash"]).index("by_person", ["team", "person"]).index("by_last", ["last"]).index("by_team", ["team"]),
  trafficSessions: defineTable({
    team, site, visitor: v.id("trafficVisitors"), person: v.optional(v.string()), company: v.optional(v.string()), email: v.optional(v.string()), startedAt: v.number(), lastAt: v.number(), /** Still going on. */ open: v.boolean(),
    /** The first 20 different ones. */ pages: v.array(v.string()), views: v.number(), seconds: v.number(), /** Buttons pressed and forms sent, by name. */ did: v.array(v.string()), source, from: v.optional(v.string()), campaign: v.optional(v.string()), device, country: v.optional(v.string()),
  }).index("by_visitor", ["visitor", "startedAt"]).index("by_open", ["open", "lastAt"]).index("by_person", ["team", "person", "startedAt"]).index("by_site", ["site", "startedAt"]).index("by_last", ["lastAt"]).index("by_team", ["team"]),

  /** What a day adds up to, kept for good. `page` is "" for the whole website. */
  trafficDays: defineTable({ team, site, page: v.string(), part, value: v.string(), day: v.string(), views: v.number(), visits: v.number(), visitors: v.number(), seconds: v.number(), times: v.number() })
    .index("by_part", ["site", "page", "part", "day", "value"]).index("by_team", ["team"]),
  /** In a link from an email we sent: whose click it is. Works once, for half an hour. */
  trafficTickets: defineTable({ team, hash: v.string(), person: v.string(), company: v.optional(v.string()), email: v.optional(v.string()), until: v.number() }).index("by_hash", ["hash"]).index("by_until", ["until"]).index("by_person", ["team", "person"]).index("by_team", ["team"]),
  /** The pages where a test saw a problem, so it can be shown beside real visits. */
  trafficProblems: defineTable({ team, host: v.string(), problem: v.string(), run: v.string(), finding: v.string(), pages: v.array(v.string()) }).index("by_host", ["team", "host", "problem"]),

  /** A team's days: its time zone, and which count of its history is in use. */
  reportStates: defineTable({ team, zone: v.string(), /** A person chose it. */ chosen: v.boolean(), /** Since when days are in this zone. */ since: v.number(), /** The count in use. */ round: v.number(), /** Counting everything again after the zone changed. */ again: v.optional(v.boolean()) }).index("by_team", ["team"]),
  /** How often something happened on a day. `about` is "" for all of it. */
  reportCounts: defineTable({ team, round: v.number(), kind: v.string(), about: v.string(), day: v.string(), n: v.number() }).index("by_kind", ["team", "round", "kind", "about", "day"]).index("by_day", ["team", "round", "kind", "day"]),
  /** Where each deal stands, as its history tells it. */
  reportDeals: defineTable({
    team, deal: v.string(), stage: v.string(), state: v.union(v.literal("open"), v.literal("won"), v.literal("lost"), /** In the bin. */ v.literal("gone")), /** What it was before that. */ was: v.optional(v.union(v.literal("open"), v.literal("won"), v.literal("lost"))), /** When climbOS first saw it, if it saw it being added. */ addedAt: v.optional(v.number()), /** When it was won or lost, or last moved. */ at: v.number(),
    amount: v.optional(v.object({ amount: v.number(), currency: v.string() })),
  }).index("by_deal", ["team", "deal"]).index("by_state", ["team", "state", "at"]),
  /** Finished tests in short, because a test itself is too large to read for a list. */
  reportTests: defineTable({ team, uuid: v.string(), host: v.string(), /** When it began. */ date: v.number(), finishedAt: v.number(), score: v.optional(v.number()), /** A full test of a website as it is, so its grade can be compared. */ full: v.boolean() })
    .index("by_uuid", ["uuid"]).index("by_team", ["team", "finishedAt"]).index("by_full", ["team", "full", "date"]),
  /** Up to where the history was counted, for all teams. One row. */
  reportCursor: defineTable({ at: v.number(), /** When it last ran. */ ran: v.number() }),
};
