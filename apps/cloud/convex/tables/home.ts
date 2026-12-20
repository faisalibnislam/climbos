// Home, search and the parts that join everything.
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const homeTables = {
  /** What the whole team sees on Home. */
  homes: defineTable({ team: v.id("teams"), /** An admin put the list of things to set up away. */ hidden: v.boolean() }).index("by_team", ["team"]),
  /** The last answer of the CRM for one person, so Home opens without waiting for it. */
  homeLooks: defineTable({ team: v.id("teams"), user: v.id("users"), /** Tasks and deals, as JSON text. See home.ts. */ body: v.string(), /** When it last answered. 0 for never. */ at: v.number(), /** When we last asked. */ asked: v.number(), problem: v.optional(v.string()) }).index("by_user", ["team", "user"]).index("by_asked", ["asked"]),
};
