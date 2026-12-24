// Tests that start by themselves: every week, every month, or after the website changes.
import { ConvexError, getDocumentSize, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { atLeast, limit, member, membership } from "./access";
import { budget, firstOf, inPart, PART, some } from "./bodies";
import { folderOf } from "./folders";
import { sameScale } from "./same";
import { announce, checkUrl } from "./hooks";
import { bytes, DAY, fail, HOUR, MINUTE, normHost, randomToken } from "./lib";
import { needsAddress } from "./named";
import { button, letter as page, p, pair, small } from "./letters";
import { send } from "./mail";
import { modelsOf } from "./models";
import { cancelWaiting, hasRoom, startRuns, TURNED_OFF } from "./runs";
import { every, runKind } from "./schema";
import { MOST_AUDIENCES } from "./audiences";
import { fineLimit, keptAudience, startStudy } from "./studies";
import * as signIns from "./signIns";
import { missed, noteAfter, stopWatch } from "./watches";

/** Tests after updates start at most once in this time, however often a website changes. */
const GAP = 20 * HOUR;
/** A watch tests a site once a month. The shortest month is 28 days, and a start can come a little late. */
const MONTH = 27 * DAY;
/** A watch looks at the page once more this long after a look began, should that look be lost. */
const LOST = 5 * MINUTE;
export const MOST = 50;
export const letter = (v: number) => (v >= 90 ? "A" : v >= 80 ? "B" : v >= 70 ? "C" : v >= 60 ? "D" : "F");
export const site = () => process.env.SITE_URL ?? "https://climbos.app";

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, role } = await member(ctx, args.token, args.team, "viewer");
    const rows = await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST);
    const room = budget(), out = [];
    // One after another, so every schedule's newest grades come before the budget ends. `more`: this one has older grades that were too much to read.
    // Watches have a list of their own (watches.ts).
    for (const s of rows) if (!s.watch) {
      room.more = false;
      const tests = await some(room, ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id)).order("desc"), 12);
      out.push({
      id: s._id as string, host: s.host, url: s.url, every: s.every, on: s.on, nextAt: s.nextAt, lastAt: s.lastAt || null, visitors: s.visitors, limit: s.limit, /** The most one round of its tests can spend, every audience together. */ most: s.audiences?.reduce((n, a) => n + a.limit, 0) ?? s.limit, kind: s.kind, drop: s.drop, folder: (s.folder ?? null) as string | null,
      problem: s.problem ?? null, /** Whoever has it can start a paid test, so only those who may start one get it. */ hook: atLeast(role, "member") ? `${site()}/api/updated/${s.hook}` : null, by: (await ctx.db.get(s.by))?.name ?? "",
      more: room.more && tests.length < 12,
      grades: tests.filter((r) => !r.deletedAt && r.status === "finished").map((r) => ({ uuid: r.uuid, score: r.score ?? null, date: r.date })).reverse(),
      /** The audiences it runs together, when it runs more than one. */ audiences: s.audiences?.map((a) => a.name) ?? null,
      });
    }
    return out;
  },
});

/** The web server has checked `setup` against the engine's format. */
export const create = internalMutation({
  args: {
    token: v.string(), team: v.id("teams"), url: v.string(), host: v.string(), setup: v.string(), visitors: v.number(), limit: v.number(), kind: runKind, every,
    /** The first start. The browser works it out, so the hour is the person's own. */
    firstAt: v.number(), drop: v.number(), folder: v.optional(v.string()), signedIn: v.boolean(),
    /** Every audience at once: one test each, linked as an audience test. */
    audiences: v.optional(v.array(v.object({ set: v.string(), name: v.string(), setup: v.string(), visitors: v.number(), limit: v.number() }))),
  },
  handler: async (ctx, { token, team: teamId, folder, firstAt, signedIn, ...args }) => {
    const { team, user } = await member(ctx, token, teamId), now = Date.now();
    if (args.audiences && (args.audiences.length < 2 || args.audiences.length > MOST_AUDIENCES || args.kind === "quick")) fail("invalid", `A schedule runs one audience or 2 to ${MOST_AUDIENCES} of them, in a full test.`);
    if (args.audiences?.some((a) => a.setup.length > 700_000 || a.visitors < 1 || a.visitors > 50)) fail("invalid", "That test can’t be read.");
    if (args.audiences?.some((a) => !fineLimit(a.limit))) fail("invalid", "Each audience’s limit must be from 10 to 50,000 credits.");
    if (args.audiences) args.audiences = args.audiences.map((a) => ({ ...a, ...keptAudience(a) }));
    if (args.audiences && new Set(args.audiences.map((a) => a.set)).size !== args.audiences.length) fail("invalid", "Choose each audience once.");
    if ((await ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).length >= MOST) fail("invalid", `A team can have ${MOST} schedules.`);
    if (args.setup.length > 700_000 || args.visitors < 1 || args.visitors > 50) fail("invalid", "That test can’t be read.");
    needsAddress(args.host, "A schedule");
    if (signedIn && !(await signIns.has(ctx, team._id, user._id, args.host))) fail("invalid", "Sign in to the website first.");
    const id = await ctx.db.insert("schedules", {
      ...args, team: team._id, by: user._id, folder: folder ? (await folderOf(ctx, team._id, folder))._id : undefined, on: true, drop: points(args.drop),
      nextAt: args.every === "update" ? now : Math.min(now + 32 * DAY, Math.max(now, firstAt)), hook: randomToken(24), createdAt: now,
    });
    if (args.every === "update") await ctx.scheduler.runAfter(0, internal.schedules.look, { id });
    return id as string;
  },
});
export const points = (n: number) => Math.min(50, Math.max(1, Math.round(n) || 10));

async function own(ctx: MutationCtx, token: string, team: Id<"teams">, id: string) {
  const { user } = await member(ctx, token, team);
  const known = ctx.db.normalizeId("schedules", id), s = known && (await ctx.db.get(known));
  if (!s || s.team !== team) fail("not_found", "That schedule doesn’t exist.");
  return Object.assign(s, { caller: user._id });
}
export const change = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), on: v.optional(v.boolean()), drop: v.optional(v.number()), folder: v.optional(v.union(v.string(), v.null())), /** Starts the next one now. */ now: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const s = await own(ctx, args.token, args.team, args.id);
    if (s.watch && args.now) fail("invalid", "A watch starts by itself, once a month.");
    if (s.watch?.refused && args.on) fail("invalid", `${s.watch.name}’s site refuses automated visits, so climbOS can’t watch it.`);
    if (args.drop !== undefined) await ctx.db.patch(s._id, { drop: points(args.drop) });
    if (args.folder !== undefined) await ctx.db.patch(s._id, { folder: args.folder ? (await folderOf(ctx, s.team, args.folder))._id : undefined });
    if (args.on === false && s.watch) await cancelWaiting(ctx, s.team, { watch: s._id }, TURNED_OFF);
    if (args.on !== undefined) {
      // Turned on again by someone else while its maker can't start tests: it runs as the person who turned it on.
      const seat = args.on ? await membership(ctx, s.by, s.team) : null, takeOver = args.on && (!seat || !atLeast(seat.role, "member"));
      await ctx.db.patch(s._id, { on: args.on, problem: undefined, nextAt: args.on ? (!s.on && (await monthOpen(ctx, s)) ? Date.now() : next(s, Date.now())) : s.nextAt, ...(takeOver ? { by: s.caller } : {}) });
    }
    if (args.now) { const why = await begin(ctx, (await ctx.db.get(s._id))!); if (why) fail("invalid", why); }
  },
});
/** Whether this month's test of a watch was cancelled before it finished, so the month can have another. */
async function monthOpen(ctx: MutationCtx, s: Doc<"schedules">) {
  if (!s.watch || s.lastAt !== 0) return false;
  const last = await ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id)).order("desc").first();
  // One that finished all the same, or goes on, is the month's test after all.
  return !last || Boolean(last.deletedAt) || last.status === "failed" || last.status === "interrupted";
}
export const remove = internalMutation({ args: { token: v.string(), team: v.id("teams"), id: v.string() }, handler: async (ctx, args) => {
  const s = await own(ctx, args.token, args.team, args.id);
  if (s.watch) await cancelWaiting(ctx, s.team, { watch: s._id }, "The watch was deleted");
  await ctx.db.delete(s._id);
} });

/** How much of a team's schedules one step reads, in bytes. Each can be near 1 MB, and changing one writes it whole. */
const PIECE = 3_000_000;
/**
 * Turns off the schedules of websites someone deleted, or they would go on testing them, and spending. `hosts` are without www.
 * One piece at a time, oldest first: the rest follows by itself. One made after `before` stays on.
 */
export async function turnOffFor(ctx: MutationCtx, team: Id<"teams">, hosts: string[], before = Infinity, after = 0) {
  let read = 0;
  for await (const s of ctx.db.query("schedules").withIndex("by_team", (q) => q.eq("team", team).gt("_creationTime", after))) {
    if (s._creationTime > before) return;
    if (read > PIECE) { await ctx.scheduler.runAfter(0, internal.schedules.turnOffRest, { team, hosts, before: Math.min(before, Date.now()), after }); return; }
    read += getDocumentSize(s);
    after = s._creationTime;
    if (!s.on || !hosts.includes(normHost(s.host))) continue;
    await ctx.db.patch(s._id, { on: false, waiting: undefined, problem: s.watch ? `${s.watch.name}’s website was deleted from Websites, so climbOS stopped watching it. Turn it on to watch it again.` : "The website was deleted from Websites, so this is off. Turn it on to test it again." });
    if (s.watch) await cancelWaiting(ctx, team, { watch: s._id }, TURNED_OFF);
  }
}
export const turnOffRest = internalMutation({
  args: { team: v.id("teams"), hosts: v.array(v.string()), before: v.number(), after: v.number() }, returns: v.null(),
  handler: async (ctx, a) => { await turnOffFor(ctx, a.team, a.hosts, a.before, a.after); return null; },
});

/** The next time after `now`, at the same hour and on the same day. The 31st becomes the month's last day. */
export function next(s: Pick<Doc<"schedules">, "every" | "nextAt">, now: number) {
  if (s.every === "update") return now + DAY;
  let at = s.nextAt;
  const first = new Date(s.nextAt);
  for (let n = 1; at <= now; n++) {
    if (s.every === "week") { at = s.nextAt + n * 7 * DAY; continue; }
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n + 1, 0)).getUTCDate();
    at = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, Math.min(first.getUTCDate(), last), first.getUTCHours(), first.getUTCMinutes());
  }
  return at;
}

export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    // One can hold several setups, near 1 MB, and is read again to change it. The rest have their turn right after.
    let left = 5_000_000, count = 0;
    for await (const s of ctx.db.query("schedules").withIndex("by_next", (q) => q.eq("on", true).lte("nextAt", now))) {
      if (left <= 0 || count++ >= 50) { await ctx.scheduler.runAfter(0, internal.schedules.tick, {}); break; }
      left -= getDocumentSize(s);
      // A start that came late leaves less than a month to the next one: that one waits, so no month is skipped.
      if (s.watch && (s.lastAt ?? 0) > now - MONTH) { await ctx.db.patch(s._id, { nextAt: s.lastAt! + MONTH }); continue; }
      await ctx.db.patch(s._id, { nextAt: next(s, now) });
      if (s.every === "update") await ctx.scheduler.runAfter(0, internal.schedules.look, { id: s._id });
      else if (s.watch) {
        // A new month: what stopped the last one is over.
        await ctx.db.patch(s._id, { problem: undefined, watch: { ...s.watch, looked: undefined, tries: undefined } });
        await lookAt(ctx, s._id);
      } else await ctx.scheduler.runAfter(0, internal.schedules.start, { id: s._id });
    }
  },
});
/** A watch's look, which starts its test, and a second one in case the first is lost: that one finds this turn over. */
export async function lookAt(ctx: MutationCtx, id: Id<"schedules">, wait = 0) {
  for (const after of [wait, wait + LOST]) await ctx.scheduler.runAfter(after, internal.watches.visit, { id });
}
/** A watch's test starts only after its look at the site, in watches.ts. */
export const start = internalMutation({ args: { id: v.id("schedules") }, handler: async (ctx, { id }) => { const s = await ctx.db.get(id); if (s?.on && !s.watch) await begin(ctx, s); } });

/** How many days in a row a watch asks again while climbOS starts no tests. */
const MOST_WAITS = 20;

/** A random version 4 UUID. */
function newId() {
  const b = [...bytes(16)].map((x, n) => (n === 6 ? (x & 15) | 64 : n === 8 ? (x & 63) | 128 : x).toString(16).padStart(2, "0")).join("");
  return `${b.slice(0, 8)}-${b.slice(8, 12)}-${b.slice(12, 16)}-${b.slice(16, 20)}-${b.slice(20)}`;
}
/** Starts the test, or says why it can't and tells the person who set it up. `wording`: for a watch, whether its home page reads differently from last time.
 * With `ask`, only says whether it could start, so a watch visits nobody for a test that can't. */
export async function begin(ctx: MutationCtx, s: Doc<"schedules">, wording?: boolean, ask = false): Promise<string | null> {
  const team = await ctx.db.get(s.team), person = await ctx.db.get(s.by), now = Date.now();
  if (!team || team.deletedAt) { await ctx.db.delete(s._id); return "That team doesn’t exist."; }
  if (s.watch && (s.watch.refused || (s.lastAt ?? 0) > now - MONTH)) return "This month’s test has started already.";
  const owner = await ctx.db.get(team.owner);
  const stop = async (why: string, off: boolean) => {
    await ctx.db.patch(s._id, { problem: why, soon: undefined, ...(off ? { on: false } : {}) });
    if (off && s.watch) await cancelWaiting(ctx, s.team, { watch: s._id }, TURNED_OFF);
    const to = off ? owner : person;
    if (to && s.problem !== why) await send(ctx, to.email, `A scheduled test of ${s.host} couldn’t start`, `${why}\n\n${off ? "The schedule is off now." : "climbOS will try again at the next time."}\n\n${site()}/app/schedules`, { html: page({ title: "A scheduled test couldn’t start", art: "watch", peek: why, body: p(`The test of ${s.host} didn’t run.`) + p(why) + p(off ? "The schedule is off now." : "climbOS will try again at the next time.") + button("Open your schedules", `${site()}/app/schedules`) }) });
    return why;
  };
  const seat = await membership(ctx, s.by, s.team);
  if (!person || person.suspended || !owner || owner.suspended || !seat) return await stop("The person who set it up isn’t in the team any more.", true);
  // Someone made a Viewer since can't start tests, so neither can their schedules.
  if (!atLeast(seat.role, "member")) return await stop("The person who set it up is a Viewer now, and Viewers can’t start tests. A member can turn the schedule on again to run it as their own.", true);
  // A watch's tests never pile up in line: they would all be played, and paid for, at once.
  const last = s.watch && (await firstOf(budget(3_000_000), ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", s._id)).order("desc"), 20, (r) => !r.deletedAt));
  if (s.watch && last && last !== "cut" && last.status === "queued") {
    const why = `The last test of ${s.watch.name} is still waiting in line, so this month’s didn’t start.`;
    await missed(ctx, s, why);
    return why;
  }
  try {
    const setup = JSON.parse(s.setup) as { signedIn?: boolean };
    if (setup.signedIn && !(await signIns.has(ctx, s.team, s.by, s.host))) return await stop("The saved sign-in has ended. Sign in to the website again and make a new schedule.", true);
    if (ask) { await hasRoom(ctx, team, s.by, 1); return null; }
    const { use } = await modelsOf(ctx, team), uuid = newId();
    const models = { visitorModel: use.visitors, reportModel: use.report, prepareModel: use.prepare, situationModel: use.situations, checkModel: use.check };
    if (s.audiences && s.audiences.length > 1) {
      // Every audience: one test each, linked as an audience test.
      const tests = s.audiences.map((a) => { const id = newId(); return { uuid: id, body: JSON.stringify({ id, date: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"), setup: { ...(JSON.parse(a.setup) as object), ...models }, status: "running", visits: [], spent: 0 }), visitors: a.visitors, limit: a.limit, audience: { set: a.set, name: a.name } }; });
      await startStudy(ctx, team, s.by, newId(), s.host, tests, { kind: s.kind, schedule: s._id, signedIn: setup.signedIn });
      await ctx.db.patch(s._id, { lastAt: now, problem: undefined, waiting: undefined, soon: undefined });
      return null;
    }
    const run = { id: uuid, date: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"), setup: { ...setup, ...models }, status: "running", visits: [], spent: 0 };
    await startRuns(ctx, team, s.by, [{ uuid, body: JSON.stringify(run), host: s.host, visitors: s.visitors, limit: s.limit, date: now, source: "schedule", place: "cloud", signedIn: setup.signedIn, kind: s.kind, schedule: s._id, ...(s.watch ? { watch: s._id, wording } : {}) }]);
    await ctx.db.patch(s._id, { lastAt: now, problem: undefined, waiting: undefined, soon: undefined, ...(s.watch?.waits ? { watch: { ...s.watch, waits: undefined } } : {}) });
    return null;
  } catch (e) {
    if (!(e instanceof ConvexError)) throw e;
    const { code, message } = (typeof e.data === "string" ? JSON.parse(e.data) : e.data) as { code: string; message: string };
    // climbOS starts no tests for now. That passes, so the watch stays on and asks again tomorrow, unless its next turn is close anyway.
    if (s.watch && code === "month") {
      const waits = (s.watch.waits ?? 0) + 1;
      await ctx.db.patch(s._id, { problem: message, watch: { ...s.watch, waits } });
      if (waits <= MOST_WAITS && s.nextAt > now + 2 * DAY) await lookAt(ctx, s._id, DAY);
      return message;
    }
    // Nobody is looking when a watch spends, so it stops when the credit has run out. Anything else can pass.
    if (s.watch && code === "credit") { await stopWatch(ctx, s, message); return message; }
    return await stop(message, false);
  }
}

/** How long a call keeps the next one from starting a test too: the two minutes, and some for a start that comes late. */
const SOON = 5 * MINUTE;
/** A website's host says it has been updated. The test starts two minutes later, when the new version is live. */
export const updated = internalMutation({
  args: { hook: v.string() },
  handler: async (ctx, args) => {
    const s = await ctx.db.query("schedules").withIndex("by_hook", (q) => q.eq("hook", args.hook)).unique();
    if (!s) fail("not_found", "That address isn’t in use.");
    await limit(ctx, `hook:${s._id}`, 60, HOUR);
    if (!s.on || s.every !== "update") return "off" as const;
    if ((s.lastAt ?? 0) > Date.now() - GAP) { await ctx.db.patch(s._id, { waiting: true }); return "later" as const; }
    // Set now, so a second call in these two minutes doesn't start another. `lastAt` waits for the start itself: one that fails is no test, and the update still waits for its own.
    if ((s.soon ?? 0) > Date.now() - SOON) return "soon" as const;
    await ctx.db.patch(s._id, { soon: Date.now(), waiting: true });
    await ctx.scheduler.runAfter(2 * MINUTE, internal.schedules.start, { id: s._id });
    return "soon" as const;
  },
});

// Noticing an update without help: once a day the words of the page are compared with the last look.

/** The words a page shows. A page that is drawn by a script shows none, so there the names of its files count: they change with each update. */
export function words(page: string) {
  const files = [...page.matchAll(/(?:src|href)=["']([^"'?#]+\.(?:js|css))/gi)].map((m) => m[1]!.split("/").pop()!);
  const found = shown(page);
  return found.length >= 30 ? found : [...new Set(files)].sort().slice(0, 4000);
}
/** Only the words a reader sees. */
export function shown(page: string) {
  const seen = page.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  return [...new Set(seen)].sort().slice(0, 4000);
}
/** True when more than a tenth of the words differ. A new date or a rotating quote isn't an update. */
export function changed(before: string[], now: string[]) {
  if (!before.length || !now.length) return false;
  const a = new Set(before), both = now.filter((w) => a.has(w)).length;
  return both / (a.size + now.length - both) < 0.9;
}
export const AGENT = "climbOS update check (+https://climbos.app)";
/** Reads a web page. For a site that isn't the team's own, `allowed` is asked before each address, and an answer that turns visitors away is a refusal. */
export async function readPage(url: string, polite?: { allowed: (url: string) => Promise<"yes" | "no" | "unknown">; wait: number }): Promise<{ page: string | null; refused: boolean; /** Nobody could say whether it may be opened, so it wasn't. */ unsure?: boolean }> {
  const none = { page: null, refused: false };
  let at = url;
  // Redirects are followed by hand, so each address is checked.
  for (let n = 0; n < 5; n++) {
    try { at = checkUrl(at.replace(/^http:/, "https:")); } catch { return none; }
    const may = polite ? await polite.allowed(at) : "yes";
    if (may !== "yes") return { page: null, refused: may === "no", unsure: may === "unknown" };
    const r = await fetch(at, { redirect: "manual", headers: { "user-agent": AGENT, accept: "text/html" }, ...(polite ? { signal: AbortSignal.timeout(polite.wait) } : {}) }).catch(() => null);
    const to = r && r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (to) { at = new URL(to, at).toString(); continue; }
    if (polite && r && [401, 403, 429].includes(r.status)) return { page: null, refused: true };
    if (!r?.ok || !/text\/html/.test(r.headers.get("content-type") ?? "")) return none;
    return { page: (await r.text()).slice(0, 3_000_000), refused: false };
  }
  return none;
}
export const look = internalAction({
  args: { id: v.id("schedules") },
  handler: async (ctx, { id }) => {
    const url = await ctx.runQuery(internal.schedules.address, { id });
    if (!url) return;
    const { page } = await readPage(url);
    if (page) await ctx.runMutation(internal.schedules.looked, { id, words: words(page).join(" ") });
  },
});
export const address = internalQuery({ args: { id: v.id("schedules") }, handler: async (ctx, { id }) => { const s = await ctx.db.get(id); return s?.on && s.every === "update" ? s.url : null; } });
export const looked = internalMutation({
  args: { id: v.id("schedules"), words: v.string() },
  handler: async (ctx, args) => {
    const s = await ctx.db.get(args.id);
    if (!s?.on || s.every !== "update") return;
    const update = s.waiting || (s.print !== undefined && changed(s.print.split(" "), args.words.split(" "))), soon = (s.lastAt ?? 0) > Date.now() - GAP;
    // While a test has to wait, the old words stay, so the change is still there tomorrow.
    if (!(update && soon)) await ctx.db.patch(s._id, { print: args.words });
    // The first look has nothing to compare with. It starts the test the later ones are measured against.
    if ((update && !soon) || s.lastAt === undefined) await begin(ctx, s);
  },
});

/** After a scheduled test: tells the person when the grade fell. Folders, and the client emails they sent, were removed on 2026-12-21. */
export async function tellAfter(ctx: MutationCtx, run: Doc<"runs">) {
  if (!run.schedule) return;
  if (run.watch) return await noteAfter(ctx, run); // its note says how the grade moved
  // It runs while a report is being saved, so it must never read too much for that.
  const before = await firstOf(budget(3_000_000), earlierOf(ctx, run), LOOKED, comparable(run));
  if (before === "cut") {
    console.warn(`Schedule alert of test ${run.uuid}: the earlier tests are too large to read at once, so it looks on in parts`);
    await ctx.scheduler.runAfter(0, internal.schedules.lookBack, { run: run._id, cursor: null, looked: 0 });
  } else if (before) await tellDrop(ctx, run, before);
}
/** How many earlier tests are looked through for the one to compare with. */
const LOOKED = 20;
const earlierOf = (ctx: MutationCtx, run: Doc<"runs">) => ctx.db.query("runs").withIndex("by_schedule", (q) => q.eq("schedule", run.schedule).lt("date", run.date)).order("desc");
const comparable = (run: Doc<"runs">) => (r: Doc<"runs">) => r.status === "finished" && r.score !== undefined && !r.deletedAt && sameScale(r, run);
/** `tellAfter` once more, a few tests at a time, when they were too large to read while the report was being saved. */
export const lookBack = internalMutation({
  args: { run: v.id("runs"), cursor: v.union(v.string(), v.null()), looked: v.number() },
  returns: v.union(v.object({ cursor: v.string(), looked: v.number() }), v.null()),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.run);
    if (!run?.schedule || run.deletedAt) return null;
    const { row, next } = inPart(await earlierOf(ctx, run).paginate({ cursor: args.cursor, numItems: PART }), args.looked, LOOKED, comparable(run));
    if (row) await tellDrop(ctx, run, row);
    if (next) await ctx.scheduler.runAfter(0, internal.schedules.lookBack, { run: run._id, ...next });
    return next;
  },
});
async function tellDrop(ctx: MutationCtx, run: Doc<"runs">, before: Doc<"runs">) {
  const s = run.schedule ? await ctx.db.get(run.schedule) : null;
  if (s && run.score !== undefined && before.score! - run.score >= s.drop) {
    const person = await ctx.db.get(s.by), was = `${letter(before.score!)} (${Math.round(before.score!)})`, is = `${letter(run.score)} (${Math.round(run.score)})`;
    if (person) await send(ctx, person.email, `${run.host} dropped from ${was} to ${is}`, `The last scheduled test of ${run.host} graded it ${is}. The one before it was ${was}.\n\n${(run.headline ?? "").replace(/\s+/g, " ")}\n\nSee what changed: ${site()}/app/tests/${run.uuid}\n\nGrades move a little between tests of the same website. The report shows which problems are new.`, { html: page({ title: `${run.host} dropped a grade`.replace("dropped a grade", letter(before.score!) === letter(run.score) ? "lost points" : "dropped a grade"), art: "drop", peek: `From ${was} to ${is}.`, body: pair(["Before", was], ["Now", is]) + p((run.headline ?? "").replace(/\s+/g, " ")) + button("See what changed", `${site()}/app/tests/${run.uuid}`) + small("Grades move a little between tests of the same website. The report shows which problems are new.") }) });
    await announce(ctx, run.team, "grade.dropped", { id: run.uuid, host: run.host, before: Math.round(before.score!), after: Math.round(run.score), previous: before.uuid });
  }
}
