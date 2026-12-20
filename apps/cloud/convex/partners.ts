// Connections to the owner's other products: Livoform, Meetrao, Influaincer and Involets. Connecting, checking, one door for what they tell us, and the clock that asks them for the rest.
import type { Crm, Field, Item, Value, Values } from "@climbos/crm";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit, member, membership, note } from "./access";
import { checkUrl } from "./hooks";
import { env, fail, HOUR, isEmail, MINUTE, normEmail, randomToken, seal, unseal } from "./lib";
import { PartnerError, PRODUCTS, signedAt, type Json, type Product } from "./partner/http";
import * as influaincer from "./partner/influaincer";
import * as involets from "./partner/involets";
import * as livoform from "./partner/livoform";
import * as meetrao from "./partner/meetrao";
import { partner } from "./tables/shared";

const ALL = Object.keys(PRODUCTS) as Product[];
const who = { token: v.string(), team: v.id("teams") };
const bound = (team: string, product: Product) => `partner:${team}:${product}`;
/** What a hook's secret is sealed with. A form has one of its own. */
export const hookBound = (team: string, product: Product, form = "") => `${bound(team, product)}:hook:${form}`;
export const doorOf = (product: Product, door: string) => `${env("CONVEX_SITE_URL")}/in/${product}/${door}`;

/** Says the other product's own problem to the person. Anything else is a mistake of ours and passes through. */
export async function told<T>(work: Promise<T>): Promise<T> { try { return await work; } catch (e) { if (e instanceof PartnerError) fail(`partner_${e.code}`, e.message); throw e; } }
/** The code and words of a problem meant for a person, or null. */
export function problemOf(e: unknown): { code: string; message: string } | null {
  if (e instanceof PartnerError) return { code: `partner_${e.code}`, message: e.message };
  const d = (e as { data?: unknown } | null)?.data, o = (typeof d === "string" ? JSON.parse(d) : d) as { code?: string; message?: string } | undefined;
  return o?.code && o.message ? { code: o.code, message: o.message } : null;
}

export const linkOf = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, product: Product) => await ctx.db.query("partners").withIndex("by_team", (q) => q.eq("team", team).eq("partner", product)).first();
export const stateOf = async (ctx: QueryCtx | MutationCtx, link: Id<"partners">) => await ctx.db.query("partnerStates").withIndex("by_link", (q) => q.eq("link", link)).first();

type Loaded = { id: Id<"partners">; url: string; sealed: string; door: string; hook?: string; since: number; seenTo: number; page?: string };
export const load = internalQuery({
  args: { team: v.id("teams"), product: partner },
  handler: async (ctx, a): Promise<Loaded | null> => { const l = await linkOf(ctx, a.team, a.product), s = l && (await stateOf(ctx, l._id)); return l && { id: l._id, url: l.url, sealed: l.sealed, door: l.door, hook: l.hook, since: l.createdAt, seenTo: s?.seenTo ?? 0, page: s?.page }; },
});
export type Open = Omit<Loaded, "sealed"> & { key: string };
/** The connection, for work that already knows who is asking. */
export async function open(ctx: ActionCtx, team: Id<"teams">, product: Product): Promise<Open> {
  const l: Loaded | null = await ctx.runQuery(internal.partners.load, { team, product });
  if (!l) fail("not_connected", `Connect ${PRODUCTS[product].name} first. An admin does this in Settings.`);
  const { sealed, ...rest } = l;
  return { ...rest, key: await unseal(sealed, bound(team, product)) };
}
/** Checks who is asking, then opens the connection. */
export async function enter(ctx: ActionCtx, a: { token: string; team: Id<"teams"> | null }, product: Product, how: "read" | "write" | "admin"): Promise<{ team: Id<"teams">; user?: Id<"users">; door: Open }> {
  const w: { team: Id<"teams">; user?: Id<"users"> } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write: how !== "read", ...(how === "admin" ? { admin: true } : {}) });
  return { ...w, door: await open(ctx, w.team, product) };
}
/** For timed work: does nothing when there is no connection, and shows on the connection how it went. */
export async function job(ctx: ActionCtx, team: Id<"teams">, product: Product, work: (door: Open) => Promise<void>) {
  const l: Loaded | null = await ctx.runQuery(internal.partners.load, { team, product });
  if (!l) return;
  let problem: string | undefined;
  try { await work(await open(ctx, team, product)); } catch (e) { const p = problemOf(e); if (!p) throw e; problem = p.message; }
  await ctx.runMutation(internal.partners.mark, { link: l.id, problem });
}
export const mark = internalMutation({
  args: { link: v.id("partners"), problem: v.optional(v.string()) },
  handler: async (ctx, a) => { const l = await ctx.db.get(a.link); if (l && (l.problem !== a.problem || (l.checkedAt ?? 0) < Date.now() - MINUTE)) await ctx.db.patch(l._id, { checkedAt: Date.now(), problem: a.problem }); },
});
export const seen = internalMutation({ args: { link: v.id("partners"), to: v.number() }, handler: async (ctx, a) => { const s = await stateOf(ctx, a.link); if (s && s.seenTo < a.to) await ctx.db.patch(s._id, { seenTo: a.to }); } });

// Connecting

const CHECKS: Record<Product, (d: { url: string; key: string }) => Promise<{ name: string }>> = { livoform: livoform.check, meetrao: meetrao.check, influaincer: influaincer.check, involets: involets.check };
/** On a developer's own machine only, a stand-in on this computer is fine too. */
const addressOf = (url: string) => (process.env.ALLOW_LOCAL_CRM === "yes" && /^http:\/\/127\.0\.0\.1:\d+$/.test(url) ? url : new URL(checkUrl(url)).origin);
/** Where people book: an https page with a name in it. */
function pageUrl(value: string) {
  const u = new URL(checkUrl(value)), path = u.pathname.replace(/\/+$/, "");
  if (!/^(\/[\w.-]{1,80}){0,2}$/.test(path) || u.search || u.hash) fail("invalid", "Type the address of your booking page, such as https://meetrao.com/yourname.");
  return `${u.origin}${path}`;
}
export const connect = internalAction({
  args: { ...who, product: partner, /** The product's own address when left out. */ url: v.optional(v.string()), key: v.string(), /** Meetrao only: where people book. */ page: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ name: string; live: boolean }> => {
    const { user }: { user?: Id<"users"> } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write: true, admin: true });
    const { product } = a, url = addressOf(a.url?.trim() || PRODUCTS[product].url), key = a.key.trim(), page = a.page?.trim() ? pageUrl(a.page) : undefined;
    if (!/^[\x21-\x7e]{10,500}$/.test(key)) fail("invalid", "Paste the API key on its own.");
    const { name } = await told(CHECKS[product]({ url, key }));
    const old: Loaded | null = await ctx.runQuery(internal.partners.load, { team: a.team, product }), door = old?.door ?? randomToken();
    // Webhooks belong to the key that made them, so the old key takes its own away.
    if (old) await quiet(ctx, a.team, product);
    const hook = product === "involets" ? await involets.listen({ url, key }, doorOf(product, door)).catch(() => null) : null;
    const link: Id<"partners"> = await ctx.runMutation(internal.partners.keep, {
      team: a.team, by: user!, product, name, url, sealed: await seal(key, bound(a.team, product)), tail: key.slice(-4), door, page, hook: hook?.hook, secret: hook ? await seal(hook.secret, hookBound(a.team, product)) : undefined,
    });
    if (product === "livoform") await ctx.scheduler.runAfter(0, internal.forms.listenAll, { team: a.team });
    await ctx.runMutation(internal.partners.soon, { link });
    return { name, live: Boolean(hook) };
  },
});
export const keep = internalMutation({
  args: { team: v.id("teams"), by: v.id("users"), product: partner, name: v.string(), url: v.string(), sealed: v.string(), tail: v.string(), door: v.string(), page: v.optional(v.string()), hook: v.optional(v.string()), secret: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const now = Date.now(), old = await linkOf(ctx, a.team, a.product), row = { label: a.name, url: a.url, sealed: a.sealed, tail: a.tail, by: a.by, checkedAt: now, problem: undefined };
    const manual = a.product === "meetrao" || a.product === "influaincer"; // their secret was typed by a person and still holds after a new key
    if (old) await ctx.db.patch(old._id, { ...row, ...(manual && old.url === a.url ? {} : { hook: a.hook, secret: a.secret }) });
    const link = old?._id ?? (await ctx.db.insert("partners", { team: a.team, partner: a.product, ...row, door: a.door, hook: a.hook, secret: a.secret, createdAt: now })), s = await stateOf(ctx, link);
    if (s) await ctx.db.patch(s._id, { name: a.name, next: now, seenTo: 0, ...(a.page ? { page: a.page } : {}) });
    else await ctx.db.insert("partnerStates", { team: a.team, link, partner: a.product, name: a.name, page: a.page, next: now, seenTo: 0 });
    await note(ctx, `Connected ${PRODUCTS[a.product].name}`, { team: a.team, user: a.by });
    return link;
  },
});
/** Takes our webhooks away at the product, as far as it answers. False when one may be left. */
async function quiet(ctx: ActionCtx, team: Id<"teams">, product: Product): Promise<boolean> {
  const d = await open(ctx, team, product), hooks: string[] = product === "livoform" ? await ctx.runMutation(internal.forms.unhook, { team }) : product === "involets" && d.hook ? [d.hook] : [];
  const done = await Promise.all(hooks.map((h) => (product === "livoform" ? livoform.hush(d, h) : involets.hush(d, h)).then(() => true, () => false)));
  return done.every(Boolean);
}
/** Answers, meetings and invoices stay, and so do the chosen forms, for when it is connected again. `clean` is false when a webhook may be left in the other product. */
export const disconnect = internalAction({
  args: { ...who, product: partner },
  handler: async (ctx, a): Promise<{ clean: boolean }> => {
    const { user }: { user?: Id<"users"> } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write: true, admin: true });
    const l: Loaded | null = await ctx.runQuery(internal.partners.load, { team: a.team, product: a.product });
    if (!l) return { clean: true };
    const clean = await quiet(ctx, a.team, a.product).catch(() => false), manual: boolean = await ctx.runMutation(internal.partners.drop, { team: a.team, by: user!, product: a.product });
    return { clean: clean && !manual };
  },
});
export const drop = internalMutation({
  args: { team: v.id("teams"), by: v.id("users"), product: partner },
  handler: async (ctx, a) => {
    const l = await linkOf(ctx, a.team, a.product), s = l && (await stateOf(ctx, l._id));
    if (s) await ctx.db.delete(s._id);
    if (l) await ctx.db.delete(l._id);
    if (a.product === "influaincer") await ctx.scheduler.runAfter(0, internal.social.clear, { team: a.team });
    await note(ctx, `Disconnected ${PRODUCTS[a.product].name}`, { team: a.team, user: a.by });
    return Boolean(l?.secret && (a.product === "meetrao" || a.product === "influaincer"));
  },
});
export const check = internalAction({
  args: { ...who, product: partner },
  handler: async (ctx, a): Promise<{ ok: boolean; message: string }> => {
    const { door } = await enter(ctx, a, a.product, "admin"), problem = await CHECKS[a.product](door).then(() => undefined, (e) => { const p = problemOf(e); if (!p) throw e; return p.message; });
    await ctx.runMutation(internal.partners.mark, { link: door.id, problem });
    if (!problem) { if (a.product === "livoform") await ctx.scheduler.runAfter(0, internal.forms.listenAll, { team: a.team }); await ctx.runMutation(internal.partners.soon, { link: door.id }); }
    return { ok: !problem, message: problem ?? `${PRODUCTS[a.product].name} answers and the key works.` };
  },
});
/** Meetrao and Influaincer don't let a program add a webhook, so an admin adds our address there and pastes the secret they show. */
export const listen = internalMutation({
  args: { ...who, product: v.union(v.literal("meetrao"), v.literal("influaincer")), secret: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), l = await linkOf(ctx, team._id, a.product), secret = a.secret?.trim() ?? null;
    if (!l) fail("not_connected", `Connect ${PRODUCTS[a.product].name} first.`);
    if (secret !== null && !/^whsec_[\x21-\x7e]{16,200}$/.test(secret)) fail("invalid", "Paste the signing secret on its own. It starts with whsec_.");
    await ctx.db.patch(l._id, { secret: secret === null ? undefined : await seal(secret, hookBound(team._id, a.product)) });
    await note(ctx, `${secret === null ? "Removed" : "Added"} the ${PRODUCTS[a.product].name} webhook secret`, { team: team._id, user: user._id });
  },
});
export const setPage = internalMutation({
  args: { ...who, page: v.string() },
  handler: async (ctx, a) => {
    const { team } = await member(ctx, a.token, a.team, "admin"), l = await linkOf(ctx, team._id, "meetrao"), s = l && (await stateOf(ctx, l._id));
    if (!s) fail("not_connected", "Connect Meetrao first.");
    await ctx.db.patch(s._id, { page: a.page.trim() ? pageUrl(a.page) : undefined });
  },
});

/** All four, connected or not. Only admins see where webhooks go. */
export const status = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, a) => {
    const { team, user, program } = await caller(ctx, a.token, a.team, "crm:read"), m = user && !program ? await membership(ctx, user._id, team._id) : null, admin = Boolean(m && m.role !== "member");
    return await Promise.all(ALL.map(async (product) => {
      const l = await linkOf(ctx, team._id, product), s = l && (await stateOf(ctx, l._id)), forms = product === "livoform" && l ? (await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST_FORMS)).filter((f) => f.on) : [];
      return {
        product, name: PRODUCTS[product].name, what: PRODUCTS[product].what, usual: PRODUCTS[product].url,
        link: l && {
          account: s?.name ?? l.label, url: l.url, tail: l.tail, since: l.createdAt, checkedAt: l.checkedAt ?? null, problem: l.problem ?? null, page: s?.page ?? null, heardAt: s?.heardAt ?? null,
          /** News arrives within seconds. Otherwise we ask every few minutes. */ live: product === "livoform" ? forms.length > 0 && forms.every((f) => f.hook) : Boolean(l.secret),
          /** To add by hand in Meetrao or Influaincer. */ door: admin && (product === "meetrao" || product === "influaincer") ? doorOf(product, l.door) : null,
        },
      };
    }));
  },
});
export const MOST_FORMS = 50;

// Asking for news

const SYNC = { livoform: internal.forms.sync, meetrao: internal.meetings.sync, influaincer: internal.social.sync, involets: internal.invoices.sync };
/** Meetrao sends each message once and Influaincer gives up after two hours, so we always ask as well. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const s of await ctx.db.query("partnerStates").withIndex("by_next", (q) => q.lte("next", now)).take(100)) {
      const l = await ctx.db.get(s.link);
      if (!l) { await ctx.db.delete(s._id); continue; }
      const live = l.secret && s.heardAt && s.heardAt > now - 7 * 24 * HOUR;
      await ctx.db.patch(s._id, { next: now + (s.partner === "influaincer" || (live && s.partner === "meetrao") ? 15 * MINUTE : live ? HOUR : 5 * MINUTE) - 10_000 });
      await ctx.scheduler.runAfter(0, SYNC[s.partner], { team: s.team });
    }
    // Answers and bookings that waited for the CRM, or whose work was cut off.
    const teams = async (table: "answers" | "meetings") => new Set((await ctx.db.query(table).withIndex("by_next", (q) => q.gt("next", 0).lte("next", now)).take(50)).map((r) => r.team));
    for (const team of await teams("answers")) await ctx.scheduler.runAfter(0, internal.forms.settle, { team });
    for (const team of await teams("meetings")) await ctx.scheduler.runAfter(0, internal.meetings.settle, { team });
  },
});
/** Asks now rather than at the next turn. Many at once ask one time. */
export async function hurry(ctx: MutationCtx, link: Id<"partners">) {
  const s = await stateOf(ctx, link), now = Date.now();
  if (!s || (s.soonAt ?? 0) > now) return;
  await ctx.db.patch(s._id, { soonAt: now + 3000 });
  await ctx.scheduler.runAfter(3000, SYNC[s.partner], { team: s.team });
}
export const soon = internalMutation({ args: { link: v.id("partners") }, handler: async (ctx, a) => { await hurry(ctx, a.link); } });
/** The Refresh button. */
export const refresh = internalMutation({
  args: { ...who, product: partner },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), l = await linkOf(ctx, team._id, a.product);
    if (!l) fail("not_connected", `Connect ${PRODUCTS[a.product].name} first. An admin does this in Settings.`);
    await limit(ctx, `partner:${team._id}:${a.product}`, 20, 10 * MINUTE, "climbOS just asked. Wait a few minutes, then try again.");
    await hurry(ctx, l._id);
  },
});

// The door

export const byDoor = internalQuery({
  args: { door: v.string(), product: partner, form: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const l = await ctx.db.query("partners").withIndex("by_door", (q) => q.eq("door", a.door)).unique();
    if (!l || l.partner !== a.product) return null;
    const f = a.form ? await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", l.team).eq("form", a.form!)).unique() : null;
    return { link: l._id, team: l.team, sealed: (a.product === "livoform" ? f?.secret : l.secret) ?? null };
  },
});
export const heardNow = internalMutation({ args: { link: v.id("partners") }, handler: async (ctx, a) => { const s = await stateOf(ctx, a.link); if (s && (s.heardAt ?? 0) < Date.now() - MINUTE) await ctx.db.patch(s._id, { heardAt: Date.now() }); } });
const MOST_BODY = 2_000_000, said = (n: number) => new Response("{}", { status: n, headers: { "content-type": "application/json" } });
/** /in/<product>/<door>. Wrong addresses and wrong signatures hear the same. */
export const door = (product: Product) => httpAction(async (ctx, request) => {
  if (Number(request.headers.get("content-length") ?? 0) > MOST_BODY) return said(413);
  const raw = await request.text(), id = new URL(request.url).pathname.split("/")[3] ?? "";
  if (raw.length > MOST_BODY) return said(413);
  let body: Json;
  try { const x = JSON.parse(raw) as unknown; if (!x || typeof x !== "object" || Array.isArray(x)) return said(400); body = x as Json; } catch { return said(400); }
  // A form has its own secret, so the message says which form it is about before we believe it. A wrong one fails the signature.
  const form = product === "livoform" ? String((body.form as Json | undefined)?.id ?? "").slice(0, 64) : undefined;
  const l = /^[\w-]{20,100}$/.test(id) ? await ctx.runQuery(internal.partners.byDoor, { door: id, product, form }) : null;
  const at = l?.sealed ? await signedAt(await unseal(l.sealed, hookBound(l.team, product, form)), request.headers.get(`${PRODUCTS[product].name}-Signature`) ?? "", raw) : null;
  if (!l || at === null) return said(401);
  await ctx.runMutation(internal.partners.heardNow, { link: l.link });
  if (product === "livoform") {
    const h = livoform.heard(body);
    if (h && h.what !== "test") await ctx.runMutation(internal.forms.heard, { team: l.team, form: h.form, what: h.what, answer: h.what === "gone" ? undefined : h.answer, id: h.what === "gone" ? h.id : h.answer.id });
  } else if (product === "meetrao") {
    const b = meetrao.heard(body);
    if (b) await ctx.runMutation(internal.meetings.keep, { team: l.team, list: [b], asOf: at, changed: body.event === "booking.changed" });
  } else if (product === "involets") {
    const i = involets.heard(body);
    if (i) await ctx.runMutation(internal.invoices.keep, { team: l.team, list: [i], asOf: at });
  } else await ctx.runMutation(internal.partners.soon, { link: l.link });
  return said(200);
});

// Who a form answer or a booking is from

const none = (x: Value | undefined) => x === null || x === undefined || x === "" || (Array.isArray(x) && !x.length) || (typeof x === "object" && !Array.isArray(x) && "street" in x && !Object.values(x).some(Boolean));
export const nameParts = (name: string): Values => { const [first, ...rest] = name.trim().split(/\s+/); return first ? { firstName: first.slice(0, 100), ...(rest.length ? { lastName: rest.join(" ").slice(0, 100) } : {}) } : {}; };
/** Finds the person by email or makes them, then fills in what is empty. Never writes over anything. Safe to do again. `company` is a name someone typed. */
export async function personFor(crm: Crm, fields: Field[], a: { email: string; name: string; values: Values; company?: string }): Promise<{ id: string; company?: string; filled: string[]; skipped: string[] }> {
  const email = normEmail(a.email), find = async () => (await crm.find("person", [email]))[0];
  if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
  const first: Item = (await find()) ?? (await crm.create("person", [{ values: { emails: [email], ...nameParts(a.name) } }]).then((l) => l[0]!, async (e) => {
    if (problemOf(e)?.code !== "crm_duplicate") throw e;
    return (await find()) ?? fail("crm_duplicate", "This person is in the CRM’s bin. Restore them, then try again."); // or someone made them a moment ago
  }));
  const has = first.values, want: Values = {}, skipped: string[] = [], label = (k: string) => fields.find((f) => f.key === k)?.label ?? k;
  // A name goes in as a whole, so "Ann" never gets someone else's last name.
  const given = { ...(none(has.firstName) && none(has.lastName) ? nameParts(a.name) : {}), ...a.values };
  for (const [k, x] of Object.entries(given)) if (none(has[k]) && !none(x)) want[k] = x;
  if (a.company && none(has.company)) {
    const name = a.company.slice(0, 200), known = (await crm.list("company", { filter: { match: "all", rules: [{ field: "name", op: "is", value: name }] }, limit: 1 })).items[0] ?? (await crm.create("company", [{ values: { name } }]))[0]!;
    want.company = known.id;
  }
  if (Object.keys(want).length) {
    await crm.change("person", [{ id: first.id, values: want }]).catch(async (e) => {
      if (!["crm_invalid", "crm_refused"].includes(problemOf(e)?.code ?? "")) throw e;
      // One value it can't take shouldn't cost the others.
      for (const [k, x] of Object.entries(want)) await crm.change("person", [{ id: first.id, values: { [k]: x } }]).catch((e2) => { if (!["crm_invalid", "crm_refused"].includes(problemOf(e2)?.code ?? "")) throw e2; delete want[k]; skipped.push(label(k)); });
    });
  }
  const company = has.company && typeof has.company === "object" && "id" in has.company ? has.company.id : typeof want.company === "string" ? want.company : undefined;
  return { id: first.id, company, filled: Object.keys(want).map(label), skipped };
}
/** Waits longer each time, up to six hours, and never gives up. */
export const later = (tries: number) => Date.now() + Math.min(MINUTE * 2 ** Math.min(tries, 9), 6 * HOUR);

/** When a person was merged into another one (`to`) or erased (null). Does the next piece and goes on by itself. */
export const person = internalMutation({
  args: { team: v.id("teams"), from: v.string(), to: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    if (a.from === a.to) return;
    await ctx.scheduler.runAfter(0, internal.traffic.person, a);
    const of = [
      ...(await ctx.db.query("answers").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(20)),
      ...(await ctx.db.query("meetings").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(100)),
    ], bills = await ctx.db.query("invoices").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(100);
    for (const r of of) if (a.to) await ctx.db.patch(r._id, { person: a.to }); else if ("answer" in r) await ctx.db.patch(r._id, EMPTY); else await ctx.db.delete(r._id);
    // An invoice is kept for the books, without the link to the person.
    for (const r of bills) await ctx.db.patch(r._id, { person: a.to ?? undefined });
    if (of.length || bills.length) await ctx.scheduler.runAfter(0, internal.partners.person, a);
  },
});
/** An answer without its text. The row stays, so it isn't fetched again. */
export const EMPTY = { state: "gone" as const, body: "", name: "", email: "", person: undefined, filled: [], skipped: [], next: undefined, problem: undefined };
export type Link = Doc<"partners">;
export type ProductName = Infer<typeof partner>;
