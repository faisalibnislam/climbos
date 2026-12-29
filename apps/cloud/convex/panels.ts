// A panel: a fixed group of people for one website, who remember its earlier tests. Its people never change once saved.
// Each finished test leaves one line per person (`panelNotes`). The lines go with the test they came from, and everything goes with the website or the team.
import { cut } from "./cut";
import { getDocumentSize, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, member } from "./access";
import { full } from "./bodies";
import { fail, normHost, text } from "./lib";
import { needsAddress } from "./named";
import { LEAST_PANEL, MEMORY_LENGTH, MOST_MEMORIES, MOST_PANEL } from "./panelRules";

/** Panels a team can have, retired ones included. */
const MOST_PANELS = 300;
const MOST_PEOPLE_SIZE = 200_000;
/** Convex uses the ids as the keys of what `start` returns: plain ASCII, not starting with $ or _. */
const PERSON_ID = /^(?![$_])[\x21-\x7e]{1,80}$/;

async function panelOf(ctx: QueryCtx, team: Id<"teams">, id: Id<"panels">) {
  const panel = await ctx.db.get(id);
  if (!panel || panel.team !== team) fail("not_found", "That panel doesn’t exist.");
  return panel;
}
/** The website's panel in use, or null. */
const inUse = (ctx: QueryCtx, team: Id<"teams">, host: string) =>
  ctx.db.query("panels").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", normHost(host)).eq("retiredAt", undefined)).first();

/** Refuses what isn't a panel's people, and counts them. They are stored exactly as they came. */
function countPeople(json: string): number {
  const unread = (): never => fail("invalid", "Those people can’t be read.");
  if (json.length > MOST_PEOPLE_SIZE || new TextEncoder().encode(json).byteLength > MOST_PEOPLE_SIZE) unread();
  let list: unknown;
  try { list = JSON.parse(json); } catch { return unread(); }
  if (!Array.isArray(list)) return unread();
  if (list.length < LEAST_PANEL || list.length > MOST_PANEL) fail("invalid", `A panel has ${LEAST_PANEL} to ${MOST_PANEL} people.`);
  const ids = new Set<string>();
  for (const p of list as unknown[]) {
    const id = p && typeof p === "object" && !Array.isArray(p) ? (p as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !PERSON_ID.test(id) || ids.has(id)) return unread();
    ids.add(id);
  }
  return ids.size;
}

/** Makes a website's panel. A website has one in use at a time. */
export const create = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), name: v.string(), people: v.string() },
  returns: v.id("panels"),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), host = normHost(args.host);
    if (!host || host.length > 253) fail("invalid", "Choose a website first.");
    needsAddress(host, "A panel");
    const name = text(args.name, "The panel’s name", 60), size = countPeople(args.people);
    if (await inUse(ctx, team._id, host)) fail("taken", "This website already has a panel. Retire it first.");
    if (await full(ctx.db.query("panels").withIndex("by_team_host", (q) => q.eq("team", team._id)), MOST_PANELS)) fail("invalid", "Your team has as many panels as climbOS keeps. Delete a website you don’t need first.");
    return await ctx.db.insert("panels", { team: team._id, host, name, people: args.people, size, by: user._id, at: Date.now() });
  },
});

/** Bytes of tests one question about a panel may open. The row that crosses it and one more are still read, and Convex lets a query read 16 MB. */
const MOST_READ = 12_000_000;
/** The panel's tests, newest first, until `rows` of them or enough bytes have been read. `left.more` says whether older ones were left out. */
async function* testsOf(ctx: QueryCtx, panel: Id<"panels">, rows: number, before = Infinity, left = { more: false }) {
  let seen = 0, read = 0;
  for await (const run of ctx.db.query("runs").withIndex("by_panel", (q) => q.eq("panel", panel).lt("_creationTime", before)).order("desc")) {
    if (seen >= rows || read > MOST_READ) { left.more = true; return; }
    seen++;
    read += getDocumentSize(run);
    yield run;
  }
}
const finished = (r: Doc<"runs">) => r.status === "finished" && !r.deletedAt;

/** The website's panel in use, how many finished tests it has and when the last one was. It counts the newest 200, fewer when their reports are very large: `more` says there are older ones it didn't count. */
export const ofHost = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  returns: v.union(v.null(), v.object({ id: v.id("panels"), name: v.string(), size: v.number(), at: v.number(), tests: v.number(), last: v.union(v.number(), v.null()), more: v.boolean() })),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read"), panel = await inUse(ctx, team._id, args.host);
    if (!panel) return null;
    const left = { more: false };
    let tests = 0, last: number | null = null;
    for await (const run of testsOf(ctx, panel._id, 200, Infinity, left)) if (finished(run)) { tests++; last ??= run.date; }
    return { id: panel._id, name: panel.name, size: panel.size, at: panel.at, tests, last, more: left.more };
  },
});

/** What a test with the panel starts from: its people as saved, and what each remembers, oldest first. Whoever may start a test asks. */
export const start = internalQuery({
  args: { token: v.string(), team: v.id("teams"), panel: v.id("panels") },
  returns: v.object({ host: v.string(), name: v.string(), people: v.string(), remembers: v.record(v.string(), v.array(v.string())) }),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write"), panel = await panelOf(ctx, team._id, args.panel);
    if (panel.retiredAt) fail("invalid", "This panel is retired. Make a new one.");
    const known = await Promise.all(idsOf(panel).map(async (person) => {
      const notes = await ctx.db.query("panelNotes").withIndex("by_panel_person", (q) => q.eq("panel", panel._id).eq("person", person)).order("desc").take(MOST_MEMORIES);
      return [person, notes.reverse().map((n) => n.line)] as const;
    }));
    return { host: panel.host, name: panel.name, people: panel.people, remembers: Object.fromEntries(known.filter(([, lines]) => lines.length)) };
  },
});

/** Ends a panel. Its people and what they remember stay with it, and the website may have a new one. */
export const retire = internalMutation({
  args: { token: v.string(), team: v.id("teams"), panel: v.id("panels") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), panel = await panelOf(ctx, team._id, args.panel);
    if (!panel.retiredAt) await ctx.db.patch(panel._id, { retiredAt: Date.now() });
    return null;
  },
});

/** The panel's finished test of the same type before this one, to say what changed. It looks at the newest 50. A test with a trial condition is never compared, in either place. */
export const previous = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That report doesn’t exist.");
    if (!run.panel || run.condition) return null;
    for await (const old of testsOf(ctx, run.panel, 50, run._creationTime)) if (finished(old) && !old.condition && old.subject === run.subject) return old.uuid;
    return null;
  },
});

// For runs.ts, projects.ts and teams.ts

const idsOf = (panel: Doc<"panels">) => (JSON.parse(panel.people) as { id: string }[]).map((p) => p.id);

/** Refuses a panel of another team or website, a retired one, and one in a comparison. */
export async function checkPanel(ctx: QueryCtx, id: Id<"panels">, team: Id<"teams">, host: string, compares: boolean) {
  const panel = await ctx.db.get(id);
  if (!panel || panel.team !== team || panel.host !== normHost(host) || panel.retiredAt || compares) fail("invalid", "This panel can’t be used for this test.");
}

/** One line of plain text. The cut never leaves half a character, which Convex would refuse. */
const oneLine = (line: string) => cut(line.replace(/[\p{Cc}\u2028\u2029\s]+/gu, " ").trim(), MEMORY_LENGTH).trim();
/** Keeps what each person of a panel remembers of a finished test, once. What can't be kept is left out: it never costs a finished test its report. */
export async function keepMemories(ctx: MutationCtx, run: Doc<"runs">, memories: { person: string; line: string }[]) {
  const panel = run.panel && !run.deletedAt ? await ctx.db.get(run.panel) : null;
  if (!panel || (await ctx.db.query("panelNotes").withIndex("by_run", (q) => q.eq("run", run.uuid)).first())) return;
  const left = new Set(idsOf(panel)), at = Date.now();
  for (const m of memories) {
    const line = oneLine(m.line);
    // Each person once, so there are never more than the panel has people.
    if (line && left.delete(m.person)) await ctx.db.insert("panelNotes", { panel: panel._id, person: m.person, run: run.uuid, at, line });
  }
}

/** Erases what panels remember of these tests: up to 100 of them now, the rest right after. */
export async function forgetMemories(ctx: MutationCtx, runs: string[]) {
  for (const run of runs.slice(0, 100)) for (const n of await ctx.db.query("panelNotes").withIndex("by_run", (q) => q.eq("run", run)).take(MOST_PANEL)) await ctx.db.delete(n._id);
  if (runs.length > 100) await ctx.scheduler.runAfter(0, internal.panels.forget, { runs: runs.slice(100) });
}
export const forget = internalMutation({
  args: { runs: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { runs }) => { await forgetMemories(ctx, runs); return null; },
});

/** Erases a deleted team's panels a piece at a time. True once none are left. */
export async function erasePanels(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> {
  const panel = await ctx.db.query("panels").withIndex("by_team_host", (q) => q.eq("team", team)).first();
  if (!panel) return true;
  await erasePiece(ctx, panel);
  return false;
}
/** Up to 1,000 of a panel's memories, and the panel itself with the last of them. */
async function erasePiece(ctx: MutationCtx, panel: Doc<"panels">) {
  const notes = await ctx.db.query("panelNotes").withIndex("by_panel_person", (q) => q.eq("panel", panel._id)).take(1000);
  for (const n of notes) await ctx.db.delete(n._id);
  if (notes.length < 1000) await ctx.db.delete(panel._id);
}

/** Whether someone else made one of the website's panels, in use or retired. */
export async function othersPanel(ctx: QueryCtx, team: Id<"teams">, host: string, me: Id<"users">) {
  const of = () => ctx.db.query("panels");
  return Boolean((await of().withIndex("by_maker", (q) => q.eq("team", team).eq("host", host).lt("by", me)).first()) ?? (await of().withIndex("by_maker", (q) => q.eq("team", team).eq("host", host).gt("by", me)).first()));
}
/** A deleted website's panels: none can be used from now on, and they are erased right after with all they remember. */
export async function dropPanels(ctx: MutationCtx, team: Id<"teams">, host: string, now: number) {
  const panel = await inUse(ctx, team, host);
  if (panel) await ctx.db.patch(panel._id, { retiredAt: now });
  if (panel || (await retiredBy(ctx, team, host, now))) await ctx.scheduler.runAfter(0, internal.panels.eraseSite, { team, host, before: now });
}
/** Only panels retired by then, so one made for the same website since is safe. */
const retiredBy = (ctx: QueryCtx, team: Id<"teams">, host: string, before: number) =>
  ctx.db.query("panels").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host).gt("retiredAt", 0).lte("retiredAt", before)).first();
export const eraseSite = internalMutation({
  args: { team: v.id("teams"), host: v.string(), before: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const panel = await retiredBy(ctx, args.team, args.host, args.before);
    if (!panel) return null;
    await erasePiece(ctx, panel);
    await ctx.scheduler.runAfter(0, internal.panels.eraseSite, args);
    return null;
  },
});
