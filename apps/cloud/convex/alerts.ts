// What needs a person at climbOS: payments that went wrong, tests that keep breaking, a team that suddenly spends far more. Shown at the top of Admin.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { platformOwners } from "./access";
import { dayOf } from "./days";
import { button, letter, p } from "./letters";
import { DAY } from "./lib";
import { send } from "./mail";
import { CREDIT, saysCredits } from "./money";

type Kind = Doc<"alerts">["kind"];
/** Notes something once for each `key`. With `mail`, the platform owner hears of it at once. */
export async function raise(ctx: MutationCtx, a: { kind: Kind; key: string; team?: Id<"teams">; text: string; mail?: string }) {
  if (await ctx.db.query("alerts").withIndex("by_key", (q) => q.eq("key", a.key)).unique()) return;
  await ctx.db.insert("alerts", { kind: a.kind, key: a.key, team: a.team, text: a.text, at: Date.now() });
  const link = `${process.env.SITE_URL ?? "https://climbos.app"}/app/admin`;
  if (a.mail) for (const to of platformOwners()) await send(ctx, to, a.mail, `${a.text}\n\nOpen Admin: ${link}`, { html: letter({ title: a.mail, art: "credit", peek: a.text, body: p(a.text) + button("Open Admin", link) }) });
}
/** A card that works again settles what it was refused before. */
export async function settled(ctx: MutationCtx, team: Id<"teams">, kind: Kind) {
  for (const a of await ctx.db.query("alerts").withIndex("by_team", (q) => q.eq("team", team).eq("done", undefined)).take(50)) if (a.kind === kind) await ctx.db.patch(a._id, { done: Date.now() });
}

const BROKEN = 3;
/** Called for each test that ended without a report. The third within a day is worth a look. */
export async function brokeAgain(ctx: MutationCtx, run: Doc<"runs">) {
  const recent = await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", run.team).eq("deletedAt", undefined).gte("date", Date.now() - DAY)).order("desc").take(20), broken = recent.filter((r) => r.status === "failed");
  if (broken.length >= BROKEN) await raise(ctx, { kind: "tests", key: `tests:${run.team}:${dayOf(Date.now())}`, team: run.team, text: `${broken.length} of its last ${recent.length} tests ended without a report.` });
}

/** Teams looked at in one step, the days a team is compared with, and from how many credits and how many times its usual day it counts. */
const STEP = 50, DAYS = 14, LEAST = 2000 * CREDIT, TIMES = 5, /** For a team without a past. */ NEW = 5000 * CREDIT;
export const look = internalMutation({
  args: { day: v.optional(v.string()), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const today = args.day ?? dayOf(Date.now()), page = await ctx.db.query("spends").withIndex("by_used", (q) => q.eq("period", today).gte("used", LEAST)).order("desc").paginate({ cursor: args.cursor ?? null, numItems: STEP });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.alerts.look, { day: today, cursor: page.continueCursor });
    for (const row of page.page) {
      const past = (await ctx.db.query("spends").withIndex("by_team", (q) => q.eq("team", row.team).gte("period", dayOf(Date.now() - DAYS * DAY)).lt("period", today)).take(2 * DAYS)).filter((r) => r.period.length === 10);
      const first = past[0]?.period, days = first ? Math.max(1, Math.round((Date.parse(today) - Date.parse(first)) / DAY)) : 0, usual = days ? past.reduce((n, r) => n + r.used, 0) / days : 0;
      if (usual ? row.used >= TIMES * usual : row.used >= NEW)
        await raise(ctx, { kind: "fast", key: `fast:${row.team}:${today}`, team: row.team, text: usual ? `It used ${saysCredits(row.used)} today, and about ${saysCredits(usual)} on other days.` : `It used ${saysCredits(row.used)} on its first day.` });
    }
  },
});
