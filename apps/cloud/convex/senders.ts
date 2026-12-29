// A team's own sending address, such as reports@agency.com. Emails to people outside climbOS go from it once Resend has found the DNS records of its domain, and from climbOS's address again when it doesn't any more (mail.ts).
// Resend's account also holds climbOS's own domains and those of other products. So a domain that is there already is never taken over, and only the ids that Resend gave us for a team's new domain are ever removed.
// The key in RESEND_API_KEY needs "Full access" for this. With "Sending access" mail still goes, and adding an address says that it isn't available yet.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, note } from "./access";
import { raise } from "./alerts";
import { cut } from "./cut";
import { isFreeMail } from "./freeMail";
import { button, letter, p } from "./letters";
import { DAY, fail, HOUR, MINUTE } from "./lib";
import { send } from "./mail";
import { senderRecord } from "./schema";

type Sender = NonNullable<Doc<"teams">["sender"]>;
const target = { token: v.string(), team: v.id("teams") };
const site = () => process.env.SITE_URL ?? "https://climbos.app";
/** When it looks again after an address was added. From then on once a day. */
const PAUSES = [1, 5, 15, 60, 180].map((m) => m * MINUTE);
/** How long an address may go without working. Then its domain makes room for others: Resend holds a limited number. */
const WAIT = 14 * DAY;

/** What Settings shows. */
export type SenderView = { address: string; domain: string; state: Sender["state"]; records: Sender["records"]; checkedAt: number; /** What went wrong, in a sentence or two. */ problem: string | null };
const lostWords = (s: Sender) => (s.gone ? `climbOS’s mail service no longer knows ${s.domain}. Remove the address and add it again.` : `The DNS records of ${s.domain} weren’t found any more. Emails go from climbOS’s address until they are back.`);
const shown = (s: Sender): SenderView => ({ address: s.address, domain: s.domain, state: s.state, records: s.records, checkedAt: s.checkedAt, problem: s.state === "broken" ? lostWords(s) : null });

// What Resend is asked. https://resend.com/docs/api-reference/domains

/** `key`: ours may not do this. `lost`: no answer, so it may have happened. `full`: no room for another domain. */
type Why = "key" | "busy" | "lost" | "taken" | "full" | "gone" | "refused";
type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; why: Why };
async function resend(method: "GET" | "POST" | "DELETE", path: string, body?: object): Promise<Answer> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, why: "key" };
  const r = await fetch(`https://api.resend.com${path}`, {
    method, headers: { authorization: `Bearer ${key}`, "user-agent": "climbOS", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!r) return { ok: false, why: "lost" };
  const said = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (r.ok) return { ok: true, body: said };
  const why = whyOf(r.status, String(said.name ?? ""), String(said.message ?? ""));
  console.error("resend refused", method, r.status, why);
  return { ok: false, why };
}
/** Resend answers 403 to a key that may not, to a domain that is there already and to a full plan, so its words have to tell them apart. */
function whyOf(status: number, name: string, message: string): Why {
  if (status >= 500) return "lost";
  if (status === 404) return "gone";
  if (status === 401 || /api_key|permission/.test(name)) return "key";
  if (/quota|rate_limit/.test(name) || status === 409) return "busy";
  if (/already/i.test(message)) return "taken";
  if (/\b(limit|upgrade|plan)\b/i.test(message)) return "full";
  return status === 429 ? "busy" : status === 403 ? "key" : "refused";
}
const rowsOf = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
/** Whether the account has this domain, whoever it is for. */
async function has(domain: string): Promise<boolean | Why> {
  for (let after = "", n = 0; n < 20; n++) {
    const r = await resend("GET", `/domains?limit=100${after && `&after=${encodeURIComponent(after)}`}`);
    if (!r.ok) return r.why;
    const rows = rowsOf(r.body.data);
    if (rows.some((d) => String(d.name).toLowerCase() === domain)) return true;
    after = String(rows.at(-1)?.id ?? "");
    if (r.body.has_more !== true || !after) break;
  }
  return false;
}
/** The DNS records as Resend gives them. */
const recordsOf = (x: unknown): Sender["records"] => rowsOf(x).slice(0, 12).map((r) => {
  const say = (k: string) => cut(String(r[k] ?? ""), 2000);
  return { record: say("record"), name: say("name"), type: say("type"), value: say("value"), ttl: say("ttl"), status: say("status"), ...(typeof r.priority === "number" ? { priority: r.priority } : {}) };
});

/** Says why it didn't work, and tells climbOS's staff where only they can help. */
async function stop(ctx: ActionCtx, why: Why, domain: string, team: Id<"teams">, /** A new domain was asked for. */ adding = false): Promise<never> {
  if (why === "key" || why === "full" || (why === "lost" && adding)) await ctx.runMutation(internal.senders.trouble, { why, domain, team });
  switch (why) {
    case "key": return fail("unavailable", "Sending from your own address isn’t available yet. climbOS’s staff know about it.");
    case "full": return fail("unavailable", "climbOS can’t take another sending address right now. Its staff know about it.");
    case "taken": return fail("taken", `${domain} is set up with climbOS’s mail service already, so it can’t be added here. Use a part of it, such as reports.${domain}.`);
    case "refused": return fail("invalid", `${domain} can’t be used for sending. Check how it is spelled.`);
    default: return fail("server", "The mail service didn’t answer. Try again in a minute.");
  }
}
/** Tells staff once, until an address could be added again. */
export const trouble = internalMutation({
  args: { why: v.union(v.literal("key"), v.literal("full"), v.literal("lost"), v.literal("send")), domain: v.string(), team: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, { why, domain, team }) => {
    const [mail, text] = {
      key: ["Teams can’t add their own sending address", "Resend refused climbOS’s key for looking after domains. RESEND_API_KEY needs a key with “Full access”. The one there may only send, or has ended."],
      full: ["No room for more sending addresses", "Resend holds no more domains on climbOS’s plan. Teams can’t add their own sending address until there is room."],
      lost: ["Look for a domain in Resend", `climbOS asked Resend to add ${domain} and got no answer. If it is there now, remove it, or the team can’t add it.`],
      send: ["Resend doesn’t send from a team’s own address", `Resend refused an email from ${domain} for another reason than its DNS records. RESEND_API_KEY may be limited to one domain. The email went from climbOS’s address.`],
    }[why] as [string, string];
    await raise(ctx, { kind: "sending", key: why === "lost" ? `sender:lost:${domain}` : `sender:${why}`, ...(why === "lost" || why === "send" ? { team } : {}), text, mail });
    return null;
  },
});
/** An address could be added, so the key and the plan are in order. The next problem is told again. */
async function inOrder(ctx: MutationCtx) {
  for (const key of ["sender:key", "sender:full"]) {
    const a = await ctx.db.query("alerts").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (a) await ctx.db.patch(a._id, { key: `${key}:${a._id}`, done: a.done ?? Date.now() });
  }
}

// Adding

const ADDRESS = /^(?=.{1,64}@)[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*@((?=.{4,190}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9])$/;
/** climbOS's own domains, whatever is above them, and those its servers are on. */
function isOurs(domain: string) {
  const from = /@([^>\s]+)/.exec(process.env.MAIL_FROM ?? "")?.[1]?.toLowerCase();
  return ["climbos.app", "vercel.app", "convex.cloud", "convex.site", new URL(site()).hostname, ...(from ? [from] : [])].some((o) => domain === o || domain.endsWith(`.${o}`) || o.endsWith(`.${domain}`));
}
const usedBy = async (ctx: QueryCtx, domain: string) => await ctx.db.query("teams").withIndex("by_sender", (q) => q.eq("sender.domain", domain)).first();

/** Whether this person may add this address. When only the part before the @ changed, that is all there is to do. */
export const begin = internalMutation({
  args: { ...target, address: v.string() },
  handler: async (ctx, args): Promise<{ address: string; domain: string; done: SenderView | null }> => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), address = args.address.trim().toLowerCase(), domain = ADDRESS.exec(address)?.[2], now = team.sender;
    if (!domain) return fail("invalid", "Type an address such as reports@agency.com.");
    if (isOurs(domain)) fail("invalid", "Use an address at your own domain.");
    if (isFreeMail(domain)) fail("invalid", "An address at a free mail service can’t be used. Use one at your own domain.");
    if (now?.domain === domain) {
      const next = { ...now, address };
      if (now.address !== address) { await ctx.db.patch(team._id, { sender: next }); await note(ctx, `Set the sending address to ${address}`, { team: team._id, user: user._id }); }
      return { address, domain, done: shown(next) };
    }
    if (now) fail("invalid", `Remove ${now.address} first.`);
    if (await usedBy(ctx, domain)) fail("taken", `Another team uses ${domain}.`);
    if (await ctx.db.query("senderEnds").withIndex("by_domain", (q) => q.eq("domain", domain)).first()) fail("slow_down", `${domain} is being removed right now. Try again later.`);
    // By person too, since anyone may make a few teams a day and Resend holds a limited number of domains.
    for (const who of [team._id, user._id]) await limit(ctx, `sender-add:${who}`, 5, DAY, "You’ve added five domains today. Try again tomorrow.");
    return { address, domain, done: null };
  },
});
/** Keeps what Resend made, or has it removed again when it may not be kept any more: the person lost their role, or somebody was quicker. */
export const keep = internalMutation({
  args: { ...target, address: v.string(), domain: v.string(), id: v.string(), records: v.array(v.object(senderRecord)) },
  handler: async (ctx, { token, team: id, ...made }): Promise<SenderView | null> => {
    const found = await member(ctx, token, id, "admin").catch(() => null);
    await inOrder(ctx);
    if (!found || found.team.sender || (await usedBy(ctx, made.domain))) { await toRemove(ctx, id, made); return null; }
    const now = Date.now(), sender: Sender = { ...made, state: "waiting", since: now, checkedAt: now };
    await ctx.db.patch(id, { sender });
    await note(ctx, `Set the sending address to ${made.address}`, { team: id, user: found.user._id });
    await ctx.scheduler.runAfter(PAUSES[0]!, internal.senders.look, { team: id, id: made.id, round: 0 });
    return shown(sender);
  },
});

/** Adds the domain of this address at Resend and returns the DNS records to set. */
export const add = internalAction({
  args: { ...target, address: v.string() },
  handler: async (ctx, args): Promise<SenderView> => {
    const { address, domain, done } = await ctx.runMutation(internal.senders.begin, args);
    if (done) return done;
    const no = async (why: Why, adding = false) => {
      // Pressed twice: the first one added it.
      const mine = why === "taken" ? await ctx.runQuery(internal.senders.one, { team: args.team }) : null;
      return mine?.domain === domain ? shown(mine) : await stop(ctx, why, domain, args.team, adding);
    };
    const there = await has(domain);
    if (there !== false) return await no(there === true ? "taken" : there);
    const r = await resend("POST", "/domains", { name: domain });
    if (!r.ok) return await no(r.why, true);
    // A new one is never verified yet. Should Resend answer with one it had, it isn't this team's to use or to remove.
    const id = String(r.body.id ?? ""), status = String(r.body.status ?? "");
    if (!id || String(r.body.name).toLowerCase() !== domain) return await no("lost", true);
    if (status !== "not_started" && status !== "pending") return await no("taken");
    const kept = await ctx.runMutation(internal.senders.keep, { token: args.token, team: args.team, address, domain, id, records: recordsOf(r.body.records) });
    if (!kept) return fail("server", "The address couldn’t be added. Try again.");
    // Resend starts looking for the records only when asked. A no is no matter: it is asked again with every look.
    await resend("POST", `/domains/${encodeURIComponent(id)}/verify`);
    return kept;
  },
});

// Looking

export const one = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => (await ctx.db.get(team))?.sender ?? null });
/** The team's sending address, or null. Everyone in the team may see it. */
export const get = internalQuery({
  args: target,
  handler: async (ctx, args): Promise<SenderView | null> => { const { sender } = (await member(ctx, args.token, args.team, "viewer")).team; return sender ? shown(sender) : null; },
});

/** What Resend says of a domain now, written down. Returns why not, when it doesn't say. */
async function visit(ctx: ActionCtx, team: Id<"teams">, s: Sender): Promise<Why | null> {
  const at = `/domains/${encodeURIComponent(s.id)}`, r = await resend("GET", at);
  if (!r.ok && r.why !== "gone") return r.why;
  const status = r.ok ? String(r.body.status ?? "") : "gone";
  // Resend gives up after three days, so each look asks it to try again. One that works is left alone.
  if (r.ok && status !== "verified" && s.state !== "working") await resend("POST", `${at}/verify`);
  await ctx.runMutation(internal.senders.saw, { team, id: s.id, status, ...(r.ok ? { records: recordsOf(r.body.records) } : {}) });
  return null;
}
/** Only "verified" makes an address work. One that worked stops at these; anything else is on its way. */
const LOST = ["failed", "temporary_failure", "partially_failed", "gone"];
export const saw = internalMutation({
  args: { team: v.id("teams"), id: v.string(), status: v.string(), records: v.optional(v.array(v.object(senderRecord))) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.team), s = team?.sender, now = Date.now();
    if (!team || s?.id !== args.id) return null; // removed, or another one by now
    const seen = { ...s, checkedAt: now, gone: args.status === "gone" || undefined, ...(args.records?.length ? { records: args.records } : {}) };
    if (args.status === "verified") await ctx.db.patch(team._id, { sender: { ...seen, state: "working", since: s.state === "working" ? s.since : now } });
    else if (s.state === "working" && LOST.includes(args.status)) await breaks(ctx, team, seen);
    else if (s.state !== "working" && s.since < now - WAIT) {
      await forgetSender(ctx, team);
      await note(ctx, `Removed the sending address ${s.address}, which didn’t work for two weeks`, { team: team._id });
      await tellAdmins(ctx, team, `${s.address} was removed`, `The DNS records of ${s.domain} weren’t found for two weeks, so climbOS stopped looking for them. Emails go from climbOS’s address.`, "To send from your own address, add it again in Settings and set the records.");
    } else await ctx.db.patch(team._id, { sender: { ...seen, ...(seen.gone ? { state: "broken" as const } : {}) } });
    return null;
  },
});
/** It worked and doesn't any more. The admins hear it once, since only one that works can break. */
async function breaks(ctx: MutationCtx, team: Doc<"teams">, s: Sender) {
  const sender: Sender = { ...s, state: "broken", since: Date.now() };
  await ctx.db.patch(team._id, { sender });
  await note(ctx, `Emails no longer go from ${s.address}`, { team: team._id });
  await tellAdmins(ctx, team, `Emails no longer go from ${s.address}`, lostWords(sender), s.gone ? "" : `Compare the records in Settings with those at the company where you manage ${s.domain}. climbOS looks again every day.`);
}
async function tellAdmins(ctx: MutationCtx, team: Doc<"teams">, title: string, what: string, how: string) {
  const link = `${site()}/app/settings/branding`, parts = [what, how].filter(Boolean);
  for (const m of await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team._id)).take(500)) {
    const to = atLeast(m.role, "admin") ? await ctx.db.get(m.user) : null;
    if (to && !to.suspended) await send(ctx, to.email, title, `${parts.join("\n\n")}\n\nOpen Settings: ${link}`, { html: letter({ title, art: "watch", peek: what, body: parts.map((x) => p(x)).join("") + button("Open Settings", link) }) });
  }
}

/** Looks at one domain. `round` counts the looks after it was added, which end once it works. */
export const look = internalAction({
  args: { team: v.id("teams"), id: v.string(), round: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { team, id, round }) => {
    const s = await ctx.runQuery(internal.senders.one, { team });
    if (s?.id !== id || (round !== undefined && s.state !== "waiting")) return null;
    const why = await visit(ctx, team, s);
    if (why === "key") await ctx.runMutation(internal.senders.trouble, { why, domain: s.domain, team });
    if (round !== undefined && round + 1 < PAUSES.length) await ctx.scheduler.runAfter(PAUSES[round + 1]!, internal.senders.look, { team, id, round: round + 1 });
    return null;
  },
});
export const asks = internalMutation({
  args: target,
  handler: async (ctx, args): Promise<Sender> => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    if (!team.sender) return fail("invalid", "Add an address first.");
    await limit(ctx, `sender-check:${team._id}`, 10, HOUR, "You checked 10 times this hour. climbOS keeps looking by itself.");
    return team.sender;
  },
});
/** "Check now". Resend takes a moment to look for new records, so it looks once more 20 seconds later. */
export const check = internalAction({
  args: target,
  handler: async (ctx, args): Promise<SenderView> => {
    const s = await ctx.runMutation(internal.senders.asks, args), why = await visit(ctx, args.team, s);
    if (why) return await stop(ctx, why, s.domain, args.team);
    const now = await ctx.runQuery(internal.senders.one, { team: args.team });
    if (!now) return fail("not_found", "The address was removed.");
    if (now.state !== "working") await ctx.scheduler.runAfter(20_000, internal.senders.look, { team: args.team, id: s.id });
    return shown(now);
  },
});

/** Once a day: looks at every team's domain and tries again to remove what is left. One a second, since Resend counts these calls together with the emails. */
const STEP = 50;
export const daily = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    if (!cursor) for (const [n, x] of (await ctx.db.query("senderEnds").take(STEP)).entries()) await ctx.scheduler.runAfter(n * 1000 + 500, internal.senders.end, { row: x._id });
    const page = await ctx.db.query("teams").withIndex("by_sender", (q) => q.gt("sender.domain", "")).paginate({ cursor: cursor ?? null, numItems: STEP });
    for (const [n, t] of page.page.entries()) if (t.sender) await ctx.scheduler.runAfter(n * 1000, internal.senders.look, { team: t._id, id: t.sender.id });
    if (!page.isDone) await ctx.scheduler.runAfter(STEP * 1000, internal.senders.daily, { cursor: page.continueCursor });
    return null;
  },
});

/** Resend refused an email from the team's address (mail.ts), and it went from climbOS's. */
export const refused = internalMutation({
  args: { team: v.id("teams"), id: v.string(), /** Because its domain isn't verified. */ unverified: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.team), s = team?.sender;
    if (!team || s?.id !== args.id || s.state !== "working") return null;
    if (args.unverified) await breaks(ctx, team, s);
    else await ctx.scheduler.runAfter(0, internal.senders.trouble, { why: "send", domain: s.domain, team: team._id });
    return null;
  },
});

// Removing

export const remove = internalMutation({
  args: target,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    if (!team.sender) return null;
    await forgetSender(ctx, team);
    await note(ctx, `Removed the sending address ${team.sender.address}`, { team: team._id, user: user._id });
    return null;
  },
});
/** Ends a team's sending address and removes its domain at Resend. For a deleted team too. */
export async function forgetSender(ctx: MutationCtx, team: Doc<"teams">) {
  if (!team.sender) return;
  await ctx.db.patch(team._id, { sender: undefined });
  await toRemove(ctx, team._id, team.sender);
}
/** Kept until Resend has removed it, so that a call that fails is made again. Rows come from `keep` and `forgetSender` alone, with the id Resend gave when it made the domain for this team. */
async function toRemove(ctx: MutationCtx, team: Id<"teams">, { domain, id }: { domain: string; id: string }) {
  const row = await ctx.db.insert("senderEnds", { team, domain, id, at: Date.now() });
  await ctx.scheduler.runAfter(0, internal.senders.end, { row });
}
export const left = internalQuery({ args: { row: v.id("senderEnds") }, handler: async (ctx, { row }) => await ctx.db.get(row) });
export const ended = internalMutation({ args: { row: v.id("senderEnds") }, returns: v.null(), handler: async (ctx, { row }) => { if (await ctx.db.get(row)) await ctx.db.delete(row); return null; } });
export const end = internalAction({
  args: { row: v.id("senderEnds") },
  returns: v.null(),
  handler: async (ctx, { row }) => {
    const x = await ctx.runQuery(internal.senders.left, { row });
    if (!x) return null;
    const r = await resend("DELETE", `/domains/${encodeURIComponent(x.id)}`);
    if (r.ok || r.why === "gone") await ctx.runMutation(internal.senders.ended, { row });
    else if (r.why === "key") await ctx.runMutation(internal.senders.trouble, { why: "key", domain: x.domain, team: x.team });
    return null;
  },
});
