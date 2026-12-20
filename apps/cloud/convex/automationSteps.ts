// What a step does outside climbOS's own data. `plan` works out what would happen and changes nothing, so a test run and a real one can't tell different stories.
import { idIn, type Crm, type Field, type Item, type Kind, type Values } from "@climbos/crm";
import { textOf, type Person } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { filesOf, render } from "./campaign/letter";
import { letterOf } from "./automationSend";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { addressWith, crmPart, DID, didsOf, fieldsOf, fill, holds, momentOf, dayIn, orderOf, plusDays, rulesOf, stepWords, TITLE_OF_WAY, triggerWords, waysOf, type Graph, type Step } from "./automationGraph";
import type { Entry } from "./automationRuns";
import { addRecords, bare, changeRecords, clean, codeOf, isBlank, isDown, type Writer } from "./crm";
import { enter, openCrm } from "./crmLink";
import { fail, isEmail, normEmail, signWebhook } from "./lib";
import { put } from "./segments";
import { sendTests, site } from "./sending";

type Who = { team: Id<"teams">; person?: string; company?: string; deal?: string; email?: string; cause: string; data: Record<string, unknown> };
type Main = "person" | "company" | "deal";
/** Everything a step can look at. `values` holds the person's fields plainly, and `company.…` and `deal.…`; `texts` the same as words, with `trigger.…`. */
export type See = { who: Who; person?: Item; company?: Item; deal?: Item; values: Values; texts: Record<string, string>; people: Person[]; fields: (kind: Kind) => Promise<Field[]> };
const MAIN: Main[] = ["person", "company", "deal"], emailsOf = (i?: Item) => (i?.values.emails as string[] | undefined) ?? [];
const isOver = (f: Field | undefined) => (f?.choices ?? []).filter((c) => /^(won|customer|closed_won|lost|closed_lost)$/i.test(c.value) || /^(won|lost)$/i.test(c.label)).map((c) => c.value);

/** Reads the records a run is about. Who is gone is missing from the answer. */
export async function see(ctx: ActionCtx, crm: Crm, who: Who): Promise<See> {
  const known = new Map<Kind, Promise<Field[]>>(), fields = (kind: Kind) => { const f = known.get(kind) ?? crm.fields(kind); known.set(kind, f); return f; };
  const one = async (kind: Main, id?: string | null) => (id ? (await crm.get(kind, [id]))[0] : undefined), deal = await one("deal", who.deal);
  let person = await one("person", who.person ?? idIn(deal?.values.person));
  if (!person && !who.person && who.email) person = (await crm.find("person", [who.email]))[0];
  const company = await one("company", who.company ?? idIn(deal?.values.company) ?? idIn(person?.values.company)), people: Person[] = await ctx.runQuery(internal.crm.people, { team: who.team });
  const s: See = { who, person, company, deal, values: {}, texts: {}, people, fields }, names = Object.fromEntries(people.map((p) => [p.id, p.name]));
  for (const kind of MAIN) {
    const i = s[kind], at = kind === "person" ? "" : `${kind}.`;
    if (i) { for (const f of await fields(kind)) { s.values[at + f.key] = i.values[f.key] ?? null; s.texts[at + f.key] = textOf(f, i.values[f.key], names); } s.texts[`${at}name`] = i.title; }
  }
  s.texts.email = emailOf(s);
  s.texts["trigger.title"] = who.cause;
  for (const [k, x] of Object.entries(who.data)) if (["string", "number", "boolean"].includes(typeof x)) s.texts[`trigger.${k}`] = String(x).slice(0, 2000);
  return s;
}
/** The address they gave this time when it is theirs, else their main one. */
const emailOf = (s: See) => { const all = emailsOf(s.person), given = s.who.email && normEmail(s.who.email); return (given && (all.includes(given) || !s.person) ? given : all[0]) ?? ""; };
/** Whether they match a filter. `of` says whose fields the plain names are. */
export async function passes(ctx: ActionCtx, crm: Crm, s: See, raw: unknown, of: Main = "person"): Promise<boolean> {
  const f = rulesOf(raw), dids = didsOf(f), used = fieldsOf(f), values: Values = { ...s.values };
  if (of !== "person") for (const [k, x] of Object.entries(s[of]?.values ?? {})) values[k] = x;
  if (used.includes("consent")) { const e = emailsOf(s.person)[0]; values.consent = e ? (await ctx.runQuery(internal.segments.states, { team: s.who.team, emails: [e] }))[0]!.state : "unknown"; }
  if (used.includes("openDeal")) {
    const over = isOver((await s.fields("deal")).find((x) => x.key === "stage")), theirs = [...(s.person ? [{ field: "person", op: "any" as const, value: [s.person.id] }] : []), ...(s.company ? [{ field: "company", op: "any" as const, value: [s.company.id] }] : [])];
    values.openDeal = theirs.length ? (await crm.list("deal", { limit: 1, filter: { match: "all", rules: [{ match: "any", rules: theirs }, ...(over.length ? [{ field: "stage", op: "none" as const, value: over }] : [])] } })).total > 0 : false;
  }
  const done: boolean[] = !dids.length ? [] : of === "person" && s.person ? (await ctx.runQuery(internal.segments.acts, { team: s.who.team, people: [{ id: s.person.id, emails: emailsOf(s.person) }], rules: dids, now: Date.now() }))[0]! : await ctx.runQuery(internal.automationRuns.done, { team: s.who.team, company: s.company?.id, deal: s.deal?.id, list: dids });
  return holds(f, values, done);
}

type Plan =
  | { way: "yes" | "no"; say: string }
  | { skip: string } | { stop: string } | { fail: string }
  | { do: "email"; to: string; say: string } | { do: "tell"; to: string; subject: string; text: string; say: string }
  | { do: "segment"; put: "in" | "out"; segment: string; say: string } | { do: "call"; url: string; body: Record<string, unknown>; say: string }
  | { do: "add"; kind: Main | "task" | "note"; values: Values; about: { kind: Main; id: string }[]; /** It's there already. */ there?: Item; say: string } | { do: "change"; kind: Main; id: string; values: Values; say: string };
const WORD = { person: "person", company: "company", deal: "deal" };
/** Who a task or a notice is for: a teammate, or whoever the deal, the person or the company is assigned to, or else whoever turned the automation on. */
function forWhom(s: See, whom: string, by: string) { const mine = (id: unknown) => s.people.find((p) => p.id === id); return whom === "owner" ? (mine(s.deal?.values.owner) ?? mine(s.person?.values.owner) ?? mine(s.company?.values.owner) ?? mine(by)) : mine(whom); }
/** Values with their {{fields}} filled in, checked the way a person's typing is. Ones that come out empty are left out. */
async function written(s: See, kind: Main, raw: Record<string, unknown>): Promise<Values> {
  const fields = await s.fields(kind), out: Values = {};
  for (const [k, x] of Object.entries(raw)) {
    const long = fields.find((f) => f.key === k)?.type === "long", said = typeof x === "string" ? fill(x, s.texts, long ? "long" : "line") : x;
    if (typeof x === "string" && x.includes("{{") && !String(said).trim()) continue;
    out[k] = said as Values[string];
  }
  return clean(fields, out, s.people);
}
/** What this step would do for them now. Changes nothing. */
export async function plan(ctx: ActionCtx, crm: Crm, s: See, g: Graph, step: Step, auto: { id: string; name: string; by: string }, run: string, uuid: string): Promise<Plan> {
  const name = s.person?.title ?? s.deal?.title ?? s.company?.title ?? (s.texts.email || "them"), about = MAIN.flatMap((kind) => (s[kind] ? [{ kind, id: s[kind]!.id }] : []));
  switch (step.kind) {
    case "check": { const yes = await passes(ctx, crm, s, step.filter); return { way: yes ? "yes" : "no", say: `Checked ${name}: ${yes ? "Yes" : "No"}` }; }
    case "email": {
      const to = emailOf(s);
      if (!s.person) return { skip: "Skipped: there is no person here to email" };
      if (!to || !isEmail(to)) return { skip: `Skipped: ${name} has no email address` };
      const no = await ctx.runQuery(internal.automationRuns.allowed, { team: s.who.team, person: s.person.id, email: to, topic: step.topic, emails: g.cap.emails, days: g.cap.days });
      return no ?? { do: "email", to, say: `Sent “${fill(step.subject, s.texts, "line")}” to ${to}` };
    }
    case "add": {
      const values = await written(s, step.what, step.values);
      if (step.what === "deal") { if (isBlank(values.name)) values.name = `${s.company?.title ?? name}`; if (s.person && isBlank(values.person)) values.person = s.person.id; if (s.company && isBlank(values.company)) values.company = s.company.id; }
      if (step.what === "person" && !Object.keys(values).length) return { fail: "There was nothing to fill in for the new person." };
      // Someone with this address may be there already. Then the run goes on with them.
      const by = step.what === "person" ? (values.emails as string[] | undefined) : step.what === "company" && values.website ? [String(values.website).replace(/^https?:\/\/(www\.)?/i, "").split("/")[0]!.toLowerCase()] : undefined, there = by?.length && step.what !== "deal" ? (await crm.find(step.what, by)).find((i) => i.id !== uuid) : undefined;
      return { do: "add", kind: step.what, values, about: [], there, say: there ? `${there.title} was there already` : `Added the ${WORD[step.what]} ${values.name ?? ([values.firstName, values.lastName].filter(Boolean).join(" ") || by?.[0] || "without a name")}` };
    }
    case "change": {
      const i = s[step.what];
      if (!i) return { skip: `Skipped: there is no ${WORD[step.what]} here` };
      const values = await written(s, step.what, step.values), fields = await s.fields(step.what), keys = Object.keys(values);
      return keys.length ? { do: "change", kind: step.what, id: i.id, values, say: `Set ${keys.map((k) => { const f = fields.find((x) => x.key === k)!; return `${f.label} to ${textOf(f, bare(values[k]), Object.fromEntries(s.people.map((p) => [p.id, p.name]))) || "nothing"}`; }).join(", ")} on ${i.title}` } : { skip: "Skipped: there was nothing to fill in" };
    }
    case "move": {
      const stage = (await s.fields("deal")).find((f) => f.key === "stage"), to = stage?.choices?.find((c) => c.value === step.stage), over = isOver(stage);
      if (!to) return { fail: "The stage it moves deals to isn’t there any more. Choose another one." };
      const deal = s.deal ?? (s.person ? (await crm.list("deal", { limit: 1, sort: { field: "createdAt", down: true }, filter: { match: "all", rules: [{ field: "person", op: "any", value: [s.person.id] }, ...(over.length ? [{ field: "stage", op: "none" as const, value: over }] : [])] } })).items[0] : undefined);
      return deal ? { do: "change", kind: "deal", id: deal.id, values: { stage: to.value }, say: `Moved ${deal.title} to ${to.label}` } : { skip: `Skipped: ${name} has no open deal` };
    }
    case "task": {
      const p = forWhom(s, step.for, auto.by), title = fill(step.title, s.texts, "line").trim().slice(0, 200);
      if (!p) return { fail: "The task has nobody to do it. Choose someone in the team." };
      if (!title) return { fail: "The task’s title came out empty." };
      return { do: "add", kind: "task", about, values: { title, body: step.body ? fill(step.body, s.texts, "long") : null, owner: p.id, due: step.days === undefined ? null : new Date(momentOf(plusDays(dayIn(Date.now(), g.zone), step.days), "09:00", g.zone)).toISOString() }, say: `Made “${title}” for ${p.name}` };
    }
    case "note": { const title = fill(step.title, s.texts, "line").trim().slice(0, 200); return !about.length ? { skip: "Skipped: there is nobody here to write it on" } : title ? { do: "add", kind: "note", about, values: { title, body: step.body ? fill(step.body, s.texts, "long") : null }, say: `Wrote the note “${title}”` } : { fail: "The note’s title came out empty." }; }
    case "segment": return s.person ? { do: "segment", put: step.put, segment: step.segment!, say: step.put === "in" ? `Added ${name} to the segment` : `Took ${name} out of the segment` } : { skip: "Skipped: there is no person here" };
    case "tell": {
      const p = forWhom(s, step.for, auto.by), title = fill(step.title, s.texts, "line").trim().slice(0, 200), at = process.env.SITE_URL ?? "https://climbos.app", link = s.deal ? `/app/deals/${s.deal.id}` : s.person ? `/app/people/${s.person.id}` : s.company ? `/app/companies/${s.company.id}` : null;
      return p ? { do: "tell", to: p.email, subject: title || auto.name, text: `${step.body ? `${fill(step.body, s.texts, "plain").slice(0, 10_000)}\n\n` : ""}${link ? `${name}: ${at}${link}\n\n` : ""}From your automation “${auto.name}”: ${at}/app/automations/${auto.id}`, say: `Told ${p.name}: ${title || auto.name}` } : { fail: "There is nobody to tell. Choose someone in the team." };
    }
    case "call": {
      const url = addressWith(step.url, s.texts);
      return { do: "call", url, say: `Sent to ${new URL(url).hostname}`, body: {
        type: "automation.step", automation: { id: auto.id, name: auto.name }, run, person: s.person ? { id: s.person.id, name: s.person.title, email: emailOf(s) || null } : null, company: s.company ? { id: s.company.id, name: s.company.title } : null, deal: s.deal ? { id: s.deal.id, name: s.deal.title } : null,
        data: Object.fromEntries(Object.entries(step.data).map(([k, x]) => [k, fill(x, s.texts, "plain")])),
      } };
    }
    default: return { fail: "climbOS can’t do this step." };
  }
}

/** Trouble with a word for people. `again` is for what may pass by itself. */
function trouble(e: unknown): { why: string; how: "again" | "fail" } {
  const c = codeOf(e);
  if (!c) { console.error("automation step", e instanceof Error ? e.message : ""); return { why: "climbOS had a problem with this step.", how: "again" }; }
  return { why: c.message, how: isDown(e) || c.code === "crm_server" || c.code === "slow_down" ? "again" : "fail" };
}
type Work = { run: Doc<"automationRuns">; graph: Graph; row: Doc<"automationSteps"> | null; step: Step | null; auto: { id: Id<"automations">; name: string; secret: string; by: Id<"users"> } };
const whoOf = (r: Doc<"automationRuns">): Who => ({ team: r.team, person: r.person, company: r.company, deal: r.deal, email: r.email, cause: r.cause, data: JSON.parse(r.data) as Record<string, unknown> });

/** Someone is at the door: who are they, and do they match? */
export const look = internalAction({
  args: { run: v.id("automationRuns"), turn: v.number() },
  handler: async (ctx, at): Promise<null> => {
    const w: Work | null = await ctx.runQuery(internal.automationRuns.work, at);
    if (!w || w.run.status !== "checking") return null;
    try {
      const r = w.run, g: Pick<Entry, "trigger" | "segment"> = w.graph, t = g.trigger, crm = await openCrm(ctx, r.team), s = await see(ctx, crm, whoOf(r));
      let ok = !((r.person && !s.person) || (r.deal && !s.deal));
      if (ok && t.kind === "happening" && t.times && t.times.n > 1) ok = Boolean(s.person) && (await ctx.runQuery(internal.automationRuns.often, { team: r.team, person: s.person!.id, what: t.what!, details: t.details, days: t.times.days })) >= t.times.n;
      if (ok && g.segment) ok = Boolean(s.person) && (await ctx.runQuery(internal.automations.inside, { team: r.team, segment: g.segment, person: s.person!.id }));
      if (ok && "filter" in t && t.filter) ok = await passes(ctx, crm, s, t.filter, "of" in t ? t.of : "person");
      await ctx.runMutation(internal.automationRuns.looked, { ...at, ok, person: s.person?.id, company: s.company?.id, title: s.person?.title ?? s.deal?.title ?? s.company?.title, email: emailOf(s) || undefined });
    } catch (e) { await ctx.runMutation(internal.automationRuns.didnt, { ...at, ...trouble(e) }); }
    return null;
  },
});

/** Does one step. The row with its id was written before this started, so doing it again makes nothing twice. */
export const act = internalAction({
  args: { run: v.id("automationRuns"), turn: v.number() },
  handler: async (ctx, at): Promise<null> => {
    const w: Work | null = await ctx.runQuery(internal.automationRuns.work, at);
    if (!w?.step || !w.row || w.run.status !== "active") return null;
    const r = w.run, didnt = (why: string, how: "again" | "fail" | "skip" | "stop") => ctx.runMutation(internal.automationRuns.didnt, { ...at, why, how });
    try {
      const crm = await openCrm(ctx, r.team), s = await see(ctx, crm, whoOf(r));
      if (r.person && !s.person) return await didnt("They aren’t in the customer list any more", "stop");
      const p = await plan(ctx, crm, s, w.graph, w.step, w.auto, r._id, w.row.uuid), title = s.person?.title, writer: Writer = { team: r.team, source: `Automation “${w.auto.name}”`, extra: { data: { automation: w.auto.id, run: r._id, chain: r.chain + 1 } } };
      const did = (why: string, made?: { person?: string; company?: string; deal?: string }) => ctx.runMutation(internal.automationRuns.did, { ...at, why, title, effect: { do: "done", made } });
      if ("skip" in p) return await didnt(p.skip, "skip");
      if ("stop" in p) return await didnt(p.stop, "stop");
      if ("fail" in p) return await didnt(p.fail, "fail");
      if ("way" in p) return await ctx.runMutation(internal.automationRuns.did, { ...at, why: p.say, title, effect: { do: "way", way: p.way } });
      switch (p.do) {
        case "email": return await ctx.runMutation(internal.automationRuns.did, { ...at, why: p.say, title, effect: { do: "email", to: p.to, texts: Object.fromEntries(Object.entries(s.texts).map(([k, x]) => [k, x.slice(0, 2000)])) } });
        case "tell": return await ctx.runMutation(internal.automationRuns.did, { ...at, why: p.say, title, effect: { do: "tell", to: p.to, subject: p.subject, text: p.text } });
        case "segment": if (p.put === "out") return await ctx.runMutation(internal.automationRuns.did, { ...at, why: p.say, title, effect: { do: "out", segment: p.segment } }); await put(ctx, crm, r.team, p.segment, [s.person!.id]); return await did(p.say);
        case "add": {
          const kind = p.kind, i = p.there ?? (await addRecords(ctx, crm, writer, kind, [{ id: w.row.uuid, values: p.values, about: p.about }]))[0]!;
          return await did(p.say, kind === "person" || kind === "company" || kind === "deal" ? { [kind]: i.id } : undefined);
        }
        case "change": { const c = await changeRecords(ctx, crm, writer, p.kind, [{ id: p.id, values: p.values }]); return c.failed[0] ? await didnt(c.failed[0].why, "fail") : await did(p.say); }
        case "call": {
          const t = Math.floor(Date.now() / 1000), body = JSON.stringify({ ...p.body, timestamp: new Date(w.row.at).toISOString() }), id = w.row.uuid;
          const a = await fetch(p.url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000), body, headers: { "content-type": "application/json", "user-agent": "climbOS-Webhooks/1", "webhook-id": id, "webhook-timestamp": String(t), "webhook-signature": await signWebhook(w.auto.secret, id, t, body) } }).catch(() => null), host = new URL(p.url).hostname;
          if (a?.ok) return await did(p.say);
          return !a ? await didnt(`${host} didn’t answer.`, "again") : await didnt(`${host} didn’t accept it (HTTP ${a.status}).`, a.status >= 500 || [408, 409, 425, 429].includes(a.status) ? "again" : "fail");
        }
      }
    } catch (e) { const t = trouble(e); return await didnt(t.why, t.how); }
  },
});

// A test run

export type Line = { step: string | null; n: number; kind: string; state: "done" | "waited" | "skipped" | "stopped" | "failed"; text: string; /** For a check or another fork: the way it took, and the others. */ way?: string; ways?: { way: string; title: string }[]; /** The email as they would get it. */ email?: { to: string; subject: string; texts: Record<string, string> } };
/** What would happen to one person, with nothing sent or changed. `ways` picks the way out at a fork: { <step>: "no" }. */
export const test = internalAction({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), person: v.optional(v.string()), deal: v.optional(v.string()), ways: v.optional(v.record(v.string(), v.string())) },
  handler: async (ctx, a): Promise<{ name: string; lines: Line[]; works: boolean; emails: number; tasks: number; calls: number; tests: number }> => {
    const { crm, team } = await enter(ctx, { token: a.token, team: a.team }, false), w: { graph: Graph; rev: number; id: Id<"automations">; name: string; by: Id<"users">; segments: Record<string, string> } = await ctx.runQuery(internal.automations.draft, { token: a.token, team, id: a.id });
    const g = w.graph, t = g.trigger, order = orderOf(g), lines: Line[] = [], cause = t.kind === "hook" ? "Another app sent a message" : t.kind === "happening" && t.what ? DID[t.what] : "";
    if (!a.person && !a.deal) fail("invalid", "Choose someone to try it as.");
    const s = await see(ctx, crm, { team, person: a.person, deal: a.deal, cause: cause && cause[0]!.toUpperCase() + cause.slice(1), data: {} });
    if ((a.person && !s.person) || (a.deal && !s.deal)) fail("not_found", "That record isn’t there any more. Choose another one.");
    if (!s.deal && s.person && (t.kind === "quiet" || (t.kind === "happening" && t.what?.startsWith("deal.")))) { const d = (await crm.list("deal", { limit: 1, sort: { field: "createdAt", down: true }, filter: { match: "all", rules: [{ field: "person", op: "any", value: [s.person.id] }] } })).items[0]; if (d) Object.assign(s, await see(ctx, crm, { ...s.who, deal: d.id })); }
    const name = s.person?.title ?? s.deal?.title ?? "them", add = (step: Step | null, state: Line["state"], text: string, more: Partial<Line> = {}) => void lines.push({ step: step?.id ?? null, n: step ? order.indexOf(step.id) + 2 : 1, kind: step?.kind ?? "when", state, text, ...more });
    const match = "filter" in t && t.filter ? await passes(ctx, crm, s, t.filter, "of" in t ? t.of : "person").catch(() => false) : true, member = g.segment && s.person ? await ctx.runQuery(internal.automations.inside, { team, segment: g.segment, person: s.person.id }).catch(() => false) : true;
    add(null, match && member ? "done" : "skipped", match && member ? `Starts as if this happened to ${name}: ${triggerWords(t, w.segments)}` : `${name} wouldn’t enter: they don’t match ${match ? "the segment" : "the filter"}. The test goes on as if they did.`);
    let sent = 0, tasks = 0, calls = 0, tests = 0, works = true;
    for (let at = g.first, n = 0; at !== null && n < 60; n++) {
      const step = g.steps.find((x) => x.id === at);
      if (!step) { works = false; add(null, "failed", "The next step was deleted."); break; }
      const ways = waysOf(step), forks = step.kind === "split" ? step.parts.map((p, i) => ({ way: String(i), title: `Part ${i + 1} (${p.share}%)` })) : step.kind === "check" ? ["yes", "no"].map((x) => ({ way: x, title: TITLE_OF_WAY[x]! })) : step.kind === "hear" ? ["next", "late"].map((x) => ({ way: x, title: TITLE_OF_WAY[x]! })) : [], chosen = forks.findIndex((x) => x.way === a.ways?.[step.id]);
      at = ways[0] ?? null;
      if (step.kind === "stop") { add(step, "done", "Would stop here"); break; }
      if (step.kind === "wait" || step.kind === "until") { add(step, "waited", `${stepWords(step, w.segments)}. Skipped in a test.`); continue; }
      if (step.kind === "hear" || step.kind === "split") { const i = Math.max(chosen, 0); at = ways[i] ?? null; add(step, step.kind === "hear" ? "waited" : "done", `${stepWords(step, w.segments)}. The test took “${forks[i]!.title}”.`, { way: forks[i]!.way, ways: forks }); continue; }
      if (step.kind === "test") { tests++; add(step, "done", step.like ? "Would start a website test" : "Can’t run: no test is chosen"); if (!step.like) { works = false; break; } continue; }
      let p: Plan;
      try { p = await plan(ctx, crm, s, g, step, { id: w.id, name: w.name, by: w.by }, "test", "test"); } catch (e) { const c = codeOf(e); if (!c) throw e; p = { fail: c.message }; }
      if ("way" in p) { const way = chosen >= 0 ? forks[chosen]!.way : p.way; at = way === "yes" ? ways[0] ?? null : ways[1] ?? null; add(step, "done", `${p.say}${way === p.way ? "" : `. The test took “${TITLE_OF_WAY[way]}”.`}`, { way, ways: forks }); continue; }
      if ("fail" in p) { works = false; add(step, "failed", `Can’t run: ${p.fail}`); break; }
      if ("skip" in p) { add(step, "skipped", p.skip.replace(/^Skipped:/, "Would skip this:")); continue; }
      if ("stop" in p || (p.do === "email" && sent >= g.cap.emails)) { add(step, "stopped", `Would stop here: ${"stop" in p ? p.stop : `this would be email ${sent + 1} in ${g.cap.days} days`}`); break; }
      if (p.do === "email") sent++; if (p.do === "call") calls++; if (p.do === "add" && p.kind === "task") tasks++;
      add(step, "done", WOULD(p.say), p.do === "email" && step.kind === "email" ? { email: { to: p.to, subject: fill(step.subject, s.texts, "line"), texts: s.texts } } : {});
    }
    await ctx.runMutation(internal.automations.testedBy, { token: a.token, team, id: a.id, rev: w.rev, name }).catch(() => null); // who may only read gets the answer, without the mark
    return { name, lines, works, emails: sent, tasks, calls, tests };
  },
});
const WOULD = (say: string) => ([["Sent ", "Would send "], ["Added ", "Would add "], ["Set ", "Would set "], ["Moved ", "Would move "], ["Made ", "Would make "], ["Wrote ", "Would write "], ["Took ", "Would take "], ["Told ", "Would tell "]] as const).reduce((t, [was, now]) => (t.startsWith(was) ? now + t.slice(was.length) : t), say);

/** How many would enter: in a month for things that happen, right now for a clock. Null when it can't be known yet. */
export const estimate = internalAction({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()), id: v.string() },
  handler: async (ctx, a): Promise<{ a: "month" | "time" | null; n: number; more: boolean }> => {
    const { crm, team } = await enter(ctx, a, false), g: Graph = (await ctx.runQuery(internal.automations.draft, { token: a.token, team, id: a.id })).graph, t = g.trigger;
    if (t.kind === "happening" && t.what) { const r: { n: number; more: boolean } = await ctx.runQuery(internal.automations.happened, { token: a.token, team, what: t.what, details: t.details, once: g.again === null }); return { a: "month", n: Math.round(r.n / 3), more: r.more }; }
    if (t.kind !== "clock") return { a: null, n: 0, more: false };
    const f = rulesOf(t.filter), ask = crmPart(f);
    return { a: "time", n: (await crm.list(t.of, { limit: 1, filter: ask })).total, /** Some rules were left out, so it may be fewer. */ more: JSON.stringify(ask) !== JSON.stringify(f) };
  },
});

/** The emails a test run would send, to the tester's own address and nowhere else. */
export const testSend = internalAction({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), person: v.optional(v.string()), deal: v.optional(v.string()), ways: v.optional(v.record(v.string(), v.string())) },
  handler: async (ctx, a): Promise<{ sent: number }> => {
    const run: { lines: Line[] } = await ctx.runAction(internal.automationSteps.test, a), g: Graph = (await ctx.runQuery(internal.automations.draft, { token: a.token, team: a.team, id: a.id })).graph;
    const emails = run.lines.flatMap((l) => { const s = g.steps.find((x) => x.id === l.step); return l.email && s?.kind === "email" ? [{ step: s, texts: l.email.texts }] : []; });
    if (!emails.length) fail("invalid", "This test wouldn’t send any email.");
    let sent = 0;
    for (const { step, texts } of emails) {
      const doc = letterOf(step), pictures = await ctx.runQuery(internal.campaigns.pictures, { token: a.token, team: a.team, files: filesOf(doc) }), t = await ctx.runMutation(internal.sending.tester, { token: a.token, team: a.team, to: [], from: step.from });
      sent += (await sendTests(t.to, () => ({ from: t.from, replyTo: t.replyTo, subject: `Test: ${fill(step.subject, texts, "line")}`, ...render(doc, step.subject, "", { values: { ...texts, ...Object.fromEntries(Object.entries(texts).map(([k, x]) => [`person.${k}`, x])) }, pictures, logo: t.logo, company: t.brand, postal: t.postal, unsubscribe: `${site()}/u/example`, preferences: `${site()}/u/example/preferences` }) }))).sent;
    }
    return { sent };
  },
});
