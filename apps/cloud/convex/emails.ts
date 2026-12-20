// Email verification: lists of addresses, what each check found, and what it costs.
// A list's whole price is set aside when it starts. Every saved result takes its price, or nothing when there was no answer, and frees the rest.
import { v } from "convex/values";
import { isFreeOfCharge, judge, keyOf, KEPT_DAYS, MOST, notAnAddress, parse, type Reason, type Verdict } from "@climbos/email";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit } from "./access";
import { announce } from "./hooks";
import { DAY, fail, MINUTE, randomToken } from "./lib";
import { EMAIL } from "./money";
import { emailReason, emailVerdict } from "./schema";
import { topUpIfLow } from "./topUp";

const PIECE = 1000, TRIES = 5, LEASE = 10 * MINUTE;
/** `turn` of a list with nothing waiting. */
const NEVER = Number.MAX_SAFE_INTEGER;
export const isOpen = () => process.env.EMAIL_CHECKS === "on";
/** For the public pages, which only offer email verification once it works. */
export const available = internalQuery({ args: {}, handler: async () => isOpen() });
const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) };

export const shape = (l: Doc<"emailLists">) => ({
  uuid: l.uuid, name: l.name, single: l.single, source: l.source, status: l.status, total: l.total, done: l.done, counts: l.counts, charged: l.charged, date: l.date, finishedAt: l.finishedAt ?? null, deletesAt: l.date + KEPT_DAYS * DAY,
});
const shapeRow = (r: Doc<"emails">, uuid?: string) => ({
  id: r._id, list: uuid ?? null, email: r.email, verdict: r.verdict ?? null, reasons: r.reasons, suggestion: r.suggestion ?? null, disposable: r.disposable, role: r.role, free: r.free, acceptsAll: r.acceptsAll ?? null, mx: r.mx, at: r.at ?? null,
});

async function listOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, uuid: string) {
  const l = await ctx.db.query("emailLists").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!l || l.team !== team || l.deletedAt) fail("not_found", "That list doesn’t exist.");
  return l;
}
async function setAside(ctx: MutationCtx, team: Doc<"teams">, checks: number) {
  const amount = checks * EMAIL;
  if (amount && team.balance - team.held < amount) {
    const left = Math.max(0, Math.floor((team.balance - team.held) / EMAIL));
    fail("credit", checks === 1 ? "There’s no credit left for this check. Buy a pack first." : `Your credit covers ${left.toLocaleString("en-US")} of these ${checks.toLocaleString("en-US")} checks. Buy a pack, or send a shorter list.`);
  }
  await ctx.db.patch(team._id, { held: team.held + amount });
  return amount;
}
async function free(ctx: MutationCtx, l: Doc<"emailLists">) {
  const team = l.held ? await ctx.db.get(l.team) : null;
  if (team) await ctx.db.patch(team._id, { held: Math.max(0, team.held - l.held) });
}

export const create = internalMutation({
  args: { ...who, uuid: v.string(), source: v.union(v.literal("web"), v.literal("api"), v.literal("mcp")), name: v.string(), single: v.boolean(), addresses: v.array(v.string()), key: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "emails:write");
    if (!isOpen()) fail("not_ready", "Email verification isn’t open yet.");
    const key = args.key?.slice(0, 200);
    if (key) { const old = await ctx.db.query("emailLists").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", key)).first(); if (old) return shape(old); }
    if (!/^[0-9a-f-]{36}$/.test(args.uuid)) fail("invalid", "Bad id.");
    await limit(ctx, `emails:${team._id}`, 120, MINUTE, "More than 120 checks or lists in a minute. Wait a moment, then try again.");
    // The same address twice is checked and paid for once.
    const seen = new Map<string, string>();
    for (const a of args.addresses) { const t = a.trim().slice(0, 320), k = keyOf(parse(t)?.email ?? t); if (t && !seen.has(k)) seen.set(k, t); }
    const all = [...seen.values()];
    if (!all.length) fail("invalid", "Add at least one email address.");
    if (all.length > MOST) fail("invalid", `A list can have ${MOST.toLocaleString("en-US")} addresses. This one has ${all.length.toLocaleString("en-US")}.`);
    if (args.single && all.length !== 1) fail("invalid", "Check one address at a time, or send a list.");
    const owner = await ctx.db.get(team.owner);
    if (!owner || owner.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");
    const held = await setAside(ctx, team, all.filter((a) => parse(a)).length), now = Date.now();
    const id = await ctx.db.insert("emailLists", {
      team: team._id, uuid: args.uuid, by: user?._id, source: args.source, single: args.single, name: (args.single ? all[0]! : args.name.trim()).slice(0, 120) || "Pasted addresses", key,
      status: "checking", total: all.length, done: 0, counts: { deliverable: 0, risky: 0, undeliverable: 0, unknown: 0 }, charged: 0, held, turn: NEVER, date: now,
    });
    for (let i = 0; i < all.length; i += PIECE) await ctx.db.insert("emailPieces", { list: id, from: i, addresses: all.slice(i, i + PIECE) });
    // One address is ready at once. A long list becomes rows a piece at a time.
    if (all.length <= PIECE) await unpack(ctx, id); else await ctx.scheduler.runAfter(0, internal.emails.load, { list: id });
    return shape((await ctx.db.get(id))!);
  },
});

async function unpack(ctx: MutationCtx, list: Id<"emailLists">) {
  const l = await ctx.db.get(list), piece = await ctx.db.query("emailPieces").withIndex("by_list", (q) => q.eq("list", list)).first();
  if (!l || l.deletedAt || !piece) return false;
  let broken = 0;
  for (const [i, text] of piece.addresses.entries()) {
    const a = parse(text), common = { list, team: l.team, n: piece.from + i, email: a?.email ?? text, until: 0, tries: 0 };
    if (a) await ctx.db.insert("emails", { ...common, state: "waiting", reasons: [], disposable: false, role: false, free: false, mx: [] });
    else { broken++; await ctx.db.insert("emails", { ...common, state: "done", verdict: notAnAddress.verdict, reasons: notAnAddress.reasons, disposable: false, role: false, free: false, mx: [], at: Date.now() }); }
  }
  await ctx.db.delete(piece._id);
  const waiting = piece.addresses.length > broken;
  await progress(ctx, l, { undeliverable: broken }, 0, waiting && l.status === "checking" ? (l.single ? 0 : Date.now()) : undefined);
  return true;
}
export const load = internalMutation({
  args: { list: v.id("emailLists") },
  handler: async (ctx, { list }) => { if (await unpack(ctx, list)) await ctx.scheduler.runAfter(0, internal.emails.load, { list }); },
});

/** Adds results to a list's counts, and ends it when the last one is in. */
async function progress(ctx: MutationCtx, l: Doc<"emailLists">, more: Partial<Record<Verdict, number>>, spent: { charged: number; freed: number } | 0, turn?: number) {
  const counts = { ...l.counts };
  for (const [k, n] of Object.entries(more)) counts[k as Verdict] += n;
  const done = counts.deliverable + counts.risky + counts.undeliverable + counts.unknown, over = done >= l.total;
  const next = { ...l, counts, done, charged: l.charged + (spent ? spent.charged : 0), held: l.held - (spent ? spent.freed : 0), ...(over ? { status: "finished" as const, finishedAt: Date.now(), turn: NEVER } : turn === undefined ? {} : { turn }) };
  // Nothing stays set aside for a list that is done.
  if (over && next.held) { await free(ctx, next); next.held = 0; }
  await ctx.db.replace(l._id, next);
  if (over && !l.single) await announce(ctx, l.team, "emails.finished", { id: l.uuid, name: l.name, total: l.total, ...counts });
}

// What people and programs see

export const lists = internalQuery({
  args: { ...who, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "emails:read");
    const rows = await ctx.db.query("emailLists").withIndex("by_team", (q) => q.eq("team", team._id).eq("single", false)).order("desc").take(Math.min(200, Math.max(1, args.limit ?? 100)));
    return { open: isOpen(), lists: rows.filter((l) => !l.deletedAt).map(shape) };
  },
});
export const get = internalQuery({
  args: { ...who, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "emails:read"), l = await listOf(ctx, team._id, args.uuid);
    const row = l.single ? await ctx.db.query("emails").withIndex("by_list", (q) => q.eq("list", l._id)).first() : null;
    return { ...shape(l), row: row && shapeRow(row, l.uuid) };
  },
});
/** Addresses of one list, or everything the team has checked, newest first. */
export const rows = internalQuery({
  args: { ...who, uuid: v.union(v.string(), v.null()), verdict: v.optional(emailVerdict), text: v.optional(v.string()), cursor: v.union(v.string(), v.null()), count: v.number() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "emails:read"), list = args.uuid === null ? null : await listOf(ctx, team._id, args.uuid), { verdict } = args, text = args.text?.trim();
    const page = { cursor: args.cursor, numItems: Math.min(1000, Math.max(1, Math.floor(args.count))) }, table = ctx.db.query("emails");
    const found = text
      ? await table.withSearchIndex("by_email", (q) => { const s = q.search("email", text.slice(0, 320)).eq("team", team._id), one = list ? s.eq("list", list._id) : s; return verdict ? one.eq("verdict", verdict) : one; }).paginate(page)
      : await (list
        ? verdict ? table.withIndex("by_list_verdict", (q) => q.eq("list", list._id).eq("verdict", verdict)) : table.withIndex("by_list", (q) => q.eq("list", list._id))
        : (verdict ? table.withIndex("by_team_verdict", (q) => q.eq("team", team._id).eq("verdict", verdict).gt("at", 0)) : table.withIndex("by_team", (q) => q.eq("team", team._id).gt("at", 0))).order("desc")).paginate(page);
    const names = new Map<Id<"emailLists">, Doc<"emailLists"> | null>();
    if (!list) for (const id of new Set(found.page.map((r) => r.list))) names.set(id, await ctx.db.get(id));
    const shown = found.page.filter((r) => list || (r.at && names.get(r.list) && !names.get(r.list)!.deletedAt));
    return { rows: shown.map((r) => { const l = list ?? names.get(r.list)!; return { ...shapeRow(r, l.uuid), from: l.single ? null : l.name }; }), cursor: found.isDone ? null : found.continueCursor };
  },
});

export const control = internalMutation({
  args: { ...who, uuid: v.string(), command: v.union(v.literal("stop"), v.literal("resume")) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "emails:write"), l = await listOf(ctx, team._id, args.uuid);
    if (args.command === "stop" && l.status === "checking") { await free(ctx, l); await ctx.db.patch(l._id, { status: "stopped", held: 0, turn: NEVER }); }
    if (args.command === "resume" && l.status === "stopped") {
      if (!isOpen()) fail("not_ready", "Email verification isn’t open yet.");
      await ctx.db.patch(l._id, { status: "checking", held: await setAside(ctx, team, l.total - l.done), turn: Date.now() });
    }
    return shape((await ctx.db.get(l._id))!);
  },
});
export const remove = internalMutation({
  args: { ...who, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "emails:write"), l = await listOf(ctx, team._id, args.uuid);
    await free(ctx, l);
    await ctx.db.patch(l._id, { deletedAt: Date.now(), status: l.status === "finished" ? "finished" : "stopped", held: 0, turn: NEVER });
    await ctx.scheduler.runAfter(0, internal.emails.erase, { list: l._id });
  },
});

/** Deletes a list's addresses, then the list. False while some are left. What it cost stays in the books. */
export async function eraseList(ctx: MutationCtx, l: Doc<"emailLists">) {
  if (!l.deletedAt) { await free(ctx, l); await ctx.db.patch(l._id, { deletedAt: Date.now(), status: "stopped", held: 0, turn: NEVER }); }
  for (const p of await ctx.db.query("emailPieces").withIndex("by_list", (q) => q.eq("list", l._id)).take(20)) await ctx.db.delete(p._id);
  const some = await ctx.db.query("emails").withIndex("by_list", (q) => q.eq("list", l._id)).take(PIECE);
  for (const r of some) await ctx.db.delete(r._id);
  if (some.length === PIECE) return false;
  await ctx.db.delete(l._id);
  return true;
}
export const erase = internalMutation({
  args: { list: v.id("emailLists") },
  handler: async (ctx, { list }) => { const l = await ctx.db.get(list); if (l && !(await eraseList(ctx, l))) await ctx.scheduler.runAfter(0, internal.emails.erase, { list }); },
});
/** Addresses are other people's details. They are kept for 90 days. */
export const eraseOld = internalMutation({
  args: {},
  handler: async (ctx) => {
    const l = await ctx.db.query("emailLists").withIndex("by_date", (q) => q.lt("date", Date.now() - KEPT_DAYS * DAY)).first();
    if (!l) return;
    await eraseList(ctx, l);
    await ctx.scheduler.runAfter(0, internal.emails.eraseOld, {});
  },
});

// The runner

/** Single checks first, then rows of the list that has waited longest, so a long list doesn't hold up the others. */
export const claim = internalMutation({
  args: { most: v.number() },
  handler: async (ctx, args) => {
    const now = Date.now(), lease = randomToken(12), taken: { id: Id<"emails">; email: string; single: boolean }[] = [];
    const take = async (l: Doc<"emailLists">, most: number) => {
      if ((await ctx.db.get(l.team))?.deletedAt) return void (await ctx.db.patch(l._id, { turn: NEVER }));
      const some = await ctx.db.query("emails").withIndex("by_state", (q) => q.eq("list", l._id).eq("state", "waiting")).take(most);
      for (const r of some) { await ctx.db.patch(r._id, { state: "taken", lease, until: now + LEASE, tries: r.tries + 1 }); taken.push({ id: r._id, email: r.email, single: l.single }); }
      await ctx.db.patch(l._id, { turn: some.length < most ? NEVER : now });
    };
    for (const l of await ctx.db.query("emailLists").withIndex("by_turn", (q) => q.eq("status", "checking").eq("single", true).lt("turn", NEVER)).take(5)) await take(l, 1);
    const most = Math.min(50, Math.floor(args.most));
    if (most > 0) { const l = await ctx.db.query("emailLists").withIndex("by_turn", (q) => q.eq("status", "checking").eq("single", false).lt("turn", NEVER)).first(); if (l) await take(l, most); }
    return taken.length ? { lease, rows: taken } : null;
  },
});

/** Puts rows back for another try, or calls them unknown after too many. */
async function giveBack(ctx: MutationCtx, rows: Doc<"emails">[]) {
  const lists = new Map<Id<"emailLists">, number>();
  for (const r of rows) {
    const spent = r.tries >= TRIES;
    if (spent) { const a = parse(r.email)!; await ctx.db.patch(r._id, { state: "done", lease: undefined, until: 0, at: Date.now(), ...kept(judge(a, { verdict: "unknown", reasons: ["unclear"], acceptsAll: null, mx: [] })) }); }
    else await ctx.db.patch(r._id, { state: "waiting", lease: undefined, until: 0 });
    lists.set(r.list, (lists.get(r.list) ?? 0) + (spent ? 1 : 0));
  }
  for (const [id, gone] of lists) {
    const l = await ctx.db.get(id);
    if (l && !l.deletedAt) await settle(ctx, l, gone ? (await Promise.all(rows.filter((r) => r.list === id && r.tries >= TRIES).map((r) => ctx.db.get(r._id)))).map((r) => ({ verdict: r!.verdict!, reasons: r!.reasons as Reason[], cost: 0 })) : [], l.status === "checking" ? (l.single ? 0 : Date.now()) : undefined);
  }
}
const kept = (j: ReturnType<typeof judge>) => ({ verdict: j.verdict, reasons: j.reasons, suggestion: j.suggestion ?? undefined, disposable: j.disposable, role: j.role, free: j.free, acceptsAll: j.acceptsAll ?? undefined, mx: j.mx.slice(0, 5).map((m) => m.slice(0, 253)) });

/** Charges for results and counts them. A stopped list has nothing set aside, so its last results are free. */
async function settle(ctx: MutationCtx, l: Doc<"emailLists">, results: { verdict: Verdict; reasons: Reason[]; cost: number }[], turn?: number) {
  const paid = results.filter((r) => !isFreeOfCharge(r)).length, freed = Math.min(l.held, results.length * EMAIL), charged = l.status === "checking" ? Math.min(freed, paid * EMAIL) : 0, cost = results.reduce((n, r) => n + r.cost, 0);
  const more: Partial<Record<Verdict, number>> = {};
  for (const r of results) more[r.verdict] = (more[r.verdict] ?? 0) + 1;
  if (charged || cost) await ctx.db.insert("usage", { team: l.team, ref: `email:${l.uuid}:${randomToken(9)}`, model: "email", input: results.length, output: 0, cacheRead: 0, cacheWrite: 0, cost, charge: charged, customKey: false, at: Date.now() });
  const team = await ctx.db.get(l.team);
  if (team && (freed || charged)) {
    const next = { ...team, balance: team.balance - charged, held: Math.max(0, team.held - freed) };
    await ctx.db.patch(team._id, { balance: next.balance, held: next.held });
    if (charged) await topUpIfLow(ctx, next);
  }
  await progress(ctx, l, more, { charged, freed }, turn);
}

export const save = internalMutation({
  args: {
    lease: v.string(), back: v.array(v.id("emails")),
    results: v.array(v.object({ id: v.id("emails"), verdict: emailVerdict, reasons: v.array(emailReason), acceptsAll: v.union(v.boolean(), v.null()), mx: v.array(v.string()), disposable: v.boolean(), /** What the paid service took, in micro-dollars. */ cost: v.number() })),
  },
  handler: async (ctx, args) => {
    const mine = async (id: Id<"emails">) => { const r = await ctx.db.get(id); return r && r.state === "taken" && r.lease === args.lease ? r : null; };
    const groups = new Map<Id<"emailLists">, { verdict: Verdict; reasons: Reason[]; cost: number }[]>();
    for (const { id, cost, ...found } of args.results) {
      const r = await mine(id); // saved already, or someone else has it
      if (!r) continue;
      const j = judge(parse(r.email)!, found);
      await ctx.db.patch(r._id, { state: "done", lease: undefined, until: 0, at: Date.now(), ...kept(j) });
      groups.set(r.list, [...(groups.get(r.list) ?? []), { verdict: j.verdict, reasons: j.reasons, cost: Math.max(0, Math.round(cost)) }]);
    }
    for (const [id, results] of groups) { const l = await ctx.db.get(id); if (l && !l.deletedAt) await settle(ctx, l, results); }
    await giveBack(ctx, (await Promise.all(args.back.map(mine))).filter((r) => r !== null));
  },
});
/** A runner that went away loses its rows. */
export const reclaim = internalMutation({
  args: {},
  handler: async (ctx) => { await giveBack(ctx, await ctx.db.query("emails").withIndex("by_until", (q) => q.eq("state", "taken").lt("until", Date.now())).take(300)); },
});
