// The Audit requests page, a connection's settings and the owner's switch: what each person sees and can press.
import { DESK } from "@climbos/engine/desk-parts";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ role: "owner", q: "", owner: true, answers: {} as Record<string, unknown>, asked: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/requests" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, useData: (fn: string, args: unknown) => { if (args) at.asked.push(fn); return { data: args ? at.answers[fn] : undefined, error: undefined }; } }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { staff: at.owner, platformOwner: at.owner, teams: [] } }) }));
const { AuditRequests, forgetText } = await import("./audit-requests"), { IntakeRules } = await import("./intake-rules"), { Doors } = await import("./admin-doors"), { DOLLAR } = await import("@/lib/format");
const draw = (el: React.ReactNode) => renderToStaticMarkup(el), said = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "’").replace(/\s+/g, " ");
const ask = (more: object) => ({ id: "a1", connection: "airly.io", state: "ready", type: "website", about: "shop.com", email: "sam@shop.com", name: "Sam", company: null, phone: null, problem: null, cost: DOLLAR, createdAt: 1, forgotten: false, again: false, run: "r1", headline: "People can’t find the price", grade: "D", score: 62, checks: { score: 50, found: 3 }, language: null, files: 0, ...more });
const RULES = { run: "checksFirst", types: [], start: "confirm", report: "all", mails: "own", ask: { name: "optional", company: "no", phone: "no" }, tell: ["ann@airly.io"], channels: false, monthLimit: 50 * DOLLAR, perPerson: 1, perSite: 1 };
const intake = (more: object = {}, rules: object = {}) => ({ id: "i1", name: "airly.io", createdAt: 1, rules: { ...RULES, ...rules }, unconfirmed: [], tail: "ab12", usedAt: null, app: null, hook: null, hears: { confirm: true, ready: true }, spent: 3 * DOLLAR, count: 4, ...more });
const SHUT = { api: false, mcp: false, critics: false, council: false, voice: false, copy: false, search: false };
beforeEach(() => { Object.assign(at, { role: "owner", q: "", owner: true, asked: [], answers: { "intake.asks": { asks: [], connections: 1 }, "intake.list": { intakes: [intake()], hears: { confirm: true, ready: true } }, "teams.get": { doors: { api: true, mcp: false } }, "doors.list": { all: SHUT, teams: [{ id: "t1", name: "Airly", owner: "ann@airly.io", api: true, mcp: false, critics: true, council: false, voice: true, copy: false, search: false, keys: 2, apps: 0, usedAt: null }] } } }); });
const page = (...asks: object[]) => { at.answers["intake.asks"] = { asks, connections: 1 }; return draw(<AuditRequests />); };

describe("the list", () => {
  test("a finished one has its grade, who asked and its report", () => {
    const out = page(ask({}));
    for (const x of ["shop.com", "Sam", "sam@shop.com", "airly.io", "Ready", "People can’t find the price", "Read the report"]) expect(said(out)).toContain(x);
    expect(out).toContain('href="/app/tests/r1"');
    expect(said(out)).not.toContain("Start audit");
  });
  test("one with a file and a language says so, and any other doesn't", () => {
    expect(said(page(ask({ language: "de", files: 1 })))).toContain("airly.io · 1 file · Report in German");
    expect(said(page(ask({})))).not.toMatch(/ file |Report in/);
  });
  test("one that waits can be started, and says why it waits", () => {
    const out = said(page(ask({ state: "waiting_for_approval", run: null, headline: null, grade: null, checks: null, problem: "This month’s limit is reached." })));
    for (const x of ["Waits for you", "Start audit", "This month’s limit is reached."]) expect(out).toContain(x);
  });
  test("one that didn't work can be started again", () => { expect(said(page(ask({ state: "failed", again: true, run: null, problem: "The website didn’t open." })))).toMatch(/Didn’t work.*The website didn’t open\..*Start again/); });
  test("a viewer reads and changes nothing, and a member doesn't see the connections", () => {
    at.role = "viewer";
    expect(said(page(ask({ state: "waiting_for_approval", run: null })))).not.toContain("Start audit");
    at.role = "member"; at.q = "tab=connections";
    expect(said(page(ask({})))).not.toContain("Connections");
    expect(at.asked).not.toContain("intake.list");
  });
  test("someone who was forgotten isn't named", () => { expect(said(page(ask({ email: null, name: null, forgotten: true })))).toContain("Who asked was forgotten"); });
  test("before somebody is forgotten, it says what goes and when", () => {
    const text = (more: object) => forgetText(ask(more) as never), END = "It can’t be undone.";
    expect(text({})).toBe(`Their name and address are deleted now, and their link to the report stops working. You keep the report. ${END}`);
    expect(text({ files: 1 })).toContain("stops working. The file they sent is deleted too. You keep the report.");
    expect(text({ files: 3, state: "testing" })).toContain("The files they sent are deleted as soon as the test has ended.");
    expect(text({ files: 1, state: "waiting_for_approval", run: null })).toContain("The file they sent is deleted too. The audit is turned down.");
  });
  test("a team without a connection is told what this is, and how to begin", () => {
    at.answers["intake.asks"] = { asks: [], connections: 0 };
    expect(draw(<AuditRequests />)).toContain('href="/app/requests?tab=connections"');
  });
});
describe("a connection", () => {
  test("shows what it used this month, never its key", () => {
    at.q = "tab=connections";
    const out = said(draw(<AuditRequests />));
    for (const x of ["airly.io", "cos_live_…ab12", "300 of 5,000 credits this month", "4 requests", "Connect a website"]) expect(out).toContain(x);
  });
  test("is said to be shut while the team isn't let in", () => {
    at.q = "tab=connections"; at.answers["teams.get"] = { doors: { api: false, mcp: false } };
    const out = said(draw(<AuditRequests />));
    expect(out).toContain("aren’t open for this team");
    expect(out).not.toContain("Connect a website");
  });
  const rules = (r: object = {}, hears = { confirm: true, ready: true }, more: object = {}) => draw(<IntakeRules intake={intake(more, r) as never} hears={hears} />);
  test("every choice is there, in words, with nothing of the browser's own", () => {
    const out = rules();
    for (const x of ["What runs", "When it starts", "What they get", "Who writes to them", "Ask for their name", "Ask for their company", "Ask for their phone number", "Most it may cost in a month", "For one person", "For one website", "Who takes part", "Tell these addresses", "Tell Slack and Teams", "What can be audited"]) expect(said(out)).toContain(x);
    expect(out).not.toMatch(/<select\b|\stitle="/);
    expect(said(out)).not.toContain("How many visitors");
    expect(said(rules({ run: "full" }))).toContain("How many visitors");
    expect(rules({ types: ["website"] }).match(/role="checkbox" aria-checked="true"/g)).toHaveLength(1);
  });
  test("says when nobody would be told, and when climbOS writes instead", () => {
    expect(said(rules({}, { confirm: false, ready: false }))).toContain("nobody would be told");
    expect(said(rules({}, { confirm: false, ready: true }))).toContain("climbOS sends the email that confirms an address");
    expect(said(rules({ mails: "climbos" }, { confirm: false, ready: false }))).not.toContain("nobody would be told");
    expect(said(rules({}, undefined, { unconfirmed: ["hello@airly.io"] }))).toContain("Waiting for a yes from hello@airly.io.");
  });
});
describe("a connection made by an app with Allow", () => {
  const app = (connected: boolean, more: object = {}) => intake({ name: "Airly", tail: null, app: { name: "Airly", connected, family: connected ? "f1" : null }, hook: connected ? "https://airly.io/hook" : null, hears: { confirm: connected, ready: connected }, ...more });
  const shows = (x: object) => { at.q = "tab=connections"; at.answers["intake.list"] = { intakes: [x], hears: { confirm: false, ready: false } }; return said(draw(<AuditRequests />)); };
  test("says so and shows no key", () => {
    const out = shows(app(true));
    for (const x of ["Connected by Airly with Allow", "300 of 5,000 credits this month", "Settings"]) expect(out).toContain(x);
    expect(out).not.toMatch(/cos_live_|Disconnected/);
  });
  test("says when its app is disconnected, and that it goes on with the same settings", () => {
    const out = shows(app(false));
    for (const x of ["Disconnected", "can’t hand in requests", "Connect it again from Airly", "Settings"]) expect(out).toContain(x);
  });
  test("its settings say who writes: the app while it listens, else climbOS", () => {
    const rules = (x: object, hears: { confirm: boolean; ready: boolean }) => said(draw(<IntakeRules intake={x as never} hears={hears} />));
    expect(rules(app(true), { confirm: true, ready: true })).toContain("climbOS tells Airly at airly.io");
    const off = rules(app(false), { confirm: false, ready: false });
    expect(off).toContain("Airly isn’t listening, so climbOS writes to people in your name.");
    expect(off).not.toMatch(/nobody would be told|Add a webhook/);
    expect(off).toContain("Most it may cost in a month");
  });
});
describe("the owner's switch", () => {
  const states = (out: string) => [...out.matchAll(/<[^>]*role="switch"[^>]*>/g)].map(([x]) => [/aria-label="([^"]*)"/.exec(x)![1], /aria-checked="true"/.test(x), /data-disabled|disabled=""/.test(x)]);
  test("shows the main switches and each team's own", () => { expect(states(draw(<Doors />))).toEqual([["API for every team", false, false], ["MCP server for every team", false, false], ["Marketing critics for every team", false, false], ["Design council for every team", false, false], ...DESK.map((d) => [`${d.title} for every team`, false, false]), ["API for Airly", true, false], ["MCP server for Airly", false, false], ["Marketing critics for Airly", true, false], ["Design council for Airly", false, false], ...DESK.map((d) => [`${d.title} for Airly`, d.id === "voice", false])]); });
  test("open to everyone, a team's own has nothing to add", () => {
    at.answers["doors.list"] = { ...(at.answers["doors.list"] as object), all: { ...SHUT, api: true } };
    expect(states(draw(<Doors />)).find(([name]) => name === "API for Airly")).toEqual(["API for Airly", true, true]);
  });
  test("other staff see it and can't change it", () => { at.owner = false; expect(states(draw(<Doors />)).every(([, , off]) => off)).toBe(true); });
});
