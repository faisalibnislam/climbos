// Visits to the team's own websites. The script (apps/web/src/server/visits.ts) tells the web server, which passes on what it may and nothing more: no address, no browser name, no text anyone typed.
// Hits are added up into days a moment later, so many visitors at once never wait for each other. What says who someone is comes only from us or from the team's own server, never from the page.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, member, note } from "./access";
import { openCrm } from "./crmLink";
import { happen } from "./happenings";
import { checkUrl } from "./hooks";
import { DAY, fail, HOUR, isEmail, MINUTE, normEmail, randomToken, sha256, text } from "./lib";
import { device, part, words } from "./tables/traffic";

type Ctx = QueryCtx | MutationCtx;
type Part = typeof part.type;
type Source = Doc<"trafficHits">["source"];
const reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, admin = { token: v.string(), team: v.id("teams") };
const MOST_SITES = 20, QUIET = 30 * MINUTE, KEPT = 90 * DAY, /** Someone who didn't come back is forgotten. */ FORGOTTEN = 395 * DAY;
/** Below this a share or a change says little, and the screen marks it. */
export const SMALL = 30;

// Days, in the team's own time zone

const clocks = new Map<string, Intl.DateTimeFormat>();
const clock = (zone: string) => clocks.get(zone) ?? (clocks.set(zone, new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })), clocks.get(zone)!);
const partsOf = (at: number, zone: string) => Object.fromEntries(clock(zone).formatToParts(at).map((p) => [p.type, p.value])) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", string>;
export const dayOf = (at: number, zone: string) => { const p = partsOf(at, zone); return `${p.year}-${p.month}-${p.day}`; };
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The moment a day begins there. */
export function startOf(day: string, zone: string) {
  const want = Date.parse(`${day}T00:00:00Z`), ahead = (at: number) => { const p = partsOf(at, zone); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - Math.floor(at / 1000) * 1000; };
  const first = want - ahead(want);
  return want - ahead(first);
}
export const isZone = (zone: string) => { if (!/^[\w+\-/]{1,60}$/.test(zone)) return false; try { clock(zone); return true; } catch { return false; } };
export const stateOf = async (ctx: Ctx, team: Id<"teams">) => await ctx.db.query("reportStates").withIndex("by_team", (q) => q.eq("team", team)).unique();
/** Days of visits stay as they were counted. Everything else is counted again in the new zone. */
export async function useZone(ctx: MutationCtx, team: Id<"teams">, zone: string) {
  if (!isZone(zone)) fail("invalid", "Choose a time zone, such as Europe/Berlin.");
  const s = await stateOf(ctx, team), now = Date.now();
  if (!s) { await ctx.db.insert("reportStates", { team, zone, chosen: true, since: now, round: 1 }); return; }
  if (s.zone === zone) { if (!s.chosen) await ctx.db.patch(s._id, { chosen: true }); return; }
  await ctx.db.patch(s._id, { zone, chosen: true, since: now, round: s.round + 1, again: true });
  await ctx.scheduler.runAfter(0, internal.reports.again, { team, round: s.round + 1, upTo: (await ctx.db.query("reportCursor").first())?.at ?? 0, cursor: null });
}

export const dates = { /** Such as 2026-12-01, in the team's time zone. Without dates: the last 30 days, with today. */ from: v.optional(v.string()), to: v.optional(v.string()) };
export type Period = { from: string; to: string; days: number; before: { from: string; to: string }; zone: string; zoneChosen: boolean; /** Today is in it and isn't over. */ unfinished: boolean };
export function periodOf(state: Doc<"reportStates"> | null, a: { from?: string; to?: string }): Period {
  const zone = state?.zone ?? "UTC", today = dayOf(Date.now(), zone), real = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && addDays(d, 0) === d;
  if ([a.from, a.to].some((d) => d !== undefined && !real(d))) fail("invalid", "Use dates such as 2026-12-31.");
  const to = a.to === undefined || a.to > today ? today : a.to, from = a.from ?? addDays(to, -29), days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  if (days < 1) fail("invalid", a.from && a.from > today ? "Those dates are still to come." : "The first date has to come before the last.");
  if (days > 400) fail("invalid", "Choose 400 days or fewer.");
  return { from, to, days, before: { from: addDays(from, -days), to: addDays(from, -1) }, zone, zoneChosen: state?.chosen ?? false, unfinished: to === today };
}

// The websites

/** A website's name, without www. */
export const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
const sitesOf = async (ctx: Ctx, team: Id<"teams">) => await ctx.db.query("trafficSites").withIndex("by_team", (q) => q.eq("team", team)).take(MOST_SITES);
async function siteIn(ctx: Ctx, team: Id<"teams">, id: string) {
  const key = ctx.db.normalizeId("trafficSites", id), s = key && (await ctx.db.get(key));
  if (!s || s.team !== team) fail("not_found", "That website isn’t here any more.");
  return s;
}
const ASKS = { question: "We count visits to make this site better. Is that OK?", yes: "Yes, that’s fine", no: "No thanks" };
const shown = (s: Doc<"trafficSites">) => ({
  id: s._id as string, host: s.host, ask: s.ask, own: s.own, words: s.words, at: s.at, seen: s.seen ?? null, looked: s.looked ?? null,
  /** It did send visits, and hasn't for three days. */ quiet: s.seen !== undefined && s.seen < Date.now() - 3 * DAY,
  script: `<script async src="${(process.env.SITE_URL ?? "").replace(/\/$/, "")}/v/${s.key}.js"></script>`,
});

export const sites = internalQuery({ args: reader, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), s = await stateOf(ctx, team._id); return { sites: (await sitesOf(ctx, team._id)).map(shown), zone: s?.zone ?? "UTC", zoneChosen: s?.chosen ?? false }; } });
/** Adding one that is there already answers the same one. `zone` is the person's own, used when nobody chose one yet. */
export const addSite = internalMutation({
  args: { ...admin, url: v.string(), zone: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), host = bareHost(new URL(checkUrl(/^https?:\/\//i.test(a.url.trim()) ? a.url.trim().replace(/^http:/i, "https:") : `https://${a.url.trim()}`)).hostname);
    const old = await ctx.db.query("trafficSites").withIndex("by_host", (q) => q.eq("team", team._id).eq("host", host)).unique();
    if (old) return shown(old);
    if ((await sitesOf(ctx, team._id)).length >= MOST_SITES) fail("invalid", `A team can count visits on ${MOST_SITES} websites.`);
    if (a.zone && isZone(a.zone) && !(await stateOf(ctx, team._id))?.chosen) await useZone(ctx, team._id, a.zone);
    const id = await ctx.db.insert("trafficSites", { team: team._id, host, key: randomToken(12), ask: true, own: false, words: ASKS, by: user._id, at: Date.now() });
    await note(ctx, `Began to count visits on ${host}`, { team: team._id, user: user._id });
    return shown((await ctx.db.get(id))!);
  },
});
export const setSite = internalMutation({
  args: { ...admin, site: v.string(), /** Counts only visitors who agreed. */ ask: v.optional(v.boolean()), /** Their own banner asks, ours stays away. */ own: v.optional(v.boolean()), words: v.optional(words) },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), s = await siteIn(ctx, team._id, a.site), w = a.words;
    await ctx.db.patch(s._id, { ask: a.ask ?? s.ask, own: a.own ?? s.own, ...(w ? { words: { question: text(w.question, "The question", 300), yes: text(w.yes, "The first button", 40), no: text(w.no, "The second button", 40), ...(w.link?.trim() ? { link: checkUrl(w.link) } : {}) } } : {}) });
    if (a.ask !== undefined && a.ask !== s.ask) await note(ctx, `${a.ask ? "Asks" : "Stopped asking"} visitors of ${s.host} before counting`, { team: team._id, user: user._id });
    return shown((await ctx.db.get(s._id))!);
  },
});
/** Takes the website away with everything that was counted on it. */
export const removeSite = internalMutation({
  args: { ...admin, site: v.string() },
  handler: async (ctx, a) => {
    const { team, user } = await member(ctx, a.token, a.team, "admin"), s = await siteIn(ctx, team._id, a.site);
    await ctx.db.delete(s._id);
    await note(ctx, `Stopped counting visits on ${s.host} and erased them`, { team: team._id, user: user._id });
    await ctx.scheduler.runAfter(0, internal.traffic.eraseSite, { site: s._id });
  },
});
export const eraseSite = internalMutation({
  args: { site: v.id("trafficSites") },
  handler: async (ctx, { site }) => {
    const l = [
      ...(await ctx.db.query("trafficHits").withIndex("by_hit", (q) => q.eq("site", site)).take(400)), ...(await ctx.db.query("trafficSessions").withIndex("by_site", (q) => q.eq("site", site)).take(400)),
      ...(await ctx.db.query("trafficVisitors").withIndex("by_hash", (q) => q.eq("site", site)).take(400)), ...(await ctx.db.query("trafficDays").withIndex("by_part", (q) => q.eq("site", site)).take(400)),
    ];
    for (const r of l) await ctx.db.delete(r._id);
    if (l.length) await ctx.scheduler.runAfter(0, internal.traffic.eraseSite, { site });
  },
});

/** What the script needs to know. Anyone may read it: it's in the page. */
export const script = internalQuery({ args: { key: v.string() }, handler: async (ctx, { key }) => { const s = await byKey(ctx, key); return s && { key: s.key, host: s.host, ask: s.ask, words: s.own ? null : s.words }; } });
async function byKey(ctx: Ctx, key: string) {
  const s = /^[\w-]{10,40}$/.test(key) ? await ctx.db.query("trafficSites").withIndex("by_key", (q) => q.eq("key", key)).unique() : null;
  return s && !(await ctx.db.get(s.team))?.deletedAt ? s : null;
}

export const looking = internalMutation({ args: { ...admin, site: v.string() }, handler: async (ctx, a) => { const { team } = await member(ctx, a.token, a.team), s = await siteIn(ctx, team._id, a.site); await limit(ctx, `look:${team._id}`, 30, HOUR); return { id: s._id, host: s.host, key: s.key, seen: s.seen ?? null }; } });
export const looked = internalMutation({ args: { site: v.id("trafficSites"), found: v.boolean() }, handler: async (ctx, a) => { if (await ctx.db.get(a.site)) await ctx.db.patch(a.site, { looked: { at: Date.now(), found: a.found } }); } });
/** Looks for the script in the website's home page. One put there by a tag manager isn't in the page's text, so a visit in the last day counts too. */
export const check = internalAction({
  args: { ...admin, site: v.string() },
  handler: async (ctx, a): Promise<{ found: boolean; message: string }> => {
    const s: { id: Id<"trafficSites">; host: string; key: string; seen: number | null } = await ctx.runMutation(internal.traffic.looking, a);
    let page: string | null = null;
    for (const name of [s.host, `www.${s.host}`]) for (let hop = 0, url = `https://${name}/`; hop < 4 && page === null; hop++) {
      const r = await fetch(url, { redirect: "manual", headers: { accept: "text/html", "user-agent": "climbOS/1 (looks for the visits script)" }, signal: AbortSignal.timeout(15_000) }).catch(() => null), to = r && r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
      if (!to) { page = r?.ok ? await start(r, 1_500_000) : null; break; }
      // Only further into the same website: a page can't send us anywhere else.
      try { const next = new URL(to, url); if (bareHost(next.hostname) !== s.host) break; url = checkUrl(next.toString()); } catch { break; }
    }
    const live = s.seen !== null && s.seen > Date.now() - DAY, found = Boolean(page?.includes(`/v/${s.key}.js`)) || live;
    await ctx.runMutation(internal.traffic.looked, { site: s.id, found });
    return { found, message: found ? "Found it. Visits show here within a few minutes." : page === null ? `${s.host} didn’t answer. Check that the website is online, then try again.` : "Not found yet. It can take a few minutes after you publish." };
  },
});
/** The start of an answer, so a page without an end can't fill the memory. */
async function start(r: Response, most: number) {
  const from = r.body?.getReader(), read = new TextDecoder();
  let out = "";
  while (from && out.length < most) { const { done, value } = await from.read(); if (done) break; out += read.decode(value, { stream: true }); }
  await from?.cancel().catch(() => null);
  return out;
}

// The door

/** A page's path without anything after it. What looks like an address, a code or a number of a person is left out: it would say who someone is, and give every visitor a page of their own. */
export function pageOf(path: string) {
  const bare = (/^[^?#]*/.exec(path.startsWith("/") ? path : `/${path}`)![0]).replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  return bare.split("/").map((x) => { let y = x; try { y = decodeURIComponent(x); } catch { /* as it is */ } return /@/.test(y) ? ":email" : /^[\w-]{20,}$/.test(y) && /\d/.test(y) && !/^([a-z]+|\d{1,4})(-([a-z]+|\d{1,4}))+$/i.test(y) || /^\d{6,}$/.test(y) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(y) ? ":id" : y.replace(/[\u0000-\u001f]/g, ""); }).join("/").slice(0, 200) || "/";
}
/** A name from the page: one line, and never something that looks like a person's address. */
const named = (x: string | undefined, most = 80) => { const t = (x ?? "").replace(/[\u0000-\u001f\s]+/g, " ").trim().slice(0, most); return !t || t.includes("@") ? undefined : t; };
const KINDS: [Source, RegExp][] = [
  ["ai", /(^|\.)(chatgpt\.com|openai\.com|claude\.ai|perplexity\.ai|gemini\.google\.com|copilot\.microsoft\.com)$/], ["email", /(^|\.)(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com|mail\.proton\.me)$/],
  ["search", /(^|\.)(google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com|search\.yahoo\.com|yahoo\.com|ecosia\.org|baidu\.com|yandex\.[a-z.]{2,6}|startpage\.com|qwant\.com|search\.brave\.com|kagi\.com)$/],
  ["social", /(^|\.)(facebook\.com|instagram\.com|linkedin\.com|lnkd\.in|t\.co|twitter\.com|x\.com|youtube\.com|reddit\.com|pinterest\.[a-z.]{2,6}|tiktok\.com|threads\.(net|com)|whatsapp\.com|wa\.me|t\.me|bsky\.app|mastodon\.social)$/],
];
const WORDS: [Source, RegExp][] = [["ads", /^(cpc|ppc|cpm|ads?|paid.*|display|banner|retargeting)$/], ["email", /^(e-?mail|newsletter|mail)$/], ["social", /^(social.*|facebook|instagram|linkedin|twitter|x|youtube|reddit|tiktok)$/], ["search", /^(organic|search|google|bing)$/]];
/** A campaign's own tags say more than the website before. */
export function sourceOf(host: string, from: string | undefined, utm: { source?: string; medium?: string } | undefined, ours: boolean): { source: Source; from?: string } {
  const medium = named(utm?.medium)?.toLowerCase(), tag = named(utm?.source)?.toLowerCase(), clean = from && /^[a-z0-9.-]{3,120}$/i.test(from) ? bareHost(from) : undefined, ref = clean && clean !== host ? clean : undefined, by = (l: [Source, RegExp][], x?: string) => x && l.find(([, r]) => r.test(x))?.[0];
  const source = ours ? "email" : (by(WORDS, medium) ?? by(WORDS, tag) ?? by(KINDS, tag) ?? by(KINDS, ref) ?? (tag || ref ? "site" : "direct")) || "direct";
  return { source, ...(tag || ref ? { from: tag ?? ref } : {}) };
}

const hit = v.object({
  id: v.string(), kind: v.union(v.literal("view"), v.literal("time"), v.literal("click"), v.literal("form"), v.literal("bye")), page: v.string(), name: v.optional(v.string()), seconds: v.optional(v.number()),
  /** The website they came from, by name only. */ from: v.optional(v.string()), utm: v.optional(v.object({ source: v.optional(v.string()), medium: v.optional(v.string()), campaign: v.optional(v.string()) })),
});
/** What the script sends, after the web server looked at who sends it. `visitor` is there only when someone agreed. */
export const heard = internalMutation({
  args: { key: v.string(), /** The website it came from, by the browser's word. */ host: v.string(), visitor: v.optional(v.string()), ticket: v.optional(v.string()), device, country: v.optional(v.string()), hits: v.array(hit) },
  returns: v.union(v.literal("ok"), v.literal("quiet")),
  handler: async (ctx, a) => {
    const site = await byKey(ctx, a.key), now = Date.now();
    if (!site || bareHost(a.host) !== site.host) fail("not_found", "This website isn’t counted here.");
    if (a.hits.length > 20 || (a.visitor !== undefined && !/^[\w-]{20,64}$/.test(a.visitor)) || a.hits.some((h) => !/^[\w-]{10,64}$/.test(h.id))) fail("invalid", "That can’t be read.");
    if (!a.visitor && site.ask) return "quiet" as const;
    await limit(ctx, `visits:${site._id}`, 1200, MINUTE);
    await limit(ctx, `visitsDay:${site._id}`, 200_000, DAY);
    const team = site.team, zone = (await stateOf(ctx, team))?.zone ?? "UTC", today = dayOf(now, zone), country = a.country && /^[A-Z]{2}$/.test(a.country) ? a.country : undefined;
    let visitor = a.visitor ? await known(ctx, site, a.visitor) : null;
    if (a.hits.some((h) => h.kind === "bye")) { if (visitor) await forgetVisitor(ctx, visitor); return "ok" as const; }
    const ticket = a.visitor && a.ticket ? await redeem(ctx, team, a.ticket) : null;
    if (a.visitor && !visitor) visitor = (await ctx.db.get(await ctx.db.insert("trafficVisitors", { team, site: site._id, hash: await sha256(a.visitor), first: now, last: now, day: "" })))!;
    if (visitor && ticket) visitor = await tie(ctx, visitor, ticket, "email");
    let session = visitor && (await ctx.db.query("trafficSessions").withIndex("by_visitor", (q) => q.eq("visitor", visitor!._id)).order("desc").first());
    if (session && (!session.open || session.lastAt < now - QUIET || session.startedAt < now - 12 * HOUR)) { await over(ctx, session); session = null; }
    let fresh = Boolean(visitor && visitor.day !== today), some = false;
    for (const h of a.hits) {
      if (h.kind === "bye" || (await ctx.db.query("trafficHits").withIndex("by_hit", (q) => q.eq("site", site._id).eq("hit", h.id)).first())) continue;
      const name = h.kind === "click" || h.kind === "form" ? named(h.name) : undefined, page = pageOf(h.page), seconds = h.kind === "time" ? Math.round(Math.min(Math.max(h.seconds ?? 0, 0), 1800)) : undefined;
      if (((h.kind === "click" || h.kind === "form") && !name) || (h.kind === "time" && !seconds)) continue;
      const view = h.kind === "view", came = sourceOf(site.host, h.from, h.utm, Boolean(ticket)), campaign = named(h.utm?.campaign), inside = h.from !== undefined && bareHost(h.from) === site.host;
      // Someone who agreed has a visit of their own. For anyone else, it begins where they came in from somewhere else.
      const first = view && (visitor ? !session : !inside);
      if (visitor && !session) {
        if (h.kind === "time") continue; // the end of a visit that is over already
        session = (await ctx.db.get(await ctx.db.insert("trafficSessions", { team, site: site._id, visitor: visitor._id, person: visitor.person, company: visitor.company, email: visitor.email, startedAt: now, lastAt: now, open: true, pages: [], views: 0, seconds: 0, did: [], ...came, campaign, device: a.device, country })))!;
      }
      const from = session ?? { ...came, campaign };
      await ctx.db.insert("trafficHits", { team, site: site._id, hit: h.id, kind: h.kind, page, name, seconds, at: now, day: today, first, fresh: view && fresh, source: from.source, from: from.from, campaign: from.campaign, device: a.device, country, added: false });
      some = true;
      if (view) fresh = false;
      if (session) {
        session = { ...session, lastAt: now, pages: !session.pages.includes(page) && session.pages.length < 20 ? [...session.pages, page] : session.pages, views: session.views + (view ? 1 : 0), seconds: session.seconds + (seconds ?? 0), did: name && !session.did.includes(name) && session.did.length < 20 ? [...session.did, name] : session.did };
        await ctx.db.patch(session._id, { lastAt: now, pages: session.pages, views: session.views, seconds: session.seconds, did: session.did });
      }
    }
    if (visitor && some) await ctx.db.patch(visitor._id, { last: now, ...(fresh ? {} : { day: today }) });
    if (!some) return "ok" as const;
    const idle = site.rolling === undefined || site.rolling < now - 5 * MINUTE, stale = (site.seen ?? 0) < now - 5 * MINUTE;
    if (idle || stale) await ctx.db.patch(site._id, { ...(idle ? { rolling: now } : {}), ...(stale ? { seen: now } : {}) });
    if (idle) await ctx.scheduler.runAfter(15_000, internal.traffic.roll, { site: site._id });
    return "ok" as const;
  },
});
const known = async (ctx: Ctx, site: Doc<"trafficSites">, id: string) => { const hash = await sha256(id); return await ctx.db.query("trafficVisitors").withIndex("by_hash", (q) => q.eq("site", site._id).eq("hash", hash)).unique(); };
/** They changed their mind: what ties their visits together goes. The day totals never said who anyone was. */
async function forgetVisitor(ctx: MutationCtx, visitor: Doc<"trafficVisitors">) {
  for (const s of await ctx.db.query("trafficSessions").withIndex("by_visitor", (q) => q.eq("visitor", visitor._id)).take(1000)) await ctx.db.delete(s._id);
  await ctx.db.delete(visitor._id);
}

// Who it is

type Who = { person: string; company?: string; email?: string };
/**
 * For the redirect behind a link in an email. Answers the address to send them to, with a ticket when it's on one of the team's counted websites.
 * Make it at the moment of the click: it works once, for half an hour, so a forwarded or copied address says nothing. The script uses it only when the visitor agreed, and takes it out of the address bar either way.
 */
export async function ticketed(ctx: MutationCtx, team: Id<"teams">, who: Who, url: string): Promise<string> {
  let host: string;
  try { const u = new URL(url); if (u.protocol !== "https:") return url; host = bareHost(u.hostname); } catch { return url; }
  if (!(await ctx.db.query("trafficSites").withIndex("by_host", (q) => q.eq("team", team).eq("host", host)).unique())) return url;
  const ticket = randomToken(24), [front, ...hash] = url.split("#");
  await ctx.db.insert("trafficTickets", { team, hash: await sha256(ticket), ...who, ...(who.email ? { email: normEmail(who.email) } : {}), until: Date.now() + QUIET });
  return `${front}${front!.includes("?") ? "&" : "?"}cv=${ticket}${hash.length ? `#${hash.join("#")}` : ""}`;
}
/** The same for an action. */
export const ticket = internalMutation({ args: { team: v.id("teams"), person: v.string(), company: v.optional(v.string()), email: v.optional(v.string()), url: v.string() }, returns: v.string(), handler: async (ctx, { team, url, ...who }) => await ticketed(ctx, team, who, url) });
async function redeem(ctx: MutationCtx, team: Id<"teams">, value: string): Promise<Who | null> {
  if (!/^[\w-]{30,64}$/.test(value)) return null;
  const hash = await sha256(value), t = await ctx.db.query("trafficTickets").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
  if (!t || t.team !== team) return null;
  await ctx.db.delete(t._id);
  return t.until > Date.now() ? { person: t.person, company: t.company, email: t.email } : null;
}
/** Someone else on the same computer starts a visit of their own. */
async function tie(ctx: MutationCtx, visitor: Doc<"trafficVisitors">, who: Who, how: "email" | "server") {
  const now = await ctx.db.query("trafficSessions").withIndex("by_visitor", (q) => q.eq("visitor", visitor._id)).order("desc").first(), change = { person: who.person, company: who.company, email: who.email };
  if (now?.open) { if (!now.person || now.person === who.person) await ctx.db.patch(now._id, change); else await over(ctx, now); }
  await ctx.db.patch(visitor._id, { ...change, how });
  return { ...visitor, ...change, how };
}
/** From the team's own server, with its API key: this visitor is that person. `visitor` is what climbos.id() says in the page, which is nothing until they agreed. */
export const identify = internalMutation({
  args: { ...reader, visitor: v.string(), email: v.optional(v.string()), person: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:write"), t = team._id;
    await limit(ctx, `identify:${t}`, 5000, HOUR);
    if (!/^[\w-]{20,64}$/.test(a.visitor)) fail("invalid", "visitor: send what climbos.id() answers in the page.");
    if (Boolean(a.email) === Boolean(a.person)) fail("invalid", "Send an email or a person, not both.");
    if (a.email && !isEmail(normEmail(a.email))) fail("invalid", "That isn’t an email address.");
    const x = a.email ? await ctx.db.query("addresses").withIndex("by_email", (q) => q.eq("team", t).eq("email", normEmail(a.email!))).unique() : await ctx.db.query("addresses").withIndex("by_person", (q) => q.eq("team", t).eq("person", a.person)).first();
    if (!x?.person) fail("not_found", "Nobody in the CRM has that address. Add the person first.");
    for (const s of await sitesOf(ctx, t)) { const who = await known(ctx, s, a.visitor); if (who) { await tie(ctx, who, { person: x.person, email: x.email }, "server"); return { person: x.person }; } }
    return fail("not_found", "That visitor isn’t known. They may not have agreed to be counted.");
  },
});

/** A visit is over. When we know who it was, it goes into their history, once. */
async function over(ctx: MutationCtx, s: Doc<"trafficSessions">) {
  if (!s.open) return;
  await ctx.db.patch(s._id, { open: false });
  const site = s.person && s.pages.length ? await ctx.db.get(s.site) : null;
  if (!site) return;
  const minutes = Math.round(s.seconds / 60);
  await happen(ctx, s.team, {
    kind: "site.visited", key: `visit:${s._id}`, person: s.person, company: s.company, email: s.email, host: site.host, about: site._id, at: s.startedAt,
    title: `Visited ${s.pages[0]}${s.views > 1 ? `, ${s.views} pages${minutes ? ` in ${minutes} ${minutes === 1 ? "minute" : "minutes"}` : ""}` : ""}`,
    data: { site: site._id, page: s.pages[0], pages: s.pages, views: s.views, seconds: s.seconds, did: s.did, source: s.source, ...(s.from ? { from: s.from } : {}), ...(s.campaign ? { campaign: s.campaign } : {}) },
  });
}
/** When a person was merged into another one (`to`) or erased (null). Does the next piece and goes on by itself. */
export const person = internalMutation({
  args: { team: v.id("teams"), from: v.string(), to: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    if (a.from === a.to) return;
    const l = [
      ...(await ctx.db.query("trafficSessions").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(300)), ...(await ctx.db.query("trafficVisitors").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(300)),
      ...(await ctx.db.query("trafficTickets").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(300)),
    ];
    for (const r of l) if (a.to) await ctx.db.patch(r._id, { person: a.to }); else await ctx.db.delete(r._id);
    if (l.length) await ctx.scheduler.runAfter(0, internal.traffic.person, a);
  },
});

// Adding up

const CAPS: Partial<Record<Part, number>> = { page: 500, from: 100, campaign: 100, click: 100, form: 100 };
/** Puts the next hits into their days and marks them, in one go, so each counts once. */
export const roll = internalMutation({
  args: { site: v.id("trafficSites") },
  handler: async (ctx, { site: id }) => {
    const site = await ctx.db.get(id), hits = site ? await ctx.db.query("trafficHits").withIndex("by_added", (q) => q.eq("added", false).eq("site", id)).take(100) : [];
    if (!site) return;
    type Sum = { page: string; part: Part; value: string; day: string; views: number; visits: number; visitors: number; seconds: number; times: number };
    const sums = new Map<string, Sum>(), add = (page: string, part: Part, value: string, h: Doc<"trafficHits">, n: Partial<Sum>) => {
      const key = JSON.stringify([page, part, value, h.day]), s = sums.get(key) ?? { page, part, value, day: h.day, views: 0, visits: 0, visitors: 0, seconds: 0, times: 0 };
      for (const k of ["views", "visits", "visitors", "seconds", "times"] as const) s[k] += n[k] ?? 0;
      sums.set(key, s);
    };
    for (const h of hits) {
      const visits = h.first ? 1 : 0, one = h.kind === "view" ? { views: 1, visits } : h.kind === "time" ? { seconds: h.seconds ?? 0, times: 1 } : { views: 1 };
      for (const page of ["", h.page]) {
        if (h.kind === "click" || h.kind === "form") { add(page, h.kind, h.name!, h, one); continue; }
        add(page, "all", "", h, page ? one : { ...one, visitors: h.fresh ? 1 : 0 });
        if (!page) add(page, "page", h.page, h, one);
        if (h.kind === "time") continue;
        add(page, "device", h.device, h, one);
        if (h.country) add(page, "country", h.country, h, one);
        if (h.first) { add(page, "source", h.source, h, one); if (h.from) add(page, "from", h.from, h, one); if (h.campaign) add(page, "campaign", h.campaign, h, one); }
      }
      await ctx.db.patch(h._id, { added: true });
    }
    const full = new Map<string, number>(), find = async (s: Sum) => await ctx.db.query("trafficDays").withIndex("by_part", (q) => q.eq("site", id).eq("page", s.page).eq("part", s.part).eq("day", s.day).eq("value", s.value)).unique();
    const over = new Set<string>();
    // The whole website first, so a page too many is known before its own rows are made.
    for (const s of [...sums.values()].sort((a, b) => Number(Boolean(a.page)) - Number(Boolean(b.page)))) {
      if (s.page && over.has(`${s.day} ${s.page}`)) continue;
      let row = await find(s);
      const cap = CAPS[s.part];
      if (!row && cap) {
        const key = JSON.stringify([s.page, s.part, s.day]), n = full.get(key) ?? (await ctx.db.query("trafficDays").withIndex("by_part", (q) => q.eq("site", id).eq("page", s.page).eq("part", s.part).eq("day", s.day)).take(cap)).length;
        if (n >= cap) { if (s.part === "page") over.add(`${s.day} ${s.value}`); s.value = "*"; row = await find(s); } else full.set(key, n + 1);
      }
      if (row) await ctx.db.patch(row._id, { views: row.views + s.views, visits: row.visits + s.visits, visitors: row.visitors + s.visitors, seconds: row.seconds + s.seconds, times: row.times + s.times });
      else await ctx.db.insert("trafficDays", { team: site.team, site: id, ...s });
    }
    if (hits.length === 100) { await ctx.db.patch(id, { rolling: Date.now() }); await ctx.scheduler.runAfter(0, internal.traffic.roll, { site: id }); } else await ctx.db.patch(id, { rolling: undefined });
  },
});
/** Every few minutes: visits that are over, and hits whose adding up was lost. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now(), done = await ctx.db.query("trafficSessions").withIndex("by_open", (q) => q.eq("open", true).lt("lastAt", now - QUIET)).take(200);
    for (const s of done) await over(ctx, s);
    for (const id of new Set((await ctx.db.query("trafficHits").withIndex("by_added", (q) => q.eq("added", false)).take(500)).map((h) => h.site))) {
      const s = await ctx.db.get(id);
      if (s && (s.rolling === undefined || s.rolling < now - 5 * MINUTE)) { await ctx.db.patch(id, { rolling: now }); await ctx.scheduler.runAfter(0, internal.traffic.roll, { site: id }); }
    }
    const look = await ctx.db.query("trafficSites").withIndex("by_matched", (q) => q.lt("matched", now - 6 * HOUR)).take(3);
    for (const s of look) { await ctx.db.patch(s._id, { matched: now }); await ctx.scheduler.runAfter(0, internal.traffic.match, { site: s._id }); }
    if (done.length === 200) await ctx.scheduler.runAfter(0, internal.traffic.tick, {});
  },
});
/** Raw hits and visits go after 90 days, someone who never came back after 13 months. The day totals stay. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now(), l = [
      ...(await ctx.db.query("trafficHits").withIndex("by_time", (q) => q.lt("at", now - KEPT)).take(1000)).filter((h) => h.added), ...(await ctx.db.query("trafficSessions").withIndex("by_last", (q) => q.lt("lastAt", now - KEPT)).take(500)).filter((s) => !s.open),
      ...(await ctx.db.query("trafficVisitors").withIndex("by_last", (q) => q.lt("last", now - FORGOTTEN)).take(500)), ...(await ctx.db.query("trafficTickets").withIndex("by_until", (q) => q.lt("until", now)).take(500)),
    ];
    for (const r of l) await ctx.db.delete(r._id);
    if (l.length >= 500) await ctx.scheduler.runAfter(0, internal.traffic.sweep, {});
  },
});

// Where a tested problem and real visits meet

/** Finds the pages on which a site's open problems were seen, for problems whose newest test hasn't been looked at. */
export const match = internalAction({
  args: { site: v.id("trafficSites") },
  handler: async (ctx, { site }): Promise<null> => {
    const todo: { team: Id<"teams">; host: string; problem: string; run: string; finding: string; seen: { visitor: string; step: number }[] }[] = await ctx.runQuery(internal.traffic.unmatched, { site });
    const steps = new Map<string, (string | null)[]>();
    for (const p of todo) {
      const pages = new Set<string>();
      for (const e of p.seen) {
        const key = `${p.run} ${e.visitor}`;
        if (!steps.has(key)) steps.set(key, await ctx.runQuery(internal.traffic.stepsOf, { team: p.team, run: p.run, visit: e.visitor, host: p.host }));
        const at = steps.get(key)![e.step];
        if (at) pages.add(at);
      }
      await ctx.runMutation(internal.traffic.matched, { team: p.team, host: p.host, problem: p.problem, run: p.run, finding: p.finding, pages: [...pages].slice(0, 20) });
    }
    return null;
  },
});
/** A website is tested as www or without. */
const hostsOf = (host: string) => [host, `www.${host}`];
const problemsOf = async (ctx: Ctx, team: Id<"teams">, host: string) => (await Promise.all(hostsOf(host).map((h) => ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team).eq("host", h)).take(500)))).flat();
export const unmatched = internalQuery({
  args: { site: v.id("trafficSites") },
  handler: async (ctx, a) => {
    const s = await ctx.db.get(a.site), out = [];
    if (!s) return [];
    const have = new Map((await ctx.db.query("trafficProblems").withIndex("by_host", (q) => q.eq("team", s.team).eq("host", s.host)).take(1000)).map((p) => [p.problem, p.run])), bodies = new Map<string, { id: string; evidence?: { visitor: string; step: number }[] }[]>();
    for (const p of await problemsOf(ctx, s.team, s.host)) {
      if (have.get(p.key) === p.run || out.length >= 40) continue;
      // A test is large, so only a few are opened at a time. The rest are looked at next time.
      if (!bodies.has(p.run)) {
        if (bodies.size >= 5) continue;
        const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", p.run)).unique();
        let found = [] as { id: string; evidence?: { visitor: string; step: number }[] }[];
        if (run?.team === s.team && !run.deletedAt) try { found = (JSON.parse(run.body) as { analysis?: { findings?: typeof found } }).analysis?.findings ?? []; } catch { /* nothing to read */ }
        bodies.set(p.run, found);
      }
      out.push({ team: s.team, host: s.host, problem: p.key, run: p.run, finding: p.finding, seen: (bodies.get(p.run)!.find((f) => f.id === p.finding)?.evidence ?? []).slice(0, 10).map((e) => ({ visitor: e.visitor, step: e.step })) });
    }
    return out;
  },
});
/** The page of each step of one test visitor. Null for one on another website. */
export const stepsOf = internalQuery({
  args: { team: v.id("teams"), run: v.string(), visit: v.string(), host: v.string() },
  handler: async (ctx, a): Promise<(string | null)[]> => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", a.run)).unique(), x = run?.team === a.team ? await ctx.db.query("visits").withIndex("by_run", (q) => q.eq("run", run._id).eq("visit", a.visit)).unique() : null;
    try {
      const out: (string | null)[] = [];
      for (const s of (JSON.parse(x?.body ?? "{}") as { steps?: { index: number; url: string }[] }).steps ?? []) if (Number.isInteger(s.index) && s.index >= 0 && s.index < 500) { const u = new URL(s.url); out[s.index] = bareHost(u.hostname) === a.host ? pageOf(u.pathname) : null; }
      return Array.from(out, (p) => p ?? null);
    } catch { return []; }
  },
});
export const matched = internalMutation({
  args: { team: v.id("teams"), host: v.string(), problem: v.string(), run: v.string(), finding: v.string(), pages: v.array(v.string()) },
  handler: async (ctx, a) => { const old = await ctx.db.query("trafficProblems").withIndex("by_host", (q) => q.eq("team", a.team).eq("host", a.host).eq("problem", a.problem)).unique(); if (old) await ctx.db.patch(old._id, a); else await ctx.db.insert("trafficProblems", a); },
});

// Reading

type Sums = { views: number; visits: number; visitors: number; seconds: number };
const MOST_ROWS = 6000;
/** The days of one part, newest first when there are more than fit. `whole` is false then. */
async function rowsOf(ctx: Ctx, site: Id<"trafficSites">, page: string, part: Part, from: string, to: string) {
  const l = await ctx.db.query("trafficDays").withIndex("by_part", (q) => q.eq("site", site).eq("page", page).eq("part", part).gte("day", from).lte("day", to)).order("desc").take(MOST_ROWS);
  return { rows: l, whole: l.length < MOST_ROWS };
}
const totalOf = (l: Doc<"trafficDays">[]): Sums => l.reduce((s, r) => ({ views: s.views + r.views, visits: s.visits + r.visits, visitors: s.visitors + r.visitors, seconds: s.seconds + r.seconds }), { views: 0, visits: 0, visitors: 0, seconds: 0 });
export const totalsOf = async (ctx: Ctx, site: Id<"trafficSites">, page: string, from: string, to: string) => totalOf((await rowsOf(ctx, site, page, "all", from, to)).rows);
/** All visits on all of the team's websites, or null when none is counted. */
export async function visitsIn(ctx: Ctx, team: Id<"teams">, from: string, to: string) {
  const l = await sitesOf(ctx, team);
  return l.length ? (await Promise.all(l.map((s) => totalsOf(ctx, s._id, "", from, to)))).reduce((n, t) => n + t.visits, 0) : null;
}
/** Visits of people we know, from their history: the newest 1,000. */
async function knownIn(ctx: Ctx, site: Doc<"trafficSites">, p: { from: string; to: string }, zone: string) {
  const l = await ctx.db.query("happenings").withIndex("by_about", (q) => q.eq("team", site.team).eq("kind", "site.visited").eq("about", site._id).gte("at", startOf(p.from, zone)).lt("at", startOf(addDays(p.to, 1), zone))).order("desc").take(1000);
  return { rows: l.filter((h) => h.person), whole: l.length < 1000 };
}
const asked = { ...reader, site: v.string(), ...dates, /** Only this page. */ page: v.optional(v.string()) };
async function begin(ctx: QueryCtx, a: { token: string; team: Id<"teams"> | null; site: string; from?: string; to?: string; page?: string }) {
  const { team } = await caller(ctx, a.token, a.team, "crm:read"), site = await siteIn(ctx, team._id, a.site);
  return { team: team._id, site, page: a.page ? pageOf(a.page) : "", period: periodOf(await stateOf(ctx, team._id), a) };
}

/** The four numbers, each with the period before. `visitors` counts someone once a day, so a person who came on three days counts three times. */
export const summary = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { site, page, period } = await begin(ctx, a), { before, zone } = period;
    const [now, then, people, peopleThen, forms, formsThen] = await Promise.all([
      totalsOf(ctx, site._id, page, period.from, period.to), totalsOf(ctx, site._id, page, before.from, before.to), knownIn(ctx, site, period, zone), knownIn(ctx, site, before, zone),
      rowsOf(ctx, site._id, page, "form", period.from, period.to), rowsOf(ctx, site._id, page, "form", before.from, before.to),
    ]);
    const who = (l: Doc<"happenings">[]) => new Set(l.filter((h) => !page || (JSON.parse(h.data) as { pages?: string[] }).pages?.includes(page)).map((h) => h.person)).size, per = (t: Sums) => (t.views ? Math.round(t.seconds / t.views) : null);
    return {
      period, site: shown(site), page: page || null,
      visits: { n: now.visits, before: then.visits }, views: { n: now.views, before: then.views }, /** Null for one page, where it isn't known. */ visitors: page ? null : { n: now.visitors, before: then.visitors, perDay: true as const },
      known: { n: who(people.rows), before: who(peopleThen.rows), /** There were more than we looked at. */ atLeast: !people.whole }, /** Forms sent on the website, named or not by Livoform. */ forms: { n: totalOf(forms.rows).views, before: totalOf(formsThen.rows).views },
      secondsOnPage: { n: per(now), before: per(then) }, /** Too few visits to say much. */ small: now.visits < SMALL, /** Visitors who didn't agree aren't in any number. */ agreedOnly: site.ask,
    };
  },
});
/** One row for every day, also the empty ones, and the same number of days before. */
export const days = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { site, page, period } = await begin(ctx, a), l = new Map((await rowsOf(ctx, site._id, page, "all", period.before.from, period.to)).rows.map((r) => [r.day, r]));
    return { period, days: Array.from({ length: period.days }, (_, n) => { const day = addDays(period.from, n), r = l.get(day), b = l.get(addDays(period.before.from, n)); return { day, visits: r?.visits ?? 0, views: r?.views ?? 0, visitors: r?.visitors ?? 0, before: b?.visits ?? 0 }; }) };
  },
});
const grouped = (l: Doc<"trafficDays">[]) => { const by = new Map<string, Doc<"trafficDays">[]>(); for (const r of l) by.set(r.value, [...(by.get(r.value) ?? []), r]); return [...by].map(([value, rows]) => ({ value, ...totalOf(rows) })); };
/** The pages people saw most, with the open problems a test found on them. The value "*" is all that didn't fit. */
export const pages = internalQuery({
  args: { ...reader, site: v.string(), ...dates, most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team, site, period } = await begin(ctx, a), r = await rowsOf(ctx, site._id, "", "page", period.from, period.to), all = grouped(r.rows).sort((x, y) => y.views - x.views), most = Math.min(Math.max(a.most ?? 50, 1), 200);
    const open = new Set((await problemsOf(ctx, team, site.host)).filter((p) => p.state === "open").map((p) => p.key)), on = new Map<string, string[]>();
    for (const p of await ctx.db.query("trafficProblems").withIndex("by_host", (q) => q.eq("team", team).eq("host", site.host)).take(1000)) if (open.has(p.problem)) for (const x of p.pages) on.set(x, [...(on.get(x) ?? []), p.problem]);
    return { period, total: all.length, whole: r.whole, pages: all.slice(0, most).map((p) => ({ page: p.value, views: p.views, /** Visits that began there. */ began: p.visits, seconds: p.views ? Math.round(p.seconds / p.views) : null, /** Their keys, as in problems.list. */ problems: on.get(p.value) ?? [] })) };
  },
});
const LABELS: Record<string, string> = { direct: "Straight here", search: "Search", email: "Email", social: "Social", ads: "Ads", ai: "AI assistants", site: "Other websites", computer: "Computer", phone: "Phone", tablet: "Tablet", "*": "Everything else" };
/** Where visits came from, or what they came with. `by`: source (seven groups), from (the website or tag itself), campaign, device, country, or the buttons pressed (click) and forms sent (form). With `page`, sources are of visits that began there. */
export const sources = internalQuery({
  args: { ...asked, by: v.optional(v.union(v.literal("source"), v.literal("from"), v.literal("campaign"), v.literal("device"), v.literal("country"), v.literal("click"), v.literal("form"))), most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { site, page, period } = await begin(ctx, a), by = a.by ?? "source", r = await rowsOf(ctx, site._id, page, by, period.from, period.to), counts = by === "click" || by === "form", l = grouped(r.rows).map((x) => ({ value: x.value, label: LABELS[x.value] ?? x.value, n: counts ? x.views : x.visits })).filter((x) => x.n).sort((x, y) => y.n - x.n);
    return { period, by, total: l.reduce((n, x) => n + x.n, 0), whole: r.whole, rows: l.slice(0, Math.min(Math.max(a.most ?? 20, 1), 100)) };
  },
});
export const peopleIn = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { team, site, page, period } = await begin(ctx, a), l = await knownIn(ctx, site, period, period.zone), by = new Map<string, { person: string; email: string | null; visits: number; views: number; last: number; pages: string[] }>();
    for (const h of l.rows) {
      const d = JSON.parse(h.data) as { pages?: string[]; views?: number };
      if (page && !d.pages?.includes(page)) continue;
      const p = by.get(h.person!) ?? { person: h.person!, email: h.email ?? null, visits: 0, views: 0, last: h.at, pages: [] };
      by.set(p.person, { ...p, visits: p.visits + 1, views: p.views + (d.views ?? 0), pages: [...new Set([...p.pages, ...(d.pages ?? [])])].slice(0, 20) });
    }
    return { team, period, whole: l.whole, total: by.size, people: [...by.values()].sort((x, y) => y.last - x.last).slice(0, 200) };
  },
});
type Visitor = { person: string; name: string | null; company: string | null; email: string | null; visits: number; views: number; last: number; pages: string[] };
/** The people you know who visited, the latest first, at most 200. Names come from the CRM. When it doesn't answer, `stale` says so and only addresses are there. A visit shows half an hour after it ended. */
export const people = internalAction({
  args: asked,
  handler: async (ctx, a): Promise<{ period: Period; total: number; whole: boolean; stale: string | null; people: Visitor[] }> => {
    const r: { team: Id<"teams">; period: Period; whole: boolean; total: number; people: Omit<Visitor, "name" | "company">[] } = await ctx.runQuery(internal.traffic.peopleIn, a), { names, problem } = await namesFor(ctx, r.team, r.people.map((p) => p.person));
    return { period: r.period, total: r.total, whole: r.whole, stale: problem, people: r.people.map((p) => ({ ...p, name: names.get(p.person)?.name ?? null, company: names.get(p.person)?.company ?? null })) };
  },
});
async function namesFor(ctx: ActionCtx, team: Id<"teams">, ids: string[]) {
  const names = new Map<string, { name: string; company: string | null }>();
  if (!ids.length) return { names, problem: null };
  try { for (const i of await (await openCrm(ctx, team)).get("person", ids)) { const c = i.values.company; names.set(i.id, { name: i.title, company: c && typeof c === "object" && "title" in c ? c.title : null }); } return { names, problem: null }; } catch { return { names, problem: "Your customer list isn’t answering, so names are missing." }; }
}
