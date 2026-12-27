// The Monday email: for each team, grades that moved in the last week, problems seen for the first time and problems fixed.
// Nothing is sent to a team that had a quiet week, or to anyone who turned it off in Settings > Account.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { person } from "./access";
import { budget, some } from "./bodies";
import { DAY } from "./lib";
import { button, letter, list, p, quiet, small } from "./letters";
import { send } from "./mail";
import { isNews, moveOf, NOISE } from "./same";
import { calledAll, subjectCalled } from "./named";

const MOST = 8;
const CUT = "Some older tests weren’t looked at, so a grade that moved may be missing here.";
const site = () => process.env.SITE_URL ?? "https://climbos.app";

export type Moved = { host: string; before: number; after: number; uuid: string };
export type Seen = { host: string; title: string; severity: string };
export type Week = { team: string; moved: Moved[]; fresh: Seen[]; fixed: Seen[]; /** Some older tests were too much to read, so a moved grade may be missing. */ cut?: boolean };

const round = (n: number) => Math.round(n);
const sign = (d: number) => (d > 0 ? `+${d}` : String(d));

/** The email itself, or null when there is nothing to say. */
export function digestOf(w: Week, base = site()): { subject: string; text: string; html: string } | null {
  if (!w.moved.length && !w.fresh.length && !w.fixed.length) return null;
  const moved = w.moved.slice(0, MOST), fresh = w.fresh.slice(0, MOST), fixed = w.fixed.slice(0, MOST), more = (all: unknown[], shown: unknown[]) => (all.length > shown.length ? [`and ${all.length - shown.length} more`] : []);
  const parts: [string, string[]][] = [
    ["Grades that moved", [...moved.map((m) => `${m.host}: ${round(m.before)} → ${round(m.after)} (${sign(round(m.after) - round(m.before))})  ${base}/app/tests/${m.uuid}`), ...more(w.moved, moved)]],
    ["New problems", [...fresh.map((p) => `${p.host}: ${p.title} (${p.severity})`), ...more(w.fresh, fresh)]],
    ["Fixed problems", [...fixed.map((p) => `${p.host}: ${p.title}`), ...more(w.fixed, fixed)]],
  ];
  const counts = [w.moved.length && `${w.moved.length} grade${w.moved.length === 1 ? "" : "s"} moved`, w.fresh.length && `${w.fresh.length} new problem${w.fresh.length === 1 ? "" : "s"}`, w.fixed.length && `${w.fixed.length} fixed`].filter(Boolean).join(", ");
  const subject = `${w.team}: your week in climbOS (${counts})`;
  const foot = `Open the dashboard: ${base}/app/projects?view=dashboard\nStop these emails in Settings > Account: ${base}/app/settings/account`;
  const text = `${w.team}, the last seven days.\n\n${parts.filter(([, l]) => l.length).map(([h, l]) => `${h}\n${l.map((x) => `- ${x}`).join("\n")}`).join("\n\n")}\n\nGrades are from simulated visitors. Moves of ${NOISE} points or fewer are left out as normal variation.${w.cut ? ` ${CUT}` : ""}\n\n${foot}`;
  const rest = (all: unknown[], shown: unknown[]) => more(all, shown).map((text) => ({ text }));
  const html = letter({ title: "Your week in climbOS", art: "week", peek: `${w.team}: ${counts}`,
    body: p(`${w.team}, the last seven days.`)
      + list("Grades that moved", [...moved.map((m) => { const d = round(m.after) - round(m.before); return { text: m.host, href: `${base}/app/tests/${m.uuid}`, side: `${round(m.before)} → ${round(m.after)} (${sign(d)})`, tone: d < 0 ? "bad" as const : "good" as const }; }), ...rest(w.moved, moved)])
      + list("New problems", [...fresh.map((x) => ({ text: `${x.host}: ${x.title}`, side: x.severity, ...(x.severity === "critical" ? { tone: "bad" as const } : {}) })), ...rest(w.fresh, fresh)])
      + list("Fixed problems", [...fixed.map((x) => ({ text: `${x.host}: ${x.title}` })), ...rest(w.fixed, fixed)])
      + button("Open the dashboard", `${base}/app/projects?view=dashboard`) + small(`Grades are from simulated visitors. Moves of ${NOISE} points or fewer are left out as normal variation.${w.cut ? ` ${CUT}` : ""}`),
    why: quiet("Stop these emails", `${base}/app/settings/account`) });
  return { subject, text, html };
}

/** What happened in a team's sites during the week before `now`. */
export async function weekOf(ctx: MutationCtx, team: Doc<"teams">, now: number): Promise<Week> {
  const since = now - 7 * DAY;
  const room = budget(), recent = await some(room, ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc"), 300);
  const moved: Moved[] = [], problems = await ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team._id)).take(4000);
  const called = await calledAll(ctx, team._id, [...recent.filter((r) => r.date >= since).map((r) => r.host), ...problems.map((p) => p.host)]);
  for (const r of recent) {
    if (r.date < since) break;
    if (r.watch || r.asked) continue;
    const m = moveOf(r, recent);
    // An email's grade isn't its website's, so it goes by its own name.
    if (isNews(m)) moved.push({ host: r.subject ? `${subjectCalled(r, "Start")} (${called(r.host)})` : called(r.host), before: m.before, after: m.after, uuid: r.uuid });
  }
  const order = { critical: 0, high: 1, medium: 2, low: 3 } as Record<string, number>;
  const fresh = problems.filter((p) => p.state === "open" && p.first >= since).sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9)).map((p) => ({ host: called(p.host), title: p.title, severity: p.severity }));
  const fixed = problems.filter((p) => p.state === "fixed" && (p.changed ?? 0) >= since).map((p) => ({ host: called(p.host), title: p.title, severity: p.severity }));
  return { team: team.name, moved: moved.sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before)), fresh, fixed, ...(room.more && recent.length < 300 ? { cut: true } : {}) };
}

/** Teams one step asks. Each gets a job of its own, and one function may start a thousand. */
export const TEAMS = 200;
/** Monday morning: one job per team, so a large team can't hold up the others. It goes through every team, a page at a time. */
export const weekly = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("teams").paginate({ cursor: cursor ?? null, numItems: TEAMS });
    for (const t of page.page) if (!t.deletedAt) await ctx.scheduler.runAfter(0, internal.digest.team, { team: t._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.digest.weekly, { cursor: page.continueCursor });
    return null;
  },
});
export const team = internalMutation({
  args: { team: v.id("teams") },
  handler: async (ctx, args) => {
    const t = await ctx.db.get(args.team);
    if (!t || t.deletedAt) return 0;
    const mail = digestOf(await weekOf(ctx, t, Date.now()));
    if (!mail) return 0;
    let sent = 0;
    for (const m of await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", t._id)).take(200)) {
      const u = await ctx.db.get(m.user as Id<"users">);
      if (!u || u.suspended || u.digestOff) continue;
      await send(ctx, u.email, mail.subject, mail.text, { html: mail.html });
      sent++;
    }
    return sent;
  },
});

/** Whether this person gets the Monday email. */
export const of = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => ({ on: !(await person(ctx, args.token)).user.digestOff }),
});
export const set = internalMutation({
  args: { token: v.string(), on: v.boolean() },
  handler: async (ctx, args) => {
    const { user } = await person(ctx, args.token);
    await ctx.db.patch(user._id, { digestOff: args.on ? undefined : true });
  },
});
