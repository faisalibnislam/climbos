// The Gmail, Google Ads and Meta accounts a team connected, for climbOS to read. A connection's tokens are sealed, are never sent
// out of the cloud, and are only used through `withToken`.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { limit, member } from "./access";
import { fail, HOUR, unseal } from "./lib";
import { HOME, keysOf, sentence, type Provider } from "./providers";
import { provider } from "./schema";

/** What `sealed` holds. */
export type Tokens = { access: string; refresh?: string; expiresAt: number };
/** What the tokens are bound to, so a row can't be opened as another team's or account's. */
export const boundTo = (r: { team: Id<"teams">; provider: Provider; subject: string }) => `${r.team}:${r.provider}:${r.subject}`;
/** The tokens in a row. When they can't be read the error says nothing of what was there. */
async function opens(row: Doc<"connections">): Promise<Tokens> {
  const kept = await unseal(row.sealed, boundTo(row)).then((x) => JSON.parse(x) as Tokens | null).catch(() => null);
  return typeof kept?.access === "string" ? kept : fail("not_found", "That connection isn’t available.");
}
/** A provider is there only when its keys are in the cloud's settings and staff have switched it on. */
export async function available(ctx: QueryCtx | MutationCtx, which: Provider): Promise<boolean> {
  return keysOf(HOME[which]) !== null && (await ctx.db.query("settings").first())?.connect?.[which] === true;
}

const opened = v.object({ access: v.string(), row: v.object({ id: v.id("connections"), subject: v.string(), scopes: v.array(v.string()) }) });
/** Only `withToken` calls this: it answers with a token, so it is never in table.ts. A session token that isn't a person's, such as an API key, is refused by `member`. */
export const use = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("connections"), provider },
  returns: opened,
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), row = await ctx.db.get(args.id);
    if (!(await available(ctx, args.provider)) || !row || row.team !== team._id || row.provider !== args.provider) fail("not_found", "That connection isn’t available.");
    // A mailbox is one person's, whatever anyone else's role.
    if (row.provider === "gmail" && row.user !== user._id) fail("forbidden", "Only the person who connected this mailbox can open it.");
    if (row.ended) fail("ended", sentence(row.provider, 401, ""));
    await limit(ctx, `use:${team._id}`, 600, HOUR);
    const { access } = await opens(row);
    await ctx.db.patch(row._id, { usedAt: Date.now() });
    return { access, row: { id: row._id, subject: row.subject, scopes: row.scopes } };
  },
});

/** For provider actions. Refuses before any request: not a member, switch off, connection of another team, ended, or a Gmail mailbox that isn't the caller's. */
export async function withToken(ctx: ActionCtx, a: { token: string; team: Id<"teams">; id: Id<"connections">; provider: Provider }): Promise<{ access: string; row: { id: Id<"connections">; subject: string; scopes: string[] } }> {
  return await ctx.runMutation(internal.connections.use, { token: a.token, team: a.team, id: a.id, provider: a.provider });
}

const notBuilt = async <T>(): Promise<T> => fail("not_built", "This isn’t built yet.");
const who = { token: v.string(), team: v.id("teams") }, ended = v.object({ at: v.number(), why: v.union(v.literal("removed"), v.literal("refused"), v.literal("expired")) });

/** Which providers a person in the team may use, and whether they may connect one. */
export const on = internalQuery({ args: who, returns: v.object({ gmail: v.boolean(), googleAds: v.boolean(), meta: v.boolean(), fake: v.boolean(), canConnect: v.boolean() }), handler: notBuilt });
export const begin = internalMutation({ args: { ...who, provider, mac: v.optional(v.boolean()), posts: v.optional(v.boolean()) }, returns: v.object({ url: v.string() }), handler: notBuilt });
export const finish = internalAction({ args: { token: v.string(), state: v.string(), code: v.string() }, returns: v.object({ provider, label: v.string() }), handler: notBuilt });
export const list = internalQuery({
  args: who,
  returns: v.array(v.object({
    id: v.id("connections"), provider, label: v.string(), by: v.string(), mine: v.boolean(), connectedAt: v.number(), usedAt: v.optional(v.number()), endsAt: v.optional(v.number()), ended: v.optional(ended),
    canRemove: v.boolean(), /** The team's other connections that end with this one. */ shares: v.array(provider),
  })),
  handler: notBuilt,
});
export const remove = internalMutation({ args: { ...who, id: v.id("connections") }, returns: v.object({ also: v.array(provider) }), handler: notBuilt });
const each = <T extends ReturnType<typeof v.boolean> | ReturnType<typeof v.number>>(x: T) => v.object({ gmail: x, googleAds: x, meta: x });
export const switches = internalQuery({
  args: { token: v.string() },
  returns: v.object({
    keys: v.object({ google: v.boolean(), meta: v.boolean() }), on: each(v.boolean()), redirect: v.object({ google: v.string(), meta: v.string() }), fake: v.boolean(), live: each(v.number()),
    errors: v.array(v.object({ provider, code: v.string(), at: v.number() })),
  }),
  handler: notBuilt,
});
export const setSwitch = internalMutation({ args: { token: v.string(), provider, on: v.boolean() }, returns: v.null(), handler: notBuilt });
