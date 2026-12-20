// The CRM: people, companies, deals, tasks, notes, import, merge and export.
import { defineTable } from "convex/server";
import { v } from "convex/values";
import { recordKind } from "./shared";

const twoKinds = v.union(v.literal("person"), v.literal("company"));
export const heardWhat = v.union(v.literal("created"), v.literal("updated"), v.literal("deleted"), v.literal("restored"), v.literal("destroyed"));
/** waiting: not looked at. fresh and known: what the check found. repeated and bad: not used. The rest is how it went. */
export const rowState = v.union(v.literal("waiting"), v.literal("fresh"), v.literal("known"), v.literal("repeated"), v.literal("bad"), v.literal("added"), v.literal("changed"), v.literal("same"), v.literal("skipped"), v.literal("undone"));
/** What to do with those already there. */
export const importMode = v.union(v.literal("fill"), v.literal("replace"), v.literal("skip"));
const counts = v.object({ fresh: v.number(), known: v.number(), repeated: v.number(), bad: v.number(), added: v.number(), changed: v.number(), same: v.number(), skipped: v.number(), failed: v.number(), undone: v.number(), /** Changed by someone since, so an undo left it. */ kept: v.number() });

export const crmTables = {
  /** What climbOS is about to write, so the CRM's own message about it isn't taken for someone else's change. Gone after some minutes. */
  crmWrites: defineTable({ team: v.id("teams"), record: v.string(), what: heardWhat, /** ["*"] is any field, any number of times. */ fields: v.array(v.string()), until: v.number(), /** The moment of the message it was matched with, so a repeated one matches too. */ taken: v.optional(v.number()) })
    .index("by_record", ["team", "record"]).index("by_until", ["until"]),
  /** Changes made in the CRM itself that still need their names looked up. */
  crmHeard: defineTable({ team: v.id("teams"), kind: recordKind, what: heardWhat, record: v.string(), changed: v.array(v.string()), at: v.number() }).index("by_team", ["team"]),

  /** One search for duplicates through the whole CRM. */
  crmLooks: defineTable({
    team: v.id("teams"), kind: twoKinds, by: v.id("users"), status: v.union(v.literal("reading"), v.literal("comparing"), v.literal("finished"), v.literal("stopped"), v.literal("failed")),
    done: v.number(), total: v.number(), groups: v.number(), cursor: v.optional(v.string()), /** Only the runner with this number may save. */ turn: v.number(), tries: v.number(), beat: v.number(), problem: v.optional(v.string()), startedAt: v.number(), finishedAt: v.optional(v.number()),
  }).index("by_team", ["team", "kind", "startedAt"]).index("by_status", ["status", "beat"]),
  crmKeys: defineTable({ team: v.id("teams"), look: v.id("crmLooks"), key: v.string(), record: v.string() }).index("by_key", ["look", "key"]).index("by_team", ["team"]),
  crmGroups: defineTable({ team: v.id("teams"), look: v.id("crmLooks"), records: v.array(v.string()), why: v.array(v.string()), state: v.union(v.literal("open"), v.literal("apart"), v.literal("merged")) }).index("by_look", ["look", "state"]).index("by_team", ["team"]),
  /** Which group a record is in. */
  crmIn: defineTable({ team: v.id("teams"), look: v.id("crmLooks"), record: v.string(), group: v.id("crmGroups") }).index("by_record", ["look", "record"]).index("by_team", ["team"]),
  /** Two records a person said aren't the same. The smaller id is `a`. */
  crmApart: defineTable({ team: v.id("teams"), a: v.string(), b: v.string(), by: v.id("users"), at: v.number() }).index("by_pair", ["team", "a", "b"]),

  imports: defineTable({
    team: v.id("teams"), kind: twoKinds, by: v.id("users"), name: v.string(), columns: v.array(v.string()), total: v.number(), loaded: v.number(),
    status: v.union(v.literal("loading"), v.literal("ready"), v.literal("working"), v.literal("paused"), v.literal("finished"), v.literal("undone")), doing: v.optional(v.union(v.literal("check"), v.literal("run"), v.literal("undo"))),
    /** The field of each column, or null to leave it out. */ matching: v.optional(v.array(v.union(v.string(), v.null()))), dayFirst: v.optional(v.boolean()), currency: v.optional(v.string()),
    mode: v.optional(importMode), /** How these people agreed to email, in the importer's words. */ agreed: v.optional(v.string()), /** Starts by itself after the check. */ auto: v.optional(v.boolean()),
    counts, /** The next row. */ at: v.number(), turn: v.number(), /** A piece is on its way. */ flying: v.boolean(), tries: v.number(), beat: v.number(), problem: v.optional(v.string()),
    createdAt: v.number(), finishedAt: v.optional(v.number()), /** The rows are erased, so it can't be undone any more. */ cleared: v.optional(v.boolean()),
  }).index("by_team", ["team", "createdAt"]).index("by_status", ["status", "beat"]),
  importRows: defineTable({
    team: v.id("teams"), import: v.id("imports"), n: v.number(), cells: v.array(v.string()), state: rowState, key: v.optional(v.string()), why: v.optional(v.string()),
    /** The record it became or was found in. Chosen before it's written, so a second try finds the first. */ record: v.optional(v.string()),
    /** The old and new values of what it changed, as JSON text. */ was: v.optional(v.string()), now: v.optional(v.string()),
  }).index("by_n", ["import", "n"]).index("by_state", ["import", "state", "n"]).index("by_key", ["import", "key", "n"]).index("by_record", ["team", "record"]),
  /** Companies an import made for its people. */
  importMade: defineTable({ team: v.id("teams"), import: v.id("imports"), record: v.string() }).index("by_import", ["import"]).index("by_team", ["team"]),
};
