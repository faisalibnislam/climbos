import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const role = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
export const runStatus = v.union(v.literal("queued"), v.literal("running"), v.literal("paused"), v.literal("finished"), v.literal("interrupted"), v.literal("failed"));
export const command = v.union(v.literal("pause"), v.literal("resume"), v.literal("finish"), v.literal("cancel"));
export const pauseReason = v.union(v.literal("owner"), v.literal("limit"), v.literal("credit"));
export const scope = v.union(v.literal("runs:read"), v.literal("runs:write"), v.literal("branding:read"));
export const webhookEvent = v.union(v.literal("run.finished"), v.literal("run.paused"), v.literal("run.failed"));

/** Which Claude model does which job: writing visitors, preparing a test, playing the visitors, writing the report. */
export const modelUse = v.object({ people: v.string(), prepare: v.string(), visitors: v.string(), report: v.string() });

export default defineSchema({
  /** climbOS's own choices, which staff make. One row. */
  settings: defineTable({ use: modelUse, by: v.id("users"), updatedAt: v.number() }),

  users: defineTable({
    email: v.string(),
    name: v.string(),
    staff: v.boolean(),
    suspended: v.optional(v.boolean()),
    /** The authenticator secret, sealed. Set once the first code has been accepted. */
    totp: v.optional(v.string()),
    /** The last 30-second step whose code was used, so a code works once. */
    totpStep: v.optional(v.number()),
    recovery: v.array(v.string()),
    /** Staff let this person's own teams use a custom Anthropic key. */
    customKeyAllowed: v.optional(v.boolean()),
    lastTeam: v.optional(v.id("teams")),
    createdAt: v.number(),
  }).index("by_email", ["email"]),

  /** A code sent by email, waiting to be typed. */
  emailCodes: defineTable({ email: v.string(), hash: v.string(), tries: v.number(), expiresAt: v.number() })
    .index("by_email", ["email"]).index("by_expiry", ["expiresAt"]),

  sessions: defineTable({
    hash: v.string(),
    user: v.id("users"),
    /** "setup": must add an authenticator. "second": must type its code. "full": signed in. */
    stage: v.union(v.literal("setup"), v.literal("second"), v.literal("full")),
    /** A new authenticator secret, sealed, until its first code is accepted. */
    pendingTotp: v.optional(v.string()),
    client: v.union(v.literal("web"), v.literal("mac")),
    device: v.string(),
    createdAt: v.number(),
    seenAt: v.number(),
    /** When the second step was last passed. Sensitive changes ask for a recent one. */
    provedAt: v.optional(v.number()),
    expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_user", ["user"]).index("by_expiry", ["expiresAt"]),

  limits: defineTable({ key: v.string(), count: v.number(), resetsAt: v.number() })
    .index("by_key", ["key"]).index("by_reset", ["resetsAt"]),

  outbox: defineTable({ to: v.string(), subject: v.string(), text: v.string(), tries: v.number(), createdAt: v.number() }),

  teams: defineTable({
    name: v.string(),
    owner: v.id("users"),
    /** Credit left, and the part set aside for calls in progress. Micro-dollars. */
    balance: v.number(),
    held: v.number(),
    customKeyAllowed: v.optional(v.boolean()),
    customKey: v.optional(v.object({ sealed: v.string(), tail: v.string(), addedAt: v.number() })),
    branding: v.optional(v.object({
      on: v.boolean(),
      company: v.string(),
      color: v.string(),
      website: v.string(),
      footer: v.string(),
      logo: v.optional(v.id("_storage")),
    })),
    domain: v.optional(v.object({ host: v.string(), verified: v.boolean(), checkedAt: v.number() })),
    defaults: v.object({ spendLimit: v.number(), visitorCount: v.number(), parallel: v.number() }),
    /** The team's own choice of models. Counts only while climbOS staff allow it. */
    use: v.optional(modelUse),
    /** When the name, branding or defaults last changed, for sync. */
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_owner", ["owner"]).index("by_domain", ["domain.host"]).index("by_deleted", ["deletedAt"])
    .searchIndex("by_name", { searchField: "name" }),

  members: defineTable({ team: v.id("teams"), user: v.id("users"), role, joinedAt: v.number() })
    .index("by_team", ["team"]).index("by_user", ["user"]).index("by_team_user", ["team", "user"]),

  invites: defineTable({ team: v.id("teams"), email: v.string(), role, invitedBy: v.id("users"), createdAt: v.number(), expiresAt: v.number() })
    .index("by_team", ["team"]).index("by_email", ["email"]),

  /** Credit bought, refunded or granted. Never edited. */
  ledger: defineTable({
    team: v.id("teams"),
    ref: v.string(),
    kind: v.union(v.literal("purchase"), v.literal("refund"), v.literal("grant")),
    amount: v.number(),
    note: v.string(),
    by: v.optional(v.id("users")),
    at: v.number(),
  }).index("by_ref", ["ref"]).index("by_team", ["team", "at"]),

  /** One call to Claude. `charge` is what the team paid; 0 on its own key. Never edited. */
  usage: defineTable({
    team: v.id("teams"),
    run: v.optional(v.id("runs")),
    ref: v.string(),
    model: v.string(),
    input: v.number(), output: v.number(), cacheRead: v.number(), cacheWrite: v.number(),
    cost: v.number(),
    charge: v.number(),
    customKey: v.boolean(),
    at: v.number(),
  }).index("by_ref", ["ref"]).index("by_team", ["team", "at"]).index("by_time", ["at"]),

  holds: defineTable({
    team: v.id("teams"), run: v.optional(v.id("runs")), ref: v.string(), amount: v.number(), customKey: v.boolean(), expiresAt: v.number(),
  }).index("by_ref", ["ref"]).index("by_expiry", ["expiresAt"]).index("by_run", ["run"]),

  /** Paid Polar orders, so refunds can be matched to their credit. */
  orders: defineTable({ order: v.string(), team: v.id("teams"), credit: v.number(), paid: v.number(), refunded: v.number(), at: v.number() })
    .index("by_order", ["order"]),

  runs: defineTable({
    team: v.id("teams"),
    /** The id the Mac app and the API use. Lowercase UUID. */
    uuid: v.string(),
    by: v.optional(v.id("users")),
    source: v.union(v.literal("web"), v.literal("mac"), v.literal("api"), v.literal("mcp"), v.literal("chat")),
    /** Where the visitors run. */
    place: v.union(v.literal("cloud"), v.literal("mac")),
    host: v.string(),
    /** Visitors start from this person's saved sign-in for the host. */
    signedIn: v.optional(v.boolean()),
    status: runStatus,
    /** The run as the engine writes it, without its visits: JSON text. */
    body: v.string(),
    /** For lists: the report's grade and headline. */
    score: v.optional(v.number()),
    headline: v.optional(v.string()),
    visitors: v.number(),
    done: v.number(),
    /** What it has cost the team so far, the limit, and what is set aside. Micro-dollars. */
    charged: v.number(),
    held: v.number(),
    limit: v.number(),
    command: v.optional(command),
    /** Why it is paused, and what it is doing now, in the engine's words. */
    pause: v.optional(pauseReason),
    stage: v.optional(v.string()),
    /** How often a runner has picked it up. */
    attempts: v.number(),
    /** The runner working on it, and until when it may go silent. */
    lease: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    date: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
  }).index("by_uuid", ["uuid"]).index("by_team_date", ["team", "deletedAt", "date"]).index("by_team_updated", ["team", "updatedAt"])
    .index("by_status", ["place", "status", "date"]).index("by_team_status", ["team", "place", "status"]).index("by_deleted", ["deletedAt"]),

  /** A website someone signed in to for their visitors: its cookies and storage, sealed. Only that person's tests in that team use it. */
  signIns: defineTable({ team: v.id("teams"), user: v.id("users"), host: v.string(), sealed: v.string(), savedAt: v.number() })
    .index("by_team_user", ["team", "user", "host"]).index("by_time", ["savedAt"]),

  visits: defineTable({ run: v.id("runs"), visit: v.string(), body: v.string(), updatedAt: v.number() })
    .index("by_run", ["run", "visit"]),

  images: defineTable({ run: v.id("runs"), name: v.string(), file: v.id("_storage") }).index("by_run", ["run", "name"]),

  /** Groups of visitors written for an audience, and changes to the built-in fifty. */
  visitorSets: defineTable({
    team: v.id("teams"), setId: v.string(), name: v.string(), people: v.string(), count: v.number(), updatedAt: v.number(), deletedAt: v.optional(v.number()),
  }).index("by_team", ["team", "updatedAt"]).index("by_team_set", ["team", "setId"]),

  shares: defineTable({ team: v.id("teams"), run: v.id("runs"), token: v.string(), by: v.optional(v.id("users")), createdAt: v.number() })
    .index("by_token", ["token"]).index("by_run", ["run"]),

  apiKeys: defineTable({
    team: v.id("teams"), name: v.string(), hash: v.string(), tail: v.string(), scopes: v.array(scope),
    by: v.id("users"), createdAt: v.number(), usedAt: v.optional(v.number()),
  }).index("by_hash", ["hash"]).index("by_team", ["team"]),

  /** Sign-in for the remote MCP server: apps that registered, codes and tokens. */
  oauthClients: defineTable({ client: v.string(), name: v.string(), redirects: v.array(v.string()), createdAt: v.number() }).index("by_client", ["client"]),
  oauthGrants: defineTable({
    kind: v.union(v.literal("code"), v.literal("access"), v.literal("refresh")),
    hash: v.string(), client: v.string(), user: v.id("users"), team: v.id("teams"), scopes: v.array(scope),
    redirect: v.optional(v.string()), challenge: v.optional(v.string()),
    /** Every token that came from one approval, so they can be revoked together. */
    family: v.string(),
    used: v.optional(v.boolean()),
    createdAt: v.number(), expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_family", ["family"]).index("by_user", ["user"]).index("by_team", ["team"]).index("by_expiry", ["expiresAt"]),

  webhooks: defineTable({ team: v.id("teams"), url: v.string(), secret: v.string(), events: v.array(webhookEvent), createdAt: v.number() }).index("by_team", ["team"]),
  deliveries: defineTable({
    webhook: v.id("webhooks"), team: v.id("teams"), event: webhookEvent, body: v.string(), tries: v.number(),
    status: v.union(v.literal("waiting"), v.literal("sent"), v.literal("failed")), answer: v.optional(v.string()), at: v.number(),
  }).index("by_webhook", ["webhook", "at"]).index("by_time", ["at"]),

  idempotency: defineTable({ team: v.id("teams"), key: v.string(), run: v.id("runs"), at: v.number() })
    .index("by_team_key", ["team", "key"]).index("by_time", ["at"]),

  /** Security changes: who did what. */
  audit: defineTable({ team: v.optional(v.id("teams")), user: v.optional(v.id("users")), what: v.string(), at: v.number() })
    .index("by_team", ["team", "at"]).index("by_time", ["at"]),
});
