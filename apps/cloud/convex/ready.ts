// Tells the person who started a test that its report is ready, that it paused and waits for someone, or that climbOS's own part broke.
// It is written while the test is saved, so it reads little, and what goes wrong with an email never costs a report.
// Tests that belong together (a comparison, or one test with several audiences) send one email, once all of them have ended.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { membership, person } from "./access";
import { COUNCIL_NOTE } from "@climbos/engine/council-parts";
import { type Budget, budget, some } from "./bodies";
import { cut } from "./cut";
import { MINUTE } from "./lib";
import { button, letter as page, p, pair, quiet, small } from "./letters";
import { send } from "./mail";
import { saysCredits } from "./money";
import { testCalled } from "./named";
import { letter as letterOf } from "./schedules";
import { gradeOf } from "./studies";

/** Said to the person when something of climbOS's own ended their test. */
export const OUR_SIDE = "Something on climbOS’s side failed, so the test stopped without a report.";
/**
 * The engine's and the runner's words for a failure that is climbOS's own: Claude couldn't be reached on climbOS's account, or its answer was no use.
 * A website that didn't open, a file that can't be read and the team's own key aren't among them. A runner marks its own faults (`ours` in runs.save); Claude's, and those of an older runner, are known by these words, which a test holds to the engine's.
 */
const OURS = ["Claude’s answer was cut off.", "Claude’s answer couldn’t be read.", "Claude couldn’t read the request.", "climbOS can’t reach Claude right now.", "climbOS isn’t connected to Claude yet.", "Web search is turned off for climbOS’s Claude account", "climbOS’s server was too busy", "The work of this test couldn’t be loaded.", "A picture of this test couldn’t be loaded."];
export const climbosFault = (said: string | undefined): boolean => OURS.some((x) => said?.includes(x));
/** What a test says when Claude was too busy for too long and it paused itself: the engine's BUSY_PAUSE, which a test compares. */
export const BUSY = "The AI service is busy, so the test is paused. Resume it to try again.";
const site = () => process.env.SITE_URL ?? "https://climbos.app";
const over = (r: Doc<"runs">) => ["finished", "failed", "interrupted"].includes(r.status);
const line = (s: string | undefined) => cut((s ?? "").replace(/\s+/g, " ").trim(), 300);

/** The most one email reads of the tests it is about, in bytes. Tests of today are a few KB each; older ones hold their report and don't fit. */
const READ = 300_000;
/**
 * Call after a test's status changed and was kept, with the test as it is now. One that ended without a report matters only to the others it belongs with.
 * A watch writes its own notes, also when its test paused. Gives back how many bytes of tests it read.
 */
export async function tellPerson(ctx: MutationCtx, run: Doc<"runs">): Promise<number> {
  const room = budget(READ);
  if (!run.by || run.deletedAt || (run.watch && run.schedule === run.watch) || !(run.status === "finished" || run.status === "paused" || (over(run) && (run.pair || run.study)))) return 0;
  try { await write(ctx, run, room); } catch (e) { console.error(`The email about test ${run.uuid} could not be written`, e instanceof Error ? e.message : ""); }
  return READ - room.left;
}

const SMALL = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
/** What an audience test is called. Of a website, that website. Of anything else, how many groups got it: “two groups on your podcast episode”. */
async function studyCalled(ctx: MutationCtx, first: Doc<"runs">, groups: number) {
  const name = await testCalled(ctx, first, "your");
  return first.subject ? `${SMALL[groups] ?? groups} groups on ${name}` : name;
}

/** The tests one email is about, the first one first, with their name, their page and the grade they have together. */
async function groupOf(ctx: MutationCtx, run: Doc<"runs">, room: Budget) {
  const study = run.study ? await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", run.study!)).unique() : null;
  if (study && !study.deletedAt) {
    const { tests, score, cut: short } = await gradeOf(ctx, study, room), all = tests.filter((r) => r !== null);
    return { all, whole: !short, name: await studyCalled(ctx, all[0] ?? run, study.audiences.length), what: "report", href: `/app/studies/${study.uuid}`, score, headline: "" };
  }
  if (run.pair) {
    const rows = await some(room, ctx.db.query("runs").withIndex("by_pair", (q) => q.eq("pair", run.pair)), 4);
    const all = rows.filter((r) => r.team === run.team && !r.deletedAt).sort((a, b) => (a.side ?? 0) - (b.side ?? 0));
    // An ad and its page, or a campaign, are one journey. The others are compared.
    return { all, whole: !room.more, name: await testCalled(ctx, all[0] ?? run, "your"), what: run.relation === "adToPage" || run.relation === "campaign" ? "report" : "comparison", href: `/app/compare/${run.pair}`, score: null, headline: "" };
  }
  return { all: [run], whole: true, name: await testCalled(ctx, run, "your"), what: "report", href: `/app/tests/${run.uuid}`, score: run.condition || run.retest ? null : (run.score ?? null), headline: line(run.copy ? `${run.headline ?? ""} Tested on a saved copy of the website.`.trim() : run.headline) };
}

/** Why it paused, when that is something its person has to know. A person's own pause isn't. */
function whyPaused(r: Doc<"runs">): { reason: string; said: string } | null {
  if (r.pause === "limit") return { reason: "limit", said: `It reached its limit of ${saysCredits(r.limit)}. The team’s owner or an admin can let it spend more.` };
  if (r.pause === "credit") return { reason: "credit", said: "The team doesn’t have enough credits left. Once it has more, someone can continue the test." };
  if (r.pause === "month") return { reason: "month", said: "climbOS has reached its own limit for this month. You can continue the test once climbOS has raised it." };
  return r.stage === BUSY ? { reason: "busy", said: "The AI service was too busy, so the test paused itself. Resume it in a few minutes." } : null;
}

/** Who gets these emails about a test: the person who started it, while they are in the team and want them. */
async function toOf(ctx: MutationCtx, run: Doc<"runs">) {
  const to = run.by ? await ctx.db.get(run.by) : null;
  return to && !to.suspended && !to.readyOff && (await membership(ctx, to._id, run.team)) ? to : null;
}
/**
 * Call when climbOS's own part ended a test without a report, with the test as it is now and what it says of itself, its credit included.
 * A scheduled test is told too: its schedule only speaks of grades. A watch writes its own note. Tests that belong together send one.
 */
export async function tellBroken(ctx: MutationCtx, run: Doc<"runs">, said: string): Promise<void> {
  if (run.deletedAt || (run.watch && run.schedule === run.watch)) return;
  try {
    const to = await toOf(ctx, run);
    if (!to) return;
    const { all, name, href } = await groupOf(ctx, run, budget(READ));
    if (all.some((r) => r._id !== run._id && r.told === "broke")) return;
    if (run.told !== "ready") await ctx.db.patch(run._id, { told: "broke" });
    const settings = `${site()}/app/settings/account`, link = site() + href;
    await send(ctx, to.email, `Your test of ${name} stopped`, `${said}\n\nOpen the test: ${link}\n\nStop these emails: ${settings}`, {
      html: page({ title: "Your test stopped", art: "watch", peek: said, body: p(name, "font-weight:600;margin-bottom:8px;") + p(said) + button("Open the test", link), why: quiet("Stop these emails", settings) }),
    });
  } catch (e) { console.error(`The email about test ${run.uuid} could not be written`, e instanceof Error ? e.message : ""); }
}

async function write(ctx: MutationCtx, run: Doc<"runs">, room: Budget): Promise<void> {
  const to = await toOf(ctx, run);
  if (!to) return;
  const settings = `${site()}/app/settings/account`, why = quiet("Stop these emails", settings), stop = `Stop these emails: ${settings}`;

  if (run.status === "paused") {
    const paused = whyPaused(run);
    if (!paused) return;
    const { all, name, href } = await groupOf(ctx, run, room);
    const told = all.some((r) => r._id !== run._id && r.status === "paused" && r.told === paused.reason);
    await ctx.db.patch(run._id, { told: paused.reason });
    if (told) return;
    const link = site() + href, rest = "Nothing is lost. It goes on from where it stopped.";
    await send(ctx, to.email, `Your test of ${name} is paused`, `${paused.said}\n\n${rest}\n\nOpen the test: ${link}\n\n${stop}`, {
      html: page({ title: "Your test is paused", art: paused.reason === "busy" ? "words" : "credit", peek: paused.said, body: p(name, "font-weight:600;margin-bottom:8px;") + p(paused.said) + p(rest) + button("Open the test", link), why }),
    });
    return;
  }

  // A schedule tests again and again, and says itself when the grade fell.
  if (run.schedule) return;
  const { all, whole, name, what, href, score, headline } = await groupOf(ctx, run, room);
  if (!whole || !all.every(over) || !all.some((r) => r.status === "finished") || all.some((r) => r.told === "ready")) return;
  await ctx.db.patch(run._id, { told: "ready" });
  const compares = what === "comparison", subject = `Your ${what} ${compares ? "for" : "on"} ${name} is ready`, link = site() + href;
  const points = score === null ? null : String(Math.round(score)), note = "The visitors are simulated. They are good at finding problems and don’t predict sales.";
  const text = [...(score === null ? [] : [`Grade: ${letterOf(score)} (${points} out of 100)`]), ...(headline ? [headline] : []), `Read it: ${link}`, note, stop].join("\n\n");
  const body = p(name, "font-weight:600;margin-bottom:12px;") + (score === null ? "" : pair(["Grade", letterOf(score)], ["Out of 100", points!], "#eef9dd")) + (headline ? p(headline) : "") + button(compares ? "See the comparison" : "Read the report", link) + small(note);
  await send(ctx, to.email, subject, text, { html: page({ title: `Your ${what} is ready`, art: "words", peek: headline || `${subject}.`, body, why }) });
}

/** One that stopped sooner than this stopped before the eyes of whoever started it. */
const A_WHILE = 2 * MINUTE;
/**
 * Tells whoever started a design review that it is through, when it was a long one: a flow is walked on two devices first, so nobody waits before the page. `r` is the review as it is now.
 * One that stopped is told of too, when that took a while. The bell rings either way, and the email is for those who want to hear of their tests.
 */
export async function tellReview(ctx: MutationCtx, r: Doc<"reviews">): Promise<void> {
  const done = r.status === "done";
  if (r.kind !== "flow" || !r.by || (!done && (r.began ?? 0) > Date.now() - A_WHILE)) return;
  try {
    const to = await ctx.db.get(r.by);
    if (!to || to.suspended || !(await membership(ctx, to._id, r.team))) return;
    const name = `“${cut(r.title, 80)}”`, href = `/app/council/reviews/${r.uuid}`, link = site() + href, said = line(done ? r.first : r.error), settings = `${site()}/app/settings/account`, end = done ? "is ready" : "stopped";
    await ctx.db.insert("notifications", { user: to._id, team: r.team, kind: "reviewed", review: r._id, by: to._id, at: Date.now() });
    if (to.readyOff) return;
    await send(ctx, to.email, `Your design review ${name} ${end}`, [...(said ? [done ? `Do this first: ${said}` : said] : []), `${done ? "Read it" : "Open it"}: ${link}`, ...(done ? [COUNCIL_NOTE] : []), `Stop these emails: ${settings}`].join("\n\n"), {
      html: page({ title: `Your design review ${end}`, art: done ? "words" : "watch", peek: said || `Your design review ${name} ${end}.`, body: p(name, "font-weight:600;margin-bottom:8px;") + (said ? p(done ? `Do this first: ${said}` : said) : "") + button(done ? "Read the review" : "Open the review", link) + (done ? small(COUNCIL_NOTE) : ""), why: quiet("Stop these emails", settings) }),
    });
  } catch (e) { console.error(`The email about design review ${r.uuid} could not be written`, e instanceof Error ? e.message : ""); }
}

/** Whether this person gets these emails. */
export const of = internalQuery({ args: { token: v.string() }, handler: async (ctx, args) => ({ on: !(await person(ctx, args.token)).user.readyOff }) });
export const set = internalMutation({
  args: { token: v.string(), on: v.boolean() },
  handler: async (ctx, args) => {
    const { user } = await person(ctx, args.token);
    await ctx.db.patch(user._id, { readyOff: args.on ? undefined : true });
  },
});
