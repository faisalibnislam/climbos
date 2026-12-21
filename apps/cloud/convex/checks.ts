// Check history: how each measured check of one website did, test after test. Read from the reports themselves.
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { member } from "./access";
import { bodyOf, budget, spend } from "./bodies";

/** Reports read, newest first. Each body can be large, so this stays small. */
const TESTS = 12;
type Check = { id: string; area: string; title: string; result: string };
const norm = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");

export const history = internalQuery({
  args: { token: v.string(), team: v.id("teams"), host: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer");
    const list = ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", team._id).eq("host", norm(args.host)).eq("deletedAt", undefined)).order("desc"), room = budget(12_000_000), studies = new Set<string>();
    let looked = 0;
    const tests: { uuid: string; date: number; pages: number; checks: Record<string, string> }[] = [], about = new Map<string, { area: string; title: string }>();
    for await (const r of list) {
      if (tests.length >= TESTS || ++looked > TESTS * 3) break;
      if (room.left <= 0) { room.more = true; break; }
      spend(room, r);
      // A trial condition measures the same site; the other side of a comparison is another one.
      if (r.side || r.status !== "finished") continue;
      // Tests of several audiences measure the site once each; one of them is enough.
      if (r.study && studies.has(r.study)) continue;
      let audit: { checks?: Check[]; pages?: unknown[] } | undefined;
      const body = await bodyOf(ctx, r);
      if (r.body === undefined) spend(room, { body });
      try { audit = (JSON.parse(body) as { audit?: typeof audit }).audit; } catch { continue; }
      if (!audit?.checks?.length) continue;
      if (r.study) studies.add(r.study);
      const checks: Record<string, string> = {};
      for (const c of audit.checks) { checks[c.id] = c.result; if (!about.has(c.id)) about.set(c.id, { area: c.area, title: c.title }); }
      tests.push({ uuid: r.uuid, date: r.date, pages: audit.pages?.length ?? 0, checks });
    }
    return { tests: tests.reverse(), checks: [...about].map(([id, a]) => ({ id, ...a })), /** There are older tests that were too much to read. */ more: room.more };
  },
});
