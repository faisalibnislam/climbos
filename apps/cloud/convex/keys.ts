// API keys, and sign-in for apps that connect to the remote MCP server (OAuth 2.1 with PKCE).
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, member, membership, note, person, proved, atLeast } from "./access";
import { DAY, fail, HOUR, MINUTE, netOf, randomToken, same, sha256, text } from "./lib";
import { scope } from "./schema";
import { through } from "./doors";
import { revoke } from "./appAccess";
import { connectApp, mayConnect } from "./intake";

export const create = internalMutation({
  args: { token: v.string(), team: v.id("teams"), name: v.string(), scopes: v.array(scope) },
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    await through(ctx, team, "either");
    if (!args.scopes.length || args.scopes.includes("requests:write")) fail("invalid", "Choose at least one permission.");
    if ((await ctx.db.query("apiKeys").withIndex("by_team", (q) => q.eq("team", team._id)).take(50)).length >= 50) fail("invalid", "A team can have 50 keys. Delete one first.");
    const key = `cos_live_${randomToken()}`;
    const name = text(args.name, "The key’s name", 60);
    await ctx.db.insert("apiKeys", { team: team._id, name, hash: await sha256(key), tail: key.slice(-4), scopes: [...new Set(args.scopes)], by: user._id, createdAt: Date.now() });
    await note(ctx, `Made the API key “${name}”`, { team: team._id, user: user._id });
    return { key }; // shown once; only its hash is kept
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("apiKeys") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    const k = await ctx.db.get(args.id);
    if (k?.team !== team._id) return;
    await ctx.db.delete(k._id);
    await note(ctx, `Deleted the API key “${k.name}”`, { team: team._id, user: user._id });
  },
});
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    const keys = await ctx.db.query("apiKeys").withIndex("by_team", (q) => q.eq("team", team._id)).take(50);
    // Only those that still work: an app that renews its access every hour leaves many used ones behind.
    const grants = await ctx.db.query("oauthGrants").withIndex("by_live", (q) => q.eq("team", team._id).eq("kind", "refresh").eq("used", undefined).gt("expiresAt", Date.now())).order("desc").take(500);
    const apps = await Promise.all(grants.map(async (g) => ({
      family: g.family, at: g.createdAt, person: (await ctx.db.get(g.user))?.name ?? "",
      name: (await ctx.db.query("oauthClients").withIndex("by_client", (q) => q.eq("client", g.client)).unique())?.name ?? "An app",
    })));
    return { keys: keys.map((k) => ({ id: k._id, name: k.name, tail: k.tail, scopes: k.scopes, createdAt: k.createdAt, usedAt: k.usedAt ?? null })), apps };
  },
});

/** Counts an API call against the key's limit, and notes when the key was last used. */
export const touch = internalMutation({
  args: { token: v.string(), /** The door it came through. */ via: v.optional(v.union(v.literal("api"), v.literal("mcp"))) },
  handler: async (ctx, { token, via }) => {
    const hash = await sha256(token), k = await ctx.db.query("apiKeys").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    const app = k ? null : await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    // Before anything is written: made-up keys would otherwise each leave a row.
    if (!k && !app) fail("signed_out", "That key doesn’t work any more.");
    if (app?.kind === "access" && app.expiresAt <= Date.now()) fail("signed_out", "This connection has ended. Connect climbOS again.");
    await limit(ctx, `api:${hash}`, 120, MINUTE, "More than 120 requests in a minute. Slow down.");
    const team = via ? await ctx.db.get((k ?? app)!.team) : null;
    if (team && via) await through(ctx, team, via);
    if (k && Date.now() - (k.usedAt ?? 0) > HOUR) await ctx.db.patch(k._id, { usedAt: Date.now() });
    const intake = app?.kind === "access" && app.intake ? await ctx.db.get(app.intake) : null;
    if (intake && Date.now() - (intake.usedAt ?? 0) > HOUR) await ctx.db.patch(intake._id, { usedAt: Date.now() });
  },
});
/** What a key or connected app may do, so a program is only shown tools it can use. */
export const scopes = internalQuery({
  args: { token: v.string() }, returns: v.array(scope),
  handler: async (ctx, { token }) => {
    const hash = await sha256(token), k = (await ctx.db.query("apiKeys").withIndex("by_hash", (q) => q.eq("hash", hash)).unique()) ?? (await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique());
    return k?.scopes ?? [];
  },
});
/** Which team a key or connected app belongs to. */
export const whoami = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    if (!token.startsWith("cos_")) fail("signed_out", "Use an API key.");
    const { team } = await caller(ctx, token, null, "runs:read");
    return { team: team._id, name: team.name };
  },
});

// OAuth

const loopback = (u: URL) => u.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
function redirectOk(value: string) {
  try {
    const u = new URL(value);
    if (u.hash) return false;
    // A web address, a program on this computer, or an app's own scheme such as com.example.app:/callback.
    return u.protocol === "https:" || loopback(u) || /^[a-z][a-z0-9+-]*\.[a-z0-9.+-]+:$/.test(u.protocol);
  } catch { return false; }
}

export const register = internalMutation({
  args: { name: v.string(), redirects: v.array(v.string()), ip: v.string() },
  handler: async (ctx, args) => {
    await limit(ctx, `register:${netOf(args.ip)}`, 20, HOUR);
    if (!args.redirects.length || args.redirects.length > 10 || !args.redirects.every((r) => r.length < 500 && redirectOk(r))) fail("invalid_redirect_uri", "Use https or loopback redirect addresses.");
    const client = `cos_app_${randomToken(16)}`;
    await ctx.db.insert("oauthClients", { client, name: args.name.trim().slice(0, 60) || "An app", redirects: args.redirects, createdAt: Date.now() });
    return { client };
  },
});

async function app(ctx: QueryCtx | MutationCtx, client: string, redirect: string) {
  const c = await ctx.db.query("oauthClients").withIndex("by_client", (q) => q.eq("client", client)).unique();
  if (!c) fail("invalid_client", "That app isn’t known to climbOS.");
  const match = c.redirects.some((r) => {
    if (r === redirect) return true;
    // Programs on this computer listen on a port picked at the time.
    try { const a = new URL(r), b = new URL(redirect); return loopback(a) && loopback(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search; } catch { return false; }
  });
  if (!match) fail("invalid_redirect_uri", "That app asked to return to an address it didn’t register.");
  return c;
}
/** What the approval page shows. */
export const client = internalQuery({
  args: { token: v.string(), client: v.string(), redirect: v.string() },
  handler: async (ctx, args) => { await person(ctx, args.token); const c = await app(ctx, args.client, args.redirect); return { name: c.name }; },
});

export const approve = internalMutation({
  args: { token: v.string(), team: v.id("teams"), client: v.string(), redirect: v.string(), challenge: v.string(), scopes: v.array(scope) },
  handler: async (ctx, args) => {
    // Handing in audit requests spends the team's credits without anyone there, so it takes what making a key for it takes. It always stands alone.
    const asks = args.scopes.includes("requests:write");
    if (asks) await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, asks ? "admin" : "member");
    const c = await app(ctx, args.client, args.redirect);
    await through(ctx, team, asks ? "either" : "mcp");
    if (!/^[\w-]{43}$/.test(args.challenge) || !args.scopes.length) fail("invalid_request", "The app’s request is missing something.");
    if (asks) await mayConnect(ctx, team._id, c, args.redirect);
    const code = `cos_cd_${randomToken()}`, now = Date.now();
    await ctx.db.insert("oauthGrants", { kind: "code", hash: await sha256(code), client: args.client, user: user._id, team: team._id, scopes: asks ? ["requests:write"] : [...new Set(args.scopes)], redirect: args.redirect, challenge: args.challenge, family: randomToken(16), createdAt: now, expiresAt: now + MINUTE });
    // For audit requests nothing is connected until the app swaps the code: that makes the connection, and says so.
    if (!asks) await note(ctx, `Connected ${c.name}`, { team: team._id, user: user._id });
    return { code };
  },
});

/** An app gives its access back (RFC 7009). Either of its tokens ends the whole connection. Nobody is told whether a token was real. */
export const giveBack = internalMutation({
  args: { secret: v.string(), client: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const hash = await sha256(args.secret), g = await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    if (g && g.kind !== "code" && (args.client === undefined || g.client === args.client)) await revoke(ctx, g.family);
    return null;
  },
});
export const revokeRest = internalMutation({ args: { family: v.string() }, handler: async (ctx, { family }) => { await revoke(ctx, family); } });
export async function tokensFor(ctx: MutationCtx, g: Doc<"oauthGrants">) {
  const now = Date.now(), access = `cos_at_${randomToken()}`, refresh = `cos_rt_${randomToken()}`;
  const common = { client: g.client, user: g.user, team: g.team, scopes: g.scopes, family: g.family, createdAt: now, ...(g.intake ? { intake: g.intake } : {}) };
  await ctx.db.insert("oauthGrants", { ...common, kind: "access", hash: await sha256(access), expiresAt: now + HOUR });
  await ctx.db.insert("oauthGrants", { ...common, kind: "refresh", hash: await sha256(refresh), expiresAt: now + 60 * DAY });
  return { ok: true as const, access, refresh, expiresIn: 3600, scopes: g.scopes };
}

/** Swaps a code or a refresh token for new tokens. One used twice ends the whole connection. */
export const exchange = internalMutation({
  args: { kind: v.union(v.literal("code"), v.literal("refresh")), secret: v.string(), client: v.string(), redirect: v.optional(v.string()), verifier: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const bad = { ok: false as const };
    const hash = await sha256(args.secret);
    const g = await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    if (!g || g.kind !== args.kind || g.client !== args.client) return bad;
    if (g.used) { await revoke(ctx, g.family); return bad; }
    if (g.expiresAt < Date.now()) return bad;
    if (g.kind === "code" && (g.redirect !== args.redirect || !same(await sha256(args.verifier ?? ""), g.challenge ?? "-"))) { await ctx.db.delete(g._id); return bad; }
    const user = await ctx.db.get(g.user), m = await membership(ctx, g.user, g.team), asks = g.scopes.includes("requests:write");
    if (!user || user.suspended || !m || (asks && !atLeast(m.role, "admin"))) { await revoke(ctx, g.family); return bad; }
    // Only now is there a connection, or the app's old one is given to this access. A code nobody swapped leaves nothing behind.
    const intake = !asks ? undefined : g.kind === "code" ? ((await connectApp(ctx, g)) ?? undefined) : g.intake && (await ctx.db.get(g.intake))?._id;
    if (asks && !intake) { await revoke(ctx, g.family); return bad; }
    // Kept for a few days, so that a stolen one that is used again still ends the connection.
    await ctx.db.patch(g._id, { used: true, expiresAt: Math.min(g.expiresAt, Date.now() + 3 * DAY), ...(intake ? { intake } : {}) });
    return await tokensFor(ctx, { ...g, intake });
  },
});
export const disconnect = internalMutation({
  args: { token: v.string(), team: v.id("teams"), family: v.string() },
  handler: async (ctx, args) => {
    const { team, role, user } = await member(ctx, args.token, args.team);
    const g = await ctx.db.query("oauthGrants").withIndex("by_family", (q) => q.eq("family", args.family)).first();
    if (g?.team !== team._id || (!atLeast(role, "admin") && g.user !== user._id)) return;
    const intake = g.intake && (await ctx.db.get(g.intake));
    await revoke(ctx, args.family);
    if (intake) await note(ctx, `Disconnected “${intake.name}” from audit requests`, { team: team._id, user: user._id });
  },
});

