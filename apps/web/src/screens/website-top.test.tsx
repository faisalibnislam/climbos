// The opening of one website's page, and the order of the lists beside it.
import { expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));
const { WebsiteTop } = await import("./website-top"), { hitBy } = await import("./problems"), { inOrder } = await import("./schedules");

const tests = (...scores: number[]) => scores.map((score, n) => ({ uuid: `t${n}`, date: Date.UTC(2026, 11, 20 - n), score, pair: n === 1 ? "p1" : null }));
const move = ([now, was]: number[]) => (now === undefined || was === undefined ? null : { by: Math.round(now) - Math.round(was), before: was, after: now, uuid: "t0", date: 0, since: Date.UTC(2026, 11, 19), group: null });
const draw = (scores: number[], running?: string) => renderToStaticMarkup(<WebsiteTop host="a.example" graded={tests(...scores)} move={move(scores)} report={null} running={running ? { uuid: "now", date: 0, score: null, pair: null, status: running } : undefined} actions={<button>New test</button>} />).replace(/<!-- -->|<wbr\/>/g, "");

test("the latest grade leads to its report, and says how it moved since the test before", () => {
  const out = draw([74, 84, 66]);
  // What a screen reader says holds every word that is shown, so someone can also ask for the link by saying them.
  expect(out.match(/<a[^>]*href="\/app\/tests\/t0".*?<\/a>/)![0].replace(/<span aria-hidden.*?<\/span><\/span>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).toBe("Grade C, 74 of 100 Tested Dec 20, 2026 Read the latest report");
  expect(out).toContain("Down 10 points"); expect(out).toContain("Grades: 66, 84, 74"); expect(out).toContain("Last 3 grades");
  expect(draw([84, 74])).toContain("Up 10 points"); expect(draw([84.2, 80])).toContain("About the same");
});
test("one grade, or none, says so and still offers the next step", () => {
  expect(draw([81])).toContain("Nothing to compare yet"); expect(draw([])).toContain("No grade yet");
  for (const s of [[81], []]) { expect(draw(s)).toContain("New test"); expect(draw(s)).not.toContain("<svg width"); }
});
test("a running test is one press away", () => { for (const s of [[], [70, 60]]) { expect(draw(s, "running")).toMatch(/A test is running now\. <a [^>]*href="\/app\/tests\/now"/); expect(draw(s, "queued")).toContain("A test is waiting to start."); } });

test("how many people hit a problem comes from the report, or isn’t said", () => {
  const body = (visitors: string[] | undefined, people = 6) => JSON.stringify({ setup: { personas: Array(people).fill({}) }, analysis: { findings: [{ id: "f1", visitors }] } });
  expect(hitBy(body(["a", "b"]), "f1")).toEqual({ hit: 2, of: 6 });
  for (const [b, f] of [[body([]), "f1"], [body(undefined), "f1"], [body(["a"]), "other"], [body(["a", "b"], 0), "f1"], ["{}", "f1"], ["not json", "f1"]] as const) expect(hitBy(b, f)).toBeNull();
});
test("a schedule that needs someone comes first, then the next to run, then those that are off", () => {
  const s = (host: string, part: object = {}) => ({ host, problem: null as string | null, on: true, every: "week" as const, nextAt: 5, ...part });
  expect(inOrder([s("off", { on: false }), s("later", { nextAt: 9 }), s("update", { every: "update" }), s("soon", { nextAt: 1 }), s("stuck", { problem: "No credit", on: false })]).map((x) => x.host)).toEqual(["stuck", "soon", "later", "update", "off"]);
});
