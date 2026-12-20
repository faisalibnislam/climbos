// Bringing people and companies in from a file, a paste or a sheet. The browser reads the file and sends rows. Here they are matched, checked, written in pieces, and can be undone for 30 days.
// Each row's record id and old values are saved before anything is written, so a piece that stops half-way is done again without doing a row twice.
import { domainOf, type Change, type Crm, type Field, type Item, type New, type Rule, type Values } from "@climbos/crm";
import { csv, dayFirstIn, match as matchColumns, MOST_COLUMNS, MOST_ROWS, rowOf, targets, type Person, type Row, type Target } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit } from "./access";
import { addressOf, choose } from "./consent";
import { addRecords, alike, bare, changeRecords, codeOf, isBlank, isDown, putBack, removeRecords, type Undo, type Writer } from "./crm";
import { enter, openCrm } from "./crmLink";
import { DAY, fail, HOUR, MINUTE, text } from "./lib";
import { importMode, rowState } from "./tables/crm";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, pair = v.union(v.literal("person"), v.literal("company"));
const matching = v.array(v.union(v.string(), v.null())), KEPT = 30 * DAY, CHECK = 200, PIECE = 50;
const NONE = { fresh: 0, known: 0, repeated: 0, bad: 0, added: 0, changed: 0, same: 0, skipped: 0, failed: 0, undone: 0, kept: 0 };
type Counts = typeof NONE;
type Import = Doc<"imports">;
const groups = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

export const shape = (m: Import) => ({
  id: m._id, kind: m.kind, name: m.name, columns: m.columns, total: m.total, loaded: m.loaded, status: m.status, doing: m.doing ?? null, /** Rows done in this step. */ done: Math.min(m.at, m.total), matching: m.matching ?? null, dayFirst: m.dayFirst ?? null, currency: m.currency ?? null,
  mode: m.mode ?? null, agreed: m.agreed ?? null, counts: m.counts, problem: m.problem ?? null, createdAt: m.createdAt, finishedAt: m.finishedAt ?? null, /** Null when it can't be undone. */ undoUntil: canUndo(m) ? (m.finishedAt ?? m.createdAt) + KEPT : null,
});
const canUndo = (m: Import) => !m.cleared && m.mode !== undefined && (m.status === "finished" || (m.status === "paused" && m.doing === "run")) && Date.now() < (m.finishedAt ?? m.createdAt) + KEPT;
async function importOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: Id<"imports">) { const m = await ctx.db.get(id); if (!m || m.team !== team) fail("not_found", "That import doesn’t exist."); return m; }
/** Sends the next piece on its way. Only the piece with the newest `turn` may save. */
async function go(ctx: MutationCtx, m: Import, after = 0) {
  const turn = m.turn + 1;
  await ctx.db.patch(m._id, { turn, flying: true, beat: Date.now() + after });
  await ctx.scheduler.runAfter(after, m.doing === "check" ? internal.imports.look : m.doing === "undo" ? internal.imports.unrun : internal.imports.run, { import: m._id, turn });
}

// Loading

export const create = internalMutation({
  args: { ...write, kind: pair, /** The file's name. */ name: v.string(), columns: v.array(v.string()), total: v.number(), /** Checks and starts by itself when the rows are in, for a program that asked the person already. */ auto: v.optional(v.object({ matching, mode: importMode, dayFirst: v.optional(v.boolean()) })) },
  handler: async (ctx, a): Promise<Id<"imports">> => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write");
    if (!a.columns.length || a.columns.length > MOST_COLUMNS) fail("invalid", `A file can have ${MOST_COLUMNS} columns.`);
    if (!Number.isInteger(a.total) || a.total < 1 || a.total > MOST_ROWS) fail("invalid", a.total > MOST_ROWS ? `A file can have ${MOST_ROWS.toLocaleString("en")} rows. Split it into smaller files.` : "There are no rows in it.");
    if (a.auto && a.auto.matching.length !== a.columns.length) fail("invalid", "Match every column, or leave it out.");
    await limit(ctx, `import:${team._id}`, 60, HOUR, "That’s a lot of imports. Wait an hour, then try again.");
    return await ctx.db.insert("imports", {
      team: team._id, kind: a.kind, by: user._id, name: text(a.name, "The file’s name", 200), columns: a.columns.map((c, i) => c.trim().slice(0, 200) || `Column ${i + 1}`), total: a.total, loaded: 0, status: "loading", counts: NONE, at: 0, turn: 0, flying: false, tries: 0, beat: Date.now(), createdAt: Date.now(),
      ...(a.auto ? { auto: true, mode: a.auto.mode, matching: a.auto.matching, dayFirst: a.auto.dayFirst } : {}),
    });
  },
});
/** Up to 500 rows, starting at row `from`. Sending the same piece again does no harm. Answers how many are in. */
export const addRows = internalMutation({
  args: { ...write, import: v.id("imports"), from: v.number(), rows: v.array(v.array(v.string())) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), m = await importOf(ctx, team._id, a.import);
    if (a.from < m.loaded) return { loaded: m.loaded };
    if (m.status !== "loading" || a.from !== m.loaded || !a.rows.length || a.rows.length > 500 || m.loaded + a.rows.length > m.total) fail("invalid", "These rows don’t follow the ones before. Start the import again.");
    for (const [i, r] of a.rows.entries()) {
      if (r.reduce((n, c) => n + c.length, 0) > 60_000) fail("invalid", `Row ${a.from + i + 1} holds too much text. Shorten it, then try again.`);
      await ctx.db.insert("importRows", { team: team._id, import: m._id, n: m.loaded + i, cells: m.columns.map((_, c) => r[c] ?? ""), state: "waiting" });
    }
    const loaded = m.loaded + a.rows.length, next = { loaded, beat: Date.now(), ...(loaded === m.total ? (m.auto ? { status: "working" as const, doing: "check" as const } : { status: "ready" as const }) : {}) };
    await ctx.db.patch(m._id, next);
    if (loaded === m.total && m.auto) await go(ctx, { ...m, ...next });
    return { loaded };
  },
});

// Matching and checking

export const top = internalQuery({ args: { ...who, import: v.id("imports") }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await importOf(ctx, team._id, a.import); return { import: m, rows: (await ctx.db.query("importRows").withIndex("by_n", (q) => q.eq("import", m._id)).take(100)).map((r) => r.cells) }; } });
type Suggestion = { targets: Target[]; matching: (string | null)[]; /** Null when dates in the file could be read both ways, or there are none. */ dayFirst: boolean | null; sample: string[][] };
const suggested = (kind: "person" | "company", fields: Field[], columns: string[], rows: string[][]): Suggestion => {
  const found = matchColumns(kind, fields, columns, rows), dates = found.flatMap((key, i) => ["date", "time"].includes(fields.find((f) => f.key === key)?.type ?? "") ? rows.map((r) => r[i] ?? "") : []);
  return { targets: targets(kind, fields), matching: found, dayFirst: dayFirstIn(dates), sample: rows.slice(0, 5) };
};
/** Which field each column most likely is, and every field a column can go to. Ask when the first rows are in. */
export const suggest = internalAction({
  args: { ...who, import: v.id("imports") },
  handler: async (ctx, a): Promise<Suggestion> => { const { crm, team } = await enter(ctx, a, false), t: { import: Import; rows: string[][] } = await ctx.runQuery(internal.imports.top, { token: a.token, team, import: a.import }); return suggested(t.import.kind, await crm.fields(t.import.kind), t.import.columns, t.rows); },
});
function rightMatch(kind: "person" | "company", fields: Field[], list: (string | null)[], columns: string[]) {
  const all = targets(kind, fields), seen = new Set<string>();
  if (list.length !== columns.length) fail("invalid", "Match every column, or leave it out.");
  for (const key of list) if (key !== null) {
    const t = all.find((x) => x.key === key);
    if (!t) fail("invalid", "One of the fields isn’t there any more. Choose again.");
    if (seen.has(key) && !t.many) fail("invalid", `Two columns go to ${t.label}. Choose one.`);
    seen.add(key);
  }
  const named = kind === "person" ? ["name", "firstName", "lastName", "emails"] : ["name", "website"];
  if (!named.some((k) => seen.has(k))) fail("invalid", kind === "person" ? "Choose which column has the name or the email address." : "Choose which column has the name or the website.");
}
/** Keeps the matching and checks every row against it. Ask again after a change; follow it with `imports.get`. */
export const match = internalAction({
  args: { ...write, import: v.id("imports"), matching, dayFirst: v.optional(v.boolean()), /** For amounts without one, such as EUR. */ currency: v.optional(v.string()) },
  handler: async (ctx, a): Promise<null> => {
    const { crm, team } = await enter(ctx, a, true), t: { import: Import } = await ctx.runQuery(internal.imports.top, { token: a.token, team, import: a.import });
    if (a.currency !== undefined && !/^[A-Z]{3}$/.test(a.currency)) fail("invalid", "Choose a currency.");
    rightMatch(t.import.kind, await crm.fields(t.import.kind), a.matching, t.import.columns);
    await ctx.runMutation(internal.imports.keepMatch, { team, import: a.import, matching: a.matching, dayFirst: a.dayFirst, currency: a.currency });
    return null;
  },
});
export const keepMatch = internalMutation({
  args: { team: v.id("teams"), import: v.id("imports"), matching, dayFirst: v.optional(v.boolean()), currency: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const m = await importOf(ctx, a.team, a.import);
    if (m.status === "loading") fail("invalid", "The rows are still on their way. Try again in a moment.");
    if (m.mode || !(m.status === "ready" || m.doing === "check")) fail("invalid", "This import has started, so its columns can’t change any more.");
    const next = { matching: a.matching, dayFirst: a.dayFirst, currency: a.currency, status: "working" as const, doing: "check" as const, at: 0, counts: NONE, tries: 0, problem: undefined };
    await ctx.db.patch(m._id, next);
    await go(ctx, { ...m, ...next });
    return null;
  },
});

/** Hands a piece to the action that asked for it, or null when the work was paused or given to another. */
export const takePiece = internalMutation({
  args: { import: v.id("imports"), turn: v.number(), most: v.number() },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.import);
    if (!m || m.turn !== a.turn) return null;
    if (m.status !== "working") { await ctx.db.patch(m._id, { flying: false }); return null; }
    await ctx.db.patch(m._id, { beat: Date.now() });
    return { import: m, rows: await ctx.db.query("importRows").withIndex("by_n", (q) => q.eq("import", m._id).gte("n", m.at)).take(a.most) };
  },
});
/** Saves how far it is and sends the next piece, or ends the step. */
async function onward(ctx: MutationCtx, m: Import, next: number, more: Partial<Counts>, over: boolean) {
  const counts = { ...m.counts };
  for (const [k, n] of Object.entries(more)) counts[k as keyof Counts] += n;
  const part: Partial<Import> = { counts, at: next, tries: 0, problem: undefined };
  if (over && m.doing === "check") Object.assign(part, m.auto ? { doing: "run", at: 0 } : { status: "ready", doing: undefined, at: 0, flying: false });
  else if (over) Object.assign(part, { status: m.doing === "undo" ? "undone" : "finished", doing: undefined, flying: false, ...(m.doing === "run" ? { finishedAt: Date.now() } : {}) });
  await ctx.db.patch(m._id, part);
  const now = (await ctx.db.get(m._id))!;
  if (now.status === "working" && now.flying) await go(ctx, now); else if (now.flying) await ctx.db.patch(now._id, { flying: false });
}
/** A piece the CRM couldn't take waits a little and goes again. After five tries, or when trying again is no use, it pauses and says why. */
export const stumbled = internalMutation({ args: { import: v.id("imports"), turn: v.number(), code: v.string(), problem: v.string() }, handler: async (ctx, a) => { const m = await ctx.db.get(a.import); if (m && m.turn === a.turn) await trip(ctx, a.code.startsWith("crm_") ? m : { ...m, tries: 4 }, a.problem, 10_000 * 2 ** m.tries); return null; } });
async function trip(ctx: MutationCtx, m: Import, problem: string, after: number) {
  if (m.status !== "working") return await ctx.db.patch(m._id, { flying: false });
  if (m.tries >= 4) return await ctx.db.patch(m._id, { status: "paused", problem, flying: false, tries: 0, turn: m.turn + 1 });
  await ctx.db.patch(m._id, { tries: m.tries + 1, problem });
  await go(ctx, m, after);
}

const emailsOf = (r: Row) => (r.values.emails as string[] | undefined) ?? [], siteOf = (x: unknown) => x ? domainOf(String(x)) : "", lower = (x: unknown) => String(x ?? "").trim().toLowerCase();
/** Who or what these rows are already in the CRM: people by email address, companies by website, then by name. */
async function finder(crm: Crm, kind: "person" | "company", rows: Row[]): Promise<(r: Row) => Item | undefined> {
  if (kind === "person") {
    const by = new Map<string, Item>(), wanted = [...new Set(rows.flatMap(emailsOf))];
    for (const i of wanted.length ? await crm.find("person", wanted) : []) for (const e of i.values.emails as string[]) if (!by.has(e.toLowerCase())) by.set(e.toLowerCase(), i);
    return (r) => emailsOf(r).map((e) => by.get(e)).find(Boolean);
  }
  return await companies(crm, rows.map((r) => ({ name: String(r.values.name ?? ""), site: siteOf(r.values.website) })), (r: Row) => ({ name: String(r.values.name ?? ""), site: siteOf(r.values.website) }));
}
async function companies<T>(crm: Crm, list: { name: string; site: string }[], of: (x: T) => { name: string; site: string }): Promise<(x: T) => Item | undefined> {
  const sites = new Map<string, Item>(), names = new Map<string, Item>(), want = [...new Set(list.map((c) => c.site).filter(Boolean))], called = new Map(list.filter((c) => c.name).map((c) => [lower(c.name), c.name]));
  for (const i of want.length ? await crm.find("company", want) : []) sites.set(siteOf(i.values.website), i);
  for (const g of groups([...called.values()], 25)) for (const i of (await crm.list("company", { filter: { match: "any", rules: g.map((value): Rule => ({ field: "name", op: "is", value })) }, limit: 200 })).items) { const n = lower(i.values.name); if (!names.has(n)) names.set(n, i); }
  return (x) => { const c = of(x), found = c.site ? sites.get(c.site) : undefined, named = names.get(lower(c.name)); return found ?? (named && (!c.site || !siteOf(named.values.website) || siteOf(named.values.website) === c.site) ? named : undefined); }; // the same name at another website is another company
}
const reading = (m: Pick<Import, "dayFirst" | "currency">, people: Person[]) => ({ dayFirst: m.dayFirst, currency: m.currency, people });

export const look = internalAction({
  args: { import: v.id("imports"), turn: v.number() },
  handler: async (ctx, a): Promise<null> => {
    const p: { import: Import; rows: Doc<"importRows">[] } | null = await ctx.runMutation(internal.imports.takePiece, { ...a, most: CHECK });
    if (!p) return null;
    try {
      const m = p.import, crm = await openCrm(ctx, m.team), [fields, people] = await Promise.all([crm.fields(m.kind), ctx.runQuery(internal.crm.people, { team: m.team })]);
      if (m.at === 0) rightMatch(m.kind, fields, m.matching!, m.columns);
      const rows = p.rows.map((r) => ({ r, x: rowOf(m.kind, fields, m.matching!, m.columns, r.cells, reading(m, people)) })), find = await finder(crm, m.kind, rows.filter((y) => !y.x.problem).map((y) => y.x));
      await ctx.runMutation(internal.imports.looked, { ...a, list: rows.map(({ r, x }) => { const there = x.problem ? undefined : find(x); return { id: r._id, key: x.key, why: x.problem ?? undefined, record: there?.id }; }) });
    } catch (e) { const c = codeOf(e); if (!c) throw e; await ctx.runMutation(internal.imports.stumbled, { ...a, code: c.code, problem: c.message }); }
    return null;
  },
});
export const looked = internalMutation({
  args: { import: v.id("imports"), turn: v.number(), list: v.array(v.object({ id: v.id("importRows"), key: v.string(), why: v.optional(v.string()), record: v.optional(v.string()) })) },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.import), more = { fresh: 0, known: 0, repeated: 0, bad: 0 };
    if (!m || m.turn !== a.turn || m.doing !== "check") return null;
    let next = m.at;
    for (const x of a.list) {
      const r = (await ctx.db.get(x.id))!, first = x.why ? null : await ctx.db.query("importRows").withIndex("by_key", (q) => q.eq("import", m._id).eq("key", x.key).lt("n", r.n)).first();
      const state = x.why ? "bad" : first ? "repeated" : x.record ? "known" : "fresh";
      more[state]++; next = r.n + 1;
      // A row that can't be used doesn't stand in the way of a later, good one.
      await ctx.db.patch(x.id, { state, key: x.why ? undefined : x.key, record: state === "known" ? x.record : undefined, why: x.why ?? (first ? `The same as row ${first.n + 1}.` : undefined) });
    }
    await onward(ctx, m, next, more, next >= m.total || !a.list.length);
    return null;
  },
});
/** The same check for a short list, without keeping anything. For programs that ask the person first. */
export const preview = internalAction({
  args: { ...who, kind: pair, columns: v.array(v.string()), rows: v.array(v.array(v.string())), matching: v.optional(matching) },
  handler: async (ctx, a): Promise<{ matching: (string | null)[]; matched: { column: string; field: string | null }[]; dayFirst: boolean | null; fresh: number; known: number; repeated: number; bad: number; problems: { row: number; why: string }[] }> => {
    if (!a.rows.length || a.rows.length > 1000 || !a.columns.length || a.columns.length > MOST_COLUMNS) fail("invalid", "Send between 1 and 1,000 rows. For more, use the import page.");
    const { crm, team } = await enter(ctx, a, false), [fields, people] = await Promise.all([crm.fields(a.kind), ctx.runQuery(internal.crm.people, { team })]), s = suggested(a.kind, fields, a.columns, a.rows.slice(0, 100)), use = a.matching ?? s.matching;
    rightMatch(a.kind, fields, use, a.columns);
    const rows = a.rows.map((r) => rowOf(a.kind, fields, use, a.columns, r, reading({ dayFirst: s.dayFirst ?? undefined }, people))), find = await finder(crm, a.kind, rows.filter((r) => !r.problem)), seen = new Set<string>(), n = { fresh: 0, known: 0, repeated: 0, bad: 0 };
    for (const r of rows) { if (r.problem) n.bad++; else if (seen.has(r.key)) n.repeated++; else { seen.add(r.key); n[find(r) ? "known" : "fresh"]++; } }
    return { matching: use, matched: a.columns.map((column, i) => ({ column, field: s.targets.find((t) => t.key === use[i])?.label ?? null })), dayFirst: s.dayFirst, ...n, problems: rows.flatMap((r, i) => r.problem ? [{ row: i + 1, why: r.problem }] : []).slice(0, 10) };
  },
});

// Running

/** Starts an import that has been checked. `agreed` says how these people agreed to email, such as "Signed up at our booth"; leave it out when they didn't. */
export const start = internalMutation({
  args: { ...write, import: v.id("imports"), mode: importMode, agreed: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, a.agreed === undefined ? "member" : "admin", "crm:write"), m = await importOf(ctx, team._id, a.import);
    if (m.status !== "ready" || !m.matching || !(m.counts.fresh + m.counts.known + m.counts.repeated + m.counts.bad)) fail("invalid", m.mode ? "This import has started already." : "Match the columns and let climbOS check the rows first.");
    const next = { mode: a.mode, agreed: a.agreed === undefined ? undefined : text(a.agreed, "How they agreed", 200), status: "working" as const, doing: "run" as const, at: 0, tries: 0 };
    await ctx.db.patch(m._id, next);
    await go(ctx, { ...m, ...next });
    return null;
  },
});
/** pause stops after the rows being written now. resume goes on where it stopped. undo takes back what it did. */
export const control = internalMutation({
  args: { ...write, import: v.id("imports"), command: v.union(v.literal("pause"), v.literal("resume"), v.literal("undo")) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), m = await importOf(ctx, team._id, a.import);
    if (a.command === "pause") { if (m.status !== "working") fail("invalid", "Nothing is running."); await ctx.db.patch(m._id, { status: "paused" }); return null; }
    if (a.command === "undo") { if (!canUndo(m)) fail("invalid", m.status === "working" ? "Pause the import first." : "This import can’t be undone any more."); if (m.flying) fail("invalid", "The last rows are still being written. Try again in a moment."); }
    else if (m.status !== "paused" || !m.doing) fail("invalid", "This import isn’t paused.");
    const next = { status: "working" as const, problem: undefined, tries: 0, ...(a.command === "undo" ? { doing: "undo" as const, at: 0 } : {}) };
    await ctx.db.patch(m._id, next);
    // A piece that is still being written sends the next one itself.
    if (!m.flying || m.beat < Date.now() - 11 * MINUTE) await go(ctx, { ...m, ...next });
    return null;
  },
});

const writer = (m: Import): Writer => ({ team: m.team, by: m.by, source: `Imported from ${m.name}`, agreed: m.agreed && agreedAs(m), extra: { about: m._id, data: { import: m._id } } });
const agreedAs = (m: Import) => `${m.agreed} (imported from ${m.name})`.slice(0, 450);
/** Writes the ids of records about to be made. A row that has one keeps it. */
export const plan = internalMutation({
  args: { import: v.id("imports"), turn: v.number(), rows: v.array(v.object({ id: v.id("importRows"), record: v.string(), was: v.optional(v.string()), now: v.optional(v.string()) })), made: v.array(v.string()) },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.import);
    if (!m || m.turn !== a.turn) return false;
    for (const r of a.rows) await ctx.db.patch(r.id, { record: r.record, was: r.was, now: r.now });
    for (const record of a.made) await ctx.db.insert("importMade", { team: m.team, import: m._id, record });
    return true;
  },
});
type Outcome = { id: Id<"importRows">; state: "added" | "changed" | "same" | "skipped" | "bad"; why?: string };
export const run = internalAction({
  args: { import: v.id("imports"), turn: v.number() },
  handler: async (ctx, a): Promise<null> => {
    const p: { import: Import; rows: Doc<"importRows">[] } | null = await ctx.runMutation(internal.imports.takePiece, { ...a, most: PIECE });
    if (!p) return null;
    const m = p.import, out: Outcome[] = [], next = (p.rows.at(-1)?.n ?? m.total) + 1;
    try {
      const crm = await openCrm(ctx, m.team), w = writer(m), [fields, people] = await Promise.all([crm.fields(m.kind), ctx.runQuery(internal.crm.people, { team: m.team })]);
      const rows = p.rows.filter((r) => r.state === "fresh" || r.state === "known").map((r) => ({ r, x: rowOf(m.kind, fields, m.matching!, m.columns, r.cells, reading(m, people)) }));
      for (const y of rows) if (y.x.problem) out.push({ id: y.r._id, state: "bad", why: y.x.problem });
      const good = rows.filter((y) => !y.x.problem), find = await finder(crm, m.kind, good.map((y) => y.x)), mine = new Set((await crm.get(m.kind, good.flatMap((y) => y.r.state === "fresh" && y.r.record && !y.r.was ? [y.r.record] : []))).map((i) => i.id));
      const fresh: { id: Id<"importRows">; n: New & { id: string }; x: Row }[] = [], known: { id: Id<"importRows">; item: Item; x: Row; r: Doc<"importRows"> }[] = [];
      for (const { r, x } of good) {
        const there = find(x);
        if (r.state === "fresh" && r.record && !r.was && mine.has(r.record)) out.push({ id: r._id, state: "added" }); // written by a try that stopped before saving
        else if (there) { if (m.mode === "skip") out.push({ id: r._id, state: "skipped", why: "Already there." }); else known.push({ id: r._id, item: there, x, r }); }
        else fresh.push({ id: r._id, x, n: { id: r.state === "fresh" && r.record && !r.was ? r.record : crypto.randomUUID(), values: x.values } });
      }
      // The company of each person: one that is there, or a new one.
      if (m.mode === "fill") for (const y of known) if (!isBlank(y.item.values.company)) y.x.company = null;
      const asked = [...fresh, ...known].flatMap((y) => m.kind === "person" && y.x.company ? [y.x.company] : []), made: (New & { id: string })[] = [];
      if (asked.length) {
        const of = (c: NonNullable<Row["company"]>) => ({ name: c.name, site: siteOf(c.website) }), known2 = await companies(crm, asked.map(of), of), ids = new Map<string, string>(), keys = (c: NonNullable<Row["company"]>) => c.website ? [`site ${siteOf(c.website)}`, `name ${lower(c.name)}`] : [`name ${lower(c.name)}`];
        for (const c of asked) {
          const ks = keys(c), there = known2(c)?.id ?? ids.get(ks[0]!);
          const id = there ?? crypto.randomUUID();
          if (!there) made.push({ id, values: { name: c.name, ...(c.website ? { website: c.website } : {}) } });
          for (const k of ks) if (!ids.has(k)) ids.set(k, id);
        }
        for (const y of [...fresh, ...known]) if (y.x.company) y.x.values.company = ids.get(keys(y.x.company)[0]!)!;
        for (const y of fresh) y.n.values = y.x.values;
      }
      const changes = known.map(({ id, item, x, r }) => {
        if (r.was && r.now && r.record === item.id) return { id, record: item.id, was: r.was, now: r.now, values: JSON.parse(r.now) as Values };
        const want = Object.fromEntries(Object.entries(x.values).flatMap(([k, value]) => {
          const old = item.values[k];
          if (m.mode === "fill" && !isBlank(old)) return [];
          // Replacing puts the file's addresses and numbers first. The old ones stay behind them, so none is lost.
          const to = Array.isArray(value) && Array.isArray(old) && (k === "emails" || k === "phones") ? [...new Set([...value, ...old])] : value;
          return alike(old, to) ? [] : [[k, to]];
        }));
        return { id, record: item.id, was: JSON.stringify(Object.fromEntries(Object.keys(want).map((k) => [k, bare(item.values[k])]))), now: JSON.stringify(want), values: want };
      });
      if (!(await ctx.runMutation(internal.imports.plan, { ...a, rows: [...fresh.map((f) => ({ id: f.id, record: f.n.id })), ...changes.map(({ values: _, ...c }) => c)], made: made.map((c) => c.id) }))) return null;

      const quiet: Writer = { ...w, agreed: undefined };
      if (made.length) await addRecords(ctx, crm, quiet, "company", made).catch(async (e) => { if (isDown(e) || !codeOf(e)) throw e; for (const c of made) await addRecords(ctx, crm, quiet, "company", [c]).catch((x) => { if (isDown(x) || !codeOf(x)) throw x; for (const f of fresh) if (f.n.values.company === c.id) { const { company: _, ...rest } = f.n.values; f.n.values = rest; } for (const y of changes) if (y.values.company === c.id) { const { company: _, ...rest } = y.values; y.values = rest; } }); });
      if (fresh.length) await addRecords(ctx, crm, w, m.kind, fresh.map((f) => f.n)).then(() => { out.push(...fresh.map((f) => ({ id: f.id, state: "added" as const }))); }, async (e) => {
        if (isDown(e) || !codeOf(e)) throw e;
        for (const f of fresh) await addRecords(ctx, crm, w, m.kind, [f.n]).then(() => { out.push({ id: f.id, state: "added" }); }, (x) => { if (isDown(x) || !codeOf(x)) throw x; out.push({ id: f.id, state: "bad", why: codeOf(x)!.message }); });
      });
      const full = changes.filter((c) => Object.keys(c.values).length), r = full.length ? await changeRecords(ctx, crm, w, m.kind, full.map((c): Change => ({ id: c.record, values: c.values }))).catch((e) => { if (full.length > 1 || isDown(e) || !codeOf(e)) throw e; return { failed: [{ id: full[0]!.record, why: codeOf(e)!.message }] }; }) : { failed: [] }, wrong = new Map(r.failed.map((f) => [f.id, f.why]));
      for (const c of changes) out.push(wrong.has(c.record) ? { id: c.id, state: "bad", why: wrong.get(c.record) } : { id: c.id, state: c.was === "{}" ? "same" : "changed" });
      // People who were there already and are in the file agreed as well.
      if (m.kind === "person" && m.agreed && known.length) await ctx.runMutation(internal.crm.wrote, { team: m.team, by: m.by, kind: "person", ids: [], happened: [], meets: known.filter((y) => !wrong.has(y.item.id)).flatMap((y) => emailsOf(y.x).map((email) => ({ email, person: y.item.id }))), source: w.source!, agreed: w.agreed });
      await ctx.runMutation(internal.imports.saved, { ...a, next, list: out });
    } catch (e) { const c = codeOf(e); if (!c) throw e; await ctx.runMutation(internal.imports.stumbled, { ...a, code: c.code, problem: c.message }); }
    return null;
  },
});
export const saved = internalMutation({
  args: { import: v.id("imports"), turn: v.number(), next: v.number(), list: v.array(v.object({ id: v.id("importRows"), state: rowState, why: v.optional(v.string()), kept: v.optional(v.number()) })) },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.import), more: Partial<Counts> = {};
    if (!m || m.turn !== a.turn) return null;
    for (const x of a.list) {
      const r = await ctx.db.get(x.id), k = (x.state === "bad" ? "failed" : x.state) as keyof Counts;
      if (!r || r.state === x.state) continue;
      // Erased for good while it was being written.
      if (r.state === "skipped") continue;
      await ctx.db.patch(x.id, { state: x.state, why: x.why });
      more[k] = (more[k] ?? 0) + 1;
      if (x.kept) more.kept = (more.kept ?? 0) + x.kept;
    }
    await onward(ctx, m, a.next, more, m.doing === "run" && a.next >= m.total);
    return null;
  },
});

// Undoing

/** Takes back one piece: what was added goes to the bin, and changed values go back where nobody changed them since. */
export const unrun = internalAction({
  args: { import: v.id("imports"), turn: v.number() },
  handler: async (ctx, a): Promise<null> => {
    const p: { import: Import; rows: Doc<"importRows">[] } | null = await ctx.runMutation(internal.imports.takePiece, { ...a, most: PIECE });
    if (!p) return null;
    const m = p.import, w: Writer = { team: m.team, by: m.by, extra: { about: m._id, data: { import: m._id, undone: true } } };
    try {
      const crm = await openCrm(ctx, m.team);
      if (!p.rows.length) { // the rows are done, so now the companies it made that nobody uses
        const made: { id: Id<"importMade">; record: string }[] = await ctx.runQuery(internal.imports.madeBy, { import: a.import }), ids = made.map((x) => x.record);
        if (ids.length) {
          const used = new Set<string>();
          for (const id of ids) for (const k of ["person", "deal"] as const) if (!used.has(id) && (await crm.list(k, { filter: { match: "all", rules: [{ field: "company", op: "any", value: [id] }] }, limit: 1 })).total) used.add(id);
          await removeRecords(ctx, crm, w, "company", ids.filter((x) => !used.has(x)));
        }
        await ctx.runMutation(internal.imports.unmade, { ...a, ids: made.map((x) => x.id) });
        return null;
      }
      const added = p.rows.filter((r) => r.state === "added" && r.record), changed = p.rows.filter((r) => r.state === "changed" && r.was && r.now && r.record), people: Person[] = await ctx.runQuery(internal.crm.people, { team: m.team });
      if (added.length) await removeRecords(ctx, crm, w, m.kind, added.map((r) => r.record!));
      const back: Undo = changed.map((r) => ({ id: r.record!, was: JSON.parse(r.was!) as Values, now: JSON.parse(r.now!) as Values })), list: { id: Id<"importRows">; state: "undone"; kept?: number }[] = added.map((r) => ({ id: r._id, state: "undone" }));
      for (const [i, u] of back.entries()) { const r = await putBack(ctx, crm, w, m.kind, [u], people).catch((e) => { if (isDown(e) || !codeOf(e)) throw e; return { kept: Object.keys(u.was).length }; }); list.push({ id: changed[i]!._id, state: "undone", kept: r.kept }); }
      const emails = m.agreed && m.kind === "person" ? [...added, ...changed].flatMap((r) => r.key?.includes("@") ? [r.key] : []) : [];
      if (emails.length) await ctx.runMutation(internal.imports.unagree, { import: a.import, emails });
      await ctx.runMutation(internal.imports.saved, { ...a, next: p.rows.at(-1)!.n + 1, list });
    } catch (e) { const c = codeOf(e); if (!c) throw e; await ctx.runMutation(internal.imports.stumbled, { ...a, code: c.code, problem: c.message }); }
    return null;
  },
});
/** Addresses that only this import said had agreed haven't. */
export const unagree = internalMutation({ args: { import: v.id("imports"), emails: v.array(v.string()) }, handler: async (ctx, a) => { const m = (await ctx.db.get(a.import))!; for (const e of a.emails) { const x = await addressOf(ctx, m.team, e); if (x?.state === "agreed" && x.source === agreedAs(m)) await choose(ctx, m.team, e, "unknown", `Imported from ${m.name}`, { by: m.by }); } return null; } });
export const madeBy = internalQuery({ args: { import: v.id("imports") }, handler: async (ctx, a) => (await ctx.db.query("importMade").withIndex("by_import", (q) => q.eq("import", a.import)).take(25)).map((x) => ({ id: x._id, record: x.record })) });
export const unmade = internalMutation({
  args: { import: v.id("imports"), turn: v.number(), ids: v.array(v.id("importMade")) },
  handler: async (ctx, a) => { const m = await ctx.db.get(a.import); if (!m || m.turn !== a.turn) return null; for (const id of a.ids) if (await ctx.db.get(id)) await ctx.db.delete(id); await onward(ctx, m, m.at, {}, a.ids.length < 25); return null; },
});

// Reading

export const list = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await ctx.db.query("imports").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(50); return await Promise.all(l.map(async (m) => ({ ...shape(m), by: (await ctx.db.get(m.by))?.name ?? "Someone who left" }))); } });
export const get = internalQuery({ args: { ...who, import: v.id("imports") }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await importOf(ctx, team._id, a.import); return { ...shape(m), by: (await ctx.db.get(m.by))?.name ?? "Someone who left" }; } });
/** Rows as they are in the file, 50 at a time, with what was found or went wrong. `next` is where the following ones start. */
export const rows = internalQuery({
  args: { ...who, import: v.id("imports"), state: v.optional(rowState), from: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await importOf(ctx, team._id, a.import), q = ctx.db.query("importRows"), from = a.from ?? 0, state = a.state;
    const l = state ? await q.withIndex("by_state", (x) => x.eq("import", m._id).eq("state", state).gte("n", from)).take(51) : await q.withIndex("by_n", (x) => x.eq("import", m._id).gte("n", from)).take(51);
    return { rows: l.slice(0, 50).map((r) => ({ n: r.n, cells: r.cells, state: r.state, why: r.why ?? null, record: r.record ?? null })), next: l.length > 50 ? l[50]!.n : null };
  },
});
/** The rows that weren't brought in, as CSV with the reason in the last column. Ask again with `next` until it is null. */
export const failed = internalQuery({
  args: { ...who, import: v.id("imports"), from: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await importOf(ctx, team._id, a.import), l = await ctx.db.query("importRows").withIndex("by_state", (x) => x.eq("import", m._id).eq("state", "bad").gte("n", a.from ?? 0)).take(201);
    return { csv: csv([...(a.from ? [] : [[...m.columns, "Why it wasn’t imported"]]), ...l.slice(0, 200).map((r) => [...m.columns.map((_, i) => r.cells[i] ?? ""), r.why ?? ""])]), next: l.length > 200 ? l[200]!.n : null };
  },
});

/** The records it added, changed or found the same, such as to put them in a segment. Ask again with `next` until it is null. */
export const records = internalQuery({
  args: { ...who, import: v.id("imports"), from: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await importOf(ctx, team._id, a.import), l = await ctx.db.query("importRows").withIndex("by_n", (q) => q.eq("import", m._id).gte("n", a.from ?? 0)).take(501);
    return { ids: [...new Set(l.slice(0, 500).flatMap((r) => (r.state === "added" || r.state === "changed" || r.state === "same") && r.record ? [r.record] : []))], next: l.length > 500 ? l[500]!.n : null };
  },
});

// Timed jobs

/** Carries on with a piece that never came back. */
export const tick = internalMutation({ args: {}, handler: async (ctx) => { for (const m of await ctx.db.query("imports").withIndex("by_status", (q) => q.eq("status", "working").lt("beat", Date.now() - 11 * MINUTE)).take(50)) await trip(ctx, m, "climbOS had a problem with these rows. Resume to try again.", 0); return null; } });
/** After 30 days the rows go and only the counts stay. One that was never finished goes after a week. */
export const eraseOld = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const [status, age] of [["loading", DAY], ["ready", 7 * DAY], ["paused", KEPT], ["finished", KEPT], ["undone", KEPT]] as const) {
      const m = (await ctx.db.query("imports").withIndex("by_status", (q) => q.eq("status", status).lt("beat", now - age)).filter((q) => q.neq(q.field("cleared"), true)).first());
      if (!m) continue;
      const rows = await ctx.db.query("importRows").withIndex("by_n", (q) => q.eq("import", m._id)).take(200), made = await ctx.db.query("importMade").withIndex("by_import", (q) => q.eq("import", m._id)).take(200);
      for (const r of [...rows, ...made]) await ctx.db.delete(r._id);
      if (rows.length < 200 && made.length < 200) { if (status === "loading" || status === "ready") await ctx.db.delete(m._id); else await ctx.db.patch(m._id, { cleared: true, ...(status === "paused" ? { status: "finished" as const, doing: undefined, finishedAt: m.finishedAt ?? m.beat } : {}) }); }
      await ctx.scheduler.runAfter(0, internal.imports.eraseOld, {});
      return null;
    }
    return null;
  },
});
