// Forms from Livoform and meetings from Meetrao.
import { defineTable } from "convex/server";
import { v } from "convex/values";

/** A question and what it fills in: a field of a person, "fullName", "consent" or "none". `yes` are the answers that mean they agree. */
export const match = v.object({ question: v.string(), to: v.string(), yes: v.optional(v.array(v.string())) });
export const meetingEvent = v.object({ kind: v.union(v.literal("meeting.booked"), v.literal("meeting.moved"), v.literal("meeting.cancelled")), title: v.string(), key: v.string(), at: v.number(), from: v.optional(v.number()), earlier: v.boolean() });

export const formsTables = {
  /** A form someone chose. Others stay in Livoform. */
  forms: defineTable({
    team: v.id("teams"), /** Livoform's id. */ form: v.string(), title: v.string(), link: v.optional(v.string()), on: v.boolean(),
    /** Questions as JSON text, see partner/livoform.ts. */ questions: v.string(), matches: v.array(match), /** A person said the matches are right. Answers wait until then. */ matched: v.boolean(),
    /** Livoform's webhook for this form and its sealed secret. Without one we ask every few minutes. */ hook: v.optional(v.string()), secret: v.optional(v.string()),
    /** Answers from before this moment are left alone. */ from: v.number(), /** When it was chosen. */ since: v.number(), /** Everything sent in before this is here. */ seenTo: v.number(),
    last: v.optional(v.number()), problem: v.optional(v.string()), by: v.id("users"),
  }).index("by_team", ["team"]).index("by_form", ["team", "form"]),

  /** One filled-in form, kept before anything else is done with it. */
  answers: defineTable({
    team: v.id("teams"), form: v.id("forms"), /** Livoform's id. */ answer: v.string(), at: v.number(), /** An Answer from partner/livoform.ts, as JSON text. */ body: v.string(),
    /** nobody: there is no email address in it. gone: deleted in Livoform, so its text is gone here too. */
    state: v.union(v.literal("waiting"), v.literal("done"), v.literal("nobody"), v.literal("gone")),
    name: v.string(), email: v.string(), person: v.optional(v.string()), /** Names of what it filled in, and questions that didn't fit their field. */ filled: v.array(v.string()), skipped: v.array(v.string()),
    /** Goes up when the answer changes, so work on an older version is thrown away. */ version: v.number(),
    /** When to try next, while it waits. */ next: v.optional(v.number()), tries: v.number(), problem: v.optional(v.string()),
  }).index("by_answer", ["team", "answer"]).index("by_team", ["team", "at"]).index("by_form", ["form", "at"]).index("by_state", ["form", "state", "at"]).index("by_person", ["team", "person", "at"]).index("by_next", ["next"]).index("by_team_next", ["team", "next"]),

  meetings: defineTable({
    team: v.id("teams"), /** Meetrao's id. */ booking: v.string(), reference: v.string(), type: v.string(), minutes: v.number(), startsAt: v.number(), endsAt: v.number(),
    state: v.union(v.literal("booked"), v.literal("cancelled")), /** Only a person can say this: Meetrao doesn't know who came. */ outcome: v.optional(v.union(v.literal("held"), v.literal("missed"))),
    name: v.string(), email: v.string(), zone: v.string(), place: v.string(), url: v.optional(v.string()), rsvp: v.string(), /** JSON text. */ answers: v.string(), person: v.optional(v.string()), moves: v.number(),
    /** What still has to go into the history, once we know who the person is. */ todo: v.array(meetingEvent),
    /** How fresh this is. Older news is ignored. */ asOf: v.number(), createdAt: v.number(), next: v.optional(v.number()), tries: v.number(), problem: v.optional(v.string()),
  }).index("by_booking", ["team", "booking"]).index("by_start", ["team", "startsAt"]).index("by_person", ["team", "person", "startsAt"]).index("by_next", ["next"]).index("by_team_next", ["team", "next"]),
};
