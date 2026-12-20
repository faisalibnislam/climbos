// Forms from Livoform. An answer is kept first. Then its person is found or made in the CRM, empty fields are filled in and the history gets one line. While the CRM is down it waits.
import type { Field, Value, Values } from "@climbos/crm";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, note, roleIn } from "./access";
import { addressOf, choose as chooseConsent, meet } from "./consent";
import { enter as enterCrm, openCrm } from "./crmLink";
import { happen } from "./happenings";
import { DAY, fail, isEmail, MINUTE, normEmail, seal } from "./lib";
import { PartnerError } from "./partner/http";
import * as livoform from "./partner/livoform";
import type { Answer, Question, Reply } from "./partner/livoform";
import { doorOf, EMPTY, enter, hookBound, hurry, job, later, linkOf, MOST_FORMS, open, personFor, problemOf, told, type Open } from "./partners";
import { match } from "./tables/forms";

type Match = Infer<typeof match>;
const who = { token: v.string(), team: v.id("teams") }, reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) };
const answer = v.object({
  id: v.string(), at: v.number(), name: v.string(), email: v.string(), link: v.optional(v.string()), whole: v.boolean(), cut: v.optional(v.boolean()),
  list: v.array(v.object({ id: v.union(v.string(), v.null()), key: v.union(v.string(), v.null()), question: v.string(), value: v.union(v.string(), v.array(v.string())), file: v.optional(v.string()) })),
});

// Matching questions to fields

const TAKES = new Set<Field["type"]>(["text", "long", "number", "rating", "date", "yes", "choice", "choices", "emails", "phones", "link"]);
/** What a question can fill in, besides the person's own fields. */
export const usable = (fields: Field[]) => fields.filter((f) => !f.fixed && (TAKES.has(f.type) || f.key === "company"));
const AGREE = /\b(agree|consent|newsletter|opt[ -]?in|subscribe|marketing|keep me (posted|updated)|(send|email) me|receive (news|emails?|updates|offers))\b/i, YES = /^(yes|true|i agree|agree|ok|sure|i do)\b/i;
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** A first guess. Each field is used once, and a person always looks at it before it counts. */
export function suggest(questions: Question[], fields: Field[]): Match[] {
  const open = usable(fields), used = new Set<string>(), has = (k: string) => open.some((f) => f.key === k) && !used.has(k);
  return questions.map((q) => {
    const t = plain(q.title), options = q.type === "yes-no" ? ["Yes", "No"] : q.options;
    // Terms someone has to accept aren't a wish to get email, so only clear words about email count.
    if (options.length && options.length <= 5 && AGREE.test(`${q.title} ${options.join(" ")}`) && !/\b(terms|privacy|conditions|policy)\b/i.test(q.title)) {
      const yes = options.filter((o) => YES.test(o.trim()) || (options.length === 1 && AGREE.test(o)));
      if (yes.length && !used.has("consent")) { used.add("consent"); return { question: q.id, to: "consent", yes }; }
    }
    const exact = open.find((f) => plain(f.label) === t && !used.has(f.key));
    const guess = q.type === "email" ? "emails" : q.type === "phone" ? "phones" : q.type === "company" ? "company" : exact?.key
      ?? (/\bfirst name\b/.test(t) ? "firstName" : /\b(last name|surname|family name)\b/.test(t) ? "lastName" : /\blinkedin\b/.test(t) ? "linkedin" : /\b(job title|your role|position)\b/.test(t) ? "jobTitle"
        : /^(your )?(e ?mail|email address|work email)$/.test(t) ? "emails" : /\b(phone|mobile|telephone)( number)?$/.test(t) ? "phones" : /^((your|the) )?(company|organi[sz]ation|business)( name)?$/.test(t) ? "company" : undefined);
    const to = guess && has(guess) ? guess : (q.type === "name" || /^(your )?(full )?name$/.test(t)) && !used.has("fullName") && !used.has("firstName") ? "fullName" : "none";
    if (to !== "none") used.add(to);
    if (to === "fullName") { used.add("firstName"); used.add("lastName"); }
    return { question: q.id, to };
  });
}
const textOf = (r: Reply) => (Array.isArray(r.value) ? r.value.join(", ") : r.value).trim();
/** The answer as the field wants it, or undefined when it doesn't fit. */
function fit(f: Field, r: Reply): Value | undefined {
  const t = textOf(r), all = (Array.isArray(r.value) ? r.value : [r.value]).map((x) => x.trim()).filter(Boolean), one = (x: string) => f.choices?.find((c) => plain(c.label) === plain(x) || c.value === x)?.value;
  switch (f.type) {
    case "text": return t.slice(0, 1000);
    case "long": return t.slice(0, 20_000);
    case "number": case "rating": { const n = Number(t.replace(/\s/g, "")); return Number.isFinite(n) && (f.type === "number" || (Number.isInteger(n) && n >= 1 && n <= 5)) ? n : undefined; }
    case "date": return /^\d{4}-\d{2}-\d{2}/.test(t) && Number.isFinite(Date.parse(t.slice(0, 10))) ? t.slice(0, 10) : undefined;
    case "yes": return YES.test(t) ? true : /^(no|false)\b/i.test(t) ? false : undefined;
    case "choice": return one(t);
    case "choices": { const l = all.map(one); return l.length && l.every((x) => x !== undefined) ? (l as string[]) : undefined; }
    case "emails": return isEmail(normEmail(t)) ? [normEmail(t)] : undefined;
    case "phones": return /^[+()\d\s./-]{5,40}$/.test(t) ? [t] : undefined;
    case "link": return /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(t) ? (/^https?:/i.test(t) ? t : `https://${t}`) : undefined;
    default: return undefined;
  }
}
/** What one answer says about its person. */
export function read(a: Answer, matches: Match[], questions: Question[], fields: Field[]) {
  const values: Values = {}, skipped: string[] = [], agreed: string[] = [];
  let email = isEmail(normEmail(a.email)) ? normEmail(a.email) : "", name = a.name, company: string | undefined;
  for (const m of matches) {
    const q = questions.find((x) => x.id === m.question), r = a.list.find((x) => x.id === m.question) ?? (q?.key ? a.list.find((x) => x.key === q.key) : undefined);
    if (m.to === "none" || !r || !textOf(r)) continue;
    const f = fields.find((x) => x.key === m.to), x = f && fit(f, r);
    if (m.to === "consent") { const said = (Array.isArray(r.value) ? r.value : [r.value]).find((y) => m.yes?.some((w) => plain(w) === plain(y))); if (said) agreed.push(`“${r.question}” – “${said}”`); }
    else if (m.to === "fullName") name = textOf(r);
    else if (m.to === "company") company = textOf(r);
    else if (x === undefined) skipped.push(r.question.slice(0, 200));
    else { values[m.to] = x; if (m.to === "emails") email = (x as string[])[0]!; }
  }
  return { email, name, company, values, skipped, agreed };
}

// Choosing forms

const mine = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) => { const f = await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", team).eq("form", id)).unique(); if (!f) fail("not_found", "That form isn’t chosen. Choose it first."); return f; };
const shown = (f: Doc<"forms">) => ({ id: f.form, title: f.title, link: f.link ?? null, on: f.on, matched: f.matched, live: Boolean(f.hook), since: f.since, last: f.last ?? null, problem: f.problem ?? null });

/** Every form in Livoform, with what we do with it. */
export const list = internalAction({
  args: reader,
  handler: async (ctx, a): Promise<{ id: string; title: string; status: string; link: string | null; answers: number; on: boolean; matched: boolean }[]> => {
    const { team, door } = await enter(ctx, a, "livoform", "read"), [all, chosen]: [livoform.Form[], ReturnType<typeof shown>[]] = await Promise.all([told(livoform.forms(door)), ctx.runQuery(internal.forms.chosenOf, { team })]);
    return all.map((f) => { const c = chosen.find((x) => x.id === f.id); return { ...f, link: f.link ?? null, on: c?.on ?? false, matched: c?.matched ?? false }; });
  },
});
export const chosenOf = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => (await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", team)).take(MOST_FORMS * 4)).map(shown) });
/** The chosen ones, without asking Livoform. `waiting` stops counting at 100. */
export const chosen = internalQuery({
  args: reader,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), all = await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST_FORMS);
    return await Promise.all(all.map(async (f) => ({ ...shown(f), waiting: (await ctx.db.query("answers").withIndex("by_state", (q) => q.eq("form", f._id).eq("state", "waiting")).take(100).then((l) => l.length)) })));
  },
});
/** One form's questions now, the fields they can fill in, and the matches: the saved ones, or a suggestion to look at. */
export const get = internalAction({
  args: { ...reader, form: v.string() },
  handler: async (ctx, a): Promise<{ id: string; title: string; link: string | null; on: boolean; matched: boolean; questions: Question[]; fields: { key: string; label: string; type: Field["type"] }[]; matches: Match[] }> => {
    const { team, door } = await enter(ctx, a, "livoform", "read"), crm = await openCrm(ctx, team);
    const [f, fields, row]: [Awaited<ReturnType<typeof livoform.open>>, Field[], Doc<"forms"> | null] = await Promise.all([told(livoform.open(door, a.form)), crm.fields("person"), ctx.runQuery(internal.forms.row, { team, form: a.form })]);
    const guess = suggest(f.questions, fields), matches = row?.matched ? f.questions.map((q) => row.matches.find((m) => m.question === q.id) ?? { question: q.id, to: "none" }) : guess;
    return { id: f.id, title: f.title, link: f.link ?? null, on: row?.on ?? false, matched: row?.matched ?? false, questions: f.questions, fields: usable(fields).map(({ key, label, type }) => ({ key, label, type })), matches };
  },
});
export const row = internalQuery({ args: { team: v.id("teams"), form: v.string() }, handler: async (ctx, a) => await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", a.team).eq("form", a.form)).unique() });

/** Starts or stops following a form. `past` also brings in the answers it already has. Its answers stay when it stops. */
export const choose = internalAction({
  args: { ...who, form: v.string(), on: v.boolean(), past: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ matched: boolean; live: boolean }> => {
    const { team, user, door } = await enter(ctx, a, "livoform", "write");
    if (!a.on) {
      const hook: string | null = await ctx.runMutation(internal.forms.off, { team, form: a.form, by: user! });
      if (hook) await livoform.hush(door, hook).catch(() => null); // what still arrives for a form that is off does nothing
      return { matched: false, live: false };
    }
    const f = await told(livoform.open(door, a.form));
    const r: { id: Id<"forms">; matched: boolean } = await ctx.runMutation(internal.forms.start, { team, by: user!, form: f.id, title: f.title, link: f.link, questions: JSON.stringify(f.questions), past: a.past ?? false });
    const live = await listenTo(ctx, team, door, r.id, f.id);
    await ctx.runMutation(internal.partners.soon, { link: door.id });
    return { matched: r.matched, live };
  },
});
export const start = internalMutation({
  args: { team: v.id("teams"), by: v.id("users"), form: v.string(), title: v.string(), link: v.optional(v.string()), questions: v.string(), past: v.boolean() },
  handler: async (ctx, { past, ...a }) => {
    const now = Date.now(), old = await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", a.team).eq("form", a.form)).unique();
    if (!old?.on && (await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", a.team)).take(MOST_FORMS * 4)).filter((f) => f.on).length >= MOST_FORMS) fail("invalid", `A team can follow ${MOST_FORMS} forms.`);
    const fresh = { title: a.title, link: a.link, questions: a.questions, on: true, problem: undefined };
    if (old) { await ctx.db.patch(old._id, { ...fresh, ...(past ? { from: 0, seenTo: 0 } : old.on ? {} : { from: now, since: now, seenTo: now })}); return { id: old._id, matched: old.matched }; }
    await note(ctx, `Follows the form ${a.title}`, { team: a.team, user: a.by });
    return { id: await ctx.db.insert("forms", { ...a, ...fresh, matches: [], matched: false, from: past ? 0 : now, since: now, seenTo: past ? 0 : now }), matched: false };
  },
});
export const off = internalMutation({
  args: { team: v.id("teams"), form: v.string(), by: v.id("users") },
  handler: async (ctx, a) => { const f = await mine(ctx, a.team, a.form); await ctx.db.patch(f._id, { on: false, hook: undefined, secret: undefined, problem: undefined }); await note(ctx, `Stopped following the form ${f.title}`, { team: a.team, user: a.by }); return f.hook ?? null; },
});
/** Saves what each question fills in. Answers that were waiting for it go on. `email` is false when no question gives an address, so only signed-in people can be recognized. */
export const save = internalAction({
  args: { ...who, form: v.string(), matches: v.array(match) },
  handler: async (ctx, a): Promise<{ email: boolean }> => {
    const { crm, team, user } = await enterCrm(ctx, a, true), fields = usable(await crm.fields("person"));
    const f: Doc<"forms"> | null = await ctx.runQuery(internal.forms.row, { team, form: a.form });
    if (!f) fail("not_found", "That form isn’t chosen. Choose it first.");
    const questions = JSON.parse(f.questions) as Question[], used = new Set<string>(), matches: Match[] = [];
    for (const m of a.matches) {
      const q = questions.find((x) => x.id === m.question);
      if (!q) fail("invalid", "This form’s questions have changed. Open it again.");
      if (m.to === "none") continue;
      if (m.to !== "fullName" && m.to !== "consent" && !fields.some((x) => x.key === m.to)) fail("invalid", `“${q.title}” is matched to a field that isn’t there any more.`);
      if (used.has(m.to) || matches.some((x) => x.question === m.question) || (m.to === "fullName" && (used.has("firstName") || used.has("lastName"))) || (["firstName", "lastName"].includes(m.to) && used.has("fullName"))) fail("invalid", `“${q.title}” fills in something another question already does.`);
      const yes = m.to === "consent" ? (m.yes ?? []).map((x) => x.trim()).filter(Boolean) : [];
      if (m.to === "consent" && (!yes.length || (q.options.length && !yes.every((y) => q.options.includes(y))))) fail("invalid", `Choose which answer to “${q.title}” means they agree to get email.`);
      used.add(m.to); matches.push({ question: m.question, to: m.to, ...(yes.length ? { yes } : {}) });
    }
    await ctx.runMutation(internal.forms.matchedNow, { form: f._id, user: user!, matches });
    return { email: used.has("emails") };
  },
});
export const matchedNow = internalMutation({ args: { form: v.id("forms"), user: v.id("users"), matches: v.array(match) }, handler: async (ctx, a) => { const f = await ctx.db.get(a.form), u = await ctx.db.get(a.user); if (!f || !u) return; /* It can record that people agreed to email. */ await roleIn(ctx, u, f.team, "admin"); await ctx.db.patch(a.form, { matches: a.matches, matched: true }); await ctx.scheduler.runAfter(0, internal.forms.wake, { form: a.form }); } });
/** Lets the answers that waited for the matches go on, and looks again at those without an address. */
export const wake = internalMutation({
  args: { form: v.id("forms"), state: v.optional(v.union(v.literal("waiting"), v.literal("nobody"))), after: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const f = await ctx.db.get(a.form), state = a.state ?? "waiting", most = 25;
    if (!f) return;
    const l = await ctx.db.query("answers").withIndex("by_state", (q) => q.eq("form", a.form).eq("state", state).gt("at", a.after ?? -1)).take(most), end = l.at(-1)?.at;
    // Answers sent in at the same millisecond as the last one go along with it.
    const ties = l.length === most ? await ctx.db.query("answers").withIndex("by_state", (q) => q.eq("form", a.form).eq("state", state).eq("at", end!)).take(50) : [];
    for (const r of new Map([...l, ...ties].map((x) => [x._id, x])).values()) await ctx.db.patch(r._id, { state: "waiting", next: Date.now(), tries: 0 });
    if (l.length === most) await ctx.scheduler.runAfter(0, internal.forms.wake, { ...a, state, after: end });
    else if (state === "waiting") await ctx.scheduler.runAfter(0, internal.forms.wake, { form: a.form, state: "nobody" });
    if (l.length) await ctx.scheduler.runAfter(0, internal.forms.settle, { team: f.team });
  },
});

// Livoform's webhooks, one for each form

async function listenTo(ctx: Parameters<typeof open>[0], team: Id<"teams">, door: Open, id: Id<"forms">, form: string): Promise<boolean> {
  const f: Doc<"forms"> | null = await ctx.runQuery(internal.forms.row, { team, form });
  if (!f?.on || f.hook) return Boolean(f?.hook);
  // Needs a paid Livoform plan. Without it we ask every few minutes.
  const made = await livoform.listen(door, form, doorOf("livoform", door.door)).catch((e) => { if (e instanceof PartnerError) return null; throw e; });
  if (!made) return false;
  const kept: boolean = await ctx.runMutation(internal.forms.hooked, { form: id, hook: made.hook, secret: await seal(made.secret, hookBound(team, "livoform", form)) });
  if (!kept) await livoform.hush(door, made.hook).catch(() => null);
  return true;
}
export const hooked = internalMutation({ args: { form: v.id("forms"), hook: v.string(), secret: v.string() }, handler: async (ctx, a) => { const f = await ctx.db.get(a.form); if (!f?.on || f.hook) return false; await ctx.db.patch(f._id, { hook: a.hook, secret: a.secret }); return true; } });
/** Forgets the webhooks and answers their ids, to take them away in Livoform. */
export const unhook = internalMutation({
  args: { team: v.id("teams"), only: v.optional(v.array(v.string())) },
  handler: async (ctx, a) => { const l = (await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", a.team)).take(MOST_FORMS * 4)).filter((f) => f.hook && (!a.only || a.only.includes(f.hook))); for (const f of l) await ctx.db.patch(f._id, { hook: undefined, secret: undefined }); return l.map((f) => f.hook!); },
});
/** Makes sure every chosen form has a webhook that works. */
export const listenAll = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }): Promise<null> => {
    await job(ctx, team, "livoform", async (door) => {
      const forms: Doc<"forms">[] = await ctx.runQuery(internal.forms.following, { team }), working = new Set(await livoform.hooks(door)), lost = forms.flatMap((f) => (f.hook && !working.has(f.hook) ? [f.hook] : []));
      if (lost.length) await ctx.runMutation(internal.forms.unhook, { team, only: lost });
      for (const f of forms) if (!f.hook || lost.includes(f.hook)) await listenTo(ctx, team, door, f._id, f.form);
    });
    return null;
  },
});
export const following = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, a) => (await ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", a.team)).take(MOST_FORMS * 4)).filter((f) => f.on) });

// Answers arriving

const bodyOf = (a: Answer) => JSON.stringify(a);
async function put(ctx: MutationCtx, f: Doc<"forms">, a: Answer, changed = false) {
  const old = await ctx.db.query("answers").withIndex("by_answer", (q) => q.eq("team", f.team).eq("answer", a.id)).unique(), now = Date.now();
  const said = { name: a.name.slice(0, 200), email: a.email.slice(0, 254), body: bodyOf(a) };
  // It waits without a time until someone has matched the questions.
  const wait = { state: "waiting" as const, next: f.matched ? now : undefined, tries: 0, problem: undefined };
  if (!old) { await ctx.db.insert("answers", { team: f.team, form: f._id, answer: a.id, at: a.at, ...said, filled: [], skipped: [], version: 1, ...wait }); if (a.at > (f.last ?? 0)) await ctx.db.patch(f._id, { last: a.at }); return true; }
  if (old.state === "gone") return false;
  const before = JSON.parse(old.body) as Answer, words = (x: Answer) => JSON.stringify(x.list.map((r) => [r.id, r.value]));
  if (changed || (a.whole && before.whole && words(a) !== words(before))) { await ctx.db.patch(old._id, { ...said, ...wait, version: old.version + 1 }); return true; }
  if (a.whole && !before.whole) await ctx.db.patch(old._id, { body: said.body });
  return false;
}
/** From a webhook. */
export const heard = internalMutation({
  args: { team: v.id("teams"), form: v.string(), what: v.union(v.literal("new"), v.literal("changed"), v.literal("gone")), id: v.string(), answer: v.optional(answer) },
  handler: async (ctx, a) => {
    const f = await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", a.team).eq("form", a.form)).unique();
    if (!f) return;
    if (a.what === "gone") { const r = await ctx.db.query("answers").withIndex("by_answer", (q) => q.eq("team", a.team).eq("answer", a.id)).unique(); if (r && r.form === f._id) await ctx.db.patch(r._id, EMPTY); return; }
    if (f.on && a.answer && (await put(ctx, f, a.answer, a.what === "changed")) && f.matched) await ctx.scheduler.runAfter(0, internal.forms.settle, { team: a.team });
  },
});
/** From asking Livoform. */
export const store = internalMutation({
  args: { form: v.id("forms"), list: v.array(answer), seenTo: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const f = await ctx.db.get(a.form);
    if (!f?.on) return;
    let n = 0;
    for (const x of [...a.list].reverse()) if (await put(ctx, (await ctx.db.get(f._id))!, x)) n++;
    await ctx.db.patch(f._id, { problem: undefined, ...(a.seenTo ? { seenTo: Math.max(f.seenTo, a.seenTo) } : {}) });
    if (n && f.matched) await ctx.scheduler.runAfter(0, internal.forms.settle, { team: f.team });
  },
});
export const sync = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }): Promise<null> => { for (const f of (await ctx.runQuery(internal.forms.following, { team })) as Doc<"forms">[]) await ctx.scheduler.runAfter(0, internal.forms.catchUp, { form: f._id, team }); return null; },
});
/** One page of what a form got, then the next. Two days are read again each time, for answers that were finished late or missed. */
export const catchUp = internalAction({
  args: { team: v.id("teams"), form: v.id("forms"), cursor: v.optional(v.string()), began: v.optional(v.number()), since: v.optional(v.number()) },
  handler: async (ctx, a): Promise<null> => {
    await job(ctx, a.team, "livoform", async (door) => {
      const f = ((await ctx.runQuery(internal.forms.following, { team: a.team })) as Doc<"forms">[]).find((x) => x._id === a.form);
      if (!f) return;
      const began = a.began ?? Date.now(), since = a.since ?? Math.max(f.from, f.seenTo - 2 * DAY, 0);
      let page;
      try { page = await livoform.answers(door, f.form, { since, cursor: a.cursor }); }
      catch (e) { if (e instanceof PartnerError && e.code === "missing") return void (await ctx.runMutation(internal.forms.trouble, { form: f._id, problem: "Livoform doesn’t have this form any more. Its answers stay here." })); throw e; }
      await ctx.runMutation(internal.forms.store, { form: f._id, list: page.items, ...(page.next ? {} : { seenTo: began }) });
      if (page.next) await ctx.scheduler.runAfter(1000, internal.forms.catchUp, { team: a.team, form: f._id, cursor: page.next, began, since });
    });
    return null;
  },
});
export const trouble = internalMutation({ args: { form: v.id("forms"), problem: v.string() }, handler: async (ctx, a) => { if (await ctx.db.get(a.form)) await ctx.db.patch(a.form, { problem: a.problem }); } });

// From an answer to a person

const LOT = 15;
/** Takes the next answers that are due. If this work is cut off they come back after ten minutes. */
export const take = internalMutation({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }) => {
    const now = Date.now(), l = await ctx.db.query("answers").withIndex("by_team_next", (q) => q.eq("team", team).gt("next", 0).lte("next", now)).take(LOT), out = [];
    for (const r of l) {
      const f = await ctx.db.get(r.form);
      if (r.state !== "waiting" || !f || !f.matched) { await ctx.db.patch(r._id, { next: undefined }); continue; }
      await ctx.db.patch(r._id, { next: now + 10 * MINUTE, tries: r.tries + 1 });
      out.push({ id: r._id, answer: r.answer, body: r.body, version: r.version, matches: f.matches, questions: f.questions });
    }
    return { list: out, more: l.length === LOT };
  },
});
type Taken = { list: { id: Id<"answers">; answer: string; body: string; version: number; matches: Match[]; questions: string }[]; more: boolean };
export const settle = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }): Promise<null> => {
    const { list: due, more }: Taken = await ctx.runMutation(internal.forms.take, { team });
    let down = "";
    const crm = due.length ? await openCrm(ctx, team).catch((e) => { down = problemOf(e)?.message ?? "The CRM didn’t answer."; return null; }) : null;
    const fields = crm ? await crm.fields("person").catch((e) => { down = problemOf(e)?.message ?? "The CRM didn’t answer."; return null; }) : null;
    let door: Open | null | undefined;
    for (const r of due) {
      const id = { id: r.id, version: r.version };
      if (!crm || !fields || down) { await ctx.runMutation(internal.forms.wait, { ...id, problem: down || "The CRM didn’t answer." }); continue; }
      try {
        let a = JSON.parse(r.body) as Answer;
        if (!a.whole) {
          door ??= await open(ctx, team, "livoform");
          const full = await livoform.one(door, r.answer).catch((e) => { if (e instanceof PartnerError && e.code === "missing") return null; throw e; });
          if (!full) { await ctx.runMutation(internal.forms.wait, { ...id, gone: true, problem: "" }); continue; }
          a = full;
        }
        const said = read(a, r.matches, JSON.parse(r.questions) as Question[], fields), p = said.email ? await personFor(crm, fields, said) : null;
        await ctx.runMutation(internal.forms.done, { ...id, body: bodyOf(a), email: said.email, name: (said.name || [said.values.firstName, said.values.lastName].filter(Boolean).join(" ")).slice(0, 200), person: p?.id, company: p?.company, filled: p?.filled ?? [], skipped: [...said.skipped, ...(p?.skipped ?? [])], agreed: said.agreed });
      } catch (e) {
        const p = problemOf(e);
        if (!p) console.error("form answer", e instanceof Error ? e.message : "");
        if (p?.code === "crm_offline" || p?.code === "no_crm") down = p.message;
        await ctx.runMutation(internal.forms.wait, { ...id, problem: p?.message ?? "climbOS had a problem with this answer. It tries again by itself." });
      }
    }
    if (more && !down) await ctx.scheduler.runAfter(0, internal.forms.settle, { team });
    return null;
  },
});
export const wait = internalMutation({
  args: { id: v.id("answers"), version: v.number(), problem: v.string(), gone: v.optional(v.boolean()) },
  handler: async (ctx, a) => { const r = await ctx.db.get(a.id); if (r?.state === "waiting" && r.version === a.version) await ctx.db.patch(r._id, a.gone ? EMPTY : { next: later(r.tries), problem: a.problem }); },
});
/** The person is known: records it, what they agreed to and the line in the history, all at once. */
export const done = internalMutation({
  args: { id: v.id("answers"), version: v.number(), body: v.string(), email: v.string(), /** From the question matched to a name. */ name: v.string(), person: v.optional(v.string()), company: v.optional(v.string()), filled: v.array(v.string()), skipped: v.array(v.string()), /** The words they agreed to. */ agreed: v.array(v.string()) },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.id), f = r && (await ctx.db.get(r.form));
    if (!r || !f || r.state !== "waiting" || r.version !== a.version) return;
    const told = { ...(r.name ? {} : { name: a.name }), body: a.body, filled: a.filled, skipped: a.skipped, next: undefined, problem: undefined };
    if (!a.person) return void (await ctx.db.patch(r._id, { ...told, state: r.person ? "done" : "nobody" }));
    await ctx.db.patch(r._id, { ...told, state: "done", person: a.person, email: a.email });
    await meet(ctx, r.team, a.email, `Filled in the form “${f.title}”`, a.person);
    const now = await addressOf(ctx, r.team, a.email);
    // Anyone can type an address into a form, so an answer never undoes a stop. Only their own link in an email does.
    if (a.agreed.length && now?.state !== "stopped") await chooseConsent(ctx, r.team, a.email, "agreed", `Form “${f.title}”: ${a.agreed.join("; ")}`.slice(0, 2000), { person: a.person });
    await filled(ctx, r, f, a.person, a.email, a.company);
  },
});
const filled = async (ctx: MutationCtx, r: Doc<"answers">, f: Doc<"forms">, person: string, email?: string, company?: string) =>
  await happen(ctx, r.team, { kind: "form.filled", title: `Filled in ${f.title}`, key: `form:${r.answer}`, person, company, email: email || undefined, about: f.form, at: r.at, data: { form: f.form, title: f.title, answer: r.answer, ...(r.at < f.since ? { earlier: true } : {}) } });

/** Says who sent an answer that has no email address in it. */
export const attach = internalAction({
  args: { ...who, answer: v.string(), person: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const { crm, team } = await enterCrm(ctx, a, true), p = (await crm.get("person", [a.person]))[0];
    if (!p) fail("not_found", "That person isn’t in the CRM.");
    await ctx.runMutation(internal.forms.attached, { team, answer: a.answer, person: p.id, company: p.values.company && typeof p.values.company === "object" && "id" in p.values.company ? p.values.company.id : undefined });
    return null;
  },
});
export const attached = internalMutation({
  args: { team: v.id("teams"), answer: v.string(), person: v.string(), company: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const r = await ctx.db.query("answers").withIndex("by_answer", (q) => q.eq("team", a.team).eq("answer", a.answer)).unique(), f = r && (await ctx.db.get(r.form));
    if (!r || !f) fail("not_found", "That answer isn’t here.");
    if (r.state !== "nobody") fail("invalid", r.state === "done" ? "We already know who sent this." : "climbOS is still looking for who sent this.");
    await ctx.db.patch(r._id, { state: "done", person: a.person });
    await filled(ctx, r, f, a.person, undefined, a.company);
  },
});
/** Tries the waiting answers again now. */
export const again = internalMutation({
  args: who,
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), l = await ctx.db.query("answers").withIndex("by_team_next", (q) => q.eq("team", team._id).gt("next", Date.now())).take(50);
    // Ones being worked on right now have no problem yet, or were tried moments ago; taking them twice does no harm.
    for (const r of l) await ctx.db.patch(r._id, { next: Date.now() });
    await ctx.scheduler.runAfter(0, internal.forms.settle, { team: team._id });
    const link = await linkOf(ctx, team._id, "livoform");
    if (link) await hurry(ctx, link._id);
  },
});

// Reading

const brief = (r: Doc<"answers">, f: Doc<"forms"> | null) => ({ id: r.answer, form: f?.form ?? "", title: f?.title ?? "A form", at: r.at, state: r.state === "waiting" && f && !f.matched ? ("unmatched" as const) : r.state, name: r.name, email: r.email, person: r.person ?? null, problem: r.problem ?? null });
/** The newest first. `before` is the `at` of the last one shown. */
export const answers = internalQuery({
  args: { ...reader, form: v.optional(v.string()), person: v.optional(v.string()), state: v.optional(v.union(v.literal("waiting"), v.literal("done"), v.literal("nobody"))), before: v.optional(v.number()), most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), most = Math.min(Math.max(a.most ?? 25, 1), 50), end = a.before ?? Number.MAX_SAFE_INTEGER;
    if (a.state && !a.form) fail("invalid", "Choose a form first.");
    const f = a.form ? await mine(ctx, team._id, a.form) : null, q = ctx.db.query("answers");
    const found = await (a.person ? q.withIndex("by_person", (x) => x.eq("team", team._id).eq("person", a.person).lt("at", end)) : f && a.state ? q.withIndex("by_state", (x) => x.eq("form", f._id).eq("state", a.state!).lt("at", end)) : f ? q.withIndex("by_form", (x) => x.eq("form", f._id).lt("at", end)) : q.withIndex("by_team", (x) => x.eq("team", team._id).lt("at", end))).order("desc").take(most + 1);
    const items = await Promise.all(found.slice(0, most).filter((r) => r.state !== "gone" && (!f || r.form === f._id)).map(async (r) => ({ ...brief(r, f ?? (await ctx.db.get(r.form))), first: (JSON.parse(r.body) as Answer).list.filter((x) => textOf(x)).slice(0, 3).map((x) => ({ question: x.question.slice(0, 200), value: textOf(x).slice(0, 200) })) })));
    return { items, next: found.length > most ? found[most - 1]!.at : null };
  },
});
export const answerOf = internalQuery({
  args: { ...reader, answer: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), r = await ctx.db.query("answers").withIndex("by_answer", (q) => q.eq("team", team._id).eq("answer", a.answer)).unique();
    if (!r || r.state === "gone") fail("not_found", "That answer isn’t here. It may have been deleted in Livoform.");
    const f = await ctx.db.get(r.form), body = JSON.parse(r.body) as Answer;
    return { ...brief(r, f), filled: r.filled, skipped: r.skipped, link: body.link ?? null, cut: body.cut ?? false, answers: body.list.map((x) => ({ question: x.question, value: x.value, file: x.file ?? null })) };
  },
});
