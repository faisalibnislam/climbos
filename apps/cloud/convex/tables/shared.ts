// What every part of the platform shares: the link to the CRM, who agreed to what, one history, connections to other products and saved views.
// People, companies, deals, tasks and notes themselves live in Twenty. Their ids here are Twenty's.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const recordKind = v.union(v.literal("person"), v.literal("company"), v.literal("deal"), v.literal("task"), v.literal("note"));
/** agreed: wants marketing email. unknown: never said so, such as an imported address. stopped: never email them again. */
export const consent = v.union(v.literal("agreed"), v.literal("unknown"), v.literal("stopped"));
/** Other products a team connects. */
export const partner = v.union(v.literal("livoform"), v.literal("meetrao"), v.literal("influaincer"), v.literal("involets"));
/** Everything that can happen to a person, a company or a deal. Automations start from these, segments and reports count them. */
export const happeningKind = v.union(
  v.literal("person.added"), v.literal("person.changed"), v.literal("company.added"), v.literal("company.changed"), v.literal("deal.added"), v.literal("deal.moved"), v.literal("deal.changed"), v.literal("task.added"), v.literal("task.done"), v.literal("note.added"), v.literal("record.merged"), v.literal("record.removed"),
  v.literal("form.filled"), v.literal("meeting.booked"), v.literal("meeting.moved"), v.literal("meeting.cancelled"), v.literal("meeting.missed"), v.literal("meeting.held"),
  v.literal("email.sent"), v.literal("email.opened"), v.literal("email.clicked"), v.literal("email.replied"), v.literal("email.bounced"), v.literal("email.complained"), v.literal("email.stopped"), v.literal("email.agreed"),
  v.literal("segment.joined"), v.literal("segment.left"), v.literal("automation.started"), v.literal("automation.finished"),
  v.literal("site.visited"), v.literal("site.goal"), v.literal("site.tested"), v.literal("problem.found"), v.literal("problem.fixed"),
  v.literal("invoice.sent"), v.literal("invoice.paid"), v.literal("post.published"),
);

export const sharedTables = {
  /** The team's own workspace in Twenty. The key is sealed and never leaves the backend. */
  crms: defineTable({
    team: v.id("teams"), url: v.string(), sealed: v.string(), tail: v.string(), /** Signs what Twenty tells us. */ secret: v.string(), /** Twenty's id for our webhook. */ hook: v.optional(v.string()),
    by: v.id("users"), createdAt: v.number(), checkedAt: v.optional(v.number()), problem: v.optional(v.string()),
  }).index("by_team", ["team"]),

  /** What one email address agreed to. One row per address and team, kept even when the person is deleted, so "stopped" is never forgotten. */
  addresses: defineTable({
    team: v.id("teams"), email: v.string(), person: v.optional(v.string()), state: consent,
    /** Where the state came from, in words a person can read, and who or what set it. */
    source: v.string(), by: v.optional(v.id("users")), at: v.number(),
    /** Topics they turned off. They still get the others. */
    without: v.array(v.string()),
    /** Set after a hard bounce or a complaint: the address can't be used, whatever they agreed to. */
    dead: v.optional(v.union(v.literal("bounced"), v.literal("complained"))),
    /** In the links at the foot of every email. */
    token: v.string(),
  }).index("by_email", ["team", "email"]).index("by_person", ["team", "person"]).index("by_token", ["token"]).index("by_state", ["team", "state"]),

  /** One history for everything. Never edited. */
  happenings: defineTable({
    team: v.id("teams"), kind: happeningKind,
    person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), email: v.optional(v.string()), host: v.optional(v.string()),
    /** One line to show, such as "Filled in Contact us". */
    title: v.string(),
    /** Details as JSON text, at most 8 KB. */
    data: v.string(),
    /** What it belongs to: a form, a campaign, an automation, a segment, a deal's stage. */
    about: v.optional(v.string()),
    /** The same key is written once, so a repeated webhook does nothing. */
    key: v.string(),
    by: v.optional(v.id("users")), at: v.number(),
  }).index("by_key", ["team", "key"]).index("by_team", ["team", "at"]).index("by_person", ["team", "person", "at"]).index("by_company", ["team", "company", "at"]).index("by_deal", ["team", "deal", "at"])
    .index("by_kind", ["team", "kind", "at"]).index("by_about", ["team", "kind", "about", "at"]).index("by_email", ["team", "email", "at"]),

  /** A connection to another product. Both secrets are sealed. */
  partners: defineTable({
    team: v.id("teams"), partner, label: v.string(), url: v.string(), sealed: v.string(), tail: v.string(),
    /** Checks what the other product sends us. Its door is /in/<partner>/<door>. */
    door: v.string(), hook: v.optional(v.string()), secret: v.optional(v.string()),
    by: v.id("users"), createdAt: v.number(), checkedAt: v.optional(v.number()), problem: v.optional(v.string()),
  }).index("by_team", ["team", "partner"]).index("by_door", ["door"]),

  /** A filter, sort and set of columns someone saved. */
  views: defineTable({
    team: v.id("teams"), kind: recordKind, name: v.string(), layout: v.union(v.literal("table"), v.literal("board")),
    /** A Filter from packages/crm, as JSON text. */ filter: v.string(), sort: v.optional(v.object({ field: v.string(), down: v.boolean() })), columns: v.array(v.string()),
    shared: v.boolean(), by: v.id("users"), at: v.number(),
  }).index("by_team", ["team", "kind"]),
};
