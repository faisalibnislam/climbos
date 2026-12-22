// A Google Ads account: its search ads, one ad's text, and how often it was shown and clicked. Reads only, and never what it cost.
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { fail } from "./lib";
import { fetched, taken } from "./providers";

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, inside = { ...at, account: v.string(), /** The manager account it is reached through. */ via: v.optional(v.string()) };

export const accounts = internalAction({ args: at, returns: v.array(v.object({ id: v.string(), name: v.string(), via: v.optional(v.string()) })), handler: notBuilt });
export const ads = internalAction({ args: inside, returns: v.array(v.object({ id: v.string(), campaign: v.string(), group: v.string(), headline: v.string(), paused: v.boolean() })), handler: notBuilt });
export const take = internalAction({ args: { ...inside, ad: v.string() }, returns: taken, handler: notBuilt });
export const results = internalAction({ args: { ...inside, ad: v.string(), days: v.union(v.literal(7), v.literal(14), v.literal(30), v.literal(90)) }, returns: fetched, handler: notBuilt });
