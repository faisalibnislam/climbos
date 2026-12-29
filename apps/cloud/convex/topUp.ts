// Buys a credit pack when a team runs low, with the card Polar saved at an earlier purchase.
// https://polar.sh/docs/features/off-session-charges: make a draft order, then finalize it, which charges the card.
// Credit is added only by Polar's signed webhook. Until it arrives the same order is used again, so a lost answer can't charge twice.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { member, note, proved } from "./access";
import { products, selling } from "./credits";
import { env, fail, MINUTE } from "./lib";
import { button, letter, p, smallLink } from "./letters";
import { send } from "./mail";
import { CREDIT, DOLLAR, saysCredits, sold } from "./money";
import { raise, settled } from "./alerts";
import { dayOf } from "./days";
import { runningLow } from "./models";

const month = (at: number) => new Date(at).toISOString().slice(0, 7);
const page = () => `${process.env.SITE_URL ?? "https://climbos.app"}/app/settings/credits`;

async function polar(path: string, body?: object) {
  const r = await fetch(`${process.env.POLAR_API ?? "https://api.polar.sh"}/v1${path}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${env("POLAR_TOKEN")}`, "content-type": "application/json", "polar-version": "2026-10" }, body: body && JSON.stringify(body),
  }).catch(() => null);
  return { status: r?.status ?? 0, data: ((await r?.json().catch(() => null)) ?? null) as Record<string, unknown> | null };
}

/** Called after each charge. Does nothing unless the team asked for it and the month has room. */
export async function topUpIfLow(ctx: MutationCtx, team: Doc<"teams">) {
  const t = team.topUp, now = Date.now();
  if (!t?.on || !selling() || team.deletedAt || t.problem || team.balance >= t.below || (t.waitUntil ?? 0) > now) return;
  if (await runningLow(ctx)) return;
  // An order on its way was counted when it was made. The month's limit is about money paid, not about the credits it brought.
  if (!t.order) {
    const start = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
    const bought = (await ctx.db.query("orders").withIndex("by_team", (q) => q.eq("team", team._id).gte("at", start)).take(500)).filter((o) => o.auto).reduce((n, o) => n + (o.price ?? o.credit / DOLLAR) * DOLLAR, 0);
    if (bought + t.pack * DOLLAR > t.monthLimit) {
      if (t.full === month(now)) return;
      await ctx.db.patch(team._id, { topUp: { ...t, full: month(now) } });
      const person = await ctx.db.get(t.by);
      if (person) await send(ctx, person.email, "climbOS stopped topping up for this month", `${team.name} is low on credit and has reached its monthly limit of $${t.monthLimit / DOLLAR} for automatic top-ups.\n\nBuy a package or raise the limit: ${page()}`, { html: letter({ title: "Automatic top-ups have stopped", art: "credit", peek: `${team.name} reached its limit for this month.`, body: p(`${team.name} is low on credit and has reached its monthly limit of $${t.monthLimit / DOLLAR} for automatic top-ups.`) + button("Buy a package or raise the limit", page()) }) });
      return;
    }
  }
  await ctx.db.patch(team._id, { topUp: { ...t, waitUntil: now + 15 * MINUTE } });
  await ctx.scheduler.runAfter(0, internal.topUp.charge, { team: team._id });
}

/** Tries again for every team that is low: one that had to wait, for a pause, Polar or a new month, may have nothing left, so no test of its own would ask. */
export const look = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("teams").withIndex("by_topup", (q) => q.eq("topUp.on", true)).paginate({ cursor: args.cursor ?? null, numItems: 100 });
    for (const team of page.page) await topUpIfLow(ctx, team);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.topUp.look, { cursor: page.continueCursor });
  },
});

export const charge = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, args): Promise<void> => {
    const t: Doc<"teams">["topUp"] | null = await ctx.runQuery(internal.topUp.current, args);
    if (!t?.on) return;
    const trouble = async (problem: string, payUrl?: string) => { await ctx.runMutation(internal.topUp.trouble, { ...args, problem, payUrl }); };
    let order = t.order;
    if (!order) {
      if (!sold(t.pack)) return await trouble(`The $${t.pack} package isn’t sold any more. Choose another one for automatic top-up.`);
      const product = products()[String(t.pack)], customer = await polar(`/customers/external/${t.by}`);
      if (customer.status === 0 || customer.status >= 500) return; // tried again after the wait
      if (!product || typeof customer.data?.id !== "string") return await trouble("climbOS couldn’t find your saved card. Buy a package to save one.");
      const brings: number = (await ctx.runQuery(internal.models.prices, {})).packs.find((p) => p.price === t.pack)!.credits;
      const made = await polar("/orders/", { customer_id: customer.data.id, product_id: product, description: `${saysCredits(brings * CREDIT)} for climbOS, bought automatically`, metadata: { team: args.team, auto: "yes", credits: String(brings) } });
      if (made.status === 0 || made.status >= 500) return;
      if (made.status >= 400 || typeof made.data?.id !== "string") { console.error("polar draft", made.status); return await trouble("The payment service didn’t accept the order. Buy a package yourself for now."); }
      order = made.data.id;
      // Another try got there first: this draft is left unpaid.
      if (!(await ctx.runMutation(internal.topUp.drafted, { ...args, order }))) return;
    }
    const paid = await polar(`/orders/${encodeURIComponent(order)}/finalize`, {});
    if (paid.status === 402) {
      const org = process.env.POLAR_ORG;
      return await trouble("Your bank didn’t accept the payment, or wants you to confirm it.", org ? `https://polar.sh/${encodeURIComponent(org)}/portal/orders/${encodeURIComponent(order)}/pay` : undefined);
    }
    if (paid.status === 403 || paid.status === 404 || paid.status === 422) { console.error("polar finalize", paid.status); return await trouble("Automatic top-up isn’t available right now. Buy a package yourself for now."); }
    // Paid, or paid before (412), or no answer. The webhook says which.
  },
});
export const current = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, args) => { const team = await ctx.db.get(args.team); return team && !team.deletedAt ? (team.topUp ?? null) : null; } });
async function patch(ctx: MutationCtx, id: Id<"teams">, change: Partial<NonNullable<Doc<"teams">["topUp"]>>) {
  const team = await ctx.db.get(id);
  if (team?.topUp) await ctx.db.patch(id, { topUp: { ...team.topUp, ...change } });
  return team;
}
export const drafted = internalMutation({ args: { team: v.id("teams"), order: v.string() }, handler: async (ctx, args): Promise<boolean> => {
  const t = (await ctx.db.get(args.team))?.topUp;
  if (!t?.on || (t.order && t.order !== args.order)) return false;
  await patch(ctx, args.team, { order: args.order });
  return true;
} });
export const trouble = internalMutation({
  args: { team: v.id("teams"), problem: v.string(), payUrl: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const team = await patch(ctx, args.team, { problem: args.problem, payUrl: args.payUrl, waitUntil: undefined }), person = team?.topUp && (await ctx.db.get(team.topUp.by));
    if (team) await raise(ctx, { kind: "payment", key: `payment:${args.team}:${team.topUp?.order ?? dayOf(Date.now())}`, team: args.team, text: `Automatic top-up failed: ${args.problem}` });
    if (team && person) await send(ctx, person.email, "climbOS couldn’t top up your credit", `${args.problem}\n\n${args.payUrl ? `Pay for it here: ${args.payUrl}\n\n` : ""}Automatic top-up for ${team.name} waits until you try again: ${page()}`, { html: letter({ title: "We couldn’t top up your credit", art: "credit", peek: args.problem, body: p(args.problem) + p(`Automatic top-up for ${team.name} waits until you try again.`) + (args.payUrl ? button("Pay for it", args.payUrl) : "") + (args.payUrl ? smallLink("Or open your", "credit page", page()) : button("Try again", page())) }) });
  },
});
/** Polar says an order was paid. */
export async function topUpPaid(ctx: MutationCtx, id: Id<"teams">, order: string) {
  const t = (await ctx.db.get(id))?.topUp;
  await settled(ctx, id, "payment");
  if (t?.order === order) await patch(ctx, id, { order: undefined, waitUntil: undefined, problem: undefined, payUrl: undefined });
}

// Settings. Only the owner, having just typed an authenticator code, can let climbOS charge the card.

export const allowed = internalMutation({ args: { token: v.string(), team: v.id("teams") }, handler: async (ctx, args) => { await proved(ctx, args.token); return (await member(ctx, args.token, args.team, "owner")).user._id; } });
export const set = internalAction({
  args: { token: v.string(), team: v.id("teams"), pack: v.number(), below: v.number(), monthLimit: v.number() },
  handler: async (ctx, args) => {
    const user: Id<"users"> = await ctx.runMutation(internal.topUp.allowed, { token: args.token, team: args.team });
    if (!sold(args.pack)) fail("invalid", "Choose one of the packages.");
    if (args.monthLimit < args.pack * DOLLAR || args.monthLimit > 2000 * DOLLAR) fail("invalid", "The monthly limit has to fit at least one package, up to $2,000.");
    if (args.below < 100 * CREDIT || args.below > 50_000 * CREDIT) fail("invalid", "Choose from 100 to 50,000 credits.");
    if (!selling()) fail("not_ready", "Automatic top-up isn’t set up yet. Contact climbOS support.");
    const cards = await polar(`/customers/external/${user}/payment-methods`), items = (cards.data?.items ?? []) as { type?: string }[];
    if (cards.status !== 404 && cards.status !== 200) fail("payment", "The payment service couldn’t be reached. Try again in a minute.");
    if (!items.length) fail("no_card", "Buy one package first. Your card is saved at checkout, and automatic top-up uses it.");
    await ctx.runMutation(internal.topUp.save, args);
  },
});
export const save = internalMutation({
  args: { token: v.string(), team: v.id("teams"), pack: v.number(), below: v.number(), monthLimit: v.number() },
  handler: async (ctx, { token, team: id, ...next }) => {
    const { team, user } = await member(ctx, token, id, "owner"), t = team.topUp;
    // An order that hasn't been paid stays, and so does the wait of one being made, so neither can be made twice.
    // It belongs to the card and the package it was made for: a new owner, or another package, starts with an order of its own.
    const goesOn = t?.by === user._id && t.pack === next.pack;
    const topUp = { ...next, on: true, by: user._id, order: goesOn ? t.order : undefined, waitUntil: goesOn && !t.problem ? t.waitUntil : undefined };
    await ctx.db.patch(team._id, { topUp });
    await note(ctx, `Turned on automatic top-up: the $${next.pack} package when fewer than ${saysCredits(next.below)} are left, at most $${next.monthLimit / DOLLAR} a month`, { team: team._id, user: user._id });
    await topUpIfLow(ctx, { ...team, topUp });
  },
});
export const stop = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "owner");
    await patch(ctx, team._id, { on: false, problem: undefined, payUrl: undefined });
    await note(ctx, "Turned off automatic top-up", { team: team._id, user: user._id });
  },
});
/** After a declined payment: tries the same order again. */
export const again = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "owner");
    if (!team.topUp?.on) fail("invalid", "Automatic top-up is off.");
    if (!team.topUp.problem) return; // nothing failed, so one may be under way
    const topUp = { ...team.topUp, problem: undefined, payUrl: undefined, waitUntil: undefined };
    await ctx.db.patch(team._id, { topUp });
    await topUpIfLow(ctx, { ...team, topUp });
  },
});
