import { expect, test } from "vitest";
import { moved, needs } from "./needs";

const NOW = Date.UTC(2026, 11, 23, 12), HOUR = 3_600_000;
const site = (host: string, o: object = {}) => ({ host, archived: false, competitor: false, running: false, trend: [70], latest: { status: "finished", date: NOW - HOUR }, ...o });
const problem = (key: string, o: object = {}) => ({ key, host: "a.com", state: "open", severity: "medium", times: 1, last: 1, back: false, ...o });
const said = (l: ReturnType<typeof needs<ReturnType<typeof site>, ReturnType<typeof problem>>>) => l.map((n) => (n.kind === "problem" ? n.problem.key : `${n.kind} ${n.site.host}`));
const queued = (ago: number) => ({ running: true, latest: { status: "queued", date: NOW - ago } });

test("a stuck test comes first, then what runs, what is about to start, and what dropped, then the worst problems", () => {
  const sites = [site("a.com"), site("down.com", { trend: [80, 74] }), site("run.com", { running: true, latest: { status: "running", date: NOW } }), site("stuck.com", queued(30 * HOUR))];
  expect(said(needs(sites, [problem("mild"), problem("bad", { severity: "critical" })], NOW))).toEqual(["stuck stuck.com", "running run.com", "down down.com", "bad", "mild"]);
  expect(said(needs([site("soon.com", queued(60_000))], [], NOW))).toEqual(["waiting soon.com"]);
});
test("at most five, and problems always keep two places", () => {
  const many = Array.from({ length: 6 }, (_, n) => site(`d${n}.com`, { trend: [90, 80 - n] })), list = needs([...many, site("a.com")], ["x", "y", "z"].map((k) => problem(k)), NOW);
  expect(said(list)).toEqual(["down d5.com", "down d4.com", "down d3.com", "x", "y"]);
  expect(needs(many, [], NOW)).toHaveLength(5);
});
test("a point or two is no news, and a test that runs says more than its last grade", () => {
  expect(needs([site("a.com", { trend: [74, 73] }), site("b.com", { trend: [74, 72] })], [], NOW)).toEqual([]);
  expect(said(needs([site("c.com", { trend: [74, 71] })], [], NOW))).toEqual(["down c.com"]);
  expect(said(needs([site("c.com", { trend: [80, 60], running: true, latest: { status: "running", date: NOW } })], [], NOW))).toEqual(["running c.com"]);
});
test("nothing from archived websites, competitors, or problems already fixed", () => {
  const sites = [site("a.com"), site("old.com", { archived: true, trend: [90, 50] }), site("rival.com", { competitor: true, trend: [90, 50] })];
  expect(needs(sites, [problem("1", { host: "old.com" }), problem("2", { host: "rival.com" }), problem("3", { state: "fixed" })], NOW)).toEqual([]);
  expect(said(needs(sites, [problem("4", { host: "www.a.com" })], NOW))).toEqual(["4"]);
});
test("a change needs two tests", () => { expect(moved({ trend: [70] })).toBeNull(); expect(moved({ trend: [70.4, 69.6] })).toBe(0); expect(moved({ trend: [60, 71] })).toBe(11); });
