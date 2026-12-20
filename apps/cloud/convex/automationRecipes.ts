// Ready-made automations to start from. Each asks two or three questions and makes a draft. Nothing is on until someone turns it on.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { acting, caller } from "./access";
import { blank, type Graph, type Step } from "./automationGraph";
import { make } from "./automations";
import { cantSend } from "./automationSend";
import { fail } from "./lib";
import { linkOf } from "./partners";

type Need = "forms" | "meetings" | "invoices" | "visits" | "sending";
/** form, segment, teammate (or "owner"), stage and meeting are ids to choose from. page is an address such as /pricing. */
type Question = { id: string; ask: string; kind: "form" | "segment" | "teammate" | "stage" | "meeting" | "page"; /** May be left open, which means any. */ open?: boolean };
type Recipe = { id: string; name: string; text: string; /** The steps in words, for one line. */ line: string[]; needs: Need[]; questions: Question[]; make: (a: Record<string, string>) => Partial<Graph> };

const wait = (id: string, amount: number, unit: "minutes" | "hours" | "days", next: string | null): Step => ({ id, kind: "wait", amount, unit, next });
const mail = (id: string, subject: string, text: string, next: string | null): Step => ({ id, kind: "email", subject, text, next });
const task = (id: string, title: string, days: number, whom: string | undefined, body?: string): Step => ({ id, kind: "task", title, days, for: whom || "owner", body, next: null });
const any = (x: string | undefined) => (x ? [x] : []), WHO: Question = { id: "who", ask: "Who gets the task?", kind: "teammate", open: true };

export const RECIPES: Recipe[] = [
  { id: "form", name: "Follow up after a form", text: "Thank them, then make a task if they don’t click.", line: ["When", "Wait", "Send", "Check", "Task"], needs: ["forms", "sending"], questions: [{ id: "form", ask: "Which form?", kind: "form" }, WHO],
    make: (a) => ({ trigger: { kind: "happening", what: "form.filled", details: any(a.form) }, first: "a", steps: [wait("a", 1, "days", "b"), mail("b", "Thanks for getting in touch", "Hi {{firstName|there}},\n\nThanks for filling in our form. We’ve read it and will get back to you soon.\n\nIs there anything you’d like to add? Just reply to this email.", "c"), { id: "c", kind: "hear", what: "email.clicked", days: 3, next: null, late: "d" }, task("d", "Call {{name|this person}}", 1, a.who, "They filled in a form and haven’t clicked the email we sent.")] }) },
  { id: "welcome", name: "Welcome new subscribers", text: "Two emails in the first week.", line: ["When", "Send", "Wait", "Send"], needs: ["sending"], questions: [{ id: "segment", ask: "Who joins which segment?", kind: "segment" }],
    make: (a) => ({ trigger: { kind: "happening", what: "segment.joined", details: any(a.segment) }, first: "a", steps: [mail("a", "Welcome", "Hi {{firstName|there}},\n\nThanks for signing up. Here is what you can expect from us, and how often.", "b"), wait("b", 4, "days", "c"), mail("c", "A good place to start", "Hi {{firstName|there}},\n\nMost people start with this.", null)] }) },
  { id: "meeting", name: "After a meeting", text: "Send a follow-up and make a task.", line: ["When", "Wait", "Send", "Task"], needs: ["meetings", "sending"], questions: [{ id: "meeting", ask: "Which kind of meeting?", kind: "meeting", open: true }, WHO],
    make: (a) => ({ trigger: { kind: "happening", what: "meeting.held", details: any(a.meeting) }, again: 0, first: "a", steps: [wait("a", 2, "hours", "b"), mail("b", "Thanks for your time today", "Hi {{firstName|there}},\n\nThanks for meeting with us. Here is what we agreed on:", "c"), task("c", "Follow up with {{name|this person}}", 3, a.who)] }) },
  { id: "quiet", name: "Nudge a quiet deal", text: "Make a task when a deal hasn’t moved for 14 days.", line: ["When", "Task"], needs: [], questions: [{ id: "stage", ask: "In which stage?", kind: "stage", open: true }, WHO],
    make: (a) => ({ trigger: { kind: "quiet", days: 14, stages: any(a.stage), time: "09:00" }, again: 0, first: "a", steps: [task("a", "Get {{deal.name}} moving", 1, a.who, "It has been in the same stage for 14 days.")] }) },
  { id: "won", name: "Thank a new customer", text: "A week after a deal is won, thank them and ask for a review.", line: ["When", "Wait", "Send"], needs: ["sending"], questions: [{ id: "stage", ask: "Which stage means a deal is won?", kind: "stage" }],
    make: (a) => ({ trigger: { kind: "happening", what: "deal.moved", details: any(a.stage) }, first: "a", steps: [wait("a", 7, "days", "b"), mail("b", "Thank you", "Hi {{firstName|there}},\n\nThanks for choosing us. How has the first week been?\n\nIf you’re happy with it, a short review would help us a lot.", null)] }) },
  { id: "invoice", name: "Chase an unpaid invoice", text: "Send a reminder, then make a task if it’s still unpaid.", line: ["When", "Send", "Wait", "Task"], needs: ["invoices", "sending"], questions: [WHO],
    make: (a) => ({ trigger: { kind: "overdue", days: 3, time: "09:00" }, again: 0, stops: { paid: true }, first: "a", steps: [mail("a", "Invoice {{trigger.number}} is still open", "Hi {{firstName|there}},\n\nInvoice {{trigger.number}} was due on {{trigger.due}} and is still open. Could you take a look?\n\n{{trigger.link}}\n\nIf you’ve paid it already, you can ignore this email.", "b"), wait("b", 7, "days", "c"), task("c", "Invoice {{trigger.number}} is still unpaid", 1, a.who)] }) },
  { id: "back", name: "Win back quiet people", text: "One email to people who haven’t clicked in 90 days. If they stay quiet, they leave the segment.", line: ["When", "Send", "Check", "Segment"], needs: ["sending"], questions: [{ id: "segment", ask: "Which segment?", kind: "segment" }],
    make: (a) => ({ trigger: { kind: "clock", every: "week", weekday: 1, time: "09:00", of: "person", filter: { match: "all", rules: [{ field: "consent", op: "any", value: ["agreed"] }, { did: true, what: "email.sent" }, { did: false, what: "email.clicked", within: { days: 90 } }] } }, segment: a.segment, first: "a", steps: [mail("a", "Do you still want to hear from us?", "Hi {{firstName|there}},\n\nWe haven’t heard from you in a while. If you’d like to keep getting our emails, click the link below.", "b"), { id: "b", kind: "hear", what: "email.clicked", days: 14, next: null, late: "c" }, { id: "c", kind: "segment", put: "out", segment: a.segment, next: null }] }) },
  { id: "keen", name: "Tell me about a keen visitor", text: "Make a task when someone you know visits a page twice in a week.", line: ["When", "Task"], needs: ["visits"], questions: [{ id: "page", ask: "Which page? Such as /pricing", kind: "page" }, WHO],
    make: (a) => ({ trigger: { kind: "happening", what: "site.visited", details: any(a.page), times: { n: 2, days: 7 } }, again: 7, first: "a", steps: [task("a", "{{name|Someone}} keeps looking at {{trigger.page|a page}}", 1, a.who)] }) },
  { id: "fixed", name: "Tell a client their problem is fixed", text: "Make a task with the result, to send on.", line: ["When", "Task"], needs: [], questions: [WHO],
    make: (a) => ({ trigger: { kind: "happening", what: "problem.fixed", details: [] }, again: 0, first: "a", steps: [task("a", "Tell {{company.name|the client}} it’s fixed", 1, a.who, "{{trigger.title}}")] }) },
  { id: "blank", name: "Start from one step", text: "You choose what starts it and what it does.", line: ["When"], needs: [], questions: [], make: () => ({}) },
];

async function lacks(ctx: QueryCtx | MutationCtx, team: Id<"teams">): Promise<Record<Need, boolean>> {
  const has = async (p: "livoform" | "meetrao" | "involets") => Boolean(await linkOf(ctx, team, p));
  return { forms: !(await has("livoform")), meetings: !(await has("meetrao")), invoices: !(await has("involets")), visits: !(await ctx.db.query("trafficSites").withIndex("by_team", (q) => q.eq("team", team)).first()), sending: Boolean(await cantSend(ctx, team)) };
}
export const list = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), no = await lacks(ctx, team._id); return RECIPES.map(({ make: _, needs, ...r }) => ({ ...r, needs: needs.map((id) => ({ id, has: !no[id] })) })); },
});
/** Makes a draft, also when something it needs isn't connected yet: turning it on says what is missing. */
export const use = internalMutation({
  args: { token: v.string(), team: v.id("teams"), recipe: v.string(), answers: v.record(v.string(), v.string()), zone: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), r = RECIPES.find((x) => x.id === a.recipe);
    if (!r) fail("not_found", "That recipe doesn’t exist.");
    const answers = Object.fromEntries(r.questions.map((q) => [q.id, (a.answers[q.id] ?? "").trim().slice(0, 300)])), open = r.questions.find((q) => !q.open && !answers[q.id]);
    if (open) fail("invalid", `Answer this first: ${open.ask}`);
    return { id: (await make(ctx, team._id, user._id, r.id === "blank" ? "New automation" : r.name, { ...blank(a.zone), ...r.make(answers) })) as string };
  },
});
