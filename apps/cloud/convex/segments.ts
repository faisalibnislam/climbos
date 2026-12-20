// Segments: groups of people for campaigns and automations. The people live in the CRM; who is in which segment is kept here, so counts, pages and "joined" need no search.
// A live segment is looked through in pieces: first everyone the filter finds, then everyone who was in it before. An address that agrees or stops changes the counts at once.
import { idIn, matches, type Crm, type Field, type Filter, type Item, type Rule, type Value, type Values } from "@climbos/crm";
import { csv, textOf } from "@climbos/crm/sheet";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, note, roleIn } from "./access";
import { changer, rowOf, type Seen } from "./campaign/members";
import { addressOf } from "./consent";
import { codeOf, filterOf, fits, type Shown } from "./crm";
import { enter, openCrm } from "./crmLink";
import { DAY, fail, HOUR, MINUTE, text } from "./lib";
import { partOf } from "./sending";
import { segmentKind } from "./tables/campaigns";
import { happeningKind } from "./tables/shared";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, NEVER = Number.MAX_SAFE_INTEGER, MOST = 500, SOON = 15 * MINUTE, LEASE = 5 * MINUTE;

// Filters

/** Something a person did or didn't do. `detail` is what it belongs to: a form, campaign, meeting type, segment or website. Dates are UTC days, both included. */
export type Did = { did: boolean; what: Infer<typeof happeningKind>; detail?: string; times?: number; within?: { days: number } | { from: string; to: string } };
/** A contract Rule may also ask for `consent` (any or none of agreed, unknown, stopped), `openDeal` (is true or false) and a field of the person's company, such as `company.name`. */
export type AnyRule = Rule | Did | AnyFilter;
export type AnyFilter = { match: "all" | "any"; rules: AnyRule[] };
const KINDS = new Set<string>(happeningKind.members.map((m) => m.value)), DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDid = (r: AnyRule): r is Did => "did" in r, isGroup = (r: AnyRule): r is AnyFilter => "rules" in r, isOwn = (r: Rule) => r.field === "consent" || r.field === "openDeal" || r.field.startsWith("company.");
const isPure = (r: AnyRule): r is Rule | Filter => (isGroup(r) ? r.rules.every(isPure) : !isDid(r) && !isOwn(r));

/** A filter from outside, checked. Groups nest one level. */
export function anyFilterOf(raw: unknown): AnyFilter {
  let n = 0;
  const bad = (): never => fail("invalid", "That filter can’t be read."), walk = (x: unknown, top: boolean): AnyFilter => {
    const f = x as AnyFilter;
    if (!f || typeof f !== "object" || !["all", "any"].includes(f.match) || !Array.isArray(f.rules)) return bad();
    return { match: f.match, rules: f.rules.map((r): AnyRule => {
      if (++n > 50) return fail("invalid", "Use 50 rules or fewer.");
      if (!r || typeof r !== "object") return bad();
      if (isGroup(r)) return top ? walk(r, false) : bad();
      if (!isDid(r)) {
        const one = filterOf({ match: "all", rules: [r] }).rules[0] as Rule;
        if (one.field === "consent" && !(["any", "none"].includes(one.op) && (one.value as string[]).every((s) => ["agreed", "unknown", "stopped"].includes(s)))) return bad();
        if (one.field === "openDeal" && !(one.op === "is" && typeof one.value === "boolean")) return bad();
        return one;
      }
      const w = r.within;
      if (typeof r.did !== "boolean" || !KINDS.has(r.what) || (r.detail !== undefined && (typeof r.detail !== "string" || r.detail.length > 300)) || (r.times !== undefined && !(Number.isInteger(r.times) && r.times >= 1 && r.times <= 100))) return bad();
      if (w !== undefined && !(w && typeof w === "object" && ("days" in w ? Number.isInteger(w.days) && w.days >= 1 && w.days <= 3650 : [w.from, w.to].every((d) => typeof d === "string" && DATE.test(d) && Number.isFinite(Date.parse(d)))))) return bad();
      return { did: r.did, what: r.what, ...(r.detail ? { detail: r.detail } : {}), ...(r.times ? { times: r.times } : {}), ...(w ? { within: "days" in w ? { days: w.days } : { from: w.from, to: w.to } } : {}) };
    }) };
  };
  return walk(raw, true);
}
function fitsAny(person: Field[], company: Field[], f: AnyFilter) {
  for (const r of f.rules) if (isGroup(r)) fitsAny(person, company, r); else if (!isDid(r) && r.field !== "consent" && r.field !== "openDeal") fits(r.field.startsWith("company.") ? company : person, { match: "all", rules: [r.field.startsWith("company.") ? { ...r, field: r.field.slice(8) } : r] });
}
/** What the CRM can answer by itself, and what is left to decide here. */
function split(f: AnyFilter): { ask: Filter; rest: AnyFilter | null } {
  if (isPure(f)) return { ask: f as Filter, rest: null };
  return f.match === "any" ? { ask: { match: "all", rules: [] }, rest: f } : { ask: { match: "all", rules: f.rules.filter(isPure) }, rest: { match: "all", rules: f.rules.filter((r) => !isPure(r)) } };
}
const flat = (f: AnyFilter): (Rule | Did)[] => f.rules.flatMap((r) => (isGroup(r) ? flat(r) : [r]));
/** A stage that ends a deal. */
const isOver = (value: string, label: string) => /^(won|customer|closed_won|lost|closed_lost)$/i.test(value) || /^(won|lost)$/i.test(label);

const did = v.object({ did: v.boolean(), what: happeningKind, detail: v.optional(v.string()), times: v.optional(v.number()), within: v.optional(v.union(v.object({ days: v.number() }), v.object({ from: v.string(), to: v.string() }))) });
/** For each person, whether each rule holds. Reads the newest first and stops when every rule is decided, or when it has read enough: then the rest is for the next call. */
export const acts = internalQuery({
  args: { team: v.id("teams"), people: v.array(v.object({ id: v.string(), emails: v.array(v.string()) })), rules: v.array(did), now: v.number() },
  handler: async (ctx, a): Promise<boolean[][]> => {
    const out: boolean[][] = [], spans = a.rules.map((r) => { const w = r.within; return !w ? [0, NEVER] as const : "days" in w ? [a.now - w.days * DAY, NEVER] as const : [Date.parse(w.from), Date.parse(w.to) + DAY] as const; }), since = Math.min(...spans.map((s) => s[0])), until = Math.max(...spans.map((s) => s[1]));
    let left = 12_000, size = 8_000_000;
    for (const p of a.people) {
      const found = a.rules.map(() => 0), enough = () => a.rules.every((r, i) => found[i]! >= (r.times ?? 1));
      const read = (h: Doc<"happenings">) => { left--; size -= h.data.length + 400; a.rules.forEach((r, i) => { const [from, to] = spans[i]!; if (h.kind === r.what && h.at >= from && h.at < to && (!r.detail || h.about === r.detail || h.host === r.detail)) found[i]!++; }); return enough() || left <= 0 || size <= 0; };
      for await (const h of ctx.db.query("happenings").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", p.id).gte("at", since).lt("at", until)).order("desc")) if (read(h)) break;
      // Some things are known by the address only.
      if (!enough()) for (const email of p.emails.slice(0, 5)) for await (const h of ctx.db.query("happenings").withIndex("by_email", (q) => q.eq("team", a.team).eq("email", email).gte("at", since).lt("at", until)).order("desc")) if (h.person ? --left <= 0 : read(h)) break;
      if ((left <= 0 || size <= 0) && out.length) break; // this one may be half read
      out.push(a.rules.map((r, i) => found[i]! >= (r.times ?? 1) === r.did));
      if (left <= 0 || size <= 0) break;
    }
    return out;
  },
});
export const states = internalQuery({ args: { team: v.id("teams"), emails: v.array(v.string()) }, handler: async (ctx, a) => await Promise.all(a.emails.map(async (e) => { const x = e ? await addressOf(ctx, a.team, e) : null; return { state: x?.state ?? ("unknown" as const), may: x?.state === "agreed" && !x.dead }; })) });

const emailsOf = (i: Item) => (i.values.emails as string[] | undefined) ?? [], companyOf = (i: Item) => idIn(i.values.company);
/** Which of these people pass what the CRM couldn't decide. */
async function judge(ctx: ActionCtx, crm: Crm, team: Id<"teams">, rest: AnyFilter | null, items: Item[], now: number): Promise<Item[]> {
  if (!rest || !items.length) return items;
  const all = flat(rest), dids = all.filter(isDid), rules = all.filter((r): r is Rule => !isDid(r)), done = new Map<Did, number>(dids.map((r, i) => [r, i]));
  const did: boolean[][] = [], firms = new Map<string, Values>(), deals = { people: new Set<string>(), companies: new Set<string>() };
  const people = items.map((i) => ({ id: i.id, emails: emailsOf(i) })), companies = [...new Set(items.map(companyOf).filter((c) => c !== null))];
  if (dids.length) while (did.length < people.length) did.push(...(await ctx.runQuery(internal.segments.acts, { team, people: people.slice(did.length), rules: dids, now })));
  const consents = rules.some((r) => r.field === "consent") ? await ctx.runQuery(internal.segments.states, { team, emails: people.map((p) => p.emails[0] ?? "") }) : [];
  if (companies.length && rules.some((r) => r.field.startsWith("company."))) for (const c of await crm.get("company", companies)) firms.set(c.id, { ...c.values });
  if (rules.some((r) => r.field === "openDeal")) {
    const over = ((await crm.fields("deal")).find((f) => f.key === "stage")?.choices ?? []).filter((c) => isOver(c.value, c.label)).map((c) => c.value), theirs: Filter = { match: "any", rules: [{ field: "person", op: "any", value: people.map((p) => p.id) }, ...(companies.length ? [{ field: "company", op: "any" as const, value: companies }] : [])] };
    for (let cursor: string | undefined, n = 0; n < 50; n++) {
      const page = await crm.list("deal", { filter: { match: "all", rules: [theirs, ...(over.length ? [{ field: "stage", op: "none" as const, value: over }] : [])] }, limit: 200, cursor });
      for (const d of page.items) { const p = idIn(d.values.person), c = idIn(d.values.company); if (p) deals.people.add(p); if (c) deals.companies.add(c); }
      if (!page.next) break;
      cursor = page.next;
    }
  }
  const passes = (f: AnyFilter, i: Item, n: number): boolean => {
    const one = (r: AnyRule): boolean => {
      if (isGroup(r)) return passes(r, i, n);
      if (isDid(r)) return did[n]![done.get(r)!]!;
      if (r.field === "consent") return (r.value as string[]).includes(consents[n]!.state) === (r.op === "any");
      if (r.field === "openDeal") return (deals.people.has(i.id) || deals.companies.has(companyOf(i) ?? "")) === r.value;
      if (r.field.startsWith("company.")) return matches({ match: "all", rules: [{ ...r, field: r.field.slice(8) }] }, firms.get(companyOf(i) ?? "") ?? {}, now);
      return matches({ match: "all", rules: [r] }, i.values, now);
    };
    return !f.rules.length || (f.match === "all" ? f.rules.every(one) : f.rules.some(one));
  };
  return items.filter((i, n) => passes(rest, i, n));
}
const OLDEST = { field: "createdAt", down: false }; // new people come last, so nobody is missed while pages are read
const seenOf = (i: Item, fields: Field[]): Seen => ({ person: i.id, email: emailsOf(i)[0] ?? "", name: i.title, blank: [...fields.filter((f) => !f.fixed && f.type !== "record" && f.type !== "member" && !textOf(f, i.values[f.key])).map((f) => f.key), ...(companyOf(i) ? [] : ["company.name"])].slice(0, 60) });

// Looking again

async function launch(ctx: MutationCtx, s: Doc<"segments">, work: NonNullable<Doc<"segments">["work"]>, wait = 0) {
  await ctx.db.patch(s._id, { work, next: Date.now() + wait + LEASE });
  await ctx.scheduler.runAfter(wait, internal.segments.look, { id: s._id, turn: work.turn });
}
/** Starts looking through a segment, unless someone is already. `again` starts over, because who belongs has changed. */
export async function begin(ctx: MutationCtx, s: Doc<"segments">, again = false) {
  if (s.deletedAt || (s.work && !again)) return;
  await launch(ctx, s, { turn: (s.work?.turn ?? 0) + 1, phase: s.kind === "live" ? "seek" : "sweep", piece: 0, seen: 0, total: 0, tries: 0, startedAt: Math.max(Date.now(), (s.work?.startedAt ?? 0) + 1) });
}
const working = async (ctx: QueryCtx | MutationCtx, id: Id<"segments">, turn: number) => { const s = await ctx.db.get(id); return s?.work?.turn === turn && !s.deletedAt ? (s as Doc<"segments"> & { work: NonNullable<Doc<"segments">["work"]> }) : null; };
export const job = internalQuery({ args: { id: v.id("segments"), turn: v.number() }, handler: async (ctx, a) => await working(ctx, a.id, a.turn) });

export const look = internalAction({
  args: { id: v.id("segments"), turn: v.number() },
  handler: async (ctx, { id, turn }): Promise<null> => {
    const end = Date.now() + MINUTE;
    try {
      for (;;) {
        const s = await ctx.runQuery(internal.segments.job, { id, turn });
        if (!s) return null;
        const crm = await openCrm(ctx, s.team), fields = await crm.fields("person"), w = s.work;
        if (w.phase === "seek") {
          const { ask, rest } = split(JSON.parse(s.filter) as AnyFilter), page = await crm.list("person", { filter: ask, sort: OLDEST, limit: 200, cursor: w.cursor }), found = await judge(ctx, crm, s.team, rest, page.items, w.startedAt);
          await ctx.runMutation(internal.segments.found, { id, turn, piece: w.piece, people: found.map((i) => seenOf(i, fields)), looked: page.items.length, total: page.total, cursor: page.next });
        } else {
          const seen = new Set<string>();
          for (let cursor: string | null = null, more = s.kind === "live"; more;) { const p: { people: string[]; next: string | null } = await ctx.runQuery(internal.segments.seen, { id, round: w.startedAt, cursor }); for (const x of p.people) seen.add(x); cursor = p.next; more = cursor !== null; }
          for (let cursor: string | null = w.cursor ?? null, piece = w.piece, done = false; !done; piece++) {
            const p: { rows: { person: string; rule: boolean; hand: boolean }[]; next: string | null } = await ctx.runQuery(internal.segments.members, { id, cursor }), keep = p.rows.filter((r) => r.hand && !seen.has(r.person)), here = keep.length ? await crm.get("person", keep.map((r) => r.person)) : [], known = new Set(here.map((i) => i.id));
            const on = await ctx.runMutation(internal.segments.swept, { id, turn, piece, out: p.rows.filter((r) => r.rule && !seen.has(r.person)).map((r) => r.person), gone: keep.filter((r) => !known.has(r.person)).map((r) => r.person), people: here.map((i) => seenOf(i, fields)), cursor: p.next });
            if (!on) return null;
            cursor = p.next; done = cursor === null;
            if (!done && Date.now() > end) break;
          }
        }
        if (Date.now() > end) return await ctx.runMutation(internal.segments.onward, { id, turn });
      }
    } catch (e) {
      const p = codeOf(e);
      if (!p) throw e;
      await ctx.runMutation(internal.segments.tripped, { id, turn, problem: p.message });
      return null;
    }
  },
});
const seen1 = v.object({ person: v.string(), email: v.string(), name: v.string(), blank: v.array(v.string()) });
export const found = internalMutation({
  args: { id: v.id("segments"), turn: v.number(), piece: v.number(), people: v.array(seen1), looked: v.number(), total: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const s = await working(ctx, a.id, a.turn);
    if (!s || s.work.phase !== "seek" || s.work.piece !== a.piece) return null;
    const c = changer(ctx, s);
    for (const p of a.people) await c.place(await rowOf(ctx, s._id, p.person), { seen: p, rule: true });
    await c.done();
    if (a.people.length) await ctx.db.insert("segmentSeen", { team: s.team, segment: s._id, round: s.work.startedAt, people: a.people.map((p) => p.person) });
    await ctx.db.patch(s._id, { next: Date.now() + LEASE, work: { ...s.work, tries: 0, seen: s.work.seen + a.looked, total: Math.max(a.total, s.work.seen + a.looked), ...(a.cursor ? { cursor: a.cursor, piece: a.piece + 1 } : { cursor: undefined, phase: "sweep" as const, piece: 0 }) } });
    return null;
  },
});
export const seen = internalQuery({ args: { id: v.id("segments"), round: v.number(), cursor: v.union(v.string(), v.null()) }, handler: async (ctx, a) => { const p = await ctx.db.query("segmentSeen").withIndex("by_segment", (q) => q.eq("segment", a.id).eq("round", a.round)).paginate({ cursor: a.cursor, numItems: 100 }); return { people: p.page.flatMap((r) => r.people), next: p.isDone ? null : p.continueCursor }; } });
export const members = internalQuery({ args: { id: v.id("segments"), cursor: v.union(v.string(), v.null()) }, handler: async (ctx, a) => { const p = await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", a.id)).paginate({ cursor: a.cursor, numItems: 200 }); return { rows: p.page.map((r) => ({ person: r.person, rule: r.rule, hand: r.hand === "in" })), next: p.isDone ? null : p.continueCursor }; } });
export const swept = internalMutation({
  args: { id: v.id("segments"), turn: v.number(), piece: v.number(), out: v.array(v.string()), gone: v.array(v.string()), people: v.array(seen1), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const s = await working(ctx, a.id, a.turn);
    if (!s || s.work.phase !== "sweep" || s.work.piece !== a.piece) return false;
    const c = changer(ctx, s), out = new Set(a.out), gone = new Set(a.gone), fresh = new Map(a.people.map((p) => [p.person, p]));
    for (const person of new Set([...a.out, ...a.gone, ...fresh.keys()])) { const r = await rowOf(ctx, s._id, person); if (r) await c.place(r, { ...(out.has(person) ? { rule: false } : {}), ...(gone.has(person) ? { gone: true } : {}), ...(fresh.has(person) ? { seen: fresh.get(person)! } : {}) }); }
    await c.done();
    if (a.cursor) { await ctx.db.patch(s._id, { next: Date.now() + LEASE, work: { ...s.work, tries: 0, cursor: a.cursor, piece: a.piece + 1 } }); return true; }
    const { tally } = (await ctx.db.get(s._id))!, day = new Date().toISOString().slice(0, 10), size = { people: tally.all ?? 0, may: tally.may ?? 0 }, old = await ctx.db.query("segmentSizes").withIndex("by_day", (q) => q.eq("segment", s._id).eq("day", day)).unique();
    if (old) await ctx.db.patch(old._id, size); else await ctx.db.insert("segmentSizes", { team: s.team, segment: s._id, day, ...size });
    await ctx.db.patch(s._id, { work: undefined, problem: undefined, asOf: s.work.startedAt, next: Date.now() + (s.watchers.length ? SOON : DAY) });
    await ctx.scheduler.runAfter(0, internal.segments.tidy, { id: s._id });
    return false;
  },
});
export const onward = internalMutation({ args: { id: v.id("segments"), turn: v.number() }, handler: async (ctx, a) => { const s = await working(ctx, a.id, a.turn); if (s) await launch(ctx, s, s.work); return null; } });
/** The CRM didn't answer. Nobody leaves because of that: it goes on later where it was. */
export const tripped = internalMutation({
  args: { id: v.id("segments"), turn: v.number(), problem: v.string() },
  handler: async (ctx, a) => {
    const s = await working(ctx, a.id, a.turn);
    if (!s) return null;
    const tries = s.work.tries + 1;
    await ctx.db.patch(s._id, { problem: a.problem.slice(0, 300) });
    if (tries > 6) await ctx.db.patch(s._id, { work: undefined, next: Date.now() + HOUR }); else await launch(ctx, s, { ...s.work, turn: s.work.turn + 1, tries }, 2 ** tries * 15_000);
    return null;
  },
});
/** Erases pages of earlier rounds, and what is left of a deleted segment. */
export const tidy = internalMutation({
  args: { id: v.id("segments") },
  handler: async (ctx, { id }) => {
    const s = await ctx.db.get(id), over = !s || s.deletedAt, old = (await ctx.db.query("segmentSeen").withIndex("by_segment", (q) => (s?.work && !over ? q.eq("segment", id).lt("round", s.work.startedAt) : q.eq("segment", id))).take(100));
    const people = over ? await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", id)).take(400) : [], sizes = over ? await ctx.db.query("segmentSizes").withIndex("by_day", (q) => q.eq("segment", id)).take(100) : [];
    for (const r of [...old, ...people, ...sizes]) await ctx.db.delete(r._id);
    if (old.length === 100 || people.length === 400 || sizes.length === 100) await ctx.scheduler.runAfter(0, internal.segments.tidy, { id });
    return null;
  },
});
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const s of await ctx.db.query("segments").withIndex("by_next", (q) => q.lte("next", Date.now())).take(20)) {
      const team = await ctx.db.get(s.team);
      if (s.deletedAt || !team || team.deletedAt || !(await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", s.team)).first())) await ctx.db.patch(s._id, { next: s.deletedAt || !team || team.deletedAt ? NEVER : Date.now() + DAY });
      else if (!s.work) await begin(ctx, s);
      else if (s.work.tries > 6) await ctx.db.patch(s._id, { work: undefined, next: Date.now() + HOUR, problem: "climbOS had a problem with this segment. It tries again by itself." });
      else await launch(ctx, s, { ...s.work, turn: s.work.turn + 1, tries: s.work.tries + 1 }); // the last runner was lost
    }
    return null;
  },
});

// For the other parts

export async function segmentOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("segments", id), s = known && (await ctx.db.get(known));
  if (!s || s.team !== team || s.deletedAt) fail("not_found", "That segment isn’t there any more.");
  return s;
}
/** An automation that listens for who joins or leaves. While anyone listens, the segment is looked at every 15 minutes and writes it in the history. */
export async function watch(ctx: MutationCtx, team: Id<"teams">, segment: string, by: string, on: boolean) {
  const s = await segmentOf(ctx, team, segment), watchers = [...new Set([...s.watchers.filter((x) => x !== by), ...(on ? [by] : [])])];
  await ctx.db.patch(s._id, { watchers });
  if (on && !s.watchers.length) await begin(ctx, { ...s, watchers });
}
/** For work that already knows who is asking, such as an automation or a form. Answers how many were new. */
export async function put(ctx: ActionCtx, crm: Crm, team: Id<"teams">, segment: string, ids: string[]): Promise<{ added: number }> {
  const want = [...new Set(ids)];
  if (!want.length) fail("invalid", "Choose at least one person.");
  if (want.length > MOST) fail("invalid", `Add ${MOST} people at a time.`);
  if (want.some((i) => !/^[\w-]{1,64}$/.test(i))) fail("not_found", "That person isn’t there any more.");
  const [items, fields] = await Promise.all([crm.get("person", want), crm.fields("person")]);
  if (!items.length) fail("not_found", want.length === 1 ? "That person isn’t there any more." : "These people aren’t there any more.");
  return await ctx.runMutation(internal.segments.keep, { team, id: segment, people: items.map((i) => seenOf(i, fields)) });
}
export const keep = internalMutation({
  args: { team: v.id("teams"), id: v.string(), people: v.array(seen1) },
  handler: async (ctx, a) => {
    const s = await segmentOf(ctx, a.team, a.id), c = changer(ctx, s);
    let added = 0;
    for (const p of a.people) { const r = await rowOf(ctx, s._id, p.person); if (!r?.in) added++; await c.place(r, { seen: p, hand: r?.rule && r.hand === "out" ? null : "in" }); }
    await c.done();
    return { added };
  },
});
/** A person was merged into another, or erased for good (`to` is null): their places in segments, and what campaigns kept about them. */
export const person = internalMutation({
  args: { team: v.id("teams"), from: v.string(), to: v.union(v.string(), v.null()) },
  handler: async (ctx, a): Promise<null> => {
    if (a.from === a.to) return null;
    const rows = await ctx.db.query("segmentPeople").withIndex("by_of", (q) => q.eq("team", a.team).eq("person", a.from)).take(50), sends = await ctx.db.query("sends").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(200);
    for (const r of rows) {
      const s = await ctx.db.get(r.segment);
      if (!s) { await ctx.db.delete(r._id); continue; }
      const c = changer(ctx, { ...s, watchers: [] }), other = a.to ? await rowOf(ctx, s._id, a.to) : null; // not news: it's the same person
      if (a.to && !other) await ctx.db.patch(r._id, { person: a.to });
      else { await c.place(r, { drop: true }); if (other && r.hand && !other.hand) await c.place(other, { hand: r.hand }); }
      await c.done();
    }
    for (const r of sends) await ctx.db.patch(r._id, a.to ? { person: a.to } : { person: "", email: "", name: "", texts: undefined, ...(r.state === "waiting" ? { state: "left" as const, why: "gone", at: Date.now(), due: undefined } : {}) });
    for (const r of a.to ? [] : sends) if (r.state === "waiting") await (await partOf(ctx, r))?.bump({ to: -1, left: 1 });
    if (rows.length === 50 || sends.length === 200) await ctx.scheduler.runAfter(0, internal.segments.person, a);
    return null;
  },
});

// What people ask for

const busy = async (ctx: QueryCtx | MutationCtx, s: Doc<"segments">) => (await ctx.db.query("campaigns").withIndex("by_segment", (q) => q.eq("segment", s._id)).order("desc").take(200));
const OVER = new Set(["sent", "stopped"]);
/** A yes is for an email and the people it goes to, so who is in a segment isn't changed by hand between the yes and the sending. */
const settled = async (ctx: QueryCtx | MutationCtx, s: Doc<"segments">) => { const c = (await busy(ctx, s)).find((x) => x.state === "scheduled" || (x.state === "sending" && x.phase !== "send")); if (c) fail("in_use", `“${c.name}” is approved for this segment. ${c.state === "sending" ? "Wait until it’s being sent" : "Take it back to a draft first"}, then change who is in it.`); };
export const mayChange = internalQuery({ args: { team: v.id("teams"), id: v.string() }, handler: async (ctx, a) => { await settled(ctx, await segmentOf(ctx, a.team, a.id)); return null; } });
const shape = (s: Doc<"segments">) => ({
  id: s._id, name: s.name, kind: s.kind, people: s.tally.all ?? 0, may: s.tally.may ?? 0, /** Why the others can't be emailed. */ not: { none: s.tally["why:none"] ?? 0, unknown: s.tally["why:unknown"] ?? 0, stopped: s.tally["why:stopped"] ?? 0, dead: s.tally["why:dead"] ?? 0 },
  /** False until everyone was looked at once. */ counted: s.asOf !== undefined, asOf: s.asOf ?? null, working: s.work ? { done: s.work.seen, total: s.work.total } : null, problem: s.problem ?? null, changedAt: s.at,
});
export const list = internalQuery({
  args: who,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), all = await ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", team._id).eq("deletedAt", undefined)).take(500);
    return (await Promise.all(all.map(async (s) => ({ ...shape(s), uses: s.watchers.length + (await busy(ctx, s)).filter((c) => !OVER.has(c.state)).length })))).sort((x, y) => y.changedAt - x.changedAt);
  },
});
export const get = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), s = await segmentOf(ctx, team._id, a.id), u = await ctx.db.get(s.editedBy); return { ...shape(s), filter: JSON.parse(s.filter) as AnyFilter, changedBy: u ? u.name || u.email : null }; },
});
/** Campaigns and automations that use it. Until none does, it can't be deleted. */
export const uses = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), s = await segmentOf(ctx, team._id, a.id); return { campaigns: (await busy(ctx, s)).map((c) => ({ id: c._id, name: c.name, state: c.state, at: c.sendAt ?? c.at, inUse: !OVER.has(c.state) })), automations: s.watchers }; },
});
export const size = internalQuery({
  args: { ...who, id: v.string() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), s = await segmentOf(ctx, team._id, a.id); return (await ctx.db.query("segmentSizes").withIndex("by_day", (q) => q.eq("segment", s._id).gte("day", new Date(Date.now() - 90 * DAY).toISOString().slice(0, 10))).take(100)).map(({ day, people, may }) => ({ day, people, may })); },
});
export const ofPerson = internalQuery({
  args: { ...who, person: v.string() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), rows = (await ctx.db.query("segmentPeople").withIndex("by_of", (q) => q.eq("team", team._id).eq("person", a.person)).take(200)).filter((r) => r.in); return (await Promise.all(rows.map(async (r) => { const s = await ctx.db.get(r.segment); return s && !s.deletedAt ? [{ id: s._id, name: s.name, kind: s.kind, since: r.at }] : []; }))).flat(); },
});

const named = (s: string) => text(s, "The name", 100);
/** Checks a filter against the CRM's fields, since only it knows them. */
async function checked(crm: Crm, raw: unknown) {
  const f = anyFilterOf(raw), all = flat(f).filter((r) => !isDid(r));
  if (all.length) fitsAny(await crm.fields("person"), all.some((r) => !isDid(r) && r.field.startsWith("company.")) ? await crm.fields("company") : [], f);
  return f;
}
export const create = internalAction({
  args: { ...write, name: v.string(), kind: segmentKind, filter: v.optional(v.any()), /** People to start with, at most 500. */ people: v.optional(v.array(v.string())) },
  handler: async (ctx, a): Promise<{ id: Id<"segments"> }> => {
    const { crm, team, user } = await enter(ctx, a, true), filter = a.kind === "live" ? await checked(crm, a.filter ?? { match: "all", rules: [] }) : { match: "all", rules: [] };
    const id: Id<"segments"> = await ctx.runMutation(internal.segments.made, { team, user: user!, name: named(a.name), kind: a.kind, filter: JSON.stringify(filter) });
    if (a.people?.length) await put(ctx, crm, team, id, a.people);
    return { id };
  },
});
export const made = internalMutation({
  args: { team: v.id("teams"), user: v.id("users"), name: v.string(), kind: segmentKind, filter: v.string() },
  handler: async (ctx, a) => {
    if ((await ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", a.team).eq("deletedAt", undefined)).take(500)).length >= 500) fail("invalid", "A team can have 500 segments. Delete some you don’t use.");
    const now = Date.now(), id = await ctx.db.insert("segments", { team: a.team, name: a.name, kind: a.kind, filter: a.filter, tally: {}, watchers: [], next: now + DAY, by: a.user, editedBy: a.user, at: now, ...(a.kind === "fixed" ? { asOf: now } : {}) });
    if (a.kind === "live") await begin(ctx, (await ctx.db.get(id))!);
    return id;
  },
});
/** Changes who is in a live segment. Everyone is looked at again. */
export const save = internalAction({
  args: { ...write, id: v.string(), filter: v.any() },
  handler: async (ctx, a): Promise<null> => { const { crm, team, user } = await enter(ctx, a, true); await ctx.runMutation(internal.segments.changed, { team, user: user!, id: a.id, filter: JSON.stringify(await checked(crm, a.filter)) }); return null; },
});
export const changed = internalMutation({
  args: { team: v.id("teams"), user: v.id("users"), id: v.string(), filter: v.string() },
  handler: async (ctx, a) => {
    const s = await segmentOf(ctx, a.team, a.id);
    if (s.kind === "fixed") fail("invalid", "This segment has only the people you put in.");
    if (s.filter === a.filter) return null;
    await settled(ctx, s);
    // An admin turned on what happens to whoever joins.
    if (s.watchers.length) await roleIn(ctx, (await ctx.db.get(a.user))!, a.team, "admin");
    await ctx.db.patch(s._id, { filter: a.filter, editedBy: a.user, at: Date.now() });
    await begin(ctx, { ...s, filter: a.filter }, true);
    return null;
  },
});
export const rename = internalMutation({ args: { ...write, id: v.string(), name: v.string() }, handler: async (ctx, a) => { const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = await segmentOf(ctx, team._id, a.id); await ctx.db.patch(s._id, { name: named(a.name), editedBy: user._id, at: Date.now() }); return null; } });
/** Looks again now, such as when someone opens it. At most once in five minutes. */
export const refresh = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => { const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = await segmentOf(ctx, team._id, a.id); if ((s.asOf ?? 0) < Date.now() - 5 * MINUTE || s.problem) await begin(ctx, s); return null; },
});
export const remove = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = await segmentOf(ctx, team._id, a.id), used = (await busy(ctx, s)).filter((c) => !OVER.has(c.state)).length, n = s.watchers.length;
    if (used || n) fail("in_use", `${[n && `${n} automation${n === 1 ? "" : "s"}`, used && `${used} campaign${used === 1 ? "" : "s"}`].filter(Boolean).join(" and ")} ${n + used === 1 ? "uses" : "use"} it. Take it out of ${n + used === 1 ? "that" : "those"} first.`);
    await ctx.db.patch(s._id, { deletedAt: Date.now(), work: undefined, next: NEVER });
    await ctx.scheduler.runAfter(0, internal.segments.tidy, { id: s._id });
    await note(ctx, "segment.deleted", { team: team._id, user: user._id });
    return null;
  },
});
/** `fixed` makes a copy that keeps the people who are in it now. */
export const copy = internalMutation({
  args: { ...write, id: v.string(), fixed: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ id: Id<"segments"> }> => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = await segmentOf(ctx, team._id, a.id), kind = a.fixed ? "fixed" as const : s.kind;
    const id: Id<"segments"> = await ctx.runMutation(internal.segments.made, { team: team._id, user: user._id, name: `${s.name.slice(0, 90)} copy`, kind, filter: kind === "fixed" ? JSON.stringify({ match: "all", rules: [] }) : s.filter });
    await ctx.scheduler.runAfter(0, internal.segments.copyPiece, { from: s._id, to: id, all: kind === "fixed", cursor: null });
    return { id };
  },
});
export const copyPiece = internalMutation({
  args: { from: v.id("segments"), to: v.id("segments"), all: v.boolean(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a): Promise<null> => {
    const to = await ctx.db.get(a.to), p = await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", a.from)).paginate({ cursor: a.cursor, numItems: 200 });
    if (!to || to.deletedAt) return null;
    const c = changer(ctx, to);
    for (const r of p.page) { const hand = a.all ? (r.in ? "in" as const : undefined) : r.hand; if (hand) await c.place(await rowOf(ctx, to._id, r.person), { seen: r, hand }); }
    await c.done();
    if (!p.isDone) await ctx.scheduler.runAfter(0, internal.segments.copyPiece, { ...a, cursor: p.continueCursor });
    return null;
  },
});
export const addPeople = internalAction({ args: { ...write, id: v.string(), people: v.array(v.string()) }, handler: async (ctx, a): Promise<{ added: number }> => { const { crm, team } = await enter(ctx, a, true); await ctx.runQuery(internal.segments.mayChange, { team, id: a.id }); return await put(ctx, crm, team, a.id, a.people); } });
/** From a live segment they stay out, whatever the filter says, until someone adds them again. */
export const removePeople = internalMutation({
  args: { ...write, id: v.string(), people: v.array(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), s = await segmentOf(ctx, team._id, a.id), c = changer(ctx, s);
    await settled(ctx, s);
    if (a.people.length > MOST) fail("invalid", `Take out ${MOST} people at a time.`);
    let removed = 0;
    for (const person of new Set(a.people)) { const r = await rowOf(ctx, s._id, person); if (r?.in) { removed++; await c.place(r, s.kind === "fixed" ? { drop: true } : { hand: "out" }); } }
    await c.done();
    return { removed };
  },
});

export const page = internalQuery({
  args: { ...who, id: v.string(), cursor: v.union(v.string(), v.null()), most: v.number() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), s = await segmentOf(ctx, team._id, a.id), p = await ctx.db.query("segmentPeople").withIndex("by_in", (q) => q.eq("segment", s._id).eq("in", true)).order("desc").paginate({ cursor: a.cursor, numItems: a.most }); return { rows: p.page.map((r) => ({ person: r.person, why: r.why, hand: r.hand === "in", since: r.at })), next: p.isDone ? null : p.continueCursor, total: s.tally.all ?? 0 }; },
});
export type Member = Shown & { /** "" when they can be emailed. */ why: string; /** Put in by a person. */ hand: boolean; since: number };
/** The newest members first. Someone who was just deleted from the CRM is left out, so a page can be a little short. */
export const people = internalAction({
  args: { ...who, id: v.string(), cursor: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ items: Member[]; next: string | null; total: number }> => {
    const { crm, team } = await enter(ctx, a, false), p = await ctx.runQuery(internal.segments.page, { token: a.token, team: a.team, id: a.id, cursor: a.cursor ?? null, most: Math.min(Math.max(Math.round(a.limit ?? 50) || 50, 1), 200) });
    const [items, names] = p.rows.length ? await Promise.all([crm.get("person", p.rows.map((r) => r.person)), ctx.runQuery(internal.crm.people, { team })]) : [[], []], by = new Map(p.rows.map((r) => [r.person, r]));
    return { items: items.map((i) => { const { why, hand, since } = by.get(i.id)!; return { ...i, ownerName: i.values.owner ? (names.find((x) => x.id === i.values.owner)?.name ?? "Someone who left") : null, why, hand, since }; }), next: p.next, total: p.total };
  },
});
/** The people as CSV, 200 at a time. The first piece has the column names. */
export const exportPiece = internalAction({
  args: { ...who, id: v.string(), columns: v.array(v.string()), cursor: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ csv: string; next: string | null; total: number }> => {
    const { crm, team } = await enter(ctx, a, false), all = await crm.fields("person"), cols = a.columns.map((k) => all.find((f) => f.key === k)).filter((f) => f !== undefined);
    if (!cols.length) fail("invalid", "Choose at least one column.");
    const p = await ctx.runQuery(internal.segments.page, { token: a.token, team: a.team, id: a.id, cursor: a.cursor ?? null, most: 200 }), items = p.rows.length ? await crm.get("person", p.rows.map((r) => r.person)) : [], names = Object.fromEntries((await ctx.runQuery(internal.crm.people, { team })).map((x) => [x.id, x.name]));
    return { csv: csv([...(a.cursor ? [] : [cols.map((f) => f.label)]), ...items.map((i) => cols.map((f) => textOf(f, i.values[f.key] as Value, names)))]), next: p.next, total: p.total };
  },
});
/** How many a filter would find, before it's saved. When that takes too long it says how many it found so far: `exact` is false. `may` is null when nobody was looked at one by one. */
export const count = internalAction({
  args: { ...who, filter: v.any() },
  handler: async (ctx, a): Promise<{ people: number; may: number | null; exact: boolean }> => {
    const { crm, team } = await enter(ctx, a, false), { ask, rest } = split(await checked(crm, a.filter)), now = Date.now();
    if (!rest) return { people: (await crm.list("person", { filter: ask, limit: 1 })).total, may: null, exact: true };
    let people = 0, may = 0, cursor: string | undefined;
    do {
      const p = await crm.list("person", { filter: ask, sort: OLDEST, limit: 200, cursor }), l = await judge(ctx, crm, team, rest, p.items, now);
      people += l.length;
      if (l.length) may += (await ctx.runQuery(internal.segments.states, { team, emails: l.map((i) => emailsOf(i)[0] ?? "") })).filter((s) => s.may).length;
      cursor = p.next ?? undefined;
    } while (cursor && Date.now() < now + 12_000);
    return { people, may, exact: !cursor };
  },
});
