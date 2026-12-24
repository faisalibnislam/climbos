import { expect, test } from "vitest";
import { moveWords, needs } from "./needs";

const NOW = Date.UTC(2026, 11, 23, 12), HOUR = 3_600_000;
const site = (host: string, o: object = {}) => ({ host, archived: false, competitor: false, running: false, move: null as { by: number } | null, latest: { status: "finished", date: NOW - HOUR }, ...o });
const problem = (key: string, o: object = {}) => ({ key, host: "a.com", state: "open", severity: "medium", times: 1, last: 1, back: false, ...o });
const said = (l: ReturnType<typeof needs<ReturnType<typeof site>, ReturnType<typeof problem>>>) => l.map((n) => (n.kind === "problem" ? n.problem.key : `${n.kind} ${n.site.host}`));
const queued = (ago: number) => ({ running: true, latest: { status: "queued", date: NOW - ago } });

test("a stuck test comes first, then what runs, what is about to start, and what dropped, then the worst problems", () => {
  const sites = [site("a.com"), site("down.com", { move: { by: -6 } }), site("run.com", { running: true, latest: { status: "running", date: NOW } }), site("stuck.com", queued(30 * HOUR))];
  expect(said(needs(sites, [problem("mild"), problem("bad", { severity: "critical" })], NOW))).toEqual(["stuck stuck.com", "running run.com", "down down.com", "bad", "mild"]);
  expect(said(needs([site("soon.com", queued(60_000))], [], NOW))).toEqual(["waiting soon.com"]);
});
test("at most five, and problems always keep two places", () => {
  const many = Array.from({ length: 6 }, (_, n) => site(`d${n}.com`, { move: { by: -10 - n } })), list = needs([...many, site("a.com")], ["x", "y", "z"].map((k) => problem(k)), NOW);
  expect(said(list)).toEqual(["down d5.com", "down d4.com", "down d3.com", "x", "y"]);
  expect(needs(many, [], NOW)).toHaveLength(5);
});
test("up to five points is no news, and a test that runs says more than its last grade", () => {
  expect(needs([site("a.com", { move: { by: -1 } }), site("b.com", { move: { by: -5 } }), site("up.com", { move: { by: 20 } })], [], NOW)).toEqual([]);
  expect(said(needs([site("c.com", { move: { by: -6 } })], [], NOW))).toEqual(["down c.com"]);
  expect(said(needs([site("c.com", { move: { by: -20 }, running: true, latest: { status: "running", date: NOW } })], [], NOW))).toEqual(["running c.com"]);
});
test("nothing from archived websites, competitors, or problems already fixed", () => {
  const sites = [site("a.com"), site("old.com", { archived: true, move: { by: -40 }, report: {} }), site("rival.com", { competitor: true, move: { by: -40 }, report: {} })];
  expect(needs(sites, [problem("1", { host: "old.com" }), problem("2", { host: "rival.com" }), problem("3", { state: "fixed" })], NOW)).toEqual([]);
  expect(said(needs(sites, [problem("4", { host: "www.a.com" })], NOW))).toEqual(["4"]);
});
test("a report that isn't of the website keeps one place, after the tests and the problems", () => {
  const mail = site("mail.com", { report: { date: 1 } }), later = site("deck.com", { report: { date: 2 } });
  expect(said(needs([mail, later], [], NOW))).toEqual(["report deck.com", "report mail.com"]);
  expect(said(needs([mail, site("a.com"), ...Array.from({ length: 6 }, (_, n) => site(`d${n}.com`, { move: { by: -10 - n } }))], ["x", "y", "z"].map((k) => problem(k)), NOW))).toEqual(["down d5.com", "down d4.com", "x", "y", "report mail.com"]);
});
test("a change is said in the same words everywhere", () => { expect([moveWords(null, 1), moveWords(null, 3), moveWords({ by: 5 }, 2), moveWords({ by: -5 }, 2), moveWords({ by: 11 }, 2), moveWords({ by: -6 }, 2)]).toEqual(["First grade", "Nothing to compare", "About the same", "About the same", "Up 11 points", "Down 6 points"]); });
