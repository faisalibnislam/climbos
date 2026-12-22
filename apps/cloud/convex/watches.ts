// Competitor watches: a schedule that tests a competitor's site once a month and notes what is new. It spends without anyone looking, so it
// starts once a month at most, under a limit a person typed, and turns itself off when the limit, the team's credit or the site refuses.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member, membership } from "./access";
import { LEAST_WATCHERS, MOST_WATCHERS } from "./audiences";
import { budget, firstOf, some } from "./bodies";
import { cut } from "./cut";
import { folderOf } from "./folders";
import { checkUrl } from "./hooks";
import { DAY, fail, randomToken } from "./lib";
import { send } from "./mail";
import { DOLLAR } from "./money";
import { AGENT, begin, changed, letter, MOST, points, readPage, shown, site } from "./schedules";
import { every, runKind, runStatus } from "./schema";
import { fineLimit } from "./studies";

export const MOST_WATCHES = 10;
/** What the runner says when a site refuses automated visits, word for word: it ends the watch. */
export const REFUSES = "This site refuses automated visits, so climbOS didn’t test it.";
const LISTED = 24;
const or = <T extends Parameters<typeof v.union>[0]>(of: T) => v.union(of, v.null());

/** The arguments of `schedules.create` that a watch has, with a name. It runs once a month, never signed in, for one group. The web server has checked `setup`. */
export const create = internalMutation({
  args: {
    token: v.string(), team: v.id("teams"), name: v.string(), url: v.string(), host: v.string(), setup: v.string(), visitors: v.number(), kind: runKind,
    /** Anything but "month" is refused. */ every,
    /** For each month's test. It has no default: without one the watch is refused. */ limit: v.optional(v.number()),
    /** The first start. The browser works it out, so the hour is the person's own. */ firstAt: v.number(),
    drop: v.number(), folder: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const { team, user } = await member(ctx, args.token, args.team), now = Date.now(), name = cut(args.name.replace(/\s+/g, " ").trim(), 80), limit = args.limit;
    if (!name) fail("invalid", "Give the competitor a name.");
    if (args.every !== "month") fail("invalid", "A watch runs once a month.");
    if (limit === undefined || !fineLimit(limit)) fail("invalid", "Set a spending limit for each month’s test.");
    if (args.kind !== "full") fail("invalid", "A watch runs a full test.");
    if (!Number.isInteger(args.visitors) || args.visitors < LEAST_WATCHERS || args.visitors > MOST_WATCHERS) fail("invalid", `A watch takes ${LEAST_WATCHERS} to ${MOST_WATCHERS} people.`);
    checkUrl(args.url.replace(/^http:/, "https:"));
    const all = await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST);
    if (all.filter((s) => s.watch).length >= MOST_WATCHES) fail("invalid", `A team can watch ${MOST_WATCHES} competitors.`);
    if (all.length >= MOST) fail("invalid", `A team can have ${MOST} schedules.`);
    let asked: Record<string, unknown>;
    try { asked = JSON.parse(args.setup) as Record<string, unknown>; } catch { return fail("invalid", "That test can’t be read."); }
    if (args.setup.length > 700_000 || !asked || typeof asked !== "object") fail("invalid", "That test can’t be read.");
    if (asked.subject) fail("invalid", "A watch tests a website.");
    // Someone else's site: visitors only look, signed out, with nothing to fill in, and leave when the site refuses. Whatever was sent.
    const { goal: _, condition: __, confirm: ___, ...rest } = asked, setup = JSON.stringify({ ...rest, mode: "motivation", task: "", signedIn: false, polite: true, spendLimit: limit / DOLLAR });
    return await ctx.db.insert("schedules", {
      team: team._id, by: user._id, host: args.host, url: args.url, folder: args.folder ? (await folderOf(ctx, team._id, args.folder))._id : undefined, kind: "full", setup, visitors: args.visitors, limit, every: "month", on: true,
      nextAt: Math.min(now + 32 * DAY, Math.max(now, args.firstAt)), drop: points(args.drop), hook: randomToken(24), createdAt: now, watch: { name },
    });
  },
});

/** The team's watches. */
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.array(v.object({
    id: v.string(), name: v.string(), host: v.string(), url: v.string(), on: v.boolean(), nextAt: v.number(), limit: v.number(), visitors: v.number(),
    note: or(v.string()), noteAt: or(v.number()), /** The site refuses automated visits, so the watch ended. */ refused: v.boolean(), problem: or(v.string()), /** Who set it up. */ by: v.string(),
    /** Its last three tests, the oldest first. */ grades: v.array(v.object({ uuid: v.string(), score: or(v.number()), date: v.number() })),
  })),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const rows = (await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)), room = budget(), out = [];
    for (const s of rows) if (s.watch) {
      const own = await some(room, ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id)).order("desc"), 12);
      out.push({
        id: s._id as string, name: s.watch.name, host: s.host, url: s.url, on: s.on, nextAt: s.nextAt, limit: s.limit, visitors: s.visitors,
        note: s.watch.note ?? null, noteAt: s.watch.noteAt ?? null, refused: s.watch.refused ?? false, problem: s.problem ?? null, by: (await ctx.db.get(s.by))?.name ?? "",
        grades: own.filter((r) => !r.deletedAt && r.status === "finished").slice(0, 3).map((r) => ({ uuid: r.uuid, score: r.score ?? null, date: r.date })).reverse(),
      });
    }
    return out;
  },
});

/** One watch's tests, the newest first and 24 at most: those it started and those people added. */
export const tests = internalQuery({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  returns: v.array(v.object({
    uuid: v.string(), host: v.string(), date: v.number(), status: runStatus, subject: or(v.string()), title: or(v.string()), score: or(v.number()), headline: or(v.string()),
    visitors: v.number(), done: v.number(), /** The watch started it. */ scheduled: v.boolean(), /** What was new that month. */ note: or(v.string()),
  })),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), id = ctx.db.normalizeId("schedules", args.id), s = id && (await ctx.db.get(id));
    if (!s?.watch || s.team !== team._id) return fail("not_found", "That watch doesn’t exist.");
    const rows = await some(budget(), ctx.db.query("runs").withIndex("by_watch", (q) => q.eq("watch", s._id)).order("desc"), 2 * LISTED);
    return rows.filter((r) => !r.deletedAt).slice(0, LISTED).map((r) => ({
      uuid: r.uuid, host: r.host, date: r.date, status: r.status, subject: r.subject ?? null, title: r.title ?? null, score: r.score ?? null, headline: r.headline ?? null, visitors: r.visitors, done: r.done,
      scheduled: r.schedule === s._id, note: r.note ?? null,
    }));
  },
});

// The look at the home page, before each month's test

/** Whether robots.txt lets climbOS open a path: the group for climbOS, or else the one for everyone. The longest rule counts, and "allow" on a tie. */
export function allows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open = false; // still reading the agents of the last group
  for (const line of robots.slice(0, 500_000).split(/\r\n|\r|\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), value = m[2]!.trim();
    if (key === "user-agent") { if (!open) groups.push({ agents: [], rules: [] }); groups.at(-1)!.agents.push(value.toLowerCase()); open = true; continue; }
    open = false;
    if (groups.length && value) groups.at(-1)!.rules.push({ allow: key === "allow", path: value });
  }
  const own = groups.filter((g) => g.agents.includes("climbos")), rules = (own.length ? own : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules).filter((r) => fits(r.path, path));
  const longest = Math.max(0, ...rules.map((r) => r.path.length));
  return !rules.length || rules.some((r) => r.allow && r.path.length === longest);
}
/** A rule's path with its `*` and closing `$`. Read piece by piece, so a hostile file can't make it slow. */
function fits(rule: string, path: string) {
  const ends = rule.endsWith("$"), parts = (ends ? rule.slice(0, -1) : rule).split("*"), last = parts.length - 1;
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (const [n, part] of parts.entries()) {
    if (n === 0) continue;
    if (n === last && ends) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !ends || at === path.length;
}
const WAIT = 20_000;
/** Whether the site lets this address be opened. A robots.txt that is missing or can't be read forbids nothing. */
async function welcome(url: string): Promise<boolean> {
  const { origin, pathname, search } = new URL(url);
  try {
    const r = await fetch(`${origin}/robots.txt`, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(WAIT) });
    return !r.ok || allows(await r.text(), pathname + search);
  } catch { return true; }
}

/** Looks at the home page as a polite visitor, then starts the month's test. A site that refuses ends the watch before anything is spent. */
export const visit = internalAction({
  args: { id: v.id("schedules") }, returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const url = await ctx.runQuery(internal.watches.address, { id });
    if (!url) return null;
    let page: string | null = null, refused = false;
    try {
      const found = await readPage(url, { allowed: welcome, wait: WAIT });
      refused = found.refused; page = found.page;
    } catch { /* The test itself will say that the site can't be reached. */ }
    const words = page === null ? [] : shown(page);
    await ctx.runMutation(internal.watches.seen, { id, refused, ...(words.length >= 30 ? { words: words.join(" ") } : {}) });
    return null;
  },
});
/** The address to look at, or nothing when there is no test to start now. */
export const address = internalQuery({
  args: { id: v.id("schedules") }, returns: v.union(v.string(), v.null()),
  handler: async (ctx, { id }): Promise<string | null> => {
    const s = await ctx.db.get(id), team = s && (await ctx.db.get(s.team));
    return s?.on && s.watch && !s.watch.refused && team && !team.deletedAt ? s.url : null;
  },
});
export const seen = internalMutation({
  args: { id: v.id("schedules"), refused: v.boolean(), /** The words the home page shows. Missing when there are too few to compare. */ words: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { id, refused, words }) => {
    const s = await ctx.db.get(id);
    if (!s?.on || !s.watch) return null;
    if (refused) { await refuse(ctx, s); return null; }
    const wording = words !== undefined && s.print !== undefined ? changed(s.print.split(" "), words.split(" ")) : undefined;
    await begin(ctx, s, wording);
    if (words !== undefined && (await ctx.db.get(id))) await ctx.db.patch(id, { print: words });
    return null;
  },
});

// Stopping, and the note

/** Mails the person who set it up, for as long as they are in the team. */
async function tell(ctx: MutationCtx, s: Doc<"schedules">, subject: string, text: string) {
  const person = await ctx.db.get(s.by);
  if (person && (await membership(ctx, s.by, s.team))) await send(ctx, person.email, subject, text);
}
const pageOf = (id: Id<"schedules">) => `${site()}/app/schedules/${id}`;
async function refuse(ctx: MutationCtx, s: Doc<"schedules">) {
  if (!s.watch || s.watch.refused) return;
  await ctx.db.patch(s._id, { on: false, problem: undefined, watch: { ...s.watch, refused: true } });
  await tell(ctx, s, `climbOS stopped watching ${s.watch.name}`, `${s.watch.name}’s site refuses automated visits, so climbOS stopped watching it.\n\nIts earlier reports stay: ${pageOf(s._id)}`);
}
/** Turns a watch off and says why, once. */
export async function stopWatch(ctx: MutationCtx, s: Doc<"schedules">, why: string, link = pageOf(s._id)) {
  await ctx.db.patch(s._id, { on: false, problem: why });
  if (s.on) await tell(ctx, s, `climbOS stopped watching ${s.watch!.name}`, `${why}\n\nTurn it on again when you want it to go on: ${link}`);
}

/** After a watch's own test stopped, for good or for now: says what is new, a moment later, so it can never cost a report its place. */
export async function noteAfter(ctx: MutationCtx, run: Doc<"runs">): Promise<void> {
  if (run.watch && run.schedule === run.watch) await ctx.scheduler.runAfter(0, internal.watches.write, { run: run._id });
}
export const write = internalMutation({
  args: { run: v.id("runs") }, returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.run), s = run?.watch ? await ctx.db.get(run.watch) : null;
    if (!run || run.deletedAt || !s?.watch || run.schedule !== s._id) return null;
    if (run.status === "paused") {
      const why = { limit: `This month’s test paused at its $${(run.limit / DOLLAR).toFixed(2)} limit, so the watch is off.`, credit: "This month’s test paused because the team is out of credit, so the watch is off.", month: "This month’s test paused because climbOS has reached its limit for this month, so the watch is off.", owner: null }[run.pause ?? "owner"];
      if (why) await stopWatch(ctx, s, why, `${pageOf(s._id)}\n\nThe paused test waits for you: ${site()}/app/tests/${run.uuid}`);
      return null;
    }
    if (run.status === "failed" || run.status === "interrupted") {
      if (run.headline === REFUSES) await refuse(ctx, s);
      else if (s.on) await ctx.db.patch(s._id, { problem: cut(`The last test didn’t finish${run.headline ? `: ${run.headline}` : "."}`, 300) });
      return null;
    }
    if (run.status !== "finished" || run.note !== undefined) return null;
    const before = await firstOf(budget(3_000_000), ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id).lt("date", run.date)).order("desc"), 20, (r) => r.status === "finished" && !r.deletedAt);
    const note = before && before !== "cut" ? await whatChanged(ctx, run, before) : "First test, with simulated visitors. Next month’s note will say what changed.";
    await ctx.db.patch(run._id, { note });
    await ctx.db.patch(s._id, { watch: { ...s.watch, note, noteAt: run.date } });
    await tell(ctx, s, before ? `What changed at ${s.watch.name} this month` : `${s.watch.name}’s first test is ready`,
      `${note}\n\nThe report: ${site()}/app/tests/${run.uuid}\n\nSeen one of their newsletters or ads this month? Add it: ${pageOf(s._id)}\n\nSimulated visitors are good at finding problems. They don’t predict sales.`);
    return null;
  },
});
/** The site this month against the same site at its last test, from what the cloud already knows. */
async function whatChanged(ctx: QueryCtx, run: Doc<"runs">, before: Doc<"runs">): Promise<string> {
  const grade = (r: Doc<"runs">) => (r.score === undefined ? null : `${letter(r.score)} (${Math.round(r.score)})`), is = grade(run), was = grade(before);
  const then = run.date - before.date < 45 * DAY ? "last month" : `in ${new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(before.date)}`;
  const all = await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", run.team).eq("host", run.host)).take(500);
  const fresh = all.filter((p) => p.run === run.uuid && p.first === run.date).length;
  const gone = all.filter((p) => (p.missedAt === run.date && p.missed === 1) || (p.how === "measured" && p.state === "fixed" && p.changed === run.date)).length;
  return [
    is ? `Simulated visitors graded it ${is}${was ? `, was ${was} ${then}` : ""}.` : "Simulated visitors gave it no grade this time.",
    `${fresh ? `${fresh} new ${fresh === 1 ? "problem" : "problems"}` : "No new problems"}${gone ? `, and ${gone} from before not seen this time` : ""}.`,
    ...(run.wording ? ["The home page’s wording changed."] : []),
    cut((run.headline ?? "").replace(/\s+/g, " ").trim(), 300),
  ].filter(Boolean).join(" ");
}
