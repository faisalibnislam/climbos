"use client";
// What the builder can choose from: the kinds of step, and the team's own forms, segments, stages, fields and people.
import { useMemo } from "react";
import type { Field } from "@climbos/crm";
import { DID, type Graph, type Kind, type Step, type Trigger } from "@climbos/cloud/graph";
import { useData, type Answer } from "@/lib/call";
import type { Option } from "@/ui/combobox";
import { isDid, isGroup, ready, type AnyFilter, type AnyRule, type Doing } from "@/ui/filters";
import type { IconName } from "@/ui/kit";
import { useApp, type TeamId } from "../app";
import { useFields } from "../crm/data";

export type Auto = Answer<"automations.get">;
export type AutoRow = Answer<"automations.list">[number];
export type Main = "person" | "company" | "deal";
export const THING: Record<Main, string> = { person: "person", company: "company", deal: "deal" };

// Steps

type Look = { word: "When" | "Wait" | "Check" | "Do"; icon: IconName; title: string };
export const LOOK: Record<Step["kind"], Look> = {
  wait: { word: "Wait", icon: "timer", title: "Wait for a time" }, until: { word: "Wait", icon: "calendar-clock", title: "Wait until a day and time" }, hear: { word: "Wait", icon: "clock", title: "Wait until something happens" },
  check: { word: "Check", icon: "code-branch", title: "Check something" }, split: { word: "Check", icon: "split", title: "Split people into parts" },
  email: { word: "Do", icon: "envelope", title: "Send an email" }, segment: { word: "Do", icon: "filter", title: "Add to or take out of a segment" }, task: { word: "Do", icon: "square-check", title: "Make a task" }, note: { word: "Do", icon: "note-sticky", title: "Write a note" },
  change: { word: "Do", icon: "pen", title: "Change a field" }, move: { word: "Do", icon: "handshake", title: "Move a deal" }, add: { word: "Do", icon: "plus", title: "Add a person, company or deal" }, tell: { word: "Do", icon: "bell", title: "Tell someone in the team" },
  call: { word: "Do", icon: "webhook", title: "Send to another app" }, test: { word: "Do", icon: "flask", title: "Start a website test" }, stop: { word: "Do", icon: "stop", title: "Stop here" },
};
export const ORDER: (Step["kind"] | null)[] = ["wait", "until", "hear", null, "check", "split", null, "email", "segment", "task", "note", "change", "move", "add", "tell", "call", "test", null, "stop"];
export const newId = () => `s${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
export function newStep(kind: Step["kind"], id = newId()): Step {
  switch (kind) {
    case "wait": return { id, kind, amount: 1, unit: "days", next: null };
    case "until": return { id, kind, time: "09:00", days: [1, 2, 3, 4, 5], next: null };
    case "hear": return { id, kind, what: "email.clicked", days: 3, next: null, late: null };
    case "check": return { id, kind, filter: { match: "all", rules: [] }, yes: null, no: null };
    case "split": return { id, kind, parts: [{ share: 50, next: null }, { share: 50, next: null }] };
    case "email": return { id, kind, subject: "", text: "", next: null };
    case "add": return { id, kind, what: "deal", values: {}, next: null };
    case "change": return { id, kind, what: "person", values: {}, next: null };
    case "move": return { id, kind, next: null };
    case "task": return { id, kind, title: "", days: 1, for: "owner", next: null };
    case "note": return { id, kind, title: "", next: null };
    case "segment": return { id, kind, put: "in", next: null };
    case "tell": return { id, kind, for: "owner", title: "", next: null };
    case "call": return { id, kind, url: "", data: {}, next: null };
    case "test": return { id, kind, next: null };
    case "stop": return { id, kind };
  }
}
/** What it does to each person, for the yes before it's turned on. */
export function doesWords(g: Graph): string[] {
  const n = (k: Step["kind"]) => g.steps.filter((s) => s.kind === k).length, some = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`, hosts = [...new Set(g.steps.flatMap((s) => (s.kind === "call" && URL.canParse(s.url) ? [new URL(s.url).hostname] : [])))];
  return [n("email") && `Sends up to ${some(n("email"), "email")} to each person`, hosts.length && `Sends data to ${hosts.join(", ")}`, n("test") && `Starts up to ${some(n("test"), "website test")}, which use credit`, n("task") && `Makes up to ${some(n("task"), "task")}`, n("add") && `Adds up to ${some(n("add"), "record")}`, n("change") + n("move") > 0 && `Changes fields in up to ${some(n("change") + n("move"), "step")}`, n("segment") && "Puts people in or takes them out of a segment", n("note") && `Writes up to ${some(n("note"), "note")}`, n("tell") && "Emails someone in your team"].filter((x): x is string => Boolean(x));
}

// What starts it

type Start = Option & { make: () => Trigger };
const on = (what: Kind, title: string, group: string, icon: IconName): Start => ({ id: what, title, group, icon, make: () => ({ kind: "happening", what, details: [] }) });
export const STARTS: Start[] = [
  on("person.added", "A person is added", "People and deals", "user-plus"), on("person.changed", "A field of a person changes", "People and deals", "pen"), on("company.added", "A company is added", "People and deals", "building"), on("deal.added", "A deal is added", "People and deals", "handshake"), on("deal.moved", "A deal moves to a stage", "People and deals", "handshake"), on("task.done", "A task is done", "People and deals", "square-check"),
  { id: "quiet", title: "A deal has been quiet for a while", group: "People and deals", icon: "clock", make: () => ({ kind: "quiet", days: 14, stages: [], time: "09:00" }) },
  on("form.filled", "Someone fills in a form", "Forms and meetings", "rectangle-list"), on("meeting.booked", "Someone books a meeting", "Forms and meetings", "calendar"), on("meeting.held", "A meeting has happened", "Forms and meetings", "calendar-check"), on("meeting.missed", "Someone misses a meeting", "Forms and meetings", "calendar"), on("meeting.cancelled", "Someone cancels a meeting", "Forms and meetings", "calendar"),
  on("segment.joined", "Someone joins a segment", "Segments and email", "filter"), on("segment.left", "Someone leaves a segment", "Segments and email", "filter"), on("email.clicked", "Someone clicks an email", "Segments and email", "arrow-pointer"), on("email.agreed", "Someone agrees to email", "Segments and email", "thumbs-up"),
  on("site.visited", "Someone you know visits a page", "Websites", "chart-line"), on("site.goal", "Someone reaches a goal on the website", "Websites", "bullseye"), on("problem.found", "A website problem is found", "Websites", "circle-exclamation"), on("problem.fixed", "A website problem is fixed", "Websites", "circle-check"),
  on("invoice.paid", "An invoice is paid", "Invoices", "file-invoice"), { id: "overdue", title: "An invoice is overdue", group: "Invoices", icon: "file-invoice", make: () => ({ kind: "overdue", days: 3, time: "09:00" }) },
  { id: "clock", title: "Every day, week or month", group: "Time", icon: "calendar-clock", make: () => ({ kind: "clock", every: "week", weekday: 1, time: "09:00", of: "person" }) }, { id: "date", title: "A date in a field arrives", group: "Time", icon: "calendar", make: () => ({ kind: "date", of: "person", days: 0, time: "09:00" }) },
  { id: "hook", title: "Another app sends a message", group: "Other apps", icon: "webhook", make: () => ({ kind: "hook" }) },
];
export const startId = (t: Trigger) => (t.kind === "happening" ? (t.what ?? null) : t.kind);
export const startIcon = (t: Trigger): IconName => STARTS.find((s) => s.id === startId(t))?.icon ?? "bolt";
/** What a person can have done, for checks and waits. */
const DONE: Kind[] = ["form.filled", "meeting.booked", "meeting.held", "meeting.missed", "meeting.cancelled", "email.sent", "email.clicked", "email.replied", "email.bounced", "site.visited", "site.goal", "segment.joined", "segment.left", "deal.added", "deal.moved", "invoice.sent", "invoice.paid", "task.done", "note.added", "automation.started", "automation.finished"];

// The team's own things

export type Choices = {
  fields: Record<Main, Field[]>; /** What a filter can look at, when it is about a person, a company or a deal. */ looks: Record<Main, Field[]>; doings: Doing[]; /** What a happening can be narrowed to. Undefined: nothing. */ details: (what: Kind | undefined) => { word: string; options: Option[] | undefined } | null;
  segments: Option[] | undefined; stages: Option[]; members: Option[] | undefined; topics: Option[] | undefined; from: Option[] | undefined; names: Record<string, string>;
};
const AGREED: Field = { key: "consent", label: "Agreed to email", type: "choice", custom: false, id: "consent", choices: [{ value: "agreed", label: "Agreed", color: "green" }, { value: "unknown", label: "Not agreed", color: "gray" }, { value: "stopped", label: "Stopped", color: "red" }] }, OPEN: Field = { key: "openDeal", label: "Has an open deal", type: "yes", custom: false, id: "openDeal" };
const under = (at: Main, l: Field[]) => l.map((f) => ({ ...f, key: `${at}.${f.key}`, label: `${at === "deal" ? "Deal" : "Company"}: ${f.label}` }));
export function useChoices(team: TeamId): Choices {
  const { fields: person } = useFields(team, "person"), { fields: company } = useFields(team, "company"), { fields: deal } = useFields(team, "deal"), { data: forms } = useData("forms.chosen", { team }), { data: segs } = useData("segments.list", { team }), { data: types, error: noTypes } = useData("meetings.types", { team }), { data: topics } = useData("consent.topics", { team }), { data: senders } = useData("sending.addresses", { team }), { data: t } = useData("teams.get", { team });
  return useMemo(() => {
    const segments = segs?.map((s) => ({ id: s.id as string, title: s.name, note: `${s.people.toLocaleString()} ${s.people === 1 ? "person" : "people"}` })), form = forms?.filter((f) => f.on).map((f) => ({ id: f.id, title: f.title })), meeting = noTypes ? [] : types?.map((m) => ({ id: m.id, title: m.name })), stages = (deal.find((f) => f.key === "stage")?.choices ?? []).map((c) => ({ id: c.value, title: c.label, color: c.color })), members = t?.people.map((p) => ({ id: p.id as string, title: p.name || p.email, avatar: p.name || p.email }));
    const details: Choices["details"] = (what) => (what === "form.filled" ? { word: "form", options: form } : what?.startsWith("segment.") ? { word: "segment", options: segments } : what?.startsWith("meeting.") ? { word: "kind of meeting", options: meeting } : what === "deal.moved" ? { word: "stage", options: stages } : null);
    const names: Record<string, string> = {}; for (const l of [person, company, deal]) for (const f of l) names[f.key] ??= f.label; for (const l of [segments, form, meeting, stages, members]) for (const o of l ?? []) names[o.id] = o.title;
    return {
      fields: { person, company, deal }, looks: { person: person.length ? [...person, AGREED, OPEN, ...under("company", company), ...under("deal", deal)] : [], company, deal: deal.length ? [...deal, ...under("company", company)] : [] }, details, segments, stages, members, names,
      doings: DONE.map((k) => { const d = details(k); return { id: k, title: DID[k], ...(d?.options ? { details: d.options, detailWord: d.word } : {}) }; }), topics: topics?.map((x) => ({ id: x.id as string, title: x.name })), from: senders?.addresses.map((a) => ({ id: a.address, title: a.name, note: a.address })),
    };
  }, [person, company, deal, forms, segs, types, noTypes, topics, senders, t]);
}
export const HEARS: Option[] = DONE.filter((k) => !["email.sent", "automation.started", "note.added"].includes(k)).map((k) => ({ id: k, title: `They ${DID[k]}`.replace("They was", "They were").replace("They had their", "They had their") }));

/** {{fields}} a text can hold, with words to show when one is empty. */
export function holes(t: Trigger, c: Choices): { key: string; title: string }[] {
  const about = t.kind === "happening" ? t.what : t.kind, has = (m: Main, k: string) => c.fields[m].some((f) => f.key === k);
  return [...(has("person", "firstName") ? [{ key: "firstName|there", title: "First name" }] : []), { key: "name|this person", title: "Full name" }, ...(has("person", "jobTitle") ? [{ key: "jobTitle", title: "Job title" }] : []), { key: "email", title: "Email address" }, { key: "company.name|your company", title: "Company" }, { key: "deal.name", title: "Deal" }, { key: "trigger.title", title: "What started it" },
    ...(about === "overdue" || about?.startsWith("invoice.") ? [{ key: "trigger.number", title: "Invoice number" }, { key: "trigger.due", title: "Due date" }, { key: "trigger.link", title: "Link to the invoice" }] : []), ...(about === "site.visited" ? [{ key: "trigger.page", title: "Page" }] : [])];
}

/** Rules that say nothing yet stay on screen but aren't saved. */
function clean(f: unknown): AnyFilter | undefined {
  if (!f) return undefined;
  const one = (r: AnyRule): AnyRule => (isGroup(r) ? { ...r, rules: r.rules.map(one) } : !isDid(r) && r.field === "consent" && (r.op === "empty" || r.op === "filled") ? { field: "consent", op: r.op === "empty" ? "any" : "none", value: ["unknown"] } : r);
  return one(ready(f as AnyFilter)) as AnyFilter;
}
export const toSave = (g: Graph): Graph => ({ ...g, trigger: "filter" in g.trigger && g.trigger.filter ? { ...g.trigger, filter: clean(g.trigger.filter) } : g.trigger, steps: g.steps.map((s) => (s.kind === "check" ? { ...s, filter: clean(s.filter) ?? { match: "all", rules: [] } } : s)) });
export const useAdmins = () => { const { team } = useApp(), { data } = useData("teams.get", { team }); return data?.people.filter((p) => p.role !== "member").map((p) => ({ id: p.id as string, title: p.name || p.email, avatar: p.name || p.email })); };
export const ago = (at: number) => new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(at);
