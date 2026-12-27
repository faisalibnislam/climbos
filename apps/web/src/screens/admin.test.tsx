// Admin: the first page, the lists and one team's page. What the owner sees, and what other staff don't.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ owner: true, answers: {} as Record<string, unknown>, asked: [] as [string, unknown][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/admin" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), refresh: () => {}, useData: (fn: string, args: unknown) => { if (args) at.asked.push([fn, args]); return { data: args ? at.answers[fn] : undefined, error: undefined }; } }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: true, platformOwner: at.owner, teams: [] } }) }));
const { Admin, Listening } = await import("./admin"), { AdminOverview } = await import("./admin-overview"), { Lists, TeamPage } = await import("./admin-teams"), { DOLLAR } = await import("@/lib/format");
const draw = (el: React.ReactNode) => renderToStaticMarkup(el), said = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "’").replace(/\s+/g, " "), none = () => {};
const team = (more: object = {}) => ({ id: "t9", name: "Bakers", owner: "ann@example.com", balance: 330_0000, customKeyAllowed: false, fixesAllowed: false, house: false, hasKey: false, createdAt: 1, mac: false, ...more });
const person = (more: object = {}) => ({ id: "u9", email: "ann@example.com", name: "Ann", picture: null, staff: false, suspended: false, customKeyAllowed: false, fixesAllowed: false, house: false, createdAt: 1, ...more });
const counts = { people: 12, teams: 9, tests: 40, sold: 3300 * 10_000, used: 1200 * 10_000 }, cash = { paid: 3000, refunded: 1000, fees: 200, cost: 2 * DOLLAR, server: DOLLAR / 2, free: 0, profit: 15.5 * DOLLAR };
const page = (more: object = {}) => ({ ...team(), held: 0, month: { used: 25 * 10_000, cost: DOLLAR / 10 }, topUp: null, people: [person({ role: "owner" })], morePeople: false, orders: [], entries: [], tests: [], ...more });
beforeEach(() => { at.owner = true; at.asked = []; at.answers = { "admin.needs": [], "admin.totals": { days: 30, now: counts, before: counts, money: { now: cash, before: cash } }, "admin.overview": { running: 2, queued: 1, more: false, money: null }, "admin.page": { rows: [team()], next: "c2" }, "admin.team": page() }; });

describe("the overview", () => {
  test("says when nothing waits, and what came in and what is left", () => {
    const out = said(draw(<AdminOverview onTeam={none} />));
    for (const x of ["Nothing needs you now", "New people 12", "Credits sold 3,300", "Paid by customers $30.00", "Given back $10.00", "Polar’s fees $2.00", "Left over $15.50"]) expect(out).toContain(x);
  });
  test("other staff see how many and no money", () => {
    at.answers["admin.totals"] = { days: 30, now: counts, before: counts, money: null };
    const out = said(draw(<AdminOverview onTeam={none} />)); expect(out).toContain("New teams 9"); expect(out).not.toMatch(/\$|Left over|Claude/);
  });
  test("what waits names the team, says why and can be done", () => {
    at.answers["admin.needs"] = [{ id: "a1", kind: "payment", text: "Automatic top-up failed: Your card was declined.", at: 1, team: { id: "t9", name: "Bakers" } }, { id: "a2", kind: "order", text: "Polar order x is paid.", at: 1, team: null }];
    const out = said(draw(<AdminOverview onTeam={none} />)); for (const x of ["Card refused Bakers", "Your card was declined.", "Payment without credits"]) expect(out).toContain(x);
    expect(out.match(/Open team/g)).toHaveLength(1); expect(out.match(/ Done /g)).toHaveLength(3); // two buttons, and the line that says what they do
  });
  test("is where Admin opens, and nothing is searched for before someone types", () => {
    expect(said(draw(<Admin />))).toContain("What needs you, and how climbOS is doing"); expect(at.asked.map(([f]) => f)).not.toContain("admin.search");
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
