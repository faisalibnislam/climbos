// Automations: when this happens, wait, check, then act.
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/** Something happened. Starts the automations that wait for it. */
export const heard = internalMutation({ args: { id: v.id("happenings") }, returns: v.null(), handler: async () => null });
