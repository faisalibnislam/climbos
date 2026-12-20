// People, companies, deals, tasks and notes. They live in the CRM, so reading and changing them are actions.
// Every part that writes a record uses `addRecords`, `changeRecords` and `removeRecords` from here. They write the history, meet new email addresses, and keep the CRM's own message about the change from being written twice.
import { idIn, NONE, OPS, type Change, type Choice, type Crm, type Field, type Filter, type Item, type Kind, type New, type Page, type Query, type Rule, type Value, type Values } from "@climbos/crm";
import { csv, proper, textOf, type Person } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx } from "./_generated/server";
import { note } from "./access";
import { addressOf, choose, meet } from "./consent";
import { enter, openCrm } from "./crmLink";
import { happen, type Happening } from "./happenings";
import { fail, isEmail, MINUTE, normEmail, text } from "./lib";
import { heardWhat } from "./tables/crm";
import { recordKind } from "./tables/shared";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, MOST = 500;
const values = v.record(v.string(), v.any()), about = v.optional(v.array(v.object({ kind: recordKind, id: v.string() }))), pair = v.union(v.literal("person"), v.literal("company"));
export type Shown = Item & { /** The name behind `values.owner`. */ ownerName: string | null };
export type Undo = { id: string; was: Values; now: Values }[];
type Failed = { id: string; why: string }[];

// Small helpers

export function codeOf(e: unknown): { code: string; message: string } | null {
  let d = (e as { data?: unknown }).data;
  // An error that passed through another function can arrive as text.
  for (let i = 0; i < 3 && typeof d === "string"; i++) try { d = JSON.parse(d); } catch { return null; }
  return d && typeof d === "object" && "code" in d && "message" in d ? (d as { code: string; message: string }) : null;
}
/** The CRM itself is out of reach, so trying the next record is no use. */
export const isDown = (e: unknown) => ["crm_offline", "crm_refused", "no_crm"].includes(codeOf(e)?.code ?? "");
const groups = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
/** As it's written: a record is its id. */
export const bare = (x: Value | undefined): Value => x && typeof x === "object" && !Array.isArray(x) && "title" in x ? x.id : (x ?? null);
export const isBlank = (x: Value | undefined) => x === null || x === undefined || x === "" || (Array.isArray(x) && !x.length);
export const alike = (a: Value | undefined, b: Value | undefined) => {
  if (isBlank(a) || isBlank(b)) return (isBlank(a) || a === false) && (isBlank(b) || b === false);
  const flat = (x: Value | undefined) => { const y = bare(x); return JSON.stringify(y && typeof y === "object" && !Array.isArray(y) ? Object.entries(y).sort(([p], [q]) => p.localeCompare(q)) : y); };
  return flat(a) === flat(b);
};
const idsOf = (list: string[]) => { const ids = [...new Set(list)]; if (!ids.length) fail("invalid", "Choose at least one record."); if (ids.length > MOST) fail("invalid", `Change ${MOST} records at a time.`); if (ids.some((i) => !/^[\w-]{1,64}$/.test(i))) fail("not_found", "That record isn’t there any more."); return ids; };
const isGroup = (f: Filter["rules"][number]): f is Filter => "rules" in f;

/** A filter from outside, checked so the CRM can always read it. */
export function filterOf(raw: unknown): Filter {
  let n = 0;
  const bad = (): never => fail("invalid", "That filter can’t be read."), walk = (x: unknown, deep: number): Filter => {
    const f = x as Filter;
    if (!f || typeof f !== "object" || !["all", "any"].includes(f.match) || !Array.isArray(f.rules) || deep > 4) return bad();
    return { match: f.match, rules: f.rules.map((r): Rule | Filter => {
      if (++n > 100) return fail("invalid", "Use 100 rules or fewer.");
      if (r && typeof r === "object" && "rules" in r) return walk(r, deep + 1);
      if (!r || typeof r.field !== "string" || r.field.length > 100 || !Object.values(OPS).some((o) => (o as readonly string[]).includes(r.op))) return bad();
      const x = r.value, whole = ["empty", "filled"].includes(r.op);
      if (!whole && (Array.isArray(x) ? x.length > 500 || x.some((y) => typeof y !== "string" || y.length > 500) : !["string", "number", "boolean"].includes(typeof x) || String(x).length > 500)) return bad();
      if (["any", "none"].includes(r.op) !== Array.isArray(x) && !whole) return bad();
      if ((["before", "after"].includes(r.op) && !Number.isFinite(Date.parse(String(x)))) || (["more", "less", "past", "next"].includes(r.op) && !(Number.isFinite(Number(x)) && String(x).trim() && Math.abs(Number(x)) < 1e12)) || (["past", "next"].includes(r.op) && Math.abs(Number(x)) > 36_500)) return bad();
      return { field: r.field, op: r.op, ...(whole ? {} : { value: x }) };
    }) };
  };
  return raw === undefined || raw === null ? NONE : walk(raw, 1);
}
/** Each rule needs a field this kind has, with an operator that fits it. */
export function fits(fields: Field[], f: Filter) {
  for (const r of f.rules) if (isGroup(r)) fits(fields, r); else { const x = fields.find((y) => y.key === r.field); if (!x) fail("invalid", "The filter uses a field that isn’t there any more."); if (!(OPS[x.type] as readonly string[]).includes(r.op)) fail("invalid", `${x.label} can’t be filtered that way.`); }
}

/** Values from a screen or a program, checked against their fields. Only someone in the team may own a record. */
export function clean(fields: Field[], raw: Values, people: Person[]): Values {
  const out: Values = {};
  for (const [k, x] of Object.entries(raw)) {
    const f = fields.find((y) => y.key === k);
    if (!f) fail("invalid", `There’s no field called ${k.slice(0, 60)}.`);
    if (f.fixed) fail("invalid", `${f.label} is filled in by itself.`);
    const r = proper(f, x, { people });
    if ("problem" in r) fail("invalid", r.problem);
    out[k] = r.value;
  }
  return out;
}

/** Who is in the team, for owners. */
export const people = internalQuery({
  args: { team: v.id("teams") },
  handler: async (ctx, a): Promise<Person[]> => { const l = await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", a.team)).take(500); return (await Promise.all(l.map((m) => ctx.db.get(m.user)))).flatMap((u) => u ? [{ id: u._id as string, name: u.name || u.email, email: u.email }] : []); },
});
const shown = (items: Item[], team: Person[]): Shown[] => items.map((i) => ({ ...i, ownerName: i.values.owner ? (team.find((p) => p.id === i.values.owner)?.name ?? "Someone who left") : null }));

// History

/** The person, company and deal a record belongs to. A task about several people counts for the first. */
export const belongs = (i: Item) => {
  const first = (k: Kind) => i.kind === k ? i.id : (i.about.find((a) => a.kind === k)?.id ?? (k === "person" && i.kind === "deal" ? idIn(i.values.person) : k === "company" && (i.kind === "deal" || i.kind === "person") ? idIn(i.values.company) : null)) ?? undefined;
  return { person: first("person"), company: first("company"), deal: first("deal") };
};
const THING: Record<Kind, string> = { person: "person", company: "company", deal: "deal", task: "task", note: "note" };
const label = (f: Field | undefined, x: Value | undefined) => f ? textOf(f, x).slice(0, 200) : "";
type Extra = { data?: Record<string, unknown>; about?: string; by?: Id<"users">; at?: number };
export const addedLine = (i: Item, fields: Field[], o: Extra = {}): Happening => ({
  kind: `${i.kind}.added`, key: `added:${i.id}`, title: i.kind === "note" ? `Wrote a note: ${i.title}` : i.kind === "task" ? `Added a task: ${i.title}` : `Added ${i.title}`, ...belongs(i), ...(i.kind === "person" && (i.values.emails as string[])[0] ? { email: (i.values.emails as string[])[0] } : {}),
  ...o, data: { record: i.id, ...(i.kind === "note" ? { text: String(i.values.body ?? "").slice(0, 2000) } : i.kind === "task" ? { due: i.values.due ?? null } : i.kind === "deal" ? { stage: i.values.stage ?? null, stageLabel: label(fields.find((f) => f.key === "stage"), i.values.stage) } : {}), ...o.data },
});
/** What to write about a change: a deal's move and a finished task on their own, everything else in one line. `was` is null when nobody knows the old values. */
export function changeLines(i: Item, was: Values | null, keys: string[], fields: Field[], key: string, o: Extra = {}): Happening[] {
  const out: Happening[] = [], base = { ...belongs(i), ...o }, diff = keys.filter((k) => fields.some((f) => f.key === k && !f.fixed) && (!was || !alike(was[k], i.values[k])));
  if (i.kind === "deal" && diff.includes("stage")) {
    const f = fields.find((x) => x.key === "stage"), from = was ? (was.stage ?? null) : null, to = i.values.stage ?? null;
    out.push({ ...base, kind: "deal.moved", key: `${key}:moved`, title: `Moved ${i.title}${from ? ` from ${label(f, from)}` : ""} to ${label(f, to) || "no stage"}`, about: to === null ? undefined : String(to), data: { record: i.id, from, to, fromLabel: label(f, from), toLabel: label(f, to), amount: i.values.amount ?? null, ...o.data } });
  }
  if (i.kind === "task") { if (diff.includes("status") && i.values.status === "DONE") out.push({ ...base, kind: "task.done", key: `${key}:done`, title: `Finished ${i.title}`, data: { record: i.id, ...o.data } }); return out; }
  if (i.kind === "note") return out;
  const rest = diff.filter((k) => !(i.kind === "deal" && k === "stage")).map((k) => ({ k, f: fields.find((x) => x.key === k)! }));
  if (rest.length) out.push({
    ...base, kind: `${i.kind}.changed`, key: `${key}:changed`, title: rest.length === 1 ? `Changed ${rest[0]!.f.label}` : `Changed ${rest.length} fields`,
    data: { record: i.id, fields: rest.map((r) => r.k).slice(0, 60), changes: rest.slice(0, 10).map(({ k, f }) => ({ label: f.label.slice(0, 60), from: f.type === "member" || !was ? null : label(f, was[k]), to: f.type === "member" ? null : label(f, i.values[k]) })), ...o.data },
  });
  return out;
}

/** Saves what a change means here: the history, and the addresses of people. Never turns "stopped" into anything else. */
export const wrote = internalMutation({
  args: { team: v.id("teams"), by: v.optional(v.id("users")), kind: recordKind, ids: v.array(v.string()), happened: v.array(v.any()), meets: v.array(v.object({ email: v.string(), person: v.string() })), source: v.string(), agreed: v.optional(v.string()) },
  handler: async (ctx, a) => {
    // Long texts are left out of the history rather than stopping the change that was already made.
    for (const h of a.happened as Happening[]) await happen(ctx, a.team, { ...h, data: JSON.stringify(h.data ?? {}).length > 7900 ? { record: h.data?.record, ...(h.data?.import ? { import: h.data.import } : {}) } : h.data, by: h.by ?? a.by });
    for (const m of a.meets) if (isEmail(normEmail(m.email))) {
      await meet(ctx, a.team, m.email, a.source, m.person);
      if (a.agreed && (await addressOf(ctx, a.team, m.email))?.state !== "stopped") await choose(ctx, a.team, m.email, "agreed", a.agreed, { by: a.by, person: m.person });
    }
    return null;
  },
});
/** Says which changes are about to be made, so the CRM's message about them is known when it comes back. Call it before writing. */
export const expecting = internalMutation({
  args: { team: v.id("teams"), list: v.array(v.object({ record: v.string(), what: heardWhat, fields: v.optional(v.array(v.string())) })) },
  handler: async (ctx, a) => { for (const w of a.list) await ctx.db.insert("crmWrites", { team: a.team, record: w.record, what: w.what, fields: w.fields ?? [], until: Date.now() + (w.fields?.[0] === "*" ? 2 : 10) * MINUTE }); return null; },
});

// Writing, for every part

/** Who is writing, and how the history tells it. */
export type Writer = { team: Id<"teams">; by?: Id<"users">; /** Where new addresses come from, for a person to read. */ source?: string; /** How they agreed to email. */ agreed?: string; /** Added to every line of history. */ extra?: Extra };
const emailsOf = (i: Item) => i.kind === "person" ? ((i.values.emails as string[]) ?? []).map((email) => ({ email, person: i.id })) : [];

/** Makes records. Give each an id to make a retry safe: one that exists already is answered as it is. */
export async function addRecords(ctx: ActionCtx, crm: Crm, w: Writer, kind: Kind, list: New[]): Promise<Item[]> {
  const fields = await crm.fields(kind), owned = fields.some((f) => f.key === "owner"), out: Item[] = [];
  for (const g of groups(list, 60)) {
    const news = g.map((n) => ({ ...n, id: n.id ?? crypto.randomUUID(), values: owned && n.values.owner === undefined && w.by ? { ...n.values, owner: w.by as string } : n.values }));
    await ctx.runMutation(internal.crm.expecting, { team: w.team, list: news.map((n) => ({ record: n.id, what: "created" as const })) });
    const made = await crm.create(kind, news).catch(async (e) => { if (codeOf(e)?.code !== "crm_duplicate") throw e; const there = await crm.get(kind, news.map((n) => n.id)); if (there.length === news.length) return there; throw e; });
    await ctx.runMutation(internal.crm.wrote, { team: w.team, by: w.by, kind, ids: made.map((i) => i.id), happened: made.map((i) => addedLine(i, fields, w.extra)), meets: made.flatMap(emailsOf), source: w.source ?? "Added in climbOS", agreed: w.agreed });
    out.push(...made);
  }
  return out;
}
/** Changes records, in pieces. One that fails doesn't stop the others. `undo` holds what was there and what was written. */
export async function changeRecords(ctx: ActionCtx, crm: Crm, w: Writer, kind: Kind, list: Change[]): Promise<{ items: Item[]; undo: Undo; failed: Failed }> {
  const [fields, olds] = [await crm.fields(kind), new Map((await crm.get(kind, list.map((c) => c.id))).map((i) => [i.id, i]))], failed: Failed = [], undo: Undo = [], done = new Map<string, Item>();
  const real = list.flatMap((c) => {
    const old = olds.get(c.id);
    if (!old) { failed.push({ id: c.id, why: "That record isn’t there any more." }); return []; }
    const only = Object.fromEntries(Object.entries(c.values).filter(([k, x]) => !alike(old.values[k], x)));
    if (!Object.keys(only).length && !c.about) { done.set(old.id, old); return []; }
    return [{ ...c, values: only }];
  });
  let down: unknown = null, first: unknown = null;
  for (const g of groups(real, 15)) {
    if (down) { failed.push(...g.map((c) => ({ id: c.id, why: codeOf(down)!.message }))); continue; }
    await ctx.runMutation(internal.crm.expecting, { team: w.team, list: g.flatMap((c) => { const k = Object.keys(c.values); return k.length ? [{ record: c.id, what: "updated" as const, fields: k.includes("firstName") || k.includes("lastName") ? [...k, "firstName", "lastName"] : k }] : []; }) });
    const made = await crm.change(kind, g).catch(async (e) => {
      first ??= e;
      if (isDown(e) || !codeOf(e)) { if (!codeOf(e)) throw e; down = e; failed.push(...g.map((c) => ({ id: c.id, why: codeOf(e)!.message }))); return []; }
      // One of them is wrong. Setting the same values again does no harm, so each goes by itself.
      const one: Item[] = [];
      for (const c of g) await crm.change(kind, [c]).then((r) => one.push(...r), (x) => { if (!codeOf(x)) throw x; failed.push({ id: c.id, why: codeOf(x)!.message }); });
      return one;
    });
    const happened = made.flatMap((i) => {
      const old = olds.get(i.id)!, keys = Object.keys(g.find((c) => c.id === i.id)!.values);
      undo.push({ id: i.id, was: Object.fromEntries(keys.map((k) => [k, bare(old.values[k])])), now: Object.fromEntries(keys.map((k) => [k, bare(i.values[k])])) });
      done.set(i.id, i);
      return changeLines(i, old.values, keys, fields, `own:${crypto.randomUUID()}`, w.extra);
    });
    const meets = made.flatMap((i) => emailsOf(i).filter((m) => !((olds.get(i.id)!.values.emails as string[]) ?? []).includes(m.email)));
    if (made.length) await ctx.runMutation(internal.crm.wrote, { team: w.team, by: w.by, kind, ids: made.map((i) => i.id), happened, meets, source: w.source ?? "Added in climbOS", agreed: w.agreed });
  }
  if (list.length === 1 && first) throw first;
  return { items: list.flatMap((c) => done.get(c.id) ?? []), undo, failed };
}
/** To the bin. */
export async function removeRecords(ctx: ActionCtx, crm: Crm, w: Writer, kind: Kind, ids: string[]): Promise<number> {
  const items = await crm.get(kind, ids);
  for (const g of groups(items, 60)) {
    await ctx.runMutation(internal.crm.expecting, { team: w.team, list: g.map((i) => ({ record: i.id, what: "deleted" as const })) });
    await crm.remove(kind, g.map((i) => i.id));
    await ctx.runMutation(internal.crm.wrote, { team: w.team, by: w.by, kind, ids: g.map((i) => i.id), meets: [], source: "", happened: g.map((i): Happening => ({ kind: "record.removed", key: `own:${crypto.randomUUID()}`, title: `Moved the ${THING[kind]} ${i.title} to the bin`, ...belongs(i), ...w.extra, data: { record: i.id, kind, ...w.extra?.data } })) });
  }
  return items.length;
}

// What the web may ask for: reading

export const fields = internalAction({ args: { ...who, kind: recordKind }, handler: async (ctx, a): Promise<Field[]> => await (await enter(ctx, a, false)).crm.fields(a.kind) });

const query = v.object({ filter: v.optional(v.any()), sort: v.optional(v.union(v.object({ field: v.string(), down: v.boolean() }), v.null())), search: v.optional(v.string()), cursor: v.optional(v.string()), limit: v.optional(v.number()), about: v.optional(v.string()), deleted: v.optional(v.boolean()) });
async function queryOf(crm: Crm, kind: Kind, q: typeof query.type): Promise<Query> {
  const filter = filterOf(q.filter);
  if (filter.rules.length) fits(await crm.fields(kind), filter);
  if (q.about && !/^[\w-]{1,64}$/.test(q.about)) fail("invalid", "That record isn’t there any more.");
  return { filter, sort: q.sort ?? undefined, search: q.search?.slice(0, 200), cursor: q.cursor, limit: Math.min(Math.max(Math.round(q.limit ?? 50) || 50, 1), 200), about: q.about, deleted: q.deleted };
}
export const list = internalAction({
  args: { ...who, kind: recordKind, query: v.optional(query) },
  handler: async (ctx, a): Promise<Omit<Page, "items"> & { items: Shown[] }> => {
    const { crm, team } = await enter(ctx, a, false), q = await queryOf(crm, a.kind, a.query ?? {}), [page, names] = await Promise.all([crm.list(a.kind, q), ctx.runQuery(internal.crm.people, { team })]);
    return { ...page, items: shown(page.items, names) };
  },
});
type Agreement = { email: string; state: "agreed" | "unknown" | "stopped"; source: string; at: number | null; without: string[]; dead: "bounced" | "complained" | null };
/** One record, with what each of a person's addresses agreed to. */
export const get = internalAction({
  args: { ...who, kind: recordKind, id: v.string() },
  handler: async (ctx, a): Promise<{ item: Shown; consent: Agreement[] }> => {
    const { crm, team } = await enter(ctx, a, false), [[item], names] = await Promise.all([crm.get(a.kind, idsOf([a.id])), ctx.runQuery(internal.crm.people, { team })]);
    if (!item) fail("not_found", `That ${THING[a.kind]} isn’t there any more. Look in the bin.`);
    return { item: shown([item], names)[0]!, consent: item.kind === "person" ? await ctx.runQuery(internal.consent.get, { token: a.token, team, emails: (item.values.emails as string[]) ?? [] }) : [] };
  },
});
/** How many records each choice has, and what they add up to. For the deal board: by "stage", sum "amount". */
export const totals = internalAction({
  args: { ...who, kind: recordKind, by: v.string(), sum: v.optional(v.string()), filter: v.optional(v.any()) },
  handler: async (ctx, a): Promise<{ value: string | null; count: number; sum: number }[]> => { const { crm } = await enter(ctx, a, false), { filter } = await queryOf(crm, a.kind, { filter: a.filter }); return await crm.totals(a.kind, a.by, a.sum, filter); },
});
/** People, companies and deals by a few letters, up to five of each. */
export const search = internalAction({
  args: { ...who, text: v.string() },
  handler: async (ctx, a): Promise<{ kind: Kind; id: string; title: string; /** A second fact: an address, a website, an amount. */ note: string }[]> => {
    const { crm } = await enter(ctx, a, false), words = a.text.trim().slice(0, 200);
    if (words.length < 2) return [];
    const found = await Promise.all((["person", "company", "deal"] as const).map((k) => crm.list(k, { search: words, limit: 5 })));
    const money = (x: Value | undefined) => x && typeof x === "object" && "amount" in x ? new Intl.NumberFormat("en", { style: "currency", currency: x.currency, maximumFractionDigits: 0 }).format(x.amount) : "", titled = (x: Value | undefined) => x && typeof x === "object" && "title" in x ? x.title : "";
    return found.flatMap((p) => p.items.map((i) => ({ kind: i.kind, id: i.id, title: i.title, note: [i.kind === "person" ? titled(i.values.company) : i.kind === "deal" ? titled(i.values.company) : "", i.kind === "person" ? ((i.values.emails as string[])[0] ?? "") : i.kind === "company" ? String(i.values.website ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") : money(i.values.amount)].filter(Boolean).join(" · ") })));
  },
});
/** The next piece of a list as CSV. The first has the column names. Ask again with `next` until it is null and put the pieces together. */
export const exportPiece = internalAction({
  args: { ...who, kind: recordKind, columns: v.array(v.string()), filter: v.optional(v.any()), sort: v.optional(v.object({ field: v.string(), down: v.boolean() })), search: v.optional(v.string()), cursor: v.optional(v.string()), /** Only these, at most 500, instead of a filter. */ ids: v.optional(v.array(v.string())) },
  handler: async (ctx, a): Promise<{ csv: string; next: string | null; count: number; total: number }> => {
    const { crm, team } = await enter(ctx, a, false), all = await crm.fields(a.kind), cols = a.columns.map((k) => all.find((f) => f.key === k)).filter((f) => f !== undefined);
    if (!cols.length) fail("invalid", "Choose at least one column.");
    const page = a.ids ? await crm.get(a.kind, idsOf(a.ids)).then((items) => ({ items, next: null, total: items.length })) : await crm.list(a.kind, await queryOf(crm, a.kind, { filter: a.filter, sort: a.sort, search: a.search, cursor: a.cursor, limit: 200 }));
    const names = Object.fromEntries((await ctx.runQuery(internal.crm.people, { team })).map((p) => [p.id, p.name]));
    return { csv: csv([...(a.cursor ? [] : [cols.map((f) => f.label)]), ...page.items.map((i) => cols.map((f) => textOf(f, i.values[f.key], names)))]), next: page.next, count: page.items.length, total: page.total };
  },
});

// Changing

export const create = internalAction({
  args: { ...write, kind: recordKind, list: v.array(v.object({ values, about, /** A UUID of your own makes it safe to send again. */ id: v.optional(v.string()) })) },
  handler: async (ctx, a): Promise<Shown[]> => {
    if (!a.list.length || a.list.length > 100) fail("invalid", "Add between 1 and 100 records at a time. For more, use import.");
    if (a.list.some((n) => (n.id !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(n.id)) || (n.about?.length ?? 0) > 20)) fail("invalid", "Something in that request isn’t right.");
    const { crm, team, user } = await enter(ctx, a, true), [fs, names] = await Promise.all([crm.fields(a.kind), ctx.runQuery(internal.crm.people, { team })]);
    const news = a.list.map((n) => ({ ...n, values: clean(fs, n.values as Values, names) }));
    if (news.some((n) => Object.values(n.values).every((x) => isBlank(x) || x === false))) fail("invalid", "Fill in at least one field.");
    return shown(await addRecords(ctx, crm, { team, by: user, source: `Added by ${names.find((p) => p.id === user)?.name ?? "a teammate"}` }, a.kind, news), names);
  },
});
/** Changes up to 500 records. `undo` goes back to `crm.undo` as it is. */
export const change = internalAction({
  args: { ...write, kind: recordKind, list: v.array(v.object({ id: v.string(), values, about })) },
  handler: async (ctx, a): Promise<{ items: Shown[]; undo: Undo; failed: Failed }> => {
    if (idsOf(a.list.map((c) => c.id)).length !== a.list.length) fail("invalid", "The same record is in there twice.");
    const { crm, team, user } = await enter(ctx, a, true), [fs, names] = await Promise.all([crm.fields(a.kind), ctx.runQuery(internal.crm.people, { team })]);
    const r = await changeRecords(ctx, crm, { team, by: user, source: `Added by ${names.find((p) => p.id === user)?.name ?? "a teammate"}` }, a.kind, a.list.map((c) => ({ id: c.id, about: c.about?.slice(0, 20), values: clean(fs, c.values as Values, names) })));
    return { ...r, items: shown(r.items, names) };
  },
});
/** Puts old values back, each only where nobody changed it since. `kept` counts the values left alone. */
export async function putBack(ctx: ActionCtx, crm: Crm, w: Writer, kind: Kind, undo: Undo, names: Person[]) {
  const fs = await crm.fields(kind), now = new Map((await crm.get(kind, undo.map((u) => u.id))).map((i) => [i.id, i]));
  let kept = 0;
  const list = undo.flatMap((u): Change[] => {
    const i = now.get(u.id), back: Values = {};
    for (const k of Object.keys(u.was)) {
      const f = fs.find((x) => x.key === k), r = f && !f.fixed ? proper(f, u.was[k], { people: names }) : null;
      if (i && r && "value" in r && alike(i.values[k], u.now[k])) back[k] = r.value; else kept++;
    }
    return i && Object.keys(back).length ? [{ id: i.id, values: back }] : [];
  });
  if (!list.length) return { changed: 0, kept, failed: [] as Failed };
  const r = await changeRecords(ctx, crm, w, kind, list);
  return { changed: r.items.length, kept, failed: r.failed };
}
export const undo = internalAction({
  args: { ...write, kind: recordKind, undo: v.array(v.object({ id: v.string(), was: values, now: values })) },
  handler: async (ctx, a): Promise<{ changed: number; kept: number; failed: Failed }> => { idsOf(a.undo.map((u) => u.id)); const { crm, team, user } = await enter(ctx, a, true); return await putBack(ctx, crm, { team, by: user }, a.kind, a.undo as Undo, await ctx.runQuery(internal.crm.people, { team })); },
});

export const remove = internalAction({ args: { ...write, kind: recordKind, ids: v.array(v.string()) }, handler: async (ctx, a): Promise<{ removed: number }> => { const ids = idsOf(a.ids), { crm, team, user } = await enter(ctx, a, true); return { removed: await removeRecords(ctx, crm, { team, by: user }, a.kind, ids) }; } });
export const restore = internalAction({
  args: { ...write, kind: recordKind, ids: v.array(v.string()) },
  handler: async (ctx, a): Promise<{ restored: number }> => {
    const ids = idsOf(a.ids), { crm, team, user } = await enter(ctx, a, true), here = new Set((await crm.get(a.kind, ids)).map((i) => i.id)), gone = ids.filter((i) => !here.has(i)), kind = a.kind;
    if (!gone.length) return { restored: 0 };
    await ctx.runMutation(internal.crm.expecting, { team, list: gone.map((record) => ({ record, what: "restored" as const })) });
    await crm.restore(kind, gone);
    const back = await crm.get(kind, gone);
    if (!back.length) fail("not_found", "Those records aren’t in the bin any more.");
    for (const g of groups(back, 100)) await ctx.runMutation(internal.crm.wrote, { team, by: user, kind, ids: g.map((i) => i.id), meets: g.flatMap(emailsOf), source: "Added in climbOS", happened: kind === "task" || kind === "note" ? [] : g.map((i): Happening => ({ kind: `${kind}.changed`, key: `own:${crypto.randomUUID()}`, title: `Brought ${i.title} back from the bin`, ...belongs(i), data: { record: i.id, restored: true } })) });
    return { restored: back.length };
  },
});
/** Opens the CRM for what only the owner and admins may do, never a chat app. */
async function enterAdmin(ctx: ActionCtx, a: { token: string; team: Id<"teams"> }) {
  const w: { team: Id<"teams">; user?: Id<"users"> } = await ctx.runMutation(internal.crmLink.who, { ...a, write: true, admin: true });
  return { crm: await openCrm(ctx, w.team), team: w.team, user: w.user! };
}
/** For good: the records, their history, and what climbOS kept about a person. An address that stopped stays on the list of those never to email. */
export const erase = internalAction({
  args: { ...write, kind: recordKind, ids: v.array(v.string()) },
  handler: async (ctx, a): Promise<{ erased: number }> => {
    const ids = idsOf(a.ids), { crm, team, user } = await enterAdmin(ctx, { token: a.token, team: a.team }), left = new Set(ids), emails = new Set<string>();
    if (a.kind === "person") {
      const see = (l: Item[]) => { for (const i of l) if (left.delete(i.id)) for (const m of emailsOf(i)) emails.add(m.email); };
      see(await crm.get("person", ids));
      let cursor: string | undefined;
      for (let n = 0; left.size && n < 50; n++) { const p = await crm.list("person", { deleted: true, limit: 200, cursor }); see(p.items); if (!p.next) break; cursor = p.next; }
    }
    await ctx.runMutation(internal.crm.expecting, { team, list: ids.map((record) => ({ record, what: "destroyed" as const })) });
    await crm.erase(a.kind, ids);
    for (const g of groups(ids, 50)) await ctx.runMutation(internal.crm.forget, { team, kind: a.kind, ids: g, emails: [] });
    for (const g of groups([...emails], 50)) await ctx.runMutation(internal.crm.forget, { team, kind: "person", ids: [], emails: g });
    await ctx.runMutation(internal.crm.erased, { team, user });
    return { erased: ids.length };
  },
});
export const erased = internalMutation({ args: { team: v.id("teams"), user: v.id("users") }, handler: async (ctx, a) => { await note(ctx, "crm.erased", a); return null; } });
/** Erases what climbOS itself kept about erased records, a piece at a time. */
export const forget = internalMutation({
  args: { team: v.id("teams"), kind: recordKind, ids: v.array(v.string()), emails: v.array(v.string()) },
  handler: async (ctx, a) => {
    const PIECE = 300, team = a.team;
    const again = async (ids: string[], emails: string[]) => { if (ids.length || emails.length) await ctx.scheduler.runAfter(0, internal.crm.forget, { ...a, ids, emails }); return null; };
    /** A deal's own line stays with the deal, and a person's with the person. Only the link to the erased record goes. */
    const drop = async (h: Doc<"happenings">, by: "person" | "company" | "deal") => {
      const deals = h.kind.startsWith("deal.");
      if (by === "person" ? deals && h.deal : by === "company" ? h.person || h.deal : h.person && !deals) await ctx.db.patch(h._id, by === "person" ? { person: undefined, email: undefined } : { [by]: undefined });
      else await ctx.db.delete(h._id);
    };
    const address = async (x: Doc<"addresses">) => { if (x.state === "stopped" || x.dead === "complained") await ctx.db.patch(x._id, { state: "stopped", person: undefined, by: undefined, source: "Asked to get no more email", without: [] }); else await ctx.db.delete(x._id); };
    const wipe = async (r: Doc<"importRows">) => await ctx.db.patch(r._id, { cells: [], key: undefined, why: undefined, was: undefined, now: undefined, record: undefined, state: r.state === "waiting" || r.state === "fresh" || r.state === "known" ? "skipped" : r.state });
    const [id] = a.ids, [email] = a.emails;
    if (id) {
      const q = ctx.db.query("happenings"), k = a.kind;
      const rows = k === "person" ? await q.withIndex("by_person", (x) => x.eq("team", team).eq("person", id)).take(PIECE) : k === "company" ? await q.withIndex("by_company", (x) => x.eq("team", team).eq("company", id)).take(PIECE) : k === "deal" ? await q.withIndex("by_deal", (x) => x.eq("team", team).eq("deal", id)).take(PIECE) : [];
      for (const h of rows) await drop(h, k as "person");
      if (rows.length === PIECE) return await again(a.ids, a.emails);
      const more = new Set(a.emails);
      if (k === "person") for (const x of await ctx.db.query("addresses").withIndex("by_person", (x) => x.eq("team", team).eq("person", id)).take(100)) { more.add(x.email); await address(x); }
      for (const r of await ctx.db.query("importRows").withIndex("by_record", (x) => x.eq("team", team).eq("record", id)).take(50)) await wipe(r);
      if (k === "person") await ctx.scheduler.runAfter(0, internal.segments.person, { team, from: id, to: null });
      if (k === "person") await ctx.scheduler.runAfter(0, internal.automationRuns.person, { team, from: id, to: null });
      if (k === "person") await ctx.scheduler.runAfter(0, internal.partners.person, { team, from: id, to: null }); // form answers, meetings and invoices
      return await again(a.ids.slice(1), [...more]);
    }
    if (email) {
      const e = normEmail(email), x = await addressOf(ctx, team, e);
      // The address may belong to someone else by now.
      if (x?.person) return await again([], a.emails.slice(1));
      if (x) await address(x);
      const rows = await ctx.db.query("happenings").withIndex("by_email", (q) => q.eq("team", team).eq("email", e)).take(PIECE);
      for (const h of rows) if (h.person) await ctx.db.patch(h._id, { email: undefined }); else await drop(h, "person");
      if (rows.length === PIECE) return await again([], a.emails);
      for (const m of await ctx.db.query("imports").withIndex("by_team", (q) => q.eq("team", team)).order("desc").take(100)) if (!m.cleared) for (const r of await ctx.db.query("importRows").withIndex("by_key", (q) => q.eq("import", m._id).eq("key", e)).take(20)) await wipe(r);
      return await again([], a.emails.slice(1));
    }
    return null;
  },
});

// The team's own fields and the stages of a deal

/** Choices as the CRM takes them: known ones keep their value, new ones get one from their name. */
function choicesOf(list: { value?: string; label: string; color?: string }[], old: Choice[]): Choice[] {
  if (!list.length || list.length > 100) fail("invalid", "Add between 1 and 100 choices.");
  const used = new Set(list.map((c) => c.value).filter((x) => old.some((o) => o.value === x))), names = new Set<string>();
  return list.map((c) => {
    const name = text(c.label, "A choice’s name", 60), color = /^[a-z]{3,20}$/.test(c.color ?? "") ? c.color! : "gray";
    if (names.has(name.toLowerCase())) fail("invalid", `“${name}” is there twice.`);
    names.add(name.toLowerCase());
    if (old.some((o) => o.value === c.value)) return { value: c.value!, label: name, color };
    const stem = name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "_$1").slice(0, 50) || "CHOICE";
    let value = stem;
    for (let i = 2; used.has(value) || old.some((o) => o.value === value); i++) value = `${stem}_${i}`;
    used.add(value);
    return { value, label: name, color };
  });
}
const choices = v.optional(v.array(v.object({ value: v.optional(v.string()), label: v.string(), color: v.optional(v.string()) })));
const fieldType = v.union(...(["text", "long", "number", "money", "date", "time", "yes", "choice", "choices", "emails", "phones", "link", "place", "rating"] as const).map((t) => v.literal(t)));
export const addField = internalAction({
  args: { ...write, kind: recordKind, label: v.string(), type: fieldType, choices },
  handler: async (ctx, a): Promise<Field> => {
    const { crm } = await enterAdmin(ctx, { token: a.token, team: a.team }), name = text(a.label, "The name", 60), fs = await crm.fields(a.kind), pick = a.type === "choice" || a.type === "choices";
    if (fs.some((f) => f.label.toLowerCase() === name.toLowerCase())) fail("invalid", `There’s already a field called ${name}.`);
    if (fs.filter((f) => f.custom).length >= 100) fail("invalid", "A kind of record can have 100 fields of your own.");
    return await crm.addField(a.kind, { label: name, type: a.type, ...(pick ? { choices: choicesOf(a.choices ?? [], []) } : {}) });
  },
});
/** Renames a field of the team's own, or changes its choices or the stages of a deal. `choices` is the whole list, in order. One that is in use can't go. */
export const changeField = internalAction({
  args: { ...write, kind: recordKind, key: v.string(), label: v.optional(v.string()), choices },
  handler: async (ctx, a): Promise<Field> => {
    const { crm } = await enterAdmin(ctx, { token: a.token, team: a.team }), fs = await crm.fields(a.kind), f = fs.find((x) => x.key === a.key), stage = a.kind === "deal" && a.key === "stage";
    if (!f) fail("not_found", "That field isn’t there any more.");
    if (!f.custom && !(stage && a.label === undefined)) fail("invalid", "Only fields you added can be changed.");
    const name = a.label === undefined ? undefined : text(a.label, "The name", 60);
    if (name && fs.some((x) => x.key !== f.key && x.label.toLowerCase() === name.toLowerCase())) fail("invalid", `There’s already a field called ${name}.`);
    if (a.choices && !f.choices) fail("invalid", `${f.label} has no choices.`);
    const next = a.choices && choicesOf(a.choices, f.choices!), gone = next ? f.choices!.filter((c) => !next.some((n) => n.value === c.value)) : [];
    for (const c of gone) {
      const n = (await crm.list(a.kind, { filter: { match: "all", rules: [{ field: f.key, op: "any", value: [c.value] }] }, limit: 1 })).total;
      if (n) fail("invalid", `${n.toLocaleString("en")} ${n === 1 ? "record is" : "records are"} still in ${c.label}. Move ${n === 1 ? "it" : "them"} first.`);
    }
    return await crm.changeField(a.kind, a.key, { label: name, choices: next });
  },
});
/** Removes a field of the team's own, with everything written in it. */
export const removeField = internalAction({
  args: { ...write, kind: recordKind, key: v.string() },
  handler: async (ctx, a): Promise<null> => { const { crm } = await enterAdmin(ctx, { token: a.token, team: a.team }), f = (await crm.fields(a.kind)).find((x) => x.key === a.key); if (!f) fail("not_found", "That field isn’t there any more."); if (!f.custom) fail("invalid", "Only fields you added can be removed."); await crm.removeField(a.kind, a.key); return null; },
});

// Merging

/** Replies go to the team's own mailbox, which climbOS can't see. A person says so here: it shows in the history and stops the automations they are in. Once a minute is enough. */
export const replied = internalAction({
  args: { ...write, id: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const { crm, team, user } = await enter(ctx, a, true), [p] = await crm.get("person", [a.id]);
    if (!p) fail("not_found", "That person isn’t there any more.");
    await ctx.runMutation(internal.happenings.write, { team, list: [{ kind: "email.replied", title: "Replied to an email", key: `replied:${p.id}:${Math.floor(Date.now() / MINUTE)}`, person: p.id, email: (p.values.emails as string[])[0], by: user }] });
    return null;
  },
});
/** Folds up to 8 records into one, which keeps its own values and takes the others' where it has none. `values` are written over the result. Can't be undone. */
export const merge = internalAction({
  args: { ...write, kind: pair, keep: v.string(), others: v.array(v.string()), values: v.optional(values) },
  handler: async (ctx, a): Promise<Shown> => {
    const [keep] = idsOf([a.keep]), others = idsOf(a.others), { crm, team, user } = await enter(ctx, a, true), kind = a.kind;
    if (others.includes(keep!) || others.length > 8) fail("invalid", "Choose one to keep and up to 8 others to fold into it.");
    const [all, fs, names] = await Promise.all([crm.get(kind, [keep!, ...others]), crm.fields(kind), ctx.runQuery(internal.crm.people, { team })]), over = a.values ? clean(fs, a.values as Values, names) : {};
    if (all.length !== others.length + 1) fail("not_found", "One of these records isn’t there any more.");
    // The CRM points everything that belonged to the others at the one that stays, and tells us about each.
    const linked = await Promise.all((kind === "person" ? ["deal"] as const : ["person", "deal"] as const).map((k) => crm.list(k, { filter: { match: "all", rules: [{ field: kind, op: "any", value: others }] }, limit: 200 })));
    await ctx.runMutation(internal.crm.expecting, { team, list: [{ record: keep!, what: "updated" as const, fields: ["*"] }, ...others.flatMap((record) => (["updated", "deleted", "destroyed"] as const).map((what) => ({ record, what, fields: ["*"] }))), ...linked.flatMap((p) => p.items.map((i) => ({ record: i.id, what: "updated" as const, fields: [kind as string] })))] });
    let item = await crm.merge(kind, keep!, others);
    const gone = all.filter((i) => i.id !== keep);
    await ctx.runMutation(internal.crm.merged, { team, by: user!, kind, keep: keep!, others, emails: kind === "person" ? ((item.values.emails as string[]) ?? []).slice(0, 100) : [], happening: { kind: "record.merged", key: `merged:${crypto.randomUUID()}`, title: `Merged ${gone.map((i) => i.title).join(", ")} into ${item.title}`, ...belongs(item), data: { kind, record: keep, from: gone.map((i) => ({ id: i.id, title: i.title.slice(0, 200) })) } } satisfies Happening });
    const rest = Object.fromEntries(Object.entries(over).filter(([k, x]) => !alike(item.values[k], x)));
    if (Object.keys(rest).length) item = (await changeRecords(ctx, crm, { team, by: user }, kind, [{ id: keep!, values: rest }])).items[0]!;
    return shown([item], names)[0]!;
  },
});
/** Brings consent and history together on the one that stays. Agreeing belongs to an address, so it's never given to another one; stopping counts for the whole person. */
export const merged = internalMutation({
  args: { team: v.id("teams"), by: v.id("users"), kind: pair, keep: v.string(), others: v.array(v.string()), emails: v.array(v.string()), happening: v.any() },
  handler: async (ctx, a) => {
    const { team, keep } = a;
    if (a.kind === "person") {
      for (const e of a.emails) if (isEmail(normEmail(e))) await meet(ctx, team, e, "Added in climbOS", keep);
      const rows = new Map<string, Doc<"addresses">>();
      for (const id of [keep, ...a.others]) for (const x of await ctx.db.query("addresses").withIndex("by_person", (q) => q.eq("team", team).eq("person", id)).take(100)) rows.set(x._id, x);
      const all = [...rows.values()], without = [...new Set(all.flatMap((x) => x.without))], stopped = all.some((x) => x.state === "stopped");
      for (const x of all) {
        await ctx.db.patch(x._id, { person: keep, without });
        if (stopped) await choose(ctx, team, x.email, "stopped", "Stopped at another address of the same person", { by: a.by, person: keep });
      }
    }
    for (const id of [keep, ...a.others]) for (const r of await ctx.db.query("importRows").withIndex("by_record", (q) => q.eq("team", team).eq("record", id)).take(50)) if (r.state === "added") await ctx.db.patch(r._id, { state: "same" }); // undoing that import mustn't take a merged record away
    const look = await ctx.db.query("crmLooks").withIndex("by_team", (q) => q.eq("team", team).eq("kind", a.kind)).order("desc").filter((q) => q.eq(q.field("status"), "finished")).first(), gone = new Set(a.others);
    if (look) for (const id of a.others) {
      const at = await ctx.db.query("crmIn").withIndex("by_record", (q) => q.eq("look", look._id).eq("record", id)).first(), g = at && (await ctx.db.get(at.group)), left = g?.records.filter((r) => !gone.has(r)) ?? [];
      if (g?.state === "open") await ctx.db.patch(g._id, left.length > 1 ? { records: left } : { state: "merged" });
    }
    await happen(ctx, team, { ...(a.happening as Happening), by: a.by });
    await ctx.scheduler.runAfter(0, internal.crm.follow, { team, kind: a.kind, keep, others: a.others });
    if (a.kind === "person") for (const from of a.others) { await ctx.scheduler.runAfter(0, internal.partners.person, { team, from, to: keep }); await ctx.scheduler.runAfter(0, internal.segments.person, { team, from, to: keep }); } // form answers, meetings and invoices
    return null;
  },
});
/** Moves the history of merged records to the one that stays, a piece at a time. */
export const follow = internalMutation({
  args: { team: v.id("teams"), kind: pair, keep: v.string(), others: v.array(v.string()) },
  handler: async (ctx, a) => {
    const [id] = a.others, q = ctx.db.query("happenings");
    if (!id) return null;
    const rows = a.kind === "person" ? await q.withIndex("by_person", (x) => x.eq("team", a.team).eq("person", id)).take(300) : await q.withIndex("by_company", (x) => x.eq("team", a.team).eq("company", id)).take(300);
    for (const h of rows) await ctx.db.patch(h._id, { [a.kind]: a.keep });
    const others = rows.length < 300 ? a.others.slice(1) : a.others;
    if (others.length) await ctx.scheduler.runAfter(0, internal.crm.follow, { ...a, others });
    return null;
  },
});
