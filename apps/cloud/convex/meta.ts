// Ad accounts at Meta: their ads, one ad's text and picture, and how often it was shown and clicked. And a Page's own posts. Reads only, and never what it cost.
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { fail } from "./lib";
import { fetched, taken } from "./providers";

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, named = v.array(v.object({ id: v.string(), name: v.string() }));

export const accounts = internalAction({ args: at, returns: named, handler: notBuilt });
export const ads = internalAction({
  args: { ...at, account: v.string(), after: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), name: v.string(), text: v.string(), paused: v.boolean(), video: v.boolean() })), next: v.optional(v.string()) }),
  handler: notBuilt,
});
export const take = internalAction({ args: { ...at, ad: v.string() }, returns: taken, handler: notBuilt });
export const results = internalAction({ args: { ...at, ad: v.string(), days: v.union(v.literal(7), v.literal(14), v.literal(30), v.literal(90)) }, returns: fetched, handler: notBuilt });
export const pages = internalAction({ args: at, returns: named, handler: notBuilt });
export const posts = internalAction({
  args: { ...at, page: v.string(), after: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), text: v.string(), at: v.number() })), next: v.optional(v.string()) }),
  handler: notBuilt,
});
export const takePost = internalAction({ args: { ...at, page: v.string(), post: v.string() }, returns: taken, handler: notBuilt });
