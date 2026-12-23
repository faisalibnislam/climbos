// The opening of one website's page, and the order of the lists beside it.
import { afterEach, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({}), usePathname: () => "/" }));
const narrow = { on: false };
vi.mock("@/lib/phone", () => ({ usePhone: () => narrow.on }));
const { WebsiteHill } = await import("./website-hill"), { hitBy } = await import("./problems"), { inOrder } = await import("./schedules");
afterEach(() => { narrow.on = false; });

const tests = (...scores: number[]) => scores.map((score, n) => ({ uuid: `t${n}`, date: Date.UTC(2026, 11, 20 - n), score, pair: n === 1 ? "p1" : null }));
const draw = (scores: number[], running = false) => renderToStaticMarkup(<WebsiteHill host="a.example" graded={tests(...scores)} running={running ? { uuid: "now", date: 0, score: null, pair: null } : undefined} actions={<button>New test</button>} />).replace(/<!-- -->|<wbr\/>/g, "");
const links = (out: string) => [...out.matchAll(/<a [^>]*aria-label="(Grade [^"]+)"[^>]*>/g)].map((m) => m[1]);

test("each grade is a link to its test, oldest first, and the last one says it is the latest", () => {
  const out = draw([92, 84, 66]);
  expect(out).toContain("a.example is up 26 points in 3 tests");
  expect(links(out)).toHaveLength(3);
  expect(links(out)[0]).toMatch(/^Grade \w, 66 of 100, /);
  expect(links(out)[2]).toMatch(/, 92 of 100, .*, the latest test$/);
  for (const to of ["/app/tests/t0", "/app/compare/p1", "/app/tests/t2"]) expect(out).toContain(`href="${to}"`);
});
test("shows eight at most, and five on a phone, and says of how many it speaks", () => {
  const ten = [90, 88, 86, 84, 82, 80, 78, 76, 74, 72];
  expect(links(draw(ten))).toHaveLength(8); expect(draw(ten)).toContain("up 14 points in its last 8 tests");
  narrow.on = true;
  expect(links(draw(ten))).toHaveLength(5); expect(draw(ten)).toContain("up 8 points in its last 5 tests");
});
test("one grade, or none, draws no hill and still offers the next step", () => {
  for (const [scores, says] of [[[81], "a.example has its first grade"], [[], "No grade yet"]] as [number[], string][]) {
    const out = draw(scores);
    expect(out).toContain(says); expect(out).toContain("New test"); expect(out).not.toContain("hill-stand"); expect(links(out)).toHaveLength(0);
  }
});
test("a running test is one press away", () => { for (const s of [[], [70, 60]]) expect(draw(s, true)).toMatch(/A test is running now\. <a [^>]*href="\/app\/tests\/now"/); });

test("how many people hit a problem comes from the report, or isn’t said", () => {
  const body = (visitors: string[] | undefined, people = 6) => JSON.stringify({ setup: { personas: Array(people).fill({}) }, analysis: { findings: [{ id: "f1", visitors }] } });
  expect(hitBy(body(["a", "b"]), "f1")).toEqual({ hit: 2, of: 6 });
  for (const [b, f] of [[body([]), "f1"], [body(undefined), "f1"], [body(["a"]), "other"], [body(["a", "b"], 0), "f1"], ["{}", "f1"], ["not json", "f1"]] as const) expect(hitBy(b, f)).toBeNull();
});
test("a schedule that needs someone comes first, then the next to run, then those that are off", () => {
  const s = (host: string, part: object = {}) => ({ host, problem: null as string | null, on: true, every: "week" as const, nextAt: 5, ...part });
  expect(inOrder([s("off", { on: false }), s("later", { nextAt: 9 }), s("update", { every: "update" }), s("soon", { nextAt: 1 }), s("stuck", { problem: "No credit", on: false })]).map((x) => x.host)).toEqual(["stuck", "soon", "later", "update", "off"]);
});
