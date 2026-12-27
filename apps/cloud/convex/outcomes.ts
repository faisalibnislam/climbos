// Real results people add to a report, and how often the simulated readers pointed the same way.
// Rates are kept and listed beside the readers' grade. They are never turned into a forecast.
import { getDocumentSize, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, member, onlyOwner } from "./access";
import { agreementOf, comparedSides, LEAST_RESULTS, newestOf, preferredSide, type Side, SIM_OF, simOf } from "./agreement";
import { available } from "./connections";
import { fail } from "./lib";
import { forgetOrigins } from "./origins";
import { later } from "./same";
import type { Provider } from "./providers";
import { provider, signals } from "./schema";

const measure = v.union(v.literal("openRate"), v.literal("clickRate"), v.literal("replyRate"), v.literal("conversionRate"), v.literal("engagementRate"), v.literal("soldRate"), v.literal("chosenRate"), v.literal("winner"), v.literal("other"));
const FROM: Record<Provider, string> = { gmail: "Gmail", googleAds: "Google Ads", meta: "Meta" };
const NOTE_LENGTH = 300, MOST = 50, MOST_PAIRS = 1000;
/** Fewer compared tests than this say too little to show a score. */
export const LEAST_PAIRS = 5;

async function runOf(ctx: QueryCtx, team: Id<"teams">, uuid: string) {
  const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
  if (!run || run.team !== team || run.deletedAt) fail("not_found", "That report doesn’t exist.");
  return run;
}
const shape = (o: Doc<"outcomes">) => ({ id: o._id as string, measure: o.measure, value: o.value ?? null, winnerSide: o.winnerSide ?? null, note: o.note, source: o.source ?? null, at: o.at, by: o.by });

/** One of the steps people go through one after the other. */
const steps = (r: Doc<"runs">) => r.relation === "adToPage" || r.relation === "campaign";
/** The sides of a comparison that are still there, as the score compares them. An ad, its landing page and a campaign’s emails are steps, not choices. */
const sidesOf = (runs: Doc<"runs">[], team: Id<"teams">): Side[] => runs.filter((s) => !s.deletedAt && s.team === team && s.side !== undefined && !steps(s))
  .map((s) => ({ side: s.side!, ...(s.subject === undefined ? {} : { subject: s.subject }), ...(s.score === undefined ? {} : { score: s.score }), ...(s.signals ? { signals: s.signals } : {}) }));
/** Its grade and counts won't change any more. A stopped test can still be finished later. */
const settled = (r: Doc<"runs">) => r.status === "finished" || r.status === "failed";

/** A deleted test's results stop counting, where it came from is forgotten, and the winners of its comparison no longer compare it. */
export async function forget(ctx: MutationCtx, run: Doc<"runs">) {
  await forgetOrigins(ctx, { run: run._id });
  for (const o of await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST)) await ctx.db.patch(o._id, { gone: true });
  if (!run.pair) return;
  for (const o of await ctx.db.query("outcomes").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4 * MOST)) if (o.sides) await ctx.db.patch(o._id, { sides: o.sides.filter((s) => s.side !== run.side) });
}

/**
 * Members and up add what really happened. A rate fetched from an account (`source`) takes the place of the one fetched from there before.
 * Any Member may do that, also when a colleague fetched the first: it is the same reading, taken later. What someone typed has no source and is never replaced.
 */
export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string(), measure, value: v.optional(v.number()), winnerSide: v.optional(v.number()), note: v.string(), source: v.optional(provider) },
  returns: v.id("outcomes"),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team), run = await runOf(ctx, team._id, args.uuid), note = args.note.trim().replace(/\s+/g, " ");
    if (note.length > NOTE_LENGTH) fail("invalid", `Keep the note under ${NOTE_LENGTH} characters.`);
    const rate = args.measure.endsWith("Rate");
    if (rate && (args.value === undefined || !Number.isFinite(args.value) || args.value < 0 || args.value > 100)) fail("invalid", "Give the rate as a number from 0 to 100.");
    if (args.measure === "other" && !note) fail("invalid", "Say what happened.");
    if (args.source && !rate) fail("invalid", "Only a rate comes from an account.");
    if (args.source && !(await available(ctx, args.source))) fail("off", `${FROM[args.source]} can’t be read right now, so this can’t be added as a result from there. Type the result instead.`);
    let had: Side[] | undefined;
    if (args.measure === "winner") {
      if (!run.pair || steps(run)) fail("invalid", "Only a comparison has a winner.");
      const sides = await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4);
      if (args.winnerSide === undefined || !sides.some((s) => s.side === args.winnerSide)) fail("invalid", "Choose which side won.");
      if (sides.every((s) => s.deletedAt || settled(s))) had = sidesOf(sides, team._id);
    }
    const rows = await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST), before = args.source && rows.find((o) => o.measure === args.measure && o.source === args.source);
    if (!before && rows.length >= MOST) fail("invalid", `A report keeps up to ${MOST} results. Remove an old one first.`);
    // Only the people who went on play a landing page or a campaign's emails, so their share isn't one of a website's visitors or a list's readers.
    const sim = later(run) ? undefined : simOf(args.measure, run.signals);
    const row = { team: team._id, run: run._id, measure: args.measure, subject: run.subject ?? "website", ...(run.model ? { model: run.model } : {}), ...(rate ? { value: args.value } : {}), ...(sim === undefined ? {} : { sim }), ...(args.measure === "winner" ? { winnerSide: args.winnerSide, pair: run.pair, ...(had ? { sides: had } : {}) } : {}), ...(args.source ? { source: args.source } : {}), note, by: user._id, at: Date.now() };
    // One row changes, so it is never there twice or missing in between.
    if (before) { await ctx.db.replace(before._id, row); return before._id; }
    return await ctx.db.insert("outcomes", row);
  },
});

/** Whoever added a result, or an admin, takes it away. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team), id = ctx.db.normalizeId("outcomes", args.id), row = id && (await ctx.db.get(id));
    if (!row || row.team !== team._id) fail("not_found", "That result is gone.");
    if (row.by !== user._id && !atLeast(role, "admin")) fail("forbidden", "Only whoever added it, or an admin, can remove a result.");
    await ctx.db.delete(row._id);
    return null;
  },
});

/** A report's real results, with the grade the readers gave it beside them. Anyone in the team reads. */
export const forRun = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  returns: v.object({
    outcomes: v.array(v.object({ id: v.string(), measure, value: v.union(v.number(), v.null()), winnerSide: v.union(v.number(), v.null()), note: v.string(), source: v.union(provider, v.null()), at: v.number(), by: v.id("users"), mine: v.boolean() })),
    grade: v.union(v.number(), v.null()), pair: v.union(v.string(), v.null()), side: v.union(v.number(), v.null()),
    /** An admin may remove anyone's result; others only their own. */ canRemoveAny: v.boolean(),
    /** Its type, what its people did, and how many sides of its comparison are still there. The steps of an ad-to-page test or a campaign aren't sides to choose between: 0. */
    subject: v.string(), signals: v.union(signals, v.null()), sides: v.number(),
  }),
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "viewer"), run = await runOf(ctx, team._id, args.uuid);
    const rows = await ctx.db.query("outcomes").withIndex("by_run", (q) => q.eq("run", run._id)).take(MOST);
    const sides = run.pair ? sidesOf(await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)).take(4), team._id).length : 0;
    return {
      outcomes: rows.map((o) => ({ ...shape(o), mine: o.by === user._id })), grade: run.score ?? null, pair: run.pair ?? null, side: run.side ?? null, canRemoveAny: atLeast(role, "admin"),
      subject: run.subject ?? "website", signals: run.signals ?? null, sides,
    };
  },
});

/** Bytes of tests one score may open for older winners. The next comparison adds 4 MB at most, and Convex lets a query read 16. */
const MOST_READ = 8_000_000;
/**
 * How often the readers' preferred side was the side that really won, in comparisons of two to four sides.
 * Null until there are enough compared tests. A comparison whose winner was deleted or has nothing to compare is left out.
 * A winner keeps what its sides had. Older ones open their tests, the newest first, until that has read enough.
 */
export const score = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.union(v.null(), v.object({ pairs: v.number(), agreed: v.number() })),
  handler: async (ctx, args) => {
    await member(ctx, args.token, args.team, "viewer");
    // Newest winners first. Each compared test counts once, by its newest winner.
    const rows = (await ctx.db.query("outcomes").withIndex("by_team_measure", (q) => q.eq("team", args.team).eq("measure", "winner")).order("desc").take(MOST_PAIRS)).filter((o) => o.winnerSide !== undefined && !o.gone);
    const seen = new Set<string>();
    let read = 0, compared = 0, agreed = 0;
    const opened = <R extends Doc<"runs"> | null>(run: R): R => { if (run) read += getDocumentSize(run); return run; };
    for (const o of rows) {
      // The pair is stored on the outcome. Only older rows without it load their run.
      const pair = o.pair ?? (read > MOST_READ ? undefined : opened(await ctx.db.get(o.run))?.pair);
      if (!pair || seen.has(pair)) continue;
      seen.add(pair);
      if (!o.sides && read > MOST_READ) continue;
      const sides = o.sides ?? sidesOf((await ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", pair)).take(4)).map(opened), args.team);
      const preferred = preferredSide(sides);
      if (preferred === null || !comparedSides(sides).some((s) => s.side === o.winnerSide)) continue; // no preference, or the winner isn't there to compare
      compared++;
      if (preferred === o.winnerSide) agreed++;
    }
    return compared < LEAST_PAIRS ? null : { pairs: compared, agreed };
  },
});

/** The measures with a simulated share beside them. */
const RATES = (["openRate", "clickRate", "replyRate", "conversionRate", "engagementRate"] as const).filter((m) => SIM_OF[m]);
const TEAM_ROWS = 400, STAFF_ROWS = 1000, STAFF_READS = 20_000, MOST_SUBJECTS = 40;
const agreement = { results: v.number(), pairs: v.number(), agreed: v.number() };

/** The types that have results, one indexed read each. Older rows have no type and sort before every one, so they are passed over. */
async function subjectsOf(next: (after: string) => Promise<Doc<"outcomes"> | null>): Promise<string[]> {
  const found: string[] = [];
  while (found.length < MOST_SUBJECTS) {
    const subject = (await next(found.at(-1) ?? ""))?.subject;
    if (subject === undefined) break;
    found.push(subject);
  }
  return found;
}
/** The rows that can be counted: a rate with a simulated share beside it, of a test that is still there. */
const counted = (rows: Doc<"outcomes">[]) => rows.flatMap((o) => (o.gone || o.value === undefined || o.sim === undefined ? [] : [{ team: o.team, model: o.model, run: o.run as string, value: o.value, sim: o.sim, at: o.at }]));

/**
 * For each test type and rate: how often the simulated people pointed the same way as the real numbers, between two of the team's tests.
 * A group with enough results but no pair is included, so the screen can say there is nothing to compare yet.
 * It reads the newest 400 results of each. Those that can't be counted (no share, or a deleted test) take up places among them.
 */
export const byType = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  returns: v.array(v.object({ subject: v.string(), measure: v.string(), ...agreement })),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const subjects = await subjectsOf((after) => ctx.db.query("outcomes").withIndex("by_team_subject", (q) => q.eq("team", team._id).gt("subject", after)).first());
    const groups = await Promise.all(subjects.flatMap((subject) => RATES.map(async (measure) => ({
      subject, measure,
      ...agreementOf(counted(await ctx.db.query("outcomes").withIndex("by_team_subject", (q) => q.eq("team", team._id).eq("subject", subject).eq("measure", measure)).order("desc").take(TEAM_ROWS))),
    }))));
    return groups.filter((g) => g.results >= LEAST_RESULTS);
  },
});

/** The same by the model that played the people, over every team. For the platform owner, and counts only: no team, test or note leaves it. */
export const models = internalQuery({
  args: { token: v.string() },
  returns: v.array(v.object({ subject: v.string(), model: v.string(), ...agreement })),
  handler: async (ctx, args) => {
    await onlyOwner(ctx, args.token);
    const subjects = await subjectsOf((after) => ctx.db.query("outcomes").withIndex("by_subject", (q) => q.gt("subject", after)).first());
    // Many types share one ceiling, so the query stays inside what Convex lets one read.
    const most = Math.min(STAFF_ROWS, Math.floor(STAFF_READS / Math.max(1, subjects.length * RATES.length)));
    const all = await Promise.all(subjects.map(async (subject) => {
      const totals = new Map<string, { tests: Set<string>; pairs: number; agreed: number }>();
      for (const measure of RATES) {
        const rows = counted(await ctx.db.query("outcomes").withIndex("by_subject", (q) => q.eq("subject", subject).eq("measure", measure)).order("desc").take(most));
        // Two tests are only compared inside one team and one model. A chat app's model is the person's own choice, so it is left out.
        const groups = new Map<string, { model: string; rows: typeof rows }>();
        for (const r of rows) {
          if (!r.model || r.model.startsWith("chat/")) continue;
          const key = `${r.team} ${r.model}`, group = groups.get(key) ?? { model: r.model, rows: [] };
          group.rows.push(r); groups.set(key, group);
        }
        for (const g of groups.values()) {
          const add = agreementOf(g.rows), sum = totals.get(g.model) ?? { tests: new Set<string>(), pairs: 0, agreed: 0 };
          // A test with an open rate and a click rate is still one test.
          for (const r of newestOf(g.rows)) sum.tests.add(r.run);
          totals.set(g.model, { tests: sum.tests, pairs: sum.pairs + add.pairs, agreed: sum.agreed + add.agreed });
        }
      }
      return [...totals].map(([model, t]) => ({ subject, model, results: t.tests.size, pairs: t.pairs, agreed: t.agreed }));
    }));
    return all.flat().filter((g) => g.results >= LEAST_RESULTS && g.pairs >= 1);
  },
});

const PAIR_PAGE = 20;
/**
 * One-off: older winner results get the `pair` of their run, so the score stops loading runs. Safe to run again.
 * On production: `npx convex run outcomes:pairs '{"cursor":null,"size":20}' --prod`
 */
export const pairs = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), size: v.optional(v.number()) },
  handler: async (ctx, { cursor, size }) => {
    try {
      // Each row loads its run, whose body can be 700 KB, so pages are small.
      const page = await ctx.db.query("outcomes").paginate({ cursor, numItems: size ?? PAIR_PAGE });
      for (const o of page.page) {
        if (o.measure !== "winner" || o.pair !== undefined) continue;
        const pair = (await ctx.db.get(o.run))?.pair;
        if (pair) await ctx.db.patch(o._id, { pair });
      }
      if (!page.isDone) await ctx.scheduler.runAfter(0, internal.outcomes.pairs, { cursor: page.continueCursor, size });
    } catch (e) {
      console.error(`outcomes:pairs stopped at cursor ${JSON.stringify(cursor)}. Resume with: npx convex run outcomes:pairs '{"cursor":${JSON.stringify(cursor)},"size":1}' --prod`, e);
      throw e;
    }
  },
});
