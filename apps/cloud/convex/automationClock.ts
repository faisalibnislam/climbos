// Automations that start by the clock, and the address other apps send to.
import { v } from "convex/values";
import type { Filter } from "@climbos/crm";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { httpAction, internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { limit } from "./access";
import { clockOf, crmPart, dayIn, plusDays, rulesOf, triggerWords, type Trigger } from "./automationGraph";
import { enter, type Auto, type Entry } from "./automationRuns";
import { codeOf } from "./crm";
import { openCrm } from "./crmLink";
import { DAY, isEmail, MINUTE, normEmail, sha256 } from "./lib";

const LEASE = 12 * MINUTE, PAGE = 50, MOST_BODY = 64_000;

/** Sets when it looks next. A look that was cut off by a pause goes on first. */
export async function setClock(ctx: MutationCtx, a: Auto, e: Entry, after: number) {
  const at = a.looking ? after : clockOf(e, after);
  await ctx.db.patch(a._id, { nextAt: at ?? undefined });
  if (at !== null) await ctx.scheduler.runAt(at, internal.automationClock.due, {});
}
/** Starts looking for every automation whose time has come. While one looks, its `nextAt` is when that look counts as lost. */
export const due = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const a of await ctx.db.query("automations").withIndex("by_next", (q) => q.gt("nextAt", 0).lte("nextAt", now)).take(50)) {
      const looking = a.looking ?? { stamp: String(a.nextAt), at: now };
      await ctx.db.patch(a._id, { looking, nextAt: now + LEASE });
      await ctx.scheduler.runAfter(0, internal.automationClock.gather, { automation: a._id, stamp: looking.stamp });
    }
    return null;
  },
});
export const job = internalQuery({ args: { automation: v.id("automations"), stamp: v.string() }, handler: async (ctx, a) => { const x = await ctx.db.get(a.automation); return x?.state === "on" && x.looking?.stamp === a.stamp && x.entry ? { team: x.team, entry: x.entry, cursor: x.looking.cursor } : null; } });

const found = v.object({ id: v.string(), of: v.union(v.literal("person"), v.literal("company"), v.literal("deal"), v.literal("invoice")), key: v.string(), title: v.string(), person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), email: v.optional(v.string()), data: v.optional(v.record(v.string(), v.any())) });
/** One page of whoever its time has come for. Whether they match the whole filter is looked at for each, right before they enter. */
export const gather = internalAction({
  args: { automation: v.id("automations"), stamp: v.string() },
  handler: async (ctx, at): Promise<null> => {
    const j = await ctx.runQuery(internal.automationClock.job, at);
    if (!j) return null;
    const e = JSON.parse(j.entry) as Entry, t = e.trigger, day = dayIn(Number(at.stamp), e.zone), list: (typeof found.type)[] = [];
    let next: string | null = null;
    try {
      if (t.kind === "overdue") { const p: { list: (typeof found.type)[]; next: string | null } = await ctx.runQuery(internal.automationClock.late, { team: j.team, day, days: t.days, cursor: j.cursor ?? null }); list.push(...p.list); next = p.next; }
      else if (t.kind === "clock" || t.kind === "date" || t.kind === "quiet") {
        const crm = await openCrm(ctx, j.team), of = t.kind === "quiet" ? "deal" as const : t.of;
        const ask: Filter = t.kind === "quiet" ? (t.stages.length ? { match: "all", rules: [{ field: "stage", op: "any", value: t.stages }] } : { match: "all", rules: [] }) : crmPart(rulesOf(t.filter)), want = t.kind === "date" ? plusDays(day, -t.days) : "", field = t.kind === "date" ? t.field! : "";
        // A day wider on both sides, because a time may fall on another day in the automation's own zone.
        const filter: Filter = t.kind === "date" ? { match: "all", rules: [ask, { field, op: "after", value: plusDays(want, -2) }, { field, op: "before", value: plusDays(want, 2) }] } : ask;
        const page = await crm.list(of, { filter, sort: { field: "createdAt", down: false }, limit: PAGE, cursor: j.cursor }), over = t.kind === "quiet" ? ((await crm.fields("deal")).find((f) => f.key === "stage")?.choices ?? []).filter((c) => /^(won|customer|closed_won|lost|closed_lost)$/i.test(c.value) || /^(won|lost)$/i.test(c.label)).map((c) => c.value) : [];
        next = page.next;
        const since: number[] = t.kind === "quiet" && page.items.length ? await ctx.runQuery(internal.automationClock.still, { team: j.team, deals: page.items.map((i) => ({ id: i.id, at: i.createdAt })) }) : [];
        page.items.forEach((i, n) => {
          const one = { id: i.id, of, title: i.title, [of]: i.id };
          if (t.kind === "clock") list.push({ ...one, key: `clock:${at.stamp}:${i.id}` });
          else if (t.kind === "date") { const x = i.values[field], is = typeof x === "string" ? (x.length > 10 && Number.isFinite(Date.parse(x)) ? dayIn(Date.parse(x), e.zone) : x.slice(0, 10)) : ""; if (is === want) list.push({ ...one, key: `date:${field}:${is}:${i.id}` }); }
          else if ((t.stages.length || !over.includes(String(i.values.stage))) && since[n]! <= Number(at.stamp) - t.days * DAY) list.push({ ...one, key: `quiet:${i.id}:${since[n]}` });
        });
      }
    } catch (err) { if (!codeOf(err)) throw err; return null; } // the CRM is out of reach. The clock comes back when this look counts as lost.
    await ctx.runMutation(internal.automationClock.gathered, { ...at, cursor: j.cursor, next, list });
    return null;
  },
});
/** Since when each deal has been in its stage. */
export const still = internalQuery({
  args: { team: v.id("teams"), deals: v.array(v.object({ id: v.string(), at: v.number() })) },
  handler: async (ctx, a) => await Promise.all(a.deals.map(async (d) => (await ctx.db.query("happenings").withIndex("by_deal", (q) => q.eq("team", a.team).eq("deal", d.id)).order("desc").take(100)).find((h) => h.kind === "deal.moved")?.at ?? d.at)),
});
/** Invoices that are sent, not paid, and late by `days`. Older ones are left alone, so turning this on doesn't write to everyone who ever paid late. */
export const late = internalQuery({
  args: { team: v.id("teams"), day: v.string(), days: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.query("invoices").withIndex("by_state", (q) => q.eq("team", a.team).eq("state", "sent")).paginate({ cursor: a.cursor, numItems: PAGE }), to = plusDays(a.day, -a.days), from = plusDays(to, -30);
    return { next: p.isDone ? null : p.continueCursor, list: p.page.filter((i) => { const d = i.due.slice(0, 10); return d <= to && d > from; }).map((i) => ({ id: i.invoice, of: "invoice" as const, key: `overdue:${i.invoice}`, title: i.customer, person: i.person, company: i.company, deal: i.deal, email: i.email || undefined, data: { invoice: i.invoice, number: i.number, due: i.due, total: i.total, currency: i.currency, link: i.link ?? "" } })) };
  },
});
const CAUSE: Partial<Record<Trigger["kind"], (t: Trigger) => string>> = { clock: () => "It was time", date: (t) => triggerWords(t), quiet: (t) => triggerWords(t), overdue: (t) => triggerWords(t) };
/** Lets a page in and goes on with the next. Doing the same page twice lets nobody in twice. */
export const gathered = internalMutation({
  args: { automation: v.id("automations"), stamp: v.string(), cursor: v.optional(v.string()), next: v.union(v.string(), v.null()), list: v.array(found) },
  handler: async (ctx, g) => {
    const a = await ctx.db.get(g.automation);
    if (!a || a.state !== "on" || a.looking?.stamp !== g.stamp || a.looking.cursor !== g.cursor || !a.entry) return null;
    const e = JSON.parse(a.entry) as Entry, cause = CAUSE[e.trigger.kind]?.(e.trigger) ?? "";
    for (const x of g.list) await enter(ctx, a, { key: x.key, who: x.of === "invoice" ? `invoice:${x.id}` : x.id, person: x.person, company: x.company, deal: x.deal, email: x.email, title: x.title, cause, data: x.data ?? {}, chain: 0 });
    const now = Date.now();
    if (g.next) { await ctx.db.patch(a._id, { looking: { stamp: g.stamp, cursor: g.next, at: now }, nextAt: now + LEASE }); await ctx.scheduler.runAfter(0, internal.automationClock.gather, { automation: a._id, stamp: g.stamp }); return null; }
    await ctx.db.patch(a._id, { looking: undefined });
    await setClock(ctx, { ...a, looking: undefined }, e, now);
    return null;
  },
});

// Another app sends a message

const said = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Up to 40 plain values, the nested ones under names such as `customer_email`. Everything else in the message is left out. */
export function flat(body: Record<string, unknown>) {
  const out: Record<string, string | number | boolean> = {};
  const walk = (x: Record<string, unknown>, at: string, deep: number) => { for (const [k, y] of Object.entries(x)) {
    const name = `${at}${k.replace(/[^A-Za-z0-9_]/g, "_")}`.slice(0, 60);
    if (Object.keys(out).length >= 40) return;
    if (typeof y === "string") out[name] = y.slice(0, 150); else if (typeof y === "number" || typeof y === "boolean") out[name] = y; else if (y && typeof y === "object" && !Array.isArray(y) && deep < 3) walk(y as Record<string, unknown>, `${name}_`, deep + 1);
  } };
  walk(body, "", 0);
  // These mean something to climbOS itself.
  for (const k of ["earlier", "automation", "run", "chain", "import", "invoice"]) delete out[k];
  return out;
}
/** The address itself is the secret. The same message, told by its id or by what it says, counts once. */
export const door = httpAction(async (ctx, request) => {
  if (Number(request.headers.get("content-length") ?? 0) > MOST_BODY) return said(413);
  const raw = await request.text(), id = new URL(request.url).pathname.split("/")[3] ?? "";
  if (raw.length > MOST_BODY) return said(413);
  if (!/^[\w-]{20,100}$/.test(id)) return said(404);
  let body: Record<string, unknown>;
  try { const x = JSON.parse(raw || "{}") as unknown; if (!x || typeof x !== "object" || Array.isArray(x)) return said(400, { error: "Send a JSON object." }); body = x as Record<string, unknown>; } catch { return said(400, { error: "Send a JSON object." }); }
  const given = request.headers.get("webhook-id") ?? request.headers.get("idempotency-key") ?? (typeof body.id === "string" || typeof body.id === "number" ? String(body.id) : null);
  const key = await sha256(given ?? `${dayIn(Date.now(), "UTC")}:${raw}`), data = flat(body), email = Object.entries(data).find(([k, x]) => /(^|_)e?_?mail(_address)?$/i.test(k) && typeof x === "string" && isEmail(x.trim()))?.[1];
  const got: "gone" | "busy" | "taken" = await ctx.runMutation(internal.automationClock.told, { door: id, key, email: email === undefined ? undefined : normEmail(String(email)), data });
  return got === "gone" ? said(404) : got === "busy" ? said(429, { error: "Too many messages. Send them more slowly." }) : said(202, { ok: true });
});
export const told = internalMutation({
  args: { door: v.string(), key: v.string(), email: v.optional(v.string()), data: v.record(v.string(), v.any()) },
  handler: async (ctx, m): Promise<"gone" | "busy" | "taken"> => {
    const a: Doc<"automations"> | null = await ctx.db.query("automations").withIndex("by_door", (q) => q.eq("door", m.door)).unique(), t = a?.entry && a.state === "on" ? (JSON.parse(a.entry) as Entry).trigger : null;
    if (!a || a.gone || t?.kind !== "hook") return "gone";
    try { await limit(ctx, `automationDoor:${a._id}`, 300, MINUTE); } catch { return "busy"; }
    await enter(ctx, a, { key: `hook:${m.key}`, who: m.email ?? `hook:${m.key}`, email: m.email, title: m.email ?? "A message from another app", cause: "Another app sent a message", data: m.data, chain: 0 });
    return "taken";
  },
});
