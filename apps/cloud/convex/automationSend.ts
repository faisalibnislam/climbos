// Where automations meet segments and sending, which have their own files. Nothing else here knows how those work.
// One email goes the way a campaign's does: a row first, then the mail service with that row's own key, so a lost answer or a crash never sends it twice.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { docOf, fieldsOf, filesOf, linksOf, PLAIN, type EmailDoc, type Fields } from "./campaign/letter";
import { changer, rowOf } from "./campaign/members";
import { post } from "./campaign/post";
import { addressOf, mailingOf, mayEmail } from "./consent";
import { DAY, HOUR, MINUTE, normEmail, randomToken, sha256 } from "./lib";
import { segmentOf, watch } from "./segments";
import { blocked, brandOf, copyFor, partOf, picturesOf, today, used, wasSent, type Frozen } from "./sending";

/** One email for one person. `key` stays the same when it's tried again, so the same email never goes out twice. */
export type One = { team: Id<"teams">; key: string; person: string; email: string; subject: string; /** An EmailDoc, or undefined when `text` is a plain letter. */ doc?: unknown; text?: string; from?: string; topic?: string; /** The person's fields as text, for the {{fields}}. */ texts: Record<string, string>; by: Id<"users">; automation: Id<"automations">; name: string; run: Id<"automationRuns">; chain: number };
export type Sent = { sent: true } | { skipped: string } | { later: number | undefined; why: string } | { failed: string };
/** Why this team can't send yet, or null when it can. */
export async function cantSend(ctx: QueryCtx | MutationCtx, team: Id<"teams">): Promise<string | null> {
  const m = await mailingOf(ctx, team);
  return blocked(m) ?? (!m!.addresses.length ? "Add a sending address in Settings, Sending first." : !m!.postal ? "Add your postal address in Settings first. The law asks for it at the foot of every email." : null);
}
/** When the next day's limit begins. Spread over ten minutes, so not everything wakes at once. */
const tomorrow = (day: string) => Date.parse(day) + DAY + MINUTE + Math.floor(Math.random() * 10 * MINUTE);
/** Queues one email and answers at once. Called inside a mutation, after `mayEmail` and the limit for each person said yes; both the consent and the day's limit are asked again when it goes. */
export async function sendOne(ctx: MutationCtx, m: One): Promise<Sent> {
  if (await ctx.db.query("sends").withIndex("by_key", (q) => q.eq("key", m.key)).first()) return { sent: true };
  const no = await cantSend(ctx, m.team), box = (await mailingOf(ctx, m.team))!, team = (await ctx.db.get(m.team))!, t = await today(ctx, m.team), run = await ctx.db.get(m.run);
  if (no) return { later: undefined, why: no };
  if (!t.left) return { later: tomorrow(t.day) - Date.now(), why: "Today’s limit for email is reached. It goes out tomorrow." };
  const from = m.from ? box.addresses.find((x) => x.address === m.from) : box.addresses[0], doc = letterOf(m);
  if (!from) return { failed: `${m.from} isn’t one of your sending addresses any more.` };
  const fixed: Frozen = { doc, subject: m.subject, preview: "", from, replyTo: box.replyTo, topic: m.topic, company: brandOf(team), postal: box.postal, logo: team.branding?.logo ? await ctx.storage.getUrl(team.branding.logo) : null, links: linksOf(doc), pictures: await picturesOf(ctx, m.team, filesOf(doc)) };
  const frozen = JSON.stringify(fixed), hash = await sha256(frozen), texts = Object.fromEntries([...fieldsOf(doc, m.subject, "").keys()].map((k) => [k, (m.texts[k.replace(/^person\./, "")] ?? "").slice(0, 5000)]));
  const mail = (await ctx.db.query("oneMails").withIndex("by_hash", (q) => q.eq("team", m.team).eq("hash", hash)).first())?._id ?? (await ctx.db.insert("oneMails", { team: m.team, hash, frozen })), now = Date.now();
  const id = await ctx.db.insert("sends", { team: m.team, key: m.key, person: m.person, email: normEmail(m.email), name: "", token: randomToken(18), state: "waiting", tries: 0, at: now, due: now + 2 * MINUTE, texts: JSON.stringify(texts), one: { automation: m.automation, run: m.run, step: run?.step ?? "", name: m.name, chain: m.chain, mail } });
  await ctx.scheduler.runAfter(0, internal.automationSend.go, { id });
  return { sent: true };
}

const STALE = 10 * MINUTE, /** The mail service forgets a key after 24 hours. */ SURE = 20 * HOUR, /** Later than this it would only puzzle people. */ LATE = 3 * DAY;
const WHY: Record<string, string> = { unknown: "they hadn’t agreed to email any more", stopped: "they unsubscribed before it went out", dead: "their address doesn’t take email any more", topic: "they turned this kind of email off", gone: "the automation was deleted", ended: "they left the automation before it went out", late: "it couldn’t go out for 3 days", unsure: "the mail service never said whether it arrived", refused: "the mail service didn’t take it" };
/** It won't go out. The step it came from says so, and it doesn't count against what one person may get. */
async function over(ctx: MutationCtx, s: Doc<"sends">, state: "left" | "failed", why: string) {
  await ctx.db.patch(s._id, { state, why, at: Date.now(), due: undefined, texts: undefined });
  await (await partOf(ctx, s))!.bump({ [state]: 1 });
  const step = (await ctx.db.query("automationSteps").withIndex("by_run", (q) => q.eq("run", s.one!.run)).take(60)).find((x) => x.uuid === s.key);
  if (step) await ctx.db.patch(step._id, { why: `${state === "left" ? "Not sent" : "Didn’t go out"}: ${WHY[why]}`, sent: undefined });
}
/** Takes it just before it goes. Two runners can't both have it. */
export const take = internalMutation({
  args: { id: v.id("sends") },
  handler: async (ctx, { id }): Promise<{ mail: string; texts: string; email: string; token: string; stop: string } | null> => {
    const s = await ctx.db.get(id), now = Date.now(), team = s && (await ctx.db.get(s.team));
    if (!s?.one || !team || team.deletedAt || !(s.state === "waiting" || (s.state === "going" && s.at < now - STALE))) return null;
    const a = await ctx.db.get(s.one.automation), run = await ctx.db.get(s.one.run), mail = await ctx.db.get(s.one.mail), box = await mailingOf(ctx, s.team), wait = async (due: number) => { await ctx.db.patch(id, { due }); return null; };
    if (!mail) return null;
    const { topic } = JSON.parse(mail.frozen) as Frozen;
    // An earlier try may have arrived, so from then on it's the same email or none.
    const why = !a || a.gone ? "gone" : run?.status === "stopped" && !run.why?.startsWith("They got ") ? "ended" /* not when a later email was one too many */ : await mayEmail(ctx, s.team, s.email, topic);
    if (why) { await over(ctx, s, s.firstAt ? "failed" : "left", s.firstAt ? "unsure" : why); return null; }
    if (s.firstAt ? s.firstAt < now - SURE : s._creationTime < now - LATE) { await over(ctx, s, "failed", s.firstAt ? "unsure" : "late"); return null; }
    if (a!.state !== "on") return await wait(now + 15 * MINUTE);
    if (blocked(box)) return await wait(now + HOUR);
    if (s.state === "waiting") { const t = await today(ctx, s.team); if (!t.left) return await wait(tomorrow(t.day)); await used(ctx, s.team, 1); }
    await ctx.db.patch(id, { state: "going", tries: s.tries + 1, firstAt: s.firstAt ?? now, at: now, due: now + STALE + MINUTE });
    return { mail: mail.frozen, texts: s.texts ?? "{}", email: s.email, token: s.token, stop: `${(await addressOf(ctx, s.team, s.email))!.token}.${s.token}` };
  },
});
/** later: it may have arrived. broken: nobody would get it now, so it never left. */
export const answered = internalMutation({
  args: { id: v.id("sends"), got: v.union(v.literal("sent"), v.literal("failed"), v.literal("later"), v.literal("broken")), provider: v.optional(v.string()), wait: v.number() },
  handler: async (ctx, a) => {
    const s = await ctx.db.get(a.id), part = s && (await partOf(ctx, s));
    if (!s || !part) return null;
    if (a.got === "sent") { await wasSent(ctx, s, part, a.provider); return null; }
    if (s.state !== "going") return null;
    await used(ctx, s.team, -1);
    if (a.got === "failed" || (a.got === "later" && s.tries >= 10)) await over(ctx, s, "failed", a.got === "failed" ? "refused" : "unsure");
    else await ctx.db.patch(s._id, { state: "waiting", at: Date.now(), ...(a.got === "broken" ? { due: Date.now() + HOUR, tries: s.tries - 1, ...(s.tries === 1 ? { firstAt: undefined } : {}) } : { due: Date.now() + Math.max(a.wait, Math.min(2 ** s.tries * 30_000, HOUR)) }) });
    return null;
  },
});
export const go = internalAction({
  args: { id: v.id("sends") },
  handler: async (ctx, { id }): Promise<null> => {
    const x = await ctx.runMutation(internal.automationSend.take, { id });
    if (!x) return null;
    const got = await post({ ...(await copyFor(JSON.parse(x.mail) as Frozen, JSON.parse(x.texts) as Fields, x.token, x.stop)), to: x.email }, `send-${x.token}`);
    return await ctx.runMutation(internal.automationSend.answered, { id, got: got.got, provider: got.got === "sent" ? got.id : undefined, wait: got.got === "later" ? got.wait : 0 });
  },
});
/** What waited for its time, for tomorrow's limit or for a runner that was lost. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => { for (const s of await ctx.db.query("sends").withIndex("by_due", (q) => q.gt("due", 0).lte("due", Date.now())).take(200)) { await ctx.db.patch(s._id, { due: Date.now() + 2 * MINUTE }); await ctx.scheduler.runAfter(0, internal.automationSend.go, { id: s._id }); } return null; },
});

export async function isIn(ctx: QueryCtx | MutationCtx, team: Id<"teams">, segment: string, person: string) { const s = await segmentOf(ctx, team, segment); return Boolean((await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", s._id).eq("person", person)).unique())?.in); }
/** Out of a live segment they stay out, whatever its filter says. */
export async function takeOut(ctx: MutationCtx, team: Id<"teams">, segment: string, person: string) {
  const s = await segmentOf(ctx, team, segment), r = await rowOf(ctx, s._id, person);
  if (!r?.in) return;
  const c = changer(ctx, s);
  await c.place(r, s.kind === "fixed" ? { drop: true } : { hand: "out" }); await c.done();
}
/** A segment says who joins and leaves only while someone listens, and can't be deleted while it's used. */
export async function listen(ctx: MutationCtx, team: Id<"teams">, automation: string, before: string[], now: string[]) {
  for (const s of new Set([...before, ...now])) {
    const id = ctx.db.normalizeId("segments", s), row = id && (await ctx.db.get(id)), on = now.includes(s);
    if (row && row.team === team && !row.deletedAt && row.watchers.includes(automation) !== on) await watch(ctx, team, s, automation, on);
  }
}
/** A plain letter as the email editor's own document. */
export const letterOf = (m: { doc?: unknown; text?: string }): EmailDoc => (m.doc ? docOf(m.doc) : null) ?? { ...PLAIN, blocks: [{ id: "a", type: "text", lines: (m.text ?? "").split(/\r?\n/).map((l) => ({ spans: [{ text: l }] })) }] };
