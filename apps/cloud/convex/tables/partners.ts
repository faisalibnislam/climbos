// Social posts from Influaincer, invoices from Involets, and how each connection is doing.
import { defineTable } from "convex/server";
import { v } from "convex/values";
import { partner } from "./shared";

export const partnersTables = {
  /** The moving parts of a connection. The connection itself is in `partners`. */
  partnerStates: defineTable({
    team: v.id("teams"), link: v.id("partners"), partner, /** Whose account it is. */ name: v.string(),
    /** Where people book in Meetrao, such as https://meetrao.com/ann. Its API doesn't say. */ page: v.optional(v.string()),
    /** When to ask for news next. */ next: v.number(), /** Asked to hurry until then. */ soonAt: v.optional(v.number()), /** When a signed message last came in. */ heardAt: v.optional(v.number()), /** Everything changed before this is here. */ seenTo: v.number(),
    /** Influaincer's accounts, as JSON text. */ accounts: v.optional(v.string()), readAt: v.optional(v.number()),
  }).index("by_link", ["link"]).index("by_team", ["team", "partner"]).index("by_next", ["next"]),

  /** What Influaincer said last. Only a copy, so it can be thrown away. */
  posts: defineTable({
    team: v.id("teams"), /** Influaincer's id. */ post: v.string(), status: v.string(), at: v.number(), /** A Post and its Results from partner/influaincer.ts, as JSON text. */ body: v.string(), results: v.optional(v.string()), resultsAt: v.optional(v.number()), readAt: v.number(),
  }).index("by_post", ["team", "post"]).index("by_team", ["team", "at"]).index("by_read", ["team", "readAt"]),

  /** Money is in the currency's smallest unit, always whole. */
  invoices: defineTable({
    team: v.id("teams"), /** Involets' id. */ invoice: v.string(), number: v.string(), state: v.union(v.literal("draft"), v.literal("sent"), v.literal("paid"), v.literal("void")),
    customer: v.string(), email: v.string(), person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()),
    currency: v.string(), subtotal: v.number(), tax: v.number(), total: v.number(), due: v.string(), link: v.optional(v.string()), sentAt: v.optional(v.number()), paidAt: v.optional(v.number()),
    /** Someone is sending it, until then. */ busy: v.optional(v.number()), by: v.optional(v.id("users")), at: v.number(), asOf: v.number(),
  }).index("by_invoice", ["team", "invoice"]).index("by_team", ["team", "at"]).index("by_state", ["team", "state", "at"]).index("by_company", ["team", "company", "at"]).index("by_person", ["team", "person", "at"]).index("by_deal", ["team", "deal", "at"]),
};
