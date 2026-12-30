import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/** A team's roles, highest first. A viewer only reads and shares reports. */
export const role = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"), v.literal("viewer"));
export const runStatus = v.union(v.literal("queued"), v.literal("running"), v.literal("paused"), v.literal("finished"), v.literal("interrupted"), v.literal("failed"));
export const command = v.union(v.literal("pause"), v.literal("resume"), v.literal("finish"), v.literal("cancel"));
export const pauseReason = v.union(v.literal("owner"), v.literal("limit"), v.literal("credit"), /** climbOS reached its own monthly limit at Anthropic. */ v.literal("month"));
/** Where an email may have gone out from: climbOS's address, or a team's own with the token of its sender. */
export const tried = v.union(v.literal("ours"), v.object({ address: v.string(), token: v.string() }));
/** Why a team's sending address couldn't be set up (senders.ts). */
export const senderWhy = v.union(v.literal("dns"), v.literal("used"), v.literal("many"), v.literal("leaving"), v.literal("key"), v.literal("busy"), v.literal("lost"), v.literal("taken"), v.literal("full"), v.literal("gone"), v.literal("refused"));
/** A DNS record for a sending address, as Resend gives it. */
export const senderRecord = { record: v.string(), name: v.string(), type: v.string(), value: v.string(), ttl: v.string(), status: v.string(), priority: v.optional(v.number()) };
/** The size and color of a kept picture. */
export const drawn = { width: v.number(), height: v.number(), shade: v.optional(v.string()) };
export const scope = v.union(v.literal("runs:read"), v.literal("runs:write"), v.literal("branding:read"), /** Only to hand in audit requests and follow them (intake.ts). */ v.literal("requests:write"));
export const webhookEvent = v.union(v.literal("run.finished"), v.literal("run.paused"), v.literal("run.failed"), v.literal("grade.dropped"),
  v.literal("request.confirm"), v.literal("request.checked"), v.literal("request.ready"), v.literal("request.failed"));
/** What a shared link asks of whoever opens it (linkRules.ts). `lock` is the password as hashPassword keeps it; `last` the last day, the zone it was picked in, and the moment it ends there. */
export const linkAccess = v.object({ lock: v.optional(v.string()), last: v.optional(v.object({ day: v.string(), zone: v.string(), until: v.number() })), /** Whether a PDF can be had from it. */ download: v.optional(v.boolean()) });
/** Whether a visitor is asked for a detail. */
export const asked = v.union(v.literal("no"), v.literal("optional"), v.literal("needed"));
/** How audits asked for on another website are handled: one set for each connection. */
export const intakeRules = {
  /** What runs. "checksFirst" says what the technical checks found while the visitors still visit. */ run: v.union(v.literal("checksFirst"), v.literal("quick"), v.literal("full"), v.literal("checks")),
  /** What may be asked for. Empty means everything. */ types: v.array(v.string()),
  start: v.union(v.literal("confirm"), v.literal("once"), v.literal("approve")),
  report: v.union(v.literal("all"), v.literal("link"), v.literal("part")),
  /** Who writes to the visitor: the team's own system, told by webhook, or climbOS in the team's name. */ mails: v.union(v.literal("own"), v.literal("climbos")),
  ask: v.object({ name: asked, company: asked, phone: asked }),
  /** Addresses that hear of a request. One that isn't a teammate's confirms once: until then it has a `key`. */ tell: v.array(v.object({ email: v.string(), key: v.optional(v.string()) })),
  /** Slack and Teams channels hear of it too. */ channels: v.boolean(),
  /** Micro-dollars a calendar month (UTC). */ monthLimit: v.number(),
  /** Audits in 30 days for one address, and for one website. */ perPerson: v.number(), perSite: v.number(),
  /** The group that takes part, and how many of it in a full test. Without them, people who fit the type. */ set: v.optional(v.string()), visitors: v.optional(v.number()),
};
export const runKind = v.union(v.literal("full"), v.literal("quick"));
/**
 * adToPage: side 0 is a search ad, side 1 its landing page, which waits for the people who clicked.
 * campaign: side 0 is a search ad or social ad, side 1 its landing page and side 2 an email sequence. Each waits for the people who went on from the one before.
 */
export const relation = v.union(v.literal("competitor"), v.literal("versions"), v.literal("adToPage"), v.literal("campaign"));
export const every = v.union(v.literal("week"), v.literal("month"), v.literal("update"));
/** An account a team connects, for climbOS to read. */
export const provider = v.union(v.literal("gmail"), v.literal("googleAds"), v.literal("meta"));
export const trackerKind = v.union(v.literal("github"), v.literal("linear"), v.literal("jira"));
/** What a finished test's people did, as its runner counted them. Same shape as `Signals` in agreement.ts. */
export const signals = v.object({ people: v.number(), opened: v.optional(v.number()), clicked: v.optional(v.number()), replied: v.optional(v.number()), /** Liked, commented, shared, saved, followed or opened a message. */ engaged: v.optional(v.number()), acted: v.number(),
  /** For a job post: a key for what its row in the list showed. */ row: v.optional(v.string()),
  /** For an ad, a post, banners or a job post: the ids of the simulated people a comparison counts, and of those who did what decides it. */ who: v.optional(v.object({ counted: v.array(v.string()), did: v.array(v.string()) })) });
/** One line a person of a panel keeps from a finished test. */
export const memory = v.object({ person: v.string(), line: v.string() });
/** The visitor group a test used: its id and its name at the time. */
export const audience = v.object({ set: v.string(), name: v.string() });
/** Where a comment thread sits in a report. A step is a visit's id and the step's index; text is the quote and the tab it was on. */
export const commentAnchor = v.object({
  kind: v.union(v.literal("finding"), v.literal("step"), v.literal("report"), v.literal("text"), /** A point of a review by the marketing critics, such as "copy 2". */ v.literal("point")),
  key: v.optional(v.string()), visit: v.optional(v.string()), step: v.optional(v.number()), quote: v.optional(v.string()), tab: v.optional(v.string()),
});

/** Every job Claude does. Choices stored before the last four existed follow the job they were part of; see models.ts. */
export const job = v.union(v.literal("people"), v.literal("prepare"), v.literal("visitors"), v.literal("report"), v.literal("situations"), v.literal("check"), v.literal("questions"), v.literal("translate"),
  /** Writing down what is in a film or a recording. Not Claude: `LISTENERS` in money.ts. */ v.literal("listen"));
/** What a request read and wrote, in tokens. */
/** How listening for a Mac ended: the clips that are written down, or why it stopped, in the words of whoever listened. `needs` and `busy` are the engine's own for a test that waits. */
export const heardOver = v.object({ keys: v.optional(v.array(v.string())), why: v.optional(v.string()), needs: v.optional(v.union(v.literal("credit"), v.literal("limit"), v.literal("month"))), busy: v.optional(v.boolean()), ours: v.optional(v.boolean()) });
export const usage = v.object({ input: v.number(), output: v.number(), cacheRead: v.number(), cacheWrite: v.number(), /** From phase 6. A runner from before it never sends it. */ searches: v.optional(v.number()) });
export const modelUse = v.object({
  people: v.string(), prepare: v.string(), visitors: v.string(), report: v.string(),
  situations: v.optional(v.string()), check: v.optional(v.string()), questions: v.optional(v.string()), translate: v.optional(v.string()),
});

/** What the marketing critics are asked about. */
export const reviewKind = v.union(v.literal("page"), v.literal("text"), v.literal("question"), v.literal("picture"));
/** What the Design council looks at (packages/engine/src/council-parts.ts). */
export const councilKind = v.union(v.literal("page"), v.literal("flow"), v.literal("pictures"), v.literal("prototype"));

/** The desk tools, which share the table `works` (packages/engine/src/desk-parts.ts). */
export const workTool = v.union(v.literal("voice"), v.literal("copy"), v.literal("search"));
/** What waits for a chat app: a desk tool's result or a review by its id, the brief of a project by its host, or a question to a critic by its review and its own id. */
export const heldBy = v.object({ what: v.union(v.literal("work"), v.literal("brief"), v.literal("review"), v.literal("asked")), id: v.string() });
/** A switch for each thing a team can be let in to, or kept out of. */
const doorSwitches = v.object({ api: v.optional(v.boolean()), mcp: v.optional(v.boolean()), critics: v.optional(v.boolean()), council: v.optional(v.boolean()), voice: v.optional(v.boolean()), copy: v.optional(v.boolean()), search: v.optional(v.boolean()) });

export default defineSchema({
  /** climbOS's own choices, which staff make. One row. */
  settings: defineTable({
    use: v.optional(modelUse),
    /** climbOS's own Anthropic key, sealed. */
    key: v.optional(v.object({ sealed: v.string(), tail: v.string(), addedAt: v.number() })),
    /** The most that key may spend in a calendar month (UTC), in micro-dollars. */
    monthLimit: v.optional(v.number()),
    /** Google, which listens and watches, since Claude can't: its key, sealed, the model, whether YouTube links are taken, and the most it may spend in a calendar month (UTC), in micro-dollars. */
    listen: v.optional(v.object({ key: v.optional(v.object({ sealed: v.string(), tail: v.string(), addedAt: v.number() })), model: v.optional(v.string()), links: v.optional(v.boolean()), monthLimit: v.optional(v.number()), /** The month its owner was told that little of the limit is left, and the one they were told how often Google left without an answer. */ warned: v.optional(v.string()), warnedGuess: v.optional(v.string()) })),
    /** Who sees a running test step by step: everyone (the default), only climbOS staff, or nobody. */
    liveView: v.optional(v.union(v.literal("everyone"), v.literal("staff"), v.literal("nobody"))),
    /** The accounts teams may connect. Each also needs its keys in the cloud's settings. */
    connect: v.optional(v.object({ gmail: v.optional(v.boolean()), googleAds: v.optional(v.boolean()), meta: v.optional(v.boolean()) })),
    /** The profit on top of cost that decides what a package brings, in percent, and the ones before it, newest first. Without it, the packages of 2026-12-24. */
    prices: v.optional(v.object({ profit: v.number(), at: v.number(), before: v.array(v.object({ profit: v.union(v.number(), v.null()), until: v.number() })) })),
    /** What climbOS pays each month however much it is used, such as hosting, in cents. */
    bills: v.optional(v.array(v.object({ name: v.string(), cents: v.number() }))),
    /** Anyone may make an account. Off, only invited people can. */
    openSignUp: v.optional(v.boolean()),
    /** The last warning about the month's limit: how much of it was left, in percent. */
    warned: v.optional(v.object({ month: v.string(), left: v.number() })),
    /** Whether every team may use the API, the MCP server, the marketing critics, the Design council and each desk tool. Off, only teams with access of their own can. */
    doors: v.optional(doorSwitches),
    by: v.id("users"), updatedAt: v.number(),
  }),
  /** What climbOS's own key spent in a month, and what is set aside for calls in progress. */
  /** What happened on a day, in several rows that belong together (days.ts). Money taken in is in cents, credits and costs as in the books. */
  days: defineTable({
    day: v.string(), slot: v.number(), people: v.number(), teams: v.number(), tests: v.number(), orders: v.number(), paid: v.number(), refunded: v.number(),
    sold: v.number(), used: v.number(), cost: v.number(), server: v.number(), /** Of the cost, what climbOS paid for itself. */ free: v.number(), calls: v.number(),
    jobs: v.record(v.string(), v.object({ cost: v.number(), calls: v.number() })),
  }).index("by_day", ["day", "slot"]),
  /** What a team used in a day (2026-12-24) or a month (2026-12). */
  spends: defineTable({ team: v.id("teams"), period: v.string(), used: v.number(), cost: v.number(), calls: v.number() })
    .index("by_team", ["team", "period"]).index("by_used", ["period", "used"]).index("by_cost", ["period", "cost"]),
  /** What needs a person at climbOS (alerts.ts). */
  alerts: defineTable({
    kind: v.union(v.literal("order"), v.literal("payment"), v.literal("refund"), v.literal("tests"), v.literal("fast"), /** Google doesn't take climbOS's key, or has no more for it today. */ v.literal("listening"), /** Teams' own sending addresses (senders.ts). */ v.literal("sending")), key: v.string(), team: v.optional(v.id("teams")),
    text: v.string(), at: v.number(), /** When someone, or the payment itself, settled it. */ done: v.optional(v.number()), by: v.optional(v.id("users")),
  }).index("by_key", ["key"]).index("by_open", ["done", "at"]).index("by_team", ["team", "done"]),
  /** What climbOS's own key spent in a month, added up once a minute (months.ts). */
  months: defineTable({ /** Such as 2026-12, 2026-12:listening for Google's, or 2026-12:guessed for what of that is a guess. */ month: v.string(), cost: v.number(), held: v.number() }).index("by_month", ["month"]),
  /** What came since, in a few rows, so that many requests at once don't wait for the same one. */
  monthParts: defineTable({ month: v.string(), slot: v.number(), cost: v.number(), held: v.number() }).index("by_month", ["month", "slot"]),

  users: defineTable({
    email: v.string(),
    name: v.string(),
    staff: v.boolean(),
    suspended: v.optional(v.boolean()),
    /** Made by hashPassword. Missing until the person has chosen one. */
    password: v.optional(v.string()),
    /** The authenticator secret, sealed. Only for someone who turned two-factor authentication on, once the first code has been accepted. */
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
    /** Their profile picture: a 256-pixel square WebP. Served only to people who share a team with them, and to staff. */
    picture: v.optional(v.id("_storage")),
    /** They asked not to get the Monday email about their teams' sites. */
    digestOff: v.optional(v.boolean()),
    /** They asked not to get an email when their test is ready or paused. */
    readyOff: v.optional(v.boolean()),
    /** When they said that they may test the novels, scripts and articles they add. */
    mayTest: v.optional(v.number()),
    /** The chat app that last asked the Mac app's local MCP server for work, and when. */
    chatSeen: v.optional(v.object({ app: v.string(), at: v.number() })),
    createdAt: v.number(),
  }).index("by_email", ["email"]).index("by_picture", ["picture"]).searchIndex("by_name", { searchField: "name" }),

  /** A code sent by email, waiting to be typed. */
  emailCodes: defineTable({ email: v.string(), hash: v.string(), tries: v.number(), expiresAt: v.number() })
    .index("by_email", ["email"]).index("by_expiry", ["expiresAt"]),

  sessions: defineTable({
    hash: v.string(),
    user: v.id("users"),
    /** "setup": new, still has to give a name. "second": has an authenticator and must type its code. "full": signed in. */
    stage: v.union(v.literal("setup"), v.literal("second"), v.literal("full")),
    /** A new authenticator secret, sealed, until its first code is accepted. */
    pendingTotp: v.optional(v.string()),
    client: v.union(v.literal("web"), v.literal("mac")),
    device: v.string(),
    createdAt: v.number(),
    seenAt: v.number(),
    /** When they last showed who they are. Sensitive changes ask for a recent one. */
    provedAt: v.optional(v.number()),
    expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_user", ["user"]).index("by_expiry", ["expiresAt"]),

  /** `page`: a results page a start has paid for, kept until `resetsAt` in case that start fails and is tried again (runs.keepPage). `mark`: which try of a start holds its place (runs.release). */
  limits: defineTable({ key: v.string(), count: v.number(), resetsAt: v.number(), page: v.optional(v.string()), mark: v.optional(v.string()) })
    .index("by_key", ["key"]).index("by_reset", ["resetsAt"]),

  outbox: defineTable({
    to: v.string(), subject: v.string(), text: v.string(), html: v.optional(v.string()), /** Another name in front of our address. */ name: v.optional(v.string()), replyTo: v.optional(v.string()), /** Written in this team's name, so it goes from its own address while that works. */ team: v.optional(v.id("teams")),
    /** From where it was tried without an answer. It may have gone out, so it is tried again from there and nowhere else, or it could arrive twice. */
    tried: v.optional(tried),
    tries: v.number(), createdAt: v.number(),
  }),

  /** Domains of sending addresses that still have to be removed at Resend. */
  senderEnds: defineTable({ team: v.id("teams"), domain: v.string(), id: v.string(), at: v.number() }).index("by_domain", ["domain"]),

  teams: defineTable({
    name: v.string(),
    owner: v.id("users"),
    /** Credit left, and the part set aside for calls in progress. Micro-dollars. */
    balance: v.number(),
    held: v.number(),
    customKeyAllowed: v.optional(v.boolean()),
    fixesAllowed: v.optional(v.boolean()),
    /** What this team may use while it is closed to others. */ doors: v.optional(doorSwitches),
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
      /** The horizontal one, for light backgrounds. */
      logo: v.optional(v.id("_storage")),
      /** What differs from the usual look, as JSON (`Look` in packages/engine/src/brand.ts). Missing: everything as before there was one. */
      look: v.optional(v.string()),
      /** The other pictures of a look, each a PNG. */
      pictures: v.optional(v.object({
        wideDark: v.optional(v.id("_storage")), square: v.optional(v.id("_storage")), squareDark: v.optional(v.id("_storage")),
        banner: v.optional(v.id("_storage")), icon: v.optional(v.id("_storage")), preview: v.optional(v.id("_storage")),
      })),
      /** What the web server saw when it drew each picture, by its name (`Drawn` in packages/engine/src/brand.ts). Missing for a logo from before there was a look. */
      drawn: v.optional(v.record(v.string(), v.object(drawn))),
      /** The team's own font files. */
      fonts: v.optional(v.object({ heading: v.optional(v.object({ file: v.id("_storage"), name: v.string() })), text: v.optional(v.object({ file: v.id("_storage"), name: v.string() })) })),
    })),
    /** The team's picture in the app (sidebar, team menu): a 256-pixel square WebP. Not the white-label logo. */
    picture: v.optional(v.id("_storage")),
    domain: v.optional(v.object({ host: v.string(), verified: v.boolean(), checkedAt: v.number() })),
    /** Its own sending address (senders.ts). */
    sender: v.optional(v.object({
      domain: v.string(), address: v.string(), /** Made for this address alone. The team sets it in the domain's DNS, and it tells this address from one that was removed. */ token: v.string(),
      /** "proof": the domain isn't known to be theirs yet, and Resend knows nothing of it. "waiting": it is theirs, and Resend looks for its records. */ state: v.union(v.literal("proof"), v.literal("waiting"), v.literal("working"), v.literal("broken")),
      /** The domain's id at Resend, once it is made there. */ id: v.optional(v.string()), /** It is being made there since. */ making: v.optional(v.number()), /** Why it couldn't be made, although it is proved. */ why: v.optional(senderWhy),
      records: v.array(v.object(senderRecord)), /** In this state since. */ since: v.number(), checkedAt: v.number(), /** Resend doesn't know the domain any more. */ gone: v.optional(v.boolean()),
    })),
    defaults: v.object({ spendLimit: v.number(), visitorCount: v.number(), parallel: v.number() }),
    /** The team's own choice of models. Counts only while climbOS staff allow it. */
    use: v.optional(modelUse),
    /** Staff switches. Local MCP: chat apps do AI work on people's own plans. Without it, on only in the platform owner's teams. */
    localMcp: v.optional(v.boolean()),
    /** The team's people may use the Mac app. Staff always may. */
    macApp: v.optional(v.boolean()),
    /** When the name, branding or defaults last changed, for sync. */
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_picture", ["picture"]).index("by_logo", ["branding.logo"])
    // One for each file of a team's branding, for the round that deletes files nothing names.
    .index("by_wide_dark", ["branding.pictures.wideDark"]).index("by_square", ["branding.pictures.square"]).index("by_square_dark", ["branding.pictures.squareDark"]).index("by_banner", ["branding.pictures.banner"]).index("by_icon", ["branding.pictures.icon"]).index("by_preview", ["branding.pictures.preview"])
    .index("by_heading_font", ["branding.fonts.heading.file"]).index("by_text_font", ["branding.fonts.text.file"])
    .index("by_owner", ["owner"]).index("by_topup", ["topUp.on"]).index("by_api", ["doors.api"]).index("by_mcp", ["doors.mcp"]).index("by_critics", ["doors.critics"]).index("by_council", ["doors.council"]).index("by_voice", ["doors.voice"]).index("by_copy", ["doors.copy"]).index("by_search", ["doors.search"]).index("by_domain", ["domain.host"]).index("by_sender", ["sender.domain", "sender.state"]).index("by_sender_state", ["sender.state"]).index("by_deleted", ["deletedAt"])
    .searchIndex("by_name", { searchField: "name" }),

  members: defineTable({
    team: v.id("teams"), user: v.id("users"), role, joinedAt: v.number(),
    /** Staff overrides for this person in this team. Missing: the team's switch decides. */
    localMcp: v.optional(v.boolean()), macApp: v.optional(v.boolean()),
  })
    .index("by_team", ["team"]).index("by_user", ["user"]).index("by_team_user", ["team", "user"]),

  /** Conversations with the assistant: the messages and any action waiting for a yes, as JSON. */
  chats: defineTable({ user: v.id("users"), team: v.id("teams"), title: v.string(), body: v.string(), updatedAt: v.number() }).index("by_user_team", ["user", "team", "updatedAt"]).index("by_team", ["team"]),
  invites: defineTable({ team: v.id("teams"), email: v.string(), role, invitedBy: v.id("users"), createdAt: v.number(), expiresAt: v.number() })
    .index("by_team", ["team"]).index("by_email", ["email"]),

  /** People who asked for an invitation on the website. Staff invite them or remove them; a year later they go by themselves. */
  requests: defineTable({ email: v.string(), /** Lets the browser that asked add its details, once. */ key: v.optional(v.string()), site: v.optional(v.string()), wants: v.optional(v.string()), createdAt: v.number() })
    .index("by_email", ["email"]).index("by_time", ["createdAt"]),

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

  /** One call to Claude, or to Google for listening. `charge` is what the team paid; 0 on its own key. Never edited, but for listening that is given back (`unheard` in credits.ts). */
  usage: defineTable({
    team: v.id("teams"),
    run: v.optional(v.id("runs")),
    ref: v.string(),
    model: v.string(),
    input: v.number(), output: v.number(), cacheRead: v.number(), cacheWrite: v.number(),
    /** Web searches in the call, each charged by itself. */ searches: v.optional(v.number()),
    cost: v.number(),
    charge: v.number(),
    customKey: v.boolean(),
    /** climbOS paid. */
    house: v.optional(v.boolean()),
    /** Asked by a test on a Mac, so it has no servers' part. */ mac: v.optional(v.boolean()),
    /** Listening nobody could use. climbOS carries its cost, and the team sees nothing of it. */
    lost: v.optional(v.boolean()),
    job: v.optional(job),
    /** The action a call belongs to, such as one Create visitors, and who started it. Older rows have none. */
    act: v.optional(v.string()), label: v.optional(v.string()), kind: v.optional(v.string()), by: v.optional(v.id("users")),
    at: v.number(),
  }).index("by_ref", ["ref"]).index("by_team", ["team", "at"]).index("by_time", ["at"]).index("by_team_run", ["team", "run", "at"]).index("by_run", ["run", "at"]),

  holds: defineTable({
    team: v.id("teams"), run: v.optional(v.id("runs")), ref: v.string(), amount: v.number(), customKey: v.boolean(), house: v.optional(v.boolean()), job: v.optional(job), /** What it sends in all, in guessed tokens. Only of a visitor's question on a Mac, see `believed` in credits.ts. */ input: v.optional(v.number()),
    act: v.optional(v.string()), label: v.optional(v.string()), kind: v.optional(v.string()), by: v.optional(v.id("users")),
    /** Set aside in `months` too: the month and the cost, when it is climbOS's own key. */ month: v.optional(v.string()), cost: v.optional(v.number()), expiresAt: v.number(),
  }).index("by_ref", ["ref"]).index("by_expiry", ["expiresAt"]).index("by_run", ["run"]),

  /** Paid Polar orders, so refunds can be matched to their credit. */
  orders: defineTable({ order: v.string(), team: v.id("teams"), credit: v.number(), /** The package's price in dollars. */ price: v.optional(v.number()), paid: v.number(), refunded: v.number(), auto: v.optional(v.boolean()), at: v.number() })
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
    /** The newest report that shows it is of a saved copy of the website. */ copy: v.optional(v.boolean()),
    /** The measured check that speaks to the same thing. */
    check: v.optional(v.string()),
    state: v.union(v.literal("open"), v.literal("fixed"), /** Someone said it is the same as `into`, which stands for both. */ v.literal("joined")), how: v.optional(v.union(v.literal("person"), v.literal("measured"))), by: v.optional(v.id("users")), changed: v.optional(v.number()),
    /** Of a joined one: the key of the problem it is, never itself a joined one, and what it was before. */ into: v.optional(v.string()), was: v.optional(v.union(v.literal("open"), v.literal("fixed"))),
    back: v.optional(v.boolean()), missed: v.number(), missedAt: v.optional(v.number()),
    /** The audience (visitor set) of the newest report that shows it. Only that audience's later tests can miss it. */
    audience: v.optional(v.string()),
    /** Who is fixing it, by when (the end of that day), and who said so. */
    owner: v.optional(v.id("users")), due: v.optional(v.number()), ownedBy: v.optional(v.id("users")),
  }).index("by_site", ["team", "host"]).index("by_key", ["team", "key"]).index("by_state", ["team", "state", "host"]),

  runs: defineTable({
    team: v.id("teams"),
    /** The id the Mac app and the API use. Lowercase UUID. */
    uuid: v.string(),
    by: v.optional(v.id("users")),
    source: v.union(v.literal("web"), v.literal("mac"), v.literal("api"), v.literal("mcp"), v.literal("chat"), v.literal("schedule")),
    /** Where the visitors run. */
    place: v.union(v.literal("cloud"), v.literal("mac")),
    host: v.string(),
    /** The audit request it plays. Such a test is somebody else's, so it stays out of the team's projects, grades, problems and weekly email. */ asked: v.optional(v.id("asks")), /** Files came with that request. They are a stranger's, so they go 30 days after the test. */ askedFiles: v.optional(v.boolean()), /** Whoever asked is forgotten: what they sent goes as soon as the test is over (workFiles.ts). */ forgotten: v.optional(v.boolean()),
    /** Visitors start from this person's saved sign-in for the host. */
    signedIn: v.optional(v.boolean()),
    /** A quick check has three visitors and a one-page answer. */
    kind: v.optional(runKind),
    folder: v.optional(v.id("folders")),
    schedule: v.optional(v.id("schedules")),
    /** The competitor watch it belongs to, whether the watch started it or a person added it. */
    watch: v.optional(v.id("schedules")),
    /** Of a test a watch started: what was new that month, and whether the home page read differently. */
    note: v.optional(v.string()), wording: v.optional(v.boolean()),
    /** A test that looks for one problem again: its key, and the test it came from. */
    retest: v.optional(v.string()), retestOf: v.optional(v.string()),
    /** Of a test that isn't of a website: the finished test it was started again from, the only one it is compared with (see same.ts). */
    again: v.optional(v.string()),
    /** One thing made harder for every visitor. Such a test has no grade and isn't compared with others. */
    condition: v.optional(v.string()),
    /** Two tests with the same visitors, on two websites or two versions of one. Side 0 is the team's own. */
    pair: v.optional(v.string()), side: v.optional(v.number()), relation: v.optional(relation),
    /** What a subject test is called, copied from its body once so lists don't open the body. */
    title: v.optional(v.string()),
    /** Which form of its type it is, such as a short story, copied the same way: a test without a title is called by it. */ form: v.optional(v.string()),
    /** Tests of one website with several audiences share a study (its uuid). Every test records its audience. */
    study: v.optional(v.string()), audience: v.optional(audience),
    /** The panel that plays it: the same people as in its earlier tests. */ panel: v.optional(v.id("panels")),
    /** The Mac that plays it, or had it last: an id the app made up for itself. For a day nobody but that Mac goes on with it unasked. */ mac: v.optional(v.string()),
    /** A Mac took it and hasn't said a word yet: its app may still refuse, as without the sign-in. Which Mac, and until when somebody had the test before. Gone with the first word (`begun` in runs.ts). */
    taking: v.optional(v.object({ mac: v.optional(v.string()), until: v.number() })),
    /** Of a shelf: somebody put real rivals on it, so its words may name other businesses (`outside` in names.ts). */ rivals: v.optional(v.boolean()),
    /** Its website opened at an address that only that Mac, or the network it was on, can reach. */ near: v.optional(v.boolean()),
    /** Of a film or a recording tested on a Mac: climbOS listens to it here for that Mac (`wanted` in listen.ts). `until` is when whoever does counts as gone, and `over` how it ended. */
    hearing: v.optional(v.object({ lease: v.string(), until: v.number(), said: v.optional(v.string()), over: v.optional(heardOver) })),
    status: runStatus,
    /** A chat app on the person's Mac plays it and writes the report, on their own plan: its name, such as Claude Desktop. */
    chat: v.optional(v.string()),
    /** What the test is about when it isn't a website, such as "page". For lists. */
    subject: v.optional(v.string()),
    /** The website is a translation, which only a runner that says so knows how to test. */
    translated: v.optional(v.boolean()),
    /** robots.txt is asked first, which only a runner that says "polite" does. */
    polite: v.optional(v.boolean()),
    /** Buyers choose between the team's website and its competitors, which only a runner that says "battle" plays. */
    battle: v.optional(v.boolean()),
    /** What the website is to whoever opens it: "portfolio" or "fundraiser". Only a runner that says so plays it. */
    siteAs: v.optional(v.string()),
    /** Its visitors went through a saved copy of the website (copies.ts), so its grade isn't the website's own. Which one, when it was made and how many pages it has. */
    copy: v.optional(v.object({ id: v.id("copies"), savedAt: v.number(), pages: v.number() })),
    /** The run as the engine writes it, without its visits: JSON text. Only older tests hold it here; see bodies.ts. */
    body: v.optional(v.string()),
    /** For lists: the report's grade and headline. */
    score: v.optional(v.number()),
    /** The scale its grade is on: 2 since engine 4, 3 since engine 6 (visitors who are harder to please), missing before. Grades on two scales aren't compared (sameScale in same.ts). */
    scale: v.optional(v.number()),
    headline: v.optional(v.string()),
    /** The name a person gave it, and its worst problem in a few words, for lists (see names.ts). */
    name: v.optional(v.string()), short: v.optional(v.string()),
    /** When its report was ready, and how many problems it has with the worst by name, for programs that list tests. Missing on tests from before 2026-12-29. */
    finishedAt: v.optional(v.number()),
    found: v.optional(v.object({ critical: v.number(), high: v.number(), medium: v.number(), low: v.number(), top: v.array(v.object({ title: v.string(), severity: v.union(v.literal("critical"), v.literal("high"), v.literal("medium"), v.literal("low")) })) })),
    /** For real results by test type: what its people did, and the model that played them. Only climbOS staff see the model. */
    signals: v.optional(signals), model: v.optional(v.string()),
    /** Everyone who plays it, the second group that confirms findings included, and how many finished. Lists show the first group's (`shownPeople`). */
    visitors: v.number(),
    done: v.number(),
    /** People in the second group that confirms the findings, copied from the body once. */
    second: v.optional(v.number()),
    /** What it has cost the team so far, the limit, and what is set aside. Micro-dollars. */
    /** What Anthropic charged, whoever paid. Only the platform owner sees it. */ cost: v.optional(v.number()), /** climbOS paid for calls in it, so `charged` is that cost. */ house: v.optional(v.boolean()),
    charged: v.number(),
    held: v.number(),
    limit: v.number(),
    command: v.optional(command),
    /** Why it is paused, and what it is doing now, in the engine's words. */
    pause: v.optional(pauseReason),
    stage: v.optional(v.string()),
    /** What its person was last told by email: "ready", or why it paused (see ready.ts). */
    told: v.optional(v.string()),
    /** How often a runner has picked it up. */
    attempts: v.number(),
    /** The runner working on it, and until when it may go silent. */
    lease: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    date: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
    /** Of a test on a Mac: how much Claude's cache really held of its last questions, in guessed tokens, and when. */
    cached: v.optional(v.object({ model: v.string(), tokens: v.number(), at: v.number() })),
    /** Of a test of writing, media, looks or ideas: when what was sent for it is deleted, 30 days after its end, and since when it is (see workFiles.ts). */
    filesUntil: v.optional(v.number()), filesGone: v.optional(v.number()),
    /** The pictures its report shows, by name or id, worked out by the engine at its end. They stay. */ shown: v.optional(v.array(v.string())),
    /** The YouTube film it is about, by its id there. */ link: v.optional(v.string()),
  }).index("by_copy", ["copy.id", "status"]).index("by_files_until", ["filesUntil"]).index("by_team_link", ["team", "link"]).index("by_uuid", ["uuid"]).index("by_team_date", ["team", "deletedAt", "date"]).index("by_team_updated", ["team", "updatedAt"]).index("by_team_finished", ["team", "deletedAt", "finishedAt"])
    .index("by_status", ["place", "status", "date"]).index("by_team_status", ["team", "place", "status"]).index("by_stage", ["status", "stage"]).index("by_deleted", ["deletedAt"])
    .index("by_pair", ["pair"]).index("by_folder", ["folder", "date"]).index("by_schedule", ["schedule", "date"]).index("by_team_host", ["team", "host", "deletedAt", "date"]).index("by_site_side", ["team", "host", "deletedAt", "side", "by"]).index("by_study", ["study"]).index("by_panel", ["panel"]).index("by_watch", ["watch", "date"]).index("by_host", ["host"]),

  /** A test's report, apart from the test so lists stay small: the run as the engine writes it, without its visits. */
  bodies: defineTable({ run: v.id("runs"), body: v.string() }).index("by_run", ["run"]),

  /** A fixed group of people for one website, who remember its earlier tests. */
  panels: defineTable({
    team: v.id("teams"), /** Without "www.", as tests store it. */ host: v.string(), name: v.string(),
    /** The engine's people as JSON, exactly as they were saved. Never changed. */ people: v.string(), size: v.number(),
    by: v.id("users"), at: v.number(), /** No new test can use it. */ retiredAt: v.optional(v.number()),
  }).index("by_team_host", ["team", "host", "retiredAt"]).index("by_maker", ["team", "host", "by"]),
  /** What one person of a panel remembers of one test, whose uuid is `run`. */
  panelNotes: defineTable({ panel: v.id("panels"), person: v.string(), run: v.string(), at: v.number(), line: v.string() })
    .index("by_panel_person", ["panel", "person", "at"]).index("by_run", ["run"]),

  /** One test with several audiences: one run per audience, all with the same address and settings. */
  studies: defineTable({
    team: v.id("teams"), uuid: v.string(), host: v.string(),
    /** In the order they were added, which also gives each its colour. `run` is the test's uuid. */
    audiences: v.array(v.object({ set: v.string(), name: v.string(), run: v.string() })),
    weight: v.union(v.literal("equal"), v.literal("visitors")),
    /** Findings without a shared problem key that Claude found to be the same problem: groups of finding keys, as JSON. */
    matching: v.optional(v.string()), matchingAt: v.optional(v.number()),
    /** The pass was paid for but its answer couldn't be used. The kept matching is empty; only a person's "Try again" runs it again. */
    matchingFailed: v.optional(v.boolean()),
    by: v.optional(v.id("users")), createdAt: v.number(), deletedAt: v.optional(v.number()),
  }).index("by_uuid", ["uuid"]).index("by_team_host", ["team", "host", "createdAt"]).index("by_team", ["team", "createdAt"]),

  /** How a team keeps one website (a project) in its lists. Made the first time someone pins, files, orders or archives it. */
  projects: defineTable({
    team: v.id("teams"), /** Without "www.", as tests store it. A key (namedRules.ts) when the project is only a name. */ host: v.string(), /** Of a project that is only a name. */ name: v.optional(v.string()),
    pinned: v.optional(v.boolean()), /** Place in the team's own order, smallest first. */ order: v.optional(v.number()),
    folder: v.optional(v.id("folders")), /** Hidden from the sidebar until restored or tested again. */ archivedAt: v.optional(v.number()), updatedAt: v.number(),
    /** The visitor groups this site is tested with, in order. "Test all audiences" starts them together. */
    audiences: v.optional(v.array(audience)),
    /** The website was deleted then, and its tests from before are being deleted in pieces. Lists leave them out already. */ removedAt: v.optional(v.number()),
    /** How many of its problems are open (problems.ts). Not there yet on a row from before 2026-12-30: then they are counted. */ open: v.optional(v.number()),
  }).index("by_team", ["team"]).index("by_team_host", ["team", "host"]).index("by_folder", ["folder"]),

  /**
   * A saved copy of a website, which the Mac app made and simulated visitors go through (copies.ts). One file, that no person can be sent. `host` is without "www.", `at` when it was made and `until` when it goes.
   * One that a newer copy took the place of (`replaced`) stays while a test still plays it.
   */
  copies: defineTable({ team: v.id("teams"), host: v.string(), url: v.string(), file: v.id("_storage"), size: v.number(), at: v.number(), pages: v.array(v.object({ url: v.string(), title: v.string() })), /** The website asked for proof of a person before it was done. */ asked: v.optional(v.boolean()), by: v.id("users"), until: v.number(), replaced: v.optional(v.number()) })
    .index("by_site", ["team", "host", "replaced"]).index("by_until", ["until"]).index("by_replaced", ["replaced"]).index("by_file", ["file"]),

  /** What a team changed on a website and when, such as "New pricing page". Shown on the grade over time and in Compare. */
  notes: defineTable({ team: v.id("teams"), /** Without "www.", as tests store it. */ host: v.string(), /** When the change went live. */ at: v.number(), text: v.string(), by: v.optional(v.id("users")), createdAt: v.number() })
    .index("by_team_host", ["team", "host", "at"]),

  /** Which audiences climbOS suggests for a website or a project, by type of test, and who the team says its customers are. */
  hints: defineTable({ team: v.id("teams"), /** Without "www.", as tests store it, or a project's key. */ host: v.string(), type: v.string(), /** The team's own line about its customers. It wins over what the page says. */ about: v.optional(v.string()), /** The suggestion, as JSON of the web app's. */ body: v.optional(v.string()), /** What it was made from. Something else asks again. */ mark: v.optional(v.string()), updatedAt: v.number() })
    .index("by_team_host", ["team", "host", "type"]),

  /** A website someone signed in to for their visitors: its cookies and storage, sealed. Only that person's tests in that team use it. */
  signIns: defineTable({ team: v.id("teams"), user: v.id("users"), host: v.string(), sealed: v.string(), savedAt: v.number() })
    .index("by_team_user", ["team", "user", "host"]).index("by_time", ["savedAt"]),

  /** What a website's owner made to let climbOS in: a signature from Shopify, or a header climbOS made up for a rule in their firewall. One for each website of a team, sealed and never sent back. */
  passes: defineTable({
    team: v.id("teams"), /** The website's project, without "www.". */ host: v.string(), /** The one address it is for. */ at: v.string(), kind: v.union(v.literal("shopify"), v.literal("header")), /** The headers to send. */ sealed: v.string(),
    /** Missing when it doesn't end, or doesn't say. */ endsAt: v.optional(v.number()), by: v.id("users"), savedAt: v.number(), /** When somebody was told that it ends soon. */ warnedAt: v.optional(v.number()), /** The last try, and whether the website let climbOS in. */ tried: v.optional(v.object({ at: v.number(), got: v.boolean() })),
  }).index("by_team_host", ["team", "host"]).index("by_end", ["endsAt"]),

  visits: defineTable({ run: v.id("runs"), visit: v.string(), body: v.string(), updatedAt: v.number() })
    .index("by_run", ["run", "visit"]),

  images: defineTable({ run: v.id("runs"), name: v.string(), file: v.id("_storage") }).index("by_run", ["run", "name"]).index("by_file", ["file"]),

  /** A file a person uploaded for a test (a PDF, a picture). It belongs to a team; it joins its tests when they start, and is removed after a day if no test took it. */
  assets: defineTable({
    team: v.id("teams"), file: v.id("_storage"), name: v.string(), mime: v.string(), size: v.number(), by: v.id("users"), at: v.number(), /** Some test uses it. */ linked: v.boolean(), /** It came with an audit request from another website, so it is a stranger’s and never counts as the team’s own upload. */ asked: v.optional(v.boolean()),
  }).index("by_team", ["team"]).index("by_linked_at", ["linked", "at"]).index("by_team_linked", ["team", "linked", "asked"]).index("by_file", ["file"]),
  /** Which tests use which uploaded file. A file with no test after a day is removed; erasing the last test that uses it removes it too. */
  runAssets: defineTable({ run: v.id("runs"), asset: v.id("assets") }).index("by_run", ["run"]).index("by_asset", ["asset"]),
  /** What Google wrote down of one clip, or of a stretch of a link, so it is never paid for twice (listen.ts). Without a `body`, `run` is listening to it until `until`. */
  heard: defineTable({ team: v.id("teams"), /** The clip's row in `assets`, or a link and its seconds. */ key: v.string(), /** Moments as JSON. */ body: v.optional(v.string()), run: v.id("runs"), until: v.number(), /** When it was last needed. */ at: v.number(),
    /** How often `run` has asked Google about it, from host to host, and what of that has no answer yet: it is booked as `guess` when none comes. */ tries: v.optional(v.number()), asked: v.optional(v.object({ ref: v.string(), model: v.string(), guess: usage, at: v.optional(v.number()) })),
    /** Why nobody can listen to it, in the customer's words, and until when that is taken as it is. */ no: v.optional(v.object({ why: v.string(), until: v.number() })) })
    .index("by_key", ["team", "key"]).index("by_run", ["run"]).index("by_time", ["at"]),
  /** While Google can't be reached: how many requests in a row, of all tests, got no answer. With `until` nobody asks before then, and after it one test at a time tries for all. One row, or none while all is well (listen.ts). */
  outages: defineTable({ misses: v.number(), until: v.optional(v.number()), probe: v.optional(v.object({ run: v.id("runs"), key: v.string(), until: v.number() })) }),
  // What really happened after a test: a rate, or which side won. Kept next to the readers' grade, never turned into a forecast.
  outcomes: defineTable({
    team: v.id("teams"), run: v.id("runs"),
    measure: v.union(v.literal("openRate"), v.literal("clickRate"), v.literal("replyRate"), v.literal("conversionRate"), v.literal("engagementRate"), v.literal("soldRate"), v.literal("chosenRate"), v.literal("winner"), v.literal("other")),
    /** A rate, in percent. */ value: v.optional(v.number()),
    /** For "winner": the side that really won. Side 0 is the team's own. */ winnerSide: v.optional(v.number()),
    note: v.string(), by: v.id("users"), at: v.number(),
    /** The compared test's pair, copied from its run so the score doesn't load the run. */ pair: v.optional(v.string()),
    /** Copied from the run when the result was added: its type ("website" for a run without one) and the model. Older rows have neither. */ subject: v.optional(v.string()), model: v.optional(v.string()),
    /** The kind of account a rate was fetched from. The next one from there takes its place. Missing when someone typed it. */ source: v.optional(provider),
    /** For a rate: the simulated people's own share, in percent, when the run had its counts. */ sim: v.optional(v.number()),
    /** For a winner: what every side had when it was added, once all were over, so the score doesn't open the tests. Older rows go by their runs. */
    sides: v.optional(v.array(v.object({ side: v.number(), subject: v.optional(v.string()), score: v.optional(v.number()), signals: v.optional(signals) }))),
    /** Its test was deleted. It stops counting at once, and is erased with the test. */ gone: v.optional(v.boolean()),
  }).index("by_run", ["run"]).index("by_team_measure", ["team", "measure"]).index("by_team_subject", ["team", "subject", "measure"]).index("by_subject", ["subject", "measure"]).index("by_pair", ["pair"]),

  // "Was this useful?" on a finding: one vote per person and finding. Only the area and the counts ever reach a prompt.
  findingVotes: defineTable({
    team: v.id("teams"), run: v.id("runs"), /** "F1" for a finding, "U1" for one to check with people. */ finding: v.string(), /** The finding's area, read from the report. */ area: v.string(),
    useful: v.boolean(), by: v.id("users"), at: v.number(),
  }).index("by_run", ["run", "by", "finding"]).index("by_team", ["team", "at"]),

  /** Groups of visitors written for an audience, and changes to the built-in fifty. */
  visitorSets: defineTable({
    team: v.id("teams"), setId: v.string(), name: v.string(), /** Who they are, in at most 200 characters. */ about: v.optional(v.string()), people: v.string(), count: v.number(), updatedAt: v.number(), deletedAt: v.optional(v.number()),
    /** A built-in group the team removed from its lists. */ hidden: v.optional(v.boolean()),
    /** One line on the customer notes its people were written from. Never the notes themselves. */ basedOn: v.optional(v.string()),
    /** The team's real traffic its people were matched to: shares by country and device, as JSON that fits `fitsTraffic`. */ traffic: v.optional(v.string()),
  }).index("by_team", ["team", "updatedAt"]).index("by_team_live", ["team", "deletedAt", "updatedAt"]).index("by_team_set", ["team", "setId"]),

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
    /** When the website's host last called and a test was put down to start two minutes later. Gone once that start was tried. */
    soon: v.optional(v.number()),
    lastAt: v.optional(v.number()), problem: v.optional(v.string()), createdAt: v.number(),
    /** Runs every audience at once: each one's setup (JSON text) and visitor count. Without it, `setup` is the one test. */
    audiences: v.optional(v.array(v.object({ set: v.string(), name: v.string(), setup: v.string(), visitors: v.number(), limit: v.number() }))),
    /** A competitor’s site looked at once a month: its name, what the last test found new, and whether the site refuses automated visits. */
    watch: v.optional(v.object({ name: v.string(), note: v.optional(v.string()), noteAt: v.optional(v.number()), refused: v.optional(v.boolean()),
      /** When this month's turn last ended without a test, and how often robots.txt couldn't be read in it. */ looked: v.optional(v.number()), tries: v.optional(v.number()), /** How many days it has waited for climbOS to start tests again. */ waits: v.optional(v.number()) })),
  }).index("by_team", ["team"]).index("by_next", ["on", "nextAt"]).index("by_hook", ["hook"]).index("by_folder", ["folder"]),

  /** What someone asked a visitor after the test, and the answer. */
  questions: defineTable({ run: v.id("runs"), visit: v.string(), question: v.string(), answer: v.string(), by: v.optional(v.id("users")), at: v.number(), /** Asked of the whole group at once: the same for every answer. */ batch: v.optional(v.string()) }).index("by_run", ["run", "visit"]),
  /** A question to the whole group, held before Claude is asked so a report never takes more than its rounds. Kept once its answers are. */
  askRounds: defineTable({ run: v.id("runs"), batch: v.string(), kept: v.boolean(), by: v.optional(v.id("users")), at: v.number() }).index("by_run", ["run", "batch"]),
  /** Texts written once for a report and kept, such as a translation. */
  texts: defineTable({ run: v.id("runs"), key: v.string(), body: v.string(), at: v.number() }).index("by_run", ["run", "key"]),

  /** Where a team's findings go. The secret is sealed and never leaves the backend. */
  trackers: defineTable({ team: v.id("teams"), kind: trackerKind, label: v.string(), place: v.string(), sealed: v.string(), by: v.id("users"), createdAt: v.number() }).index("by_team", ["team"]),
  fixes: defineTable({ run: v.id("runs"), finding: v.string(), tracker: v.id("trackers"), kind: trackerKind, /** Empty until the tracker has answered. */ name: v.string(), url: v.string(), by: v.optional(v.id("users")), at: v.number() })
    .index("by_run", ["run", "finding"]),

  /** Reviews by the marketing critics, and with `panel` those by the Design council (council.ts), which the critics' functions never show. A row for lists; what was asked and answered is in `reviewParts`, the screens of a page in `reviewShots`: S1 and so on are the owner's, R1 to R3 the rivals', and U1 to U4 pictures as they were sent, before the critics' own were drawn. */
  reviews: defineTable({
    team: v.id("teams"), uuid: v.string(), title: v.string(), kind: v.union(...reviewKind.members, ...councilKind.members), /** Missing for one by the critics. */ panel: v.optional(v.literal("council")), /** The project it belongs to, if any. */ host: v.optional(v.string()), seats: v.array(v.string()),
    status: v.union(v.literal("new"), v.literal("working"), v.literal("done"), v.literal("stopped")), /** Who runs it now, and until when nobody else may. */ hold: v.optional(v.object({ id: v.string(), until: v.number() })), error: v.optional(v.string()),
    answered: v.number(), /** What to do first, for the list. */ first: v.optional(v.string()), /** Nobody when an API key made it. */ by: v.optional(v.id("users")), createdAt: v.number(), doneAt: v.optional(v.number()), /** Its link, while it is shared, and since when. */ share: v.optional(v.string()), sharedAt: v.optional(v.number()), access: v.optional(linkAccess),
    /** The chat app that does it now or did it last, and its job (chatHeld.ts), as with works. */ chat: v.optional(v.string()), job: v.optional(v.string()), /** Everybody whose AI had a part in it, "climbOS" for its own Claude, once a chat app is one of them. */ made: v.optional(v.array(v.string())),
    /** Parts that come after the advice and aren't there yet. The review is done without them, and only these are asked for once more. */ left: v.optional(v.array(v.string())),
    /** How many changes it asks for and how many are settled. Missing in reviews from before marks, until the first one. */ points: v.optional(v.object({ of: v.number(), done: v.number(), later: v.number(), no: v.number() })),
    /** Critics of the team's own who sit, as they are called in this review. The rest of them stands with what was asked. */ own: v.optional(v.array(v.object({ id: v.string(), name: v.string(), title: v.string(), color: v.number() }))),
    /** Of the council alone: its verdict, for the list; whether it ends with those who answered; and when somebody last set it going. */ verdict: v.optional(v.string()), without: v.optional(v.boolean()), /** Members who didn't answer in time and aren't waited for in this try. */ away: v.optional(v.array(v.string())), began: v.optional(v.number()),
  }).index("by_uuid", ["uuid"]).index("by_team", ["team", "createdAt"]).index("by_panel", ["team", "panel", "createdAt"]).index("by_panel_site", ["team", "panel", "host", "createdAt"]).index("by_site", ["team", "host", "createdAt"]).index("by_share", ["share"]).index("by_site_done", ["team", "panel", "host", "doneAt"]).index("by_site_by", ["team", "host", "by"]).index("by_panel_by", ["team", "panel", "host", "by"]).index("by_team_share", ["team", "share"]),
  /** "ask", "material", "take:<critic>", "advice", "before" (what it knows of the review it follows), "compared", "reply:<which disagreement>:<critic>", "marks", "questions" and "useful" (who found which point useful), each as JSON. The council has "clash", "reply:<member>", "owners" and, while a flow is walked, "walk:<device>" besides. */
  reviewParts: defineTable({ review: v.id("reviews"), key: v.string(), body: v.string() }).index("by_review", ["review", "key"]),
  reviewShots: defineTable({ review: v.id("reviews"), name: v.string(), file: v.id("_storage"), /** What stands on it and was measured there, as JSON. Only the council's, and only whoever asks the members reads it. */ things: v.optional(v.string()) }).index("by_review", ["review"]).index("by_name", ["review", "name"]).index("by_file", ["file"]),

  /** Critics that a team made. A review takes a copy, so changing or deleting one changes no review. */
  ownCritics: defineTable({ team: v.id("teams"), key: v.string(), name: v.string(), title: v.string(), lens: v.string(), asks: v.array(v.string()), holds: v.string(), color: v.number(), by: v.optional(v.id("users")), createdAt: v.number(), updatedAt: v.number() }).index("by_team", ["team", "key"]),
  /** How often each critic's points were settled and found useful, over all teams: numbers and nothing else, for climbOS's owner. The critics that teams made are one row, "own". */
  criticCounts: defineTable({ critic: v.string(), /** Changes they asked for. */ given: v.number(), done: v.number(), later: v.number(), no: v.number(), up: v.number(), down: v.number() }).index("by_critic", ["critic"]),

  /** What the desk tools made. A row for lists; what was asked, read, answered and chosen is in `workParts`. */
  works: defineTable({
    team: v.id("teams"), uuid: v.string(), tool: workTool, title: v.string(), /** The project it belongs to, if any. */ host: v.optional(v.string()),
    status: v.union(v.literal("new"), v.literal("working"), v.literal("done"), v.literal("stopped")), /** Who runs it now, and until when nobody else may. */ hold: v.optional(v.object({ id: v.string(), until: v.number() })), error: v.optional(v.string()),
    /** The chat app that does it, or did, on the plan of whoever asked. */ chat: v.optional(v.string()), /** Its job (chatHeld.ts), which has the hold until it ends. */ job: v.optional(v.string()),
    /** What it says first, for the list. */ first: v.optional(v.string()), /** Nobody when an API key made it. */ by: v.optional(v.id("users")), createdAt: v.number(), doneAt: v.optional(v.number()), /** Its link, while it is shared, and since when. */ share: v.optional(v.string()), sharedAt: v.optional(v.number()), access: v.optional(linkAccess),
  }).index("by_uuid", ["uuid"]).index("by_team", ["team", "createdAt"]).index("by_tool", ["team", "tool", "createdAt"]).index("by_site", ["team", "host", "createdAt"]).index("by_share", ["share"])
    .index("by_site_tool", ["team", "host", "tool", "createdAt"]).index("by_site_by", ["team", "host", "tool", "by"]).index("by_team_share", ["team", "share"]),
  /** "ask", "material", "body" and "choices", each as JSON. */
  workParts: defineTable({ work: v.id("works"), key: v.string(), body: v.string() }).index("by_work", ["work", "key"]),

  /** A team's own words in an email to people outside climbOS. An empty field means the usual words. */
  wordings: defineTable({ team: v.id("teams"), kind: v.union(v.literal("report"), v.literal("start"), v.literal("ready"), v.literal("hear")), subject: v.string(), heading: v.string(), message: v.string(), button: v.string(), updatedAt: v.number() }).index("by_team_kind", ["team", "kind"]),

  /** The business brief of a project, its parts as JSON (`Brief` in the engine). `hold` is whoever drafts it from the website now. */
  briefs: defineTable({ team: v.id("teams"), host: v.string(), body: v.string(), by: v.optional(v.id("users")), updatedAt: v.number(), draftedAt: v.optional(v.number()), error: v.optional(v.string()), hold: v.optional(v.object({ id: v.string(), until: v.number() })), /** The chat app that drafts or drafted it, and its job, as with works. */ chat: v.optional(v.string()), job: v.optional(v.string()) }).index("by_team_host", ["team", "host"]),

  shares: defineTable({ team: v.id("teams"), run: v.id("runs"), token: v.string(), by: v.optional(v.id("users")), createdAt: v.number(), /** A link to the combined report of a study; `run` is its first test. */ study: v.optional(v.string()),
    /** The report parts the link shows (see REPORT_PARTS in the engine). All of them when missing. */ parts: v.optional(v.array(v.string())), /** Of a battle: competitors are called “Competitor A” on the page, and no picture of them is shown. */ hidesNames: v.optional(v.boolean()), access: v.optional(linkAccess) })
    .index("by_token", ["token"]).index("by_run", ["run"]).index("by_study", ["study"]).index("by_team", ["team", "createdAt"]),

  /** A client's page: every shared report in one folder, behind one revocable link. Branded like the reports. */
  portals: defineTable({ team: v.id("teams"), folder: v.id("folders"), token: v.string(), by: v.id("users"), createdAt: v.number(), access: v.optional(linkAccess) })
    .index("by_token", ["token"]).index("by_folder", ["folder"]).index("by_team", ["team"]),

  /** PDFs made for people who opened a shared link, kept for a day (links.ts). `hash` stands for all that is in one. */
  linkFiles: defineTable({ team: v.id("teams"), link: v.string(), hash: v.string(), file: v.id("_storage"), until: v.number() }).index("by_link", ["link", "hash"]).index("by_until", ["until"]).index("by_file", ["file"]),

  /** A smart search someone kept. When new reports finish, the free candidate search runs again and new matches ring the bell. */
  savedSearches: defineTable({
    team: v.id("teams"), user: v.id("users"), query: v.string(), /** The filters Claude made of it, as JSON. They're reused, so keeping it costs nothing. */ plan: v.string(),
    /** The items already known, by link, so only new ones are told. */ known: v.array(v.string()), email: v.boolean(), lastAt: v.optional(v.number()), news: v.optional(v.number()), createdAt: v.number(),
  }).index("by_team", ["team"]).index("by_user", ["user", "team"]),

  /** Slack or Teams channels a team tells about grade drops and mentions. The incoming webhook address is sealed. */
  channels: defineTable({
    team: v.id("teams"), kind: v.union(v.literal("slack"), v.literal("teams")), label: v.string(), sealed: v.string(), tail: v.string(),
    events: v.array(v.union(v.literal("grade.dropped"), v.literal("mention"))), /** Points the grade must fall. */ drop: v.number(),
    by: v.id("users"), createdAt: v.number(), last: v.optional(v.object({ ok: v.boolean(), answer: v.string(), at: v.number() })),
  }).index("by_team", ["team"]),

  apiKeys: defineTable({
    team: v.id("teams"), name: v.string(), hash: v.string(), tail: v.string(), scopes: v.array(scope),
    by: v.id("users"), createdAt: v.number(), usedAt: v.optional(v.number()),
  }).index("by_hash", ["hash"]).index("by_team", ["team"]),

  /** A connection that hands in audit requests, such as another website. It has a key that can do nothing else, or it was made by an app with Connect and Allow (`app`) and has no key. */
  intakes: defineTable({
    team: v.id("teams"), key: v.optional(v.id("apiKeys")), name: v.string(), by: v.id("users"), ...intakeRules,
    /** The app that made it, so that the same app gets it back when it connects again. */ app: v.optional(v.object({ client: v.string(), name: v.string(), redirect: v.string() })), /** When that app last used it. A key keeps its own. */ usedAt: v.optional(v.number()),
    /** The month whose limit was nearly reached, or reached, and reported. */ nearly: v.optional(v.string()), full: v.optional(v.string()), createdAt: v.number(),
  }).index("by_key", ["key"]).index("by_team", ["team"]),
  /** One audit someone asked for. Who they are is forgotten after 90 days (`forgottenAt`). */
  asks: defineTable({
    team: v.id("teams"), intake: v.id("intakes"), ref: v.string(), state: v.union(v.literal("confirm_email"), v.literal("waiting_for_approval"), v.literal("checking"), v.literal("testing"), v.literal("ready"), v.literal("refused"), v.literal("failed")),
    email: v.optional(v.string()), name: v.optional(v.string()), company: v.optional(v.string()), phone: v.optional(v.string()),
    type: v.string(), /** What it is about, in a few words: a website's address or a title. */ about: v.string(), /** The website, for the limit of each site. */ site: v.optional(v.string()),
    /** What to start, in one from before 2026-12-30. Since then it is in `askInputs`: read it through `inputOf` in intake.ts. */ input: v.optional(v.string()), /** The most its test may spend. */ most: v.number(),
    /** Why it waits or didn't work, for the team. */ problem: v.optional(v.string()), /** The caller's own key, so a second press is the same request. */ once: v.optional(v.string()),
    /** Hashes of the link that confirms the address, and of the pass its test is started and read with, which ends at `passUntil`. */ secret: v.optional(v.string()), pass: v.optional(v.string()), passUntil: v.optional(v.number()),
    /** The language the report was asked for in, when it isn't English. `own` is what is told of it in that language, as JSON, and `translated` that the finished report is in it. */ language: v.optional(v.string()), own: v.optional(v.string()), translated: v.optional(v.boolean()),
    /** How many files came with it. */ files: v.optional(v.number()),
    run: v.optional(v.id("runs")), /** Such as 2026-12. */ month: v.string(), /** Micro-dollars: set aside until its test ends, then what it cost. */ cost: v.number(),
    /** JSON: what the technical checks found, and the report in short. */ checks: v.optional(v.string()), result: v.optional(v.string()), share: v.optional(v.string()),
    createdAt: v.number(), updatedAt: v.number(), forgottenAt: v.optional(v.number()),
  }).index("by_ref", ["ref"]).index("by_team", ["team"]).index("by_month", ["intake", "month"]).index("by_email", ["intake", "email"]).index("by_site", ["intake", "site"]).index("by_once", ["intake", "once"])
    .index("by_secret", ["secret"]).index("by_pass", ["pass"]).index("by_run", ["run"]).index("by_forgotten", ["forgottenAt"]),
  /** What a request starts, as the web server reads it: up to 0.4 MB, so lists and limits never open it. It goes when the test has it. */
  askInputs: defineTable({ team: v.id("teams"), ask: v.id("asks"), input: v.string() }).index("by_ask", ["ask"]).index("by_team", ["team"]),
  /** What a connection's requests of one month cost, and how many there are. A month without a row is added up from its requests. */
  askMonths: defineTable({ team: v.id("teams"), intake: v.id("intakes"), month: v.string(), sum: v.number(), count: v.number() }).index("by_month", ["intake", "month"]).index("by_team", ["team"]),

  /**
   * One file for an audit request, from its address to its test (askFiles.ts). It belongs to the connection that asked for the address, and `key` is the hash of what stands in that. `until` is when it goes:
   * an hour for an address nothing was sent to, a day for a file no request names, 30 days for one whose request waits. Once the test has it, it is that test's file and this row is gone.
   */
  askFiles: defineTable({
    team: v.id("teams"), intake: v.id("intakes"), ref: v.string(), key: v.string(), name: v.string(), mime: v.string(), size: v.number(), /** How often something was sent to the address. */ tries: v.number(),
    until: v.number(), asset: v.optional(v.id("assets")), ask: v.optional(v.id("asks")),
  }).index("by_ref", ["ref"]).index("by_key", ["key"]).index("by_until", ["until"]).index("by_ask", ["ask"]).index("by_team", ["team"]).index("by_team_ask", ["team", "ask"]),

  /** Sign-in for the remote MCP server: apps that registered, codes and tokens. */
  oauthClients: defineTable({ client: v.string(), name: v.string(), redirects: v.array(v.string()), createdAt: v.number() }).index("by_client", ["client"]),
  oauthGrants: defineTable({
    kind: v.union(v.literal("code"), v.literal("access"), v.literal("refresh")),
    hash: v.string(), client: v.string(), user: v.id("users"), team: v.id("teams"), scopes: v.array(scope),
    redirect: v.optional(v.string()), challenge: v.optional(v.string()),
    /** Every token that came from one approval, so they can be revoked together. */
    family: v.string(),
    used: v.optional(v.boolean()),
    /** For audit requests: the one connection this access belongs to. Such a grant can do nothing else. */ intake: v.optional(v.id("intakes")),
    createdAt: v.number(), expiresAt: v.number(),
  }).index("by_hash", ["hash"]).index("by_family", ["family"]).index("by_intake", ["intake"]).index("by_user", ["user"]).index("by_team", ["team"]).index("by_expiry", ["expiresAt"]).index("by_live", ["team", "kind", "used", "expiresAt"]),

  webhooks: defineTable({ team: v.id("teams"), url: v.string(), /** Sealed for its team. One from before 2026-12-25 may still be as it was given (`whsec_…`). */ secret: v.string(), events: v.array(webhookEvent), by: v.optional(v.id("users")), /** Set by a connection for itself: it hears only of that connection’s requests. */ intake: v.optional(v.id("intakes")), createdAt: v.number() }).index("by_team", ["team"]).index("by_intake", ["intake"]),
  deliveries: defineTable({
    webhook: v.id("webhooks"), team: v.id("teams"), event: webhookEvent, body: v.string(), tries: v.number(),
    status: v.union(v.literal("waiting"), v.literal("sent"), v.literal("failed")), answer: v.optional(v.string()), at: v.number(),
    /** The audit request it is about, so it goes when that person is forgotten. */ ask: v.optional(v.id("asks")),
  }).index("by_webhook", ["webhook", "at"]).index("by_time", ["at"]).index("by_ask", ["ask"]),

  idempotency: defineTable({ team: v.id("teams"), key: v.string(), run: v.id("runs"), at: v.number() })
    .index("by_team_key", ["team", "key"]).index("by_time", ["at"]),

  /**
   * Conversations on a report, inside the team. Never on shared links. `spot` groups what one thread is about:
   * "report", "finding:<id>", "step:<visit>:<index>", "point:<critic> <number>" (one thread each), or "text" (a thread per highlight).
   * A thread is on a report or on a review by the marketing critics, and has the one it is on: `run` or `review`. So do its comments and the news of it.
   */
  threads: defineTable({
    team: v.id("teams"), run: v.optional(v.id("runs")), review: v.optional(v.id("reviews")), spot: v.string(), anchor: commentAnchor,
    /** A thread on the combined report of an audience test: the study's uuid. `run` is then its first test, and `spot` starts with "study:". */
    study: v.optional(v.string()),
    resolvedAt: v.optional(v.number()), resolvedBy: v.optional(v.id("users")), assignee: v.optional(v.id("users")), done: v.optional(v.boolean()),
    createdBy: v.id("users"), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_run", ["run", "updatedAt"]).index("by_spot", ["run", "spot"]).index("by_study", ["study", "updatedAt"]).index("by_study_spot", ["study", "spot"]).index("by_review", ["review", "spot"]),
  comments: defineTable({
    thread: v.id("threads"), team: v.id("teams"), run: v.optional(v.id("runs")), review: v.optional(v.id("reviews")), by: v.id("users"), body: v.string(), mentions: v.array(v.id("users")),
    createdAt: v.number(), editedAt: v.optional(v.number()), deletedAt: v.optional(v.number()),
  }).index("by_thread", ["thread", "createdAt"]).index("by_run", ["run", "createdAt"]).index("by_review", ["review", "createdAt"]),
  /** The bell: replies, mentions and assignments for one person in one team. */
  notifications: defineTable({
    user: v.id("users"), team: v.id("teams"), kind: v.union(v.literal("mention"), v.literal("reply"), v.literal("assigned"), /** A kept search found something new. */ v.literal("search"), v.literal("problem"), /** A design review is through, or a point of one was given to this person. */ v.literal("reviewed"), v.literal("point")),
    /** Missing for news about a kept search, a problem or a design review. A "problem" one names the problem's key instead, and a "point" one the point. */ thread: v.optional(v.id("threads")), problem: v.optional(v.string()), run: v.optional(v.id("runs")), review: v.optional(v.id("reviews")), by: v.id("users"), at: v.number(), readAt: v.optional(v.number()),
    search: v.optional(v.id("savedSearches")), /** How many new matches. */ count: v.optional(v.number()),
  }).index("by_user", ["user", "team", "at"]).index("by_unread", ["user", "team", "readAt"]).index("by_thread", ["thread"]).index("by_run", ["run"]).index("by_review", ["review"]),

  /**
   * AI work a chat app does on the person's own plan through the Mac app's local MCP server: writing visitors, questions,
   * search, matching and the assistant. climbOS never calls Claude for these; only an answer the chat app submits completes one.
   */
  chatJobs: defineTable({
    team: v.id("teams"), by: v.id("users"), uuid: v.string(),
    kind: v.union(v.literal("visitors"), v.literal("describe"), v.literal("ask"), v.literal("askAll"), v.literal("search"), v.literal("match"), v.literal("assistant"), v.literal("suggest"), v.literal("translate"), v.literal("rewrite"), v.literal("work"), v.literal("brief"), v.literal("review"), v.literal("asked")),
    /** What in climbOS waits for it, and what Spending calls that (chatHeld.ts). */
    holds: v.optional(heldBy), act: v.optional(v.union(v.literal("voice"), v.literal("copy"), v.literal("searchCheck"), v.literal("critics"))),
    /** For Spending and the waiting line, such as "Created 10 visitors". */
    label: v.string(),
    /** The chat app it was meant for, then the one that took it. */
    app: v.string(),
    status: v.union(v.literal("waiting"), v.literal("working"), v.literal("done"), v.literal("failed"), v.literal("cancelled")),
    /** What was asked for, the answers given so far (keyed by request), and the open question: JSON text. */
    input: v.string(), answers: v.string(), question: v.optional(v.string()),
    /** How many questions have been answered, and about how many there will be. */
    step: v.number(), steps: v.number(),
    result: v.optional(v.string()), error: v.optional(v.string()),
    /** A chat app took it and may answer until then; afterwards another may take it over. */
    claimedUntil: v.optional(v.number()),
    /** An answer is being worked through until then: another answer to the same question is turned away. */
    answering: v.optional(v.number()),
    createdAt: v.number(), updatedAt: v.number(),
    /** A visitors job holding customer notes: when they are deleted if no chat app has finished it. */
    notesUntil: v.optional(v.number()),
  }).index("by_uuid", ["uuid"]).index("by_team", ["team", "createdAt"]).index("by_by", ["by", "team", "status", "createdAt"]).index("by_notes", ["notesUntil"]),

  /** An account at Google or Meta that climbOS reads for a team. Its tokens never leave the cloud. */
  connections: defineTable({
    team: v.id("teams"), provider, /** Who connected it. */ user: v.id("users"),
    /** The provider's own id for the account: Google's `sub`, Meta's user id. */ subject: v.string(),
    /** Shown to the team: an email address or a name. */ label: v.string(),
    /** JSON { access, refresh?, expiresAt }, sealed, bound to `${team}:${provider}:${subject}`. */ sealed: v.string(),
    scopes: v.array(v.string()), connectedAt: v.number(), usedAt: v.optional(v.number()),
    /** When Meta's token stops working. */ endsAt: v.optional(v.number()),
    ended: v.optional(v.object({ at: v.number(), why: v.union(v.literal("removed"), v.literal("refused"), v.literal("expired")) })),
    last: v.optional(v.object({ ok: v.boolean(), code: v.string(), at: v.number() })),
  }).index("by_team", ["team", "provider"]).index("by_subject", ["provider", "subject"]).index("by_user", ["user"]).index("by_ended", ["ended.at"]).index("by_why", ["ended.why", "ended.at"]).index("by_ends", ["endsAt"]),
  /** Someone on their way to a provider's consent screen and back. Used once. */
  connectStarts: defineTable({ hash: v.string(), team: v.id("teams"), user: v.id("users"), provider, /** Sealed PKCE verifier, bound to the hash. */ verifier: v.string(), mac: v.optional(v.boolean()), posts: v.optional(v.boolean()), expiresAt: v.number() })
    .index("by_hash", ["hash"]).index("by_expiry", ["expiresAt"]),
  /** Which ad or email a test was filled from, so its real numbers can be fetched later. */
  origins: defineTable({ team: v.id("teams"), run: v.id("runs"), provider, connection: v.id("connections"), account: v.string(), via: v.optional(v.string()), item: v.string(), by: v.id("users"), at: v.number() }).index("by_run", ["run"]).index("by_connection", ["connection"]).index("by_team", ["team"]),

  /** Security changes: who did what. */
  audit: defineTable({ team: v.optional(v.id("teams")), user: v.optional(v.id("users")), what: v.string(), at: v.number() })
    .index("by_team", ["team", "at"]).index("by_time", ["at"]),
});
