import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// climbOS sign-in (README.md): who may sign in to the Mac app with Google,
// their team role, and the short-lived records of a sign-in in progress.

export const role = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));

export default defineSchema({
  /** Everyone invited to the team. Only "invited" and "active" people can sign in. */
  people: defineTable({
    email: v.string(),
    role,
    status: v.union(v.literal("invited"), v.literal("active"), v.literal("removed")),
    name: v.optional(v.string()),
    googleSub: v.optional(v.string()),
    invitedBy: v.optional(v.string()),
    invitedAt: v.number(),
    joinedAt: v.optional(v.number()),
    removedAt: v.optional(v.number()),
  }).index("by_email", ["email"]),

  /** The team's join bundle (team id, sync key, relay), encrypted with TEAM_BUNDLE_KEY. One row. */
  team: defineTable({
    teamId: v.string(),
    bundle: v.string(),
    /** Which team key the bundle holds (0: the first; one more each time someone is removed). */
    keyEpoch: v.optional(v.number()),
    updatedAt: v.number(),
    updatedBy: v.string(),
  }),

  /** A Google sign-in that has left for Google: where to send the Mac back. Minutes old at most. */
  logins: defineTable({
    nonce: v.string(),
    macState: v.string(),
    port: v.number(),
    challenge: v.string(),
    createdAt: v.number(),
  }).index("by_nonce", ["nonce"]),

  /** A verified Google account waiting for its Mac to collect it (once, with the PKCE verifier). */
  tickets: defineTable({
    ticketHash: v.string(),
    challenge: v.string(),
    email: v.string(),
    sub: v.string(),
    name: v.optional(v.string()),
    createdAt: v.number(),
    used: v.boolean(),
  }).index("by_hash", ["ticketHash"]),

  /** A signed-in Mac. The token itself is only on the Mac; this keeps its hash. */
  sessions: defineTable({
    tokenHash: v.string(),
    email: v.string(),
    deviceId: v.string(),
    deviceName: v.string(),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_email", ["email"]),
});
