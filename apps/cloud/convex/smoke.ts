// The staging smoke test's account. Run with `npx convex run smoke:prepare` against staging only.
// Production refuses: it needs CLIMBOS_ENV=staging and MAIL=off, which production never has.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import { note } from "./access";
import { post } from "./credits";
import { base32, bytes, fail, hashPassword, randomToken, seal, unseal } from "./lib";
import { DOLLAR } from "./money";
import { createTeam } from "./teams";

const EMAIL = "smoke@staging.invalid", TEAM = "Smoke test";

/** Stops here unless this deployment is staging with email switched off. */
function onlyStaging() {
  if (process.env.CLIMBOS_ENV !== "staging" || process.env.MAIL !== "off") fail("forbidden", "Only on staging.");
}

/**
 * Makes (or reuses) the smoke team and its owner, with a new password each time and the same authenticator.
 * An action because the password hashing takes a moment on purpose, as in `auth.choose`.
 */
export const prepare = internalAction({
  args: {},
  returns: v.object({ email: v.string(), password: v.string(), totp: v.string() }),
  handler: async (ctx): Promise<{ email: string; password: string; totp: string }> => {
    onlyStaging();
    const password = randomToken(24);
    const { totp } = await ctx.runMutation(internal.smoke.account, { password: await hashPassword(password) });
    return { email: EMAIL, password, totp };
  },
});

/** Writes the account. `password` is already hashed. */
export const account = internalMutation({
  args: { password: v.string() },
  returns: v.object({ totp: v.string() }),
  handler: async (ctx, args) => {
    onlyStaging();
    const old = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", EMAIL)).unique();
    const id = old?._id ?? (await ctx.db.insert("users", { email: EMAIL, name: "Smoke test", staff: false, recovery: [], createdAt: Date.now() }));
    // The authenticator is kept sealed as auth.confirmTotp keeps it; the same one every time.
    const totp = old?.totp ? await unseal(old.totp, id) : base32(bytes(20));
    const owned = await ctx.db.query("teams").withIndex("by_owner", (q) => q.eq("owner", id)).take(50);
    const team = owned.find((t) => t.name === TEAM && !t.deletedAt)?._id ?? (await createTeam(ctx, id, TEAM));
    await ctx.db.patch(id, { password: args.password, totp: await seal(totp, id), suspended: undefined, lastTeam: team });
    const balance = (await ctx.db.get(team))!.balance;
    if (balance < DOLLAR) await post(ctx, { team, ref: `grant:${randomToken(12)}`, kind: "grant", amount: 2 * DOLLAR - balance, note: "Smoke test credit" });
    await note(ctx, "Prepared the staging smoke test account", { team, user: id });
    return { totp };
  },
});
