// Sending: the team's domain and addresses, the limits, and the work of getting a campaign out.
// Each recipient has a row before anything is sent, and the mail service gets that row's own key. So a piece that runs twice, or a lost answer, never sends twice.
// Consent is asked when the row is taken, seconds before the email goes.
import type { Crm, Field, Item } from "@climbos/crm";
import { textOf } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit, member, note } from "./access";
import { fieldsOf, goodLink, oneLine, PLAIN, render, type EmailDoc, type Fields } from "./campaign/letter";
import { felt } from "./campaign/members";
import { dropDomain, isReady, makeDomain, NOT_READY, post, readDomain, type Answer, type Dns, type Domain } from "./campaign/post";
import { addressOf, mailingFor, mailingOf, mayEmail } from "./consent";
import { bare, codeOf } from "./crm";
import { openCrm } from "./crmLink";
import { happen } from "./happenings";
import { DAY, env, fail, hmac, HOUR, isEmail, MINUTE, normEmail, randomToken, same, signWebhook, text } from "./lib";
import { begin as lookAt } from "./segments";
import { ticketed } from "./traffic";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, NEVER = Number.MAX_SAFE_INTEGER, LEASE = 5 * MINUTE;
export const site = () => (process.env.SITE_URL ?? "https://climbos.app").replace(/\/$/, "");

// Limits

/** A new sender starts small and doubles on each day it sends, as mail services come to trust it. */
const FIRST = 200, topOf = () => Number(process.env.CAMPAIGN_DAY_LIMIT) || 10_000, dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
export async function today(ctx: QueryCtx | MutationCtx, team: Id<"teams">) {
  const day = dayOf(Date.now()), row = await ctx.db.query("mailDays").withIndex("by_day", (q) => q.eq("team", team).eq("day", day)).unique(), before = (await ctx.db.query("mailDays").withIndex("by_day", (q) => q.eq("team", team).lt("day", day)).order("desc").take(20)).filter((d) => d.sent > 0).length;
  const most = Math.min(topOf(), FIRST * 2 ** before);
  return { day, row, used: row?.sent ?? 0, most, left: Math.max(0, most - (row?.sent ?? 0)) };
}
/** How many more days a campaign this large needs at the rising limit. */
export const daysFor = (people: number, t: { left: number; most: number }) => { let left = people - t.left, most = t.most, days = 0; while (left > 0 && days < 400) { most = Math.min(topOf(), most * 2); left -= most; days++; } return days; };
export async function used(ctx: MutationCtx, team: Id<"teams">, n: number) { const t = await today(ctx, team); if (t.row) await ctx.db.patch(t.row._id, { sent: Math.max(0, t.row.sent + n) }); else if (n > 0) await ctx.db.insert("mailDays", { team, day: t.day, sent: n }); }

// The domain and the addresses

const shown = (m: Doc<"mailings"> | null) => ({
  ready: isReady(), domain: m?.domain ? { name: m.domain.name, state: m.domain.state, records: JSON.parse(m.domain.records) as Dns[], checkedAt: m.domain.checkedAt } : null, addresses: m?.addresses ?? [], replyTo: m?.replyTo ?? null, postal: Boolean(m?.postal), paused: m?.paused ?? null,
});
export const get = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = await today(ctx, team._id); return { ...shown(await mailingOf(ctx, team._id)), today: { used: t.used, most: t.most } }; } });
/** Why nothing can go out, or null. */
export const blocked = (m: Doc<"mailings"> | null): string | null => !isReady() ? NOT_READY : m?.domain?.state !== "verified" ? "Email can’t be sent yet. Set up your sending domain first." : m.paused ? `Sending is paused: too many ${m.paused.why === "bounced" ? "emails bounced" : "people marked email as spam"}. An admin can resume it in Settings, Sending.` : null;
export const state = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await mailingOf(ctx, team._id); return { ready: isReady(), problem: blocked(m), paused: m?.paused ?? null }; } });
export const addresses = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await mailingOf(ctx, team._id); return m?.domain?.state === "verified" ? { addresses: m.addresses, replyTo: m.replyTo ?? null } : { addresses: [], replyTo: null }; } });

export const onDomain = (address: string, m: Doc<"mailings"> | null) => Boolean(m?.domain && isEmail(address) && address.split("@")[1] === m.domain.name);
export const save = internalMutation({
  args: { ...write, addresses: v.array(v.object({ name: v.string(), address: v.string() })), replyTo: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "admin", "crm:write"), m = await mailingFor(ctx, team._id);
    if (!m.domain) fail("invalid", "Add your sending domain first.");
    if (a.addresses.length > 10) fail("invalid", "Use 10 addresses or fewer.");
    const list = a.addresses.map((x) => ({ name: text(x.name, "The name", 60), address: normEmail(x.address) })), reply = a.replyTo?.trim() ? normEmail(a.replyTo) : undefined;
    for (const x of list) if (!onDomain(x.address, m)) fail("invalid", `${x.address.slice(0, 100)} isn’t an address at ${m.domain.name}.`);
    if (new Set(list.map((x) => x.address)).size < list.length) fail("invalid", "Each address can be there once.");
    if (reply && !isEmail(reply)) fail("invalid", "The reply address isn’t an email address.");
    await ctx.db.patch(m._id, { addresses: list, replyTo: reply });
    return null;
  },
});
export const admin = internalMutation({
  args: { ...write, domain: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), m = await mailingFor(ctx, team._id);
    await limit(ctx, `domain:${team._id}`, 60, HOUR);
    if (!isReady()) fail("not_set_up", NOT_READY);
    if (a.domain && m.domain) fail("invalid", `Remove ${m.domain.name} first.`);
    if (a.domain && (await ctx.db.query("mailings").withIndex("by_domain", (q) => q.eq("domain.name", a.domain)).first())) fail("taken", "Another team uses that domain.");
    return { team: team._id, user: user._id, id: m.domain?.id ?? null };
  },
});
export const addDomain = internalAction({
  args: { ...write, name: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const name = a.name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/@].*$/, "").replace(/\.$/, "");
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(name)) fail("invalid", "Type a domain, such as mail.example.com.");
    const { team, user } = await ctx.runMutation(internal.sending.admin, { token: a.token, team: a.team, domain: name }), d = await makeDomain(name);
    if (d === "taken") fail("taken", "The mail service can’t add that domain. It may be in use already. Try a part of it, such as mail.example.com.");
    if (!d) fail("offline", "The mail service didn’t answer. Try again in a minute.");
    if (!(await ctx.runMutation(internal.sending.keepDomain, { team, user, name, id: d.id, state: d.state, records: JSON.stringify(d.records) }))) { await dropDomain(d.id); fail("taken", "Another team uses that domain."); }
    return null;
  },
});
const domainState = v.union(v.literal("waiting"), v.literal("verified"), v.literal("failed"));
export const keepDomain = internalMutation({
  args: { team: v.id("teams"), user: v.id("users"), name: v.string(), id: v.string(), state: domainState, records: v.string() },
  handler: async (ctx, a) => {
    const m = await mailingFor(ctx, a.team), now = Date.now();
    if (m.domain || (await ctx.db.query("mailings").withIndex("by_domain", (q) => q.eq("domain.name", a.name)).first())) return false;
    await ctx.db.patch(m._id, { domain: { name: a.name, id: a.id, state: a.state, records: a.records, addedAt: now, checkedAt: now }, look: now + MINUTE });
    await note(ctx, `Added the sending domain ${a.name}`, { team: a.team, user: a.user });
    return true;
  },
});
export const sawDomain = internalMutation({
  args: { team: v.id("teams"), id: v.string(), state: v.optional(domainState), records: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const m = await mailingOf(ctx, a.team), now = Date.now();
    if (m?.domain?.id !== a.id) return null;
    // While records are waited for it looks every few minutes, later once an hour. A verified one is checked every day, since records get changed.
    const next = a.state ?? m.domain.state;
    await ctx.db.patch(m._id, { look: now + (next === "verified" ? DAY : now - m.domain.addedAt < DAY ? 2 * MINUTE : HOUR), domain: { ...m.domain, state: next, records: a.records ?? m.domain.records, checkedAt: now } });
    return null;
  },
});
async function see(ctx: ActionCtx, team: Id<"teams">, id: string, verify: boolean) { const d: Domain | "gone" | null = await readDomain(id, verify); await ctx.runMutation(internal.sending.sawDomain, { team, id, ...(d === "gone" ? { state: "failed" as const } : d ? { state: d.state, records: JSON.stringify(d.records) } : {}) }); return d !== null; }
export const check = internalAction({ args: write, handler: async (ctx, a): Promise<null> => { const { team, id } = await ctx.runMutation(internal.sending.admin, a); if (!id) fail("invalid", "Add a domain first."); if (!(await see(ctx, team, id, true))) fail("offline", "The mail service didn’t answer. Try again in a minute."); return null; } });
export const recheck = internalAction({ args: { team: v.id("teams"), id: v.string(), verify: v.boolean() }, handler: async (ctx, a) => { if (isReady()) await see(ctx, a.team, a.id, a.verify); return null; } });
export const removeDomain = internalAction({ args: write, handler: async (ctx, a): Promise<null> => { const { team, user, id } = await ctx.runMutation(internal.sending.admin, a); if (id) { await ctx.runMutation(internal.sending.lostDomain, { team, user, id }); await dropDomain(id); } return null; } });
export const lostDomain = internalMutation({ args: { team: v.id("teams"), user: v.id("users"), id: v.string() }, handler: async (ctx, a) => { const m = await mailingOf(ctx, a.team); if (m?.domain?.id === a.id) { await ctx.db.patch(m._id, { domain: undefined, addresses: [], look: NEVER }); await note(ctx, `Removed the sending domain ${m.domain.name}`, { team: a.team, user: a.user }); } return null; } });
/** After too many bounces or spam marks. The count starts again, and it pauses again when it goes wrong again. */
export const resume = internalMutation({
  args: write,
  handler: async (ctx, a) => { const { team, user } = await member(ctx, a.token, a.team, "admin"), m = await mailingFor(ctx, team._id); if (m.paused) { await ctx.db.patch(m._id, { paused: undefined, since: Date.now(), sent: 0, bounced: 0, complained: 0 }); await note(ctx, "sending.resumed", { team: team._id, user: user._id }); } return null; },
});

/** A test goes only to people in the team. */
export const tester = internalMutation({
  args: { ...write, to: v.array(v.id("users")), from: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team), m = await mailingOf(ctx, team._id), stop = blocked(m && { ...m, paused: undefined });
    if (stop) fail("not_set_up", stop);
    if (a.from && !onDomain(a.from, m)) fail("invalid", "The address it comes from isn’t on your sending domain. Choose another.");
    const ids = [...new Set(a.to.length ? a.to : [user._id])];
    if (ids.length > 5) fail("invalid", "Send a test to 5 people at most.");
    for (const _ of ids) await limit(ctx, `testMail:${team._id}`, 60, HOUR, "That’s a lot of test emails. Wait an hour, then try again.");
    const to = await Promise.all(ids.map(async (id) => { const u = await ctx.db.get(id), in_ = u && (await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team._id).eq("user", id)).unique()); if (!u || !in_) return fail("invalid", "A test goes only to people in your team."); return { email: u.email, name: u.name }; }));
    const from = m!.addresses.find((x) => x.address === a.from) ?? m!.addresses[0];
    if (!from) fail("invalid", "Add a sending address in Settings, Sending first.");
    return { to, from, replyTo: m!.replyTo, brand: brandOf(team), logo: team.branding?.logo ? await ctx.storage.getUrl(team.branding.logo) : null, postal: m!.postal || "Your postal address goes here" };
  },
});
export const brandOf = (team: Doc<"teams">) => (team.branding?.on && team.branding.company) || team.name;
/** Sends one thing to a few people in the team and says how it went. */
export async function sendTests(to: { email: string }[], make: (n: number) => Omit<Parameters<typeof post>[0], "to">): Promise<{ sent: number }> {
  let sent = 0, why = "The mail service didn’t answer. Try again in a minute.";
  for (const [n, p] of to.entries()) { const r = await post({ ...make(n), to: p.email }, `test-${randomToken(16)}`); if (r.got === "sent") sent++; else if (r.got === "broken") why = r.why; else if (r.got === "failed") why = "The mail service didn’t take the test email."; }
  if (!sent) fail("not_sent", why);
  return { sent };
}
export const test = internalAction({
  args: write,
  handler: async (ctx, a): Promise<{ sent: number }> => {
    const t = await ctx.runMutation(internal.sending.tester, { ...a, to: [] }), doc: EmailDoc = { ...PLAIN, blocks: [{ id: "a", type: "text", lines: [{ spans: [{ text: "This is a test from climbOS. Your sending domain works." }] }] }] };
    return await sendTests(t.to, () => ({ from: t.from, replyTo: t.replyTo, subject: "Your email works", ...render(doc, "Your email works", "", { values: {}, pictures: {}, logo: null, company: t.brand, postal: t.postal, unsubscribe: `${site()}/u/example`, preferences: `${site()}/u/example/preferences` }) }));
  },
});

// Getting a campaign out

/** Exactly what was approved. Nothing else is ever sent. */
export type Frozen = { doc: EmailDoc; subject: string; preview: string; from: { name: string; address: string }; replyTo?: string; topic?: string; company: string; postal: string; logo: string | null; links: string[]; pictures: Record<string, string> };
export const frozenOf = async (ctx: QueryCtx | MutationCtx, campaign: Id<"campaigns">) => { const m = await ctx.db.query("campaignMails").withIndex("by_campaign", (q) => q.eq("campaign", campaign)).unique(); return m?.frozen ? (JSON.parse(m.frozen) as Frozen) : null; };
/** The person's values for the fields an email uses. */
export async function valuesFor(crm: Crm, items: Item[], keys: string[], person: Field[]): Promise<Map<string, Fields>> {
  const firm = keys.filter((k) => k.startsWith("company.")), ids = firm.length ? [...new Set(items.map((i) => bare(i.values.company)).filter((c): c is string => typeof c === "string" && c !== ""))] : [];
  const [fields, companies] = ids.length ? await Promise.all([crm.fields("company"), crm.get("company", ids)]) : [[], []], by = new Map(companies.map((c) => [c.id, c]));
  const say = (l: Field[], i: Item | undefined, k: string) => { const f = l.find((x) => x.key === k); return f && i && f.type !== "member" ? textOf(f, f.type === "emails" || f.type === "phones" ? ((i.values[k] as string[] | undefined) ?? []).slice(0, 1) : i.values[k]) : ""; };
  return new Map(items.map((i) => [i.id, Object.fromEntries(keys.map((k) => [k, k.startsWith("company.") ? say(fields, by.get(String(bare(i.values.company) ?? "")), k.slice(8)) : say(person, i, k)]))]));
}
const signed = async (token: string, n: number) => (await hmac(`click:${token}:${n}`)).slice(0, 22);
/** The address behind link `n` of one person's email. It names no website, so it can lead nowhere but to a link of that campaign. */
export const clickLink = async (token: string, n: number) => `${env("CONVEX_SITE_URL")}/c/${token}.${n}.${await signed(token, n)}`;

const launch = async (ctx: MutationCtx, c: Doc<"campaigns">, wait = 0, more: Partial<Doc<"campaigns">> = {}) => { await ctx.db.patch(c._id, { ...more, turn: c.turn + 1, due: Date.now() + wait + LEASE }); await ctx.scheduler.runAfter(wait, internal.sending.run, { id: c._id, turn: c.turn + 1 }); };
/** The team's own pictures, with where they can be seen. Others are left out. */
export async function picturesOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, files: string[]) { const out: Record<string, string> = {}; for (const f of files) { const id = ctx.db.system.normalizeId("_storage", f), u = id && (await ctx.db.query("campaignPictures").withIndex("by_file", (q) => q.eq("file", id)).first())?.team === team && (await ctx.storage.getUrl(id)); if (u) out[f] = u; } return out; }
/** One person's copy, ready for the mail service. `stop` is the token of its unsubscribe link. */
export async function copyFor(m: Frozen, own: Fields, token: string, stop: string) {
  const links = await Promise.all(m.links.map((_, i) => clickLink(token, i)));
  return { from: m.from, replyTo: m.replyTo, subject: oneLine(m.subject, own), ...render(m.doc, m.subject, m.preview, { values: own, pictures: m.pictures, logo: m.logo, company: m.company, postal: m.postal, unsubscribe: `${site()}/u/${stop}`, preferences: `${site()}/u/${stop}/preferences`, track: (i) => links[i]! }), stop: `${env("CONVEX_SITE_URL")}/u/${stop}`, tag: token };
}
type Counts = Doc<"campaigns">["counts"];
/** What an email belongs to: a campaign, or a step of an automation. `bump` changes its counts, `data` goes with everything it leads to. */
export async function partOf(ctx: MutationCtx, s: Doc<"sends">) {
  const { one } = s;
  if (one) return {
    name: one.name, about: one.automation as string, data: { automation: one.automation, run: one.run, chain: one.chain, name: one.name }, campaign: null, frozen: async () => { const m = await ctx.db.get(one.mail); return m && (JSON.parse(m.frozen) as Frozen); },
    async bump({ to: _, ...by }: Partial<Counts>) {
      const a = await ctx.db.get(one.automation);
      if (!a || a.gone) return;
      const row = (await ctx.db.query("stepMails").withIndex("by_step", (q) => q.eq("automation", one.automation).eq("step", one.step)).unique()) ?? (await ctx.db.get(await ctx.db.insert("stepMails", { team: s.team, automation: one.automation, step: one.step, sent: 0, delivered: 0, clicked: 0, stopped: 0, bounced: 0, complained: 0, failed: 0, left: 0 })))!;
      await ctx.db.patch(row._id, Object.fromEntries((Object.keys(by) as (keyof typeof by)[]).map((k) => [k, row[k] + (by[k] ?? 0)])));
    },
  };
  const id = s.campaign!, c = await ctx.db.get(id);
  return c && {
    name: c.name, about: id as string, data: { campaign: c.name }, campaign: c, frozen: () => frozenOf(ctx, id),
    async bump(by: Partial<Counts>) { const { counts } = (await ctx.db.get(id))!; await ctx.db.patch(id, { counts: { ...counts, ...Object.fromEntries((Object.keys(by) as (keyof Counts)[]).map((k) => [k, counts[k] + (by[k] ?? 0)])) } }); },
  };
}

/** Stops for a reason a person must look at. */
export const halt = async (ctx: MutationCtx, c: Doc<"campaigns">, problem?: string) => await ctx.db.patch(c._id, { state: "paused", problem, turn: c.turn + 1, due: NEVER, waitUntil: undefined });
/** Its time has come. */
export const due = internalMutation({
  args: { id: v.id("campaigns") },
  handler: async (ctx, { id }) => {
    const c = await ctx.db.get(id), now = Date.now();
    if (c?.state !== "scheduled" || (c.sendAt ?? NEVER) > now) return null;
    const stop = blocked(await mailingOf(ctx, c.team)), s = c.segment && (await ctx.db.get(c.segment));
    if (stop) await halt(ctx, { ...c, state: "paused" }, stop);
    else if (!s || s.deletedAt) await halt(ctx, c, "Its segment isn’t there any more.");
    else await launch(ctx, c, 0, { state: "sending", startedAt: now, phase: "refresh", tries: 0, problem: undefined });
    return null;
  },
});
/** Carries on after a pause. */
export async function carryOn(ctx: MutationCtx, c: Doc<"campaigns">, more: Partial<Doc<"campaigns">> = {}) { await launch(ctx, c, 0, { state: "sending", startedAt: c.startedAt ?? Date.now(), phase: c.phase ?? "refresh", tries: 0, problem: undefined, waitUntil: undefined, ...more }); }
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const c of await ctx.db.query("campaigns").withIndex("by_due", (q) => q.lte("due", now)).take(50)) {
      const team = await ctx.db.get(c.team);
      if (!team || team.deletedAt) await ctx.db.patch(c._id, { due: NEVER, turn: c.turn + 1 });
      else if (c.state === "scheduled") await ctx.scheduler.runAfter(0, internal.sending.due, { id: c._id });
      else if (c.state === "sending") await launch(ctx, c, 0, { waitUntil: undefined }); // the last runner was lost, or a new day began
      else await ctx.db.patch(c._id, { due: NEVER });
    }
    for (const m of await ctx.db.query("mailings").withIndex("by_look", (q) => q.lte("look", now)).take(50)) {
      await ctx.db.patch(m._id, { look: m.domain && isReady() ? now + HOUR : m.domain ? now + DAY : NEVER });
      if (m.domain && isReady()) await ctx.scheduler.runAfter(0, internal.sending.recheck, { team: m.team, id: m.domain.id, verify: m.domain.state !== "verified" });
    }
    return null;
  },
});

const running = async (ctx: QueryCtx | MutationCtx, id: Id<"campaigns">, turn: number) => { const c = await ctx.db.get(id); return c?.state === "sending" && c.turn === turn ? c : null; };
/** More people than the yes was for. A live segment may grow a little in the meantime. */
export const tooMany = (now: number, agreed: number) => now > agreed * 1.2 + 50;
const PIECE = 10, STALE = 10 * MINUTE, /** The service forgets a key after 24 hours; from then on a second try could send twice. */ SURE = 20 * HOUR;

/** The first two steps: everyone is looked at again, then each gets a row. Answers what to do next. */
export const prepare = internalMutation({
  args: { id: v.id("campaigns"), turn: v.number() },
  handler: async (ctx, { id, turn }): Promise<"again" | "wait" | "send" | "stop"> => {
    const c = await running(ctx, id, turn);
    if (!c) return "stop";
    const s = c.segment && (await ctx.db.get(c.segment)), now = Date.now();
    if (!s || s.deletedAt) { await halt(ctx, c, "Its segment isn’t there any more."); return "stop"; }
    if (c.phase === "refresh") {
      if ((s.asOf ?? 0) >= c.startedAt! - 5 * MINUTE && !s.work) { await ctx.db.patch(id, { phase: "gather", cursor: undefined, due: now + LEASE }); return "again"; }
      if (now - c.startedAt! > 2 * HOUR) { await halt(ctx, c, s.problem ?? "Finding out who is in the segment took too long. Continue to try again."); return "stop"; }
      await lookAt(ctx, s);
      await launch(ctx, c, 10_000);
      return "wait";
    }
    if (c.phase !== "gather") return "send";
    const p = await ctx.db.query("segmentPeople").withIndex("by_in", (q) => q.eq("segment", s._id).eq("in", true)).paginate({ cursor: c.cursor ?? null, numItems: 200 }), counts = { ...c.counts };
    for (const r of p.page) {
      // One address gets it once, also when two people share it.
      if (r.email ? await ctx.db.query("sends").withIndex("by_email", (q) => q.eq("campaign", id).eq("email", r.email)).first() : false) continue;
      const why = r.email ? await mayEmail(ctx, c.team, r.email, c.topic) : "none";
      await ctx.db.insert("sends", { team: c.team, campaign: id, person: r.person, email: r.email, name: r.name, token: randomToken(18), tries: 0, at: now, ...(why ? { state: "left", why } : { state: "waiting" }) });
      if (why) counts.left++; else counts.to++;
    }
    await ctx.db.patch(id, { counts, due: now + LEASE, ...(p.isDone ? { phase: "send" as const, cursor: undefined } : { cursor: p.continueCursor }) });
    if (p.isDone && tooMany(counts.to, c.yes?.people ?? 0)) { await halt(ctx, { ...c, phase: "send" }, `${counts.to.toLocaleString("en-US")} people would get it now, but the yes was for ${(c.yes?.people ?? 0).toLocaleString("en-US")}. Continue if that’s right.`); return "stop"; }
    return "again";
  },
});

type Row = { id: Id<"sends">; person: string; email: string; token: string };
const waiting = async (ctx: QueryCtx | MutationCtx, id: Id<"campaigns">) => [
  ...(await ctx.db.query("sends").withIndex("by_state", (q) => q.eq("campaign", id).eq("state", "going").lt("at", Date.now() - STALE)).take(PIECE)), // taken by a runner that was lost
  ...(await ctx.db.query("sends").withIndex("by_state", (q) => q.eq("campaign", id).eq("state", "waiting")).take(PIECE)),
].slice(0, PIECE);
export const next = internalQuery({
  args: { id: v.id("campaigns"), turn: v.number() },
  handler: async (ctx, { id, turn }) => { const c = await running(ctx, id, turn), mail = c && (await frozenOf(ctx, id)); return c && mail ? { team: c.team, mail, rows: (await waiting(ctx, id)).map((r): Row => ({ id: r._id, person: r.person, email: r.email, token: r.token })) } : null; },
});
/** Takes rows just before they go. Asks for consent again, and keeps to the day's limit. */
export const take = internalMutation({
  args: { id: v.id("campaigns"), turn: v.number(), rows: v.array(v.id("sends")), /** Not in the CRM any more, or with another address. */ gone: v.array(v.id("sends")) },
  handler: async (ctx, a): Promise<{ rows: (Row & { stop: string })[]; on: boolean }> => {
    const c = await running(ctx, a.id, a.turn), none = { rows: [], on: false };
    if (!c) return none;
    const m = await mailingOf(ctx, c.team), stop = blocked(m) ?? (onDomain((await frozenOf(ctx, c._id))?.from.address ?? "", m) ? null : "The address it comes from isn’t on your sending domain any more. Take it back and choose another.");
    if (stop) { await halt(ctx, c, stop); return none; }
    const now = Date.now(), t = await today(ctx, c.team), counts = { ...c.counts }, out: (Row & { stop: string })[] = [];
    let left = t.left, full = false;
    for (const id of a.rows) {
      const r = await ctx.db.get(id);
      if (!r || r.campaign !== a.id || !(r.state === "waiting" || (r.state === "going" && r.at < now - STALE))) continue;
      const again = r.state === "going", off = async (state: "left" | "failed", why: string) => { await ctx.db.patch(id, { state, why, at: now }); if (state === "left") { counts.left++; counts.to--; } else counts.failed++; };
      const why = a.gone.includes(id) ? "gone" : await mayEmail(ctx, c.team, r.email, c.topic);
      if (why && !r.firstAt) { await off("left", why); continue; }
      if (why || (r.firstAt && r.firstAt < now - SURE)) { await off("failed", "unsure"); continue; } // an earlier try may have arrived, so it isn't tried again
      if (!again && left <= 0) { full = true; break; }
      if (!again) left--;
      const x = (await addressOf(ctx, c.team, r.email))!;
      await ctx.db.patch(id, { state: "going", tries: r.tries + 1, firstAt: r.firstAt ?? now, at: now });
      out.push({ id, person: r.person, email: r.email, token: r.token, stop: `${x.token}.${r.token}` });
    }
    if (t.left > left) await used(ctx, c.team, t.left - left);
    await ctx.db.patch(a.id, { counts, due: now + LEASE });
    if (full && !out.length) { const until = Date.parse(t.day) + DAY + 10 * MINUTE; await ctx.db.patch(a.id, { counts, turn: c.turn + 1, due: until, waitUntil: until }); return none; }
    return { rows: out, on: true };
  },
});
/** Nothing left to take: it's over, or the last answers are still awaited. */
export const finish = internalMutation({
  args: { id: v.id("campaigns"), turn: v.number() },
  handler: async (ctx, { id, turn }) => {
    const c = await running(ctx, id, turn);
    if (!c) return null;
    for (const s of ["waiting", "going"] as const) if (await ctx.db.query("sends").withIndex("by_state", (q) => q.eq("campaign", id).eq("state", s)).first()) { await launch(ctx, c, s === "going" ? MINUTE : 0); return null; }
    await ctx.db.patch(id, { state: "sent", finishedAt: Date.now(), due: NEVER, turn: turn + 1, waitUntil: undefined });
    return null;
  },
});
/** The mail service didn't answer, or the CRM. Waits longer each time, then asks a person to look. */
export const later = internalMutation({
  args: { id: v.id("campaigns"), turn: v.number(), problem: v.string(), wait: v.number() },
  handler: async (ctx, a) => { const c = await running(ctx, a.id, a.turn); if (!c) return null; if (c.tries >= 8) await halt(ctx, c, a.problem); else await launch(ctx, c, Math.max(a.wait, 2 ** c.tries * 10_000), { tries: c.tries + 1, problem: a.problem }); return null; },
});
export const broke = internalMutation({ args: { id: v.id("campaigns"), turn: v.number(), problem: v.string() }, handler: async (ctx, a) => { const c = await running(ctx, a.id, a.turn); if (c) await halt(ctx, c, a.problem); return null; } });
export const onward = internalMutation({ args: { id: v.id("campaigns"), turn: v.number() }, handler: async (ctx, a) => { const c = await running(ctx, a.id, a.turn); if (c) await launch(ctx, c); return null; } });

export const run = internalAction({
  args: { id: v.id("campaigns"), turn: v.number() },
  handler: async (ctx, { id, turn }): Promise<null> => {
    const end = Date.now() + MINUTE, me = { id, turn };
    for (let step = "again"; step !== "send";) { step = await ctx.runMutation(internal.sending.prepare, me); if (step === "stop" || step === "wait") return null; if (Date.now() > end) return await ctx.runMutation(internal.sending.onward, me); }
    while (Date.now() <= end) {
      const n = await ctx.runQuery(internal.sending.next, me);
      if (!n) return null;
      if (!n.rows.length) return await ctx.runMutation(internal.sending.finish, me);
      // The CRM is read first: when it's down, nobody has been taken yet.
      let items: Item[], values: Map<string, Fields>;
      try { const crm = await openCrm(ctx, n.team); items = await crm.get("person", [...new Set(n.rows.map((r) => r.person).filter(Boolean))]); values = await valuesFor(crm, items, [...fieldsOf(n.mail.doc, n.mail.subject, n.mail.preview).keys()], await crm.fields("person")); }
      catch (e) { const p = codeOf(e); if (!p) throw e; return await ctx.runMutation(internal.sending.later, { ...me, problem: p.message, wait: 0 }); }
      const here = new Map(items.map((i) => [i.id, ((i.values.emails as string[] | undefined) ?? []).map(normEmail)]));
      const t = await ctx.runMutation(internal.sending.take, { ...me, rows: n.rows.map((r) => r.id), gone: n.rows.filter((r) => !here.get(r.person)?.includes(r.email)).map((r) => r.id) });
      if (!t.on) return null;
      for (const [at, r] of t.rows.entries()) {
        const got: Answer = await post({ ...(await copyFor(n.mail, values.get(r.person) ?? {}, r.token, r.stop)), to: r.email }, `send-${r.token}`);
        await ctx.runMutation(internal.sending.answered, { send: r.id, got: got.got === "sent" ? "sent" : got.got === "failed" ? "failed" : "back", provider: got.got === "sent" ? got.id : undefined });
        if (got.got === "sent" || got.got === "failed") continue;
        for (const x of t.rows.slice(at + 1)) await ctx.runMutation(internal.sending.answered, { send: x.id, got: "unsent" });
        return got.got === "broken" ? await ctx.runMutation(internal.sending.broke, { ...me, problem: got.why }) : await ctx.runMutation(internal.sending.later, { ...me, problem: "The mail service didn’t answer. climbOS tries again by itself.", wait: got.wait });
      }
    }
    return await ctx.runMutation(internal.sending.onward, me);
  },
});

// What became of each one

type Part = NonNullable<Awaited<ReturnType<typeof partOf>>>;
const named = (c: { name: string }) => `“${c.name}”`;
/** Counts a row as sent, once, whoever says it first: our own call or the mail service's message. */
export async function wasSent(ctx: MutationCtx, s: Doc<"sends">, c: Part, provider?: string) {
  if (s.sentAt) { if (provider && !s.provider) await ctx.db.patch(s._id, { provider }); return; }
  const at = Date.now(), m = await mailingFor(ctx, s.team), old = m.since < at - 7 * DAY;
  await ctx.db.patch(s._id, { sentAt: at, at, state: "sent", why: undefined, texts: undefined, due: undefined, ...(provider ? { provider } : {}) });
  await c.bump({ sent: 1, ...(s.state === "failed" ? { failed: -1 } : {}) });
  if (c.campaign?.tries) await ctx.db.patch(c.campaign._id, { tries: 0, problem: undefined });
  await ctx.db.patch(m._id, old ? { since: at, sent: 1, bounced: 0, complained: 0 } : { sent: m.sent + 1 });
  await happen(ctx, s.team, { kind: "email.sent", title: `Was sent ${named(c)}`, key: `send:${s._id}:sent`, person: s.person || undefined, email: s.email || undefined, about: c.about, data: c.data });
}
export const answered = internalMutation({
  args: { send: v.id("sends"), /** back: it was tried, so it may have arrived. unsent: it never left. */ got: v.union(v.literal("sent"), v.literal("failed"), v.literal("back"), v.literal("unsent")), provider: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const s = await ctx.db.get(a.send), c = s && (await partOf(ctx, s));
    if (!s || !c) return null;
    if (a.got === "sent") await wasSent(ctx, s, c, a.provider);
    else if (s.state === "going") {
      const over = a.got === "failed" || (a.got === "back" && s.tries >= 10);
      await ctx.db.patch(s._id, over ? { state: "failed", why: "refused", at: Date.now() } : { state: "waiting", at: Date.now(), ...(a.got === "unsent" ? { tries: s.tries - 1, ...(s.tries === 1 ? { firstAt: undefined } : {}) } : {}) });
      if (over) await c.bump({ failed: 1 }); else await used(ctx, s.team, -1);
    }
    return null;
  },
});

/** More than 1 in 20 bounced, or 1 in 1,000 called it spam: mail services would soon refuse the team altogether. */
async function judge(ctx: MutationCtx, team: Id<"teams">, what: "bounced" | "complained") {
  const m = await mailingFor(ctx, team), n = { sent: m.sent, bounced: m.bounced, complained: m.complained, [what]: m[what] + 1 };
  const why = n.complained >= 2 && n.complained / Math.max(n.sent, 1) > 0.001 ? "complained" as const : n.sent >= 50 && n.bounced / n.sent > 0.05 ? "bounced" as const : null;
  await ctx.db.patch(m._id, { [what]: n[what], ...(why && !m.paused ? { paused: { why, at: Date.now() } } : {}) });
  if (why && !m.paused) for (const c of await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", team).eq("state", "sending")).take(50)) await halt(ctx, c, blocked({ ...m, paused: { why, at: 0 } }) ?? undefined);
}
const heardWhat = v.union(v.literal("sent"), v.literal("delivered"), v.literal("bounced"), v.literal("complained"), v.literal("failed"));
export const heard = internalMutation({
  args: { token: v.optional(v.string()), provider: v.optional(v.string()), what: heardWhat, /** The address doesn't exist, rather than being full or busy. */ hard: v.boolean(), at: v.number() },
  handler: async (ctx, a) => {
    const s = (a.token ? await ctx.db.query("sends").withIndex("by_token", (q) => q.eq("token", a.token!)).unique() : null) ?? (a.provider ? await ctx.db.query("sends").withIndex("by_provider", (q) => q.eq("provider", a.provider)).first() : null), c = s && (await partOf(ctx, s));
    if (!s || !c || s.state === "left") return null;
    const at = Math.min(a.at, Date.now());
    if (a.what === "failed" ? s.state === "failed" : false) return null;
    await wasSent(ctx, s, c, a.provider);
    const now = (await ctx.db.get(s._id))!, set = async (row: Partial<Doc<"sends">>, n: Partial<Counts>) => { await ctx.db.patch(s._id, row); await c.bump(n); };
    const over = now.state === "bounced" || now.state === "complained" || now.state === "failed", tell = { key: `send:${s._id}:${a.what}`, person: s.person || undefined, email: s.email || undefined, about: c.about, at }, lost = now.deliveredAt ? { delivered: -1 } : {};
    if (a.what === "delivered" && !now.deliveredAt && now.state !== "bounced" && now.state !== "failed") await set({ deliveredAt: at, ...(over ? {} : { state: "delivered" as const, at }) }, { delivered: 1 });
    if (a.what === "failed" && !over) await set({ state: "failed", why: "refused", at, deliveredAt: undefined }, { ...lost, failed: 1 });
    if (a.what === "bounced" && !over) { await set({ state: "bounced", why: a.hard ? "hard" : "soft", at, deliveredAt: undefined }, { ...lost, bounced: 1 }); await happen(ctx, s.team, { ...tell, kind: "email.bounced", title: `${named(c)} bounced`, data: { ...c.data, hard: a.hard } }); await judge(ctx, s.team, "bounced"); }
    if (a.what === "complained" && now.state !== "complained") { await set({ state: "complained", at }, { complained: 1 }); await happen(ctx, s.team, { ...tell, kind: "email.complained", title: `Marked ${named(c)} as spam`, data: c.data }); await judge(ctx, s.team, "complained"); }
    if ((a.what === "bounced" && a.hard) || a.what === "complained") { const x = s.email ? await addressOf(ctx, s.team, s.email) : null; if (x && x.dead !== "complained") { await ctx.db.patch(x._id, { dead: a.what === "complained" ? "complained" : "bounced" }); await felt(ctx, s.team, x.email); } }
    return null;
  },
});

/** What Resend tells us, signed with Svix: https://docs.svix.com/receiving/verifying-payloads/how-manual */
export const resendDoor = httpAction(async (ctx, request) => {
  const secret = process.env.CAMPAIGN_WEBHOOK_SECRET, no = (status: number) => new Response(null, { status });
  if (!secret) return no(404);
  if (Number(request.headers.get("content-length") ?? 0) > 200_000) return no(413);
  const body = await request.text(), id = request.headers.get("svix-id") ?? "", at = Number(request.headers.get("svix-timestamp"));
  if (body.length > 200_000) return no(413);
  if (!id || !Number.isFinite(at) || Math.abs(Date.now() / 1000 - at) > 300) return no(401);
  const right = await signWebhook(secret, id, at, body);
  if (!(request.headers.get("svix-signature") ?? "").split(" ").some((g) => same(g, right))) return no(401);
  let e: { type?: string; created_at?: string; data?: { email_id?: string; tags?: Record<string, string> | { name: string; value: string }[]; bounce?: { type?: string }; click?: { link?: string; timestamp?: string; userAgent?: string } } };
  try { e = JSON.parse(body); } catch { return no(400); }
  const d = e.data ?? {}, tag = Array.isArray(d.tags) ? d.tags.find((t) => t.name === "send")?.value : d.tags?.send, what = ({ "email.sent": "sent", "email.delivered": "delivered", "email.bounced": "bounced", "email.suppressed": "bounced", "email.complained": "complained", "email.failed": "failed" } as const)[e.type ?? ""], when = Date.parse(e.created_at ?? "") || Date.now();
  if (what) await ctx.runMutation(internal.sending.heard, { token: typeof tag === "string" ? tag : undefined, provider: typeof d.email_id === "string" ? d.email_id : undefined, what, hard: e.type === "email.suppressed" || d.bounce?.type === undefined || d.bounce.type === "Permanent", at: when });
  // Our own links count clicks. The service's word is only for one that didn't reach us.
  const part = e.type === "email.clicked" && typeof d.click?.link === "string" ? await clickOf(/\/c\/([^/?#]+)$/.exec(d.click.link)?.[1] ?? "") : null;
  if (part) await ctx.runMutation(internal.sending.clicked, { ...part, robot: isRobot(d.click!.userAgent ?? ""), at: Date.parse(d.click!.timestamp ?? "") || when, second: true });
  return no(200);
});

// Clicks

/** Mail scanners open every link to look for harm. */
const isRobot = (agent: string) => !agent.trim() || /bot\b|crawl|spider|scan|preview|proofpoint|mimecast|barracuda|safelinks|symantec|trend ?micro|fireeye|forcepoint|sophos|headless|phantom|python|curl|wget|java\/|okhttp|go-http|node-fetch|axios|libwww|monitor/i.test(agent);
async function clickOf(s: string) { const [token, n, sig, ...more] = s.split("."); return token && n && sig && !more.length && token.length <= 64 && /^\d{1,3}$/.test(n) && same(sig, await signed(token, Number(n))) ? { token, n: Number(n) } : null; }
export const clickDoor = httpAction(async (ctx, request) => {
  const part = await clickOf(new URL(request.url).pathname.slice(3)), to = part && (await ctx.runMutation(internal.sending.clicked, { ...part, robot: request.method === "HEAD" || isRobot(request.headers.get("user-agent") ?? ""), at: Date.now() }));
  return new Response(null, { status: 302, headers: { location: to ?? site(), "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" } });
});
const SETTLE = 10_000;
/** Answers where the link leads: always a link of the approved email. Whether a person clicked is decided a little later. */
export const clicked = internalMutation({
  args: { token: v.string(), n: v.number(), robot: v.boolean(), at: v.number(), second: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<string | null> => {
    const s = await ctx.db.query("sends").withIndex("by_token", (q) => q.eq("token", a.token)).unique(), mail = s && (await (await partOf(ctx, s))?.frozen()), to = goodLink(mail?.links[a.n]);
    if (!s || !to) return null;
    const old = await ctx.db.query("clicks").withIndex("by_send", (q) => q.eq("send", s._id)).order("desc").take(200), soon = (s.deliveredAt ?? s.sentAt ?? Date.now()) + 5000 > a.at;
    if (old.length >= 200 || (a.second && old.some((c) => c.n === a.n && Math.abs(c.at - a.at) < 2 * MINUTE))) return to;
    const robot = a.robot || soon, id = await ctx.db.insert("clicks", { team: s.team, campaign: s.campaign, send: s._id, n: a.n, at: a.at, ...(robot ? { real: false } : {}) });
    if (robot) return to;
    await ctx.scheduler.runAfter(SETTLE, internal.sending.settle, { id });
    // On one of the team's counted websites, the visit can be tied to this person, if they agree to be counted there.
    return s.person ? await ticketed(ctx, s.team, { person: s.person, email: s.email || undefined }, to) : to;
  },
});
/** Three different links within seconds is a scanner, however it calls itself. */
export const settle = internalMutation({
  args: { id: v.id("clicks") },
  handler: async (ctx, { id }) => {
    const k = await ctx.db.get(id), s = k && (await ctx.db.get(k.send)), c = s && (await partOf(ctx, s));
    if (!k || !s || !c || k.real !== undefined) return null;
    const near = await ctx.db.query("clicks").withIndex("by_send", (q) => q.eq("send", s._id).gte("at", k.at - 5000).lte("at", k.at + 5000)).take(200), real = new Set(near.map((x) => x.n)).size < 3;
    await ctx.db.patch(id, { real });
    if (!real) return null;
    const first = !(await ctx.db.query("clicks").withIndex("by_send", (q) => q.eq("send", s._id)).take(200)).some((x) => x._id !== id && x.n === k.n && x.real), own = c.campaign, hour = Math.floor((k.at - (own?.startedAt ?? k.at)) / HOUR), link = (await c.frozen())?.links[k.n] ?? "";
    if (!s.clickedAt) { await ctx.db.patch(s._id, { clickedAt: k.at }); await c.bump({ clicked: 1 }); }
    if (own) await ctx.db.patch(own._id, { hours: own.hours.map((x, i) => (i === hour ? x + 1 : x)), links: own.links.map((x, i) => (i === k.n ? { people: x.people + (first ? 1 : 0), clicks: x.clicks + 1 } : x)) });
    if (first) await happen(ctx, s.team, { kind: "email.clicked", title: `Clicked a link in ${named(c)}`, key: `send:${s._id}:click:${k.n}`, person: s.person || undefined, email: s.email || undefined, about: c.about, at: k.at, data: { ...c.data, link: link.slice(0, 1000) } });
    return null;
  },
});
