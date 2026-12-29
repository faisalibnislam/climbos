// Slack and Microsoft Teams channels: a team's owner or admins add an incoming-webhook address, and climbOS posts
// there when a website's grade drops or someone is mentioned in a comment. The address is a secret, so it is sealed.
import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { budget, firstOf, inPart, PART } from "./bodies";
import { member, note } from "./access";
import { fail, seal, unseal } from "./lib";
import { sameScale, sameSubject } from "./same";
import { calledIn, subjectCalled } from "./named";

const MOST = 10, kind = v.union(v.literal("slack"), v.literal("teams")), event = v.union(v.literal("grade.dropped"), v.literal("mention"));
export type ChannelEvent = "grade.dropped" | "mention" | "request";
export type Message = { title: string; text: string; link: string };
const site = () => process.env.SITE_URL ?? "https://climbos.app";

/** Only Slack's and Microsoft's own webhook addresses, over https, with nothing that could point elsewhere. */
export function checkHook(kind: "slack" | "teams", value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return fail("invalid", "That isn’t a web address."); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port) fail("invalid", "Use the https address the app gave you.");
  if (kind === "slack" && (host !== "hooks.slack.com" || !/^\/(services|triggers|workflows)\/[\w/-]+$/.test(url.pathname))) fail("invalid", "A Slack address starts with https://hooks.slack.com/services/.");
  if (kind === "teams" && !teamsHost(host)) fail("invalid", "Use the address of a Teams Workflows webhook (it ends in .logic.azure.com or .environment.api.powerplatform.com) or of an older Incoming Webhook (.webhook.office.com).");
  return url.toString();
}
/** Microsoft's own addresses: older Office 365 connectors, and the Power Automate Workflows that replace them. Never one with a trailing dot. */
const legacyTeams = (host: string) => /^[a-z0-9-]+\.webhook\.office\.com$/.test(host);
const workflowHost = (host: string) => /^([a-z0-9-]+\.)+(logic\.azure\.com|environment\.api\.powerplatform\.com)$/.test(host);
const teamsHost = (host: string) => legacyTeams(host) || workflowHost(host);
/** Whether a Teams address is a Workflows webhook, which takes an Adaptive Card instead of a message card. */
export function isWorkflow(url: string) {
  try { return workflowHost(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

/** What each app expects: Slack takes text with its own link format; Teams Workflows an Adaptive Card; an older Teams connector a message card. */
export function payload(kind: "slack" | "teams", m: Message, url = "") {
  const clean = (s: string) => s.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);
  if (kind === "slack") return { text: `*${clean(m.title)}*${m.text ? `\n${clean(m.text)}` : ""}\n<${m.link}|Open in climbOS>` };
  if (isWorkflow(url)) return {
    type: "message",
    attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
      body: [{ type: "TextBlock", text: m.title, weight: "Bolder", size: "Medium", wrap: true }, ...(m.text ? [{ type: "TextBlock", text: m.text, wrap: true }] : [])],
      actions: [{ type: "Action.OpenUrl", title: "Open in climbOS", url: m.link }],
    } }],
  };
  return { "@type": "MessageCard", "@context": "https://schema.org/extensions", summary: m.title, themeColor: "4D6043", title: m.title, text: m.text || " ", potentialAction: [{ "@type": "OpenUri", name: "Open in climbOS", targets: [{ os: "default", uri: m.link }] }] };
}

/** Posts to every channel of the team that wants this event. Sending happens after the change is saved. */
export async function tellChannels(ctx: MutationCtx, team: Id<"teams">, e: ChannelEvent, m: Message, only?: (c: Doc<"channels">) => boolean) {
  for (const c of await ctx.db.query("channels").withIndex("by_team", (q) => q.eq("team", team)).take(MOST)) {
    // Audit requests are switched on for each connection, and then go to every channel.
    if ((e === "request" || c.events.includes(e)) && (!only || only(c))) await ctx.scheduler.runAfter(0, internal.channels.post, { id: c._id, title: cut(m.title, 300), text: cut(m.text, 1500), link: m.link });
  }
}

/** A graded test of the team's own site: no competitor side, trial condition, retest, version comparison or quick test, no ad that sends its people on to a page, and nothing of a watched competitor. */
const ownGraded = (r: Doc<"runs">) => r.score !== undefined && !r.watch && !r.condition && !r.side && !r.retest && !r.retestOf && !["versions", "adToPage", "campaign"].includes(r.relation ?? "") && r.kind !== "quick";
/** After a test finishes: tells channels when the grade fell from the site's previous graded test (same audience and subject, no trial conditions). */
export async function gradeDropped(ctx: MutationCtx, run: Doc<"runs">) {
  if (!ownGraded(run) || run.deletedAt) return;
  const channels = (await ctx.db.query("channels").withIndex("by_team", (q) => q.eq("team", run.team)).take(MOST)).filter((c) => c.events.includes("grade.dropped"));
  if (!channels.length) return;
  // One that isn't of the website is held against the test it was started again from, and no other.
  if (run.subject) {
    const old = run.again ? await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", run.again!)).unique() : null;
    if (old && old.team === run.team && !old.deletedAt && likeIt(run)(old)) await tellDrop(ctx, run, old);
    return;
  }
  // Nearly always the first one. It runs while a report is being saved, so it must never read too much for that.
  const before = await firstOf(budget(3_000_000), earlierOf(ctx, run), LOOKED, likeIt(run));
  if (before === "cut") {
    console.warn(`Grade drop of test ${run.uuid}: the earlier tests are too large to read at once, so it looks on in parts`);
    await ctx.scheduler.runAfter(0, internal.channels.lookBack, { run: run._id, cursor: null, looked: 0 });
  } else if (before) await tellDrop(ctx, run, before);
}
/** How many earlier tests are looked through for the one to compare with. */
const LOOKED = 30;
const earlierOf = (ctx: MutationCtx, run: Doc<"runs">) => ctx.db.query("runs").withIndex("by_team_host", (q) => q.eq("team", run.team).eq("host", run.host).eq("deletedAt", undefined).lt("date", run.date)).order("desc");
const likeIt = (run: Doc<"runs">) => (r: Doc<"runs">) => r.status === "finished" && ownGraded(r) && (r.audience?.set ?? null) === (run.audience?.set ?? null) && sameSubject(r.subject, run.subject) && !r.copy === !run.copy && sameScale(r, run);
/** `gradeDropped` once more, a few tests at a time, when they were too large to read while the report was being saved. */
export const lookBack = internalMutation({
  args: { run: v.id("runs"), cursor: v.union(v.string(), v.null()), looked: v.number() },
  returns: v.union(v.object({ cursor: v.string(), looked: v.number() }), v.null()),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.run);
    if (!run || run.deletedAt || !ownGraded(run)) return null;
    const { row, next } = inPart(await earlierOf(ctx, run).paginate({ cursor: args.cursor, numItems: PART }), args.looked, LOOKED, likeIt(run));
    if (row) await tellDrop(ctx, run, row);
    if (next) await ctx.scheduler.runAfter(0, internal.channels.lookBack, { run: run._id, ...next });
    return next;
  },
});
async function tellDrop(ctx: MutationCtx, run: Doc<"runs">, before: Doc<"runs">) {
  const fell = before.score! - run.score!;
  const who = run.audience ? ` (${run.audience.name})` : "", called = await calledIn(ctx, run.team, run.host), what = run.subject ? `${run.title?.trim() ? `“${subjectCalled(run)}”` : subjectCalled(run, "Start")} for ${called}` : called;
  await tellChannels(ctx, run.team, "grade.dropped", {
    title: `${what}${who} dropped ${Math.round(fell)} points, from ${Math.round(before.score!)} to ${Math.round(run.score!)}`,
    text: cut((run.headline ?? "").replace(/\s+/g, " "), 300), link: `${site()}/app/tests/${run.uuid}?tab=compare`,
  }, (c) => fell >= c.drop);
}

const toRow = (c: Doc<"channels">) => ({ id: c._id as string, kind: c.kind, label: c.label, tail: c.tail, events: c.events, drop: c.drop, last: c.last ?? null, createdAt: c.createdAt });

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    return (await ctx.db.query("channels").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).map(toRow);
  },
});

export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), kind, url: v.string(), label: v.string(), events: v.array(event), drop: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    const url = checkHook(args.kind, args.url), label = cut(args.label.replace(/\s+/g, " ").trim(), 80) || (args.kind === "slack" ? "Slack" : "Teams");
    if (!args.events.length) fail("invalid", "Choose what to post.");
    if ((await ctx.db.query("channels").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).length >= MOST) fail("invalid", `A team can have ${MOST} channels.`);
    const id = await ctx.db.insert("channels", { team: team._id, kind: args.kind, label, sealed: await seal(url, team._id), tail: url.slice(-6), events: [...new Set(args.events)], drop: dropOf(args.drop), by: user._id, createdAt: Date.now() });
    await note(ctx, `Added a ${args.kind === "slack" ? "Slack" : "Teams"} channel`, { team: team._id, user: user._id });
    return id as string;
  },
});
const dropOf = (d: number | undefined) => Math.min(50, Math.max(1, Math.round(d ?? 5)));

export const change = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), events: v.optional(v.array(event)), drop: v.optional(v.number()), label: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), c = await mine(ctx, team._id, args.id);
    if (args.events && !args.events.length) fail("invalid", "Choose what to post, or remove the channel.");
    await ctx.db.patch(c._id, { ...(args.events ? { events: [...new Set(args.events)] } : {}), ...(args.drop !== undefined ? { drop: dropOf(args.drop) } : {}), ...(args.label !== undefined ? { label: cut(args.label.replace(/\s+/g, " ").trim(), 80) || c.label } : {}) });
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), c = await mine(ctx, team._id, args.id);
    await ctx.db.delete(c._id);
    await note(ctx, `Removed a ${c.kind === "slack" ? "Slack" : "Teams"} channel`, { team: team._id, user: user._id });
  },
});
/** Sends a short test message, so the admin sees it arrive. The answer shows in the list. */
export const test = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), c = await mine(ctx, team._id, args.id);
    await ctx.db.patch(c._id, { last: undefined });
    await ctx.scheduler.runAfter(0, internal.channels.post, { id: c._id, title: "Test message", text: `${user.name || "Someone"} connected this channel. Grade drops and mentions will appear here.`, link: `${site()}/app/settings` });
  },
});
async function mine(ctx: MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("channels", id), c = known && (await ctx.db.get(known));
  if (!c || c.team !== team) fail("not_found", "That channel is gone.");
  return c;
}

export const load = internalQuery({
  args: { id: v.id("channels") },
  handler: async (ctx, { id }) => { const c = await ctx.db.get(id); return c ? { kind: c.kind, url: await unseal(c.sealed, c.team) } : null; },
});
export const mark = internalMutation({
  args: { id: v.id("channels"), ok: v.boolean(), answer: v.string() },
  handler: async (ctx, { id, ok, answer }) => { if (await ctx.db.get(id)) await ctx.db.patch(id, { last: { ok, answer: answer.slice(0, 200), at: Date.now() } }); },
});
export const post = internalAction({
  args: { id: v.id("channels"), title: v.string(), text: v.string(), link: v.string() },
  handler: async (ctx, { id, ...m }) => {
    const c = await ctx.runQuery(internal.channels.load, { id });
    if (!c) return;
    let ok = false, answer = "No answer";
    try {
      const r = await fetch(c.url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json", "user-agent": "climbOS-Alerts/1" }, body: JSON.stringify(payload(c.kind, m, c.url)) });
      ok = r.ok;
      answer = r.ok ? "Delivered" : r.status === 404 || r.status === 410 ? "The channel’s address no longer works" : `HTTP ${r.status}`;
    } catch { /* no answer */ }
    await ctx.runMutation(internal.channels.mark, { id, ok, answer });
  },
});
