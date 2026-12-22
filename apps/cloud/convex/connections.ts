// The Gmail, Google Ads and Meta accounts a team connected, for climbOS to read. A connection's tokens are sealed, are never sent
// out of the cloud, and are only used through `withToken`. Disconnecting one stops it at once,
// tells the provider, then deletes it within the hour. One the provider ended loses its tokens within the hour of climbOS noticing and is listed for 30 days, so people see why.
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, note, person, provedStaff, staff } from "./access";
import { cut } from "./cut";
import { DAY, fail, fromB64, HOUR, MINUTE, randomToken, seal, sha256, unseal } from "./lib";
import { forgetOrigins } from "./origins";
import { ask, AT, codeOf, fakeOn, GRAPH, HOME, keysOf, META_POSTS, MOST_PER_PROVIDER, NEEDS, PROVIDERS, SCOPES, sentence, site, tokenRefused, type Asked, type Asker, type Provider } from "./providers";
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

type Row = Doc<"connections">;
const GONE = "That connection isn’t available.", ENDED = sentence("gmail", 401, "");
/** Two providers at one home are one grant: Google ends both when either is revoked. */
const sameHome = (which: Provider) => PROVIDERS.filter((p) => HOME[p] === HOME[which]);
/** Every connection of one account at Google or Meta, in any team. */
async function ofAccount(ctx: QueryCtx | MutationCtx, which: Provider, subject: string): Promise<Row[]> {
  const found = [];
  for (const p of sameHome(which)) found.push(...(await ctx.db.query("connections").withIndex("by_subject", (q) => q.eq("provider", p).eq("subject", subject)).take(100)));
  return found;
}
/** Whether a connection still works, as far as climbOS knows. */
export const alive = (r: Row) => !r.ended && (r.endsAt === undefined || r.endsAt > Date.now());
const inTeam = (ctx: QueryCtx | MutationCtx, team: Id<"teams">, which: Provider) => ctx.db.query("connections").withIndex("by_team", (q) => q.eq("team", team).eq("provider", which)).take(100);

// Using one.

/** A token to use now. `made` and `saw` tell a late answer whether the row was connected again or renewed meanwhile. */
const held = v.object({ access: v.string(), made: v.number(), saw: v.number() });
type Held = Infer<typeof held>;
const opened = v.object({ held, row: v.object({ id: v.id("connections"), subject: v.string(), scopes: v.array(v.string()) }), /** The refresh token, when the other is about to end. */ renew: v.optional(v.string()) });
/** Only `withToken` calls this: it answers with a token, so it is never in table.ts. A session token that isn't a person's, such as an API key, is refused by `member`. Null when the connection has just run out. */
export const use = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("connections"), provider },
  returns: v.union(opened, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof opened> | null> => {
    const { team, user } = await member(ctx, args.token, args.team), row = await ctx.db.get(args.id);
    if (!(await available(ctx, args.provider)) || !row || row.team !== team._id || row.provider !== args.provider) fail("not_found", GONE);
    // A mailbox is one person's, whatever anyone else's role.
    if (row.provider === "gmail" && row.user !== user._id) fail("forbidden", "Only the person who connected this mailbox can open it.");
    if (row.ended) fail("ended", ENDED);
    const now = Date.now();
    if (row.endsAt !== undefined && row.endsAt <= now) { await expire(ctx, row); return null; }
    await limit(ctx, `use:${team._id}`, 600, HOUR);
    const { access, refresh, expiresAt } = await opens(row);
    await ctx.db.patch(row._id, { usedAt: now });
    const out = { held: { access, made: row.connectedAt, saw: expiresAt }, row: { id: row._id, subject: row.subject, scopes: row.scopes } };
    return HOME[row.provider] === "google" && expiresAt <= now + MINUTE ? { ...out, renew: refresh ?? "" } : out;
  },
});
const expire = (ctx: MutationCtx, row: Row) => ctx.db.patch(row._id, { ended: { at: Date.now(), why: "expired" }, last: { ok: false, code: "expired", at: Date.now() } });

/** Keeps a renewed token and answers with the one to use. The one that lasts longer wins, so an answer that comes late never replaces a newer token. Null when the connection has ended. */
export const save = internalMutation({
  args: { id: v.id("connections"), made: v.number(), access: v.string(), refresh: v.optional(v.string()), expiresAt: v.number(), /** The `saw` of a token that was refused before its time. It is replaced, even by one that ends sooner. */ refused: v.optional(v.number()) },
  returns: v.union(held, v.null()),
  handler: async (ctx, a) => {
    const row = await ctx.db.get(a.id);
    // Another renewal may just have been refused. This one wasn't, so the connection works.
    if (!row || (row.ended && (row.ended.why !== "refused" || row.connectedAt !== a.made))) return null;
    const kept = await opens(row);
    if (row.connectedAt !== a.made) return { access: kept.access, made: row.connectedAt, saw: kept.expiresAt };
    // A later time is also how others see that there is a newer token.
    const expiresAt = kept.expiresAt === a.refused ? Math.max(a.expiresAt, kept.expiresAt + 1) : a.expiresAt;
    const next: Tokens = expiresAt > kept.expiresAt ? { access: a.access, refresh: a.refresh ?? kept.refresh, expiresAt } : kept;
    await ctx.db.patch(row._id, { sealed: await seal(JSON.stringify(next), boundTo(row)), ended: undefined, last: { ok: true, code: "", at: Date.now() }, ...(row.provider === "meta" ? { endsAt: next.expiresAt } : {}) });
    return { access: next.access, made: row.connectedAt, saw: next.expiresAt };
  },
});
/** After Google refused an access token: the newer one when there is one already, or else what to renew it with. Only `withToken`’s `ask` calls this. Null when the connection has ended or can’t be renewed. */
export const again = internalMutation({
  args: { id: v.id("connections"), made: v.number(), saw: v.number() },
  returns: v.union(v.object({ held: v.optional(held), renew: v.optional(v.string()) }), v.null()),
  handler: async (ctx, a): Promise<{ held?: Held; renew?: string } | null> => {
    const row = await ctx.db.get(a.id);
    if (!row || row.ended) return null;
    const { access, refresh, expiresAt } = await opens(row);
    if (row.connectedAt !== a.made || expiresAt > a.saw) return { held: { access, made: row.connectedAt, saw: expiresAt } };
    return refresh ? { renew: refresh } : null;
  },
});
/** Writes down that a provider didn’t take a token, and ends the connection when it was refused. Answers with the newer token when it was renewed or connected again meanwhile: then nothing ends. */
export const failed = internalMutation({
  args: { id: v.id("connections"), made: v.number(), saw: v.number(), code: v.string(), refused: v.boolean() },
  returns: v.union(held, v.null()),
  handler: async (ctx, a) => {
    const row = await ctx.db.get(a.id);
    if (!row || row.ended) return null;
    const kept = await opens(row), now = Date.now();
    if (row.connectedAt !== a.made || kept.expiresAt > a.saw) return { access: kept.access, made: row.connectedAt, saw: kept.expiresAt };
    await ctx.db.patch(row._id, { last: { ok: false, code: a.code, at: now }, ...(a.refused ? { ended: { at: now, why: "refused" as const } } : {}) });
    return null;
  },
});

const form = (o: Record<string, string>) => new URLSearchParams(o);
/** What a provider answers when a token is asked for. */
type Given = { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown; id_token?: unknown };
const given = (r: Asked): Given => (r.status === 200 && r.json && typeof r.json === "object" ? (r.json as Given) : {});
const words = (x: unknown) => (typeof x === "string" ? x : "");
/** When a token given now stops working. Meta leaves the time out now and then; its long tokens last 60 days. */
const until = (seconds: unknown, usual: number) => Date.now() + (typeof seconds === "number" && seconds > 0 ? seconds * 1000 : usual);
const exchange = (keys: { id: string; secret: string }, access: string) => ask(`${AT.meta}/oauth/access_token?${form({ grant_type: "fb_exchange_token", client_id: keys.id, client_secret: keys.secret, fb_exchange_token: access })}`);

async function renew(ctx: ActionCtx, which: Provider, r: { id: Id<"connections">; refresh: string; made: number; saw: number; /** Google has just refused the token it replaces. */ early?: true }): Promise<Held> {
  const keys = keysOf(HOME[which]);
  if (!keys) fail("not_found", GONE);
  const no = async (code: string, refused: boolean) => await ctx.runMutation(internal.connections.failed, { id: r.id, made: r.made, saw: r.saw, code, refused });
  let answer: Asked;
  try { answer = await ask(AT.token, { method: "POST", body: form({ grant_type: "refresh_token", refresh_token: r.refresh, client_id: keys.id, client_secret: keys.secret }) }); } catch (e) {
    const other = await no("offline", false);
    if (other) return other;
    throw e;
  }
  const got = given(answer), access = words(got.access_token), code = codeOf(answer.json);
  if (access) return (await ctx.runMutation(internal.connections.save, { id: r.id, made: r.made, access, refresh: words(got.refresh_token) || undefined, expiresAt: until(got.expires_in, HOUR), ...(r.early ? { refused: r.saw } : {}) })) ?? fail("ended", ENDED);
  // Only this code means the person's permission is gone. A 401 here is about climbOS's own keys.
  const refused = code === "invalid_grant", other = await no(code || String(answer.status), refused);
  return other ?? fail(refused ? "ended" : "provider", sentence(which, refused || answer.status === 429 ? answer.status : 500, refused ? code : ""));
}

/**
 * Asks with a connection's token, or at Meta with the token of a Page that it gave, which may only read: being refused with that one says nothing about the connection.
 * Google also refuses a token that ran out during a slow action, so the first refusal renews it, once for all requests of the action, and asks again. A second one ends the connection, as the first does at Meta, where nothing can be renewed.
 * Nothing ends when it was renewed or connected again meanwhile: then it asks with the newer one.
 */
const watched = (ctx: ActionCtx, which: Provider, id: Id<"connections">, first: Held, before?: () => Promise<void>): Asker => {
  let now = first, renewing: Promise<Held | null> | undefined;
  const fresh = async ({ made, saw }: Held): Promise<Held | null> => {
    const next = await ctx.runMutation(internal.connections.again, { id, made, saw });
    return next?.renew ? await renew(ctx, which, { id, refresh: next.renew, made, saw, early: true }) : next?.held ?? null;
  };
  return async (url, init = {}) => {
    if (which === "meta" && init.token !== undefined) return (init.method ?? "GET") === "GET" ? await ask(url, init) : fail("read_only", "climbOS only reads from connected accounts.");
    for (let n = 0; ; n++) {
      await before?.();
      const used = now, answer = await ask(url, { ...init, token: used.access }), code = codeOf(answer.json);
      if (n === 2 || !tokenRefused(which, answer.status, code)) return answer;
      const newer = (n === 0 && HOME[which] === "google" ? await (renewing ??= fresh(used).finally(() => { renewing = undefined; })) : null) ?? await ctx.runMutation(internal.connections.failed, { id, made: used.made, saw: used.saw, code: code || String(answer.status), refused: true });
      if (!newer) return answer;
      now = newer;
    }
  };
};
/**
 * For provider actions. Refuses before any request: not a member, switch off, connection of another team, ended, or a Gmail mailbox that isn't the caller's. Renews Google's token when it is about to end.
 * Ask the provider with the `ask` it gives, never the one in providers.ts: it carries the token, renews it when Google says it has run out, and ends the connection when the provider refuses it for good.
 */
export async function withToken(ctx: ActionCtx, a: { token: string; team: Id<"teams">; id: Id<"connections">; provider: Provider; /** Runs before each request sent with the connection's token, a second or third try included. */ before?: () => Promise<void> }): Promise<{ access: string; row: { id: Id<"connections">; subject: string; scopes: string[] }; ask: Asker }> {
  const found = await ctx.runMutation(internal.connections.use, { token: a.token, team: a.team, id: a.id, provider: a.provider });
  if (!found) fail("ended", ENDED);
  const { made, saw } = found.held, now = found.renew === undefined ? found.held : await renew(ctx, a.provider, { id: found.row.id, refresh: found.renew, made, saw });
  return { access: now.access, row: found.row, ask: watched(ctx, a.provider, found.row.id, now, a.before) };
}

// Connecting one.

const who = { token: v.string(), team: v.id("teams") }, ended = v.object({ at: v.number(), why: v.union(v.literal("removed"), v.literal("refused"), v.literal("expired")) });
const back = (home: "google" | "meta") => `${site()}/link/${home}/back`;
/** Asked only once the account is known: connecting one of the three again takes its place. */
async function room(ctx: MutationCtx, team: Id<"teams">, which: Provider, except: Id<"connections"> | undefined) {
  if ((await inTeam(ctx, team, which)).filter((r) => alive(r) && r._id !== except).length >= MOST_PER_PROVIDER) fail("full", `A team can connect ${MOST_PER_PROVIDER} accounts of each kind. Disconnect one first.`);
}

/** Which providers a person in the team may use, and whether they may connect one. */
export const on = internalQuery({
  args: who, returns: v.object({ gmail: v.boolean(), googleAds: v.boolean(), meta: v.boolean(), fake: v.boolean(), canConnect: v.boolean() }),
  handler: async (ctx, args) => {
    const { role } = await member(ctx, args.token, args.team, "viewer");
    if (role === "viewer") return { gmail: false, googleAds: false, meta: false, fake: false, canConnect: false };
    return { gmail: await available(ctx, "gmail"), googleAds: await available(ctx, "googleAds"), meta: await available(ctx, "meta"), fake: fakeOn(), canConnect: atLeast(role, "admin") };
  },
});

/** The provider's address where the person says yes. What comes back works once, for ten minutes, for them alone. */
export const begin = internalMutation({
  args: { ...who, provider, mac: v.optional(v.boolean()), posts: v.optional(v.boolean()) }, returns: v.object({ url: v.string() }),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), home = HOME[args.provider], keys = keysOf(home);
    if (!keys || !(await available(ctx, args.provider))) fail("not_found", "That kind of account can’t be connected right now.");
    await limit(ctx, `connect:${user._id}`, 10, HOUR);
    const state = `${args.mac ? "m." : ""}${randomToken(32)}`, hash = await sha256(state), verifier = home === "google" ? randomToken(48) : "";
    await ctx.db.insert("connectStarts", { hash, team: team._id, user: user._id, provider: args.provider, verifier: await seal(verifier, hash), mac: args.mac, posts: args.posts, expiresAt: Date.now() + 10 * MINUTE });
    if (fakeOn()) return { url: `${site()}/link/fake?${form({ state, for: args.provider })}` };
    const usual = { client_id: keys.id, redirect_uri: back(home), response_type: "code", state };
    if (home === "meta") return { url: `https://www.facebook.com/${GRAPH}/dialog/oauth?${form({ ...usual, scope: [...SCOPES.meta, ...(args.posts ? META_POSTS : [])].join(",") })}` };
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${form({ ...usual, scope: SCOPES[args.provider].join(" "), code_challenge: await sha256(verifier), code_challenge_method: "S256", access_type: "offline", prompt: "consent select_account" })}` };
  },
});

/** The team's working connections when a sign-in came back, to see whether one was disconnected before it finished. */
const had = v.array(v.object({ id: v.id("connections"), subject: v.string() }));
/** Takes the start a redirect belongs to, after every check that can be made before a provider is asked. */
export const claim = internalMutation({
  args: { token: v.string(), state: v.string() },
  returns: v.object({ team: v.id("teams"), user: v.id("users"), provider, verifier: v.string(), posts: v.boolean(), had }),
  handler: async (ctx, args) => {
    const { user } = await person(ctx, args.token), hash = await sha256(args.state), row = await ctx.db.query("connectStarts").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    if (!row || row.expiresAt < Date.now()) fail("expired", "That link was used already or took too long. If the account isn’t listed, connect it again.");
    if (row.user !== user._id) fail("other_person", "Someone else started connecting this account. Sign in as them, or connect it yourself.");
    await member(ctx, args.token, row.team, "admin");
    if (!(await available(ctx, row.provider))) fail("off", "That kind of account can’t be connected right now.");
    await ctx.db.delete(row._id);
    const had = [];
    for (const p of sameHome(row.provider)) had.push(...(await inTeam(ctx, row.team, p)).filter(alive).map((r) => ({ id: r._id, subject: r.subject })));
    return { team: row.team, user: user._id, provider: row.provider, verifier: await unseal(row.verifier, hash), posts: row.posts === true, had };
  },
});

const account = { provider, subject: v.string(), label: v.string(), scopes: v.array(v.string()), access: v.string(), refresh: v.optional(v.string()), expiresAt: v.number() };
/** Keeps a new connection, or puts it in the place of the same account's old one, so what points at that still works. */
export const keep = internalMutation({
  args: { ...who, ...account, had }, returns: v.null(),
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), now = Date.now();
    if (!(await available(ctx, a.provider))) fail("off", "That kind of account can’t be connected right now.");
    // Disconnected since the sign-in came back: the provider may have ended the new access with the old.
    for (const h of a.had) if (h.subject === a.subject) { const was = await ctx.db.get(h.id); if (!was || was.ended?.why === "removed") notConnected(); }
    // One that is being taken away stays on its way out.
    const old = (await inTeam(ctx, team._id, a.provider)).find((r) => r.subject === a.subject && r.ended?.why !== "removed");
    await room(ctx, team._id, a.provider, old?._id);
    const tokens: Tokens = { access: a.access, ...(a.refresh ? { refresh: a.refresh } : {}), expiresAt: a.expiresAt }, sealed = await seal(JSON.stringify(tokens), boundTo({ team: team._id, provider: a.provider, subject: a.subject }));
    // Later than the old one's, always: it tells a late answer which connection it was for.
    const row = { user: user._id, label: cut(a.label, 200), sealed, scopes: a.scopes, connectedAt: Math.max(now, (old?.connectedAt ?? 0) + 1), endsAt: a.provider === "meta" ? a.expiresAt : undefined };
    if (old) await ctx.db.patch(old._id, { ...row, ended: undefined, last: undefined });
    else await ctx.db.insert("connections", { team: team._id, provider: a.provider, subject: a.subject, ...row });
    await note(ctx, `connections.connect ${a.provider}`, { team: team._id, user: user._id });
    return null;
  },
});

/** Whether climbOS still has a working connection to the account: ending one token would end that too. */
export const inUse = internalQuery({ args: { provider, subject: v.string() }, returns: v.boolean(), handler: async (ctx, a) => (await ofAccount(ctx, a.provider, a.subject)).some(alive) });
export const unconfirmed = internalMutation({ args: { team: v.id("teams"), user: v.id("users"), provider }, returns: v.null(), handler: async (ctx, a) => { await note(ctx, `connections.revokeUnconfirmed ${a.provider}`, { team: a.team, user: a.user }); return null; } });

/** Tells a provider to end climbOS's access. "no" when it can't be known that it did, and "never" when trying again can't help. */
async function revoke(which: Provider, token: string): Promise<"yes" | "no" | "never"> {
  try {
    const google = HOME[which] === "google", r = google ? await ask(AT.revoke, { method: "POST", body: form({ token }) }) : await ask(`${AT.meta}/me/permissions`, { method: "DELETE", token }), code = codeOf(r.json);
    if (r.status === 200) return "yes";
    // Google says so when the token had ended already. Meta's permission outlives its token, so there it says nothing.
    if (google && code === "invalid_token") return "yes";
    return !google && code === "190" ? "never" : "no";
  } catch { return "no"; }
}

/** Who a Google token belongs to. It came straight from Google's token address for this client, so its signature needs no second check. */
function holder(idToken: unknown, client: string): { subject: string; label: string; checked: boolean } | null {
  try {
    const c = JSON.parse(new TextDecoder().decode(fromB64(words(idToken).split(".")[1] ?? ""))) as { iss?: string; aud?: string; exp?: number; sub?: string; email?: string; email_verified?: boolean };
    if (!/^(https:\/\/)?accounts\.google\.com$/.test(c.iss ?? "") || c.aud !== client || !c.sub || !c.email) return null;
    return { subject: c.sub, label: c.email, checked: c.email_verified === true && (c.exp ?? 0) * 1000 > Date.now() };
  } catch { return null; }
}
const notConnected = () => fail("failed", "The account couldn’t be connected. Try again in a minute.");
const noPermission = (which: Provider) => fail("no_permission", `${HOME[which] === "google" ? "Google" : "Meta"} didn’t give climbOS permission to read that. Connect again and leave the box ticked.`);

/** Trades the code a provider sent the person back with. If anything is wrong after that, the access is given up again. */
export const finish = internalAction({
  args: { token: v.string(), state: v.string(), code: v.string() }, returns: v.object({ provider, label: v.string(), /** Where it went: the person may have changed team meanwhile. */ team: v.id("teams") }),
  handler: async (ctx, args): Promise<{ provider: Provider; label: string; team: Id<"teams"> }> => {
    const c = await ctx.runMutation(internal.connections.claim, { token: args.token, state: args.state }), which = c.provider, home = HOME[which], keys = keysOf(home) ?? notConnected();
    const mine = { token: args.token, team: c.team, provider: which, had: c.had };
    let access = "", subject: string | undefined;
    try {
      if (home === "google") {
        const got = given(await ask(AT.token, { method: "POST", body: form({ grant_type: "authorization_code", code: args.code, code_verifier: c.verifier, client_id: keys.id, client_secret: keys.secret, redirect_uri: back(home) }) }));
        access = words(got.access_token);
        if (!access) notConnected();
        const by = holder(got.id_token, keys.id), refresh = words(got.refresh_token), granted = words(got.scope).split(" ");
        subject = by?.subject;
        if (!refresh || !granted.includes(NEEDS[which])) noPermission(which);
        if (!by?.checked) return notConnected();
        await ctx.runMutation(internal.connections.keep, { ...mine, subject: by.subject, label: by.label, scopes: SCOPES[which].filter((s) => granted.includes(s)), access, refresh, expiresAt: until(got.expires_in, HOUR) });
        return { provider: which, label: by.label, team: c.team };
      }
      const short = given(await ask(`${AT.meta}/oauth/access_token?${form({ client_id: keys.id, client_secret: keys.secret, redirect_uri: back(home), code: args.code })}`));
      access = words(short.access_token);
      if (!access) notConnected();
      // Whose account it is comes first: whatever fails after this, climbOS knows whether ending the access would end a working connection.
      const me = await ask(`${AT.meta}/me?fields=id,name`, { token: access }), { id, name } = (me.status === 200 ? me.json ?? {} : {}) as { id?: unknown; name?: unknown };
      subject = words(id) || undefined;
      if (!subject) return notConnected();
      const long = given(await exchange(keys, access));
      access = words(long.access_token) || access;
      if (!long.access_token) notConnected();
      const may = await ask(`${AT.meta}/me/permissions`, { token: access }), list = (may.status === 200 ? (may.json as { data?: unknown } | null)?.data : null) ?? null;
      if (!Array.isArray(list)) return notConnected();
      const granted = (list as { permission?: unknown; status?: unknown }[]).filter((p) => p?.status === "granted").map((p) => p.permission);
      if (!granted.includes(NEEDS[which])) noPermission(which);
      const label = words(name) || "Meta account";
      await ctx.runMutation(internal.connections.keep, { ...mine, subject, label, scopes: [...SCOPES.meta, ...(c.posts ? META_POSTS : [])].filter((s) => granted.includes(s)), access, expiresAt: until(long.expires_in, 60 * DAY) });
      return { provider: which, label: cut(label, 200), team: c.team };
    } catch (e) {
      // Ending this access ends every connection to the account, so never when one works, and never when it isn't known whose it is.
      if (access && !(subject && (await ctx.runQuery(internal.connections.inUse, { provider: which, subject }))) && (!subject || (await revoke(which, access)) !== "yes")) await ctx.runMutation(internal.connections.unconfirmed, { team: c.team, user: c.user, provider: which });
      throw e;
    }
  },
});

// Seeing them.

export const list = internalQuery({
  args: who,
  returns: v.array(v.object({
    id: v.id("connections"), provider, label: v.string(), by: v.string(), mine: v.boolean(), connectedAt: v.number(), usedAt: v.optional(v.number()), endsAt: v.optional(v.number()), ended: v.optional(ended),
    /** Whether it was allowed to read page posts too, so connecting it again asks for the same. */ posts: v.boolean(), canRemove: v.boolean(), /** The team's other connections that end with this one. */ shares: v.array(provider),
  })),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), admin = atLeast(role, "admin"), now = Date.now(), all: Row[] = [];
    for (const p of PROVIDERS) {
      const open = await available(ctx, p);
      // One whose provider was switched off is shown only to who can disconnect it.
      all.push(...(await inTeam(ctx, team._id, p)).filter((r) => r.ended?.why !== "removed" && (open || admin || r.user === user._id)));
    }
    return await Promise.all(all.filter((r) => admin || r.provider !== "gmail" || r.user === user._id).map(async (r) => {
      const by = await ctx.db.get(r.user), mine = r.user === user._id, canRemove = admin || mine;
      return {
        id: r._id, provider: r.provider, label: r.label, by: by?.name || by?.email || "Someone who left", mine, connectedAt: r.connectedAt, usedAt: r.usedAt, endsAt: r.endsAt,
        ended: r.ended ?? (r.endsAt !== undefined && r.endsAt <= now ? { at: r.endsAt, why: "expired" as const } : undefined), posts: r.provider === "meta" && r.scopes.some((s) => META_POSTS.includes(s)), canRemove,
        // Only for who can disconnect it: a Member isn't told of someone's mailbox.
        shares: canRemove && alive(r) ? all.filter((x) => x._id !== r._id && alive(x) && x.subject === r.subject && HOME[x.provider] === HOME[r.provider]).map((x) => x.provider) : [],
      };
    }));
  },
});

// Ending them.

/** Ends connections at once, with every other working one of the same accounts, since the provider ends those too. Then tells the provider and deletes them. */
async function end(ctx: MutationCtx, rows: Row[], by?: Id<"users">): Promise<Row[]> {
  const going = new Map<Id<"connections">, Row>(), here = rows[0]?.team;
  const working = async (r: Row) => (await ofAccount(ctx, r.provider, r.subject)).filter(alive);
  for (const r of rows.filter(alive)) for (const x of [r, ...(await working(r))]) going.set(x._id, x);
  for (const r of rows) if (!alive(r) && r.ended?.why !== "removed" && !going.has(r._id)) {
    if (!(await working(r)).length) { going.set(r._id, r); continue; }
    // A dead one of an account that works somewhere: telling the provider would end that one, so only the row goes.
    await ctx.db.delete(r._id);
    await forgetOrigins(ctx, { connection: r._id });
    await note(ctx, `connections.disconnect ${r.provider}`, { team: r.team, user: by });
  }
  const all = [...going.values()], ids = all.map((r) => r._id);
  for (const r of all) {
    await ctx.db.patch(r._id, { ended: { at: Date.now(), why: "removed" } });
    // Nothing brings a removed one back, so what was taken through it is forgotten now.
    await forgetOrigins(ctx, { connection: r._id });
    // Another team learns why its connection went, and neither who nor which team it was.
    if (r.team === here) await note(ctx, `connections.disconnect ${r.provider}`, { team: r.team, user: by });
    else await note(ctx, `connections.disconnectElsewhere ${r.provider}`, { team: r.team });
  }
  if (!ids.length) return all;
  // Only ids: what waits to run is kept for days, so no token may be in it.
  await ctx.scheduler.runAfter(0, internal.connections.goodbye, { ids, tries: 1 });
  return all;
}

export const remove = internalMutation({
  args: { ...who, id: v.id("connections") }, returns: v.object({ also: v.array(provider) }),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), row = await ctx.db.get(args.id);
    if (!row || row.team !== team._id) fail("not_found", GONE);
    if (!atLeast(role, "admin") && row.user !== user._id) fail("forbidden", "Only the owner or an admin can do this.");
    return { also: [...new Set((await end(ctx, [row], user._id)).filter((r) => r._id !== row._id).map((r) => r.provider))] };
  },
});
/** Ends a leaving person's connections in a team, or the whole team's. */
export async function forget(ctx: MutationCtx, team: Id<"teams">, user?: Id<"users">): Promise<void> {
  const rows = await ctx.db.query("connections").withIndex("by_team", (q) => q.eq("team", team)).take(500);
  await end(ctx, rows.filter((r) => !user || r.user === user), user);
}

/** The token to end a removed connection with. Null when there is nothing to tell the provider, `token` missing when it can't or mustn't be told. */
export const leaving = internalMutation({
  args: { id: v.id("connections") }, returns: v.union(v.null(), v.object({ provider, subject: v.string(), token: v.optional(v.string()) })),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row?.ended?.why !== "removed") return null;
    // Connected again meanwhile: ending the old access would end the new one.
    if ((await ofAccount(ctx, row.provider, row.subject)).some(alive)) return { provider: row.provider, subject: row.subject };
    const kept = await opens(row).catch(() => null);
    return { provider: row.provider, subject: row.subject, token: kept ? kept.refresh ?? kept.access : undefined };
  },
});
/** Writes down that a provider never said it ended the access of a connection that goes. Google had said so before when it refused to renew one. */
const unsaid = async (ctx: MutationCtx, r: Row) => { if (r.last?.code !== "invalid_grant") await note(ctx, `connections.revokeUnconfirmed ${r.provider}`, { team: r.team, user: r.user }); };
/** Deletes disconnected connections. When the provider never said it ended the access, the log says that. */
export const erase = internalMutation({
  args: { ids: v.array(v.id("connections")), confirmed: v.boolean() }, returns: v.null(),
  handler: async (ctx, { ids, confirmed }) => {
    for (const id of ids) {
      const row = await ctx.db.get(id);
      if (row?.ended?.why !== "removed") continue;
      await ctx.db.delete(id);
      if (!confirmed) await unsaid(ctx, row);
    }
    return null;
  },
});
/** Tells the provider, three times at most and a minute apart, and deletes the rows either way. */
export const goodbye = internalAction({
  args: { ids: v.array(v.id("connections")), tries: v.number() }, returns: v.null(),
  handler: async (ctx, { ids, tries }): Promise<null> => {
    const again: Id<"connections">[] = [], accounts = new Map<string, Id<"connections">[]>();
    for (const id of ids) {
      const row = await ctx.runMutation(internal.connections.leaving, { id });
      if (row) accounts.set(`${HOME[row.provider]}:${row.subject}`, [...(accounts.get(`${HOME[row.provider]}:${row.subject}`) ?? []), id]);
    }
    // One confirmed answer covers every row of an account: the provider ends all its access at once.
    for (const same of accounts.values()) {
      const said: ("yes" | "no" | "never")[] = [];
      for (const id of same) if (!said.includes("yes")) {
        const row = await ctx.runMutation(internal.connections.leaving, { id });
        if (row) said.push(row.token ? await revoke(row.provider, row.token) : "never");
      }
      if (!said.includes("yes") && said.includes("no") && tries < 3) again.push(...same);
      else await ctx.runMutation(internal.connections.erase, { ids: same, confirmed: said.includes("yes") });
    }
    if (again.length) await ctx.scheduler.runAfter(MINUTE, internal.connections.goodbye, { ids: again, tries: tries + 1 });
    return null;
  },
});

/** Connections the provider ended or that ran out are listed this long, so whoever comes back sees why an account stopped. */
const LISTED = 30 * DAY, DEAD = ["refused", "expired"] as const;
/** Takes the tokens out of the dead ones that ended since then. Not in the first minutes: a renewal still under way may bring one back. */
async function dropTokens(ctx: MutationCtx, since: number) {
  for (const why of DEAD) for (const r of await ctx.db.query("connections").withIndex("by_why", (q) => q.eq("ended.why", why).gt("ended.at", since).lt("ended.at", Date.now() - 10 * MINUTE)).filter((q) => q.neq(q.field("sealed"), "")).take(200)) await ctx.db.patch(r._id, { sealed: "" });
}
/**
 * Every half hour: a disconnect whose tries never came back, as when the machine running them was lost, is deleted all the same.
 * The tries take three minutes, so the tokens are gone within the hour whatever happens. So are those of one the provider
 * ended, counted from when climbOS noticed: at its next use, or for Meta at the latest in the daily round after its end.
 */
export const tidy = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    for (const r of await ctx.db.query("connections").withIndex("by_why", (q) => q.eq("ended.why", "removed").lt("ended.at", Date.now() - 10 * MINUTE)).take(500)) {
      await ctx.db.delete(r._id);
      await unsaid(ctx, r);
    }
    await dropTokens(ctx, Date.now() - DAY);
    return null;
  },
});

/** Once a day: clears what ended 30 days ago and says why it had, and asks Meta for more time on what ends within a week. */
export const tend = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now(), ended = (why: "removed" | (typeof DEAD)[number], before: number) => ctx.db.query("connections").withIndex("by_why", (q) => q.eq("ended.why", why).lt("ended.at", before)).take(200);
    for (const r of await ended("removed", now - HOUR)) { await ctx.db.delete(r._id); await forgetOrigins(ctx, { connection: r._id }); await unsaid(ctx, r); }
    for (const why of DEAD) for (const r of await ended(why, now - LISTED)) { await ctx.db.delete(r._id); await forgetOrigins(ctx, { connection: r._id }); await note(ctx, `connections.cleared ${r.provider} ${why}`, { team: r.team }); }
    await dropTokens(ctx, now - LISTED - DAY);
    for (const r of await ctx.db.query("connections").withIndex("by_ends", (q) => q.gt("endsAt", 0).lt("endsAt", now + 7 * DAY)).filter((q) => q.eq(q.field("ended"), undefined)).take(200)) {
      if (r.endsAt! <= now) await expire(ctx, r);
      else await ctx.scheduler.runAfter(0, internal.connections.extend, { id: r._id });
    }
    return null;
  },
});
/** A live Meta connection's token, for `extend` alone. */
export const lasting = internalMutation({
  args: { id: v.id("connections") }, returns: v.union(v.null(), v.object({ access: v.string(), made: v.number(), saw: v.number() })),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (!row || row.ended || row.provider !== "meta") return null;
    const kept = await opens(row).catch(() => null);
    return kept && { access: kept.access, made: row.connectedAt, saw: kept.expiresAt };
  },
});
/** Asks Meta once for a token that lasts longer. */
export const extend = internalAction({
  args: { id: v.id("connections") }, returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const keys = keysOf("meta"), row = keys && (await ctx.runMutation(internal.connections.lasting, { id }));
    if (!keys || !row) return null;
    const answer = await exchange(keys, row.access).catch(() => null), got = answer ? given(answer) : {}, access = words(got.access_token), code = answer ? codeOf(answer.json) || String(answer.status) : "offline";
    if (access) await ctx.runMutation(internal.connections.save, { id, made: row.made, access, expiresAt: until(got.expires_in, 60 * DAY) });
    else await ctx.runMutation(internal.connections.failed, { id, made: row.made, saw: row.saw, code, refused: code === "190" });
    return null;
  },
});

// For staff.

const each = <T extends ReturnType<typeof v.boolean> | ReturnType<typeof v.number>>(x: T) => v.object({ gmail: x, googleAds: x, meta: x });
export const switches = internalQuery({
  args: { token: v.string() },
  returns: v.object({
    keys: v.object({ google: v.boolean(), meta: v.boolean() }), on: each(v.boolean()), redirect: v.object({ google: v.string(), meta: v.string() }), fake: v.boolean(), live: each(v.number()),
    errors: v.array(v.object({ provider, code: v.string(), at: v.number() })),
  }),
  handler: async (ctx, { token }) => {
    await staff(ctx, token);
    const set = (await ctx.db.query("settings").first())?.connect, live = { gmail: 0, googleAds: 0, meta: 0 }, errors: { provider: Provider; code: string; at: number }[] = [];
    for (const p of PROVIDERS) for (const r of await ctx.db.query("connections").withIndex("by_subject", (q) => q.eq("provider", p)).take(500)) {
      if (!r.ended) live[p]++;
      if (r.last && !r.last.ok) errors.push({ provider: p, code: r.last.code, at: r.last.at });
    }
    return {
      keys: { google: keysOf("google") !== null, meta: keysOf("meta") !== null }, on: { gmail: set?.gmail === true, googleAds: set?.googleAds === true, meta: set?.meta === true },
      redirect: { google: back("google"), meta: back("meta") }, fake: fakeOn(), live, errors: errors.sort((a, b) => b.at - a.at).slice(0, 20),
    };
  },
});
export const setSwitch = internalMutation({
  args: { token: v.string(), provider, on: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await provedStaff(ctx, args.token), row = await ctx.db.query("settings").first(), next = { connect: { ...row?.connect, [args.provider]: args.on }, by: user._id, updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("settings", next);
    await note(ctx, `connections.switch ${args.provider} ${args.on ? "on" : "off"}`, { user: user._id });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Going back to phase 6, by hand. The steps are in docs/ops/phase-7-connections.md.

const taken = { switches: v.number(), starts: v.number(), origins: v.number(), sources: v.number(), connections: v.number() };
/** One batch of what phase 6 doesn't know. The switches go first, so nobody connects or reads an account meanwhile. Accounts are ended the usual way: `goodbye` deletes a row only after the provider was told. */
export const takeOut = internalMutation({
  args: {}, returns: v.object({ ...taken, more: v.boolean() }),
  handler: async (ctx) => {
    const out = { switches: 0, starts: 0, origins: 0, sources: 0, connections: 0 };
    for (const s of await ctx.db.query("settings").collect()) if (s.connect !== undefined) { await ctx.db.patch(s._id, { connect: undefined }); out.switches++; }
    const starts = await ctx.db.query("connectStarts").take(500), origins = await ctx.db.query("origins").take(500);
    for (const x of [...starts, ...origins]) await ctx.db.delete(x._id);
    out.starts = starts.length; out.origins = origins.length;
    if (starts.length === 500 || origins.length === 500) return { ...out, more: true };
    const gone = new Set<Id<"connections">>();
    let full = false;
    for (const why of [undefined, ...DEAD]) {
      const rows = await ctx.db.query("connections").withIndex("by_why", (q) => q.eq("ended.why", why)).take(20);
      full ||= rows.length === 20;
      for (const { _id } of rows) {
        // An account that several teams connected ends in all of them at once.
        const row = gone.has(_id) ? null : await ctx.db.get(_id);
        if (row) for (const r of [row, ...(await end(ctx, [row]))]) gone.add(r._id);
      }
    }
    return { ...out, connections: gone.size, more: full };
  },
});
/** Takes off a page of results which account they were fetched from. The results stay. */
export const takeSources = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) }, returns: v.object({ sources: v.number(), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("outcomes").paginate({ cursor, numItems: 200 }), rows = page.page.filter((o) => o.source !== undefined);
    for (const o of rows) await ctx.db.patch(o._id, { source: undefined });
    return { sources: rows.length, next: page.isDone ? null : page.continueCursor };
  },
});
/**
 * Takes out everything phase 6's schema or code doesn't know, and says how much. Safe to run again: the second time finds nothing.
 * `waiting` is how many accounts still wait for their provider to be told. Go back only once it is 0, some minutes later.
 * On production: `npx convex run connections:takeAllOut --prod`
 */
export const takeAllOut = internalAction({
  args: {}, returns: v.object({ ...taken, /** Accounts ended whose rows are still there. */ waiting: v.number() }),
  handler: async (ctx): Promise<{ switches: number; starts: number; origins: number; sources: number; connections: number; waiting: number }> => {
    const sum = { switches: 0, starts: 0, origins: 0, sources: 0, connections: 0 };
    for (let more = true; more;) {
      const r: typeof sum & { more: boolean } = await ctx.runMutation(internal.connections.takeOut, {});
      for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += r[k];
      more = r.more;
    }
    let cursor: string | null = null;
    do {
      const r: { sources: number; next: string | null } = await ctx.runMutation(internal.connections.takeSources, { cursor });
      sum.sources += r.sources; cursor = r.next;
    } while (cursor);
    return { ...sum, waiting: await ctx.runQuery(internal.connections.waiting, {}) };
  },
});
export const waiting = internalQuery({ args: {}, returns: v.number(), handler: async (ctx) => (await ctx.db.query("connections").take(1000)).length });
