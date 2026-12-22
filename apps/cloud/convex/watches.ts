// Competitor watches: a schedule that tests a competitor's site once a month and notes what is new. Task 12 of phase 6 writes the bodies.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { fail } from "./lib";
import { every, runKind, runStatus } from "./schema";

const NOT_YET = "Not built yet.";
const or = <T extends Parameters<typeof v.union>[0]>(of: T) => v.union(of, v.null());

/** The arguments of `schedules.create` that a watch has, with a name. It runs once a month, never signed in, for one group. The web server has checked `setup`. */
export const create = internalMutation({
  args: {
    token: v.string(), team: v.id("teams"), name: v.string(), url: v.string(), host: v.string(), setup: v.string(), visitors: v.number(), kind: runKind,
    /** Anything but "month" is refused. */ every,
    /** For each month's test. It has no default: without one the watch is refused. */ limit: v.optional(v.number()),
    /** The first start. The browser works it out, so the hour is the person's own. */ firstAt: v.number(),
    drop: v.number(), folder: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (): Promise<string> => fail("invalid", NOT_YET),
});

/** The team's watches. */
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.array(v.object({
    id: v.string(), name: v.string(), host: v.string(), url: v.string(), on: v.boolean(), nextAt: v.number(), limit: v.number(), visitors: v.number(),
    note: or(v.string()), noteAt: or(v.number()), /** The site refuses automated visits, so the watch ended. */ refused: v.boolean(), problem: or(v.string()), /** Who set it up. */ by: v.string(),
    /** Its last three tests, the oldest first. */ grades: v.array(v.object({ uuid: v.string(), score: or(v.number()), date: v.number() })),
  })),
  handler: async (): Promise<never> => fail("invalid", NOT_YET),
});

/** One watch's tests, the newest first and 24 at most: those it started and those people added. */
export const tests = internalQuery({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  returns: v.array(v.object({
    uuid: v.string(), host: v.string(), date: v.number(), status: runStatus, subject: or(v.string()), title: or(v.string()), score: or(v.number()), headline: or(v.string()),
    visitors: v.number(), done: v.number(), /** The watch started it. */ scheduled: v.boolean(),
  })),
  handler: async (): Promise<never> => fail("invalid", NOT_YET),
});

/** After a watch's test: notes what is new. It runs while a report is being saved, so until it is written it does nothing rather than fail. */
export async function noteAfter(_ctx: MutationCtx, _run: Doc<"runs">): Promise<void> {}
