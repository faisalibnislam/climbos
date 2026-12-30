// The ledger, and the gate in front of every call to Claude.
// The books always balance: balance = sum(ledger.amount) - sum(usage.charge).
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { budget, some } from "./bodies";
import { DESK } from "@climbos/engine/desk-parts";
import { caller, FINISH, limit, member, note } from "./access";
import { DAY, env, fail, MINUTE, unseal } from "./lib";
import { GUESSES, listenOf, monthLimit, SEALED_FOR, runningLow, warnLow } from "./models";
import { charge, cost, CREDIT, creditsOf, LISTENERS, MODELS, PACKS, promised, saysCredits, sold } from "./money";
import { addTo, guessedIn, listeningNow, monthNow, roomy, spentIn } from "./months";
import { freeHold } from "./listen";
import { job, usage } from "./schema";
import { payer } from "./teams";
import { topUpIfLow, topUpPaid } from "./topUp";
import { dayOf, tally, tallyCall, untally } from "./days";
import { raise } from "./alerts";

/** Adds one line to the ledger. A repeated ref changes nothing. */
export async function post(ctx: MutationCtx, entry: { team: Id<"teams">; ref: string; kind: Doc<"ledger">["kind"]; amount: number; note: string; by?: Id<"users"> }) {
  if (!Number.isSafeInteger(entry.amount)) throw new Error("Amounts are whole micro-dollars");
  if (await ctx.db.query("ledger").withIndex("by_ref", (q) => q.eq("ref", entry.ref)).unique()) return false;
  const team = await ctx.db.get(entry.team);
  if (!team) throw new Error("No such team");
  await ctx.db.insert("ledger", { ...entry, at: Date.now() });
  await ctx.db.patch(team._id, { balance: team.balance + entry.amount });
  return true;
}

export const history = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const entries = await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(50);
    const room = budget(), runs = await some(room, ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc"), 50);
    const low = await runningLow(ctx), profit = await profitNow(ctx);
    return {
      balance: team.balance, held: team.held, packs: PACKS.map((price) => ({ price, credits: creditsOf(price, profit) })), /** Nobody can buy until Polar is set up. */ buying: selling() && !low, /** Claude's budget runs low, so nobody can buy for now. */ paused: selling() && low,
      topUp: team.topUp ? { on: team.topUp.on, pack: team.topUp.pack, below: team.topUp.below, monthLimit: team.topUp.monthLimit, problem: team.topUp.problem ?? null, payUrl: team.topUp.payUrl ?? null } : null,
      entries: entries.map((e) => ({ kind: e.kind, amount: e.amount, note: e.note, at: e.at })),
      runs: runs.filter((r) => r.charged > 0 && !r.house).map((r) => ({ uuid: r.uuid, host: r.host, charged: r.charged, at: r.date })),
      /** There are older tests than these. */ more: room.more,
    };
  },
});
export const balance = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    return { balance: team.balance, held: team.held };
  },
});

// The gate

/** How long Claude holds what it was sent, after the last call that read it. */
const HOLDS = 5 * MINUTE;
/**
 * What to set aside for a call of a Mac's, which says itself how much of it Claude holds. That is believed only up to what this test's calls of the last
 * minutes really wrote to Claude's cache or read from it, or a changed app could have less set aside than its calls take, and pass its limit.
 */
function believed(run: Doc<"runs">, { model, estimate, reads }: { model: string; estimate: number; reads?: { held?: number; whole?: number } }): number {
  if (!reads?.held || !reads.whole || !(reads.whole > estimate)) return estimate;
  const c = run.cached, known = c && c.model === model && Date.now() - c.at < HOLDS ? c.tokens : 0;
  return reads.whole - (reads.whole - estimate) * Math.min(1, known / reads.held);
}
/** What a visitor's question on a Mac shows of Claude's cache, in the tokens that `estimate` counts in. The largest of the last minutes stays: whoever is asked about an earlier part takes nothing out of it. */
function cachedBy(run: Doc<"runs">, hold: Doc<"holds">, model: string, used: { input: number; cacheRead: number; cacheWrite: number }): Pick<Doc<"runs">, "cached"> {
  const kept = used.cacheRead + used.cacheWrite, c = run.cached;
  if (run.place !== "mac" || !hold.input || !kept) return {};
  const tokens = hold.input * (kept / (kept + used.input));
  const larger = c && c.model === model && c.tokens > tokens && Date.now() - c.at < HOLDS;
  // Reading it keeps it for another while. Nearly all is all: each person's own words beside it differ in length.
  if (larger) return tokens >= c.tokens * 0.9 ? { cached: { ...c, at: Date.now() } } : {};
  return { cached: { model, tokens, at: Date.now() } };
}
/**
 * Sets money aside before a call. `estimate` is a cautious guess at its Claude cost.
 * Answers with the key to use when the team has its own, or why the call must wait.
 */
export const reserve = internalMutation({
  args: {
    /** A person or program, for what isn’t a test; or the lease of a test. */
    by: v.union(v.object({ token: v.string(), team: v.id("teams"), /** What the person is doing, so the calls show as one action. */ act: v.optional(v.object({ id: v.string(), label: v.string(), kind: v.string() })) }), v.object({ lease: v.string() })),
    run: v.union(v.string(), v.null()), ref: v.string(), model: v.string(), estimate: v.number(),
    /** The report may go past the run's limit: the person chose to finish, and the visits are paid for. */
    pastLimit: v.boolean(),
    job: v.optional(job),
    /** Of a visitor's question: the tokens it sends, as guessed for `estimate`. When it says that Claude holds some of them already, how many, and the estimate without that. */
    reads: v.optional(v.object({ input: v.number(), held: v.optional(v.number()), whole: v.optional(v.number()) })),
  },
  handler: async (ctx, args) => {
    // One of Google's models listens and does nothing else, and only it listens.
    const listens = args.job === "listen";
    if (!Object.hasOwn(listens ? LISTENERS : MODELS, args.model) || (listens && !("lease" in args.by))) fail("invalid", "That model isn’t available.");
    if (!Number.isFinite(args.estimate) || args.estimate < 0) fail("invalid", "Bad estimate.");
    const run = args.run ? await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.run!)).unique() : null;
    let team: Doc<"teams"> | null, person: Id<"users"> | undefined;
    // A chat app plays these on the person's own plan. climbOS never calls Claude for them, whoever asks. A chat app can't hear either, so listening is climbOS's.
    if (run?.source === "chat" && !listens) fail("chat", "A chat app plays this test, so climbOS doesn’t call Claude for it.");
    if ("lease" in args.by) {
      if (!run || run.lease !== args.by.lease) fail("lost_lease", "Another runner has this test.");
      team = await ctx.db.get(run.team);
      person = run.by;
    } else {
      const who = await caller(ctx, args.by.token, args.by.team, "runs:write", undefined, late(args.by.act?.kind) ? FINISH : 0);
      team = who.team;
      person = who.user?._id;
      if (args.run) fail("not_found", "That test isn’t running.");
      // Writing visitors, questions to them and translations have no run. Keep them to what a person could ask for.
      // A review asks up to twelve times, with what comes after its advice, and critics are asked questions, so 60 reviews an hour have a count of their own and leave the rest alone. So do the desk tools, and the Design council, where ten may sit and a guide walks a flow on two devices.
      const kind = args.by.act?.kind;
      if (late(kind)) await limit(ctx, `${kind === "critics" || kind === "council" ? kind : "desk"}:${team._id}`, kind === "critics" ? 900 : kind === "council" ? 1800 : 420, 60 * MINUTE); else await limit(ctx, `write:${team._id}`, 120, 60 * MINUTE);
    }
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    const used = (await ctx.db.query("holds").withIndex("by_ref", (q) => q.eq("ref", args.ref)).unique()) ?? (await ctx.db.query("usage").withIndex("by_ref", (q) => q.eq("ref", args.ref)).unique());
    if (used) fail("invalid", "Use a new ref for each call.");
    const owner = await ctx.db.get(team.owner);
    if (!owner || owner.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");

    const pays = await payer(ctx, team, person, !listens), spend = Math.ceil(run?.place === "mac" ? believed(run, args) : args.estimate);
    // Everyone's limits and tests count credits, also when climbOS or the team's own key pays and none are taken.
    const mac = run?.place === "mac" && !listens, counted = charge(spend, !mac);
    if (pays === "credit" && (team.balance <= 0 || team.balance - team.held < counted)) return { ok: false as const, reason: "credit" as const };
    if (run && !args.pastLimit && run.charged + run.held + counted > run.limit) return { ok: false as const, reason: "limit" as const };
    const settings = pays === "key" ? null : await ctx.db.query("settings").first(), month = pays === "key" ? undefined : listens ? listeningNow() : monthNow();
    if (month) {
      // The last part of the budget is for tests that run, so nothing else starts in it.
      if (!("lease" in args.by) && (await runningLow(ctx))) return { ok: false as const, reason: "month" as const };
      const most = (listens ? listenOf(settings).monthLimit : monthLimit(settings)) - spend, now = (await roomy(ctx, month, most)) ? null : await spentIn(ctx, month);
      // When Google hangs, guesses about what it may bill mustn't stop every customer: past their part of the limit they only stand in the books.
      const guessed = now && listens && now.cost + now.held > most ? ((await spentIn(ctx, guessedIn(month)))?.cost ?? 0) - listenOf(settings).monthLimit * GUESSES : 0;
      if (now && now.cost + now.held - Math.max(0, guessed) > most) return { ok: false as const, reason: "month" as const };
      if (!now && most < 0) return { ok: false as const, reason: "month" as const };
      await addTo(ctx, month, 0, spend);
    }

    await ctx.db.insert("holds", { team: team._id, run: run?._id, ref: args.ref, amount: counted, customKey: pays === "key", house: pays === "climbos" || undefined, job: args.job, ...(mac && args.reads ? { input: args.reads.input } : {}), ...("act" in args.by && args.by.act ? { act: args.by.act.id.slice(0, 80), label: args.by.act.label.slice(0, 160), kind: args.by.act.kind.slice(0, 20) } : {}), by: person, month, cost: month ? spend : undefined, expiresAt: Date.now() + 35 * MINUTE }); // a reply may stream for 30
    if (pays === "credit") await ctx.db.patch(team._id, { held: team.held + counted });
    if (run) await ctx.db.patch(run._id, { held: run.held + counted });
    // Google's key never leaves Convex: whoever listens there reads it itself (listen.ts), and a runner or a Mac that asks gets none.
    if (listens) return { ok: true as const, key: null, own: false };
    const key = pays === "key" ? await unseal(team.customKey!.sealed, team._id) : settings?.key ? await unseal(settings.key.sealed, SEALED_FOR) : null;
    return { ok: true as const, key, /** The team's own key, not climbOS's. */ own: pays === "key" };
  },
});

/** What goes on after its answer: a review, a design review, a brief being drafted and the desk tools. An app’s hour may end meanwhile. */
const late = (kind: string | undefined) => kind === "critics" || kind === "council" || DESK.some((d) => d.act === kind);

async function release(ctx: MutationCtx, hold: Doc<"holds">) {
  await ctx.db.delete(hold._id);
  if (hold.month) await addTo(ctx, hold.month, 0, -(hold.cost ?? 0));
  if (!hold.customKey && !hold.house) {
    const team = await ctx.db.get(hold.team);
    if (team) await ctx.db.patch(team._id, { held: Math.max(0, team.held - hold.amount) });
  }
  const run = hold.run ? await ctx.db.get(hold.run) : null;
  if (run) await ctx.db.patch(run._id, { held: Math.max(0, run.held - hold.amount) });
}

/**
 * Charges what the call really cost and frees the rest. `usage: null` when the call failed and cost nothing. `lost` is what answers cost that nobody could use,
 * and `guessed` what a request likely cost that got no answer: climbOS pays for both. `cut` is such a guess for a request the team itself broke off. The team
 * pays for that, as for an answer of Claude's that broke off, and never more than was set aside.
 */
const settled = { ref: v.string(), model: v.string(), usage: v.union(usage, v.null()), lost: v.optional(usage), guessed: v.optional(usage), cut: v.optional(usage) };
export async function settleHold(ctx: MutationCtx, args: ObjectType<typeof settled>) {
  const hold = await ctx.db.query("holds").withIndex("by_ref", (q) => q.eq("ref", args.ref)).unique();
  if (!hold) return null; // settled already, or the hold ran out and the call is ours to pay
  await release(ctx, hold);
  // Its visitors' steps keep no server of climbOS's busy. Listening for it does.
  const mac = (hold.run && hold.job !== "listen" && (await ctx.db.get(hold.run))?.place === "mac") || undefined;
  for (const [name, used] of [["lost", args.lost], ["guessed", args.guessed]] as const) {
    if (!used) continue;
    const spent = cost(args.model, used), row = { team: hold.team, cost: spent, charge: 0, customKey: hold.customKey, house: hold.house, lost: true, job: hold.job, mac }, run = hold.run ? await ctx.db.get(hold.run) : null;
    if (hold.month) { await addTo(ctx, hold.month, spent, 0); if (name === "guessed") await addTo(ctx, guessedIn(hold.month), spent, 0); }
    await ctx.db.insert("usage", { ...row, run: hold.run, ref: `${args.ref}:${name}`, model: args.model, ...used, act: hold.act, label: hold.label, kind: hold.kind, by: hold.by, at: Date.now() });
    await tallyCall(ctx, row);
    if (run) await ctx.db.patch(run._id, { cost: (run.cost ?? 0) + spent });
  }
  const used = args.usage ?? args.cut;
  if (!used) return null;
  const spent = cost(args.model, used), counted = args.usage ? charge(spent, !mac) : Math.min(charge(spent, !mac), hold.amount), free = hold.customKey || hold.house, paid = free ? 0 : counted;
  if (hold.month) { await addTo(ctx, hold.month, spent, 0); if (hold.job !== "listen" && !(await roomy(ctx, hold.month, monthLimit(await ctx.db.query("settings").first())))) await warnLow(ctx); }
  await ctx.db.insert("usage", { team: hold.team, run: hold.run, ref: args.ref, model: args.model, ...used, cost: spent, charge: paid, customKey: hold.customKey, house: hold.house, job: hold.job, mac, act: hold.act, label: hold.label, kind: hold.kind, by: hold.by, at: Date.now() });
  await tallyCall(ctx, { team: hold.team, cost: spent, charge: paid, customKey: hold.customKey, house: hold.house, job: hold.job, mac });
  const team = await ctx.db.get(hold.team);
  if (team && paid) { await ctx.db.patch(team._id, { balance: team.balance - paid }); await topUpIfLow(ctx, { ...team, balance: team.balance - paid }); }
  const run = hold.run ? await ctx.db.get(hold.run) : null;
  if (run) await ctx.db.patch(run._id, { charged: run.charged + counted, cost: (run.cost ?? 0) + spent, ...(hold.house ? { house: true } : {}), ...(args.usage ? cachedBy(run, hold, args.model, args.usage) : {}) });
  return { charged: counted, total: (run?.charged ?? 0) + counted };
}
export const settle = internalMutation({ args: settled, handler: settleHold });

/**
 * Gives back what listening took for a test that ended because the rest couldn't be listened to. climbOS keeps the cost, and a second time finds nothing.
 * What the team has had back already, when the test ended by climbOS's fault before (`giveBack` in runs.ts), stays as it is. Says what the test has cost besides.
 */
export const unheard = internalMutation({
  args: { uuid: v.string(), lease: v.string() },
  returns: v.object({ charged: v.number() }),
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.lease !== args.lease) fail("lost_lease", "Another runner has this test.");
    let back = 0, counted = 0, refunded = 0;
    // Such a refund is of everything paid until then.
    for (const e of await ctx.db.query("ledger").withIndex("by_ref", (q) => q.gte("ref", `unplayed:${run.uuid}`).lt("ref", `unplayed:${run.uuid};`)).take(100)) refunded = Math.max(refunded, e._creationTime);
    // Listening comes before anybody visits, so few calls stand before the last of it.
    for (const u of await ctx.db.query("usage").withIndex("by_run", (q) => q.eq("run", run._id)).take(200)) {
      if (u.job !== "listen" || u.lost || u._creationTime < refunded) continue;
      await untally(ctx, u);
      await ctx.db.patch(u._id, { charge: 0, lost: true });
      back += u.charge; counted += charge(u.cost);
    }
    const team = await ctx.db.get(run.team);
    if (team && back) await ctx.db.patch(team._id, { balance: team.balance + back });
    const charged = Math.max(0, run.charged - counted);
    if (counted) await ctx.db.patch(run._id, { charged });
    return { charged };
  },
});

export const expireHolds = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const h of await ctx.db.query("holds").withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now())).take(100)) await (h.job === "listen" ? freeHold(ctx, h) : release(ctx, h));
  },
});

// Buying credit with Polar

type Products = Record<string, string>; // "10": Polar product id
/** The profit the platform owner chose, or null for the packages from before there was a choice. */
export const profitNow = async (ctx: QueryCtx | MutationCtx) => (await ctx.db.query("settings").first())?.prices?.profit ?? null;
/** Nobody can buy until Polar is set up. */
export const selling = () => Boolean(process.env.POLAR_TOKEN && PACKS.every((p) => products()[String(p)]));
export const products = () => JSON.parse(process.env.POLAR_PRODUCTS ?? "{}") as Products;

export const buyer = internalMutation({
  args: { token: v.string(), team: v.id("teams"), pack: v.number() },
  handler: async (ctx, args) => {
    // Admins spend credit; only the owner buys it.
    const { team, user } = await member(ctx, args.token, args.team, "owner");
    if (await runningLow(ctx)) fail("paused", "Buying credits is paused for a short while. Try again later. The credits you have stay.");
    await limit(ctx, `buy:${team._id}`, 20, 60 * MINUTE);
    return { team: team._id, user: user._id, email: user.email, credits: creditsOf(args.pack, await profitNow(ctx)) };
  },
});

/** Opens a Polar checkout for one pack. Card details are typed on Polar's page, never here. */
export const checkout = internalAction({
  args: { token: v.string(), team: v.id("teams"), pack: v.number() },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const product = products()[String(args.pack)];
    if (!sold(args.pack)) fail("invalid", "Choose one of the packages.");
    if (!product || !selling()) fail("not_ready", "Buying credit isn’t set up yet. Contact climbOS support.");
    const who = await ctx.runMutation(internal.credits.buyer, { token: args.token, team: args.team, pack: args.pack });
    const site = process.env.SITE_URL ?? "https://climbos.app";
    const response = await fetch(`${process.env.POLAR_API ?? "https://api.polar.sh"}/v1/checkouts/`, {
      method: "POST",
      headers: { authorization: `Bearer ${env("POLAR_TOKEN")}`, "content-type": "application/json" },
      body: JSON.stringify({ products: [product], /* The person, not the team: their card must not stay with a team they hand over, and one address is one customer at Polar. */ external_customer_id: who.user, customer_email: who.email, /* What the page promised: prices may change before the payment comes. */ metadata: { team: who.team, credits: String(who.credits) }, success_url: `${site}/app/settings/credits?paid=1` }),
    });
    const body = (await response.json().catch(() => null)) as { url?: string } | null;
    if (!response.ok || !body?.url?.startsWith("https://")) { console.error("polar checkout", response.status); fail("payment", "The payment page couldn’t be opened. Try again in a minute."); }
    return { url: body.url };
  },
});

/** Money that came in and couldn't be turned into credits: an unknown team or product. Someone paid, so the owner hears of it at once. */
const lost = (ctx: MutationCtx, order: string, paid: number) => raise(ctx, { kind: "order", key: `order:${order}`, text: `Polar order ${order} of $${(paid / 100).toFixed(2)} is paid, but its team or package isn’t known here. Find it in Polar, then give the credits by hand or refund it.`, mail: "A payment brought no credits" });
/** Adds or takes back credit for a Polar order. The HTTP route has checked the signature. */
export const polarOrder = internalMutation({
  args: { order: v.string(), product: v.string(), team: v.string(), paid: v.number(), refunded: v.number(), isPaid: v.boolean(), auto: v.optional(v.boolean()), /** What its checkout promised. */ credits: v.optional(v.number()) },
  handler: async (ctx, args) => {
    let row = await ctx.db.query("orders").withIndex("by_order", (q) => q.eq("order", args.order)).unique();
    if (!row && args.isPaid) {
      const pack = Object.entries(products()).find(([, id]) => id === args.product)?.[0];
      const teamId = ctx.db.normalizeId("teams", args.team);
      const team = teamId ? await ctx.db.get(teamId) : null;
      if (!pack || !team || team.deletedAt) return void (await lost(ctx, args.order, args.paid));
      const credit = promised(args.credits, Number(pack), await profitNow(ctx)) * CREDIT;
      if (!credit) return void (await lost(ctx, args.order, args.paid));
      const id = await ctx.db.insert("orders", { order: args.order, team: team._id, credit, price: Number(pack), paid: args.paid, refunded: 0, auto: args.auto || undefined, at: Date.now() });
      await post(ctx, { team: team._id, ref: `polar:${args.order}`, kind: "purchase", amount: credit, note: `${saysCredits(credit)}${args.auto ? ", bought automatically" : ""}` });
      await topUpPaid(ctx, team._id, args.order);
      await tally(ctx, { orders: 1, paid: args.paid, sold: credit });
      row = (await ctx.db.get(id))!;
    }
    if (!row || args.refunded <= row.refunded) return;
    // A part refund takes back the same part of the credit.
    const share = (cents: number) => (row.paid > 0 ? Math.round(row.credit * Math.min(1, cents / row.paid)) : 0);
    const team = await ctx.db.get(row.team), there = team && !team.deletedAt;
    // A team that was erased has no credits to take back, but the money still went.
    if (team) await post(ctx, { team: row.team, ref: `polar:${args.order}:refund:${args.refunded}`, kind: "refund", amount: share(row.refunded) - share(args.refunded), note: "Refund" });
    await ctx.db.patch(row._id, { refunded: args.refunded });
    await tally(ctx, { refunded: args.refunded - row.refunded });
    await raise(ctx, { kind: "refund", key: `refund:${args.order}:${args.refunded}`, team: there ? row.team : undefined, text: `$${(args.refunded / 100).toFixed(2)} of $${(row.paid / 100).toFixed(2)} went back${there ? ", and the credits with it" : ". Its team was deleted"}.` });
  },
});

/** Takes the words off an erased team's lines in the books: they can name a person or a site. The amounts stay. */
export const unlabel = internalMutation({
  args: { team: v.id("teams"), cursor: v.union(v.string(), v.null()) }, returns: v.null(),
  handler: async (ctx, { team, cursor }) => {
    const page = await ctx.db.query("usage").withIndex("by_team", (q) => q.eq("team", team)).paginate({ cursor, numItems: 1000 });
    for (const u of page.page) if (u.label !== undefined) await ctx.db.patch(u._id, { label: undefined });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.credits.unlabel, { team, cursor: page.continueCursor });
    return null;
  },
});

/** Checks the books of every team that used something yesterday, and reports any that don't add up. */
export const reconcile = internalMutation({
  args: { day: v.optional(v.string()), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const day = args.day ?? dayOf(Date.now() - DAY), page = await ctx.db.query("spends").withIndex("by_used", (q) => q.eq("period", day)).paginate({ cursor: args.cursor ?? null, numItems: 200 });
    for (const s of page.page) await ctx.scheduler.runAfter(0, internal.credits.check, { team: s.team, cursor: null, sum: 0, until: Date.now() });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.credits.reconcile, { day, cursor: page.continueCursor });
  },
});
export const check = internalMutation({
  args: { team: v.id("teams"), cursor: v.union(v.string(), v.null()), sum: v.number(), until: v.number() },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("usage").withIndex("by_team", (q) => q.eq("team", args.team).lte("at", args.until)).paginate({ cursor: args.cursor, numItems: 4000 });
    const sum = args.sum + page.page.reduce((n, u) => n + u.charge, 0);
    if (!page.isDone) return void (await ctx.scheduler.runAfter(0, internal.credits.check, { ...args, cursor: page.continueCursor, sum }));
    const later = await ctx.db.query("usage").withIndex("by_team", (q) => q.eq("team", args.team).gt("at", args.until)).take(4000);
    const entries = await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", args.team)).take(4000);
    const team = await ctx.db.get(args.team);
    const expected = entries.reduce((n, e) => n + e.amount, 0) - sum - later.reduce((n, u) => n + u.charge, 0);
    if (team && team.balance !== expected) {
      console.error("BOOKS", args.team, team.balance, expected);
      await note(ctx, `The balance is ${team.balance} but the entries add up to ${expected}`, { team: args.team });
    }
  },
});
