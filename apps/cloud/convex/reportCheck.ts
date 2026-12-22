// For whoever deploys: is every test's report where it should be, and is it still the same one? It changes nothing and never shows a report.
// `npx convex run reportCheck:all --prod`. The steps are in docs/ops/phase-4-reports.md, phase 5's in docs/ops/phase-5-reports.md and phase 7's in docs/ops/phase-7-connections.md.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";
import { sha256 } from "./lib";

const cursor = v.union(v.string(), v.null()), NAMES = 100;
const newer = v.object({ panel: v.number(), engaged: v.number(), who: v.number(), mark: v.number(), removedAt: v.number(), engagementRate: v.number(), /** From phase 5. */ traffic: v.number(), row: v.number(), /** From phase 6. */ campaign: v.number(), watch: v.number(), searches: v.number(), translated: v.number(), polite: v.number(), /** From phase 7: two fields, then the rows of its three tables. */ connect: v.number(), source: v.number(), connections: v.number(), connectStarts: v.number(), origins: v.number() });
const part = v.object({
  runs: v.number(), /** Tests that hold their report themselves. */ held: v.number(), bodies: v.number(),
  /** Tests without a report, or with more than one, by uuid; reports without a test, by id. */ none: v.array(v.string()), two: v.array(v.string()), orphans: v.array(v.string()),
  /** "uuid status hash" of each test but the running ones, whose reports still change. */ hashes: v.array(v.string()),
  /** Rows with something older code refuses to store. */ newer, next: cursor,
});

/** A few rows of one table at a time: a test's report can be 0.7 MB. */
export const some = internalQuery({
  args: { of: v.union(v.literal("runs"), v.literal("bodies"), v.literal("projects"), v.literal("outcomes"), v.literal("limits"), v.literal("visitorSets"), v.literal("schedules"), v.literal("usage"), v.literal("settings"), v.literal("connections"), v.literal("connectStarts"), v.literal("origins")), cursor },
  returns: part,
  handler: async (ctx, { of, cursor }) => {
    const found = { runs: 0, held: 0, bodies: 0, none: [] as string[], two: [] as string[], orphans: [] as string[], hashes: [] as string[], newer: { panel: 0, engaged: 0, who: 0, mark: 0, removedAt: 0, engagementRate: 0, traffic: 0, row: 0, campaign: 0, watch: 0, searches: 0, translated: 0, polite: 0, connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 } };
    const on = (p: { isDone: boolean; continueCursor: string }) => ({ ...found, next: p.isDone ? null : p.continueCursor });
    if (of === "runs") {
      const page = await ctx.db.query("runs").paginate({ cursor, numItems: 5 });
      for (const r of page.page) {
        const apart = await ctx.db.query("bodies").withIndex("by_run", (q) => q.eq("run", r._id)).take(2), all = [...(r.body === undefined ? [] : [r.body]), ...apart.map((b) => b.body)];
        found.runs++;
        if (r.body !== undefined) found.held++;
        if (r.panel) found.newer.panel++;
        if (r.relation === "campaign") found.newer.campaign++;
        if (r.watch) found.newer.watch++;
        if (r.translated !== undefined) found.newer.translated++;
        if (r.polite !== undefined) found.newer.polite++;
        if (r.signals?.engaged !== undefined) found.newer.engaged++;
        if (r.signals?.who) found.newer.who++;
        if (r.signals?.row !== undefined) found.newer.row++;
        if (all.length !== 1) found[all.length ? "two" : "none"].push(r.uuid);
        else if (r.status !== "running") found.hashes.push(`${r.uuid} ${r.status} ${await sha256(all[0]!)}`);
      }
      return on(page);
    }
    if (of === "bodies") {
      const page = await ctx.db.query("bodies").paginate({ cursor, numItems: 5 });
      for (const b of page.page) { found.bodies++; if (!(await ctx.db.get(b.run))) found.orphans.push(b._id); }
      return on(page);
    }
    if (of === "projects") {
      const page = await ctx.db.query("projects").paginate({ cursor, numItems: 200 });
      found.newer.removedAt = page.page.filter((p) => p.removedAt !== undefined).length;
      return on(page);
    }
    if (of === "limits") {
      const page = await ctx.db.query("limits").paginate({ cursor, numItems: 100 });
      found.newer.mark = page.page.filter((l) => l.mark !== undefined).length;
      return on(page);
    }
    if (of === "visitorSets") {
      const page = await ctx.db.query("visitorSets").paginate({ cursor, numItems: 5 }); // each can be 0.7 MB
      found.newer.traffic = page.page.filter((s) => s.traffic !== undefined).length;
      return on(page);
    }
    if (of === "schedules") {
      const page = await ctx.db.query("schedules").paginate({ cursor, numItems: 5 }); // each can be over 0.7 MB
      found.newer.watch = page.page.filter((s) => s.watch !== undefined).length;
      return on(page);
    }
    if (of === "usage") {
      const page = await ctx.db.query("usage").paginate({ cursor, numItems: 2000 });
      found.newer.searches = page.page.filter((u) => u.searches !== undefined).length;
      return on(page);
    }
    if (of === "settings") {
      const page = await ctx.db.query("settings").paginate({ cursor, numItems: 100 });
      found.newer.connect = page.page.filter((s) => s.connect !== undefined).length;
      return on(page);
    }
    if (of === "connections" || of === "connectStarts" || of === "origins") {
      const page = await ctx.db.query(of).paginate({ cursor, numItems: 500 });
      found.newer[of] = page.page.length;
      return on(page);
    }
    const page = await ctx.db.query("outcomes").paginate({ cursor, numItems: 200 });
    for (const o of page.page) { if (o.source !== undefined) found.newer.source++; if (o.measure === "engagementRate") found.newer.engagementRate++; if (o.sides?.some((s) => s.signals?.engaged !== undefined)) found.newer.engaged++; if (o.sides?.some((s) => s.signals?.who)) found.newer.who++; if (o.sides?.some((s) => s.signals?.row !== undefined)) found.newer.row++; }
    return on(page);
  },
});

/** Everything, page by page. Tests that start or end meanwhile can differ between two checks. */
export const all = internalAction({
  args: {},
  returns: v.object({
    runs: v.number(), held: v.number(), bodies: v.number(), none: v.number(), two: v.number(), orphans: v.number(), /** The first 100 of those last three. */ names: v.array(v.string()),
    /** Every report is on a row of its own, one for each test. */ ready: v.boolean(), newer,
    /** One line for each test that isn't running, by uuid. One text, because Convex limits how long a list can be. */ hashes: v.string(),
  }),
  handler: async (ctx) => {
    const sum = { runs: 0, held: 0, bodies: 0, none: 0, two: 0, orphans: 0 }, more = { panel: 0, engaged: 0, who: 0, mark: 0, removedAt: 0, engagementRate: 0, traffic: 0, row: 0, campaign: 0, watch: 0, searches: 0, translated: 0, polite: 0, connect: 0, source: 0, connections: 0, connectStarts: 0, origins: 0 }, names: string[] = [], hashes: string[] = [];
    for (const of of ["runs", "bodies", "projects", "outcomes", "limits", "visitorSets", "schedules", "usage", "settings", "connections", "connectStarts", "origins"] as const) {
      let cursor: string | null = null;
      do {
        const p: typeof part.type = await ctx.runQuery(internal.reportCheck.some, { of, cursor });
        sum.runs += p.runs; sum.held += p.held; sum.bodies += p.bodies;
        for (const k of ["none", "two", "orphans"] as const) { sum[k] += p[k].length; names.push(...p[k].map((x) => `${k} ${x}`)); }
        for (const k of ["panel", "engaged", "who", "mark", "removedAt", "engagementRate", "traffic", "row", "campaign", "watch", "searches", "translated", "polite", "connect", "source", "connections", "connectStarts", "origins"] as const) more[k] += p.newer[k];
        hashes.push(...p.hashes);
        cursor = p.next;
      } while (cursor);
    }
    return { ...sum, names: names.slice(0, NAMES), ready: !sum.held && !sum.none && !sum.two && !sum.orphans, newer: more, hashes: hashes.sort().join("\n") };
  },
});
