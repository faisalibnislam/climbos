// Which Claude model does which job. The platform owner chooses for everyone; a team they allow can choose for itself.
// Everyone else never sees a model or its price, only credit.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { caller, FINISH, member, note, onlyOwner, platformOwner, platformOwners } from "./access";
import { fail, seal } from "./lib";
import { addUp, guessedIn, listeningNow, monthNow, roomy, spentIn } from "./months";
import { ABROAD, CREDIT, creditsOf, DOLLAR, LISTENER, LISTENERS, madeOf, MODELS, PACKS, PROFIT, SERVER } from "./money";
import { tryAgain } from "./listen";
import { modelUse } from "./schema";
import { customKeyAllowed } from "./teams";
import type { Infer } from "convex/values";
import { siteKey } from "./bots";
import { selling } from "./credits";
import { button, letter, p } from "./letters";
import { send } from "./mail";

type Stored = Infer<typeof modelUse>;
export type Use = Required<Stored>;
const haiku = "claude-haiku-5-5", sonnet = "claude-sonnet-5-5", opus = "claude-opus-5-5";
const START: Use = { people: opus, prepare: sonnet, situations: opus, visitors: haiku, report: opus, check: sonnet, questions: sonnet, translate: sonnet };
/** A choice made before a job could be chosen on its own keeps the model that did it then. */
const full = (s: Stored): Use => ({ situations: s.prepare, check: s.report, questions: s.visitors, translate: s.prepare, ...s });
const usual = async (ctx: QueryCtx | MutationCtx): Promise<Use> => { const s = (await ctx.db.query("settings").first())?.use; return s ? full(s) : START; };

/** What this team's tests use now, and whether the team may choose. */
export async function modelsOf(ctx: QueryCtx | MutationCtx, team: Doc<"teams">) {
  const allowed = await customKeyAllowed(ctx, team);
  return { models: allowed, ownModels: Boolean(allowed && team.use), use: allowed && team.use ? full(team.use) : await usual(ctx) };
}
const checked = (use: Stored) => { for (const id of Object.values(use)) if (!MODELS[id]) fail("invalid", "Choose one of the listed models."); return use; };
const names: Record<keyof Use, string> = { people: "creating visitors", prepare: "reading the website", situations: "reasons to visit", visitors: "visitors", report: "report", check: "checking findings", questions: "questions", translate: "translations" };
const listed = (use: Stored) => (Object.entries(full(use)) as [keyof Use, string][]).map(([job, id]) => `${names[job]} ${MODELS[id]!.title}`).join(", ");

/** For the estimates on the website. The web server turns it into credit and never sends it on. */
export const current = internalQuery({ args: {}, handler: async (ctx) => await usual(ctx) });

/** What a program's test starts with. */
export const ofTeam = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read", undefined, FINISH);
    return { team: team._id, defaults: team.defaults, ...(await modelsOf(ctx, team)) };
  },
});

export const get = internalQuery({ args: { token: v.string() }, handler: async (ctx, { token }) => { await onlyOwner(ctx, token); return await usual(ctx); } });

/** Changes climbOS's one row of choices. */
async function change(ctx: MutationCtx, by: Id<"users">, part: Partial<Omit<Doc<"settings">, "_id" | "_creationTime">>) {
  const row = await ctx.db.query("settings").first(), next = { ...part, by, updatedAt: Date.now() };
  if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("settings", next);
}
export const set = internalMutation({
  args: { token: v.string(), use: modelUse },
  handler: async (ctx, { token, use }) => {
    const me = await platformOwner(ctx, token);
    await change(ctx, me.user._id, { use: checked(use) });
    await note(ctx, `climbOS staff (${me.user.email}) chose the models: ${listed(use)}`, { user: me.user._id });
  },
});

// climbOS's own Anthropic key, which pays for everyone who has no key of their own

const MONTH = 100 * DOLLAR;
export const monthLimit = (s: Doc<"settings"> | null) => s?.monthLimit ?? MONTH;
export const SEALED_FOR = "climbos";

export const account = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await onlyOwner(ctx, token);
    const s = await ctx.db.query("settings").first(), now = await spentIn(ctx, monthNow());
    return { key: s?.key ? { tail: s.key.tail, addedAt: s.key.addedAt } : null, monthLimit: monthLimit(s), spent: now?.cost ?? 0, held: now?.held ?? 0, liveView: s?.liveView ?? "everyone", openSignUp: Boolean(s?.openSignUp), missing: missing(s) };
  },
});
/** The web server has asked Anthropic whether the key works. */
export const setKey = internalMutation({
  args: { token: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token), key = args.key.trim();
    if (!/^sk-ant-[\w-]{20,200}$/.test(key)) fail("invalid", "That isn’t an Anthropic API key.");
    await change(ctx, me.user._id, { key: { sealed: await seal(key, SEALED_FOR), tail: key.slice(-4), addedAt: Date.now() } });
    await note(ctx, `climbOS staff (${me.user.email}) changed climbOS’s Anthropic key to one ending in ${key.slice(-4)}`, { user: me.user._id });
  },
});
export const removeKey = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const me = await platformOwner(ctx, token);
    await change(ctx, me.user._id, { key: undefined });
    await note(ctx, `climbOS staff (${me.user.email}) removed climbOS’s Anthropic key`, { user: me.user._id });
  },
});

// Google's key, which listens and watches for everyone. Only the platform owner knows of it: customers read "listening".

const LISTEN_MONTH = 50 * DOLLAR;
/** Sealed for something else than Claude's key, so one can never be opened as the other. */
export const SEALED_TO_LISTEN = "climbos:listening";
export const listenOf = (s: Doc<"settings"> | null) => ({ model: s?.listen?.model ?? LISTENER, links: s?.listen?.links ?? true, monthLimit: s?.listen?.monthLimit ?? LISTEN_MONTH });
/** For the website: whether something can be listened to at all, whether YouTube links are taken, and the model, for the price. The web server never sends the model on. */
export const listening = internalQuery({
  args: {}, returns: v.object({ ready: v.boolean(), links: v.boolean(), model: v.string() }),
  handler: async (ctx) => { const s = await ctx.db.query("settings").first(), { model, links } = listenOf(s); return { ready: Boolean(s?.listen?.key), links, model }; },
});
export const listenAccount = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await onlyOwner(ctx, token);
    const s = await ctx.db.query("settings").first(), now = await spentIn(ctx, listeningNow()), key = s?.listen?.key;
    return { key: key ? { tail: key.tail, addedAt: key.addedAt } : null, ...listenOf(s), spent: now?.cost ?? 0, held: now?.held ?? 0, /** What each costs today, in dollars per million tokens. */ models: Object.entries(LISTENERS).map(([id, p]) => { const { input, output } = p.later && Date.now() >= p.later.at ? p.later : p; return { id, title: p.title, input, output }; }) };
  },
});
/** The web server has asked Google whether the key works. */
export const setListenKey = internalMutation({
  args: { token: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token), key = args.key.trim();
    if (!/^[\w.-]{20,200}$/.test(key) || key.startsWith("sk-")) fail("invalid", "That isn’t a Google AI key.");
    await change(ctx, me.user._id, { listen: { ...(await ctx.db.query("settings").first())?.listen, key: { sealed: await seal(key, SEALED_TO_LISTEN), tail: key.slice(-4), addedAt: Date.now() } } });
    // Tests may be waiting because Google refused the old one.
    await tryAgain(ctx);
    await note(ctx, `climbOS staff (${me.user.email}) changed climbOS’s Google AI key to one ending in ${key.slice(-4)}`, { user: me.user._id });
  },
});
export const removeListenKey = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const me = await platformOwner(ctx, token), { key: _, ...rest } = (await ctx.db.query("settings").first())?.listen ?? {};
    await change(ctx, me.user._id, { listen: rest });
    await note(ctx, `climbOS staff (${me.user.email}) removed climbOS’s Google AI key`, { user: me.user._id });
  },
});
/** Which model listens, whether YouTube links are taken, and the month's limit: whatever of it is given. */
export const setListen = internalMutation({
  args: { token: v.string(), model: v.optional(v.string()), links: v.optional(v.boolean()), dollars: v.optional(v.number()) },
  handler: async (ctx, { token, model, links, dollars }) => {
    const me = await platformOwner(ctx, token);
    if (model !== undefined && !Object.hasOwn(LISTENERS, model)) fail("invalid", "Choose one of the listed models.");
    if (dollars !== undefined && (!Number.isFinite(dollars) || dollars < 1 || dollars > 100_000)) fail("invalid", "Use an amount from $1 to $100,000.");
    await change(ctx, me.user._id, { listen: { ...(await ctx.db.query("settings").first())?.listen, ...(model !== undefined ? { model } : {}), ...(links !== undefined ? { links } : {}), ...(dollars !== undefined ? { monthLimit: Math.round(dollars * DOLLAR), warned: undefined, warnedGuess: undefined } : {}) } });
    const did = [model !== undefined && `chose ${LISTENERS[model]!.title} to listen`, links !== undefined && `turned YouTube links ${links ? "on" : "off"}`, dollars !== undefined && `set the monthly limit at Google to $${Math.round(dollars * 100) / 100}`].filter(Boolean);
    if (did.length) await note(ctx, `climbOS staff (${me.user.email}) ${did.join(", ")}`, { user: me.user._id });
  },
});
export async function liveViewFor(ctx: QueryCtx, user?: Doc<"users">) {
  const to = (await ctx.db.query("settings").first())?.liveView ?? "everyone";
  return to === "everyone" || (to === "staff" && Boolean(user?.staff));
}
/** Whether a running test shows each visitor step by step, and to whom. */
export const setLiveView = internalMutation({
  args: { token: v.string(), to: v.union(v.literal("everyone"), v.literal("staff"), v.literal("nobody")) },
  handler: async (ctx, { token, to }) => {
    const me = await platformOwner(ctx, token);
    await change(ctx, me.user._id, { liveView: to });
    await note(ctx, `climbOS staff (${me.user.email}) showed the live test view to ${to}`, { user: me.user._id });
  },
});
/** Whether anyone may make an account, or only people who were invited. */
/** The last part of the month's limit is kept for tests that are running, so none stops halfway: new tests and sales wait before it is empty. */
const KEPT_BACK = 0.05;
export async function runningLow(ctx: QueryCtx | MutationCtx) {
  const most = monthLimit(await ctx.db.query("settings").first()) * (1 - KEPT_BACK);
  if (await roomy(ctx, monthNow(), most)) return false;
  const now = await spentIn(ctx, monthNow());
  return Boolean(now) && now!.cost + now!.held >= most;
}
/** What the owner hears, by how much of the limit is left in percent. */
const WARNINGS: [left: number, subject: string, text: string][] = [
  [5, "New tests and sales have paused", "What climbOS spent at Claude this month, with what running tests may still take, has reached 95% of the limit. Running tests go on. New tests and buying credits wait until you raise the limit, or until next month."],
  [20, "20% of Claude’s budget for this month is left", "At 5% new tests and buying credits pause for everyone, so running tests can finish. Raise the limit in Admin if climbOS should go on."],
  [50, "Half of Claude’s budget for this month is left", "climbOS has used half of what it may spend at Claude this month."],
];
/** Once a minute, and after each paid request when little is left. Writes only when a line is crossed. */
export async function warnLow(ctx: MutationCtx) {
  const month = monthNow(), s = await ctx.db.query("settings").first(), now = await spentIn(ctx, month);
  if (!s || !now) return;
  const left = (1 - now.cost / monthLimit(s)) * 100, w = (await runningLow(ctx)) ? WARNINGS[0] : WARNINGS.find(([at]) => at > WARNINGS[0]![0] && left <= at);
  if (!w || (s.warned?.month === month && s.warned.left <= w[0])) return;
  await ctx.db.patch(s._id, { warned: { month, left: w[0] } });
  const link = `${process.env.SITE_URL ?? "https://climbos.app"}/app/admin`;
  for (const to of platformOwners()) await send(ctx, to, w[1], `${w[2]}\n\nOpen Admin: ${link}`, { html: letter({ title: w[1], art: "credit", peek: w[2], body: p(w[2]) + button("Open Admin", link) }) });
}
/** The part of Google's limit after which the owner hears of it, and the part that guesses about unanswered requests may take: past that they stop nobody. Each is told once a month. */
const NEARLY = 0.8;
export const GUESSES = 0.2;
async function warnListening(ctx: MutationCtx) {
  const month = monthNow(), s = await ctx.db.query("settings").first(), limit = listenOf(s).monthLimit, spent = async (key: string) => (await spentIn(ctx, key))?.cost ?? 0, link = `${process.env.SITE_URL ?? "https://climbos.app"}/app/admin`;
  if (!s) return;
  const near = s.listen?.warned !== month && (await spent(listeningNow())) >= limit * NEARLY, guesses = s.listen?.warnedGuess !== month && (await spent(guessedIn(listeningNow()))) >= limit * GUESSES;
  if (near || guesses) await ctx.db.patch(s._id, { listen: { ...s.listen, ...(near ? { warned: month } : {}), ...(guesses ? { warnedGuess: month } : {}) } });
  for (const [title, text] of [
    ...(near ? [["80% of Google’s budget for this month is used", "At the limit new videos and recordings can’t be listened to until next month. All other tests go on. Raise the limit in Admin if climbOS should go on listening."]] : []),
    ...(guesses ? [["Google often leaves climbOS without an answer", "Requests to listen that got no answer make up 20% of this month’s limit. What they cost is a guess. Further ones stand in the books and no longer count toward the limit, so customers aren’t stopped by them. Compare the month with Google’s own bill."]] : []),
  ] as [string, string][]) for (const to of platformOwners()) await send(ctx, to, title, `${text}\n\nOpen Admin: ${link}`, { html: letter({ title, art: "credit", peek: text, body: p(text) + button("Open Admin", link) }) });
}
/** Every minute: the month's total, and a word to the owner when a line is crossed. */
export const addUpMonth = internalMutation({ args: {}, handler: async (ctx) => { await addUp(ctx); await warnLow(ctx); await warnListening(ctx); } });
/** What has to be there before strangers may sign up. */
const missing = (s: Doc<"settings"> | null) => [!selling() && ("polar" as const), !siteKey() && ("bot" as const), !s?.key && ("claude" as const), !process.env.RESEND_API_KEY && ("mail" as const)].filter((x) => x !== false);
export const signUpOpen = async (ctx: QueryCtx | MutationCtx) => Boolean((await ctx.db.query("settings").first())?.openSignUp);
export const setSignUp = internalMutation({
  args: { token: v.string(), open: v.boolean() },
  handler: async (ctx, { token, open }) => {
    const me = await platformOwner(ctx, token);
    if (open && missing(await ctx.db.query("settings").first()).length) fail("not_ready", "Something people need is missing still. Admin says what, under Invites.");
    await change(ctx, me.user._id, { openSignUp: open });
    await note(ctx, `climbOS staff (${me.user.email}) ${open ? "opened sign-up to everyone" : "made climbOS invite only"}`, { user: me.user._id });
  },
});
export const setMonthLimit = internalMutation({
  args: { token: v.string(), dollars: v.number() },
  handler: async (ctx, { token, dollars }) => {
    const me = await platformOwner(ctx, token);
    if (!Number.isFinite(dollars) || dollars < 1 || dollars > 100_000) fail("invalid", "Use an amount from $1 to $100,000.");
    await change(ctx, me.user._id, { monthLimit: Math.round(dollars * DOLLAR), warned: undefined });
    await note(ctx, `climbOS staff (${me.user.email}) set the monthly limit at Anthropic to $${Math.round(dollars * 100) / 100}`, { user: me.user._id });
  },
});

/** What the packages bring today, for the public website and for a top-up. */
export const prices = internalQuery({
  args: {}, returns: v.object({ packs: v.array(v.object({ price: v.number(), credits: v.number() })) }),
  handler: async (ctx) => { const profit = (await ctx.db.query("settings").first())?.prices?.profit; return { packs: PACKS.map((price) => ({ price, credits: creditsOf(price, profit) })) }; },
});
/** What the owner asked for on 2026-12-28: offered until a profit is chosen. */
const ASKED = 20;
/**
 * For Admin's Prices page: how each package is made up with this profit, or the one in use, the profits before it, and the bills that come every month.
 * Worked out here, because what goes into a credit stands in no page's code: anybody can download that.
 */
export const pricing = internalQuery({
  args: { token: v.string(), profit: v.optional(v.number()) },
  handler: async (ctx, { token, profit }) => {
    await onlyOwner(ctx, token);
    const s = await ctx.db.query("settings").first(), now = s?.prices, tries = Math.min(PROFIT.most, Math.max(PROFIT.least, profit ?? now?.profit ?? ASKED));
    return {
      profit: now?.profit ?? null, since: now?.at ?? null, before: now?.before ?? [], bills: s?.bills ?? [],
      /** With the profit that was asked about. */ tries, ...PROFIT, packs: PACKS.map((price) => ({ ...madeOf(price, tries), today: creditsOf(price, now?.profit) })),
      /** What one credit costs climbOS and what a thousand requests take of the servers, in dollars; what a foreign card adds, in percent. */ credit: CREDIT / 2 / DOLLAR, servers: (SERVER * 1000) / DOLLAR, abroad: ABROAD * 100,
    };
  },
});
/** Packages bought from now on bring what this profit leaves. Credits people have keep their worth, and a checkout that is open brings what it said. */
export const setProfit = internalMutation({
  args: { token: v.string(), profit: v.number() }, returns: v.null(),
  handler: async (ctx, { token, profit }) => {
    const me = await platformOwner(ctx, token);
    if (!Number.isFinite(profit) || profit < PROFIT.least || profit > PROFIT.most) fail("invalid", `Use a profit from ${PROFIT.least} to ${PROFIT.most} percent.`);
    const now = (await ctx.db.query("settings").first())?.prices, next = Math.round(profit * 10) / 10;
    if (now?.profit === next) return null;
    await change(ctx, me.user._id, { prices: { profit: next, at: Date.now(), before: [{ profit: now?.profit ?? null, until: Date.now() }, ...(now?.before ?? [])].slice(0, 20) } });
    await note(ctx, `climbOS staff (${me.user.email}) set the profit on packages to ${next}%`, { user: me.user._id });
    return null;
  },
});
const BILLS = 20;
export const setBills = internalMutation({
  args: { token: v.string(), bills: v.array(v.object({ name: v.string(), cents: v.number() })) }, returns: v.null(),
  handler: async (ctx, { token, bills }) => {
    const me = await platformOwner(ctx, token), list = bills.map((b) => ({ name: b.name.trim().slice(0, 60), cents: Math.round(b.cents) }));
    if (list.length > BILLS || list.some((b) => !b.name || !Number.isSafeInteger(b.cents) || b.cents < 0 || b.cents > 10_000_000)) fail("invalid", "Give each bill a name and an amount up to $100,000.");
    await change(ctx, me.user._id, { bills: list });
    await note(ctx, `climbOS staff (${me.user.email}) changed the monthly bills to $${(list.reduce((n, b) => n + b.cents, 0) / 100).toFixed(2)}`, { user: me.user._id });
    return null;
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

/**
 * One-off: people used to be written by Haiku. Moves every team (and climbOS's own row) whose stored choice for people is still Haiku to Opus, and leaves any other choice alone.
 * Safe to run again. On production: `npx convex run models:peopleToOpus '{"cursor":null}' --prod`
 */
export const peopleToOpus = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }) => {
    if (!cursor) {
      const row = await ctx.db.query("settings").first();
      if (row?.use?.people === haiku) await ctx.db.patch(row._id, { use: { ...row.use, people: opus } });
    }
    const page = await ctx.db.query("teams").paginate({ cursor, numItems: size ?? 100 });
    for (const team of page.page) if (team.use?.people === haiku) await ctx.db.patch(team._id, { use: { ...team.use, people: opus } });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.models.peopleToOpus, { cursor: page.continueCursor, size });
  },
});
