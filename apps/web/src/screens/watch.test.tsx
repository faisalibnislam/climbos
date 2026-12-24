// Watching a competitor: a limit has to be typed, and a watch's page keeps each month's note and tests together.
import { costsOf } from "@/lib/costs";
import { beforeEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ role: "member", data: {} as Record<string, unknown>, sent: [] as [string, Record<string, unknown>][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/schedules" }));
vi.mock("@/lib/call", async (original) => ({ ...(await original<object>()), useData: (fn: string) => ({ data: at.data[fn], error: undefined }), useAct: () => ({ busy: false, error: null, act: async () => true }) }));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: at.role, me: { staff: false } }) }));
// A sheet is drawn outside the page, so here it is drawn in place.
vi.mock("@/ui/kit", async (original) => ({ ...(await original<object>()), Sheet: ({ title, footer, children }: Record<string, React.ReactNode>) => <form><h2>{title}</h2>{children}{footer}</form> }));
vi.mock("../server/cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: async (fn: string, args: Record<string, unknown>) => { at.sent.push([fn, args]); return at.data[fn]; }, site: "", env: () => "" }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
const { byMonth, limitOf, WatchPage, WatchSheet, watchWhy } = await import("./watch"), { Schedules } = await import("./schedules"), { Project, Projects } = await import("./projects"), { KeptSearch } = await import("./search-saved"), { PickRow } = await import("./search");

const HAIKU = "claude-haiku-5-5", DAY = 86_400_000, NOW = Date.UTC(2027, 1, 12, 9);
const TEAM = { costs: costsOf({ visitors: HAIKU, report: HAIKU, prepare: HAIKU, situations: HAIKU, check: HAIKU }), use: { visitors: HAIKU, report: HAIKU, prepare: HAIKU, situations: HAIKU, check: HAIKU }, pays: "credit", defaults: { visitorCount: 10, spendLimit: 20_000_000, parallel: 2 }, models: false, role: "member" };
const WATCH = { id: "w1", name: "Rival", host: "rival.example", url: "https://rival.example/", on: true, nextAt: NOW + 28 * DAY, limit: 3_000_000, visitors: 5, note: "Simulated visitors graded it B (84), was C (72) last month.", noteAt: NOW, refused: false, problem: null, by: "Ann", grades: [{ uuid: "a", score: 72, date: 1 }, { uuid: "b", score: 84, date: NOW }] };
const one = { uuid: "b", host: "rival.example", date: NOW, status: "finished", subject: null, title: null, score: 84, headline: "Clear.", visitors: 5, done: 5, scheduled: true, note: WATCH.note };
const TESTS = [{ ...one, uuid: "n", date: NOW + 2 * DAY, subject: "newsletter", title: "Spring sale", score: 61, scheduled: false, note: null }, one, { ...one, uuid: "a", date: NOW - 31 * DAY, score: 72, note: "First test, with simulated visitors." }];
const said = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const TYPED = { name: "Rival", address: "rival.com", limit: "300" };
const starts = (typed: object) => !/ disabled=""/.test(renderToStaticMarkup(<WatchSheet onClose={() => {}} start={typed} />).match(/<button[^>]*type="submit"[^>]*>/)![0]);
beforeEach(() => { at.role = "member"; at.sent = []; at.data = { "teams.get": TEAM, "runs.sets": [], "schedules.list": [], "watches.list": [WATCH], "watches.tests": TESTS, "watches.create": "w1" }; });

test("Start waits for a limit someone typed, and none is filled in", () => {
  expect(renderToStaticMarkup(<WatchSheet onClose={() => {}} />).match(/<input[^>]*aria-label="Limit for each month[^>]*>/)![0]).toContain('value=""');
  expect(starts({})).toBe(false);
  expect(starts({ ...TYPED, limit: "" })).toBe(false);
  expect(starts(TYPED)).toBe(true);
  expect(watchWhy({ ...TYPED, limit: "" })).toBe("Set a limit for each month’s test.");
  expect(["300", "1,500", " 50000 ", "350 credits", "", "0", "99", "50001", "3e2", "abc", "-400", "$300", "1.5"].map(limitOf)).toEqual([3, 15, 500, 3.5, null, null, null, null, null, null, null, null, null]);
  expect(said(<WatchSheet onClose={() => {}} />)).toMatch(/Estimate for each test: about [\d,]+ credits/);
});
test("a watch's page lists each month's note and its tests, one added by hand too", () => {
  const out = said(<WatchPage id="w1" />), feb = out.indexOf("February 2027"), jan = out.indexOf("January 2027");
  expect(byMonth(TESTS as never).map((m) => m.tests.length)).toEqual([2, 1]);
  expect(feb).toBeGreaterThan(0);
  expect(jan).toBeGreaterThan(feb);
  expect(out.slice(feb, jan)).toContain("was C (72) last month.");
  expect(out.slice(feb, jan)).toMatch(/Spring sale .* Added by hand/);
  expect(out.slice(jan)).toContain("First test, with simulated visitors.");
  expect(out).toContain("They don’t predict sales.");
  const html = renderToStaticMarkup(<WatchPage id="w1" />);
  expect(html).toContain('href="/app/new?type=newsletter&amp;site=https%3A%2F%2Frival.example&amp;watch=w1"');
  expect(html).toContain('href="/app/new?type=socialAd&amp;');
});
test("a site that refused says so, and can't be turned on again", () => {
  expect(renderToStaticMarkup(<WatchPage id="w1" />)).toContain('role="switch"');
  at.data["watches.list"] = [{ ...WATCH, on: false, refused: true }];
  const out = renderToStaticMarkup(<WatchPage id="w1" />);
  expect(out).toContain("This site refuses automated visits, so climbOS stopped watching it.");
  expect(out).not.toContain('role="switch"');
});
test("a viewer reads, and starts nothing", () => {
  at.role = "viewer";
  for (const out of [said(<WatchPage id="w1" />), said(<Schedules />)]) expect(out).not.toMatch(/Add their|Watch a competitor|Delete/);
});
test("Schedules shows each watch with its site, next test, limit and last note", () => {
  const out = said(<Schedules />);
  for (const part of ["Competitors", "Rival", "rival.example", "Next test", "up to 300 credits a month", WATCH.note, "at most 300 credits a month"]) expect(out).toContain(part);
  at.data["watches.list"] = [];
  expect(said(<Schedules />)).toMatch(/No schedules yet .*watch a competitor/);
});
test("the server fills in no limit, and sends a polite, signed-out visitor", async () => {
  const { custom } = await import("../server/actions"), ask = { token: "t" } as never, typed = { team: "t1", name: "Rival", url: "https://rival.example", visitors: 5, firstAt: 1 };
  for (const limit of [undefined, null, 0, NaN, "3"]) await expect(custom["watches.create"](ask, { ...typed, limit } as never)).rejects.toThrow("Set a limit for each month’s test.");
  expect(at.sent).toEqual([]);
  await custom["watches.create"](ask, { ...typed, limit: 3 } as never);
  const args = at.sent.find(([fn]) => fn === "watches.create")![1];
  expect(args).toMatchObject({ limit: 3_000_000, every: "month", kind: "full", host: "rival.example", visitors: 5 });
  expect(JSON.parse(args.setup as string)).toMatchObject({ polite: true, signedIn: false, mode: "motivation", spendLimit: 3 });
});
test("Projects marks a site that is only watched, with a tag and not a pill", () => {
  const site = { host: "rival.example", competitor: true, pinned: false, order: null, folder: null, archived: false, latest: TESTS[1], grade: 84, gradeAt: NOW, trend: [72, 84], move: null, report: null, combined: false, running: false, tests: 2, problems: 0, nextAt: null, more: false };
  const tests = { host: "rival.example", competitor: true, pinned: false, folder: null, archived: false, tests: [], audiences: [], move: null, more: false };
  const marks = (competitor: boolean) => [<Projects key="a" />, <Project key="b" host="rival.example" />].map((el) => {
    at.data = { ...at.data, "projects.list": [{ ...site, competitor }], "projects.tests": { ...tests, competitor, tests: TESTS }, "folders.list": [] };
    return renderToStaticMarkup(el).match(/<span[^>]*>Competitor<\/span>/g) ?? [];
  });
  expect(marks(true).map((m) => m.length)).toEqual([1, 1]);
  expect(marks(true).flat().join()).not.toContain("rounded-full");
  expect(marks(false)).toEqual([[], []]);
});
test("Search marks what comes from a competitor's site", () => {
  const item = { id: "f1", type: "findings", title: "Hidden prices", detail: "", host: "rival.example", date: NOW, score: null, href: "/app/tests/b", hits: 1, reason: "Prices" };
  for (const [competitor, many] of [[true, 1], [false, 0]] as const) {
    at.data = { ...at.data, "savedSearches.results": { id: "s", query: "prices", plan: {}, email: false, news: 0, lastAt: null, createdAt: NOW, items: [{ ...item, competitor }], scanned: { reports: 1, visits: 0, more: false } } };
    for (const el of [<KeptSearch key="a" id="s" />, <PickRow key="b" p={{ ...item, competitor } as never} />]) expect(renderToStaticMarkup(el).match(/<span[^>]*>Competitor<\/span>/g) ?? []).toHaveLength(many);
  }
});
