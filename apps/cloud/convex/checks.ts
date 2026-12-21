// Check history: how each measured check of one website did, test after test. Read from the reports themselves.
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { member } from "./access";

/** Reports read, newest first. Each body can be large, so this stays small. */
const TESTS = 12;
type Check = { id: string; area: string; title: string; result: string };
const norm = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");

export const history = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const rows = await ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", norm(args.host)).eq("deletedAt", undefined)).order("desc").take(TESTS * 3);
    const tests: { uuid: string; date: number; pages: number; checks: Record<string, string> }[] = [], about = new Map<string, { area: string; title: string }>();
    for (const r of rows) {
      if (tests.length >= TESTS) break;
      // A trial condition measures the same site; the other side of a comparison is another one.
      if (r.side === 1 || r.status !== "finished") continue;
      let audit: { checks?: Check[]; pages?: unknown[] } | undefined;
      try { audit = (JSON.parse(r.body) as { audit?: typeof audit }).audit; } catch { continue; }
      if (!audit?.checks?.length) continue;
      // Tests of several audiences measure the site once each; one of them is enough.
      if (r.study && tests.some((t) => t.uuid !== r.uuid && rows.find((x) => x.uuid === t.uuid)?.study === r.study)) continue;
      const checks: Record<string, string> = {};
      for (const c of audit.checks) { checks[c.id] = c.result; if (!about.has(c.id)) about.set(c.id, { area: c.area, title: c.title }); }
      tests.push({ uuid: r.uuid, date: r.date, pages: audit.pages?.length ?? 0, checks });
    }
    return { tests: tests.reverse(), checks: [...about].map(([id, a]) => ({ id, ...a })) };
  },
});
