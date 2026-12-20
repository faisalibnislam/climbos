// Campaigns: one email to a segment. Writing, checking, the yes, and the results. How it gets out is in sending.ts.
// An admin's yes freezes the email. Every change before it raises `rev`, so a yes always belongs to what was seen. To change it afterwards the schedule is cancelled, and then it needs a new yes.
import { csv } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit, note, roleIn } from "./access";
import { docOf, fieldsOf, filesOf, linksOf, oneLine, PLAIN, problemsOf, render, type EmailDoc } from "./campaign/letter";
import { isReady, NOT_READY } from "./campaign/post";
import { mailingOf, topicOf } from "./consent";
import { enter } from "./crmLink";
import { DAY, fail, HOUR, isEmail, MINUTE, normEmail, text } from "./lib";
import { segmentOf } from "./segments";
import { blocked, brandOf, carryOn, daysFor, frozenOf, onDomain, picturesOf, sendTests, site, today, tooMany, valuesFor, type Frozen } from "./sending";
import { sender } from "./tables/campaigns";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, NEVER = Number.MAX_SAFE_INTEGER, /** After "send now" there's half a minute to change your mind. */ HOLD = 30_000;
const ZERO = { to: 0, left: 0, sent: 0, delivered: 0, clicked: 0, stopped: 0, bounced: 0, complained: 0, failed: 0 }, START = { counts: ZERO, hours: Array<number>(72).fill(0), links: [], turn: 0, tries: 0, due: NEVER };
type C = Doc<"campaigns">;

async function campaignOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("campaigns", id), c = known && (await ctx.db.get(known));
  if (!c || c.team !== team) fail("not_found", "That campaign isn’t there any more.");
  return c;
}
const mailOf = async (ctx: QueryCtx | MutationCtx, c: Id<"campaigns">) => (await ctx.db.query("campaignMails").withIndex("by_campaign", (q) => q.eq("campaign", c)).unique())!;
const nameOf = async (ctx: QueryCtx | MutationCtx, id?: Id<"users">) => { const u = id && (await ctx.db.get(id)); return u ? u.name || u.email : null; };
function open(c: C) {
  if (c.state !== "draft") fail("locked", c.state === "asked" ? "This campaign waits for a yes. Take it back to change it." : c.state === "scheduled" ? "This campaign is scheduled. Cancel the schedule to change it. It will need a new yes." : "This campaign was sent already. Duplicate it to send something new.");
}
const audience = (s: Doc<"segments"> | null, topic?: string) => { const t = s?.tally ?? {}, off = topic ? (t[`off:${topic}`] ?? 0) : 0; return { total: t.all ?? 0, left: { none: t["why:none"] ?? 0, unknown: t["why:unknown"] ?? 0, stopped: t["why:stopped"] ?? 0, dead: t["why:dead"] ?? 0, topic: off }, people: Math.max(0, (t.may ?? 0) - off), counted: s?.asOf !== undefined }; };

// Checks

export type Check = { state: "pass" | "warn" | "stop"; text: string; /** Where it's put right. */ fix?: "sending" | "consent" | "segment" | "from" | "subject" | "email" | "when" };
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
async function checks(ctx: QueryCtx | MutationCtx, c: C, doc: EmailDoc | null): Promise<Check[]> {
  const m = await mailingOf(ctx, c.team), s = c.segment ? await ctx.db.get(c.segment) : null, a = audience(s, c.topic), out: Check[] = [], stop = blocked(m), add = (state: Check["state"], text: string, fix?: Check["fix"]) => out.push({ state, text, ...(fix ? { fix } : {}) });
  if (stop) add("stop", stop, "sending"); else add("pass", "Your sending domain is verified");
  if (!s || s.deletedAt) add("stop", "Choose who gets it.", "segment");
  else if (!a.counted) add("stop", "climbOS is still finding out who is in the segment. Wait a moment.", "segment");
  else if (!a.people) add("stop", "Nobody in this segment can be emailed yet.", "segment");
  if (c.topic && !(await ctx.db.get(c.topic))) add("stop", "Its topic isn’t there any more. Choose another one.", "segment");
  if (!c.from) add("stop", "Choose who it comes from.", "from"); else if (!stop && !onDomain(c.from.address, m)) add("stop", `${c.from.address} isn’t on your sending domain.`, "from");
  if (!c.subject.trim()) add("stop", "Write a subject.", "subject");
  if (m?.postal) add("pass", "The unsubscribe link and your address are in the email"); else add("stop", "Add your postal address. The law asks for it at the foot of every email.", "consent");
  if (!doc) add("stop", "Write the email.", "email");
  else {
    const p = problemsOf(doc), blind = p.filter((x) => !x.stops).length, size = JSON.stringify(doc).length;
    for (const x of new Set(p.filter((y) => y.stops).map((y) => y.text))) add("stop", x, "email");
    if (blind) add("warn", `${many(blind, "picture")} ${blind === 1 ? "has" : "have"} no description for people who can’t see ${blind === 1 ? "it" : "them"}`, "email"); else if (filesOf(doc).length) add("pass", "Every picture has a description");
    if (size > 70_000) add("warn", "This email is long. Some mail apps cut it off.", "email");
    for (const [k, f] of fieldsOf(doc, c.subject, c.preview)) { const n = s?.tally[`blank:${k}`] ?? 0; if (n) add("warn", `${many(n, "person has", "people have")} nothing in a field you use. ${f.or ? `“${f.or}” is used.` : "That place stays empty."}`, "email"); }
  }
  if (!c.when) add("stop", "Choose when it goes.", "when"); else if (c.when.at !== null && c.when.at < Date.now() - MINUTE) add("stop", "The time you chose has passed. Choose another one.", "when");
  if (a.people) { const t = await today(ctx, c.team), days = daysFor(a.people, t); if (days) add("warn", `Today’s limit is ${t.most.toLocaleString("en-US")} emails${t.used ? `, and ${t.used.toLocaleString("en-US")} went out` : ""}. The rest follows by itself over the next ${days === 1 ? "day" : `${days} days`}.`); else add("pass", `Within today’s limit: ${a.people.toLocaleString("en-US")} of ${t.most.toLocaleString("en-US")}`); }
  return out;
}
const stopper = (l: Check[]) => l.find((x) => x.state === "stop");
const docIn = (m: Doc<"campaignMails">) => (m.doc ? (JSON.parse(m.doc) as EmailDoc) : null);

// Writing

const shape = async (ctx: QueryCtx | MutationCtx, c: C) => {
  const s = c.segment ? await ctx.db.get(c.segment) : null;
  return { id: c._id, name: c.name, state: c.state, segment: s ? { id: s._id, name: s.name, gone: Boolean(s.deletedAt) } : null, sendAt: c.sendAt ?? null, startedAt: c.startedAt ?? null, finishedAt: c.finishedAt ?? null, changedAt: c.at, counts: c.counts };
};
/** The newest change first. `counts` are for the tabs. */
export const list = internalQuery({
  args: who,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), all = await ctx.db.query("campaigns").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(500), is = (...l: C["state"][]) => all.filter((c) => l.includes(c.state)).length;
    return { items: await Promise.all(all.map((c) => shape(ctx, c))), counts: { all: all.length, drafts: is("draft", "asked"), scheduled: is("scheduled"), sent: is("sending", "paused", "sent", "stopped") } };
  },
});
export const get = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id), m = await mailOf(ctx, c._id), doc = docIn(m), topic = c.topic ? await ctx.db.get(c.topic) : null, s = c.segment ? await ctx.db.get(c.segment) : null;
    const written = Boolean(doc && !problemsOf(doc).some((p) => p.stops));
    return {
      ...(await shape(ctx, c)), rev: c.rev, topic: topic ? { id: topic._id, name: topic.name } : null, from: c.from ?? null, replyTo: c.replyTo ?? null, subject: c.subject, preview: c.preview, when: c.when ?? null,
      /** The email and its own number, to send back with the next change. Null until it's written. */ doc, docRev: m.rev, pictures: await urls(ctx, doc), audience: audience(s, c.topic),
      /** The five rows. */ settled: { to: Boolean(s && !s.deletedAt), from: Boolean(c.from), subject: Boolean(c.subject.trim()), email: written, when: Boolean(c.when) },
      ask: c.ask ? { by: await nameOf(ctx, c.ask.by), byId: c.ask.by, of: await nameOf(ctx, c.ask.of), note: c.ask.note, at: c.ask.at } : null, yes: c.yes ? { by: await nameOf(ctx, c.yes.by), at: c.yes.at, people: c.yes.people } : null,
      problem: c.problem ?? null, waitUntil: c.waitUntil ?? null, changedBy: await nameOf(ctx, c.editedBy),
    };
  },
});
/** Campaigns that wait for an admin's yes, for the home page. */
export const asks = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"); return await Promise.all((await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", team._id).eq("state", "asked")).take(50)).map(async (c) => ({ id: c._id, name: c.name, by: await nameOf(ctx, c.ask?.by), byId: c.ask?.by ?? null, ofId: c.ask?.of ?? null, note: c.ask?.note ?? "", at: c.ask?.at ?? c.at }))); } });
/** Where the team’s own pictures can be seen, for the editor. */
export const pictures = internalQuery({ args: { ...who, files: v.array(v.string()) }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"); return await picturesOf(ctx, team._id, a.files.slice(0, 200)); } });
async function urls(ctx: QueryCtx | MutationCtx, doc: EmailDoc | null) { const out: Record<string, string> = {}; for (const f of doc ? filesOf(doc) : []) { const id = ctx.db.system.normalizeId("_storage", f), u = id && (await ctx.storage.getUrl(id)); if (u) out[f] = u; } return out; }

async function make(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">, more: Partial<C>, doc: string) {
  const id = await ctx.db.insert("campaigns", { subject: "", preview: "", name: "Untitled campaign", ...more, team, state: "draft", rev: 1, by: user, editedBy: user, at: Date.now(), ...START });
  await ctx.db.insert("campaignMails", { team, campaign: id, doc, rev: 1 });
  return { id };
}
export const create = internalMutation({
  args: { ...write, name: v.optional(v.string()), segment: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = a.segment ? await segmentOf(ctx, team._id, a.segment) : null, m = await mailingOf(ctx, team._id), first = (await ctx.db.query("topics").withIndex("by_team", (q) => q.eq("team", team._id)).take(20)).find((t) => t.first);
    await limit(ctx, `campaign:${team._id}`, 200, HOUR);
    return await make(ctx, team._id, user._id, { ...(a.name ? { name: text(a.name, "The name", 100) } : {}), segment: s?._id, topic: first?._id, from: m?.domain?.state === "verified" ? m.addresses[0] : undefined, replyTo: m?.replyTo }, "");
  },
});
export const copy = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => { const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id), s = c.segment ? await ctx.db.get(c.segment) : null, topic = c.topic ? await ctx.db.get(c.topic) : null; return await make(ctx, team._id, user._id, { name: `${c.name.slice(0, 90)} copy`, segment: s && !s.deletedAt ? s._id : undefined, topic: topic?._id, from: c.from, replyTo: c.replyTo, subject: c.subject, preview: c.preview }, (await mailOf(ctx, c._id)).doc); },
});
/** Only drafts. What was sent stays. */
export const remove = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => { const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id); if (c.state !== "draft") fail("locked", "Only drafts can be deleted."); await ctx.db.delete((await mailOf(ctx, c._id))._id); await ctx.db.delete(c._id); await note(ctx, "campaign.deleted", { team: team._id, user: user._id }); return null; },
});
/** Saves by itself while someone works. What is left out stays; null empties it. */
export const save = internalMutation({
  args: { ...write, id: v.string(), name: v.optional(v.string()), segment: v.optional(v.union(v.string(), v.null())), topic: v.optional(v.union(v.string(), v.null())), from: v.optional(v.union(sender, v.null())), replyTo: v.optional(v.union(v.string(), v.null())), subject: v.optional(v.string()), preview: v.optional(v.string()), when: v.optional(v.union(v.object({ at: v.union(v.number(), v.null()), zone: v.string() }), v.null())) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id), p: Partial<C> = {}, now = Date.now();
    open(c);
    if (a.name !== undefined) p.name = text(a.name, "The name", 100, 0) || "Untitled campaign";
    if (a.segment !== undefined) p.segment = a.segment === null ? undefined : (await segmentOf(ctx, team._id, a.segment))._id;
    if (a.topic !== undefined) p.topic = a.topic === null ? undefined : (await topicOf(ctx, team._id, a.topic))._id;
    if (a.from !== undefined) { if (a.from === null) p.from = undefined; else { const address = normEmail(a.from.address); if (!onDomain(address, await mailingOf(ctx, team._id))) fail("invalid", "Choose an address on your sending domain."); p.from = { name: text(a.from.name, "The name", 60), address }; } }
    if (a.replyTo !== undefined) { const r = a.replyTo?.trim() ? normEmail(a.replyTo) : undefined; if (r && !isEmail(r)) fail("invalid", "The reply address isn’t an email address."); p.replyTo = r; }
    if (a.subject !== undefined) p.subject = text(a.subject.replace(/[\r\n]+/g, " "), "The subject", 150, 0);
    if (a.preview !== undefined) p.preview = text(a.preview.replace(/[\r\n]+/g, " "), "The preview text", 200, 0);
    if (a.when !== undefined) {
      if (a.when?.at !== undefined && a.when.at !== null && !(a.when.at > now && a.when.at < now + 366 * DAY)) fail("invalid", "Choose a time from now to a year ahead.");
      if (a.when) try { new Intl.DateTimeFormat("en", { timeZone: a.when.zone }); } catch { fail("invalid", "That isn’t a time zone."); }
      p.when = a.when ?? undefined;
    }
    await ctx.db.patch(c._id, { ...p, rev: c.rev + 1, editedBy: user._id, at: now });
    return { rev: c.rev + 1, at: now };
  },
});
/** Saves the email. `docRev` is the number it was read with: if someone else saved in between, nothing is lost and the person hears it. */
export const saveEmail = internalMutation({
  args: { ...write, id: v.string(), docRev: v.number(), doc: v.any() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id), m = await mailOf(ctx, c._id), doc = docOf(a.doc), now = Date.now();
    open(c);
    if (!doc) fail("invalid", "This email can’t be saved. It may be too long.");
    if (m.rev !== a.docRev) fail("changed", "Someone else changed this email while you had it open. Open it again to see their version.");
    for (const f of filesOf(doc)) { const id = ctx.db.system.normalizeId("_storage", f); if (!id || (await ctx.db.query("campaignPictures").withIndex("by_file", (q) => q.eq("file", id)).first())?.team !== team._id) fail("invalid", "One of the pictures isn’t there any more."); }
    await ctx.db.patch(m._id, { doc: JSON.stringify(doc), rev: m.rev + 1 });
    await ctx.db.patch(c._id, { rev: c.rev + 1, editedBy: user._id, at: now });
    return { docRev: m.rev + 1, rev: c.rev + 1, at: now };
  },
});
export const pictureUrl = internalMutation({ args: write, handler: async (ctx, a) => { const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"); await limit(ctx, `pictures:${team._id}`, 200, HOUR); return await ctx.storage.generateUploadUrl(); } });
/** The web server checked the picture and drew it again before it got here. It stays for good, since sent emails show it. */
export const addPicture = internalMutation({
  args: { ...write, file: v.id("_storage"), name: v.string(), width: v.number(), height: v.number() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), f = await ctx.db.system.get(a.file);
    if (!f || f._creationTime < Date.now() - HOUR || (await ctx.db.query("campaignPictures").withIndex("by_file", (q) => q.eq("file", a.file)).first())) fail("not_found", "That picture isn’t there.");
    await ctx.db.insert("campaignPictures", { team: team._id, file: a.file, name: a.name.trim().slice(0, 200), width: a.width, height: a.height, by: user._id, at: Date.now() });
    return { file: a.file as string, url: (await ctx.storage.getUrl(a.file))! };
  },
});

// Looking before the yes

export const facts = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id), m = await mailOf(ctx, c._id), doc = docIn(m), s = c.segment ? await ctx.db.get(c.segment) : null, topic = c.topic ? await ctx.db.get(c.topic) : null, first = s ? await ctx.db.query("segmentPeople").withIndex("by_in", (q) => q.eq("segment", s._id).eq("in", true)).order("desc").filter((q) => q.eq(q.field("why"), "")).first() : null;
    return { id: c._id, rev: c.rev, name: c.name, state: c.state, subject: c.subject, preview: c.preview, from: c.from ?? null, replyTo: c.replyTo ?? null, when: c.when ?? null, doc, segment: s ? { id: s._id as string, name: s.name } : null, topic: topic?.name ?? null, audience: audience(s, c.topic), checks: await checks(ctx, c, doc), someone: first?.person ?? null, frozen: await frozenOf(ctx, c._id), pictures: await urls(ctx, doc), company: brandOf(team), postal: (await mailingOf(ctx, team._id))?.postal ?? "", logo: team.branding?.logo ? await ctx.storage.getUrl(team.branding.logo) : null };
  },
});
type Facts = { id: Id<"campaigns">; rev: number; name: string; state: C["state"]; subject: string; preview: string; from: { name: string; address: string } | null; replyTo: string | null; when: { at: number | null; zone: string } | null; doc: EmailDoc | null; segment: { id: string; name: string } | null; topic: string | null; audience: ReturnType<typeof audience>; checks: Check[]; someone: string | null; frozen: Frozen | null; pictures: Record<string, string>; company: string; postal: string; logo: string | null };
/** Who gets it, who is left out and why, and what still stands in the way. `rev` and `audience.people` go back with `approve`. */
export const review = internalAction({
  args: { ...who, id: v.string() },
  handler: async (ctx, a): Promise<Pick<Facts, "id" | "rev" | "name" | "state" | "subject" | "from" | "when" | "segment" | "topic" | "audience" | "checks"> & { can: boolean }> => {
    const { crm } = await enter(ctx, a, false), f: Facts = await ctx.runQuery(internal.campaigns.facts, a), list = [...f.checks], used = f.doc ? [...fieldsOf(f.doc, f.subject, f.preview).keys()] : [];
    if (used.length) {
      const [p, c] = await Promise.all([crm.fields("person"), used.some((k) => k.startsWith("company.")) ? crm.fields("company") : []]);
      for (const k of used) if (!(k.startsWith("company.") ? c.some((x) => x.key === k.slice(8)) : p.some((x) => x.key === k))) list.push({ state: "stop", text: `The email uses a field that isn’t there any more: ${k}.`, fix: "email" });
    }
    return { id: f.id, rev: f.rev, name: f.name, state: f.state, subject: f.subject, from: f.from, when: f.when, segment: f.segment, topic: f.topic, audience: f.audience, checks: list, can: !stopper(list) };
  },
});
/** The email as one person gets it. Without `person`, someone from the segment. */
export const preview = internalAction({
  args: { ...who, id: v.string(), person: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ html: string; text: string; subject: string; preview: string; from: { name: string; address: string } | null; person: { id: string; name: string; email: string } | null }> => {
    const { crm } = await enter(ctx, a, false), f: Facts = await ctx.runQuery(internal.campaigns.facts, { token: a.token, team: a.team, id: a.id }), z = f.frozen, doc = z?.doc ?? f.doc ?? PLAIN, subject = z?.subject ?? f.subject, preview = z?.preview ?? f.preview, id = a.person ?? f.someone, items = id && /^[\w-]{1,64}$/.test(id) ? await crm.get("person", [id]) : [], p = items[0];
    const values = p ? (await valuesFor(crm, items, [...fieldsOf(doc, subject, preview).keys()], await crm.fields("person"))).get(p.id)! : {};
    return { ...render(doc, subject, preview, { values, pictures: z?.pictures ?? f.pictures, logo: z ? z.logo : f.logo, company: z?.company ?? f.company, postal: (z?.postal ?? f.postal) || "Your postal address goes here", unsubscribe: `${site()}/u/example`, preferences: `${site()}/u/example/preferences` }), subject: oneLine(subject, values), preview: oneLine(preview, values), from: z?.from ?? f.from, person: p ? { id: p.id, name: p.title, email: ((p.values.emails as string[] | undefined) ?? [])[0] ?? "" } : null };
  },
});
/** Sends it to yourself, or to up to 5 people in the team. The links work but aren't counted. */
export const test = internalAction({
  args: { ...write, id: v.string(), to: v.optional(v.array(v.id("users"))) },
  handler: async (ctx, a): Promise<{ sent: number }> => {
    const f: Facts = await ctx.runQuery(internal.campaigns.facts, { token: a.token, team: a.team, id: a.id }), t = await ctx.runMutation(internal.sending.tester, { token: a.token, team: a.team, to: a.to ?? [], from: f.from?.address }), stop = f.doc ? problemsOf(f.doc).find((p) => p.stops) : { text: "Write the email first." };
    if (stop) fail("invalid", stop.text);
    if (!f.subject.trim()) fail("invalid", "Write a subject first.");
    return await sendTests(t.to, (n) => {
      const [firstName = "", ...rest] = t.to[n]!.name.split(" "), values = { firstName, lastName: rest.join(" "), emails: t.to[n]!.email, "company.name": t.brand };
      return { from: f.from ?? t.from, replyTo: f.replyTo ?? t.replyTo, subject: `[Test] ${oneLine(f.subject, values)}`, ...render(f.doc!, f.subject, f.preview, { values, pictures: f.pictures, logo: f.logo, company: f.company, postal: t.postal, unsubscribe: `${site()}/u/example`, preferences: `${site()}/u/example/preferences` }) };
    });
  },
});
/** People in the segment who won't get it, and why. A page can be short or empty while `next` still has more. */
export const leftOut = internalQuery({
  args: { ...who, id: v.string(), cursor: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id);
    if (!c.segment) return { items: [], next: null };
    const p = await ctx.db.query("segmentPeople").withIndex("by_in", (q) => q.eq("segment", c.segment!).eq("in", true)).paginate({ cursor: a.cursor ?? null, numItems: 500 });
    return { items: p.page.flatMap((r) => { const why = r.why || (c.topic && r.off.includes(c.topic) ? "topic" : ""); return why ? [{ person: r.person, name: r.name, email: r.email, why }] : []; }), next: p.isDone ? null : p.continueCursor };
  },
});

// The yes

const same = (c: C, rev: number) => { if (c.rev !== rev) fail("changed", "The campaign was changed since you looked at it. Look again first."); };
/** A member can't send, so they ask. Nothing about it changes until it's answered or taken back. */
export const ask = internalMutation({
  args: { ...write, id: v.string(), rev: v.number(), of: v.optional(v.id("users")), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id), words = text(a.note ?? "", "The note", 500, 0);
    open(c); same(c, a.rev);
    const stop = stopper(await checks(ctx, c, docIn(await mailOf(ctx, c._id)))), to = a.of && (await ctx.db.get(a.of));
    if (stop) fail(isReady() ? "not_ready" : "not_set_up", stop.text);
    if (a.of) { if (!to) fail("invalid", "Choose an admin of this team."); await roleIn(ctx, to, team._id, "admin"); }
    await ctx.db.patch(c._id, { state: "asked", ask: { by: user._id, of: a.of, note: words, at: Date.now() } });
    return null;
  },
});
/** Back to a draft: the asker takes it back, or an admin says no. */
export const withdraw = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => { const { team, user, role } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id); if (c.state !== "asked") return null; if (role === "member" && c.ask?.by !== user._id) fail("forbidden", "Only the person who asked or an admin can do this."); await ctx.db.patch(c._id, { state: "draft", ask: undefined }); return null; },
});
/** An admin's yes to exactly this email and about this many people. It goes at its time, or in half a minute when it's for now. */
export const approve = internalMutation({
  args: { ...write, id: v.string(), /** From `review`, as it was shown. */ rev: v.number(), people: v.number() },
  handler: async (ctx, a): Promise<{ sendAt: number }> => {
    const { team, user } = await acting(ctx, a.token, a.team, "admin", "crm:write"), c = await campaignOf(ctx, team._id, a.id), m = await mailOf(ctx, c._id), doc = docIn(m), now = Date.now();
    if (c.state !== "asked") open(c);
    same(c, a.rev);
    if (!isReady()) fail("not_set_up", NOT_READY);
    const stop = stopper(await checks(ctx, c, doc));
    if (stop) fail("not_ready", stop.text);
    const s = (await ctx.db.get(c.segment!))!, people = audience(s, c.topic).people;
    if (tooMany(people, a.people)) fail("changed", `${many(people, "person", "people")} would get it now, not ${a.people.toLocaleString("en-US")}. Look again first.`);
    const links = linksOf(doc!), sendAt = Math.max(now, c.when!.at ?? now + HOLD);
    const frozen: Frozen = { doc: doc!, subject: c.subject, preview: c.preview, from: c.from!, replyTo: c.replyTo, topic: c.topic, company: brandOf(team), postal: (await mailingOf(ctx, team._id))!.postal, logo: team.branding?.logo ? await ctx.storage.getUrl(team.branding.logo) : null, links, pictures: await urls(ctx, doc) };
    await ctx.db.patch(m._id, { frozen: JSON.stringify(frozen) });
    await ctx.db.patch(c._id, { ...START, turn: c.turn + 1, state: "scheduled", yes: { by: user._id, at: now, people: a.people }, sendAt, due: sendAt + 2 * MINUTE, links: links.map(() => ({ people: 0, clicks: 0 })), problem: undefined, phase: undefined, cursor: undefined });
    await ctx.scheduler.runAt(sendAt, internal.sending.due, { id: c._id });
    await note(ctx, "campaign.approved", { team: team._id, user: user._id });
    return { sendAt };
  },
});
/** Before its time, or within the half minute: it's a draft again and needs a new yes. */
export const unschedule = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id);
    if (c.state !== "scheduled") fail("locked", c.state === "sending" ? "It’s being sent already. You can stop it there." : "This campaign isn’t scheduled.");
    await ctx.db.patch((await mailOf(ctx, c._id))._id, { frozen: undefined });
    await ctx.db.patch(c._id, { state: "draft", yes: undefined, ask: undefined, sendAt: undefined, due: NEVER, turn: c.turn + 1, rev: c.rev + 1 });
    return null;
  },
});
/** Holds it where it is. Anyone may, since nothing goes out because of it. The few emails on their way still arrive. */
export const pause = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => { const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), c = await campaignOf(ctx, team._id, a.id); if (c.state !== "sending") fail("locked", "This campaign isn’t being sent."); await ctx.db.patch(c._id, { state: "paused", turn: c.turn + 1, due: NEVER, waitUntil: undefined, problem: undefined }); return null; },
});
/** `people` is how many are still to go, as it was shown: an admin's yes to the rest. */
export const resume = internalMutation({
  args: { ...write, id: v.string(), people: v.number() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "admin", "crm:write"), c = await campaignOf(ctx, team._id, a.id), stop = blocked(await mailingOf(ctx, team._id)), left = c.counts.to - c.counts.sent - c.counts.failed;
    if (c.state !== "paused") fail("locked", "This campaign isn’t paused.");
    if (stop) fail(isReady() ? "not_ready" : "not_set_up", stop);
    if (c.phase === "send" && tooMany(left, a.people)) fail("changed", `${many(left, "person", "people")} would get it now. Look again first.`);
    await carryOn(ctx, c, c.phase === "send" ? { yes: { by: user._id, at: Date.now(), people: c.counts.to } } : { startedAt: Date.now() });
    await note(ctx, "campaign.resumed", { team: team._id, user: user._id });
    return null;
  },
});
/** For good. Those who haven't got it won't. */
export const stop = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "admin", "crm:write"), c = await campaignOf(ctx, team._id, a.id);
    if (c.state !== "sending" && c.state !== "paused") fail("locked", "This campaign isn’t being sent.");
    await ctx.db.patch(c._id, { state: "stopped", turn: c.turn + 1, due: NEVER, waitUntil: undefined, problem: undefined, finishedAt: Date.now() });
    await note(ctx, "campaign.stopped", { team: team._id, user: user._id });
    return null;
  },
});

// Results

export const results = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id), n = c.counts, m = await mailingOf(ctx, team._id);
    return {
      ...(await shape(ctx, c)), /** While it's sent: how many are done of how many. */ progress: c.state === "sending" || c.state === "paused" ? { phase: c.phase ?? "refresh", done: n.sent + n.failed, total: n.to } : null, problem: c.problem ?? null, /** Today's limit is reached. It goes on then. */ waitUntil: c.waitUntil ?? null,
      hours: c.hours, warnings: { bounced: n.sent >= 20 && n.bounced / n.sent > 0.05, complained: n.complained > 0 && n.complained / Math.max(n.sent, 1) > 0.001, paused: m?.paused ?? null }, yes: c.yes ? { by: await nameOf(ctx, c.yes.by), at: c.yes.at, people: c.yes.people } : null,
    };
  },
});
export const links = internalQuery({ args: { ...who, id: v.string() }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id), f = await frozenOf(ctx, c._id); return (f?.links ?? []).map((url, i) => ({ url, people: c.links[i]?.people ?? 0, clicks: c.links[i]?.clicks ?? 0 })); } });
const chip = v.union(v.literal("all"), v.literal("waiting"), v.literal("delivered"), v.literal("clicked"), v.literal("stopped"), v.literal("bounced"), v.literal("complained"), v.literal("failed"), v.literal("left"));
async function pageOf(ctx: QueryCtx, c: Id<"campaigns">, what: typeof chip.type, cursor: string | null, numItems: number) {
  const q = ctx.db.query("sends"), o = { cursor, numItems };
  const p = await (what === "all" ? q.withIndex("by_state", (x) => x.eq("campaign", c)) : what === "delivered" ? q.withIndex("by_delivered", (x) => x.eq("campaign", c).gt("deliveredAt", 0)) : what === "clicked" ? q.withIndex("by_clicked", (x) => x.eq("campaign", c).gt("clickedAt", 0)) : what === "stopped" ? q.withIndex("by_stopped", (x) => x.eq("campaign", c).gt("stoppedAt", 0)) : q.withIndex("by_state", (x) => x.eq("campaign", c).eq("state", what))).order("desc").paginate(o);
  return { items: p.page.map((s) => ({ person: s.person || null, name: s.name, email: s.email, /** waiting, going, sent, delivered, bounced, complained, failed or left. */ state: s.state, why: s.why ?? null, at: s.at, sentAt: s.sentAt ?? null, deliveredAt: s.deliveredAt ?? null, clickedAt: s.clickedAt ?? null, stoppedAt: s.stoppedAt ?? null })), next: p.isDone ? null : p.continueCursor };
}
/** What happened to each person. */
export const people = internalQuery({ args: { ...who, id: v.string(), what: chip, cursor: v.optional(v.string()), most: v.optional(v.number()) }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id); return await pageOf(ctx, c._id, a.what, a.cursor ?? null, Math.min(Math.max(Math.round(a.most ?? 50) || 50, 1), 200)); } });
export const exportPiece = internalQuery({
  args: { ...who, id: v.string(), cursor: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), c = await campaignOf(ctx, team._id, a.id), p = await pageOf(ctx, c._id, "all", a.cursor ?? null, 1000), t = (x: number | null) => (x ? new Date(x).toISOString() : "");
    return { csv: csv([...(a.cursor ? [] : [["Name", "Email", "State", "Why", "Sent", "Delivered", "Clicked", "Unsubscribed"]]), ...p.items.map((s) => [s.name, s.email, s.state, s.why ?? "", t(s.sentAt), t(s.deliveredAt), t(s.clickedAt), t(s.stoppedAt)])]), next: p.next };
  },
});

const AFTER = 14 * DAY;
export const did = internalQuery({
  args: { id: v.id("campaigns"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.query("sends").withIndex("by_clicked", (q) => q.eq("campaign", a.id).gt("clickedAt", 0)).paginate({ cursor: a.cursor, numItems: 50 }), out = { forms: 0, meetings: 0, deals: [] as string[] };
    for (const s of p.page) if (s.person) {
      const l = await ctx.db.query("happenings").withIndex("by_person", (q) => q.eq("team", s.team).eq("person", s.person).gte("at", s.clickedAt!).lte("at", s.clickedAt! + AFTER)).take(100);
      if (l.some((h) => h.kind === "form.filled")) out.forms++;
      if (l.some((h) => h.kind === "meeting.booked")) out.meetings++;
      out.deals.push(...l.flatMap((h) => (h.kind === "deal.added" && h.deal ? [h.deal] : [])));
    }
    return { ...out, next: p.isDone ? null : p.continueCursor };
  },
});
/** What the people who clicked did in the 14 days after it. Looks at 2,000 of them at most; `exact` says whether that was everyone. */
export const after = internalAction({
  args: { ...who, id: v.string() },
  handler: async (ctx, a): Promise<{ clicked: number; forms: number; meetings: number; deals: number; worth: { currency: string; amount: number }[]; exact: boolean }> => {
    const { crm } = await enter(ctx, a, false), c: { id: Id<"campaigns">; counts: C["counts"] } = await ctx.runQuery(internal.campaigns.results, a), deals = new Set<string>(), worth = new Map<string, number>();
    let forms = 0, meetings = 0, cursor: string | null = null, n = 0;
    do { const p: { forms: number; meetings: number; deals: string[]; next: string | null } = await ctx.runQuery(internal.campaigns.did, { id: c.id, cursor }); forms += p.forms; meetings += p.meetings; for (const d of p.deals) deals.add(d); cursor = p.next; } while (cursor && ++n < 40);
    if (deals.size) for (const d of await crm.get("deal", [...deals].slice(0, 500))) { const m = d.values.amount; if (m && typeof m === "object" && "currency" in m) worth.set(m.currency, (worth.get(m.currency) ?? 0) + m.amount); }
    return { clicked: c.counts.clicked, forms, meetings, deals: deals.size, worth: [...worth].map(([currency, amount]) => ({ currency, amount })), exact: !cursor };
  },
});
