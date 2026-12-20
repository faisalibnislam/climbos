// Which Claude model does which job. climbOS staff choose for everyone; a team they allow can choose for itself.
// Everyone else never sees a model or its price, only credit.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { caller, member, note, provedStaff, staff } from "./access";
import { fail } from "./lib";
import { MODELS } from "./money";
import { modelUse } from "./schema";
import { customKeyAllowed } from "./teams";

export type Use = { people: string; prepare: string; visitors: string; report: string };
const START: Use = { people: "claude-haiku-5-5", prepare: "claude-sonnet-5-5", visitors: "claude-opus-5-5", report: "claude-opus-5-5" };
const usual = async (ctx: QueryCtx | MutationCtx): Promise<Use> => (await ctx.db.query("settings").first())?.use ?? START;

/** What this team's tests use now, and whether the team may choose. */
export async function modelsOf(ctx: QueryCtx | MutationCtx, team: Doc<"teams">) {
  const allowed = await customKeyAllowed(ctx, team);
  return { models: allowed, ownModels: Boolean(allowed && team.use), use: (allowed && team.use) || (await usual(ctx)) };
}
const checked = (use: Use) => { for (const id of Object.values(use)) if (!MODELS[id]) fail("invalid", "Choose one of the listed models."); return use; };
const listed = (use: Use) => `creating visitors ${MODELS[use.people]!.title}, preparing ${MODELS[use.prepare]!.title}, visitors ${MODELS[use.visitors]!.title}, report ${MODELS[use.report]!.title}`;

/** For the estimates on the website. The web server turns it into credit and never sends it on. */
export const current = internalQuery({ args: {}, handler: async (ctx) => await usual(ctx) });

/** What a program's test starts with. */
export const ofTeam = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    return { team: team._id, defaults: team.defaults, ...(await modelsOf(ctx, team)) };
  },
});

export const get = internalQuery({ args: { token: v.string() }, handler: async (ctx, { token }) => { await staff(ctx, token); return await usual(ctx); } });
export const set = internalMutation({
  args: { token: v.string(), use: modelUse },
  handler: async (ctx, { token, use }) => {
    const me = await provedStaff(ctx, token), row = await ctx.db.query("settings").first(), next = { use: checked(use), by: me.user._id, updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("settings", next);
    await note(ctx, `climbOS staff (${me.user.email}) chose the models: ${listed(use)}`, { user: me.user._id });
  },
});

/** A team's own choice, or null to follow climbOS again. */
export const setForTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams"), use: v.union(modelUse, v.null()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    if (!(await customKeyAllowed(ctx, team))) fail("forbidden", "climbOS chooses the AI models for this team.");
    await ctx.db.patch(team._id, { use: args.use ? checked(args.use) : undefined, updatedAt: Date.now() });
    await note(ctx, args.use ? `Chose the models: ${listed(args.use)}` : "Went back to climbOS’s choice of models", { team: team._id, user: user._id });
  },
});
