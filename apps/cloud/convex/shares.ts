// Links anyone can open. The token is the only key, so it is long and random.
import type { WorkTool } from "@climbos/engine/desk-parts";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller } from "./access";
import { textOf } from "./afterwards";
import { fail, randomToken } from "./lib";
import { accessSaid, isOver, opens, renewed } from "./linkRules";
import { dressOf, UNDRESSED } from "./looks";
import { imageUrl, whole } from "./runs";
import { landing } from "./same";
import { findStudy, gradeOf } from "./studies";
import { calledAll, nameOf } from "./named";
import { budget, spend } from "./bodies";

const teamArg = v.union(v.id("teams"), v.null());
/** Report parts a link shows, as the engine names them. Unknown names are dropped; all of them, or none, means every part. */
/** Links in the list. */
const LISTED = 200;
const PARTS = ["overview", "findings", "compare", "groups", "visitors", "technical", "questions"];
export const cleanParts = (asked: string[] | undefined) => { const kept = PARTS.filter((p) => asked?.includes(p)); return kept.length && kept.length < PARTS.length ? kept : undefined; };

export const create = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), /** The parts the link shows. */ parts: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    // Viewers may share reports too.
    const { team, user } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
    if (run.status !== "finished") fail("invalid", "Share the report when the test has finished.");
    const share = await shareOf(ctx, run, user?._id);
    if (args.parts !== undefined) await setPartsOf(ctx, share, args.parts);
    return { share, host: team.domain?.verified ? team.domain.host : null, access: accessSaid((await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", share)).unique())?.access) };
  },
});
async function setPartsOf(ctx: MutationCtx, token: string, parts: string[]) {
  const s = await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", token)).unique();
  if (s) await ctx.db.patch(s._id, { parts: cleanParts(parts) });
}
/** Changes which parts a report's link shows. Anyone who may share it may change it. */
export const setParts = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), parts: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
    const s = (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).find((x) => !x.study);
    if (!s) fail("not_found", "Share the report first.");
    await ctx.db.patch(s._id, { parts: cleanParts(args.parts) });
  },
});
/** Whether a battle's link hides what the competitors are called. Anyone who may share it may change it. */
export const setNames = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string(), hide: v.boolean() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
    const s = (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).find((x) => !x.study);
    if (!s) fail("not_found", "Share the report first.");
    await ctx.db.patch(s._id, { hidesNames: args.hide || undefined });
  },
});
/** One whose last day is over was as good as turned off, so sharing again gives it a new address. Who had the old one stays out, and the password stays. */
async function lives(ctx: MutationCtx, s: Doc<"shares">) {
  if (!isOver(s.access)) return s.token;
  const token = randomToken(24);
  await ctx.db.patch(s._id, { token, access: renewed(s.access) });
  // The audit request it answers names the link too: for whoever asked, and to end it when they are forgotten.
  const run = s.study ? null : await ctx.db.get(s.run), ask = run?.asked ? await ctx.db.get(run.asked) : null;
  if (ask?.share === s.token) await ctx.db.patch(ask._id, { share: token });
  return token;
}
/** The link to a finished report. One report has one link. */
export async function shareOf(ctx: MutationCtx, run: Doc<"runs">, by?: Id<"users">) {
  const old = (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).find((x) => !x.study);
  if (old) return await lives(ctx, old);
  const token = randomToken(24);
  await ctx.db.insert("shares", { team: run.team, run: run._id, token, by, createdAt: Date.now() });
  return token;
}
/** A link to the combined report of an audience test. Every audience must have finished. */
export const createStudy = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    const study = await findStudy(ctx, team._id, args.uuid), { tests } = await gradeOf(ctx, study), first = tests.find((r) => r);
    if (!first || tests.some((r) => r && r.status !== "finished")) fail("invalid", "Share the report when every audience has finished.");
    const old = await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", study.uuid)).first();
    const token = old ? await lives(ctx, old) : randomToken(24);
    if (!old) await ctx.db.insert("shares", { team: team._id, run: first._id, token, by: user?._id, createdAt: Date.now(), study: study.uuid });
    return { share: token, host: team.domain?.verified ? team.domain.host : null, access: accessSaid(isOver(old?.access) ? renewed(old?.access) : old?.access) };
  },
});
export const removeStudy = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    for (const s of await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", args.uuid)).take(20)) if (s.team === team._id) await ctx.db.delete(s._id);
  },
});
export const ofStudy = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const s = (await ctx.db.query("shares").withIndex("by_study", (q) => q.eq("study", args.uuid)).take(20)).find((x) => x.team === team._id);
    return s ? { share: s.token, host: team.domain?.verified ? team.domain.host : null, access: accessSaid(s.access) } : null;
  },
});
export const linkOf = (team: Doc<"teams">, share: string) => (team.domain?.verified ? `https://${team.domain.host}/${share}` : `${process.env.SITE_URL ?? "https://climbos.app"}/r/${share}`);
export const remove = internalMutation({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:write", "viewer");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id) return;
    for (const s of await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)) if (!s.study) await ctx.db.delete(s._id);
  },
});
export const of = internalQuery({
  args: { token: v.string(), team: teamArg, uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id) return null;
    const s = (await ctx.db.query("shares").withIndex("by_run", (q) => q.eq("run", run._id)).take(20)).find((x) => !x.study);
    return s ? { share: s.token, host: team.domain?.verified ? team.domain.host : null, parts: s.parts ?? null, hidesNames: s.hidesNames ?? false, access: accessSaid(s.access) } : null;
  },
});

/** Every link that opens a report of the team, newest first, so nobody has to remember what is public. */
export const listed = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read"), b = budget(8_000_000), found: { s: Doc<"shares">; run: Doc<"runs"> }[] = [];
    for (const s of await ctx.db.query("shares").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(LISTED)) {
      if (b.left <= 0) { b.more = true; break; }
      const run = await ctx.db.get(s.run); spend(b, run);
      if (run && !run.deletedAt) found.push({ s, run });
      if (found.length === LISTED) b.more = true;
    }
    // Those that have a link and no others, however old they are.
    const reviews: Doc<"reviews">[] = [], works: Doc<"works">[] = [], rest = budget(4_000_000), fits = (row: Doc<"reviews"> | Doc<"works">) => { if (rest.left <= 0) return !(rest.more = true); spend(rest, row); return true; };
    for await (const r of ctx.db.query("reviews").withIndex("by_team_share", (q) => q.eq("team", team._id).gt("share", ""))) if (fits(r)) reviews.push(r); else break;
    for await (const w of ctx.db.query("works").withIndex("by_team_share", (q) => q.eq("team", team._id).gt("share", ""))) if (fits(w)) works.push(w); else break;
    const called = await calledAll(ctx, team._id, [...found.map(({ run }) => run.host), ...[...reviews, ...works].flatMap((r) => r.host ?? [])]), people = new Map<string, string>();
    for (const by of [...found.map(({ s }) => s.by), ...[...reviews, ...works].map((r) => r.by)]) if (by && !people.has(by)) { const u = await ctx.db.get(by); people.set(by, u?.name || u?.email || ""); }
    return { more: b.more || rest.more, links: found.map(({ s, run }) => ({ /** The test, or the study a combined report is of. */ id: s.study ?? run.uuid, kind: (s.study ? "study" : "report") as "study" | "report" | "review" | "council" | "work", /** The desk tool a work is of. */ tool: null as WorkTool | null, title: run.name || run.title || run.short || null, on: called(run.host), url: linkOf(team, s.token), by: (s.by && people.get(s.by)) || null, at: s.createdAt, /** Whether the link shows only some parts. */ some: Boolean(s.parts), access: accessSaid(s.access) })).concat([...reviews.map((r) => ({ r, kind: r.panel ?? ("review" as const), tool: null })), ...works.map((r) => ({ r, kind: "work" as const, tool: r.tool }))].map(({ r, kind, tool }) => ({ id: r.uuid, kind, tool, title: r.title, on: r.host ? called(r.host) : "", url: linkOf(team, r.share!), by: (r.by && people.get(r.by)) || null, at: r.sharedAt ?? r.createdAt, some: false, access: accessSaid(r.access) }))).sort((a, b) => b.at - a.at) };
  },
});
/** With `asked`, the report goes to someone who asked for an audit on the team's website, so it carries the team's name even without branding of its own. */
export async function brandOf(ctx: QueryCtx, team: Doc<"teams">, asked = false) {
  const b = team.branding;
  return b?.on ? { company: b.company, color: b.color, website: b.website, footer: b.footer, logo: b.logo ? await ctx.storage.getUrl(b.logo) : null, ...(await dressOf(ctx, b)) } : asked ? { company: team.name, color: "#4d6043", website: "", footer: "", logo: null, ...UNDRESSED } : null;
}
export async function open(ctx: QueryCtx, share: string, host: string | null) {
  const s = await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", share)).unique();
  const run = s ? await ctx.db.get(s.run) : null, team = s ? await ctx.db.get(s.team) : null;
  // A team's own address shows that team's reports and nobody else's.
  if (!s || isOver(s.access) || !run || run.deletedAt || !team || team.deletedAt || (host && (team.domain?.host !== host || !team.domain.verified))) return null;
  return { s, run, team, study: s.study ?? null, parts: s.parts ?? null, hidesNames: s.hidesNames ?? false };
}
export const view = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), /** A language the team has had the report translated to. */ language: v.optional(v.string()), /** What links.enter gave for the password. */ pass: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const found = await open(ctx, args.share, args.host);
    if (!found) return null;
    // Only whose page it is. Not even what kind of report waits behind it.
    if (!(await opens(args.share, found.s.access, args.pass))) return { locked: true as const, brand: await brandOf(ctx, found.team, Boolean(found.run.asked)) };
    const download = found.s.access?.download === true;
    if (found.study) {
      // The combined report: which audiences finished, in the study's order. Each one's report is read with `part`, one query per audience,
      // since six whole reports with every visit can pass what one query may read. No translations here yet.
      const study = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", found.study!)).unique();
      if (!study || study.deletedAt || study.team !== found.team._id) return null;
      const { tests } = await gradeOf(ctx, study), parts = [];
      for (const [n, r] of tests.entries()) if (r && r.status === "finished") parts.push({ uuid: r.uuid, name: study.audiences[n]!.name, set: study.audiences[n]!.set });
      return { study: { uuid: study.uuid, host: study.host, project: await nameOf(ctx, study.team, study.host), createdAt: study.createdAt, weight: study.weight, matching: study.matching ? (JSON.parse(study.matching) as string[][]) : null, parts }, brand: await brandOf(ctx, found.team), download };
    }
    const words = args.language ? await textOf(ctx, found.run._id, `language:${args.language}`) : null;
    // Readers of a link see the report, not what it cost or who runs the team.
    const { charged: _c, limit: _l, source: _s, folder: _f, schedule: _t, pair: _p, side: _d, relation: _r, ...report } = await whole(ctx, found.run);
    return { ...report, /** Its visitors are the people who clicked an ad under test. */ fromAd: landing(found.run), study: null, words, brand: await brandOf(ctx, found.team, Boolean(found.run.asked)), parts: found.parts, hidesNames: found.hidesNames, /** Whether the page offers it as a PDF. */ download };
  },
});
/** One audience's finished report on a combined link. The link must be that study's, and the test one of its audiences. */
export const part = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), uuid: v.string(), pass: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const found = await open(ctx, args.share, args.host);
    if (!found?.study || !(await opens(args.share, found.s.access, args.pass))) return null;
    const study = await ctx.db.query("studies").withIndex("by_uuid", (q) => q.eq("uuid", found.study!)).unique();
    if (!study || study.deletedAt || study.team !== found.team._id || !study.audiences.some((a) => a.run === args.uuid)) return null;
    const r = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!r || r.study !== study.uuid || r.team !== found.team._id || r.deletedAt || r.status !== "finished") return null;
    const { charged: _c, limit: _l, source: _s, folder: _f, schedule: _t, pair: _p, side: _d, relation: _r, ...report } = await whole(ctx, r);
    return report;
  },
});
export const image = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), name: v.string(), pass: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const found = await open(ctx, args.share, args.host);
    if (!found || !(await opens(args.share, found.s.access, args.pass))) return null;
    // A combined report names its pictures "<test>~<name>", since every audience has its own.
    const named = found.study ? /^([0-9a-f-]{36})~(.+)$/.exec(args.name) : null;
    if (found.study) {
      if (!named) return null;
      const r = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", named[1]!)).unique();
      /* A combined report shows none, and on those of a shelf with real rivals stand their names. */
      return r && r.study === found.study && !r.deletedAt && !r.rivals ? await imageUrl(ctx, r._id, named[2]!) : null;
    }
    return await imageUrl(ctx, found.run._id, args.name);
  },
});
/** The team's branding, for exports and the API. */
export const brand = internalQuery({
  args: { token: v.string(), team: teamArg, /** To put on a report, which a key that reads reports may have. */ report: v.optional(v.boolean()) },
  handler: async (ctx, args) => await brandOf(ctx, (await caller(ctx, args.token, args.team, args.report ? "runs:read" : "branding:read")).team, args.token.startsWith("cos_rq_")),
});
/** A team's own icon or preview picture, for whoever has the link of a report, a review or what a desk tool made. */
export const picture = internalQuery({
  args: { share: v.string(), host: v.union(v.string(), v.null()), picture: v.union(v.literal("icon"), v.literal("preview")) },
  handler: async (ctx, args) => {
    let team = (await open(ctx, args.share, args.host))?.team ?? null;
    if (!team) {
      const made = (await ctx.db.query("reviews").withIndex("by_share", (q) => q.eq("share", args.share)).unique()) ?? (await ctx.db.query("works").withIndex("by_share", (q) => q.eq("share", args.share)).unique());
      team = made?.status === "done" && !isOver(made.access) ? await ctx.db.get(made.team) : null;
      if (!team || team.deletedAt || (args.host && (team.domain?.host !== args.host || !team.domain.verified))) return null;
    }
    const own = team.branding?.on ? team.branding.pictures : undefined, file = args.picture === "icon" ? (own?.icon ?? own?.square) : own?.preview;
    return file ? await ctx.storage.getUrl(file) : null;
  },
});
/** Whether an address belongs to a team. The web server asks before it answers for a host it doesn't know. */
export const host = internalQuery({
  args: { host: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("teams").withIndex("by_domain", (q) => q.eq("domain.host", args.host)).take(5);
    return rows.some((t) => t.domain?.verified && !t.deletedAt);
  },
});
