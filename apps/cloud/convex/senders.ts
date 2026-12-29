// A team's own sending address, such as reports@agency.com. Emails to people outside climbOS go from it once its domain is set up, and from climbOS's address again when that ends (mail.ts).
// First the team proves that the domain is its own, with a TXT record that holds a token made for this address. Until then nothing is made at Resend and nobody is in anybody's way. Then the domain is made there, and Resend looks for records of its own.
// Resend's account also holds climbOS's own domains and those of other products. So a domain that is there already is never taken over, and only the ids that Resend gave us for a team's new domain are ever removed.
// The key in RESEND_API_KEY needs "Full access" for this. With "Sending access" mail still goes, and setting up an address says that it isn't available yet.
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, note } from "./access";
import { raise } from "./alerts";
import { cut } from "./cut";
import { isFreeMail } from "./freeMail";
import { button, letter, p } from "./letters";
import { DAY, fail, HOUR, MINUTE, randomToken } from "./lib";
import { send } from "./mail";
import { senderRecord, senderWhy } from "./schema";

type Sender = NonNullable<Doc<"teams">["sender"]>;
const target = { token: v.string(), team: v.id("teams") };
const site = () => process.env.SITE_URL ?? "https://climbos.app";
/** When it looks again after an address was added and after its domain was made. From then on once a day. */
const PAUSES = [1, 5, 15, 60, 180].map((m) => m * MINUTE);
/** How long an address may go without working. Then its domain makes room for others: Resend holds a limited number. */
const WAIT = 14 * DAY;
/** Domains at Resend that may wait for their records at one time, over all teams. */
const MOST_WAITING = 3;

/** What Settings shows. */
export type SenderView = { address: string; domain: string; state: Sender["state"]; /** The DNS records to set: one that proves the domain is theirs, and after that Resend's. */ records: Sender["records"]; /** 0 before the first look. */ checkedAt: number; /** What went wrong, in a sentence or two. */ problem: string | null };
/** `dns`: no answer. `used`: another team's works. `many`: MOST_WAITING. `leaving`: still being removed. From Resend, `key`: ours may not do this. `lost`: no answer, so it may have happened. `full`: no room for another domain. */
type Why = Infer<typeof senderWhy>;
/** Each as a code and a sentence for the person who asked. */
function wordsFor(why: Why, domain: string): [string, string] {
  switch (why) {
    case "dns": return ["server", `The DNS of ${domain} didn’t answer. Try again in a minute.`];
    case "used": return ["taken", `Another team uses ${domain}.`];
    case "many": return ["unavailable", "Your record is there. climbOS is setting up a few other addresses first and goes on with yours by itself. Look again tomorrow."];
    case "leaving": return ["slow_down", `${domain} is still being removed from where it was. climbOS goes on by itself, or press Check now later.`];
    case "key": return ["unavailable", "Sending from your own address isn’t available yet. climbOS’s staff know about it."];
    case "full": return ["unavailable", "climbOS can’t take another sending address right now. Its staff know about it."];
    case "taken": return ["taken", `${domain} is set up with climbOS’s mail service already, so it can’t be added here. Use a part of it, such as reports.${domain}.`];
    case "refused": return ["invalid", `${domain} can’t be used for sending. Check how it is spelled.`];
    default: return ["server", "The mail service didn’t answer. Try again in a minute."];
  }
}
const refuse = (why: Why, domain: string): never => fail(...wordsFor(why, domain));
const NAME = (s: Sender) => `_climbos.${s.domain}`, PROOF = (s: Sender) => `climbos-domain=${s.token}`;
const lostWords = (s: Sender) => (s.gone ? `climbOS’s mail service no longer knows ${s.domain}. Remove the address and add it again.` : `The DNS records of ${s.domain} weren’t found any more. Emails go from climbOS’s address until they are back.`);
/** What stays true until something else is found. "Try again in a minute" isn't. */
const stays = (why: Why) => !["dns", "busy", "lost", "gone"].includes(why);
const shown = (s: Sender): SenderView => ({
  address: s.address, domain: s.domain, state: s.state, checkedAt: s.checkedAt,
  records: s.state === "proof" ? [{ record: "Ownership", name: NAME(s), type: "TXT", value: PROOF(s), ttl: "Auto", status: s.why ? "verified" : "not_started" }] : s.records,
  problem: s.state === "broken" ? lostWords(s) : s.state === "proof" && s.why && stays(s.why) ? wordsFor(s.why, s.domain)[1] : null,
});

/** Whether the team's TXT record is there. Asked over HTTPS, since this runtime has no DNS of its own. Null when nobody answers.
 * https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/ */
async function isProved(s: Sender): Promise<boolean | null> {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(NAME(s))}&type=TXT`, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  const said = r?.ok ? ((await r.json().catch(() => null)) as { Status?: number; Answer?: { name?: string; type?: number; data?: string }[] } | null) : null;
  if (said?.Status !== 0 && said?.Status !== 3) return null; // 3: no such name
  // The record itself, not one that an alias leads to: that name is whoever's it is. A long text comes in pieces, each in quotes.
  return (said.Answer ?? []).some((a) => a.type === 16 && String(a.name).toLowerCase().replace(/\.$/, "") === NAME(s) && ([...String(a.data).matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("") || a.data) === PROOF(s));
}

// What Resend is asked. https://resend.com/docs/api-reference/domains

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

/** Tells climbOS's staff where only they can help. */
async function report(ctx: ActionCtx, why: Why, domain: string, team: Id<"teams">, /** A new domain was asked for. */ making = false): Promise<Why> {
  if (why === "key" || why === "full" || (why === "lost" && making)) await ctx.runMutation(internal.senders.trouble, { why, domain, team });
  return why;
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
const holding = (ctx: QueryCtx, domain: string, state: Sender["state"]) => ctx.db.query("teams").withIndex("by_sender", (q) => q.eq("sender.domain", domain).eq("sender.state", state)).first();
/** The team whose domain is at Resend. One that hasn't proved it stands in nobody's way. */
const holderOf = async (ctx: QueryCtx, domain: string) => (await holding(ctx, domain, "working")) ?? (await holding(ctx, domain, "broken")) ?? (await holding(ctx, domain, "waiting"));
const crowded = async (ctx: QueryCtx) => (await ctx.db.query("teams").withIndex("by_sender_state", (q) => q.eq("sender.state", "waiting")).take(MOST_WAITING)).length >= MOST_WAITING;

/** Keeps the address and gives the TXT record that proves the domain. When only the part before the @ changed, that is all there is to do. */
export const add = internalMutation({
  args: { ...target, address: v.string() },
  handler: async (ctx, args): Promise<SenderView> => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), address = args.address.trim().toLowerCase(), domain = ADDRESS.exec(address)?.[2], now = team.sender, at = Date.now();
    if (!domain) return fail("invalid", "Type an address such as reports@agency.com.");
    if (isOurs(domain)) fail("invalid", "Use an address at your own domain.");
    if (isFreeMail(domain)) fail("invalid", "An address at a free mail service can’t be used. Use one at your own domain.");
    if (now && now.domain !== domain) fail("invalid", `Remove ${now.address} first.`);
    if (now?.address === address) return shown(now);
    if (!now) {
      if (await holding(ctx, domain, "working")) refuse("used", domain);
      for (const who of [team._id, user._id]) await limit(ctx, `sender-add:${who}`, 5, DAY, "You’ve added five domains today. Try again tomorrow.");
    }
    // A new token each time, so a record that somebody left behind proves nothing.
    const next: Sender = now ? { ...now, address } : { address, domain, token: randomToken(16), state: "proof", records: [], since: at, checkedAt: 0 };
    await ctx.db.patch(team._id, { sender: next });
    await note(ctx, `Set the sending address to ${address}`, { team: team._id, user: user._id });
    if (!now) await ctx.scheduler.runAfter(PAUSES[0]!, internal.senders.look, { team: team._id, token: next.token, state: "proof", round: 0 });
    return shown(next);
  },
});

/** What follows from a look for the TXT record. With `go` the domain may be made at Resend, once what `row` names is removed there. */
export const proves = internalMutation({
  args: { team: v.id("teams"), token: v.string(), found: v.boolean() },
  handler: async (ctx, args): Promise<{ go: boolean; why?: Why; row?: Id<"senderEnds"> }> => {
    const team = await ctx.db.get(args.team), s = team?.sender, now = Date.now();
    if (!team || s?.token !== args.token || s.state !== "proof" || (s.making ?? 0) > now - MINUTE) return { go: false }; // removed, or somebody else is at it
    if (!args.found) { if (s.since < now - WAIT) await lapse(ctx, team, s); else await ctx.db.patch(team._id, { sender: { ...s, checkedAt: now, why: undefined } }); return { go: false }; }
    const holder = await holderOf(ctx, s.domain), left = await ctx.db.query("senderEnds").withIndex("by_domain", (q) => q.eq("domain", s.domain)).first();
    const why: Why | undefined = holder?.sender?.state === "working" ? "used" : holder?.sender?.state !== "waiting" && (await crowded(ctx)) ? "many" : undefined;
    await ctx.db.patch(team._id, { sender: { ...s, checkedAt: now, why, making: why ? undefined : now } });
    if (why) return { go: false, why };
    if (!holder?.sender) return { go: true, row: left?._id };
    // It doesn't work there, and this team proved it last.
    const old = holder.sender, row = await forgetSender(ctx, holder);
    await note(ctx, `Removed the sending address ${old.address}: another team proved that ${old.domain} is its own`, { team: holder._id });
    await tellAdmins(ctx, holder, `${old.address} was removed`, `Another team proved that ${old.domain} is its own, so it can’t be your sending address any more. Emails go from climbOS’s address.`, "If the domain is yours, look in its DNS for records you didn’t set. Then add the address again in Settings.");
    return { go: true, row: row ?? undefined };
  },
});
/** Resend didn't make it. */
export const halted = internalMutation({
  args: { team: v.id("teams"), token: v.string(), why: senderWhy }, returns: v.null(),
  handler: async (ctx, { team, token, why }) => { const s = (await ctx.db.get(team))?.sender; if (s?.token === token && s.state === "proof") await ctx.db.patch(team, { sender: { ...s, why, making: undefined } }); return null; },
});
/** Keeps what Resend made, or has it removed again when it may not be kept any more: the address was removed, or somebody was quicker. */
export const keep = internalMutation({
  args: { team: v.id("teams"), token: v.string(), domain: v.string(), id: v.string(), records: v.array(v.object(senderRecord)) },
  returns: v.boolean(),
  handler: async (ctx, { team, token, domain, id, records }) => {
    const s = (await ctx.db.get(team))?.sender, now = Date.now();
    await inOrder(ctx);
    if (s?.token !== token || s.state !== "proof" || (await holderOf(ctx, domain)) || (await crowded(ctx))) { await toRemove(ctx, team, { domain, id }); return false; }
    await ctx.db.patch(team, { sender: { ...s, id, records, state: "waiting", since: now, checkedAt: now, why: undefined, making: undefined } });
    await ctx.scheduler.runAfter(PAUSES[0]!, internal.senders.look, { team, token, state: "waiting", round: 0 });
    return true;
  },
});

/** Looks for the TXT record and, once it is there, makes the domain at Resend. Returns why not, when something else than the record was missing. */
async function prove(ctx: ActionCtx, team: Id<"teams">, s: Sender): Promise<Why | null> {
  const found = await isProved(s), next = await ctx.runMutation(internal.senders.proves, { team, token: s.token, found: found === true });
  if (found === null) return "dns";
  if (!next.go) return next.why ?? null;
  const why = next.row && !(await removeAt(ctx, next.row)) ? "leaving" : await make(ctx, team, s);
  if (why) await ctx.runMutation(internal.senders.halted, { team, token: s.token, why });
  return why && (await report(ctx, why, s.domain, team, true));
}
async function make(ctx: ActionCtx, team: Id<"teams">, { domain, token }: Sender): Promise<Why | null> {
  const there = await has(domain);
  if (there !== false) return there === true ? "taken" : there === "lost" ? "busy" : there;
  const r = await resend("POST", "/domains", { name: domain });
  if (!r.ok) return r.why;
  // A new one is never verified yet. Should Resend answer with one it had, it isn't this team's to use or to remove.
  const id = String(r.body.id ?? ""), status = String(r.body.status ?? "");
  if (!id || String(r.body.name).toLowerCase() !== domain) return "lost";
  if (status !== "not_started" && status !== "pending") return "taken";
  if (!(await ctx.runMutation(internal.senders.keep, { team, token, domain, id, records: recordsOf(r.body.records) }))) return "busy";
  // Resend starts looking for the records only when asked. A no is no matter: it is asked again with every look.
  await resend("POST", `/domains/${encodeURIComponent(id)}/verify`);
  return null;
}

// Looking

export const one = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => (await ctx.db.get(team))?.sender ?? null });
/** The team's sending address, or null. Everyone in the team may see it. */
export const get = internalQuery({
  args: target,
  handler: async (ctx, args): Promise<SenderView | null> => { const { sender } = (await member(ctx, args.token, args.team, "viewer")).team; return sender ? shown(sender) : null; },
});

/** What Resend says of a domain now, written down. Returns why not, when it doesn't say. */
async function visit(ctx: ActionCtx, team: Id<"teams">, s: Sender): Promise<Why | null> {
  const at = `/domains/${encodeURIComponent(s.id ?? "")}`, r: Answer = s.id ? await resend("GET", at) : { ok: false, why: "gone" };
  if (!r.ok && r.why !== "gone") return await report(ctx, r.why, s.domain, team);
  const status = r.ok ? String(r.body.status ?? "") : "gone";
  // Resend gives up after three days, so each look asks it to try again. One that works is left alone.
  if (r.ok && status !== "verified" && s.state !== "working") await resend("POST", `${at}/verify`);
  await ctx.runMutation(internal.senders.saw, { team, token: s.token, status, ...(r.ok ? { records: recordsOf(r.body.records) } : {}) });
  return null;
}
/** Only "verified" makes an address work. One that worked stops at these; anything else is on its way. */
const LOST = ["failed", "temporary_failure", "partially_failed", "gone"];
export const saw = internalMutation({
  args: { team: v.id("teams"), token: v.string(), status: v.string(), records: v.optional(v.array(v.object(senderRecord))) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.team), s = team?.sender, now = Date.now();
    if (!team || s?.token !== args.token || s.state === "proof") return null; // removed, or another one by now
    const seen = { ...s, checkedAt: now, gone: args.status === "gone" || undefined, ...(args.records?.length ? { records: args.records } : {}) };
    if (args.status === "verified") await ctx.db.patch(team._id, { sender: { ...seen, state: "working", since: s.state === "working" ? s.since : now } });
    else if (s.state === "working" && LOST.includes(args.status)) await breaks(ctx, team, seen);
    else if (s.state !== "working" && s.since < now - WAIT) await lapse(ctx, team, s);
    else await ctx.db.patch(team._id, { sender: { ...seen, ...(seen.gone ? { state: "broken" as const } : {}) } });
    return null;
  },
});
/** Two weeks without the records. */
async function lapse(ctx: MutationCtx, team: Doc<"teams">, s: Sender) {
  await forgetSender(ctx, team);
  await note(ctx, `Removed the sending address ${s.address}, which didn’t work for two weeks`, { team: team._id });
  await tellAdmins(ctx, team, `${s.address} was removed`, `The DNS records of ${s.domain} weren’t found for two weeks, so climbOS stopped looking for them. Emails go from climbOS’s address.`, "To send from your own address, add it again in Settings and set the records.");
}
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

const step = async (ctx: ActionCtx, team: Id<"teams">, s: Sender) => (s.state === "proof" ? await prove(ctx, team, s) : await visit(ctx, team, s));
/** Looks at one address. `round` counts the looks after a new state, which end when it has another. */
export const look = internalAction({
  args: { team: v.id("teams"), token: v.string(), state: v.optional(v.union(v.literal("proof"), v.literal("waiting"))), round: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { team, token, state, round }) => {
    const s = await ctx.runQuery(internal.senders.one, { team });
    if (s?.token !== token || (state && s.state !== state)) return null;
    await step(ctx, team, s);
    if (round !== undefined && round + 1 < PAUSES.length) await ctx.scheduler.runAfter(PAUSES[round + 1]!, internal.senders.look, { team, token, state, round: round + 1 });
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
    const s = await ctx.runMutation(internal.senders.asks, args), why = await step(ctx, args.team, s);
    if (why) return refuse(why, s.domain);
    const now = await ctx.runQuery(internal.senders.one, { team: args.team });
    if (!now) return fail("not_found", "The address was removed.");
    if (now.state === "waiting" || now.state === "broken") await ctx.scheduler.runAfter(20_000, internal.senders.look, { team: args.team, token: s.token });
    return shown(now);
  },
});

/** Once a day: looks at every team's address and tries again to remove what is left. One a second, since Resend counts these calls together with the emails. */
const STEP = 50;
export const daily = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    if (!cursor) for (const [n, x] of (await ctx.db.query("senderEnds").take(STEP)).entries()) await ctx.scheduler.runAfter(n * 1000 + 500, internal.senders.end, { row: x._id });
    const page = await ctx.db.query("teams").withIndex("by_sender", (q) => q.gt("sender.domain", "")).paginate({ cursor: cursor ?? null, numItems: STEP });
    for (const [n, t] of page.page.entries()) if (t.sender) await ctx.scheduler.runAfter(n * 1000, internal.senders.look, { team: t._id, token: t.sender.token });
    if (!page.isDone) await ctx.scheduler.runAfter(STEP * 1000, internal.senders.daily, { cursor: page.continueCursor });
    return null;
  },
});

/** Resend refused an email from the team's address (mail.ts), and it went from climbOS's. */
export const refused = internalMutation({
  args: { team: v.id("teams"), token: v.string(), /** Because its domain isn't verified. */ unverified: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.team), s = team?.sender;
    if (!team || s?.token !== args.token || s.state !== "working") return null;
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
/** Ends a team's sending address and removes its domain at Resend, where it has one. For a deleted team too. */
export async function forgetSender(ctx: MutationCtx, team: Doc<"teams">): Promise<Id<"senderEnds"> | null> {
  if (!team.sender) return null;
  await ctx.db.patch(team._id, { sender: undefined });
  const { domain, id } = team.sender;
  return id ? await toRemove(ctx, team._id, { domain, id }) : null;
}
/** Kept until Resend has removed it, so that a call that fails is made again. Rows come from `keep` and `forgetSender` alone, with the id Resend gave when it made the domain for this team. */
async function toRemove(ctx: MutationCtx, team: Id<"teams">, { domain, id }: { domain: string; id: string }) {
  const row = await ctx.db.insert("senderEnds", { team, domain, id, at: Date.now() });
  await ctx.scheduler.runAfter(0, internal.senders.end, { row });
  return row;
}
/** Whether Resend has it no more. */
async function removeAt(ctx: ActionCtx, row: Id<"senderEnds">): Promise<boolean> {
  const x = await ctx.runQuery(internal.senders.left, { row });
  if (!x) return true;
  const r = await resend("DELETE", `/domains/${encodeURIComponent(x.id)}`);
  if (!r.ok && r.why !== "gone") { await report(ctx, r.why, x.domain, x.team); return false; }
  await ctx.runMutation(internal.senders.ended, { row });
  return true;
}
export const left = internalQuery({ args: { row: v.id("senderEnds") }, handler: async (ctx, { row }) => await ctx.db.get(row) });
export const ended = internalMutation({ args: { row: v.id("senderEnds") }, returns: v.null(), handler: async (ctx, { row }) => { if (await ctx.db.get(row)) await ctx.db.delete(row); return null; } });
export const end = internalAction({ args: { row: v.id("senderEnds") }, returns: v.null(), handler: async (ctx, { row }) => { await removeAt(ctx, row); return null; } });
