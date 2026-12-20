// Invoices in Involets, made from a deal. Every amount is a whole number of the currency's smallest unit. An amount that can't be written that way is refused, never rounded.
import { v } from "convex/values";
import type { Item, Money } from "@climbos/crm";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit } from "./access";
import { openCrm } from "./crmLink";
import { happen } from "./happenings";
import { DAY, fail, HOUR, isEmail, MINUTE, normEmail, text } from "./lib";
import { PartnerError } from "./partner/http";
import * as involets from "./partner/involets";
import type { Invoice, Line } from "./partner/involets";
import { enter, job, linkOf, told } from "./partners";

const who = { token: v.string(), team: v.id("teams") }, reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) };
const state = v.union(v.literal("draft"), v.literal("sent"), v.literal("paid"), v.literal("void"));
const invoice = v.object({
  id: v.string(), number: v.string(), state, currency: v.string(), subtotal: v.number(), tax: v.number(), total: v.number(), issued: v.string(), due: v.string(), customer: v.string(), email: v.string(), reference: v.string(), link: v.optional(v.string()), sentAt: v.union(v.number(), v.null()), paidAt: v.union(v.number(), v.null()),
});

// Money

const NO_CENTS = new Set("BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ")), THREE = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
export const digits = (currency: string) => (NO_CENTS.has(currency) ? 0 : THREE.has(currency) ? 3 : 2);
/** 12.5 US dollars is 1250. Null when it has more decimals than the currency. */
export function minor(amount: number, currency: string): number | null { const x = amount * 10 ** digits(currency), n = Math.round(x); return Number.isSafeInteger(n) && Math.abs(x - n) < 1e-6 * Math.max(1, Math.abs(x) * 1e-6) ? n : null; }
export const written = (n: number, currency: string) => { const d = digits(currency), s = String(Math.abs(n)).padStart(d + 1, "0"); return `${n < 0 ? "-" : ""}${d ? `${s.slice(0, -d)}.${s.slice(-d)}` : s} ${currency}`; };
/** One line's amount. Refuses half a cent. */
function amountOf(l: Line) {
  const x = l.quantity * l.price;
  if (!Number.isSafeInteger(x) || x % 1000) fail("invalid", `“${l.text}” doesn’t come to a whole amount. Change its quantity or price.`);
  return x / 1000;
}

// Making one

type Wanted = { deal?: string; person?: string; company?: string; currency?: string; lines?: { text: string; quantity: number; price: number }[]; due?: string; note?: string };
type Prepared = { deal: string | null; person: string | null; company: string | null; customer: string; email: string; currency: string; lines: { text: string; quantity: number; price: number }[]; due: string; note: string; subtotal: number };
const ref = (x: unknown) => (x && typeof x === "object" && "id" in x ? String((x as { id: string }).id) : undefined);
/** Looks everything up in the team's own CRM and fills in what wasn't said: one line with the deal's name and amount, due in 14 days. */
async function prepared(crm: Awaited<ReturnType<typeof openCrm>>, a: Wanted): Promise<Prepared & { exact: Line[] }> {
  const get = async (kind: "deal" | "person" | "company", id: string | undefined): Promise<Item | null> => (id ? ((await crm.get(kind, [id]))[0] ?? fail("not_found", `That ${kind} isn’t in the CRM.`)) : null);
  const deal = await get("deal", a.deal), [person, given] = await Promise.all([get("person", a.person ?? ref(deal?.values.person)), get("company", a.company ?? ref(deal?.values.company))]), company = given ?? (await get("company", ref(person?.values.company)));
  if (!person && !company) fail("invalid", deal ? "Add a person or a company to the deal first." : "Choose who the invoice is for.");
  const worth = deal?.values.amount as Money | null | undefined, currency = (a.currency ?? worth?.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail("invalid", "Choose a currency, such as USD.");
  let lines = a.lines ?? [];
  if (!lines.length) {
    if (!deal || !worth) fail("invalid", "Add at least one line, or an amount to the deal.");
    if (worth.currency !== currency) fail("invalid", `The deal is in ${worth.currency}. Use that currency, or type the lines yourself.`);
    lines = [{ text: deal.title, quantity: 1, price: minor(worth.amount, currency) ?? fail("invalid", `The deal’s amount has more decimals than ${currency} has. Change it first.`) }];
  }
  if (lines.length > 100) fail("invalid", "An invoice can have 100 lines.");
  const exact = lines.map((l) => {
    const line = text(l.text, "What the line is for", 500), q = Math.round(l.quantity * 1000);
    if (!Number.isFinite(l.quantity) || q <= 0 || q > 1e9 || Math.abs(l.quantity * 1000 - q) > 1e-6) fail("invalid", `Use a quantity above 0 with at most 3 decimals for “${line}”.`);
    if (!Number.isSafeInteger(l.price) || Math.abs(l.price) > 1e12) fail("invalid", `The price of “${line}” isn’t a whole number of the currency’s smallest unit.`);
    return { text: line, quantity: q, price: l.price };
  }), subtotal = exact.reduce((n, l) => n + amountOf(l), 0);
  if (subtotal <= 0 || !Number.isSafeInteger(subtotal)) fail("invalid", "The invoice has to come to more than 0.");
  const today = new Date().toISOString().slice(0, 10), due = a.due ?? new Date(Date.now() + 14 * DAY).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due || due < today) fail("invalid", "Choose a due date from today on.");
  const emails = (person?.values.emails as string[] | undefined) ?? [];
  return { deal: deal?.id ?? null, person: person?.id ?? null, company: company?.id ?? null, customer: (company ?? person)!.title, email: emails[0] && isEmail(normEmail(emails[0])) ? normEmail(emails[0]) : "", currency, exact, lines: exact.map((l) => ({ ...l, quantity: l.quantity / 1000 })), due, note: (a.note ?? "").trim().slice(0, 2000), subtotal };
}
const wanted = { deal: v.optional(v.string()), person: v.optional(v.string()), company: v.optional(v.string()), currency: v.optional(v.string()), /** price: a whole number of the smallest unit, such as cents. */ lines: v.optional(v.array(v.object({ text: v.string(), quantity: v.number(), price: v.number() }))), /** Such as 2027-01-31. */ due: v.optional(v.string()), note: v.optional(v.string()) };
/** What the invoice would say, without making it. Tax is added by Involets, so it isn't here. */
export const preview = internalAction({
  args: { ...who, ...wanted },
  handler: async (ctx, a): Promise<Prepared> => { const { team } = await enter(ctx, a, "involets", "write"), { exact: _, ...p } = await prepared(await openCrm(ctx, team), a); return p; },
});
/** Makes a draft. Nothing is sent. The same `key` makes one invoice, however often it is asked. */
export const make = internalAction({
  args: { ...who, ...wanted, key: v.string() },
  handler: async (ctx, a): Promise<Shown> => {
    const { team, user, door } = await enter(ctx, a, "involets", "write"), key = text(a.key, "The key", 100, 8), p = await prepared(await openCrm(ctx, team), a);
    await ctx.runMutation(internal.invoices.gate, { team });
    const made = await told((async () => {
      const customer = await involets.customer(door, { reference: p.company ? `company:${p.company}` : `person:${p.person}`, name: p.customer, email: p.email });
      return await involets.draft(door, { customer, currency: p.currency, due: p.due, note: p.note, lines: p.exact }, `${team}:${key}`);
    })());
    const about = { person: p.person ?? undefined, company: p.company ?? undefined, deal: p.deal ?? undefined, by: user };
    await ctx.runMutation(internal.invoices.keep, { team, list: [made], asOf: Date.now(), about });
    if (made.subtotal !== p.subtotal || made.currency !== p.currency) fail("invalid", `Involets made the draft for ${written(made.subtotal, made.currency)} instead of ${written(p.subtotal, p.currency)}. Check it there before you send it.`);
    return (await ctx.runQuery(internal.invoices.one, { team, id: made.id }))!;
  },
});
export const gate = internalMutation({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => { await limit(ctx, `invoices:${team}`, 100, HOUR); } });

// Sending one

/** Emails it to the customer. `total` and `currency` are what the person said yes to: with any other amount nothing is sent. Owners and admins only, because it goes to a customer. */
export const send = internalAction({
  args: { ...who, id: v.string(), total: v.number(), currency: v.string() },
  handler: async (ctx, a): Promise<Shown> => {
    const { team, door } = await enter(ctx, a, "involets", "admin");
    await ctx.runMutation(internal.invoices.begin, { team, id: a.id, total: a.total, currency: a.currency });
    try {
      const sent = await told(involets.send(door, a.id, a.total).catch(async (e) => {
        if (!(e instanceof PartnerError) || !["offline", "server"].includes(e.code)) throw e;
        // No answer doesn't mean it wasn't sent.
        const now = await involets.one(door, a.id).catch(() => fail("partner_offline", "Involets didn’t answer, so the invoice may have been sent. Look there before you try again."));
        if (now.state === "draft") throw e;
        return now;
      }));
      await ctx.runMutation(internal.invoices.keep, { team, list: [sent], asOf: Date.now() });
    } finally { await ctx.runMutation(internal.invoices.free, { team, id: a.id }); }
    return (await ctx.runQuery(internal.invoices.one, { team, id: a.id }))!;
  },
});
const of = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) => await ctx.db.query("invoices").withIndex("by_invoice", (q) => q.eq("team", team).eq("invoice", id)).unique();
export const begin = internalMutation({
  args: { team: v.id("teams"), id: v.string(), total: v.number(), currency: v.string() },
  handler: async (ctx, a) => {
    const i = await of(ctx, a.team, a.id);
    if (!i) fail("not_found", "That invoice isn’t here.");
    if (i.state !== "draft") fail("invalid", i.state === "void" ? "That invoice was cancelled in Involets." : "That invoice was sent already.");
    if ((i.busy ?? 0) > Date.now()) fail("slow_down", "That invoice is being sent.");
    if (i.total !== a.total || i.currency !== a.currency) fail("invalid", `The invoice is now ${written(i.total, i.currency)}. Look at it again before you send it.`);
    if (!isEmail(normEmail(i.email))) fail("invalid", "The customer has no email address in Involets. Add one there first.");
    await ctx.db.patch(i._id, { busy: Date.now() + 2 * MINUTE });
  },
});
export const free = internalMutation({ args: { team: v.id("teams"), id: v.string() }, handler: async (ctx, a) => { const i = await of(ctx, a.team, a.id); if (i) await ctx.db.patch(i._id, { busy: undefined }); } });

// Hearing what happened to them

export const sync = internalAction({
  args: { team: v.id("teams"), cursor: v.optional(v.string()), began: v.optional(v.number()) },
  handler: async (ctx, a): Promise<null> => {
    await job(ctx, a.team, "involets", async (door) => {
      const began = a.began ?? Date.now(), asOf = Date.now(), page = await involets.invoices(door, { since: Math.max(0, door.seenTo - HOUR), cursor: a.cursor });
      await ctx.runMutation(internal.invoices.keep, { team: a.team, list: page.items, asOf });
      if (page.next) await ctx.scheduler.runAfter(500, internal.invoices.sync, { team: a.team, cursor: page.next, began }); else await ctx.runMutation(internal.partners.seen, { link: door.id, to: began });
    });
    return null;
  },
});
export const keep = internalMutation({
  args: { team: v.id("teams"), list: v.array(invoice), asOf: v.number(), about: v.optional(v.object({ person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), by: v.optional(v.id("users")) })) },
  handler: async (ctx, a) => {
    const l = await linkOf(ctx, a.team, "involets");
    if (!l) return;
    for (const i of a.list) {
      const old = await of(ctx, a.team, i.id), [kind, record] = i.reference.split(":"), theirs = { person: kind === "person" ? record : undefined, company: kind === "company" ? record : undefined };
      const about = { person: a.about?.person ?? old?.person ?? theirs.person, company: a.about?.company ?? old?.company ?? theirs.company, deal: a.about?.deal ?? old?.deal, by: a.about?.by ?? old?.by };
      if (old && old.asOf > a.asOf) { await ctx.db.patch(old._id, about); continue; }
      const row = { ...about, number: i.number, state: i.state, customer: i.customer, email: i.email, currency: i.currency, subtotal: i.subtotal, tax: i.tax, total: i.total, due: i.due, link: i.link, sentAt: i.sentAt ?? undefined, paidAt: i.paidAt ?? undefined, asOf: a.asOf };
      if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("invoices", { team: a.team, invoice: i.id, at: i.sentAt ?? (Date.parse(i.issued) || Date.now()), ...row });
      const tell = async (kind: "invoice.sent" | "invoice.paid", at: number, word: string) =>
        await happen(ctx, a.team, { kind, title: `Invoice ${i.number} ${word}: ${written(i.total, i.currency)}`, key: `invoice:${i.id}:${kind}`, person: about.person, company: about.company, deal: about.deal, email: i.email || undefined, about: i.id, at, data: { invoice: i.id, number: i.number, total: i.total, currency: i.currency, ...(at < l.createdAt ? { earlier: true } : {}) } });
      if (i.sentAt && i.state !== "draft") await tell("invoice.sent", i.sentAt, "sent");
      if (i.paidAt && i.state === "paid") await tell("invoice.paid", i.paidAt, "paid");
    }
  },
});

// Reading

const overdue = (i: Doc<"invoices">) => i.state === "sent" && Boolean(i.due) && i.due < new Date().toISOString().slice(0, 10);
const shown = (i: Doc<"invoices">) => ({ id: i.invoice, number: i.number, state: i.state, overdue: overdue(i), customer: i.customer, email: i.email, person: i.person ?? null, company: i.company ?? null, deal: i.deal ?? null, currency: i.currency, /** Whole numbers of the currency's smallest unit. */ subtotal: i.subtotal, tax: i.tax, total: i.total, digits: digits(i.currency), due: i.due, link: i.link ?? null, at: i.at, sentAt: i.sentAt ?? null, paidAt: i.paidAt ?? null });
type Shown = ReturnType<typeof shown>;
export const one = internalQuery({ args: { team: v.id("teams"), id: v.string() }, handler: async (ctx, a): Promise<Shown | null> => { const i = await of(ctx, a.team, a.id); return i && shown(i); } });
export const get = internalQuery({ args: { ...reader, id: v.string() }, handler: async (ctx, a): Promise<Shown> => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), i = await of(ctx, team._id, a.id); if (!i) fail("not_found", "That invoice isn’t here."); return shown(i); } });
/** The newest first. `before` is the `at` of the last one shown. */
export const list = internalQuery({
  args: { ...reader, state: v.optional(state), person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()), before: v.optional(v.number()), most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, end = a.before ?? Number.MAX_SAFE_INTEGER, most = Math.min(Math.max(a.most ?? 50, 1), 100), q = ctx.db.query("invoices");
    if ([a.state, a.person, a.company, a.deal].filter(Boolean).length > 1) fail("invalid", "Ask for one state or one record at a time.");
    const l = await (a.deal ? q.withIndex("by_deal", (x) => x.eq("team", t).eq("deal", a.deal).lt("at", end)) : a.company ? q.withIndex("by_company", (x) => x.eq("team", t).eq("company", a.company).lt("at", end)) : a.person ? q.withIndex("by_person", (x) => x.eq("team", t).eq("person", a.person).lt("at", end))
      : a.state ? q.withIndex("by_state", (x) => x.eq("team", t).eq("state", a.state!).lt("at", end)) : q.withIndex("by_team", (x) => x.eq("team", t).lt("at", end))).order("desc").take(most + 1);
    return { items: l.slice(0, most).map(shown), next: l.length > most ? l[most - 1]!.at : null };
  },
});
/** What a company was sent, paid and still owes, for each currency on its own. `partial` when it has more than 2,000 invoices. */
export const totals = internalQuery({
  args: { ...reader, company: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("team", team._id).eq("company", a.company)).order("desc").take(2001), by = new Map<string, { currency: string; digits: number; count: number; sent: number; paid: number; owed: number; overdue: number }>();
    for (const i of l.slice(0, 2000)) {
      if (i.state !== "sent" && i.state !== "paid") continue;
      const t = by.get(i.currency) ?? { currency: i.currency, digits: digits(i.currency), count: 0, sent: 0, paid: 0, owed: 0, overdue: 0 };
      t.count++; t.sent += i.total; if (i.state === "paid") t.paid += i.total; else { t.owed += i.total; if (overdue(i)) t.overdue += i.total; }
      by.set(i.currency, t);
    }
    return { totals: [...by.values()], partial: l.length > 2000 };
  },
});
