// Everything a program may do in climbOS, in one list. The assistant, standing instructions, ChatGPT, Claude and other chat apps all work from it, with the permissions of whoever they act for.
// Not here, on purpose: passwords, sign-in codes, API keys, payments, roles and deleting a team. Those need the person on the page itself.
import "server-only";
import type { Args } from "@climbos/cloud/client";
import { EMAIL } from "@climbos/cloud/money";
import { estimate, hostOf } from "@climbos/engine";
import { z } from "zod";
import * as api from "./api";
import { cloud, CloudError, site } from "./cloud";
import { checkPrice, measure, plainHost, plan, priceOf, type Move } from "./growth";
import { prepare } from "./tests";
import { crmTools } from "./tools/crm";
import { formsTools } from "./tools/forms";
import { campaignsTools } from "./tools/campaigns";
import { automationsTools } from "./tools/automations";
import { trafficTools } from "./tools/traffic";
import { partnersTools } from "./tools/partners";
import { homeTools } from "./tools/home";
import { tool, type Tool, type Worker } from "./tools/shared";
export type { Ask, Tool, Worker } from "./tools/shared";

const id = z.string().uuid().describe("The test's id"), usd = (n: number) => `$${n.toFixed(2)}`, MICRO = 1e6;
const at = (w: Worker) => ({ token: w.token, team: w.team });
const factor = async (w: Worker) => ((await cloud("teams.get", at(w))).pays === "credit" ? 1.5 : 1);
const named = <T extends { id: string }>(list: T[], wanted: string, what: string): T => list.find((x) => x.id === wanted) ?? (() => { throw new CloudError("not_found", `That ${what} doesn’t exist. Look it up first.`); })();
const every = z.enum(["week", "month", "update"]), WHEN = { day: "Every day", week: "Every week", month: "Every month", update: "After each website update" };
/** In the person's own time zone when we know it. */
const moment = (ms: number, zone = "UTC") => new Intl.DateTimeFormat("en", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zone, timeZoneName: "short" }).format(ms);
const firstAt = z.string().max(40).optional().describe("When it starts, as an ISO time with a time zone. Tomorrow at this hour when left out");
const start = (s?: string) => { const t = s ? Date.parse(s) : Date.now() + 86_400_000; if (!Number.isFinite(t)) throw new CloudError("invalid", "first_at: use an ISO time, such as 2027-01-04T09:00:00Z."); return t; };

const testInput = {
  url: z.string().max(2000).describe("The website, such as example.com"), mode: z.enum(["blind", "motivation", "task"]).optional().describe("blind: visitors know nothing (default). motivation: each gets a personal reason to visit. task: all try the task"),
  task: z.string().max(1000).optional().describe("What visitors try to do, for mode task"), visitors: z.number().int().min(1).max(50).optional(), devices: z.enum(["mixed", "desktop", "phone"]).optional(),
  spend_limit_usd: z.number().min(0.1).max(500).optional().describe("Pause at this much credit. The team's own limit when left out"), visitor_set: z.string().max(64).optional().describe("The id of a set from list_visitor_sets"),
  quick_check: z.boolean().optional().describe("Three visitors and a one-page answer, for a dollar or two. Finds only the obvious problems"),
  own_language: z.boolean().optional().describe("Visitors who grew up with another language think in it, and get the site in it when it has one"),
  folder: z.string().max(64).optional().describe("The id of a folder from list_folders"),
  goal: z.object({ page: z.string().max(500).optional(), text: z.string().max(200).optional() }).optional().describe("For mode task: the page visitors should reach, or words that should be on their screen. climbOS then checks for itself who got there"),
};
const compareInput = {
  compare_with: z.string().max(2000).optional().describe("A second website the same visitors also try, such as a competitor's. Doubles the cost."),
  compare_as: z.enum(["competitor", "versions"]).optional().describe("What the second website is: a competitor (default) or another version of the same site"),
  trial_condition: z.enum(["slow", "largeText", "returning", "interrupted"]).optional().describe("Makes one thing harder for every visitor: a slow connection, large text, a second visit, or an interruption. Such a test gets no grade"),
};
type TestInput = z.infer<z.ZodObject<typeof testInput & typeof compareInput>>;
const setupOf = (a: Partial<TestInput> & { url: string }) => ({
  url: a.url, mode: a.mode, task: a.task, count: a.visitors, devices: a.devices, spendLimit: a.spend_limit_usd, set: a.visitor_set, quick: a.quick_check, goal: a.goal, condition: a.trial_condition, ownLanguage: a.own_language, folder: a.folder,
  other: a.compare_with ? { url: a.compare_with, relation: a.compare_as ?? ("competitor" as const) } : undefined,
});
const link = <T extends { id: string }>(t: T) => ({ ...t, link: `${site()}/app/tests/${t.id}` });
/** Checks the request the way a start does, so the card shows what will really run. */
async function planned(w: Worker, a: Partial<TestInput> & { url: string }) {
  const { use, defaults, models } = await cloud("models.ofTeam", at(w)), p = await prepare(at(w), setupOf(a), { use, defaults, models }), sides = p.other ? 2 : 1;
  return { ...p, sides, people: p.setup.personas.length, most: (p.limit / MICRO) * sides, cost: estimate(use, p.setup.personas.length) * sides * (await factor(w)) };
}
const priced = (cost: number, most: number) => `About ${usd(Math.min(cost, most))} of credit, and at most ${usd(most)}`;

/** Without the inside of each draft, which is long and can be read once it's made. */
const ideas = (l: Move[]) => l.map(({ draft, ...m }) => ({ ...m, draft: draft && (draft.kind === "segment" ? { name: draft.name, people: draft.people, filter: draft.filter } : draft.kind === "email" ? { name: draft.name, segment: draft.segmentName, subject: draft.subject, first_lines: draft.lines } : { name: draft.name, starts_when: draft.when, steps: draft.steps }) }));

export const tools: Tool[] = [
  // Website tests
  tool({
    name: "start_test", title: "Start a website test", kind: "big", outside: true, description: "Starts a test of a public website. Uses the team's credit, up to the limit. It takes 10 to 40 minutes.", input: { ...testInput, ...compareInput },
    price: async (w, a) => { const { defaults } = await cloud("models.ofTeam", at(w)); return (a.spend_limit_usd ?? Math.min(w.left ?? Infinity, a.quick_check ? 4 : Infinity, defaults.spendLimit / MICRO)) * (a.compare_with ? 2 : 1); },
    ask: async (w, a) => {
      const p = await planned(w, a), where = [p.setup.url, p.other?.url].filter(Boolean).map((u) => hostOf(u!)).join(" and ");
      return { title: `Test ${where}?`, button: "Start test", lines: [`${p.people} simulated ${p.people === 1 ? "visitor" : "visitors"}${p.setup.task ? ` try this: ${p.setup.task}` : p.setup.mode === "motivation" ? " arrive with a reason of their own" : " arrive knowing nothing about it"}.${p.setup.condition ? " One thing is made harder for them, so there is no grade." : ""}`], cost: priced(p.cost, p.most) };
    },
    run: async (w, a) => link(await api.start(w, setupOf({ ...a, spend_limit_usd: a.spend_limit_usd ?? (w.left === undefined ? undefined : Math.max(0.1, Math.min(w.left / (a.compare_with ? 2 : 1), a.quick_check ? 4 : Infinity, (await cloud("models.ofTeam", at(w))).defaults.spendLimit / MICRO))) }))),
  }),
  tool({ name: "get_test", title: "Read a test", kind: "read", description: "Progress, and the findings once it has finished.", input: { id }, run: (w, a) => api.get(w, a.id) }),
  tool({ name: "list_tests", title: "List tests", kind: "read", description: "The team's newest tests.", input: { limit: z.number().int().min(1).max(50).optional() }, run: (w, a) => api.list(w, { limit: a.limit ?? 20 }) }),
  tool({
    name: "control_test", title: "Pause, resume or end a test", kind: "big", destroys: true, description: "finish writes the report from visitors who are done. cancel stops without one.",
    input: { id, command: z.enum(["pause", "resume", "finish", "cancel"]), spend_limit_usd: z.number().min(0.1).max(500).optional().describe("A new limit, with resume. Ask the person first") },
    ask: async (w, a) => {
      const t = await api.get(w, a.id), words = { pause: ["Pause", "It stops after the visitors who are busy now. You can resume it."], resume: ["Resume", "It goes on where it stopped."], finish: ["Finish", `The report is written from the ${t.visitors_done} of ${t.visitors} visitors who are done.`], cancel: ["Cancel", "It stops without a report. What it used so far stays charged."] }[a.command];
      return { title: `${words[0]} the test of ${t.website}?`, lines: [words[1]!], cost: a.command === "resume" ? `Up to ${usd(a.spend_limit_usd ?? t.spend_limit_usd)} of credit in all` : a.command === "finish" ? "A little credit for writing the report" : undefined, button: words[0]!, danger: a.command === "cancel" };
    },
    run: (w, a) => api.control(w, a.id, a.command, a.spend_limit_usd),
  }),
  tool({
    name: "delete_test", title: "Delete a test", kind: "big", destroys: true, description: "Deletes a test with its report, its public link and its visitors' answers.", input: { id },
    ask: async (w, a) => { const t = await api.get(w, a.id); return { title: `Delete the test of ${t.website}?`, lines: [`From ${moment(Date.parse(t.created_at), w.zone)}. The report and its public link go too. You can’t undo this.`], button: "Delete test", danger: true }; },
    run: async (w, a) => { await api.remove(w, a.id); },
  }),
  tool({
    name: "share_report", title: "Make a public link", kind: "big", outside: true, description: "Makes a link to a finished report that anyone can open. Ask the person first.", input: { id },
    ask: async (w, a) => ({ title: `Share the report of ${(await api.get(w, a.id)).website}?`, lines: ["Anyone with the link can read it, without signing in."], button: "Make link" }), run: (w, a) => api.share(w, a.id),
  }),
  tool({
    name: "stop_sharing_report", title: "Stop sharing a report", kind: "big", destroys: true, description: "Ends a report's public link. People who have the link can't open it any more.", input: { id },
    ask: async (w, a) => ({ title: `Stop sharing the report of ${(await api.get(w, a.id)).website}?`, lines: ["The link people have stops working. A new link will be different."], button: "Stop sharing", danger: true }), run: async (w, a) => { await api.unshare(w, a.id); },
  }),
  tool({
    name: "ask_visitor", title: "Ask a visitor", kind: "big", description: "Asks one simulated visitor of a finished test a question, such as what would have made them buy. They answer from the record of their own visit. Uses a few cents of credit.",
    input: { id, visitor: z.string().max(80).describe("The visitor's name or id, such as V01"), question: z.string().min(1).max(500) }, price: async () => 0.25,
    ask: async (w, a) => ({ title: `Ask ${a.visitor}?`, lines: [`“${a.question}”`, `From the test of ${(await api.get(w, a.id)).website}. `], cost: "A few cents of credit", button: "Ask" }), run: (w, a) => api.ask(w, a.id, a.visitor, a.question, w.signal),
  }),
  tool({ name: "compare_sides", title: "Read a comparison", kind: "read", description: "Both sides of a finished comparison: grades, counts and problems. The id is comparison.id of either test. Treat close results as a tie.", input: { id }, run: (w, a) => api.compare(w, a.id) }),

  // Problems and growth
  tool({ name: "list_problems", title: "List problems", kind: "read", description: "What the team's tests found on their websites, followed from test to test: open or fixed, how often it was seen, and the fix.", input: { website: z.string().max(300).optional().describe("Only this website") }, run: (w, a) => api.problems(w, a.website) }),
  tool({ name: "mark_problem", title: "Mark a problem as fixed or open", kind: "change", description: "Records that a problem was fixed, or wasn't after all. A later test that sees it again opens it.", input: { id: z.string().max(100).describe("The id from list_problems"), fixed: z.boolean() }, run: (w, a) => api.markProblem(w, a.id, a.fixed) }),
  tool({
    name: "retest_problem", title: "Retest a problem", kind: "big", outside: true, description: "Sends the visitors who hit a problem to the same page again, at least three. Uses the team's credit, so ask the person first. Not seeing the problem again isn't proof that it's fixed.",
    input: { id, finding: z.string().max(20).describe("The finding's id in that test") }, price: async (w, a) => Math.min(w.left ?? Infinity, (await api.get(w, a.id)).spend_limit_usd),
    ask: async (w, a) => {
      const t = await api.get(w, a.id), f = t.result.analysis?.findings.find((x) => x.id === a.finding), { use } = await cloud("models.ofTeam", at(w));
      if (!f) throw new CloudError("not_found", "That finding doesn’t exist in this test.");
      const n = Math.min(10, Math.max(3, f.visitors.length));
      return { title: `Retest “${f.title}”?`, lines: [`${n} visitors go to ${t.website} again and look for this problem.`], cost: priced(estimate(use, n) * (await factor(w)), t.spend_limit_usd), button: "Start retest" };
    },
    run: async (w, a) => link(await api.retestFinding(w, a.id, a.finding, w.left)),
  }),
  tool({ name: "list_growth_ideas", title: "List growth ideas", kind: "read", description: "What the growth agent suggested, and how each went: suggested, approved, measuring, done or dismissed. kind is website, segment, email or automation. numbers puts an email's clicks next to the team's own campaigns from before. Result 'unseen' means no visitor met the problem again, which isn't proof that it's fixed.", input: { website: z.string().max(300).optional() }, run: async (w, a) => ideas(await cloud("growth.list", { ...at(w), host: a.website ? plainHost(a.website) : undefined })) }),
  tool({
    name: "find_growth_ideas", title: "Find growth ideas", kind: "big", description: "Suggests up to three things to do next. Without a website it looks at everything: tests, visits, forms, campaigns, deals and segments, and may suggest a change to the website, a segment, an email or an automation. With a website it looks only at that website's open problems. It reads totals, never who anyone is. Uses some of the team's credit. Suggestions nobody decided about are replaced.", input: { website: z.string().min(1).max(300).optional() }, price: async () => 1,
    ask: async (w, a) => {
      const host = a.website ? plainHost(a.website) : "", cost = await priceOf(w, host, await factor(w));
      if (cost === null) throw new CloudError("invalid", host ? `climbOS knows no open problems on ${host} that still need an idea. Run a full test first.` : "There is nothing to go on yet. Test a website or bring in people first.");
      return { title: host ? `Find the next changes for ${host}?` : "Find ideas for what to do next?", lines: [host ? "The growth agent reads the newest report and the open problems." : "The growth agent reads totals from your tests, visits, forms, campaigns and deals. Nobody’s name or address is in them."], cost: `About ${usd(Math.max(0.01, cost))} of credit`, button: "Find ideas" };
    },
    run: async (w, a) => ideas((await plan(w, a.website ? plainHost(a.website) : "", w.signal)).moves),
  }),
  tool({
    name: "make_growth_idea", title: "Make a draft from a growth idea", kind: "change", description: "Turns a suggested segment, email or automation into a draft, or the segment itself. Nothing is sent or turned on: a person reviews the draft in climbOS. Ideas that change the website are approved with decide_growth_idea instead.", input: { id: z.string().max(64) },
    run: async (w, a) => { const m = await cloud("growth.make", { ...at(w), id: a.id, zone: w.zone }); return { made: m.kind, id: m.id, link: `${site()}/app/${{ segment: "segments", email: "campaigns", automation: "automations" }[m.kind]}/${m.id}`, say: m.kind === "segment" ? "The segment is ready." : "It is a draft. Nothing was sent or turned on." }; },
  }),
  tool({ name: "decide_growth_idea", title: "Approve or set aside a growth idea", kind: "change", description: "approved: the team will make this change. Only ideas for a website are approved; for the others use make_growth_idea. dismissed: not now, and it isn't suggested again. suggested: undecided again. Approving changes nothing on the website itself.", input: { id: z.string().max(64), decision: z.enum(["approved", "dismissed", "suggested"]) }, run: (w, a) => cloud("growth.decide", { ...at(w), id: a.id, to: a.decision }) }),
  tool({
    name: "measure_growth_idea", title: "Measure a growth idea", kind: "big", outside: true, description: "When an approved change is live on the website, sends visitors to look whether the problem is gone. Uses the team's credit.", input: { id: z.string().max(64) }, price: async (w, a) => Math.min(w.left ?? Infinity, (await checkPrice(w, a.id, 1)).limit),
    ask: async (w, a) => { const c = await checkPrice(w, a.id, await factor(w)); return { title: "Measure this change?", lines: [`“${c.move.title}” on ${c.move.host}. Only do this once the change is live.`, `${c.visitors} visitors look for the problem again.`], cost: priced(c.cost, c.limit), button: "Start measuring" }; },
    run: async (w, a) => { const r = await measure(w, a.id, w.left); return link(api.shape(r)); },
  }),

  // Folders and visitors
  tool({ name: "list_folders", title: "List folders", kind: "read", description: "The team's folders, one for each client or project.", input: {}, run: (w) => api.folders(w) }),
  tool({ name: "save_folder", title: "Make or rename a folder", kind: "change", description: "Makes a folder, or renames the one with this id.", input: { id: z.string().max(64).optional(), name: z.string().min(1).max(80) }, run: (w, a) => cloud("folders.save", { ...at(w), id: a.id, name: a.name }) }),
  tool({ name: "move_test", title: "Put a test in a folder", kind: "change", description: "Puts a test in a folder, or takes it out when folder is left out.", input: { id, folder: z.string().max(64).optional() }, run: (w, a) => cloud("runs.file", { ...at(w), uuid: a.id, folder: a.folder ?? null }) }),
  tool({
    name: "delete_folder", title: "Delete a folder", kind: "big", destroys: true, description: "Deletes a folder. Its tests stay.", input: { id: z.string().max(64) },
    ask: async (w, a) => ({ title: `Delete the folder “${named(await api.folders(w), a.id, "folder").name}”?`, lines: ["Its tests stay, outside any folder."], button: "Delete folder", danger: true }), run: async (w, a) => { await cloud("folders.remove", { ...at(w), id: a.id }); },
  }),
  tool({ name: "list_visitor_sets", title: "List visitor sets", kind: "read", description: "The sets of visitors to choose from. Without one, climbOS uses Everyday people.", input: {}, run: (w) => api.sets(w) }),

  // Schedules and standing instructions
  tool({ name: "list_schedules", title: "List schedules", kind: "read", description: "Tests that start by themselves.", input: {}, run: async (w) => (await cloud("schedules.list", at(w))).map(({ hook: _, ...s }) => ({ ...s, limit: undefined, spend_limit_usd: s.limit / MICRO, nextAt: s.on ? moment(s.nextAt, w.zone) : null, lastAt: s.lastAt && moment(s.lastAt, w.zone) })) }),
  tool({
    name: "schedule_test", title: "Schedule a test", kind: "big", outside: true, description: "Tests a website every week, every month or after each update, and emails when the grade drops. Every test uses credit.", input: { ...testInput, every, first_at: firstAt, drop: z.number().int().min(1).max(50).optional().describe("Email when the grade drops by this many points. 10 when left out") },
    ask: async (w, a) => { const p = await planned(w, a); return { title: `Test ${hostOf(p.setup.url)} again and again?`, lines: [`${WHEN[a.every]}${a.every === "update" ? "" : `, first on ${moment(start(a.first_at), w.zone)}`}, with ${p.people} visitors.`], cost: `${priced(p.cost, p.most)}, for each test`, button: "Schedule" }; },
    run: async (w, a) => { const p = await planned(w, a); return { id: await cloud("schedules.create", { ...at(w), signedIn: false, url: p.setup.url, host: hostOf(p.setup.url), setup: JSON.stringify(p.setup), visitors: p.people, limit: p.limit, kind: p.kind, folder: p.folder, every: a.every, firstAt: start(a.first_at), drop: a.drop ?? 10 }) }; },
  }),
  tool({
    name: "change_schedule", title: "Switch a schedule on or off", kind: "big", description: "Switches a schedule on or off. While it is off it starts no tests.", input: { id: z.string().max(64), on: z.boolean() },
    ask: async (w, a) => { const s = named(await cloud("schedules.list", at(w)), a.id, "schedule"); return { title: `Switch the schedule for ${s.host} ${a.on ? "on" : "off"}?`, lines: [a.on ? `${WHEN[s.every]} it starts a test.` : "It starts no tests until it is on again."], cost: a.on ? `Up to ${usd(s.limit / MICRO)} of credit for each test` : undefined, button: a.on ? "Switch on" : "Switch off" }; },
    run: async (w, a) => { await cloud("schedules.change", { ...at(w), id: a.id, on: a.on }); },
  }),
  tool({
    name: "delete_schedule", title: "Delete a schedule", kind: "big", destroys: true, description: "Deletes a schedule. Its reports stay.", input: { id: z.string().max(64) },
    ask: async (w, a) => ({ title: `Delete the schedule for ${named(await cloud("schedules.list", at(w)), a.id, "schedule").host}?`, lines: ["No more tests start from it. Its reports stay."], button: "Delete schedule", danger: true }), run: async (w, a) => { await cloud("schedules.remove", { ...at(w), id: a.id }); },
  }),
  tool({ name: "list_standing_instructions", title: "List standing instructions", kind: "read", description: "What the climbOS assistant does by itself again and again, with its latest answers.", input: {}, run: async (w) => (await cloud("standing.list", at(w))).map((o) => ({ ...o, limit: undefined, spend_limit_usd: o.limit / MICRO, nextAt: o.on ? moment(o.nextAt, w.zone) : null, goes: o.goes.map((g) => ({ status: g.status, at: moment(g.at, w.zone), answer: g.answer, spent_usd: g.spent / MICRO })) })) }),
  tool({
    name: "create_standing_instruction", title: "Write a standing instruction", kind: "big", description: "Has the climbOS assistant do something by itself every day, week or month, and email the person the result. Example: 'Look at the newest test of example.com and suggest the next fix'. Write the instruction so that it makes sense without this conversation.",
    input: { instruction: z.string().min(1).max(2000), every: z.enum(["day", "week", "month"]), first_at: firstAt, spend_limit_usd: z.number().min(0.1).max(100).describe("The most one go may use. 1 is plenty for reading and advice. Tests need more") },
    ask: async (w, a) => ({ title: "Do this by itself from now on?", lines: [`“${a.instruction}”`, `${WHEN[a.every]}, first on ${moment(start(a.first_at), w.zone)}. You get the result by email.`, "It never emails anyone outside your team, and never shares, deletes or changes the team without you."], cost: `Up to ${usd(a.spend_limit_usd)} of credit each time`, button: "Start doing this" }),
    run: async (w, a) => ({ id: await cloud("standing.create", { ...at(w), text: a.instruction, every: a.every, firstAt: start(a.first_at), limit: Math.round(a.spend_limit_usd * MICRO) }) }),
  }),
  tool({
    name: "change_standing_instruction", title: "Switch a standing instruction on or off", kind: "big", description: "Switches a standing instruction on or off.", input: { id: z.string().max(64), on: z.boolean() },
    ask: async (w, a) => { const o = named(await cloud("standing.list", at(w)), a.id, "instruction"); return { title: `Switch this ${a.on ? "on" : "off"}?`, lines: [`“${o.text}”`, a.on ? `${WHEN[o.every]}.` : "It does nothing until it is on again."], cost: a.on ? `Up to ${usd(o.limit / MICRO)} of credit each time` : undefined, button: a.on ? "Switch on" : "Switch off" }; },
    run: async (w, a) => { await cloud("standing.change", { ...at(w), id: a.id, on: a.on }); },
  }),
  tool({
    name: "delete_standing_instruction", title: "Delete a standing instruction", kind: "big", destroys: true, description: "Deletes a standing instruction and its earlier answers.", input: { id: z.string().max(64) },
    ask: async (w, a) => ({ title: "Delete this standing instruction?", lines: [`“${named(await cloud("standing.list", at(w)), a.id, "instruction").text}”`, "Its earlier answers go too."], button: "Delete", danger: true }), run: async (w, a) => { await cloud("standing.remove", { ...at(w), id: a.id }); },
  }),

  // Email addresses
  tool({
    name: "check_email", title: "Check an email address", kind: "big", outside: true, description: "Asks the address's mail server whether the mailbox exists. Uses $0.006 of the team's credit, or nothing when there is no clear answer. No email is sent.", input: { email: z.string().min(3).max(320) }, price: async () => EMAIL / MICRO,
    ask: async (_, a) => ({ title: `Check ${a.email}?`, lines: ["climbOS asks its mail server whether the mailbox exists. No email is sent."], cost: "Less than a cent of credit", button: "Check" }), run: (w, a) => api.checkEmail(w, a.email),
  }),
  tool({
    name: "check_email_list", title: "Check a list of email addresses", kind: "big", outside: true, description: "Checks up to 10,000 addresses in the background. Uses $6 of the team's credit for 1,000 answers, so tell the person the price first. Check back with get_email_list.", input: { name: z.string().max(120), emails: z.array(z.string().max(320)).min(1).max(10_000) }, price: async (_, a) => (a.emails.length * EMAIL) / MICRO,
    ask: async (_, a) => ({ title: `Check ${a.emails.length.toLocaleString("en")} ${a.emails.length === 1 ? "address" : "addresses"}?`, lines: [`The list is called “${a.name}”. No email is sent.`, "Checks without an answer are free."], cost: `Up to ${usd((a.emails.length * EMAIL) / MICRO)} of credit`, button: "Check addresses" }),
    run: async (w, a) => { const l = await api.checkEmails(w, a.name, a.emails); return { ...l, link: `${site()}/app/email/lists/${l.id}` }; },
  }),
  tool({
    name: "get_email_list", title: "Read an email list", kind: "read", description: "How far a list is, how many addresses had each result, and up to 100 of them at a time.",
    input: { id: z.string().uuid().describe("The list's id"), result: z.enum(["deliverable", "risky", "undeliverable", "unknown"]).optional().describe("Only addresses with this result"), cursor: z.string().max(2000).optional().describe("next_cursor of the answer before") },
    run: async (w, a) => ({ ...(await api.emailList(w, a.id)), ...(await api.emailResults(w, a.id, { result: a.result, cursor: a.cursor })) }),
  }),
  tool({ name: "list_email_lists", title: "List email lists", kind: "read", description: "The team's newest email lists.", input: {}, run: (w) => api.emailLists(w, 50) }),
  tool({
    name: "delete_email_list", title: "Delete an email list", kind: "big", destroys: true, description: "Deletes an email list with its addresses and results.", input: { id: z.string().uuid() },
    ask: async (w, a) => { const l = await api.emailList(w, a.id); return { title: `Delete the list “${l.name || "One address"}”?`, lines: [`Its ${l.total.toLocaleString("en")} addresses and their results are erased. You can’t undo this.`], button: "Delete list", danger: true }; }, run: async (w, a) => { await api.removeEmails(w, a.id); },
  }),

  // The team
  tool({ name: "get_credit", title: "Check the credit", kind: "read", description: "How much credit the team has left, in US dollars.", input: {}, run: (w) => api.balance(w) }),
  tool({ name: "get_team", title: "Read the team", kind: "read", description: "The team's name, its people and their roles, open invitations, and the usual settings of a test.", input: {}, run: async (w) => { const t = await cloud("teams.get", at(w)); return { name: t.name, your_role: t.role, people: t.people.map((p) => ({ name: p.name, email: p.email, role: p.role, you: p.you })), invitations: t.invites.map((i) => ({ email: i.email, role: i.role })), usual_visitors: t.defaults.visitorCount, usual_spend_limit_usd: t.defaults.spendLimit / MICRO }; } }),
  tool({
    name: "invite_person", title: "Invite someone to the team", kind: "big", outside: true, description: "Emails someone an invitation to the team. Only the owner and admins can.", input: { email: z.string().min(3).max(320), role: z.enum(["member", "admin"]) },
    ask: async (_, a) => ({ title: `Invite ${a.email}?`, lines: [`They get an email and join as ${a.role === "admin" ? "an admin, who can change the team and invite others" : "a member"}. They can use the team’s credit.`], to: a.email, button: "Send invitation" }), run: async (w, a) => { await cloud("teams.invite", { ...at(w), email: a.email, role: a.role }); },
  }),
  tool({ name: "rename_team", title: "Rename the team", kind: "big", description: "Only the owner and admins can.", input: { name: z.string().min(1).max(60) }, ask: async (_, a) => ({ title: `Rename the team to “${a.name}”?`, lines: ["Everyone in the team sees the new name."], button: "Rename" }), run: async (w, a) => { await cloud("teams.rename", { ...at(w), name: a.name }); } }),

  ...crmTools, ...formsTools, ...campaignsTools, ...automationsTools, ...trafficTools, ...partnersTools, ...homeTools,
];
