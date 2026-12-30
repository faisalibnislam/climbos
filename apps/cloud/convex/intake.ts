// Audits people ask for on another website, such as an agency's own: handed in with a connection's key or by an app someone allowed, kept to its limits, played as ordinary tests, and sent back.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, limitDay, member, note, proved } from "./access";
import { dropFiles, filesFor, handOver, take } from "./askFiles";
import { textOf } from "./afterwards";
import { bodyOf } from "./bodies";
import { tellChannels } from "./channels";
import { cut } from "./cut";
import { through } from "./doors";
import { accessOf, dropHook as endHook, endAccess, hookOf } from "./appAccess";
import { announce, checkUrl, listens, newSecret, ownOf } from "./hooks";
import { type Art, button, esc, letter, p, quiet } from "./letters";
import { DAY, fail, isEmail, MINUTE, netOf, normEmail, normHost, randomToken, seal, sha256 } from "./lib";
import { languages } from "@climbos/engine/languages";
import { mailBrandOf } from "./looks";
import { send } from "./mail";
import { modelsOf } from "./models";
import { CREDIT, DOLLAR } from "./money";
import { worstOf } from "./names";
import { ownLetter } from "./ownLetters";
import { letter as gradeOf } from "./schedules";
import { intakeRules } from "./schema";
import { technical } from "./search";
import { brandOf, linkOf, shareOf } from "./shares";
import { forgetFiles } from "./workFiles";

type Ctx = QueryCtx | MutationCtx;
type Ask = Doc<"asks">;
type Intake = Doc<"intakes">;
/** Who asked is kept this long. */
export const KEPT = 90 * DAY;
const WINDOW = 30 * DAY, MOST = 20, PASS = 15 * MINUTE;
const site = () => process.env.SITE_URL ?? "https://climbos.app";
const monthOf = (at: number) => new Date(at).toISOString().slice(0, 7);
const line = (s: string | undefined, most: number) => cut((s ?? "").replace(/\s+/g, " ").trim(), most) || undefined;
/** What the visitor may read about where their request is. */
const SAYS: Record<Ask["state"], string> = {
  confirm_email: "We sent you an email. Press the link in it, and your audit starts.", waiting_for_approval: "Your request is in. We’ll look at it and start it soon.", checking: "We’re running the technical checks now.",
  testing: "Simulated visitors are trying it now. This takes 10 to 40 minutes.", ready: "Your audit is ready.", refused: "We can’t do this audit.", failed: "This audit couldn’t be finished. We’ll get in touch.",
};
export const RULES = {
  run: "checksFirst", types: [], start: "confirm", report: "all", mails: "own", ask: { name: "optional", company: "no", phone: "no" }, tell: [], channels: false, monthLimit: 50 * DOLLAR, perPerson: 1, perSite: 1,
} satisfies Partial<Intake>;
const rulesArg = v.object({ ...intakeRules, tell: v.array(v.string()) });

// The team's side: connections and their rules

async function mine(ctx: Ctx, token: string, team: Id<"teams">, id: Id<"intakes">) {
  const m = await member(ctx, token, team, "admin"), intake = await ctx.db.get(id);
  if (!intake || intake.team !== m.team._id) return fail("not_found", "That connection doesn’t exist any more.");
  return { ...m, intake };
}
function sound(r: { monthLimit: number; perPerson: number; perSite: number; visitors?: number }) {
  if (!(r.monthLimit >= DOLLAR && r.monthLimit <= 5000 * DOLLAR)) fail("invalid", "Set a monthly limit from 100 to 500,000 credits.");
  for (const n of [r.perPerson, r.perSite]) if (!Number.isInteger(n) || n < 1 || n > 100) fail("invalid", "Allow 1 to 100 audits.");
  if (r.visitors !== undefined && (!Number.isInteger(r.visitors) || r.visitors < 1 || r.visitors > 50)) fail("invalid", "Choose 1 to 50 people.");
}
/** The addresses to tell. A teammate's works at once; anyone else gets one email and confirms, so nobody is sent news they never asked for. */
async function telling(ctx: MutationCtx, team: Doc<"teams">, name: string, emails: string[], before: Intake["tell"] = []): Promise<Intake["tell"]> {
  const all = [...new Set(emails.map(normEmail).filter(Boolean))];
  if (all.length > 5) fail("invalid", "Tell up to five addresses.");
  const out: Intake["tell"] = [];
  for (const email of all) {
    if (!isEmail(email)) fail("invalid", `“${cut(email, 60)}” isn’t an email address.`);
    const old = before.find((t) => t.email === email);
    if (old) { out.push(old); continue; }
    const user = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique(), known = user && (await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team._id).eq("user", user._id)).unique());
    if (known) { out.push({ email }); continue; }
    await limit(ctx, `hear:${team._id}`, 10, DAY, "This team has asked 10 addresses to confirm today. Try again tomorrow.");
    const key = randomToken(24), link = `${home(team)}/audit/news/${key}`, own = await mailBrandOf(ctx, team, "hear"), from = own.look || own.wording ? own.company : team.name;
    const { subject, html, text } = ownLetter("hear", { brand: { ...own, company: from }, values: { site: name }, link, why: `If you don’t know ${from}, ignore this email. You won’t hear from us again.` });
    await send(ctx, email, subject, text, { name: from, html, team: team._id });
    out.push({ email, key: await sha256(key) });
  }
  return out;
}
const colorOf = (team: Doc<"teams">) => (team.branding?.on && /^#[0-9a-f]{6}$/i.test(team.branding.color) ? team.branding.color : "#4d6043");
/** Where the pages for people outside climbOS live: on the team's own address once that works, as its reports do. */
const home = (team: Doc<"teams">) => (team.domain?.verified ? `https://${team.domain.host}` : site());
/** A team's own address shows that team's pages and nobody else's. */
const isAt = (team: Doc<"teams">, host: string | null | undefined) => !host || (team.domain?.verified === true && team.domain.host === host);
const host = v.optional(v.union(v.string(), v.null()));
const nameOf = (team: Doc<"teams">) => (team.branding?.on && team.branding.company) || team.name;

/** Makes a connection and its key, which is shown once and can only hand in requests. */
export const create = internalMutation({
  args: { token: v.string(), team: v.id("teams"), name: v.string() }, returns: v.object({ id: v.id("intakes"), key: v.string() }),
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, "admin"), name = line(args.name, 60);
    await through(ctx, team, "either");
    if (!name) return fail("invalid", "Type a name, such as the website people ask on.");
    if ((await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).length >= MOST) fail("invalid", `A team can have ${MOST} connections for audits.`);
    const key = `cos_live_${randomToken()}`, now = Date.now();
    const row = await ctx.db.insert("apiKeys", { team: team._id, name, hash: await sha256(key), tail: key.slice(-4), scopes: ["requests:write"], by: user._id, createdAt: now });
    const id = await ctx.db.insert("intakes", { team: team._id, key: row, name, by: user._id, ...RULES, types: [], tell: [{ email: user.email }], createdAt: now });
    await note(ctx, `Connected “${name}” for audit requests`, { team: team._id, user: user._id });
    return { id, key };
  },
});

// Connections made by an app, with Connect and Allow

type App = NonNullable<Intake["app"]>;
/** The connection this app made before. An app that registered again is the same one when its name and its https address are: codes only ever go to that address. */
async function madeBy(ctx: Ctx, team: Id<"teams">, app: App) {
  const all = await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", team)).take(MOST);
  return { full: all.length >= MOST, old: all.find((x) => x.app?.client === app.client) ?? all.find((x) => x.app?.name === app.name && x.app.redirect === app.redirect && app.redirect.startsWith("https:")) ?? null };
}
/** Refuses on the Allow page, where someone can read why, what couldn't be made when the app swaps its code. */
export async function mayConnect(ctx: Ctx, team: Id<"teams">, app: { client: string; name: string }, redirect: string) {
  const { full, old } = await madeBy(ctx, team, { client: app.client, name: app.name, redirect });
  if (full && !old) fail("invalid", `A team can have ${MOST} connections for audits. Remove one first.`);
}
/** The connection for a code that is being swapped: the one this app had, whose older access ends, or a new one with the usual settings. */
export async function connectApp(ctx: MutationCtx, g: Doc<"oauthGrants">): Promise<Id<"intakes"> | null> {
  const team = await ctx.db.get(g.team), user = await ctx.db.get(g.user), c = await ctx.db.query("oauthClients").withIndex("by_client", (q) => q.eq("client", g.client)).unique();
  if (!team || team.deletedAt || !user || !c || !g.redirect) return null;
  const app = { client: c.client, name: c.name, redirect: g.redirect }, { full, old } = await madeBy(ctx, team._id, app), name = old?.name ?? line(c.name, 60) ?? "An app";
  if (full && !old) return null;
  if (old) { await endAccess(ctx, old._id); await ctx.db.patch(old._id, { app }); }
  const id = old?._id ?? (await ctx.db.insert("intakes", { team: team._id, app, name, by: user._id, ...RULES, types: [], tell: [{ email: user.email }], createdAt: Date.now() }));
  await note(ctx, `Connected “${name}” for audit requests`, { team: team._id, user: user._id });
  return id;
}
/** For the Allow page: whether this app had a connection before, the monthly limit that will count, and what starts an audit. */
export const ofApp = internalQuery({
  args: { token: v.string(), team: v.id("teams"), client: v.string(), redirect: v.string() }, returns: v.object({ before: v.boolean(), limit: v.number(), start: intakeRules.start }),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), c = await ctx.db.query("oauthClients").withIndex("by_client", (q) => q.eq("client", args.client)).unique(), old = c && (await madeBy(ctx, team._id, { client: c.client, name: c.name, redirect: args.redirect })).old;
    return { before: Boolean(old), limit: old?.monthLimit ?? RULES.monthLimit, start: old?.start ?? RULES.start };
  },
});

export const change = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("intakes"), name: v.string(), rules: rulesArg }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, intake } = await mine(ctx, args.token, args.team, args.id), name = line(args.name, 60), { tell, ...rules } = args.rules;
    if (!name) return fail("invalid", "Type a name, such as the website people ask on.");
    sound(rules);
    await ctx.db.patch(intake._id, { set: undefined, visitors: undefined, ...rules, name, tell: await telling(ctx, team, name, tell, intake.tell), ...(rules.monthLimit > intake.monthLimit ? { nearly: undefined, full: undefined } : {}) });
    const key = intake.key && (await ctx.db.get(intake.key));
    if (key && key.name !== name) await ctx.db.patch(key._id, { name });
    await note(ctx, `Changed how audit requests from “${name}” are handled`, { team: team._id, user: user._id });
    return null;
  },
});
/** A new key for a connection. The old one stops at once. */
export const renew = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("intakes") }, returns: v.object({ key: v.string() }),
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user, intake } = await mine(ctx, args.token, args.team, args.id), key = `cos_live_${randomToken()}`, old = intake.key && (await ctx.db.get(intake.key));
    if (intake.app) return fail("invalid", "This connection has no key. Connect it again from the app itself.");
    await through(ctx, team, "either");
    if (old) await ctx.db.delete(old._id);
    await ctx.db.patch(intake._id, { key: await ctx.db.insert("apiKeys", { team: team._id, name: intake.name, hash: await sha256(key), tail: key.slice(-4), scopes: ["requests:write"], by: user._id, createdAt: Date.now() }) });
    await note(ctx, `Made a new key for “${intake.name}”`, { team: team._id, user: user._id });
    return { key };
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("intakes") }, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, intake } = await mine(ctx, args.token, args.team, args.id);
    if (intake.key && (await ctx.db.get(intake.key))) await ctx.db.delete(intake.key);
    await endAccess(ctx, intake._id);
    await ctx.db.delete(intake._id);
    await note(ctx, `Removed “${intake.name}” for audit requests`, { team: team._id, user: user._id });
    return null;
  },
});
const sumOf = (ctx: Ctx, intake: Id<"intakes">, month: string) => ctx.db.query("askMonths").withIndex("by_month", (q) => q.eq("intake", intake).eq("month", month)).unique();
/** What a connection's requests cost this month: finished ones at their price, running ones at the most they may cost. Kept as a sum; a month from before that is added up. */
async function spentIn(ctx: Ctx, intake: Id<"intakes">, month = monthOf(Date.now())) {
  const kept = await sumOf(ctx, intake, month);
  if (kept) return { sum: kept.sum, count: kept.count };
  let sum = 0, count = 0;
  for await (const a of ctx.db.query("asks").withIndex("by_month", (q) => q.eq("intake", intake).eq("month", month))) { sum += a.cost; count++; }
  return { sum, count };
}
/** Moves a month's sum. Call it before the request itself changes: the first time, the sum starts from the requests as they are. */
async function tally(ctx: MutationCtx, { team, intake }: Pick<Ask, "team" | "intake">, month: string, cost: number, one: number) {
  const row = await sumOf(ctx, intake, month), { sum, count } = row ?? (await spentIn(ctx, intake, month)), next = { sum: sum + cost, count: count + one };
  if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("askMonths", { team, intake, month, ...next });
}
/** The only way a request's cost or month changes, so the month's sum is always that of its requests. */
async function book(ctx: MutationCtx, id: Id<"asks">, change: Partial<Ask>) {
  const a = (await ctx.db.get(id))!, cost = change.cost ?? a.cost, month = change.month ?? a.month;
  if (month !== a.month) { await tally(ctx, a, a.month, -a.cost, -1); await tally(ctx, a, month, cost, 1); }
  else if (cost !== a.cost) await tally(ctx, a, month, cost - a.cost, 0);
  await ctx.db.patch(id, change);
}
const inputRow = (ctx: Ctx, a: Id<"asks">) => ctx.db.query("askInputs").withIndex("by_ask", (q) => q.eq("ask", a)).unique();
export const inputOf = async (ctx: Ctx, a: Ask) => a.input ?? (await inputRow(ctx, a._id))?.input;
export async function dropInput(ctx: MutationCtx, a: Id<"asks">) { const row = await inputRow(ctx, a); if (row) await ctx.db.delete(row._id); }
/** Keeps a new request. It costs nothing until its test may start. */
async function put(ctx: MutationCtx, { input, ...row }: Omit<Ask, "_id" | "_creationTime" | "input" | "cost"> & { input: string }) {
  await tally(ctx, row, row.month, 0, 1);
  const id = await ctx.db.insert("asks", { ...row, cost: 0 });
  await ctx.db.insert("askInputs", { team: row.team, ask: id, input });
  return (await ctx.db.get(id))!;
}
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), out = [];
    for (const x of await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)) {
      const { _id, _creationTime, team: _t, key: k, app, usedAt, by: _b, nearly: _n, full: _f, name, createdAt, tell, ...rules } = x, key = k ? await ctx.db.get(k) : null, access = await accessOf(ctx, x), { sum, count } = await spentIn(ctx, _id);
      out.push({ /** Made by an app with Allow, so without a key. `family` is what Disconnect ends. */ app: app ? { name: app.name, connected: access !== null, family: access?.family ?? null } : null, hook: (await hookOf(ctx, _id))?.url ?? null,
        /** Whether anybody is told about its requests. */ hears: { confirm: await listens(ctx, x, "request.confirm"), ready: await listens(ctx, x, "request.ready") },
         id: _id, name, createdAt, rules: { ...rules, tell: tell.map((t) => t.email) }, unconfirmed: tell.filter((t) => t.key).map((t) => t.email), tail: key?.tail ?? null, usedAt: key?.usedAt ?? usedAt ?? null, spent: sum, count });
    }
    // A connection whose own system writes to visitors needs to be told when to. This is what the whole team's webhooks hear; each connection says it for itself above.
    const hears = new Set((await ownOf(ctx, team._id)).flatMap((w) => w.events));
    return { intakes: out, hears: { confirm: hears.has("request.confirm"), ready: hears.has("request.ready") } };
  },
});

// The other website's side

/** The connection a key or an app's token belongs to. */
export async function byKey(ctx: Ctx, token: string) {
  const { team } = await caller(ctx, token, null, "requests:write"), hash = await sha256(token), key = await ctx.db.query("apiKeys").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
  // An app's token carries its connection. `caller` made sure that it is one of this team's and still there.
  const grant = key ? null : await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
  const intake = key ? await ctx.db.query("intakes").withIndex("by_key", (q) => q.eq("key", key._id)).unique() : grant?.intake ? await ctx.db.get(grant.intake) : null;
  if (!intake) return fail("forbidden", "This key isn’t for audit requests.");
  return { team, intake };
}
/** What may be asked for and what to ask the person, for a form or an AI chat. */
export const options = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { team, intake } = await byKey(ctx, token), { sum } = await spentIn(ctx, intake._id);
    return { company: nameOf(team), types: intake.types, run: intake.run, start: intake.start, mails: intake.mails, ask: intake.ask, set: intake.set ?? null, visitors: intake.visitors ?? null, /** Who would translate a report, for what that may cost. */ translator: (await modelsOf(ctx, team)).use.translate, /** Whether a new request can start by itself this month. */ room: sum < intake.monthLimit };
  },
});
/** The one webhook that belongs to this connection, set by its own website. Again replaces it, and what still waits goes to the new address. The secret is in this answer only. */
export const setHook = internalMutation({
  args: { token: v.string(), url: v.string() }, returns: v.object({ url: v.string(), secret: v.string() }),
  handler: async (ctx, args) => {
    const { team, intake } = await byKey(ctx, args.token), url = checkUrl(args.url), secret = newSecret(), sealed = await seal(secret, team._id), old = await hookOf(ctx, intake._id);
    if (old) await ctx.db.patch(old._id, { url, secret: sealed });
    else await ctx.db.insert("webhooks", { team: team._id, intake: intake._id, url, secret: sealed, events: ["request.confirm", "request.checked", "request.ready", "request.failed"], createdAt: Date.now() });
    if (old?.url !== url) await note(ctx, `“${intake.name}” set its webhook to ${url}`, { team: team._id });
    return { url, secret };
  },
});
export const dropHook = internalMutation({
  args: { token: v.string() }, returns: v.null(),
  handler: async (ctx, { token }) => { await endHook(ctx, (await byKey(ctx, token)).intake._id); return null; },
});
/** The link to its report, which opens in the language it was asked for in once the report is in it. */
const linkTo = (team: Doc<"teams">, a: Ask) => (a.share ? `${linkOf(team, a.share)}${a.translated ? `?lang=${a.language}` : ""}` : null);
const shown = async (ctx: Ctx, team: Doc<"teams">, a: Ask) => {
  const own = a.own ? (JSON.parse(a.own) as { checks?: object; result?: object }) : {};
  return { id: a.ref, state: a.state, says: SAYS[a.state], type: a.type, about: a.about, created_at: new Date(a.createdAt).toISOString(), checks: own.checks ?? (a.checks ? (JSON.parse(a.checks) as object) : null), result: own.result ?? (a.result ? (JSON.parse(a.result) as object) : null), report_url: linkTo(team, a),
    /** Only for one that asked for a language: that, and once it is ready the one it really came in. */ ...(a.language ? { language: a.language, report_language: a.state === "ready" ? (a.translated ? a.language : "en") : null } : {}) };
};
/** What was kept of a test in the language it was asked for in: a way to say one of its texts, or nothing when it isn't there. */
async function saying(ctx: Ctx, a: Ask, run: Id<"runs">, what: "checks" | "language") {
  const kept = a.language ? await textOf(ctx, run, `${what}:${a.language}`) : null, words = kept ? (JSON.parse(kept) as Record<string, string>) : null;
  return words && ((t: string) => { const core = t.replace(/\s+/g, " ").trim(); return Object.hasOwn(words, t.trim()) ? words[t.trim()]! : Object.hasOwn(words, core) ? words[core]! : t; });
}
/** For the team's own system: the same with who asked, for its emails. */
const told = async (ctx: Ctx, team: Doc<"teams">, intake: Intake, a: Ask) => ({ ...(await shown(ctx, team, a)), connection: intake.name, visitor: { email: a.email ?? null, name: a.name ?? null, company: a.company ?? null, phone: a.phone ?? null }, pdf: a.state === "ready" && intake.report === "all" });

async function passFor(ctx: MutationCtx, a: Id<"asks">) {
  const pass = `cos_rq_${randomToken()}`, until = Date.now() + PASS;
  await ctx.db.patch(a, { pass: await sha256(pass), passUntil: until });
  return pass;
}
/** Lets a request's test start, and looks again later in case nothing started it. */
async function go(ctx: MutationCtx, a: Ask) {
  const pass = await passFor(ctx, a._id);
  await book(ctx, a._id, { state: "checking", secret: undefined, problem: undefined, cost: a.most, month: monthOf(Date.now()), updatedAt: Date.now() });
  await ctx.scheduler.runAfter(PASS, internal.intake.stuck, { id: a._id });
  return { pass, input: (await inputOf(ctx, a))! };
}
/** Tells the team about a request, by email and in its channels. */
async function tellTeam(ctx: MutationCtx, team: Doc<"teams">, intake: Intake, title: string, words: string, art: Art = "words") {
  const link = `${site()}/app/requests`;
  for (const { email, key } of intake.tell) if (!key) await send(ctx, email, title, `${words}\n\nSee it in climbOS: ${link}`, { html: letter({ title, art, peek: cut(words, 120), body: p(words) + button("See the request", link), why: `${esc(team.name)} gets audit requests from ${esc(intake.name)} at this address. ${quiet("Change who hears", link)}` }) });
  if (intake.channels) await tellChannels(ctx, team._id, "request", { title, text: words, link });
}
/** Whether the month has room for this much more. The team hears once at 80% and once when it is full. */
async function hasRoom(ctx: MutationCtx, team: Doc<"teams">, intake: Intake, more: number) {
  const month = monthOf(Date.now()), { sum } = await spentIn(ctx, intake._id, month), room = sum + more <= intake.monthLimit, allowed = `${Math.round(intake.monthLimit / CREDIT).toLocaleString("en-US")} credits`;
  if (!room && intake.full !== month) { await ctx.db.patch(intake._id, { full: month }); await tellTeam(ctx, team, intake, `Audits from ${intake.name} reached this month’s limit`, `They have used the ${allowed} you allow in a month. New requests wait for you until next month, or until you raise the limit.`, "credit"); }
  else if (room && sum + more >= intake.monthLimit * 0.8 && intake.nearly !== month) { await ctx.db.patch(intake._id, { nearly: month }); await tellTeam(ctx, team, intake, `Audits from ${intake.name} are close to this month’s limit`, `They have used 80% of the ${allowed} you allow in a month. When it is reached, new requests wait for you.`, "credit"); }
  return room;
}
const who = (a: Pick<Ask, "name" | "company" | "email">) => [a.name, a.company].filter(Boolean).join(", ") || a.email || "Someone";

// Words that go into an email to someone who may not have asked for it, without anything they could press. Mail apps make links of far more than https://, in every script, so whole words go.
/** Every dot a browser takes for one. Letters nobody sees would hide it, so they go first. */
const DOTTED = /\S[.\u2024\u3002\uff0e\uff61][\p{L}\p{N}]/u, words = (t: string, keep: (word: string) => boolean) => t.replace(/\p{Cf}/gu, "").split(/\s+/).filter((w) => w && keep(w)).join(" ");
/** A website's own name, such as larkmoor.example, in any script: its parts and an ending that isn't a number. */
const SITE_NAME = /^(?=.{4,253}$)([\p{L}\p{N}]([\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?\.)+(xn--[a-z0-9-]{1,57}[a-z0-9]|[\p{L}\p{M}]{2,63})$/iu;
/** A person's name. No address stays in it, also when it is nothing but one. */
const plainName = (t: string) => words(t, (w) => !DOTTED.test(w) && !/[/:@]/.test(w));
/** What an audit is about. Most ask about a website, so its name stays when it stands alone. A version or a price is no link. */
const plainAbout = (t: string) => (SITE_NAME.test(t) ? t : words(t, (w) => (!DOTTED.test(w) || /^[([]?v?\d+(\.\d+){1,2}[)\],;:!?.]*$/i.test(w)) && !/\S@\S|\/\/|^\W*[a-z][a-z\d+.-]*:\S/i.test(w)));

/** What is started, with the team's own copies of its files. Only here do they get in, so a request can name no other file of the team. */
function withFiles(input: string, files: Id<"assets">[]): string {
  const start = JSON.parse(input) as { subject?: object };
  return JSON.stringify({ ...start, subject: { ...start.subject, files } });
}

/** Hands in a request. The web server has checked what is asked for; the limits are checked and taken here, in one step. */
export const add = internalMutation({
  args: { token: v.string(), once: v.optional(v.string()), type: v.string(), about: v.string(), site: v.optional(v.string()), input: v.string(), most: v.number(), email: v.string(), name: v.optional(v.string()), company: v.optional(v.string()), phone: v.optional(v.string()), ip: v.optional(v.string()),
    /** What the report is wanted in, when that isn't English. */ language: v.optional(v.string()), /** Its files, by the ids their addresses came with. */ files: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    const { team, intake } = await byKey(ctx, args.token), now = Date.now(), email = normEmail(args.email), once = line(args.once, 128), host = args.site ? normHost(args.site) : undefined;
    const before = once ? await ctx.db.query("asks").withIndex("by_once", (q) => q.eq("intake", intake._id).eq("once", once)).first() : null;
    if (before) return { ask: await shown(ctx, team, before), go: null };
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    if (intake.types.length && !intake.types.includes(args.type)) fail("invalid", "This can’t be audited here. Ask for one of the types in the options.");
    if (args.language !== undefined && !languages.some((l) => l.id === args.language)) fail("invalid", "climbOS can’t write a report in that language yet.");
    const details = { name: line(args.name, 120), company: line(args.company, 120), phone: line(args.phone, 40) };
    for (const [k, rule] of Object.entries(intake.ask) as [keyof typeof details, string][]) { if (rule === "needed" && !details[k]) fail("invalid", `Ask the person for their ${k === "company" ? "company" : k}.`); if (rule === "no") details[k] = undefined; }
    if (args.input.length > 400_000 || !(args.most > 0)) fail("invalid", "That request can’t be read.");
    if (args.ip) await limit(ctx, `ask:${intake._id}:${netOf(args.ip)}`, 5, DAY, "Too many audits were asked for from this connection today. Try again tomorrow.");
    // For the team as well: each request sends an email to an address nobody has checked, and a team can have many connections.
    await limitDay(ctx, `asks:${intake._id}`, 200, "Too many audits were asked for today. Try again tomorrow.");
    await limitDay(ctx, `asks:${team._id}`, (await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", team._id)).first()) ? 400 : 100, "Too many audits were asked for today. Try again tomorrow.");
    // One that was turned down or never worked doesn't count against anyone.
    const recent = (rows: Ask[]) => rows.filter((a) => a.createdAt > now - WINDOW && a.state !== "refused" && a.state !== "failed").length, confirmed = (rows: Ask[]) => recent(rows.filter((a) => a.state !== "confirm_email"));
    if (recent(await ctx.db.query("asks").withIndex("by_email", (q) => q.eq("intake", intake._id).eq("email", email)).order("desc").take(200)) >= intake.perPerson) fail("slow_down", "This email address already asked for an audit in the last 30 days.");
    if (host && confirmed(await ctx.db.query("asks").withIndex("by_site", (q) => q.eq("intake", intake._id).eq("site", host)).order("desc").take(200)) >= intake.perSite) fail("slow_down", "This website was already audited in the last 30 days.");
    const files = await filesFor(ctx, intake._id, args.type, args.files ?? []), input = files.length ? withFiles(args.input, files.map((f) => f.asset!)) : args.input;
    const row = { team: team._id, intake: intake._id, ref: `req_${randomToken(16)}`, email, ...details, type: args.type.slice(0, 40), about: plainAbout(line(args.about, 200) ?? "") || args.type, site: host, input, ...(args.language ? { language: args.language } : {}), ...(files.length ? { files: files.length } : {}), most: Math.round(args.most), once, month: monthOf(now), createdAt: now, updatedAt: now };
    if (intake.start === "confirm") {
      const secret = randomToken(24), a = await put(ctx, { ...row, state: "confirm_email", secret: await sha256(secret) });
      await take(ctx, files, a._id);
      await sendConfirm(ctx, team, intake, a, `${home(team)}/audit/${secret}`);
      return { ask: await shown(ctx, team, a), go: null };
    }
    const room = intake.start === "once" && (await hasRoom(ctx, team, intake, row.most)), a = await put(ctx, { ...row, state: "waiting_for_approval", ...(intake.start === "once" && !room ? { problem: "This month’s limit is reached." } : {}) });
    await take(ctx, files, a._id);
    if (!room) { await tellTeam(ctx, team, intake, `An audit is waiting for your yes`, `${who(a)} asked for an audit of ${a.about} on ${intake.name}.`, "people"); return { ask: await shown(ctx, team, a), go: null }; }
    const start = await go(ctx, a);
    return { ask: await shown(ctx, team, (await ctx.db.get(a._id))!), go: start };
  },
});
/** The link that starts it goes to the address itself: by the team's own system when it listens, else by climbOS. It is never in the answer, or anyone could press it. */
async function sendConfirm(ctx: MutationCtx, team: Doc<"teams">, intake: Intake, a: Ask, link: string) {
  if (intake.mails === "own" && (await listens(ctx, intake, "request.confirm"))) return await announce(ctx, team._id, "request.confirm", { ...(await told(ctx, team, intake, a)), confirm_url: link }, a._id);
  const brand = await mailBrandOf(ctx, team, "start"), { subject, html, text } = ownLetter("start", { brand, values: { name: nameIn(a), site: a.about }, link, why: "If this wasn’t you, ignore this email. Nothing happens." });
  await send(ctx, a.email!, subject, text, { name: brand.company, replyTo: intake.tell.find((t) => !t.key)?.email, html, team: team._id });
}
/** The name in a team's own words. A stranger typed it, and the email may reach somebody else. */
const nameIn = (a: Ask) => a.name && plainName(a.name);
const bySecret = async (ctx: Ctx, secret: string) => { const hash = await sha256(secret), a = await ctx.db.query("asks").withIndex("by_secret", (q) => q.eq("secret", hash)).unique(), team = a && (await ctx.db.get(a.team)), intake = a && (await ctx.db.get(a.intake)); return a && a.state === "confirm_email" && team && !team.deletedAt && intake ? { a, team, intake } : null; };
/** Whose page it is, for the page itself. */
const seenBy = async (ctx: QueryCtx, team: Doc<"teams">) => ({ company: nameOf(team), color: colorOf(team), brand: await brandOf(ctx, team) });
/** What the page behind the link says. Looking starts nothing: mail programs open links by themselves. */
export const look = internalQuery({
  args: { secret: v.string(), /** The team's own address, when it is asked there. */ host },
  handler: async (ctx, args) => { const f = await bySecret(ctx, args.secret); return f && isAt(f.team, args.host) ? { ...(await seenBy(ctx, f.team)), about: f.a.about } : null; },
});
export const confirm = internalMutation({
  args: { secret: v.string(), host },
  handler: async (ctx, args) => {
    const f = await bySecret(ctx, args.secret);
    if (!f || !isAt(f.team, args.host)) return fail("not_found", "This link was used already, or has ended.");
    const { a, team, intake } = f;
    if (await hasRoom(ctx, team, intake, a.most)) return { state: "checking" as const, go: await go(ctx, a) };
    await ctx.db.patch(a._id, { state: "waiting_for_approval", secret: undefined, problem: "This month’s limit is reached.", updatedAt: Date.now() });
    return { state: "waiting_for_approval" as const, go: null };
  },
});
/** Where one request stands, for the website that handed it in. */
export const get = internalQuery({
  args: { token: v.string(), ref: v.string() },
  handler: async (ctx, args) => {
    const { team, intake } = await byKey(ctx, args.token), a = await ctx.db.query("asks").withIndex("by_ref", (q) => q.eq("ref", args.ref)).unique();
    if (!a || a.intake !== intake._id) return fail("not_found", "That request doesn’t exist.");
    return { ...(await shown(ctx, team, a)), pdf: a.state === "ready" && intake.report === "all" };
  },
});
/** A pass to read the finished report once, for its PDF. */
export const reading = internalMutation({
  args: { token: v.string(), ref: v.string() }, returns: v.object({ pass: v.string(), uuid: v.string(), /** What the report is in, when that isn't English. */ language: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const { intake } = await byKey(ctx, args.token), a = await ctx.db.query("asks").withIndex("by_ref", (q) => q.eq("ref", args.ref)).unique(), run = a?.run ? await ctx.db.get(a.run) : null;
    if (!a || a.intake !== intake._id || !run || run.deletedAt || a.state !== "ready" || intake.report !== "all" || a.forgottenAt) return fail("not_found", "There is no PDF for this request.");
    return { pass: await passFor(ctx, a._id), uuid: run.uuid, language: (a.translated && a.language) || null };
  },
});

// Starting, and what comes back

const byPass = async (ctx: Ctx, pass: string) => { const hash = await sha256(pass), a = await ctx.db.query("asks").withIndex("by_pass", (q) => q.eq("pass", hash)).unique(); return a ?? fail("not_found", "That request has ended."); };
export const started = internalMutation({
  args: { pass: v.string(), uuid: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const a = await byPass(ctx, args.pass), run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== a.team) return fail("not_found", "That test doesn’t exist.");
    await ctx.db.patch(run._id, { asked: a._id, ...(a.files ? { askedFiles: true } : {}) });
    await handOver(ctx, a._id);
    await dropInput(ctx, a._id);
    await book(ctx, a._id, { run: run._id, input: undefined, pass: undefined, passUntil: undefined, cost: Math.min(a.most, run.limit), updatedAt: Date.now() });
    return null;
  },
});
export const broken = internalMutation({
  args: { pass: v.string(), why: v.string() }, returns: v.null(),
  handler: async (ctx, args) => { const a = await byPass(ctx, args.pass); if (!a.run) await fails(ctx, a, args.why); return null; },
});
export const stuck = internalMutation({
  args: { id: v.id("asks") }, returns: v.null(),
  handler: async (ctx, { id }) => { const a = await ctx.db.get(id); if (a && a.state === "checking" && !a.run && (a.passUntil ?? 0) <= Date.now() + MINUTE) await fails(ctx, a, "The test didn’t start."); return null; },
});
/** The input stays, so someone in the team can start it again. */
async function fails(ctx: MutationCtx, a: Ask, why: string, cost = 0) {
  await book(ctx, a._id, { state: "failed", problem: cut(why, 300), cost, pass: undefined, passUntil: undefined, updatedAt: Date.now() });
  const team = await ctx.db.get(a.team), intake = await ctx.db.get(a.intake);
  if (!team || !intake) return;
  await announce(ctx, team._id, "request.failed", await told(ctx, team, intake, (await ctx.db.get(a._id))!), a._id);
  await tellTeam(ctx, team, intake, "An audit couldn’t be finished", `The audit of ${a.about} that ${who(a)} asked for on ${intake.name} didn’t work. ${why}`, "watch");
}
type Checked = { audit?: { checks: { id: string; title: string; detail: string; result: string; weight: number; area: string }[] }; analysis?: { headline?: string; summary?: string; findings: { title: string; severity: string; recommendation: string; detail: string; visitors: string[] }[] }; setup?: { personas?: unknown[] } };
const read = (json: string): Checked | null => { try { return JSON.parse(json) as Checked; } catch { return null; } };
/** The technical checks are in: the visitors only come now. With checks alone, this is the whole audit. */
export async function checked(ctx: MutationCtx, run: Doc<"runs">, body: string) {
  const a = run.asked && (await ctx.db.get(run.asked)), team = a ? await ctx.db.get(a.team) : null, intake = a ? await ctx.db.get(a.intake) : null;
  if (!a || a.checks || a.state !== "checking" || !team || !intake) return;
  const checks = read(body)?.audit?.checks;
  if (!checks) return;
  const bad = checks.filter((c) => c.result === "fail" || c.result === "warning").sort((x, y) => Number(y.result === "fail") - Number(x.result === "fail") || y.weight - x.weight), only = intake.run === "checks";
  const own = await saying(ctx, a, run._id, "checks"), said = (say: (t: string) => string) => ({ score: technical(checks as never), passed: checks.filter((c) => c.result === "pass").length, found: bad.length, first: bad.slice(0, 10).map((c) => ({ title: cut(say(c.title), 200), detail: cut(say(c.detail), 500), result: c.result, area: c.area })) });
  await ctx.db.patch(a._id, { checks: JSON.stringify(said((t) => t)), ...(own ? { own: JSON.stringify({ checks: said(own) }), ...(only ? { translated: true } : {}) } : {}), state: only ? "ready" : "testing", updatedAt: Date.now() });
  const now = (await ctx.db.get(a._id))!;
  if (!only) { if (intake.run === "checksFirst") await announce(ctx, team._id, "request.checked", await told(ctx, team, intake, now), a._id); return; }
  await ctx.db.patch(run._id, { deletedAt: Date.now(), updatedAt: Date.now(), command: "cancel" });
  await ends(ctx, team, intake, now, run.charged);
}
/** Its test is over: the report in short, its link, and word to everyone who waits for it. */
export async function over(ctx: MutationCtx, run: Doc<"runs">) {
  const a = run.asked && (await ctx.db.get(run.asked)), team = a ? await ctx.db.get(a.team) : null, intake = a ? await ctx.db.get(a.intake) : null, cost = Math.max(run.charged, run.cost ?? 0);
  if (!a || a.state === "ready" || a.state === "failed") return;
  if (!team || !intake) { await book(ctx, a._id, { cost, state: run.status === "finished" ? "ready" : "failed", updatedAt: Date.now() }); return; }
  if (run.status !== "finished") return await fails(ctx, a, line(run.headline, 300) ?? "The test stopped.", cost);
  const found = read(await bodyOf(ctx, run))?.analysis, share = a.forgottenAt ? undefined : await shareOf(ctx, run, intake.by);
  if (share && intake.report === "part") { const s = await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", share)).unique(); if (s) await ctx.db.patch(s._id, { parts: ["overview"] }); }
  const own = await saying(ctx, a, run._id, "language"), said = (say: (t: string) => string) => ({ headline: line(run.headline && say(run.headline), 300) ?? null, score: run.score === undefined ? null : Math.round(run.score), grade: run.score === undefined ? null : gradeOf(run.score), visitors: run.done, problems: found ? worstOf(found.findings).slice(0, 3).map((f) => ({ title: cut(say(f.title), 200), severity: f.severity, fix: cut(say(f.recommendation), 600) })) : [], found: found?.findings.length ?? 0, note: say("The visitors are simulated. They are good at finding problems and don’t predict sales.") });
  await ctx.db.patch(a._id, { state: "ready", share, updatedAt: Date.now(), result: JSON.stringify(said((t) => t)), ...(own ? { own: JSON.stringify({ ...(a.own ? (JSON.parse(a.own) as object) : {}), result: said(own) }), translated: true } : /* All in one language, also when only the checks could be translated. */ { own: undefined }) });
  await ends(ctx, team, intake, (await ctx.db.get(a._id))!, cost);
}
async function ends(ctx: MutationCtx, team: Doc<"teams">, intake: Intake, a: Ask, cost: number) {
  await book(ctx, a._id, { cost });
  // climbOS's own emails are in English, so what they quote is too. The report's link says what the report is in.
  const say = await told(ctx, team, intake, a), read = <T>(json: string | undefined) => (json ? (JSON.parse(json) as T) : null), language = a.translated && languages.find((l) => l.id === a.language)?.title, open = language ? `Read the report in ${language}` : "Read the report";
  const checks = read<{ score: number | null; first: { title: string; detail: string }[] }>(a.checks), result = read<{ headline: string | null; grade: string | null; score: number | null; problems: { title: string; fix: string }[] }>(a.result);
  await announce(ctx, team._id, "request.ready", say, a._id);
  await tellTeam(ctx, team, intake, `An audit of ${cut(a.about, 80)} is ready`, `${who(a)}${a.email && who(a) !== a.email ? ` (${a.email})` : ""}${a.phone ? `, ${a.phone},` : ""} asked for it on ${intake.name}.${result?.headline ? ` ${result.headline}` : ""}`);
  // An app that was disconnected can't write to the people who asked through it, so climbOS does, in the team's name. The same for one that never listened. A connection with a key keeps to its setting.
  if (!a.email || (intake.mails === "own" && (!intake.app || (await listens(ctx, intake, "request.ready"))))) return;
  const brand = await mailBrandOf(ctx, team, "ready"), intro = result ? `${result.headline ?? "Here is what we found."}` : checks?.first.length ? `We checked ${a.about}. This is what to look at first.` : `We checked ${a.about} and found nothing wrong.`;
  const { subject, html, text } = ownLetter("ready", {
    brand, values: { name: nameIn(a), site: a.about, grade: result?.grade ?? undefined, score: result?.score?.toString(), summary: intro }, link: say.report_url ?? null, why: `You get this because you asked ${brand.company} for an audit.`,
    detail: { button: open, points: result ? result.problems.map((x) => [x.title, x.fix] as const) : (checks?.first ?? []).slice(0, 5).map((x) => [x.title, x.detail] as const), more: intake.report === "part" ? "Reply to this email and we’ll go through the rest with you." : "", checksOnly: !result },
  });
  await send(ctx, a.email, subject, text, { name: brand.company, replyTo: intake.tell.find((t) => !t.key)?.email, html, team: team._id });
}

// The team's list

export const asks = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), names = new Map((await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).map((x) => [x._id, x.name])), out = [];
    for (const a of await ctx.db.query("asks").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(200)) {
      const run = a.run ? await ctx.db.get(a.run) : null, result = a.result ? (JSON.parse(a.result) as { headline: string | null; grade: string | null; score: number | null }) : null, checks = a.checks ? (JSON.parse(a.checks) as { score: number | null; found: number }) : null;
      out.push({ id: a._id, connection: names.get(a.intake) ?? null, state: a.state, type: a.type, about: a.about, email: a.email ?? null, name: a.name ?? null, company: a.company ?? null, phone: a.phone ?? null, problem: a.problem ?? null, cost: a.cost, createdAt: a.createdAt, forgotten: a.forgottenAt !== undefined, /** What to start is still there: it goes when a test has it, or when the person is forgotten. */ again: a.state === "failed" && !a.run && a.forgottenAt === undefined, run: run && !run.deletedAt ? run.uuid : null, headline: result?.headline ?? null, grade: result?.grade ?? null, score: result?.score ?? null, checks: checks && { score: checks.score, found: checks.found }, /** What the report was asked for in, when it isn't English, and how many files came along. */ language: a.language ?? null, files: a.files ?? 0 });
    }
    return { asks: out, connections: names.size };
  },
});
async function one(ctx: MutationCtx, token: string, team: Id<"teams">, id: Id<"asks">) {
  const m = await member(ctx, token, team), a = await ctx.db.get(id);
  if (!a || a.team !== m.team._id) return fail("not_found", "That request doesn’t exist any more.");
  return { ...m, a };
}
/** Someone's own yes, also past the month's limit and for one that didn't work before. */
export const approve = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("asks") }, returns: v.object({ pass: v.string(), input: v.string() }),
  handler: async (ctx, args) => {
    const { team, user, a } = await one(ctx, args.token, args.team, args.id);
    if (!["waiting_for_approval", "confirm_email", "failed"].includes(a.state) || (await inputOf(ctx, a)) === undefined) return fail("invalid", "This audit has started already.");
    await note(ctx, `Started the audit of ${a.about}`, { team: team._id, user: user._id });
    return await go(ctx, a);
  },
});
export const refuse = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("asks") }, returns: v.null(),
  handler: async (ctx, args) => {
    const { a } = await one(ctx, args.token, args.team, args.id);
    if (!["waiting_for_approval", "confirm_email"].includes(a.state)) return fail("invalid", "This audit has started already.");
    await dropFiles(ctx, a._id);
    await dropInput(ctx, a._id);
    await book(ctx, a._id, { state: "refused", secret: undefined, input: undefined, cost: 0, updatedAt: Date.now() });
    return null;
  },
});
/** Forgets who asked, with the files they sent, and ends their link. The team keeps the report. */
async function forgetOne(ctx: MutationCtx, a: Ask) {
  if (a.share) { const s = await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", a.share!)).unique(); if (s) await ctx.db.delete(s._id); }
  // Its report can have another link by now.
  if (a.run) for (const s of await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", a.run!)).take(20)) if (!s.study) await ctx.db.delete(s._id);
  // What was sent to the team's own services says who asked too. One still waiting to be sent goes unsent.
  for (const d of await ctx.db.query("deliveries").withIndex("by_ask", (q) => q.eq("ask", a._id)).take(500)) await ctx.db.delete(d._id);
  await dropFiles(ctx, a._id);
  // Its test has them since it began.
  if (a.run && a.files) await forgetFiles(ctx, a.run);
  await dropInput(ctx, a._id);
  await ctx.db.patch(a._id, { email: undefined, name: undefined, company: undefined, phone: undefined, input: undefined, secret: undefined, once: undefined, share: undefined, forgottenAt: Date.now(), ...(a.state === "confirm_email" || a.state === "waiting_for_approval" ? { state: "refused" as const } : {}) });
}
export const forget = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("asks") }, returns: v.null(),
  handler: async (ctx, args) => { const { a } = await one(ctx, args.token, args.team, args.id); await member(ctx, args.token, args.team, "admin"); if (!a.forgottenAt) await forgetOne(ctx, a); return null; },
});
export const forgetOld = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("asks").withIndex("by_forgotten", (q) => q.eq("forgottenAt", undefined).lt("_creationTime", Date.now() - KEPT)).take(100);
    for (const a of old) await forgetOne(ctx, a);
    if (old.length === 100) await ctx.scheduler.runAfter(0, internal.intake.forgetOld, {});
    return null;
  },
});
/** The connection somebody is asked to hear from. On a team's own address only that team's are looked through. */
async function askedToHear(ctx: QueryCtx, args: { key: string; host?: string | null }) {
  const hash = await sha256(args.key), mine = args.host ? await ctx.db.query("teams").withIndex("by_domain", (q) => q.eq("domain.host", args.host!)).filter((q) => q.eq(q.field("domain.verified"), true)).first() : null;
  if (args.host && !mine) return null;
  for await (const x of mine ? ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", mine._id)) : ctx.db.query("intakes")) if (x.tell.some((t) => t.key === hash)) { const team = await ctx.db.get(x.team); return team && !team.deletedAt ? { x, team, hash } : null; }
  return null;
}
/** Whose question it is. Looking says yes to nothing. */
export const hears = internalQuery({ args: { key: v.string(), host }, handler: async (ctx, args) => { const f = await askedToHear(ctx, args); return f && (await seenBy(ctx, f.team)); } });
/** An address outside the team says yes to hearing about requests. */
export const hear = internalMutation({
  args: { key: v.string(), host },
  handler: async (ctx, args) => {
    const f = await askedToHear(ctx, args);
    if (!f) return null;
    await ctx.db.patch(f.x._id, { tell: f.x.tell.map((t) => (t.key === f.hash ? { email: t.email } : t)) });
    return await seenBy(ctx, f.team);
  },
});
