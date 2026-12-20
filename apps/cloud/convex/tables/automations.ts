// Automations: when this happens, wait, check, then act.
import { defineTable } from "convex/server";
import { v } from "convex/values";

const ref = v.optional(v.string()), team = v.id("teams"), automation = v.id("automations");
export const runState = v.union(v.literal("checking"), v.literal("active"), v.literal("finished"), v.literal("stopped"), v.literal("failed"));

export const automationsTables = {
  automations: defineTable({
    team, name: v.string(), state: v.union(v.literal("draft"), v.literal("asked"), v.literal("on"), v.literal("paused")),
    /** Goes up with every change of the draft, so a yes is for what was on the screen. */ rev: v.number(),
    /** The newest published version, and the draft it was made from. */ live: v.optional(v.number()), liveRev: v.optional(v.number()),
    /** Who said yes to that version. */ yes: v.optional(v.object({ by: v.id("users"), at: v.number() })),
    ask: v.optional(v.object({ by: v.id("users"), of: v.optional(v.id("users")), note: v.string(), at: v.number() })), /** An admin sent it back. */ back: v.optional(v.object({ by: v.id("users"), why: v.string(), at: v.number() })),
    tested: v.optional(v.object({ rev: v.number(), name: v.string(), by: v.id("users"), at: v.number() })),
    /** Only while it is on: what it listens for (a happening's kind, or "hook"), and when its clock looks next. */ hears: v.optional(v.string()), nextAt: v.optional(v.number()),
    /** The published trigger and who may enter, as JSON text, so a happening needn't read the whole graph. */ entry: v.optional(v.string()),
    /** The draft's trigger without its filter, as JSON text, for the list. */ starts: v.string(),
    /** Where its clock is in the list of records, so a look that was cut off goes on. */ looking: v.optional(v.object({ stamp: v.string(), cursor: v.optional(v.string()), at: v.number() })),
    /** Other apps send to /in/automation/<door>. */ door: v.string(), /** Signs what it sends to other apps. */ secret: v.string(),
    /** climbOS paused it by itself, and why. Only an admin can turn it on again. */ problem: v.optional(v.string()), gone: v.optional(v.boolean()),
    by: v.id("users"), at: v.number(), changedAt: v.number(),
  }).index("by_team", ["team"]).index("by_hears", ["team", "hears"]).index("by_next", ["nextAt"]).index("by_door", ["door"]),

  /** The steps, as JSON text. Version 0 is the draft. The others never change, so a run stays on the one it began with. */
  automationGraphs: defineTable({ team, automation, version: v.number(), body: v.string(), by: v.id("users"), at: v.number() }).index("by_version", ["automation", "version"]).index("by_team", ["team"]),

  /** One person, deal, company or invoice on its way through. */
  automationRuns: defineTable({
    team, automation, version: v.number(), /** The same cause starts it once. */ key: v.string(), /** Who it counts for. */ who: v.string(),
    person: ref, company: ref, deal: ref, email: ref, /** Their name when it last looked. */ title: v.string(), /** One line: "Filled in Contact us". */ cause: v.string(), /** The happening's details, as JSON text. */ data: v.string(),
    /** How many automations led to this one. */ chain: v.number(), status: runState, /** Where it is, or where it ended. */ step: v.optional(v.string()),
    /** Goes up with every move, so work that was started twice counts once. */ turn: v.number(), /** When to go on, or when work in progress counts as lost. */ next: v.optional(v.number()), tries: v.number(),
    /** Waiting because the automation is paused. */ held: v.boolean(), /** The happening it waits for. */ waits: v.optional(v.string()), why: v.optional(v.string()), emails: v.number(), at: v.number(), endedAt: v.optional(v.number()),
  }).index("by_key", ["automation", "key"]).index("by_automation", ["automation", "at"]).index("by_status", ["automation", "status", "at"]).index("by_held", ["automation", "held"]).index("by_next", ["next"]).index("by_ended", ["endedAt"])
    .index("by_person", ["team", "person", "status"]).index("by_deal", ["team", "deal", "status"]).index("by_company", ["team", "company", "status"]).index("by_email", ["team", "email", "status"]).index("by_team", ["team"]),

  /** What a run did. Written before the work starts, so work that is cut off is known and goes on with the same id. */
  automationSteps: defineTable({
    team, automation, run: v.id("automationRuns"), n: v.number(), step: v.string(), kind: v.string(), state: v.union(v.literal("working"), v.literal("done"), v.literal("skipped"), v.literal("failed")),
    /** The id of the record it makes and of the message it sends. */ uuid: v.string(), tries: v.number(), until: v.optional(v.number()), way: v.optional(v.string()), /** What happened, for a person to read. */ why: v.string(),
    /** An email went out to this person then. */ person: ref, sent: v.optional(v.number()), /** A test it started. */ test: v.optional(v.string()), at: v.number(), endedAt: v.optional(v.number()),
  }).index("by_run", ["run", "n"]).index("by_sent", ["team", "person", "sent"]).index("by_test", ["test"]).index("by_team", ["team"]),

  /** Who has been in an automation. Kept longer than the runs, so "once each" stays true. */
  automationSeen: defineTable({ team, automation, who: v.string(), key: v.string(), run: v.id("automationRuns"), at: v.number() }).index("by_who", ["automation", "who"]).index("by_team_who", ["team", "who"]),

  automationDays: defineTable({ team, automation, /** 2026-12-20, UTC. */ day: v.string(), started: v.number(), finished: v.number(), stopped: v.number(), failed: v.number(), emails: v.number(), /** The numbers when an admin turned it on again after climbOS had paused it that day. Counting starts over from there. */ passed: v.optional(v.object({ started: v.number(), failed: v.number() })) }).index("by_automation", ["automation", "day"]).index("by_team", ["team", "day"]).index("by_day", ["day"]),
  /** For the canvas: how many are at a step now and what came of it. The step "*" is the whole automation. Kept when old runs go. */
  automationCounts: defineTable({ team, automation, step: v.string(), here: v.number(), done: v.number(), skipped: v.number(), failed: v.number(), ways: v.record(v.string(), v.number()), last: v.number() }).index("by_step", ["automation", "step"]).index("by_team", ["team"]),
};
