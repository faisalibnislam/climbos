// Competitor watches: a schedule that tests a competitor's site once a month and notes what is new. It spends without anyone looking, so it
// starts once a month at most, under a limit a person typed, and turns itself off when the limit, the team's credit or the site refuses.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member, membership } from "./access";
import { LEAST_WATCHERS, MOST_WATCHERS } from "./audiences";
import { REFUSES, robotsSay } from "../robots";
import { bodyOf, budget, firstOf, some } from "./bodies";
import { cut } from "./cut";
import { folderOf } from "./folders";
import { checkUrl } from "./hooks";
import { DAY, fail, HOUR, normHost, randomToken } from "./lib";
import { needsAddress } from "./named";
import { button, letter as mailOf, p, small, smallLink } from "./letters";
import { send } from "./mail";
import { DOLLAR, saysCredits } from "./money";
import { AGENT, begin, changed, letter, lookAt, MOST, points, readPage, shown, site } from "./schedules";
import { cancelWaiting, TURNED_OFF } from "./runs";
import { NOISE, sameScale } from "./same";
import { every, runKind, runStatus } from "./schema";
import { fineLimit } from "./studies";

export const MOST_WATCHES = 10;
/** What the runner says when a site refuses automated visits, word for word: it ends the watch. */
export { REFUSES };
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
    needsAddress(args.host, "A watch");
    const same = all.find((s) => s.watch && normHost(s.host) === normHost(args.host));
    if (same) fail("invalid", `Your team watches that site already, as ${same.watch!.name}.`);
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

const WAIT = 20_000;
/** How often robots.txt is asked for in a month, a day apart, before the month is left out. */
const MOST_TRIES = 3;
/** Whether the site lets this address be opened. A robots.txt that moved is followed by hand, so each address is checked. */
async function welcome(url: string): Promise<"yes" | "no" | "unknown"> {
  const { origin, pathname, search } = new URL(url), path = pathname + search;
  try {
    let at = `${origin}/robots.txt`;
    for (let n = 0; n < 5; n++) {
      const r = await fetch(checkUrl(at.replace(/^http:/, "https:")), { redirect: "manual", headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(WAIT) });
      const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
      if (!to) return robotsSay({ status: r.status, text: r.ok ? await r.text() : "" }, path);
      at = new URL(to, at).toString();
    }
  } catch { /* No answer, or an address that isn't open to the internet. */ }
  return robotsSay(null, path);
}

/** Looks at the home page as a polite visitor, then starts the month's test. A site that refuses ends the watch before anything is spent. */
export const visit = internalAction({
  args: { id: v.id("schedules") }, returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const url = await ctx.runMutation(internal.watches.address, { id });
    if (!url) return null;
    let page: string | null = null, refused = false, unsure = false;
    try {
      const found = await readPage(url, { allowed: welcome, wait: WAIT });
      refused = found.refused; page = found.page; unsure = found.unsure ?? false;
    } catch { /* The test itself will say that the site can't be reached. */ }
    const words = page === null ? [] : shown(page);
    await ctx.runMutation(internal.watches.seen, { id, refused, unsure, ...(words.length >= 30 ? { words: words.join(" ") } : {}) });
    return null;
  },
});
/** This turn has ended already: the second look, for when the first is lost, comes minutes later, and the next try a day later. */
const over = (s: Doc<"schedules">) => (s.watch?.looked ?? 0) > Date.now() - 20 * HOUR;
/** Ends the turn without a test. */
async function close(ctx: MutationCtx, id: Id<"schedules">, tries?: number) {
  const s = await ctx.db.get(id);
  if (s?.watch) await ctx.db.patch(id, { watch: { ...s.watch, looked: Date.now(), tries } });
}
/** The address to look at. Nothing when no test can start now: the site isn't visited then, and the watch says why. */
export const address = internalMutation({
  args: { id: v.id("schedules") }, returns: v.union(v.string(), v.null()),
  handler: async (ctx, { id }): Promise<string | null> => {
    const s = await ctx.db.get(id);
    if (!s?.on || !s.watch || over(s)) return null;
    if ((await begin(ctx, s, undefined, true)) === null) return s.url;
    await close(ctx, id);
    return null;
  },
});
export const seen = internalMutation({
  args: { id: v.id("schedules"), refused: v.boolean(), /** robots.txt couldn't be read, so the page wasn't opened. */ unsure: v.boolean(), /** The words the home page shows. Missing when there are too few to compare. */ words: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { id, refused, unsure, words }) => {
    const s = await ctx.db.get(id);
    if (!s?.on || !s.watch || over(s)) return null;
    if (refused) { await refuse(ctx, s); return null; }
    if (unsure) {
      const tries = (s.watch.tries ?? 0) + 1;
      if (tries < MOST_TRIES) { await close(ctx, id, tries); await lookAt(ctx, id, DAY); return null; }
      await close(ctx, id);
      await missed(ctx, s, `climbOS couldn’t read robots.txt on ${s.watch.name}’s site three days in a row, so it wasn’t tested this month.`);
      return null;
    }
    const wording = words !== undefined && s.print !== undefined ? changed(s.print.split(" "), words.split(" ")) : undefined;
    if ((await begin(ctx, s, wording)) !== null) await close(ctx, id);
    else if (words !== undefined) await ctx.db.patch(id, { print: words });
    return null;
  },
});

// Stopping, and the note

/** Mails the person who set it up, for as long as they are in the team. */
async function tell(ctx: MutationCtx, s: Doc<"schedules">, subject: string, text: string, look: { said: string; label: string; href: string; more?: string }) {
  const person = await ctx.db.get(s.by);
  if (person && (await membership(ctx, s.by, s.team))) await send(ctx, person.email, subject, text, { html: mailOf({ title: subject, art: "watch", peek: look.said.split("\n")[0]!, body: look.said.split(/\n{2,}/).map((x) => p(x)).join("") + button(look.label, look.href) + (look.more ?? "") }) });
}
const pageOf = (id: Id<"schedules">) => `${site()}/app/schedules/${id}`;
async function refuse(ctx: MutationCtx, s: Doc<"schedules">) {
  if (!s.watch || s.watch.refused) return;
  await ctx.db.patch(s._id, { on: false, problem: undefined, watch: { ...s.watch, refused: true } });
  await cancelWaiting(ctx, s.team, { watch: s._id }, TURNED_OFF);
  await tell(ctx, s, `climbOS stopped watching ${s.watch.name}`, `${s.watch.name}’s site refuses automated visits, so climbOS stopped watching it.\n\nIts earlier reports stay: ${pageOf(s._id)}`, { said: `${s.watch.name}’s site refuses automated visits, so climbOS stopped watching it.\n\nIts earlier reports stay.`, label: "See the reports", href: pageOf(s._id) });
}
/** A month without a report: the watch goes on, and says why, once. */
export async function missed(ctx: MutationCtx, s: Doc<"schedules">, why: string) {
  if (!s.on || s.problem === why) return;
  await ctx.db.patch(s._id, { problem: why });
  await tell(ctx, s, `No report on ${s.watch!.name} this month`, `${why}\n\nclimbOS will try again next month: ${pageOf(s._id)}`, { said: `${why}\n\nclimbOS will try again next month.`, label: "Open it", href: pageOf(s._id) });
}
/** Turns a watch off and says why, once. */
export async function stopWatch(ctx: MutationCtx, s: Doc<"schedules">, why: string, link = pageOf(s._id)) {
  await ctx.db.patch(s._id, { on: false, problem: why });
  await cancelWaiting(ctx, s.team, { watch: s._id }, TURNED_OFF);
  if (s.on) await tell(ctx, s, `climbOS stopped watching ${s.watch!.name}`, `${why}\n\nTurn it on again when you want it to go on: ${link}`, { said: why, label: "Turn it on again", href: link });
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
      const why = { limit: `This month’s test paused at its limit of ${saysCredits(run.limit)}, so the watch is off.`, credit: "This month’s test paused because the team doesn’t have enough credits left, so the watch is off.", month: "This month’s test paused because climbOS has reached its limit for this month, so the watch is off.", owner: null }[run.pause ?? "owner"];
      if (why) await stopWatch(ctx, s, why, `${pageOf(s._id)}\n\nThe paused test waits for you: ${site()}/app/tests/${run.uuid}`);
      return null;
    }
    if (run.status === "failed" || run.status === "interrupted") {
      if (run.headline === REFUSES) await refuse(ctx, s);
      else await missed(ctx, s, cut(`The last test didn’t finish${run.headline ? `: ${run.headline}` : "."}`, 300));
      return null;
    }
    if (run.status !== "finished" || run.note !== undefined) return null;
    const before = await firstOf(budget(3_000_000), ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id).lt("date", run.date)).order("desc"), 20, (r) => r.status === "finished" && !r.deletedAt);
    const note = before && before !== "cut" ? await whatChanged(ctx, run, before) : "First test, with simulated visitors. Next month’s note will say what changed.";
    await ctx.db.patch(run._id, { note });
    await ctx.db.patch(s._id, { watch: { ...s.watch, note, noteAt: run.date } });
    await tell(ctx, s, before ? `${s.watch.name} this month` : `${s.watch.name}’s first test is ready`,
      `${note}\n\nThe report: ${site()}/app/tests/${run.uuid}\n\nSeen one of their newsletters or ads this month? Add it: ${pageOf(s._id)}\n\nSimulated visitors are good at finding problems. They don’t predict sales.`, { said: note, label: "Read the report", href: `${site()}/app/tests/${run.uuid}`, more: small("Simulated visitors are good at finding problems. They don’t predict sales.") + smallLink("Seen one of their newsletters or ads this month?", "Add it", pageOf(s._id)) });
    return null;
  },
});
/** The site this month against the same site at the watch's last test, from the report itself. */
async function whatChanged(ctx: QueryCtx, run: Doc<"runs">, before: Doc<"runs">): Promise<string> {
  const { score: is, headline } = run, was = sameScale(before, run) ? before.score : undefined, last = run.date - before.date < 45 * DAY, grade = (v: number) => `${letter(v)} (${Math.round(v)})`;
  const month = last ? "last month" : `in ${new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(before.date)}`;
  // Two tests of an unchanged site differ by a few points, so a small difference isn't news, and neither is the letter it crosses.
  const graded = is === undefined ? "Simulated visitors gave it no grade this time." : was === undefined ? `Simulated visitors graded it ${grade(is)}.`
    : Math.abs(Math.round(is) - Math.round(was)) <= NOISE ? `Simulated visitors graded it about the same as ${month}: ${Math.round(is)} points, ${Math.round(was)} then.` : `Simulated visitors graded it ${grade(is)}, was ${grade(was)} ${month}.`;
  return [graded, await problemsSince(ctx, run), ...(run.wording ? ["The home page’s wording changed."] : []), cut((headline ?? "").replace(/\s+/g, " ").trim(), 300)].filter(Boolean).join(" ");
}
/** How many problems this report has that the one before didn't, and the other way round. Nothing when the report doesn't say it was compared. */
async function problemsSince(ctx: QueryCtx, run: Doc<"runs">): Promise<string> {
  let found: { analysis?: { findings?: { before?: string[] }[]; earlier?: { stillPresent: boolean }[] } };
  try { found = JSON.parse(await bodyOf(ctx, run)) as typeof found; } catch { return ""; }
  const all = found.analysis?.findings ?? [], earlier = found.analysis?.earlier ?? [];
  if (!found.analysis || (all.length && !earlier.length && !all.some((f) => f.before?.length))) return "";
  const fresh = all.filter((f) => !f.before?.length).length, gone = earlier.filter((e) => !e.stillPresent).length;
  return `They hit ${fresh ? `${fresh} ${fresh === 1 ? "problem" : "problems"} not seen last time` : "no problem that wasn’t seen last time"}${gone ? `, and ${gone} from last time ${gone === 1 ? "wasn’t" : "weren’t"} seen again` : ""}.`;
}
