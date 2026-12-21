// What a team spent on Claude, one row per action, and the credit it added.
// climbOS staff and teams on their own key see what Anthropic charged; everyone else sees credit.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { DAY, fail } from "./lib";
import { charge } from "./money";

type Kind = "test" | "visitors" | "questions" | "translate" | "assistant" | "search" | "credit";
export type Line = { id: string; kind: Kind; label: string; by: string | null; at: number; amount: number; real: boolean; calls: number; run: string | null };

/** Older calls have no action: they are told apart by their job, a few minutes at a time. */
const OLD: Record<string, [Kind, string]> = { people: ["visitors", "Created or described visitors"], questions: ["questions", "Asked a visitor a question"], translate: ["translate", "Translated a report"] };
const KINDS = new Set<Kind>(["test", "visitors", "questions", "translate", "assistant", "search"]);
const CREDIT: Record<Doc<"ledger">["kind"], string> = { purchase: "Bought credit", refund: "Refund", grant: "Credit from climbOS" };

/** Anthropic's price, or the credit it is worth. A call on climbOS's own account or the team's key charged no credit. */
const shown = (real: boolean, u: Pick<Doc<"usage">, "cost" | "charge" | "customKey" | "house">) => (real || u.customKey ? u.cost : u.house ? charge(u.cost) : u.charge);

async function names(ctx: QueryCtx, ids: (Id<"users"> | undefined)[]) {
  const out = new Map<string, string>();
  for (const id of new Set(ids.filter(Boolean) as Id<"users">[])) { const u = await ctx.db.get(id); if (u) out.set(id, u.name || u.email); }
  return out;
}

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams"), from: v.number(), to: v.number() },
  handler: async (ctx, args) => {
    const m = await member(ctx, args.token, args.team, "viewer"), team = m.team, staff = Boolean(m.user?.staff);
    if (!(args.to > args.from) || args.to - args.from > 400 * DAY) fail("invalid", "Choose up to a year at a time.");
    const inRange = (at: number) => at >= args.from && at < args.to;
    const lines: Line[] = [], who: (Id<"users"> | undefined)[] = [];

    // Tests, live and deleted: what they cost was spent either way.
    const live = await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined).gte("date", args.from).lt("date", args.to)).order("desc").take(2000);
    const gone = (await ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).gt("deletedAt", args.from)).take(2000)).filter((r) => inRange(r.date));
    for (const r of [...live, ...gone]) {
      if (r.charged <= 0 && !r.cost) continue;
      const cost = r.cost ?? Math.floor((r.charged * 2) / 3), own = !r.house && r.cost !== undefined && r.charged === r.cost, real = staff || own;
      lines.push({ id: r.uuid, kind: "test", label: `${r.pair ? "Compared" : r.kind === "quick" ? "Quick check of" : "Tested"} ${r.host}${r.deletedAt ? " (deleted)" : ""}`, by: r.by ?? null, at: r.date, amount: real ? cost : r.house ? charge(cost) : r.charged, real, calls: 0, run: r.deletedAt ? null : r.uuid });
      who.push(r.by);
    }

    // Everything else: creating visitors, questions, translations and the assistant.
    const loose = await ctx.db.query("usage").withIndex("by_team_run", (q) => q.eq("team", team._id).eq("run", undefined).gte("at", args.from).lt("at", args.to)).take(8000);
    const acts = new Map<string, Line>();
    for (const u of loose) {
      const [oldKind, oldLabel] = OLD[u.job ?? ""] ?? ["assistant", "Asked the assistant"];
      const key = u.act ?? `old:${u.job ?? ""}:${Math.floor(u.at / (5 * 60_000))}`, real = staff || u.customKey, kind = KINDS.has(u.kind as Kind) ? (u.kind as Kind) : oldKind;
      const line = acts.get(key) ?? { id: key, kind, label: u.label ?? oldLabel, by: u.by ?? null, at: u.at, amount: 0, real, calls: 0, run: null };
      line.amount += shown(real, u); line.calls += 1; line.at = Math.min(line.at, u.at);
      acts.set(key, line); who.push(u.by);
    }
    lines.push(...acts.values());

    // Credit coming in, as plus amounts.
    const ledger = await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", team._id).gte("at", args.from).lt("at", args.to)).take(2000);
    for (const e of ledger) { lines.push({ id: e._id, kind: "credit", label: e.kind === "grant" && e.note ? `${CREDIT[e.kind]}: ${e.note}` : CREDIT[e.kind], by: e.by ?? null, at: e.at, amount: e.amount, real: false, calls: 0, run: null }); who.push(e.by); }

    const named = await names(ctx, who);
    lines.sort((a, b) => b.at - a.at);
    return { staff, lines: lines.map((l) => ({ ...l, by: l.by ? (named.get(l.by) ?? null) : null })) };
  },
});

const JOB: Record<string, string> = { prepare: "Reading the website", situations: "Reasons to visit", visitors: "Visits", report: "Writing the report", check: "Checking the findings", questions: "Questions", translate: "Translations", people: "Visitors" };

/** One test's cost, step by step. */
export const steps = internalQuery({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  handler: async (ctx, args) => {
    const m = await member(ctx, args.token, args.team, "viewer"), staff = Boolean(m.user?.staff);
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== m.team._id) fail("not_found", "That test doesn’t exist.");
    const rows = await ctx.db.query("usage").withIndex("by_run", (q) => q.eq("run", run._id)).take(8000);
    const by = new Map<string, { label: string; amount: number; calls: number }>();
    for (const u of rows) {
      const k = u.job ?? "other", s = by.get(k) ?? { label: JOB[k] ?? "Other", amount: 0, calls: 0 };
      s.amount += shown(staff || u.customKey, u); s.calls += 1; by.set(k, s);
    }
    return [...by.values()].sort((a, b) => b.amount - a.amount);
  },
});
