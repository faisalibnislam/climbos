// Work between climbOS and the CRM that nobody waits for: what the CRM tells us about changes made inside it, and looking through it for duplicates.
import { domainOf, heard as read, idIn, type Item } from "@climbos/crm";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit } from "./access";
import { addedLine, belongs, changeLines, codeOf } from "./crm";
import { enter, openCrm } from "./crmLink";
import type { Happening } from "./happenings";
import { DAY, fail, HOUR, MINUTE, same } from "./lib";
import { heardWhat } from "./tables/crm";
import { recordKind } from "./tables/shared";

// What the CRM tells us

const hex = async (secret: string, said: string) => {
  const enc = new TextEncoder(), key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(said)))].map((b) => b.toString(16).padStart(2, "0")).join("");
};
/** POST /in/crm/:team. Signed with the secret we gave the CRM when it was connected. */
export const door = httpAction(async (ctx, request) => {
  const no = (status: number) => new Response(null, { status }), team = new URL(request.url).pathname.split("/")[3] ?? "", given = request.headers.get("x-twenty-webhook-signature") ?? "", stamp = request.headers.get("x-twenty-webhook-timestamp") ?? "";
  if (!given || !/^\d{10,16}$/.test(stamp) || Number(request.headers.get("content-length") ?? 0) > 2_000_000) return no(401);
  const at = Number(stamp) * (stamp.length < 12 ? 1000 : 1);
  if (Math.abs(Date.now() - at) > 5 * MINUTE) return no(401);
  const link = await ctx.runQuery(internal.crmLink.load, { team: team as Id<"teams"> }).catch(() => null); // an id that isn't one
  const body = await request.text();
  if (!link || body.length > 2_000_000 || !same(given.toLowerCase(), await hex(link.secret, `${stamp}:${body}`))) return no(401);
  let h: ReturnType<typeof read> = null;
  try { h = read(JSON.parse(body) as Record<string, unknown>); } catch { return no(400); }
  if (h && /^[\w-]{1,64}$/.test(h.id)) await ctx.runMutation(internal.crmSync.take, { team: team as Id<"teams">, kind: h.kind, what: h.what, record: h.id, changed: h.changed.slice(0, 200), at: h.at });
  return no(200);
});

/** Fields the CRM changes by itself with every save. */
const NOISE = new Set(["updatedAt", "createdAt", "deletedAt", "updatedBy", "createdBy", "position", "searchVector"]);
/** Keeps a change made in the CRM itself. One climbOS just made is known from `crmWrites` and dropped. */
export const take = internalMutation({
  args: { team: v.id("teams"), kind: recordKind, what: heardWhat, record: v.string(), changed: v.array(v.string()), at: v.number() },
  handler: async (ctx, a) => {
    const changed = a.changed.filter((f) => !NOISE.has(f)), now = Date.now();
    if (a.what === "updated" && !changed.length) return null;
    const ours = (await ctx.db.query("crmWrites").withIndex("by_record", (q) => q.eq("team", a.team).eq("record", a.record)).take(100)).find((w) => w.what === a.what && w.until > now && (w.fields[0] === "*" || ((w.taken === undefined || w.taken === a.at) && (a.what !== "updated" || changed.every((f) => w.fields.includes(f))))));
    if (ours) { if (ours.taken === undefined && ours.fields[0] !== "*") await ctx.db.patch(ours._id, { taken: a.at }); return null; }
    const waiting = await ctx.db.query("crmHeard").withIndex("by_team", (q) => q.eq("team", a.team)).first();
    await ctx.db.insert("crmHeard", { ...a, changed });
    // Many changes come together, so they are looked up together. The clock starts this again if it ever stops.
    if (!waiting) await ctx.scheduler.runAfter(1000, internal.crmSync.drain, { team: a.team });
    return null;
  },
});
const PIECE = 100;
export const waiting = internalQuery({
  args: { team: v.id("teams") },
  handler: async (ctx, a) => await Promise.all((await ctx.db.query("crmHeard").withIndex("by_team", (q) => q.eq("team", a.team)).take(PIECE)).map(async (h) => {
    if (h.kind !== "deal" || !h.changed.includes("stage")) return { ...h, stage: null };
    // The CRM doesn't say where a deal came from. Our own history does.
    const last = (await ctx.db.query("happenings").withIndex("by_deal", (q) => q.eq("team", a.team).eq("deal", h.record).lt("at", h.at)).order("desc").take(200)).find((x) => x.kind === "deal.moved" || x.kind === "deal.added"), d = last && (JSON.parse(last.data) as { to?: unknown; stage?: unknown });
    const stage = last?.kind === "deal.moved" ? d?.to : d?.stage;
    return { ...h, stage: typeof stage === "string" ? stage : null };
  })),
});
/** Looks up the names for what was heard and writes the history. */
export const drain = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, a): Promise<null> => {
    const list: (Doc<"crmHeard"> & { stage: string | null })[] = await ctx.runQuery(internal.crmSync.waiting, a);
    if (!list.length) return null;
    const crm = await openCrm(ctx, a.team);
    for (const kind of new Set(list.map((h) => h.kind))) {
      const mine = list.filter((h) => h.kind === kind), fields = await crm.fields(kind), items = new Map((await crm.get(kind, [...new Set(mine.map((h) => h.record))])).map((i) => [i.id, i])), happened: Happening[] = [], meets: { email: string; person: string }[] = [];
      for (const h of mine) {
        const i = items.get(h.record), key = `crm:${h.record}:${h.what}:${h.at}`, extra = { at: h.at, data: { inCrm: true } };
        if (h.what === "deleted" || h.what === "destroyed") happened.push({ kind: "record.removed", key, title: h.what === "deleted" ? `Moved a ${kind} to the bin` : `Erased a ${kind}`, ...(kind === "person" || kind === "company" || kind === "deal" ? { [kind]: h.record } : {}), ...extra, data: { ...extra.data, record: h.record, kind } });
        if (!i) continue;
        if (h.what === "created") happened.push(addedLine(i, fields, extra));
        if (h.what === "restored" && kind !== "task" && kind !== "note") happened.push({ kind: `${kind}.changed`, key, title: `Brought ${i.title} back from the bin`, ...belongs(i), ...extra, data: { ...extra.data, record: i.id, restored: true } });
        if (h.what === "updated") {
          const lines = changeLines(i, null, h.changed, fields, key, extra), moved = lines.find((l) => l.kind === "deal.moved"), from = h.stage && fields.find((f) => f.key === "stage")?.choices?.find((c) => c.value === h.stage);
          if (moved && from) { moved.title = `Moved ${i.title} from ${from.label} to ${String(moved.data!.toLabel) || "no stage"}`; Object.assign(moved.data!, { from: from.value, fromLabel: from.label }); }
          happened.push(...lines);
        }
        if (kind === "person" && h.what !== "deleted" && (h.what !== "updated" || h.changed.includes("emails"))) for (const email of (i.values.emails as string[]) ?? []) meets.push({ email, person: i.id });
      }
      await ctx.runMutation(internal.crm.wrote, { team: a.team, kind, ids: [...new Set(mine.map((h) => h.record))], happened, meets, source: "Added in the CRM" });
      await ctx.runMutation(internal.crmSync.told, { ids: mine.map((h) => h._id) });
    }
    await ctx.scheduler.runAfter(0, internal.crmSync.drain, a);
    return null;
  },
});
export const told = internalMutation({ args: { ids: v.array(v.id("crmHeard")) }, handler: async (ctx, a) => { for (const id of a.ids) if (await ctx.db.get(id)) await ctx.db.delete(id); return null; } });

/** Every few minutes: forgets old notes, and starts again what stopped half-way. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now(), old = await ctx.db.query("crmWrites").withIndex("by_until", (q) => q.lt("until", now)).take(2000);
    for (const w of old) await ctx.db.delete(w._id);
    if (old.length === 2000) await ctx.scheduler.runAfter(0, internal.crmSync.tick, {});
    const teams = new Set<Id<"teams">>();
    for (const h of await ctx.db.query("crmHeard").order("asc").take(500)) if (h._creationTime < now - 3 * DAY) await ctx.db.delete(h._id); else if (h._creationTime < now - 2 * MINUTE) teams.add(h.team);
    for (const team of teams) await ctx.scheduler.runAfter(0, internal.crmSync.drain, { team });
    for (const status of ["reading", "comparing"] as const) for (const l of await ctx.db.query("crmLooks").withIndex("by_status", (q) => q.eq("status", status).lt("beat", now - 11 * MINUTE)).take(20)) await trip(ctx, l, "The search stopped by itself. Start it again.", 0);
    return null;
  },
});

// Duplicates

const twoKinds = v.union(v.literal("person"), v.literal("company")), who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") };
/** Addresses many companies share say nothing about who is the same. */
const SHARED = /(^|\.)(facebook|instagram|linkedin|twitter|x|youtube|tiktok|google|gmail|outlook|hotmail|yahoo|icloud|wixsite|wordpress|blogspot|myshopify|etsy|amazon|github|notion|linktr)\.(com|site|ee|io)$/;
const plain = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** What two records must share to be taken for the same one. */
export function keysOf(i: Item): string[] {
  if (i.kind === "company") { const d = domainOf(String(i.values.website ?? "")), n = plain(String(i.values.name ?? "")); return [...(d.includes(".") && !SHARED.test(d) ? [`domain ${d}`] : []), ...(n.length > 1 ? [`name ${n}`] : [])]; }
  const first = plain(String(i.values.firstName ?? "")), last = plain(String(i.values.lastName ?? "")), company = idIn(i.values.company);
  return [...((i.values.emails as string[]) ?? []).map((e) => `email ${e.toLowerCase()}`), ...((i.values.phones as string[]) ?? []).map((p) => p.replace(/\D/g, "").replace(/^0+/, "")).filter((p) => p.length >= 7).map((p) => `phone ${p}`), ...(first && last && company ? [`name ${first} ${last} ${company}`] : [])].map((k) => k.slice(0, 400));
}
const shape = (l: Doc<"crmLooks">) => ({ id: l._id, kind: l.kind, status: l.status, done: l.done, total: l.total, groups: l.groups, problem: l.problem ?? null, startedAt: l.startedAt, finishedAt: l.finishedAt ?? null });
const latest = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, kind: "person" | "company", finished = false) => {
  const l = await ctx.db.query("crmLooks").withIndex("by_team", (q) => q.eq("team", team).eq("kind", kind)).order("desc").take(20);
  return l.find((x) => !finished || x.status === "finished") ?? null;
};
async function go(ctx: MutationCtx, l: Doc<"crmLooks">, after: number) {
  const turn = l.turn + 1;
  await ctx.db.patch(l._id, { turn, beat: Date.now() + after });
  if (l.status === "reading") await ctx.scheduler.runAfter(after, internal.crmSync.walk, { look: l._id, turn }); else await ctx.scheduler.runAfter(after, internal.crmSync.compare, { look: l._id, turn });
}
/** Tries again after a while, and gives up after five. */
async function trip(ctx: MutationCtx, l: Doc<"crmLooks">, problem: string, after: number) {
  if (l.tries < 4) { await ctx.db.patch(l._id, { tries: l.tries + 1 }); return await go(ctx, l, after); }
  await ctx.db.patch(l._id, { status: "failed", problem, turn: l.turn + 1, finishedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.crmSync.sweep, { look: l._id, whole: true });
}

/** Starts looking through every person or company. One at a time; asking again while it runs answers the one that is running. */
export const look = internalMutation({
  args: { ...write, kind: twoKinds },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), last = await latest(ctx, team._id, a.kind), now = Date.now();
    if (last && (last.status === "reading" || last.status === "comparing")) return shape(last);
    await limit(ctx, `crmLook:${team._id}`, 20, HOUR, "That’s a lot of searches. Wait an hour, then try again.");
    const id = await ctx.db.insert("crmLooks", { team: team._id, kind: a.kind, by: user._id, status: "reading", done: 0, total: 0, groups: 0, turn: 0, tries: 0, beat: now, startedAt: now });
    await go(ctx, (await ctx.db.get(id))!, 0);
    return shape((await ctx.db.get(id))!);
  },
});
export const stopLook = internalMutation({
  args: { ...write, kind: twoKinds },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), l = await latest(ctx, team._id, a.kind);
    if (l && (l.status === "reading" || l.status === "comparing")) { await ctx.db.patch(l._id, { status: "stopped", turn: l.turn + 1, finishedAt: Date.now() }); await ctx.scheduler.runAfter(0, internal.crmSync.sweep, { look: l._id, whole: true }); }
    return null;
  },
});
/** How far the newest search is. Null when nobody has looked yet. */
export const lookOf = internalQuery({ args: { ...who, kind: twoKinds }, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await latest(ctx, team._id, a.kind); return l && shape(l); } });

export const loadLook = internalQuery({ args: { look: v.id("crmLooks"), turn: v.number() }, handler: async (ctx, a) => { const l = await ctx.db.get(a.look); return l && l.turn === a.turn && l.status === "reading" ? l : null; } });
export const walk = internalAction({
  args: { look: v.id("crmLooks"), turn: v.number() },
  handler: async (ctx, a): Promise<null> => {
    const l: Doc<"crmLooks"> | null = await ctx.runQuery(internal.crmSync.loadLook, a);
    if (!l) return null;
    try {
      const page = await (await openCrm(ctx, l.team)).list(l.kind, { sort: { field: "createdAt", down: false }, limit: 200, cursor: l.cursor });
      await ctx.runMutation(internal.crmSync.walked, { ...a, next: page.next, total: page.total, seen: page.items.length, keys: page.items.flatMap((i) => [...new Set(keysOf(i))].slice(0, 20).map((key) => ({ key, record: i.id }))) });
    } catch (e) {
      const c = codeOf(e);
      if (!c) throw e; // ours; the clock tries again
      await ctx.runMutation(internal.crmSync.stumbled, { ...a, problem: c.message });
    }
    return null;
  },
});
export const walked = internalMutation({
  args: { look: v.id("crmLooks"), turn: v.number(), next: v.union(v.string(), v.null()), total: v.number(), seen: v.number(), keys: v.array(v.object({ key: v.string(), record: v.string() })) },
  handler: async (ctx, a) => {
    const l = await ctx.db.get(a.look);
    if (!l || l.turn !== a.turn || l.status !== "reading") return null;
    for (const k of a.keys) await ctx.db.insert("crmKeys", { team: l.team, look: l._id, ...k });
    const next = { status: a.next ? ("reading" as const) : ("comparing" as const), cursor: a.next ?? undefined, done: l.done + a.seen, total: Math.max(a.total, l.done + a.seen), tries: 0 };
    await ctx.db.patch(l._id, next);
    await go(ctx, { ...l, ...next }, 0);
    return null;
  },
});
export const stumbled = internalMutation({
  args: { look: v.id("crmLooks"), turn: v.number(), problem: v.string() },
  handler: async (ctx, a) => {
    const l = await ctx.db.get(a.look);
    if (!l || l.turn !== a.turn) return null;
    await trip(ctx, l, a.problem, 10_000 * 2 ** l.tries);
    return null;
  },
});
const WHY: Record<string, string> = { email: "Same email address", phone: "Same phone number", name: "Same name", domain: "Same website" };
/** Puts records that share a key into one group, a piece of the keys at a time. */
export const compare = internalMutation({
  args: { look: v.id("crmLooks"), turn: v.number() },
  handler: async (ctx, a) => {
    const l = await ctx.db.get(a.look), PART = 1000;
    if (!l || l.turn !== a.turn || l.status !== "comparing") return null;
    const rows = await ctx.db.query("crmKeys").withIndex("by_key", (q) => q.eq("look", l._id).gt("key", l.cursor ?? "")).take(PART), last = rows.at(-1)?.key, whole = rows.length < PART, by = new Map<string, Set<string>>();
    for (const r of rows) if (whole || r.key !== last || rows[0]!.key === last) by.set(r.key, (by.get(r.key) ?? new Set()).add(r.record));
    let groups = l.groups;
    for (const [key, set] of by) {
      // A number or a name that dozens share is a switchboard or a placeholder, not a duplicate.
      if (set.size < 2 || set.size > 20) continue;
      const all = [...set].sort(), apart = new Set<string>();
      for (const x of all) for (const r of await ctx.db.query("crmApart").withIndex("by_pair", (q) => q.eq("team", l.team).eq("a", x)).take(100)) apart.add(`${r.a} ${r.b}`);
      const ids = all.filter((x) => all.some((y) => y !== x && !apart.has(x < y ? `${x} ${y}` : `${y} ${x}`)));
      if (ids.length < 2) continue;
      const found = new Map<Id<"crmGroups">, Doc<"crmGroups">>();
      for (const id of ids) { const m = await ctx.db.query("crmIn").withIndex("by_record", (q) => q.eq("look", l._id).eq("record", id)).first(), g = m && (await ctx.db.get(m.group)); if (g) found.set(g._id, g); }
      const [first, ...more] = [...found.values()], records = [...new Set([...(first?.records ?? []), ...more.flatMap((g) => g.records), ...ids])], why = [...new Set([...(first?.why ?? []), ...more.flatMap((g) => g.why), WHY[key.split(" ")[0]!]!])];
      if (records.length > 50) continue;
      const group = first?._id ?? (await ctx.db.insert("crmGroups", { team: l.team, look: l._id, records, why, state: "open" }));
      if (first) await ctx.db.patch(first._id, { records, why }); else groups++;
      for (const g of more) { await ctx.db.delete(g._id); groups--; }
      for (const record of records) { const m = await ctx.db.query("crmIn").withIndex("by_record", (q) => q.eq("look", l._id).eq("record", record)).first(); if (!m) await ctx.db.insert("crmIn", { team: l.team, look: l._id, record, group }); else if (m.group !== group) await ctx.db.patch(m._id, { group }); }
    }
    if (!whole) { const next = { cursor: [...by.keys()].at(-1), groups }; await ctx.db.patch(l._id, next); await go(ctx, { ...l, ...next }, 0); return null; }
    await ctx.db.patch(l._id, { status: "finished", groups, cursor: undefined, finishedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.crmSync.sweep, { look: l._id, whole: false });
    for (const old of await ctx.db.query("crmLooks").withIndex("by_team", (q) => q.eq("team", l.team).eq("kind", l.kind).lt("startedAt", l.startedAt)).take(50)) await ctx.scheduler.runAfter(0, internal.crmSync.sweep, { look: old._id, whole: true });
    return null;
  },
});
/** Clears the working notes of a search, or all of it. */
export const sweep = internalMutation({
  args: { look: v.id("crmLooks"), whole: v.boolean() },
  handler: async (ctx, a) => {
    const keys = await ctx.db.query("crmKeys").withIndex("by_key", (q) => q.eq("look", a.look)).take(1000), rest = a.whole && keys.length < 1000 ? [...(await ctx.db.query("crmIn").withIndex("by_record", (q) => q.eq("look", a.look)).take(1000)), ...(await ctx.db.query("crmGroups").withIndex("by_look", (q) => q.eq("look", a.look)).take(1000))] : [];
    for (const r of [...keys, ...rest]) await ctx.db.delete(r._id);
    if (keys.length === 1000 || rest.length >= 1000) { await ctx.scheduler.runAfter(0, internal.crmSync.sweep, a); return null; }
    const l = await ctx.db.get(a.look);
    // A failed or stopped search keeps its line, so the person sees what happened. A newer one that finishes clears it.
    if (a.whole && l && (await latest(ctx, l.team, l.kind))?._id !== l._id) await ctx.db.delete(l._id);
    return null;
  },
});

export const groupsOf = internalQuery({
  args: { ...who, kind: twoKinds, cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await latest(ctx, team._id, a.kind, true);
    if (!l) return { groups: [], next: null };
    const p = await ctx.db.query("crmGroups").withIndex("by_look", (q) => q.eq("look", l._id).eq("state", "open")).paginate({ cursor: a.cursor, numItems: 20 });
    return { groups: p.page.map((g) => ({ id: g._id, why: g.why, records: g.records })), next: p.isDone ? null : p.continueCursor };
  },
});
/** The groups the last finished search found, 20 at a time, with their records as they are now. */
export const duplicates = internalAction({
  args: { ...who, kind: twoKinds, cursor: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ groups: { id: Id<"crmGroups">; why: string[]; items: Item[] }[]; next: string | null }> => {
    const { crm, team } = await enter(ctx, a, false), p: { groups: { id: Id<"crmGroups">; why: string[]; records: string[] }[]; next: string | null } = await ctx.runQuery(internal.crmSync.groupsOf, { token: a.token, team, kind: a.kind, cursor: a.cursor ?? null });
    const items = new Map((p.groups.length ? await crm.get(a.kind, p.groups.flatMap((g) => g.records)) : []).map((i) => [i.id, i]));
    return { groups: p.groups.map((g) => ({ id: g.id, why: g.why, items: g.records.flatMap((r) => items.get(r) ?? []) })).filter((g) => g.items.length > 1), next: p.next };
  },
});
/** Remembers that the records of a group aren't the same, for this and every later search. `apart: false` takes it back. */
export const notSame = internalMutation({
  args: { ...write, group: v.id("crmGroups"), apart: v.boolean() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), g = await ctx.db.get(a.group);
    if (!g || g.team !== team._id || g.state === "merged") fail("not_found", "That group isn’t there any more. Look for duplicates again.");
    const ids = [...g.records].sort();
    for (const [n, x] of ids.entries()) for (const y of ids.slice(n + 1)) {
      const old = await ctx.db.query("crmApart").withIndex("by_pair", (q) => q.eq("team", team._id).eq("a", x).eq("b", y)).first();
      if (a.apart && !old) await ctx.db.insert("crmApart", { team: team._id, a: x, b: y, by: user._id, at: Date.now() }); else if (!a.apart && old) await ctx.db.delete(old._id);
    }
    await ctx.db.patch(g._id, { state: a.apart ? "apart" : "open" });
    return null;
  },
});
