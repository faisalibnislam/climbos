// How an automation's steps hang together and what they are called. Pure and without imports that run, so the builder in the browser and the server say the same.
import type { Infer } from "convex/values";
import type { Graph, Problem, Step, Trigger } from "./automationGraph";
import type { happeningKind } from "./tables/shared";
export type { Graph, Problem, Step, Trigger };
export type Kind = Infer<typeof happeningKind>;

export const blank = (zone = "UTC"): Graph => ({ trigger: { kind: "happening", details: [] }, first: null, steps: [], again: null, stops: {}, cap: { emails: 3, days: 7 }, perDay: 500, zone });
export const waysOf = (s: Step): (string | null)[] => (s.kind === "stop" ? [] : s.kind === "check" ? [s.yes, s.no] : s.kind === "split" ? s.parts.map((p) => p.next) : s.kind === "hear" ? [s.next, s.late] : [s.next]);
/** The steps from top to bottom, the first way out first. Steps nothing leads to come last. */
export function orderOf(g: Graph): string[] {
  const by = new Map(g.steps.map((s) => [s.id, s])), seen = new Set<string>();
  const walk = (i: string | null) => { const s = i === null ? undefined : by.get(i); if (!s || seen.has(s.id)) return; seen.add(s.id); waysOf(s).forEach(walk); };
  walk(g.first); for (const s of g.steps) seen.add(s.id);
  return [...seen];
}

// In words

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
