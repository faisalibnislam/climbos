// One history for everything that happens to a person, a company or a deal. Every part writes here with `happen`, and automations and segments hear it from here.
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller } from "./access";
import { fail, normEmail } from "./lib";
import { happeningKind } from "./tables/shared";

export type Happening = {
  kind: Infer<typeof happeningKind>; title: string; key: string; person?: string; company?: string; deal?: string; email?: string; host?: string; about?: string;
  data?: Record<string, unknown>; by?: Id<"users">; at?: number;
};

/** Writes it once. Answers its id, or null when the key was already there. */
export async function happen(ctx: MutationCtx, team: Id<"teams">, h: Happening) {
  if (await ctx.db.query("happenings").withIndex("by_key", (q) => q.eq("team", team).eq("key", h.key)).first()) return null;
  const data = JSON.stringify(h.data ?? {}), { data: _, email, ...rest } = h;
  if (data.length > 8000) throw new Error(`The details of ${h.kind} are too long`);
  const id = await ctx.db.insert("happenings", { ...rest, ...(email ? { email: normEmail(email) } : {}), title: h.title.slice(0, 300), team, data, at: h.at ?? Date.now() });
  if (!h.data?.earlier) await ctx.scheduler.runAfter(0, internal.automations.heard, { id }); // what happened before something was connected is history, not news
  return id;
}

/** For actions, which can't write themselves. */
export const write = internalMutation({
  args: {
    team: v.id("teams"),
    list: v.array(v.object({
      kind: happeningKind, title: v.string(), key: v.string(), person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), email: v.optional(v.string()), host: v.optional(v.string()), about: v.optional(v.string()),
      data: v.optional(v.record(v.string(), v.any())), by: v.optional(v.id("users")), at: v.optional(v.number()),
    })),
  },
  returns: v.number(),
  handler: async (ctx, { team, list }) => { let n = 0; for (const h of list) if (await happen(ctx, team, h)) n++; return n; },
});

export const shown = (h: Doc<"happenings">, names: Map<string, string>) => ({
  id: h._id as string, kind: h.kind, title: h.title, person: h.person ?? null, company: h.company ?? null, deal: h.deal ?? null, email: h.email ?? null, host: h.host ?? null, about: h.about ?? null,
  data: JSON.parse(h.data) as Record<string, unknown>, by: h.by ? (names.get(h.by) ?? null) : null, at: h.at,
});
export async function namesOf(ctx: QueryCtx, ids: (Id<"users"> | undefined)[]) {
  const names = new Map<string, string>();
  for (const id of new Set(ids)) { const u = id && (await ctx.db.get(id)); if (u) names.set(u._id, u.name || u.email); }
  return names;
}

/** The newest first, for one record or for the whole team. `before` is the `at` of the last one shown. */
export const list = internalQuery({
  args: {
    token: v.string(), team: v.union(v.id("teams"), v.null()), person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), kind: v.optional(happeningKind), about: v.optional(v.string()),
    before: v.optional(v.number()), most: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, end = a.before ?? Number.MAX_SAFE_INTEGER, most = Math.min(Math.max(a.most ?? 50, 1), 200);
    if ([a.person, a.company, a.deal].filter(Boolean).length > 1) fail("invalid", "Ask for one record at a time.");
    const q = ctx.db.query("happenings");
    const rows = a.person ? q.withIndex("by_person", (x) => x.eq("team", t).eq("person", a.person).lt("at", end))
      : a.company ? q.withIndex("by_company", (x) => x.eq("team", t).eq("company", a.company).lt("at", end))
      : a.deal ? q.withIndex("by_deal", (x) => x.eq("team", t).eq("deal", a.deal).lt("at", end))
      : a.kind && a.about ? q.withIndex("by_about", (x) => x.eq("team", t).eq("kind", a.kind!).eq("about", a.about).lt("at", end))
      : a.kind ? q.withIndex("by_kind", (x) => x.eq("team", t).eq("kind", a.kind!).lt("at", end))
      : q.withIndex("by_team", (x) => x.eq("team", t).lt("at", end));
    const found = await rows.order("desc").take(most + 1), names = await namesOf(ctx, found.map((h) => h.by));
    return { items: found.slice(0, most).map((h) => shown(h, names)), more: found.length > most };
  },
});
