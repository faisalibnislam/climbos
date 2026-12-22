// One person's mailbox: their drafts and sent emails, newsletters they received, and how many people answered an email. Reads only.
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { fail } from "./lib";
import { taken } from "./providers";

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, box = v.union(v.literal("drafts"), v.literal("sent"), v.literal("received"));

export const list = internalAction({
  args: { ...at, box, typed: v.optional(v.string()), page: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), subject: v.string(), from: v.string(), at: v.number() })), next: v.optional(v.string()) }),
  handler: notBuilt,
});
export const take = internalAction({ args: { ...at, box, messages: v.array(v.string()) }, returns: taken, handler: notBuilt });
export const replies = internalAction({
  args: { ...at, subject: v.string(), days: v.number(), page: v.optional(v.string()) },
  returns: v.object({ sent: v.number(), replied: v.number(), bounced: v.number(), next: v.optional(v.string()) }),
  handler: notBuilt,
});
