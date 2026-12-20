// The growth agent beyond the website: what it is told, which of its ideas are kept, and the draft a person makes from one.
// It is told totals and the team's own names for things, never who anyone is or what they wrote. An idea that doesn't pass the checks of the real segments, emails and automations is dropped. Making one only ever makes a draft.
import { v, type VAny, type Validator } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { acting, caller } from "./access";
import { blank, graph as graphShape, HOLE, orderOf, problemsOf, stepWords, tidy, triggerWords, type Graph } from "./automationGraph";
import { docOf, fieldsOf, goodLink, linksOf, PLAIN, problemsOf as letterProblems, type EmailDoc } from "./campaign/letter";
import { codeOf } from "./crm";
import { enter } from "./crmLink";
import { DAY, fail, MINUTE } from "./lib";
import type { AnyFilter } from "./segments";
import { bareHost, SMALL } from "./traffic";

const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") };
export type Draft =
  | { kind: "segment"; name: string; filter: AnyFilter; /** How many matched when it was suggested. */ people: number; exact: boolean }
  | { kind: "email"; name: string; segment: string; segmentName: string; subject: string; preview: string; /** The first lines, for the card. */ lines: string[]; doc: EmailDoc }
  | { kind: "automation"; name: string; when: string; /** Its steps in words. */ steps: string[]; emails: number; graph: Graph };
export type Kind = "website" | Draft["kind"];

/** People write addresses and numbers into names. Those stay here. */
const hide = (s: string) => s.replace(/[^\s@<>"]+@[^\s@<>"]+/g, "•••").replace(/\+?\d[\d\s().-]{6,}\d/g, "•••").replace(/\s+/g, " ").trim().slice(0, 80);
const refused = (e: unknown) => ["forbidden", "not_found", "signed_out", "suspended", "limit"].includes(codeOf(e)?.code ?? "");

// What it is told

/** What exists, by the team's own names. Also the only ids an idea may use. */
export const known = internalQuery({
  args: who,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id;
    const [segments, forms, autos, sites, tests, moves] = await Promise.all([
      ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", t).eq("deletedAt", undefined)).take(60), ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", t)).take(60), ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(60),
      ctx.db.query("trafficSites").withIndex("by_team", (q) => q.eq("team", t)).take(20), ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(50), ctx.db.query("moves").withIndex("by_site", (q) => q.eq("team", t).eq("host", "")).order("desc").take(60),
    ]);
    return {
      segments: segments.map((s) => ({ id: s._id as string, name: s.name, people: s.tally.all ?? 0, can_be_emailed: s.tally.may ?? 0 })), forms: forms.map((f) => ({ id: f.form, title: f.title })),
      automations: autos.filter((x) => !x.gone).map((x) => ({ name: x.name, state: x.state })), hosts: [...new Set([...sites, ...tests].map((x) => bareHost(x.host)))],
      tried: moves.filter((m) => m.state !== "suggested").slice(0, 30).map((m) => ({ kind: m.kind!, title: m.title, state: m.state })),
    };
  },
});
type Told = { can: Kind[]; /** Something other than a website's problems to go on. */ enough: boolean; /** Data for the prompt. */ facts: unknown };
export const facts = internalAction({
  args: who,
  handler: async (ctx, a): Promise<Told> => {
    const all: Awaited<ReturnType<typeof look>> = await look(ctx, a);
    // A key, or a team without a CRM, can't make drafts. Their ideas stay about the website.
    const crm = a.team ? await enter(ctx, { token: a.token, team: a.team }, true).then((x) => x.crm, () => null) : null;
    if (!crm) return { can: ["website"], enough: false, facts: null };
    const [person, deal, sales] = await Promise.all([crm.fields("person"), crm.fields("deal"), ctx.runAction(internal.reports.sales, a) as Promise<{ numbers: { won: number; lost: number; winRate: unknown; daysToWin: unknown }; open: { label: string; n: number }[] | null }>]).catch((e) => { if (refused(e)) throw e; return [[], [], null] as const; });
    const { overview: o, marketing: m, known: k } = all, n = (x: { n: number; before: number } | null) => x && { last_30_days: x.n, the_30_days_before: x.before };
    const fields = person.filter((f) => !["record", "member", "name"].includes(f.type)).slice(0, 60).map((f) => ({ key: f.key, label: hide(f.label), type: f.type, choices: f.choices?.slice(0, 20).map((c) => c.value) }));
    return {
      can: person.length ? ["website", "segment", "email", "automation"] : ["website"],
      enough: Boolean(o.people.n || o.visits?.n || o.answers?.n || o.clicks.n || m.campaignsTotal || k.segments.some((s) => s.people) || sales?.open?.some((s) => s.n)),
      facts: {
        new_people: n(o.people), website_visits: n(o.visits), form_answers: n(o.answers), meetings_booked: n(o.meetings), clicks_in_emails: n(o.clicks), from_visit_to_won_deal: o.funnel,
        forms: k.forms.map((f) => ({ id: f.id, title: hide(f.title), answers: m.forms?.find((x) => x.id === f.id)?.n ?? 0 })),
        campaigns: m.campaigns.slice(0, 15).map((c) => ({ name: hide(c.name), delivered: c.delivered, clicked_percent: c.clickedShare, unsubscribed_percent: c.stoppedShare, too_few_to_say: c.small })),
        segments: k.segments.map((s) => ({ ...s, name: hide(s.name), joined: m.segments.find((x) => x.id === s.id)?.joined ?? 0, left: m.segments.find((x) => x.id === s.id)?.left ?? 0 })),
        deals: sales && { won: sales.numbers.won, lost: sales.numbers.lost, win_rate: sales.numbers.winRate, days_to_win: sales.numbers.daysToWin, open_by_stage: sales.open?.map((s) => ({ stage: hide(s.label), deals: s.n })) ?? null },
        deal_stages: deal.find((f) => f.key === "stage")?.choices?.map((c) => ({ value: c.value, label: hide(c.label) })) ?? [],
        automations: k.automations.map((x) => ({ ...x, name: hide(x.name) })), websites: k.hosts, fields_of_a_person: fields, tried_before: k.tried.map((x) => ({ ...x, title: hide(x.title) })),
      },
    };
  },
});
async function look(ctx: ActionCtx, a: { token: string; team: Id<"teams"> | null }) {
  const names = await ctx.runQuery(internal.growthPlan.known, a), [overview, marketing] = await Promise.all([ctx.runQuery(internal.reports.overview, a), ctx.runQuery(internal.reports.marketing, a)]);
  return { overview, marketing, known: names } as { overview: Overview; marketing: Marketing; known: Known };
}
type Two = { n: number; before: number };
type Overview = { people: Two; visits: Two | null; answers: Two | null; meetings: Two | null; clicks: Two; funnel: { id: string; n: number; share: number | null; small: boolean }[] };
type Marketing = { campaigns: { name: string; delivered: number; clickedShare: number | null; stoppedShare: number | null; small: boolean }[]; campaignsTotal: number; forms: { id: string; n: number }[] | null; segments: { id: string; joined: number; left: number }[] };
type Known = { segments: { id: string; name: string; people: number; can_be_emailed: number }[]; forms: { id: string; title: string }[]; automations: { name: string; state: string }[]; hosts: string[]; tried: { kind: Draft["kind"]; title: string; state: string }[] };

// What is kept

const said = { title: v.string(), why: v.string(), expect: v.string(), source: v.string() };
const idea = v.union(
  v.object({ ...said, kind: v.literal("website"), problem: v.string(), change: v.string(), before: v.string(), after: v.string() }),
  v.object({ ...said, kind: v.literal("segment"), name: v.string(), filter: v.any() }),
  v.object({ ...said, kind: v.literal("email"), name: v.string(), segment: v.string(), subject: v.string(), preview: v.string(), paragraphs: v.array(v.string()), button: v.string(), link: v.string() }),
  v.object({ ...said, kind: v.literal("automation"), name: v.string(), graph: v.any() }),
);
const kept = v.object({ kind: v.union(v.literal("website"), v.literal("segment"), v.literal("email"), v.literal("automation")), ...said, problem: v.string(), change: v.string(), before: v.string(), after: v.string(), draft: v.optional(v.string()) });

/** Whether a value has the shape of a Convex validator, so one wrong idea can be left out without failing the call. */
function is<T>(shape: Validator<T, any, any>, x: unknown): x is T {
  const s = shape as unknown as VAny & { fields: Record<string, VAny>; members: VAny[]; element: VAny; value: unknown }, kind = s.kind as string, whole = (o: unknown): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o);
  if (x === undefined) return (s.isOptional as string) === "optional";
  if (kind === "any") return true;
  if (kind === "union") return s.members.some((m) => is(m, x));
  if (kind === "literal") return x === s.value;
  if (kind === "array") return Array.isArray(x) && x.every((y) => is(s.element, y));
  if (kind === "object") return whole(x) && Object.keys(x).every((k) => x[k] === undefined || Object.hasOwn(s.fields, k)) && Object.entries(s.fields).every(([k, m]) => is(m, x[k]));
  if (kind === "record") return whole(x) && Object.values(x).every((y) => is(s.value as VAny, y));
  return kind === "null" ? x === null : kind === "string" ? typeof x === "string" : kind === "float64" ? typeof x === "number" && Number.isFinite(x) : kind === "boolean" ? typeof x === "boolean" : false;
}
/** The real checks of an automation that is about to be turned on. */
const sound = (raw: unknown): Graph | null => { if (!is(graphShape, raw)) return null; const g = tidy(raw); return problemsOf(g).length ? null : g; };

/** Steps that stay inside climbOS or send an email people can read first. Sending data to another address, spending credit and changing records are for a person to add. */
const STEPS = new Set(["wait", "until", "hear", "check", "split", "email", "task", "note", "segment", "tell", "stop"]);
const WEB = /(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
/** Links only lead to the team's own websites, so nothing it read can put another one in an email. */
const ours = (hosts: string[], link: string) => { const g = goodLink(link); return g !== null && URL.canParse(g) && hosts.includes(bareHost(new URL(g).hostname)); };
const short = (s: string, most: number) => s.trim().length > 0 && s.trim().length <= most;

export const propose = internalAction({
  args: { ...write, ideas: v.array(v.any()) },
  handler: async (ctx, a): Promise<{ kept: number }> => {
    const { crm, team } = await enter(ctx, a, true), k = (await ctx.runQuery(internal.growthPlan.known, { token: a.token, team })) as Known;
    const person = await crm.fields("person"), company = await crm.fields("company"), stages = (await crm.fields("deal")).find((f) => f.key === "stage")?.choices?.map((c) => c.value) ?? [];
    const keyOk = (key: string) => (key.startsWith("company.") ? company.some((f) => f.key === key.slice(8)) : key === "name" || person.some((f) => f.key === key)), segmentOk = (s: string | undefined) => k.segments.some((x) => x.id === s);
    const count = (filter: unknown) => ctx.runAction(internal.segments.count, { token: a.token, team, filter }) as Promise<{ people: number; exact: boolean }>;
    const names = Object.fromEntries([...k.segments.map((s) => [s.id, s.name]), ...k.forms.map((f) => [f.id, f.title])]) as Record<string, string>;

    const segment = async (i: { name: string; filter: unknown }): Promise<Draft | null> => {
      if (!short(i.name, 100) || !(i.filter as AnyFilter | null)?.rules?.length) return null;
      const n = await count(i.filter);
      return n.people ? { kind: "segment", name: i.name.trim(), filter: i.filter as AnyFilter, people: n.people, exact: n.exact } : null;
    };
    const email = (i: { name: string; segment: string; subject: string; preview: string; paragraphs: string[]; button: string; link: string }): Draft | null => {
      const s = k.segments.find((x) => x.id === i.segment), lines = i.paragraphs.map((p) => p.trim()).filter(Boolean);
      const doc = docOf({ ...PLAIN, blocks: [{ id: "p1", type: "text", lines: lines.map((text) => ({ spans: [{ text }] })) }, ...(i.button.trim() || i.link.trim() ? [{ id: "p2", type: "button", text: i.button.trim(), link: i.link.trim() }] : [])] });
      if (!s?.can_be_emailed || !doc || !lines.length || !short(i.name, 100) || !short(i.subject, 150) || i.preview.length > 200 || /[\r\n]/.test(i.subject + i.preview) || letterProblems(doc).some((p) => p.stops)) return null;
      if (![...linksOf(doc), ...(lines.join(" ").match(WEB) ?? [])].every((l) => ours(k.hosts, l)) || ![...fieldsOf(doc, i.subject, i.preview).keys()].every(keyOk)) return null;
      return { kind: "email", name: i.name.trim(), segment: s.id, segmentName: s.name, subject: i.subject.trim(), preview: i.preview.trim(), lines: lines.slice(0, 3).map((l) => l.slice(0, 300)), doc };
    };
    const automation = async (i: { name: string; graph: unknown }): Promise<Draft | null> => {
      const raw = i.graph as Partial<Graph> | null;
      if (!short(i.name, 100) || !raw || typeof raw !== "object") return null;
      const g = sound({ ...blank(), again: raw.again ?? null, trigger: raw.trigger, first: raw.first, steps: raw.steps }), t = g?.trigger;
      if (!g || !t || t.kind === "hook" || ("of" in t && t.of !== "person") || (t.kind === "date" && !person.some((f) => f.key === t.field && (f.type === "date" || f.type === "time")))) return null;
      if (t.kind === "quiet" && !t.stages.every((s) => stages.includes(s))) return null;
      if (t.kind === "happening" && (t.imports || t.fields?.length || !t.details.every((d) => (t.what === "form.filled" ? k.forms.some((f) => f.id === d) : t.what === "deal.moved" ? stages.includes(d) : t.what?.startsWith("segment.") && segmentOk(d))) || (t.what?.startsWith("segment.") && !t.details.length))) return null;
      for (const s of g.steps) {
        if (!STEPS.has(s.kind) || ((s.kind === "task" || s.kind === "tell") && s.for !== "owner") || (s.kind === "segment" && !segmentOk(s.segment)) || (s.kind === "email" && (s.doc !== undefined || s.from !== undefined || s.topic !== undefined))) return null;
        if (s.kind === "hear" && (s.what?.startsWith("segment.") ? !segmentOk(s.detail) : s.detail !== undefined)) return null;
        const words = s.kind === "email" ? `${s.subject}\n${s.text ?? ""}` : s.kind === "task" || s.kind === "note" || s.kind === "tell" ? `${s.title}\n${s.body ?? ""}` : "";
        if (!(words.match(WEB) ?? []).every((l) => ours(k.hosts, l)) || ![...words.matchAll(HOLE)].every((m) => /^(deal|trigger)\./.test(m[1]!) || keyOk(m[1]!)) || words.replace(HOLE, "").includes("{{")) return null;
      }
      const filters = [...("filter" in t && t.filter ? [t.filter] : []), ...g.steps.flatMap((s) => (s.kind === "check" ? [s.filter] : []))];
      if (filters.length > 4) return null;
      for (const f of filters) await count(f); // says no when a field or value isn't there
      const by = new Map(g.steps.map((s) => [s.id, s]));
      return { kind: "automation", name: i.name.trim(), when: triggerWords(t, names), steps: orderOf(g).map((x) => stepWords(by.get(x)!, names)), emails: g.steps.filter((s) => s.kind === "email").length, graph: g };
    };

    const out = [];
    for (const raw of a.ideas.slice(0, 5)) {
      try {
        if (!is(idea, raw)) continue;
        const i = raw, base = { kind: i.kind, title: i.title, why: i.why, expect: i.expect, source: i.source, problem: "", change: "", before: "", after: "" };
        if (!short(i.title, 200) || !short(i.why, 2000)) continue;
        if (i.kind === "website") { if (short(i.change, 4000)) out.push({ ...base, problem: i.problem, change: i.change, before: i.before, after: i.after }); continue; }
        const d = i.kind === "segment" ? await segment(i) : i.kind === "email" ? email(i) : await automation(i);
        if (d && JSON.stringify(d).length < 200_000) out.push({ ...base, draft: JSON.stringify(d) });
      } catch (e) { if (refused(e) || codeOf(e)?.code.startsWith("crm_")) throw e; /* one of its ideas isn't right, so it is left out */ }
    }
    return out.length ? { kept: await ctx.runMutation(internal.growthPlan.keep, { ...a, ideas: out.slice(0, 3) }) } : { kept: 0 };
  },
});
/** Puts them in place of everything nobody has decided about. */
export const keep = internalMutation({
  args: { ...write, ideas: v.array(kept) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), now = Date.now(), old = await ctx.db.query("moves").withIndex("by_site", (q) => q.eq("team", team._id)).take(1000), good = [];
    await caller(ctx, a.token, a.team, "runs:write");
    for (const i of a.ideas) {
      if (i.kind !== "website") { good.push({ ...i, host: "", run: "" }); continue; }
      const p = await ctx.db.query("problems").withIndex("by_key", (q) => q.eq("team", team._id).eq("key", i.problem)).unique();
      if (p && p.state === "open" && !good.some((g) => g.problem === i.problem) && !old.some((m) => m.problem === i.problem && (m.state === "approved" || m.state === "measuring"))) good.push({ ...i, host: p.host, run: p.run });
    }
    if (!good.length) return 0;
    for (const m of old) if (m.state === "suggested") await ctx.db.delete(m._id);
    const own = old.filter((m) => m.kind), over = own.filter((m) => m.state === "dismissed" || m.state === "done").sort((x, y) => x.changed - y.changed).slice(0, Math.max(0, own.length - 100));
    for (const m of over) await ctx.db.delete(m._id);
    for (const { kind, ...i } of good) await ctx.db.insert("moves", { ...i, team: team._id, kind: kind === "website" ? undefined : kind, title: i.title.trim(), why: i.why.trim(), source: i.source.trim().slice(0, 200), before: i.before.slice(0, 1000), after: i.after.slice(0, 1000), expect: i.expect.trim().slice(0, 1000), hit: 0, of: 0, state: "suggested", at: now, changed: now });
    return good.length;
  },
});

// Making the draft

export const claim = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a): Promise<{ draft: Draft; made: string | null }> => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), key = ctx.db.normalizeId("moves", a.id), m = key && (await ctx.db.get(key));
    if (!m || m.team !== team._id) fail("not_found", "That idea doesn’t exist any more.");
    if (!m.kind || !m.draft) fail("invalid", "This idea changes the website. Approve it instead.");
    const draft = JSON.parse(m.draft) as Draft;
    if (m.made && !(await measuredOf(ctx, m, [])).gone) return { draft, made: m.made };
    if (m.making && m.making > Date.now() - 2 * MINUTE) fail("changed", "Someone is making this now. Look again in a moment.");
    await ctx.db.patch(m._id, { making: Date.now() });
    return { draft, made: null };
  },
});
export const settle = internalMutation({
  args: { ...write, id: v.id("moves"), made: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), m = await ctx.db.get(a.id);
    if (m?.team === team._id) await ctx.db.patch(m._id, { making: undefined, ...(a.made ? { made: a.made, state: m.kind === "segment" ? "done" : "approved", by: user._id, changed: Date.now() } : {}) });
    return null;
  },
});
/** Turns an idea into a draft, with the same functions and the same permissions as making it by hand. It never sends anything or turns anything on. Asking twice makes one. */
export const make = internalAction({
  args: { ...write, id: v.string(), zone: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ kind: Draft["kind"]; id: string }> => {
    const at = { token: a.token, team: a.team }, { draft: d, made } = (await ctx.runMutation(internal.growthPlan.claim, { ...at, id: a.id })) as { draft: Draft; made: string | null };
    if (made) return { kind: d.kind, id: made };
    const id = a.id as Id<"moves">; let campaign: string | undefined;
    try {
      let out: string;
      if (d.kind === "segment") out = (await ctx.runAction(internal.segments.create, { ...at, name: d.name, kind: "live", filter: d.filter })).id;
      else if (d.kind === "automation") out = (await ctx.runMutation(internal.automations.create, { ...at, name: d.name, graph: { ...d.graph, zone: a.zone ?? d.graph.zone } })).id;
      else {
        out = campaign = (await ctx.runMutation(internal.campaigns.create, { ...at, name: d.name, segment: d.segment })).id;
        await ctx.runMutation(internal.campaigns.save, { ...at, id: out, subject: d.subject, preview: d.preview });
        await ctx.runMutation(internal.campaigns.saveEmail, { ...at, id: out, docRev: 1, doc: d.doc });
      }
      await ctx.runMutation(internal.growthPlan.settle, { ...at, id, made: out });
      return { kind: d.kind, id: out };
    } catch (e) {
      // No half-written draft stays behind.
      if (campaign) await ctx.runMutation(internal.campaigns.remove, { ...at, id: campaign }).catch(() => {});
      await ctx.runMutation(internal.growthPlan.settle, { ...at, id }).catch(() => {});
      throw e;
    }
  },
});

// Whether it worked

const percent = (n: number, of: number) => (of ? Math.round((n / of) * 100) : null);
export type Numbers = { /** Percent of those delivered. */ clicked: number | null; delivered: number; /** The team's campaigns from before, at most three, taken together. */ before: { clicked: number; campaigns: number } | null; /** Too few to say much. */ small: boolean };
/** How far something made from an idea is, next to the team's own campaigns from before it. Not a controlled comparison, and the screen says so. */
export async function measuredOf(ctx: QueryCtx, m: Doc<"moves">, sent: Doc<"campaigns">[]): Promise<{ gone: boolean; state: Doc<"moves">["state"]; numbers: Numbers | null }> {
  const gone = { gone: true, state: "approved" as const, numbers: null }, numbers = (c: { clicked: number; delivered: number }, since: number, own?: string): Numbers => {
    const old = sent.filter((x) => x._id !== own && x.startedAt !== undefined && x.startedAt < since && x.counts.delivered > 0).sort((x, y) => y.startedAt! - x.startedAt!).slice(0, 3), all = old.reduce((n, x) => n + x.counts.delivered, 0);
    return { clicked: percent(c.clicked, c.delivered), delivered: c.delivered, before: old.length ? { clicked: percent(old.reduce((n, x) => n + x.counts.clicked, 0), all)!, campaigns: old.length } : null, small: c.delivered < SMALL || (old.length > 0 && all < SMALL) };
  };
  if (m.kind === "segment") { const id = ctx.db.normalizeId("segments", m.made!), s = id && (await ctx.db.get(id)); return s && s.team === m.team && !s.deletedAt ? { gone: false, state: "done", numbers: null } : gone; }
  if (m.kind === "email") {
    const id = ctx.db.normalizeId("campaigns", m.made!), c = id && (await ctx.db.get(id));
    if (!c || c.team !== m.team) return gone;
    const over = (c.state === "sent" || c.state === "stopped") && c.counts.delivered > 0;
    return { gone: false, state: over ? "done" : c.startedAt !== undefined ? "measuring" : "approved", numbers: over ? numbers(c.counts, c.startedAt!, c._id) : null };
  }
  const id = ctx.db.normalizeId("automations", m.made!), x = id && (await ctx.db.get(id));
  if (!x || x.team !== m.team || x.gone) return gone;
  const mails = await ctx.db.query("stepMails").withIndex("by_step", (q) => q.eq("automation", x._id)).take(100), c = mails.reduce((n, y) => ({ clicked: n.clicked + y.clicked, delivered: n.delivered + y.delivered }), { clicked: 0, delivered: 0 });
  // Its emails keep going out, so it counts as measured once there are enough of them, or after two weeks.
  const over = c.delivered > 0 && (c.delivered >= SMALL || Date.now() > (x.yes?.at ?? m.changed) + 14 * DAY);
  return { gone: false, state: over ? "done" : x.live !== undefined ? "measuring" : "approved", numbers: over ? numbers(c, x.yes?.at ?? m.changed) : null };
}
