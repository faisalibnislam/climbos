// Which ad or email a test was filled from, so its real numbers can be fetched later. Never on the test itself: no report, export or share reads it.
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { fail } from "./lib";
import { origin } from "./providers";

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const args = { token: v.string(), team: v.id("teams"), uuid: v.string() };

export const remember = internalMutation({ args: { ...args, origin }, returns: v.null(), handler: notBuilt });
export const of = internalQuery({ args, returns: v.union(v.null(), v.object({ ...origin.fields, usable: v.boolean() })), handler: notBuilt });
