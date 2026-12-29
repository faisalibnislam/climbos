// What people send of a work that may not be out yet: the text, small copies, stills, and what was written down of its sound. It is deleted 30 days after the
// test, or at once when somebody asks. So are the files that came with an audit request from another website, which also go when whoever sent them is forgotten. The report stays, with its short quotes and the pictures it shows, and so do the visitors' own notes.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { caller } from "./access";
import { bodyOf, budget, changeBody, some } from "./bodies";
import { DAY, HOUR } from "./lib";
import { forgetClip } from "./listen";
import { isRead } from "./reads";

/** How long they are kept after a test ended, as the privacy page says. */
export const KEEP_FILES = 30 * DAY;
/** What the end of a test adds to its row. Counted anew when one that was stopped writes its report after all. Those of somebody who is forgotten go right after it. */
export async function untilGone(ctx: MutationCtx, run: Pick<Doc<"runs">, "_id" | "subject" | "askedFiles" | "forgotten">, now = Date.now()) {
  if (run.forgotten) { await ctx.scheduler.runAfter(0, internal.workFiles.gone, { run: run._id }); return { filesUntil: now }; }
  return isRead(run.subject) || run.askedFiles ? { filesUntil: now + KEEP_FILES } : {};
}
const isOver = (run: Doc<"runs">) => run.deletedAt !== undefined || ["finished", "failed", "interrupted"].includes(run.status);

/** Deletes an uploaded file and what was written down of it. */
export async function eraseAsset(ctx: MutationCtx, asset: Doc<"assets">) {
  await forgetClip(ctx, asset);
  // A clip goes from storage as soon as it was listened to, and only its row is left.
  if (await ctx.db.system.get(asset.file)) await ctx.storage.delete(asset.file);
  await ctx.db.delete(asset._id);
}
/** Whether another test of the team still needs a file. One whose files are gone has let go of all but the pictures its report shows. */
async function needed(ctx: MutationCtx, asset: Id<"assets">, by: Id<"runs">, needs = (other: Doc<"runs">) => !other.deletedAt) {
  for await (const link of ctx.db.query("runAssets").withIndex("by_asset", (q) => q.eq("asset", asset))) {
    if (link.run === by) continue;
    const other = await ctx.db.get(link.run);
    if (other && needs(other)) return true;
  }
  return false;
}
/** The opening of the work, which the answer key was written from, stands in the stored test. The report never shows it. */
function withoutText(body: string): string {
  try {
    const run = JSON.parse(body) as { audit?: { pages?: { text?: string }[] } };
    return run.audit?.pages?.some((p) => p.text) ? JSON.stringify({ ...run, audit: { ...run.audit, pages: run.audit.pages.map((p) => ({ ...p, text: "" })) } }) : body;
  } catch { return body; }
}

type Named = { asset?: string; name?: string };
/** A stored test without what these files were called: that can be somebody's name. Its measured checks can say it too. */
function withoutNames(body: string, gone: (asset: string) => boolean): string {
  try {
    const run = JSON.parse(body) as { setup?: { subject?: { files?: Named[]; fields?: Record<string, string> } }; audit?: { checks?: object[] } }, subject = run.setup?.subject, called = new Map<string, string>();
    for (const [n, f] of (subject?.files ?? []).entries()) if (f.asset && f.name && gone(f.asset)) called.set(f.name, `File ${n + 1}${/\.\w{1,5}$/.exec(f.name)?.[0] ?? ""}`);
    if (!called.size) return body;
    // A very short name is part of other words, so it is only looked for where it stands alone.
    const say = (_: string, x: unknown) => (typeof x === "string" ? called.get(x) ?? [...called].reduce((t, [was, now]) => (was.length > 4 ? t.replaceAll(was, now) : t), x) : x), redo = <T>(x: T): T => (x === undefined ? x : (JSON.parse(JSON.stringify(x, say)) as T));
    return JSON.stringify({ ...run, setup: { ...run.setup, subject: { ...subject, files: subject!.files!.map((f) => (f.asset && f.name && gone(f.asset) ? { ...f, name: called.get(f.name) } : f)), fields: redo(subject!.fields) } }, ...(run.audit ? { audit: { ...run.audit, checks: redo(run.audit.checks) } } : {}) });
  } catch { return body; }
}
/** What somebody sent who is forgotten goes from every test of the team that uses it, with what it was called. Gives back those that another test still plays with: they wait for it. */
async function eraseSent(ctx: MutationCtx, run: Doc<"runs">): Promise<Set<string>> {
  // Its 30 days can be over while another test still has the file, so the stored test is asked which they were.
  const waits = new Set<string>(), linked = await ctx.db.query("runAssets").withIndex("by_run", (q) => q.eq("run", run._id)).take(200), named = (subjectOf(await bodyOf(ctx, run))?.files ?? []).flatMap((f) => ctx.db.normalizeId("assets", String(f.asset)) ?? []);
  for (const id of new Set([...linked.map((l) => l.asset), ...named])) {
    const asset = await ctx.db.get(id);
    if (asset && asset.team !== run.team) continue;
    if (await needed(ctx, id, run._id, (other) => !isOver(other))) { waits.add(id); continue; }
    for await (const link of ctx.db.query("runAssets").withIndex("by_asset", (q) => q.eq("asset", id))) {
      await ctx.db.delete(link._id);
      if (link.run !== run._id) await ctx.scheduler.runAfter(0, internal.workFiles.unname, { run: link.run, asset: id });
    }
    if (asset) await eraseAsset(ctx, asset);
  }
  return waits;
}
/** In a step of its own, since a report is large. */
export const unname = internalMutation({
  args: { run: v.id("runs"), asset: v.id("assets") }, returns: v.null(),
  handler: async (ctx, args) => { const run = await ctx.db.get(args.run); if (run) { await changeBody(ctx, run, (body) => withoutNames(body, (id) => id === args.asset)); await ctx.db.patch(run._id, { body: undefined }); } return null; },
});
/** Somebody who asked for an audit is forgotten. What they sent goes now, or as soon as its test is over. */
export async function forgetFiles(ctx: MutationCtx, id: Id<"runs">) {
  const run = await ctx.db.get(id);
  if (run) await ctx.db.patch(id, { forgotten: true, ...(isOver(run) ? await untilGone(ctx, { ...run, forgotten: true }) : {}) });
}
/** Right after that, and every hour while another test still plays with a file of theirs. */
export const gone = internalMutation({
  args: { run: v.id("runs") }, returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.run);
    if (run?.forgotten && isOver(run) && (await eraseFiles(ctx, run))) await ctx.scheduler.runAfter(HOUR, internal.workFiles.gone, args);
    return null;
  },
});

/** Deletes what was sent for a test that is over, but for what its own report shows and what another test still needs. That goes with the other test's. Says whether something still has to go. */
export async function eraseFiles(ctx: MutationCtx, run: Doc<"runs">): Promise<boolean> {
  const waits = run.forgotten ? await eraseSent(ctx, run) : null;
  const shown = new Set(run.shown ?? []);
  if (!waits) for (const link of await ctx.db.query("runAssets").withIndex("by_run", (q) => q.eq("run", run._id)).take(200)) { // an hour of film has 134
    const asset = await ctx.db.get(link.asset);
    if (asset?.mime.startsWith("image/") && (shown.has(asset.name) || shown.has(asset._id))) continue;
    await ctx.db.delete(link._id);
    if (asset && !(await needed(ctx, asset._id, run._id))) await eraseAsset(ctx, asset);
  }
  if (run.link) {
    const { team, link } = run, others = await ctx.db.query("runs").withIndex("by_team_link", (q) => q.eq("team", team).eq("link", link)).take(200);
    // ";" comes right after ":", so these are all the stretches of that film.
    if (!others.some((r) => r._id !== run._id && !r.deletedAt && !r.filesGone)) for (const h of await ctx.db.query("heard").withIndex("by_key", (q) => q.eq("team", team).gte("key", `youtube:${link}:`).lt("key", `youtube:${link};`)).take(20)) await ctx.db.delete(h._id);
  }
  await changeBody(ctx, run, (body) => { const rest = withoutText(body); return waits ? withoutNames(rest, (id) => !waits.has(id)) : rest; });
  await ctx.db.patch(run._id, { body: undefined, ...(waits?.size ? { filesUntil: Date.now() + HOUR } : { filesUntil: undefined, filesGone: run.filesGone ?? Date.now() }) });
  return Boolean(waits?.size);
}

/** Every day: the tests whose 30 days are over, one in each step. */
export const round = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const run = await ctx.db.query("runs").withIndex("by_files_until", (q) => q.gt("filesUntil", 0).lte("filesUntil", Date.now())).first();
    if (!run) return null;
    await eraseFiles(ctx, run);
    await ctx.scheduler.runAfter(0, internal.workFiles.round, {});
    return null;
  },
});

/** The most works a program is told of, and how far back it is looked for them. */
const LISTED = 50, LOOKED = 1000;
/**
 * The team's works whose files are still there, the newest first, so a program that can't open a file can test one again. Each is named by the last test
 * of it: what it is, its title and form, how long it is, and until when it stays. `until` is null while that test goes on.
 */
export const list = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  returns: v.array(v.object({ uuid: v.string(), type: v.string(), title: v.string(), form: v.union(v.string(), v.null()), words: v.union(v.number(), v.null()), seconds: v.union(v.number(), v.null()), until: v.union(v.number(), v.null()) })),
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read"), left = budget(), seen = new Set<string>(), found = [];
    for (const run of await some(left, ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).order("desc"), LOOKED)) {
      if (!isRead(run.subject) || run.filesGone) continue;
      if (found.length === LISTED || left.left <= 0) break;
      const body = await bodyOf(ctx, run), s = subjectOf(body), files = (s?.files ?? []).map((f) => String(f.asset)).sort().join();
      left.left -= new TextEncoder().encode(body).length;
      // Groups and later tests of one work share its files.
      if (!files || seen.has(files)) continue;
      seen.add(files);
      const n = (k: string) => Number(s?.fields?.[k]) || null;
      found.push({ uuid: run.uuid, type: run.subject!, title: s?.title ?? "", form: s?.fields?.form ?? null, words: n("words"), seconds: n("seconds"), until: run.filesUntil ?? null });
    }
    return found;
  },
});
const subjectOf = (body: string) => { try { return (JSON.parse(body) as { setup?: { subject?: { title?: string; files?: { asset?: unknown }[]; fields?: Record<string, string> } } }).setup?.subject; } catch { return undefined; } };
