// Telling a person from a script before a code or a request goes out: Cloudflare Turnstile. Without its keys nothing is checked.
import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { fail } from "./lib";

/** The public key the page shows the check with, or null while it isn't set up. */
export const siteKey = () => (process.env.TURNSTILE_SECRET && process.env.TURNSTILE_SITE_KEY) || null;
export const check = internalAction({
  args: { /** What Cloudflare gave the visitor's browser. It works once. */ answer: v.union(v.string(), v.null()), ip: v.string() },
  returns: v.null(),
  handler: async (_ctx, args) => {
    if (!siteKey()) return null;
    if (!args.answer) fail("bot", "Finish the check that you’re a person, then try again.");
    const said = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: new URLSearchParams({ secret: process.env.TURNSTILE_SECRET!, response: args.answer.slice(0, 4000), remoteip: args.ip }), signal: AbortSignal.timeout(10_000) }).then((r) => r.json() as Promise<{ success?: boolean }>).catch(() => null);
    if (!said) fail("bot", "We couldn’t check that you’re a person. Try again in a minute.");
    if (said.success !== true) fail("bot", "The check that you’re a person ran out. Do it once more, then try again.");
    return null;
  },
});
