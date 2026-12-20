// What an automation is: one trigger and a tree of steps. Everything here is plain data and plain rules, so the canvas, a test run and a real run read it the same way.
import { matches, type Filter, type Values } from "@climbos/crm";
import { v, type Infer } from "convex/values";
import { docOf, problemsOf as letterProblems } from "./campaign/letter";
import { checkUrl } from "./hooks";
import { DAY, fail, HOUR, MINUTE } from "./lib";
import { anyFilterOf, type AnyFilter, type AnyRule, type Did } from "./segments";
import { happeningKind } from "./tables/shared";

export const MOST_STEPS = 50, MOST_SIZE = 400_000, MOST_TRIGGER = 40_000;
/** How many automations may follow from one another before climbOS stops the chain. */
export const MOST_CHAIN = 3;

const way = v.union(v.string(), v.null()), id = v.string(), opt = v.optional, main = v.union(v.literal("person"), v.literal("company"), v.literal("deal"));
/** `next` and the other ways out hold the id of the step that follows, or null for the end. A draft may be half filled in; `problemsOf` says what is missing. */
export const step = v.union(
  v.object({ id, kind: v.literal("wait"), amount: v.number(), unit: v.union(v.literal("minutes"), v.literal("hours"), v.literal("days")), next: way }),
  /** The next time it is `time` on one of `days` (0 is Sunday, none is any day), or on the one day `on`, such as 2027-01-31. */
  v.object({ id, kind: v.literal("until"), time: v.string(), days: opt(v.array(v.number())), on: opt(v.string()), next: way }),
  /** Until something happens. `late` is the way out when it didn't within `days`. */
  v.object({ id, kind: v.literal("hear"), what: opt(happeningKind), detail: opt(v.string()), days: v.number(), next: way, late: way }),
  /** An AnyFilter. Plain field names are the person's; `company.name` and `deal.stage` look at theirs. */
  v.object({ id, kind: v.literal("check"), filter: v.any(), yes: way, no: way }),
  v.object({ id, kind: v.literal("split"), parts: v.array(v.object({ share: v.number(), next: way })) }),
  /** `doc` is the email editor's own document. `text` is a plain letter, used while there is no doc. */
  v.object({ id, kind: v.literal("email"), subject: v.string(), doc: opt(v.any()), text: opt(v.string()), from: opt(v.string()), topic: opt(v.string()), next: way }),
  v.object({ id, kind: v.literal("add"), what: main, values: v.record(v.string(), v.any()), next: way }),
  v.object({ id, kind: v.literal("change"), what: main, values: v.record(v.string(), v.any()), next: way }),
  v.object({ id, kind: v.literal("move"), stage: opt(v.string()), next: way }),
  /** `for` is "owner" (who the deal or person is assigned to) or the id of a teammate. `days` is when it's due. */
  v.object({ id, kind: v.literal("task"), title: v.string(), body: opt(v.string()), days: opt(v.number()), for: v.string(), next: way }),
  v.object({ id, kind: v.literal("note"), title: v.string(), body: opt(v.string()), next: way }),
  v.object({ id, kind: v.literal("segment"), put: v.union(v.literal("in"), v.literal("out")), segment: opt(v.string()), next: way }),
  v.object({ id, kind: v.literal("tell"), for: v.string(), title: v.string(), body: opt(v.string()), next: way }),
  v.object({ id, kind: v.literal("call"), url: v.string(), data: v.record(v.string(), v.string()), next: way }),
  /** Tests a website again the way an earlier test did. `like` is that test's id, `limit` in micro-dollars. */
  v.object({ id, kind: v.literal("test"), like: opt(v.string()), limit: opt(v.number()), next: way }),
  v.object({ id, kind: v.literal("stop") }),
);
export const trigger = v.union(
  /** `details`: which forms, segments, meeting types, stages or pages. Empty is any. `fields`: only when one of these changed. `times`: only when it happened this often. */
  v.object({ kind: v.literal("happening"), what: opt(happeningKind), details: v.array(v.string()), fields: opt(v.array(v.string())), times: opt(v.object({ n: v.number(), days: v.number() })), filter: opt(v.any()), /** Also for people an import brought in. */ imports: opt(v.boolean()) }),
  /** Everyone who matches, every day, week (`weekday`, 0 is Sunday) or month (`day`). The filter's plain fields are those of `of`. */
  v.object({ kind: v.literal("clock"), every: v.union(v.literal("day"), v.literal("week"), v.literal("month")), time: v.string(), weekday: opt(v.number()), day: opt(v.number()), of: main, filter: opt(v.any()) }),
  /** A date in a field arrives. `days` after it, or before it when below zero. */
  v.object({ kind: v.literal("date"), of: main, field: opt(v.string()), days: v.number(), time: v.string(), filter: opt(v.any()) }),
  /** A deal has been in one stage for `days`. No stages is any that isn't won or lost. */
  v.object({ kind: v.literal("quiet"), days: v.number(), stages: v.array(v.string()), time: v.string() }),
  /** An invoice is `days` late. */
  v.object({ kind: v.literal("overdue"), days: v.number(), time: v.string() }),
  /** Another app sends a message to the automation's own address. */
  v.object({ kind: v.literal("hook"), filter: opt(v.any()) }),
);
export const graph = v.object({
  trigger, first: way, steps: v.array(step),
  /** Days before someone may enter again. 0 is every time, null is once each. Nobody is inside the same automation twice at once. */
  again: v.union(v.number(), v.null()),
  /** Only people in this segment enter. */ segment: opt(v.string()),
  /** Besides replying and unsubscribing, which always stop it. */ stops: v.object({ won: opt(v.boolean()), booked: opt(v.boolean()), paid: opt(v.boolean()) }),
  /** At most this many emails to one person in this many days, from all automations together. */ cap: v.object({ emails: v.number(), days: v.number() }),
  /** How many may enter in a day before it pauses by itself. */ perDay: v.number(),
  /** For times of day, such as Asia/Dhaka. */ zone: v.string(),
});
export type Step = Infer<typeof step>;
export type Trigger = Infer<typeof trigger>;
export type Graph = Infer<typeof graph>;
export type Problem = { /** Null for the trigger. */ step: string | null; text: string };
export const isDid = (r: AnyRule): r is Did => "did" in r;
export const isGroup = (r: AnyRule): r is AnyFilter => "rules" in r;

export const blank = (zone = "UTC"): Graph => ({ trigger: { kind: "happening", details: [] }, first: null, steps: [], again: null, stops: {}, cap: { emails: 3, days: 7 }, perDay: 500, zone });

/** A filter from outside, checked. Segments and automations share one. Here a field may also start with `deal.`. */
export const rulesOf = (raw: unknown): AnyFilter => (raw === undefined || raw === null ? { match: "all", rules: [] } : anyFilterOf(raw));
export const didsOf = (f: AnyFilter): Did[] => f.rules.flatMap((r) => (isGroup(r) ? didsOf(r) : isDid(r) ? [r] : []));
export const fieldsOf = (f: AnyFilter): string[] => f.rules.flatMap((r) => (isGroup(r) ? fieldsOf(r) : isDid(r) ? [] : [r.field]));
/** The part the CRM can answer by itself, to ask it for fewer records. The whole filter is checked again for each. */
export const crmPart = (f: AnyFilter): Filter => {
  const only = (g: AnyFilter): Filter | null => { const l = g.rules.map((r) => (isGroup(r) ? only(r) : isDid(r) || r.field.includes(".") || r.field === "consent" || r.field === "openDeal" ? null : r)); return g.match === "any" && l.includes(null) ? null : { match: g.match, rules: l.filter((r) => r !== null) }; };
  return only(f) ?? { match: "all", rules: [] };
};
/** `done` answers the rules about what someone did, in the order of `didsOf`. */
export function holds(f: AnyFilter, values: Values, done: boolean[], now = Date.now()): boolean {
  let n = 0;
  const walk = (g: AnyFilter): boolean => { const l = g.rules.map((r) => (isGroup(r) ? walk(r) : isDid(r) ? done[n++] === true : matches({ match: "all", rules: [r] }, values, now))); return !l.length || (g.match === "all" ? l.every(Boolean) : l.some(Boolean)); };
  return walk(f);
}

const ID = /^[A-Za-z0-9_-]{1,24}$/, long = (s: string | undefined, most: number) => (s?.length ?? 0) > most;
export const waysOf = (s: Step): (string | null)[] => (s.kind === "stop" ? [] : s.kind === "check" ? [s.yes, s.no] : s.kind === "split" ? s.parts.map((p) => p.next) : s.kind === "hear" ? [s.next, s.late] : [s.next]);
/** A graph from outside, small and well formed enough to keep. Half-finished is fine. */
export function tidy(g: Graph): Graph {
  if (g.steps.length > MOST_STEPS) fail("invalid", `An automation can have ${MOST_STEPS} steps.`);
  if (g.steps.some((s) => !ID.test(s.id)) || new Set(g.steps.map((s) => s.id)).size !== g.steps.length) fail("invalid", "Two steps have the same id, or an id can’t be read.");
  try { new Intl.DateTimeFormat("en", { timeZone: g.zone }); } catch { fail("invalid", "Choose a time zone, such as Europe/Berlin."); }
  const t = g.trigger, out: Graph = {
    ...g, trigger: "filter" in t && t.filter !== undefined ? { ...t, filter: rulesOf(t.filter) } : t,
    steps: g.steps.map((s) => {
      if ((s.kind === "task" || s.kind === "note" || s.kind === "tell" ? long(s.title, 500) || long(s.body, 20_000) : s.kind === "email" ? long(s.subject, 500) || long(s.text, 50_000) : s.kind === "call" ? long(s.url, 2000) || Object.keys(s.data).length > 50 || Object.entries(s.data).some(([k, x]) => long(k, 100) || long(x, 2000)) : s.kind === "add" || s.kind === "change" ? Object.keys(s.values).length > 60 : s.kind === "split" && s.parts.length > 5)) fail("invalid", "One of the steps has too much in it.");
      if (s.kind === "email" && s.doc !== undefined) { const doc = docOf(s.doc); if (!doc) fail("invalid", "One of the emails can’t be read."); return { ...s, doc }; }
      return s.kind === "check" ? { ...s, filter: rulesOf(s.filter) } : s;
    }),
  };
  if (JSON.stringify(out.trigger).length > MOST_TRIGGER) fail("invalid", "The filter of the first step is too long.");
  if (JSON.stringify(out).length > MOST_SIZE) fail("invalid", "This automation is too large. Make its emails shorter, or split it in two.");
  return out;
}
/** The steps from top to bottom, the first way out first. Steps nothing leads to come last. */
export function orderOf(g: Graph): string[] {
  const by = new Map(g.steps.map((s) => [s.id, s])), seen = new Set<string>();
  const walk = (i: string | null) => { const s = i === null ? undefined : by.get(i); if (!s || seen.has(s.id)) return; seen.add(s.id); waysOf(s).forEach(walk); };
  walk(g.first); for (const s of g.steps) seen.add(s.id);
  return [...seen];
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/, DATE = /^\d{4}-\d{2}-\d{2}$/, between = (n: number, least: number, most: number) => Number.isFinite(n) && n >= least && n <= most, empty = (f: unknown) => !(f as AnyFilter | undefined)?.rules?.length;
export const waitFor = (s: Extract<Step, { kind: "wait" }>) => s.amount * { minutes: MINUTE, hours: HOUR, days: DAY }[s.unit];
/** The address with its {{fields}} taken out. They may only stand after the question mark, so they can never change where it goes. */
const plainUrl = (url: string) => { const [a, q] = url.split("?", 2); return a!.includes("{{") ? null : `${a}${q === undefined ? "" : `?${q.replace(HOLE, "")}`}`; };
/** What has to be fixed before it can be turned on. */
export function problemsOf(g: Graph): Problem[] {
  const out: Problem[] = [], t = g.trigger, by = new Map(g.steps.map((s) => [s.id, s])), say = (step: string | null, text: string) => void out.push({ step, text });
  if (t.kind === "happening") { if (!t.what) say(null, "Choose what starts it."); if (t.times && !(between(t.times.n, 1, 100) && between(t.times.days, 1, 365))) say(null, "Choose how often it has to happen, up to 100 times in 365 days."); }
  if (t.kind === "date" && !t.field) say(null, "Choose the field with the date.");
  if ("time" in t && !TIME.test(t.time)) say(null, "Choose the time of day it starts.");
  if (t.kind === "clock" && ((t.every === "week" && !between(t.weekday ?? -1, 0, 6)) || (t.every === "month" && !between(t.day ?? 0, 1, 31)))) say(null, "Choose the day it starts.");
  if ("days" in t && !(t.kind === "date" ? between(t.days, -365, 365) : between(t.days, t.kind === "quiet" ? 1 : 0, 365))) say(null, "Choose a number of days up to 365.");
  if (!between(g.perDay, 1, 5000)) say(null, "Choose how many may enter in a day, from 1 to 5,000.");
  if (!(Number.isInteger(g.cap.emails) && between(g.cap.emails, 1, 20) && between(g.cap.days, 1, 90))) say(null, "Choose how many emails one person may get, up to 20 in 90 days.");
  if (g.again !== null && !between(g.again, 0, 3650)) say(null, "Choose after how many days someone may enter again.");
  if (g.first === null || !by.has(g.first)) say(null, "Add a first step.");

  // Loops and steps nothing leads to. A step may be reached from two branches, but never from itself.
  const state = new Map<string, "open" | "done">(); let loop = false;
  const walk = (i: string | null) => { const s = i === null ? undefined : by.get(i); if (!s || state.get(s.id) === "done") return; if (state.get(s.id) === "open") { if (!loop) say(s.id, "This step leads back to itself. An automation can’t go in circles."); loop = true; return; } state.set(s.id, "open"); waysOf(s).forEach(walk); state.set(s.id, "done"); };
  walk(g.first);
  for (const i of orderOf(g)) {
    const s = by.get(i)!, no = (text: string) => say(i, text);
    if (!state.has(i)) no("Nothing leads to this step. Connect it or delete it.");
    if (waysOf(s).some((w) => w !== null && !by.has(w))) no("This step leads to one that was deleted.");
    if ((s.kind === "wait" || s.kind === "until") && s.next === null) no("Nothing comes after this wait. Add a step or delete the wait.");
    if ((s.kind === "check" || s.kind === "split" || s.kind === "hear") && waysOf(s).every((w) => w === null)) no(s.kind === "hear" ? "Nothing comes after this wait. Add a step or delete the wait." : "None of its ways leads anywhere. Add a step to one of them.");
    switch (s.kind) {
      case "wait": if (!(s.amount > 0) || !between(waitFor(s), MINUTE, 365 * DAY)) no("Choose how long to wait, from a minute to a year."); break;
      case "until": if (!TIME.test(s.time) || s.days?.some((d) => !Number.isInteger(d) || !between(d, 0, 6)) || (s.on !== undefined && (!DATE.test(s.on) || !Number.isFinite(Date.parse(s.on))))) no("Choose the day and time to wait for."); break;
      case "hear": if (!s.what) no("Choose what to wait for."); if (!between(s.days, 1 / 24, 365)) no("Choose the longest it may wait, up to 365 days."); break;
      case "check": if (empty(s.filter)) no("The check has no rule yet."); break;
      case "split": if (s.parts.length < 2 || s.parts.some((p) => !between(p.share, 1, 99)) || Math.round(s.parts.reduce((n, p) => n + p.share, 0)) !== 100) no("The parts have to add up to 100%."); break;
      case "email": if (!s.subject.trim()) no("The email has no subject yet."); if (s.doc ? !docOf(s.doc)?.blocks.length : !s.text?.trim()) no("The email is empty."); else if (s.doc) for (const p of letterProblems(docOf(s.doc)!)) if (p.stops) no(p.text); break;
      case "add": case "change": if (!Object.keys(s.values).length) no(s.kind === "add" ? "Fill in at least one field." : "Choose the field to change."); break;
      case "move": if (!s.stage) no("Choose the stage."); break;
      case "task": case "note": case "tell": if (!s.title.trim()) no(s.kind === "task" ? "The task has no title yet." : s.kind === "note" ? "The note has no title yet." : "Write what to tell them."); if (s.kind !== "note" && !s.for) no("Choose who it’s for."); if (s.kind === "task" && s.days !== undefined && !between(s.days, 0, 365)) no("Choose when it’s due, up to 365 days later."); break;
      case "segment": if (!s.segment) no("Choose the segment."); break;
      case "call": { const u = plainUrl(s.url); if (!s.url.trim()) no("Type the address to send to."); else if (u === null) no("Fields can only stand after the ? in the address."); else try { checkUrl(u); } catch { no("Use a public https address."); } break; }
      case "test": if (!s.like) no("Choose which test to run again."); if (s.limit !== undefined && !between(s.limit, 100_000, 500_000_000)) no("Choose a limit from $0.10 to $500."); break;
    }
  }
  return out;
}
/** What leaves the team or costs money. Any of these needs an admin's yes. */
export const reach = (g: Graph) => ({
  emails: g.steps.filter((s) => s.kind === "email").length, calls: [...new Set(g.steps.flatMap((s) => (s.kind === "call" && URL.canParse(s.url) ? [new URL(s.url).hostname] : [])))], tests: g.steps.filter((s) => s.kind === "test").length,
  needsYes: g.steps.some((s) => s.kind === "email" || s.kind === "call" || s.kind === "test"),
});

// Filling in {{fields}}

/** {{firstName}}, {{company.name}}, {{trigger.title}}, with what to say when it's empty after a bar: {{firstName|there}}. */
export const HOLE = /\{\{\s*([A-Za-z][\w.-]{0,100})\s*(?:\|([^{}]{0,200}))?\}\}/g;
/** Each place has its own danger. line: a title or subject. long: text a CRM may show as Markdown. query: part of a web address. */
export function fill(text: string, texts: Record<string, string>, as: "line" | "plain" | "long" | "query"): string {
  return text.replace(HOLE, (_, key: string, or: string | undefined) => {
    // eslint-disable-next-line no-control-regex
    const x = ((texts[key.replace(/^person\./, "")] ?? "").trim() || (or ?? "").trim()).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
    return as === "query" ? encodeURIComponent(x) : as === "line" ? x.replace(/\s+/g, " ") : as === "long" ? x.replace(/[\\`[\]<>]/g, "\\$&") : x;
  });
}
export const addressWith = (url: string, texts: Record<string, string>) => { const [a, q] = url.split("?", 2); return checkUrl(q === undefined ? a! : `${a}?${fill(q, texts, "query")}`); };

// Times of day

function wall(at: number, zone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}
/** The day it is there, such as 2027-01-31. */
export const dayIn = (at: number, zone: string) => new Date(wall(at, zone)).toISOString().slice(0, 10);
/** The moment a clock there shows this day and time. */
export function momentOf(day: string, time: string, zone: string) { const want = Date.parse(`${day}T${time}:00Z`); let t = want; for (let n = 0; n < 2; n++) t += want - wall(t, zone); return t; }
export const plusDays = (day: string, n: number) => new Date(Date.parse(day) + Math.round(n) * DAY).toISOString().slice(0, 10);
/** The first moment after `after` at this time on a day that fits. */
export function nextAt(time: string, zone: string, after: number, fits: (day: Date) => boolean = () => true) {
  for (let n = 0, day = dayIn(after, zone); n < 400; n++, day = plusDays(day, 1)) if (fits(new Date(day))) { const t = momentOf(day, time, zone); if (t > after) return t; }
  return after + DAY;
}
/** When a trigger with a clock looks next. Null for the others. */
export function clockOf(g: Pick<Graph, "trigger" | "zone">, after: number): number | null {
  const t = g.trigger;
  if (!("time" in t)) return null;
  return nextAt(t.time, g.zone, after, t.kind !== "clock" || t.every === "day" ? undefined : t.every === "week" ? (d) => d.getUTCDay() === t.weekday : (d) => d.getUTCDate() === Math.min(t.day ?? 1, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
}

// In words

type Kind = Infer<typeof happeningKind>;
/** As the filter builder words what someone did. */
export const DID: Record<Kind, string> = {
  "person.added": "was added", "person.changed": "had a field changed", "company.added": "got a new company", "company.changed": "had their company changed", "deal.added": "got a deal", "deal.moved": "had a deal moved", "deal.changed": "had a deal changed", "task.added": "got a task", "task.done": "had a task done", "note.added": "had a note added", "record.merged": "was merged", "record.removed": "was moved to the bin",
  "form.filled": "filled in a form", "meeting.booked": "booked a meeting", "meeting.moved": "moved a meeting", "meeting.cancelled": "cancelled a meeting", "meeting.missed": "missed a meeting", "meeting.held": "had a meeting",
  "email.sent": "was sent an email", "email.opened": "opened an email", "email.clicked": "clicked an email", "email.replied": "replied to an email", "email.bounced": "had an email bounce", "email.complained": "marked an email as spam", "email.stopped": "unsubscribed", "email.agreed": "agreed to email",
  "segment.joined": "joined a segment", "segment.left": "left a segment", "automation.started": "entered an automation", "automation.finished": "finished an automation", "site.visited": "visited a page", "site.goal": "reached a goal on the website", "site.tested": "had their website tested", "problem.found": "had a website problem found", "problem.fixed": "had a website problem fixed",
  "invoice.sent": "was sent an invoice", "invoice.paid": "paid an invoice", "post.published": "had a post published",
};
const many = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`, WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], THING = { person: "person", company: "company", deal: "deal" }, EVERYONE = { person: "everyone who matches", company: "every company that matches", deal: "every deal that matches" };
/** `names` turns ids of forms, segments, stages and teammates into what people call them. */
export function triggerWords(t: Trigger, names: Record<string, string> = {}): string {
  const at = "time" in t ? ` at ${t.time}` : "";
  switch (t.kind) {
    case "happening": { if (!t.what) return "Nothing chosen yet"; const which = t.details.map((d) => names[d] ?? d).join(" or "); return `Someone ${DID[t.what]}${which ? `: ${which}` : ""}${t.times && t.times.n > 1 ? `, ${t.times.n} times in ${many(t.times.days, "day")}` : ""}`; }
    case "clock": return `Every ${t.every === "week" ? WEEK[t.weekday ?? 1] : t.every}${t.every === "month" ? ` on day ${t.day ?? 1}` : ""}${at}, for ${EVERYONE[t.of]}`;
    case "date": return `${t.days === 0 ? "On" : `${many(Math.abs(t.days), "day")} ${t.days < 0 ? "before" : "after"}`} the date in ${names[t.field ?? ""] ?? t.field ?? "a field"}`;
    case "quiet": return `A deal has been in ${t.stages.length ? t.stages.map((s) => names[s] ?? s).join(" or ") : "one stage"} for ${many(t.days, "day")}`;
    case "overdue": return t.days ? `An invoice is ${many(t.days, "day")} late` : "An invoice is due";
    case "hook": return "Another app sends a message";
  }
}
export function stepWords(s: Step, names: Record<string, string> = {}): string {
  const of = (x: string) => (x === "owner" ? "the person it’s assigned to" : (names[x] ?? "a teammate"));
  switch (s.kind) {
    case "wait": return `Wait ${many(s.amount, s.unit.slice(0, -1))}`;
    case "until": return `Wait until ${s.on ?? (s.days?.length && s.days.length < 7 ? s.days.map((d) => WEEK[d]).join(" or ") : "it is")} ${s.on || (s.days?.length && s.days.length < 7) ? "at " : ""}${s.time}`;
    case "hear": return `Wait until this happens: ${s.what ? DID[s.what] : "nothing chosen yet"}${s.detail ? `: ${names[s.detail] ?? s.detail}` : ""}, at most ${s.days < 1 ? many(Math.round(s.days * 24), "hour") : many(s.days, "day")}`;
    case "check": return "Check";
    case "split": return `Split ${s.parts.map((p) => `${p.share}%`).join(" / ")}`;
    case "email": return `Send “${s.subject || "an email without a subject"}”`;
    case "add": return `Add a ${THING[s.what]}`;
    case "change": return `Change ${Object.keys(s.values).map((k) => names[k] ?? k).join(", ") || "a field"} of the ${THING[s.what]}`;
    case "move": return `Move the deal to ${names[s.stage ?? ""] ?? s.stage ?? "a stage"}`;
    case "task": return `Make a task for ${of(s.for)}: ${s.title}`;
    case "note": return `Write a note: ${s.title}`;
    case "segment": return `${s.put === "in" ? "Add to" : "Take out of"} ${names[s.segment ?? ""] ?? "a segment"}`;
    case "tell": return `Tell ${of(s.for)}: ${s.title}`;
    case "call": return `Send to ${URL.canParse(s.url) ? new URL(s.url).hostname : "another app"}`;
    case "test": return "Start a website test";
    case "stop": return "Stop";
  }
}
export const TITLE_OF_WAY: Record<string, string> = { yes: "Yes", no: "No", next: "It happened", late: "Time ran out" };
