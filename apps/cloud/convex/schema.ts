import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { REASONS, VERDICTS } from "@climbos/email";
import { crmTables } from "./tables/crm";
import { formsTables } from "./tables/forms";
import { campaignsTables } from "./tables/campaigns";
import { automationsTables } from "./tables/automations";
import { trafficTables } from "./tables/traffic";
import { partnersTables } from "./tables/partners";
import { homeTables } from "./tables/home";
import { sharedTables } from "./tables/shared";

export const role = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
export const runStatus = v.union(v.literal("queued"), v.literal("running"), v.literal("paused"), v.literal("finished"), v.literal("interrupted"), v.literal("failed"));
export const command = v.union(v.literal("pause"), v.literal("resume"), v.literal("finish"), v.literal("cancel"));
export const pauseReason = v.union(v.literal("owner"), v.literal("limit"), v.literal("credit"), /** climbOS reached its own monthly limit at Anthropic. */ v.literal("month"));
export const scope = v.union(v.literal("runs:read"), v.literal("runs:write"), v.literal("branding:read"), v.literal("emails:read"), v.literal("emails:write"), /** Folders, schedules, invitations and standing instructions. */ v.literal("workspace:write"), /** People, companies, deals, tasks, their history, forms, segments, campaigns, automations, visits and reports. */ v.literal("crm:read"), v.literal("crm:write"));
export const webhookEvent = v.union(v.literal("run.finished"), v.literal("run.paused"), v.literal("run.failed"), v.literal("grade.dropped"), v.literal("emails.finished"));
/** The same words as in packages/email. */
export const emailVerdict = v.union(...VERDICTS.map((x) => v.literal(x)));
export const emailReason = v.union(...REASONS.map((x) => v.literal(x)));
export const runKind = v.union(v.literal("full"), v.literal("quick"));
export const relation = v.union(v.literal("competitor"), v.literal("versions"));
export const every = v.union(v.literal("week"), v.literal("month"), v.literal("update"));
export const trackerKind = v.union(v.literal("github"), v.literal("linear"), v.literal("jira"));

/** Every job Claude does. Choices stored before the last four existed follow the job they were part of; see models.ts. */
export const job = v.union(v.literal("people"), v.literal("prepare"), v.literal("visitors"), v.literal("report"), v.literal("situations"), v.literal("check"), v.literal("questions"), v.literal("translate"), v.literal("growth"), v.literal("assistant"));
export const modelUse = v.object({
  people: v.string(), prepare: v.string(), visitors: v.string(), report: v.string(),
  situations: v.optional(v.string()), check: v.optional(v.string()), questions: v.optional(v.string()), translate: v.optional(v.string()), growth: v.optional(v.string()), assistant: v.optional(v.string()),
});

export default defineSchema({
  ...sharedTables, ...crmTables, ...formsTables, ...campaignsTables, ...automationsTables, ...trafficTables, ...partnersTables, ...homeTables,

  /** climbOS's own choices, which staff make. One row. */
  settings: defineTable({
    use: v.optional(modelUse),
    /** climbOS's own Anthropic key, sealed. */
    key: v.optional(v.object({ sealed: v.string(), tail: v.string(), addedAt: v.number() })),
    /** The most that key may spend in a calendar month (UTC), in micro-dollars. */
    monthLimit: v.optional(v.number()),
    by: v.id("users"), updatedAt: v.number(),
  }),
  /** What climbOS's own key spent in a month, and what is set aside for calls in progress. */
  months: defineTable({ /** Such as 2026-12. */ month: v.string(), cost: v.number(), held: v.number() }).index("by_month", ["month"]),

  users: defineTable({
    email: v.string(),
    name: v.string(),
    staff: v.boolean(),
    suspended: v.optional(v.boolean()),
    /** Made by hashPassword. Missing until the person has chosen one. */
    password: v.optional(v.string()),
    /** The authenticator secret, sealed. Set once the first code has been accepted. */
    totp: v.optional(v.string()),
    /** The last 30-second step whose code was used, so a code works once. */
    totpStep: v.optional(v.number()),
    recovery: v.array(v.string()),
    /** Staff let this person's own teams use a custom Anthropic key. */
    customKeyAllowed: v.optional(v.boolean()),
    /** climbOS pays for the tests this person starts, in any team. */
    house: v.optional(v.boolean()),
    /** Staff let this person's own teams send findings to a task tracker or a coding tool. */
    fixesAllowed: v.optional(v.boolean()),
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

  outbox: defineTable({
    to: v.string(), subject: v.string(), text: v.string(), html: v.optional(v.string()), /** Another name in front of our address. */ name: v.optional(v.string()), replyTo: v.optional(v.string()),
    tries: v.number(), createdAt: v.number(),
  }),

  teams: defineTable({
    name: v.string(),
    owner: v.id("users"),
    /** Credit left, and the part set aside for calls in progress. Micro-dollars. */
    balance: v.number(),
    held: v.number(),
    customKeyAllowed: v.optional(v.boolean()),
    fixesAllowed: v.optional(v.boolean()),
    /** climbOS pays for everything this team runs. */
    house: v.optional(v.boolean()),
    /** Buys a pack when credit runs low, up to a monthly limit. */
    topUp: v.optional(v.object({
      on: v.boolean(), /** Dollars. */ pack: v.number(), /** Micro-dollars. */ below: v.number(), monthLimit: v.number(), by: v.id("users"),
      /** The Polar order being paid. It is cleared only when Polar says it was paid, so nobody is charged twice. */
      order: v.optional(v.string()), waitUntil: v.optional(v.number()), problem: v.optional(v.string()), payUrl: v.optional(v.string()),
      /** The month whose limit was reached and reported, such as 2026-12. */
      full: v.optional(v.string()),
    })),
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

  /** One call to Claude, or one batch of email checks (model "email", `input` is how many). `charge` is what the team paid; 0 on its own key. Never edited. */
  usage: defineTable({
    team: v.id("teams"),
    run: v.optional(v.id("runs")),
    ref: v.string(),
    model: v.string(),
    input: v.number(), output: v.number(), cacheRead: v.number(), cacheWrite: v.number(),
    cost: v.number(),
    charge: v.number(),
    customKey: v.boolean(),
    /** climbOS paid. */
    house: v.optional(v.boolean()),
    job: v.optional(job),
    at: v.number(),
  }).index("by_ref", ["ref"]).index("by_team", ["team", "at"]).index("by_time", ["at"]),

  holds: defineTable({
    team: v.id("teams"), run: v.optional(v.id("runs")), ref: v.string(), amount: v.number(), customKey: v.boolean(), house: v.optional(v.boolean()), job: v.optional(job),
    /** Set aside in `months` too: the month and the cost, when it is climbOS's own key. */ month: v.optional(v.string()), cost: v.optional(v.number()), expiresAt: v.number(),
  }).index("by_ref", ["ref"]).index("by_expiry", ["expiresAt"]).index("by_run", ["run"]),

  /** Paid Polar orders, so refunds can be matched to their credit. */
  orders: defineTable({ order: v.string(), team: v.id("teams"), credit: v.number(), paid: v.number(), refunded: v.number(), auto: v.optional(v.boolean()), at: v.number() })
    .index("by_order", ["order"]).index("by_team", ["team", "at"]),

  /** One problem on one website, followed through its tests. */
  problems: defineTable({
    team: v.id("teams"), host: v.string(),
    /** The name the engine gave it in the first test that saw it. */
    key: v.string(),
    title: v.string(), area: v.string(), severity: v.string(), fix: v.string(),
    first: v.number(), last: v.number(), times: v.number(),
    /** The newest report that shows it, and the finding there. */
    run: v.string(), finding: v.string(),
    /** The measured check that speaks to the same thing. */
    check: v.optional(v.string()),
    state: v.union(v.literal("open"), v.literal("fixed")), how: v.optional(v.union(v.literal("person"), v.literal("measured"))), by: v.optional(v.id("users")), changed: v.optional(v.number()),
    back: v.optional(v.boolean()), missed: v.number(), missedAt: v.optional(v.number()),
  }).index("by_site", ["team", "host"]).index("by_key", ["team", "key"]),

  /** What the growth agent suggests: one change for one problem, from the idea to the measured result. */
  moves: defineTable({
    team: v.id("teams"), host: v.string(),
    /** The problem's key, and the report the idea was read from. */
    problem: v.string(), run: v.string(),
    title: v.string(), why: v.string(), change: v.string(),
    /** Words on the page, when the change is about words. */
    before: v.string(), after: v.string(),
    expect: v.string(),
    /** How many visitors hit the problem, of how many who finished. */
    hit: v.number(), of: v.number(),
    state: v.union(v.literal("suggested"), v.literal("approved"), v.literal("measuring"), v.literal("done"), v.literal("dismissed")),
    /** "unseen": no visitor met it again, which isn't proof. */
    result: v.optional(v.union(v.literal("fixed"), v.literal("unseen"), v.literal("still"))),
    /** The test that looks whether it worked. */
    check: v.optional(v.string()),
    /** What it makes. Missing means it changes the website. The others have no host, problem or report. */
    kind: v.optional(v.union(v.literal("segment"), v.literal("email"), v.literal("automation"))),
    /** What it was read from, in words. */ source: v.optional(v.string()),
    /** The checked draft as JSON text, see Draft in growthPlan.ts. */ draft: v.optional(v.string()),
    /** The segment, campaign or automation made from it, and when someone began making it. */ made: v.optional(v.string()), making: v.optional(v.number()),
    by: v.optional(v.id("users")), at: v.number(), changed: v.number(),
  }).index("by_site", ["team", "host"]).index("by_check", ["check"]),

  /** Something a person told the assistant to do again and again. */
  standing: defineTable({
    team: v.id("teams"), by: v.id("users"), text: v.string(), every: v.union(v.literal("day"), v.literal("week"), v.literal("month")), nextAt: v.number(), on: v.boolean(),
    /** The most one go may spend, in micro-dollars. */
    limit: v.number(), problem: v.optional(v.string()), createdAt: v.number(),
  }).index("by_team", ["team"]).index("by_next", ["on", "nextAt"]),
  /** One go of a standing instruction. */
  goes: defineTable({
    order: v.id("standing"), team: v.id("teams"), status: v.union(v.literal("working"), v.literal("waiting"), v.literal("finished"), v.literal("failed")),
    /** The conversation so far: JSON text. Emptied when it is over. */
    messages: v.string(),
    /** The test it waits for. */
    waits: v.optional(v.string()),
    spent: v.number(), limit: v.number(), steps: v.number(), answer: v.string(), at: v.number(),
    /** Working: when it counts as lost. Waiting: when it stops waiting. */
    until: v.number(),
  }).index("by_order", ["order", "at"]).index("by_waits", ["waits"]).index("by_status", ["status", "until"]).index("by_team", ["team"]),

  runs: defineTable({
    team: v.id("teams"),
    /** The id the Mac app and the API use. Lowercase UUID. */
    uuid: v.string(),
    by: v.optional(v.id("users")),
    source: v.union(v.literal("web"), v.literal("mac"), v.literal("api"), v.literal("mcp"), v.literal("chat"), v.literal("schedule")),
    /** Where the visitors run. */
    place: v.union(v.literal("cloud"), v.literal("mac")),
    host: v.string(),
    /** Visitors start from this person's saved sign-in for the host. */
    signedIn: v.optional(v.boolean()),
    /** A quick check has three visitors and a one-page answer. */
    kind: v.optional(runKind),
    folder: v.optional(v.id("folders")),
    schedule: v.optional(v.id("schedules")),
    /** A test that looks for one problem again: its key, and the test it came from. */
    retest: v.optional(v.string()), retestOf: v.optional(v.string()),
    /** One thing made harder for every visitor. Such a test has no grade and isn't compared with others. */
    condition: v.optional(v.string()),
    /** Two tests with the same visitors, on two websites or two versions of one. Side 0 is the team's own. */
    pair: v.optional(v.string()), side: v.optional(v.number()), relation: v.optional(relation),
    status: runStatus,
    /** The run as the engine writes it, without its visits: JSON text. */
    body: v.string(),
    /** For lists: the report's grade and headline. */
    score: v.optional(v.number()),
    headline: v.optional(v.string()),
    visitors: v.number(),
    done: v.number(),
    /** What it has cost the team so far, the limit, and what is set aside. Micro-dollars. */
    /** What Anthropic charged, whoever paid. Only climbOS staff see it. */ cost: v.optional(v.number()), /** climbOS paid for calls in it, so `charged` is that cost. */ house: v.optional(v.boolean()),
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
    .index("by_status", ["place", "status", "date"]).index("by_team_status", ["team", "place", "status"]).index("by_deleted", ["deletedAt"])
    .index("by_pair", ["pair"]).index("by_folder", ["folder"]).index("by_schedule", ["schedule", "date"]),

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

  /** One client or project: its tests, and who gets the reports by email. */
  folders: defineTable({
    team: v.id("teams"), name: v.string(), /** Email the report of every scheduled test. */ send: v.boolean(), /** Whose address replies go to. */ by: v.id("users"), createdAt: v.number(),
  }).index("by_team", ["team"]),
  clients: defineTable({ folder: v.id("folders"), team: v.id("teams"), email: v.string(), /** In the link that stops the emails. */ token: v.string(), stopped: v.optional(v.boolean()) })
    .index("by_folder", ["folder"]).index("by_token", ["token"]).index("by_team", ["team"]),

  /** A test that starts by itself. */
  schedules: defineTable({
    team: v.id("teams"), by: v.id("users"), host: v.string(), url: v.string(), folder: v.optional(v.id("folders")), kind: runKind,
    /** The engine's setup: JSON text. */
    setup: v.string(), visitors: v.number(), limit: v.number(), every, on: v.boolean(), nextAt: v.number(),
    /** Points the grade must fall before someone is told. */
    drop: v.number(),
    /** In the address a website's host calls after an update. */
    hook: v.string(),
    /** The words of the home page at the last look, and whether an update is waiting for its test. */
    print: v.optional(v.string()), waiting: v.optional(v.boolean()),
    lastAt: v.optional(v.number()), problem: v.optional(v.string()), createdAt: v.number(),
  }).index("by_team", ["team"]).index("by_next", ["on", "nextAt"]).index("by_hook", ["hook"]).index("by_folder", ["folder"]),

  /** What someone asked a visitor after the test, and the answer. */
  questions: defineTable({ run: v.id("runs"), visit: v.string(), question: v.string(), answer: v.string(), by: v.optional(v.id("users")), at: v.number() }).index("by_run", ["run", "visit"]),
  /** Texts written once for a report and kept, such as a translation. */
  texts: defineTable({ run: v.id("runs"), key: v.string(), body: v.string(), at: v.number() }).index("by_run", ["run", "key"]),

  /** Where a team's findings go. The secret is sealed and never leaves the backend. */
  trackers: defineTable({ team: v.id("teams"), kind: trackerKind, label: v.string(), place: v.string(), sealed: v.string(), by: v.id("users"), createdAt: v.number() }).index("by_team", ["team"]),
  fixes: defineTable({ run: v.id("runs"), finding: v.string(), tracker: v.id("trackers"), kind: trackerKind, /** Empty until the tracker has answered. */ name: v.string(), url: v.string(), by: v.optional(v.id("users")), at: v.number() })
    .index("by_run", ["run", "finding"]),

  /** Addresses to check: a list, or a single one. */
  emailLists: defineTable({
    team: v.id("teams"), uuid: v.string(), by: v.optional(v.id("users")), source: v.union(v.literal("web"), v.literal("api"), v.literal("mcp")), single: v.boolean(), name: v.string(),
    /** From a program, so that asking twice makes one list. */
    key: v.optional(v.string()),
    status: v.union(v.literal("checking"), v.literal("finished"), v.literal("stopped")), total: v.number(), done: v.number(),
    counts: v.object({ deliverable: v.number(), risky: v.number(), undeliverable: v.number(), unknown: v.number() }),
    /** Micro-dollars. */
    charged: v.number(), held: v.number(),
    /** When it last had a turn. The smallest goes next. */
    turn: v.number(), date: v.number(), finishedAt: v.optional(v.number()), deletedAt: v.optional(v.number()),
  }).index("by_uuid", ["uuid"]).index("by_key", ["team", "key"]).index("by_team", ["team", "single", "date"]).index("by_team_date", ["team", "date"]).index("by_turn", ["status", "single", "turn"]).index("by_date", ["date"]),
  /** Addresses of a new list that aren't rows yet. */
  emailPieces: defineTable({ list: v.id("emailLists"), from: v.number(), addresses: v.array(v.string()) }).index("by_list", ["list", "from"]),
  emails: defineTable({
    list: v.id("emailLists"), team: v.id("teams"), n: v.number(), email: v.string(),
    state: v.union(v.literal("waiting"), v.literal("taken"), v.literal("done")), lease: v.optional(v.string()), until: v.number(), tries: v.number(),
    verdict: v.optional(emailVerdict), reasons: v.array(emailReason), suggestion: v.optional(v.string()), disposable: v.boolean(), role: v.boolean(), free: v.boolean(), acceptsAll: v.optional(v.boolean()), mx: v.array(v.string()),
    /** When it was checked. */
    at: v.optional(v.number()),
  }).index("by_list", ["list", "n"]).index("by_list_verdict", ["list", "verdict", "n"]).index("by_state", ["list", "state", "n"]).index("by_until", ["state", "until"])
    .index("by_team", ["team", "at"]).index("by_team_verdict", ["team", "verdict", "at"]).searchIndex("by_email", { searchField: "email", filterFields: ["team", "list", "verdict"] }),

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
