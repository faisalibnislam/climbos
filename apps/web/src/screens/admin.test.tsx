// Admin: the first page, the lists and one team's page. What the owner sees, and what other staff don't.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ owner: true, query: "", answers: {} as Record<string, unknown>, asked: [] as [string, unknown][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(at.query), usePathname: () => "/app/admin" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, useData: (fn: string, args: unknown) => { if (args) at.asked.push([fn, args]); return { data: args ? at.answers[fn] : undefined, error: undefined }; } }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: true, platformOwner: at.owner, teams: [] } }) }));
const { Admin, Listening } = await import("./admin"), { AdminOverview, healthLines } = await import("./admin-overview"), { Prices } = await import("./admin-prices"), { said: said2 } = await import("./admin-activity"), { Lists, TeamPage } = await import("./admin-teams"), { DOLLAR } = await import("@/lib/format");
const draw = (el: React.ReactNode) => renderToStaticMarkup(el), said = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "’").replace(/\s+/g, " "), none = () => {};
const team = (more: object = {}) => ({ id: "t9", name: "Bakers", owner: "ann@example.com", balance: 330_0000, customKeyAllowed: false, fixesAllowed: false, house: false, hasKey: false, createdAt: 1, mac: false, ...more });
const person = (more: object = {}) => ({ id: "u9", email: "ann@example.com", name: "Ann", picture: null, staff: false, suspended: false, customKeyAllowed: false, fixesAllowed: false, house: false, createdAt: 1, ...more });
const counts = { people: 12, teams: 9, tests: 40, sold: 3300 * 10_000, used: 1200 * 10_000 }, cash = { paid: 3000, refunded: 1000, fees: 200, cost: 2 * DOLLAR, server: DOLLAR / 2, free: 0, profit: 15.5 * DOLLAR };
const page = (more: object = {}) => ({ ...team(), held: 0, month: { used: 25 * 10_000, cost: DOLLAR / 10 }, topUp: null, people: [person({ role: "owner" })], morePeople: false, orders: [], entries: [], tests: [], ...more });
beforeEach(() => { at.owner = true; at.asked = []; at.query = ""; at.answers = { "admin.needs": [], "admin.totals": { days: 30, now: counts, before: counts, money: { now: cash, before: cash } }, "admin.overview": { running: 2, queued: 1, more: false, money: null }, "admin.page": { rows: [team()], next: "c2" }, "admin.team": page() }; });

const jobs = { visitors: { cost: 30 * DOLLAR, calls: 900 }, report: { cost: 10 * DOLLAR, calls: 12 }, listen: { cost: DOLLAR / 10, calls: 1 }, check: { cost: 0, calls: 0 } };
const health = { claude: { key: true, calls: 132 }, google: { key: false, restsUntil: null }, runner: null, mail: { set: true, waiting: 0, stuck: 0 }, payments: false, signUp: false, breaking: 0 };
describe("the overview", () => {
  const show = () => said(draw(<AdminOverview onTeam={none} go={none} />));
  beforeEach(() => { at.answers["admin.health"] = health; at.answers["admin.overview"] = { running: 2, queued: 1, more: false, money: { jobs, teams: [], free: 0, cost: 40.1 * DOLLAR, server: 0, tests: 40, charge: 0 } }; });
  test("says what came in, what it cost, what is left, and where the money goes, dearest first", () => {
    const out = show(); for (const x of ["Nothing needs you now", "Paid by customers $30.00", "AI $2.00 40 tests, $0.05 each", "Left over $15.50", "2 running, 1 waiting", "Play the visitors $30.00 75%", "Write the report $10.00 25%", "Listening, at Google $0.10"]) expect(out).toContain(x);
    expect(out.indexOf("Play the visitors")).toBeLessThan(out.indexOf("Write the report")); expect(out).not.toContain("Check the findings");
  });
  test("other staff see how many and no money, and nothing of it is asked for", () => {
    at.owner = false; at.answers["admin.totals"] = { days: 30, now: counts, before: counts, money: null };
    const out = show(); expect(out).toContain("New teams 9"); expect(out).not.toMatch(/\$|Left over|Where the money goes|limits/); expect(at.asked.map(([f]) => f)).not.toContain("models.account");
  });
  test("what waits names the team, says why and can be done, and requests stand with it", () => {
    at.answers["admin.needs"] = [{ id: "a1", kind: "payment", text: "Automatic top-up failed: Your card was declined.", at: 1, team: { id: "t9", name: "Bakers" } }, { id: "a2", kind: "order", text: "Polar order x is paid.", at: 1, team: null }]; at.answers["requests.list"] = [{}, {}];
    const out = show(); for (const x of ["Card refused Bakers", "Your card was declined.", "Payment without credits", "2 requests for an invitation"]) expect(out).toContain(x);
    expect(out.match(/Open team/g)).toHaveLength(1); expect(out.match(/ Done /g)).toHaveLength(2); expect(out).not.toContain("Nothing needs you now");
  });
  test("health says each part in words", () => {
    const now = 1e12, of = (h: object, running = 0) => Object.fromEntries(healthLines({ ...health, ...h } as never, running, now).map(([n, s, t]) => [n, `${s}: ${t}`]));
    expect(of({})).toEqual({ "Test server": "wait: Not heard of yet", Claude: "good: 132 answers since yesterday", Google: "off: No key, so videos and sound can’t be tested", Email: "good: Everything is sent", Payments: "off: Not set up", "Sign-up": "off: By invitation only" });
    expect(of({ runner: now - 1000 })["Test server"]).toBe("good: Ready, asleep while there is nothing to do"); expect(of({ runner: 1 }, 3)["Test server"]).toBe("good: 3 tests running"); expect(of({ runner: 1 })["Test server"]).toMatch(/^wait: Not heard of since/);
    expect(of({ claude: { key: false, calls: 0 } }).Claude).toMatch(/^bad/); expect(of({ mail: { set: true, waiting: 2, stuck: 1 } }).Email).toBe("wait: 1 email can’t be sent"); expect(of({ google: { key: true, restsUntil: now + 1 } }).Google).toMatch(/^wait: Not answering/);
  });
});
describe("the menu", () => {
  const menu = () => said(draw(<Admin />));
  test("opens with the overview, has its pages in groups, and nothing is searched for before someone types", () => {
    const out = menu(); expect(out).toContain("What needs you, what it costs and what is running"); expect(out).toMatch(/Overview .*Customers Teams People Invitations .*Money Revenue and cost Prices AI Models and jobs Keys and limits Critics System Tests 3 Connections Access Activity log/); expect(at.asked.map(([f]) => f)).not.toContain("admin.search");
  });
  test("an address opens its page, a team's too", () => {
    at.query = "page=teams"; expect(menu()).toContain("Every team, what it has left"); at.query = "page=teams&team=t9"; expect(menu()).toContain("ann@example.com, since"); at.query = "page=nonsense"; expect(menu()).toContain("What needs you, what it costs");
  });
  test("other staff have no pages about money or keys, and an address of one opens the first page", () => {
    at.owner = false; at.answers["admin.totals"] = { days: 30, now: counts, before: counts, money: null };
    for (const page of ["money", "prices", "models", "keys"]) { at.query = `page=${page}`; const out = menu(); expect(out).toContain("What needs you, what it costs"); expect(out).not.toMatch(/Prices|Revenue and cost|Keys and limits|Models and jobs/); }
    expect(at.asked.map(([f]) => f)).not.toContain("models.pricing");
  });
});
describe("prices", () => {
  const show = () => said(draw(<Prices />)), pack = (price: number, credits: number, today: number) => ({ price, credits, today, fee: price * 0.05 + 0.5, cost: credits / 200, left: price - price * 0.05 - 0.5 - credits / 200, abroad: price - price * 0.065 - 0.5 - credits / 200 });
  const pricing = (more: object = {}) => ({ profit: null, since: null, before: [], bills: [], tries: 20, least: 0, most: 400, credit: 0.005, servers: 0.4, abroad: 1.5, packs: [pack(10, 1500, 1000), pack(30, 4660, 3300), pack(50, 7830, 6000), pack(100, 15_750, 15_000)], ...more });
  test("take each package apart, offer 20% until something is chosen, and say what customers have today", () => {
    at.answers["models.pricing"] = pricing(); const out = show();
    for (const x of ["The packages still bring what they did before", "$10 $1.00 $7.50 $1.50 $1.35 1,000 1,500", "$30 $2.00 $23.30 $4.70 $4.25 3,300 4,660", "$100 $5.50 $78.75 $15.75 $14.25 15,000 15,750"]) expect(out).toContain(x);
  });
  test("with a profit in use there is nothing to save, and the ones before it are listed", () => {
    at.answers["models.pricing"] = pricing({ profit: 25, tries: 25, since: 1e12, before: [{ profit: 20, until: 1e12 }, { profit: null, until: 9e11 }], bills: [{ name: "Convex", cents: 2500 }] }); const html = draw(<Prices />), out = said(html);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save new prices…/); for (const x of ["In use since", "20% profit", "The packages of December 24, 2026", "$25.00 a month."]) expect(out).toContain(x);
  });
});
describe("the activity log", () => {
  test("says each line in words, and who did it", () => {
    expect(said2({ what: "climbOS staff (sue@x.test) set the monthly limit at Anthropic to $150", person: "sue@x.test" })).toEqual({ what: "Set the monthly limit at Anthropic to $150", who: "sue@x.test" });
    expect(said2({ what: "The platform owner (o@x.test) deleted the team", person: null })).toEqual({ what: "Deleted the team", who: "o@x.test" });
    expect(said2({ what: "sue@x.test suspended the account", person: "ann@x.test" })).toEqual({ what: "Suspended the account of ann@x.test", who: "sue@x.test" });
    expect(said2({ what: "connections.connect gmail", person: "ann@x.test" })).toEqual({ what: "Connected Gmail", who: "ann@x.test" }); expect(said2({ what: "Joined the team", person: "ann@x.test" })).toEqual({ what: "Joined the team", who: "ann@x.test" });
  });
});
describe("listening", () => {
  const account = (more: object = {}) => ({ key: { tail: "4567", addedAt: 1 }, model: "gemini-3.8-flash", links: true, monthLimit: 50 * DOLLAR, spent: 2 * DOLLAR, held: 0, models: [{ id: "gemini-3.8-flash", title: "Gemini 3.8 Flash", input: 0.75, output: 3.75 }, { id: "gemini-helium", title: "Gemini Helium", input: 1.5, output: 7.5 }], ...more });
  test("shows the end of the key, what was spent of the month's limit, the model with today's price and the switch for links", () => {
    at.answers["models.listenAccount"] = account(); const html = draw(<Listening />), out = said(html);
    for (const x of ["Listening", "Key ending in 4567", "$2.00 of $50.00", "Gemini 3.8 Flash", "$0.75", "$3.75", "YouTube links"]) expect(out).toContain(x);
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="YouTube links"|aria-label="YouTube links"[^>]*aria-checked="true"/);
  });
  test("without a key says what can't be tested and has a field that hides what is typed", () => {
    at.answers["models.listenAccount"] = account({ key: null }); const html = draw(<Listening />);
    expect(said(html)).toContain("Videos and recordings can’t be tested until Google’s key is added."); expect(html).toMatch(/type="password"/);
  });
});
describe("the lists", () => {
  test("start with the newest teams and offer more only while there are more", () => {
    const out = said(draw(<Lists text="" waiting={false} onOpen={none} />)); for (const x of ["Bakers", "330 credits", "Show 50 more"]) expect(out).toContain(x);
    at.answers["admin.page"] = { rows: [team({ house: true })], next: null }; const end = said(draw(<Lists text="" waiting={false} onOpen={none} />)); expect(end).toContain("climbOS pays"); expect(end).not.toContain("Show 50 more");
  });
  test("a search shows both, and says when there is none", () => {
    at.answers["admin.search"] = { users: [person({ suspended: true })], teams: [] };
    const out = said(draw(<Lists text="ann" waiting={false} onOpen={none} />)); for (const x of ["No team matches", "Ann", "Suspended"]) expect(out).toContain(x);
    expect(at.asked).toContainEqual(["admin.search", { text: "ann" }]);
  });
});
describe("one team", () => {
  const show = () => said(draw(<TeamPage id="t9" onBack={none} onCredits={none} onLocalMcp={none} />));
  test("has its credits, people, purchases and tests", () => {
    at.answers["admin.team"] = page({ orders: [{ id: "o", at: 1, price: 30, paid: 3000, refunded: 1000, credit: 3300 * 10_000, auto: true }], entries: [{ id: "e", at: 1, kind: "refund", amount: -1100 * 10_000, note: "Refund" }], tests: [{ id: "r", at: 1, about: "shop.com", type: "website", status: "failed", visitors: 10, used: 25 * 10_000 }] });
    const out = show(); for (const x of ["Bakers", "330 credits", "25 credits used this month, which cost $0.10", "$30 for 3,300 credits", "$10.00 given back", "−1,100 credits", "shop.com", "10 people", "Didn’t work", "Bought automatically"]) expect(out).toContain(x);
  });
  test("other staff don't see the cost, nor what only the owner changes", () => {
    at.owner = false; at.answers["admin.team"] = page({ month: { used: 0, cost: null } });
    const out = show(); expect(out).not.toContain("Anthropic"); expect(out).not.toContain(" More "); expect(out).toContain("Uses credits");
  });
});
